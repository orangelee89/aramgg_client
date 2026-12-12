/**
 * fork：把每一轮选海克斯时「给了哪几张」记下来（不管有没有点分析），回大厅后上传到 fork 自己的收集端。
 * 对局结算里只有每个人最后选了什么，没有当时没选的那几张；这部分只有本人这边看得到。
 *
 * - 一轮 = 候选卡从出现到消失；重随换了卡就多记一组。切换动画里短暂读不到不算结束。
 * - 同时记下这一轮开始时的局面，和实时决策样本的输入是同一份白名单
 *   （英雄、装备、海克斯、金币、时间，以及本机算出的敌方等级/装备/击杀），没有玩家名、PUUID、API Key。
 * - 选了哪张：国服能实时知道；其他服等这局战绩同步到本机后，用自己最终的海克斯和最后一组候选对出来，
 *   对不上（或对上不止一张）就不填，留给以后分析时再判断。
 * - 只记识别到的结果，不发任何额外请求；由「斑马设置 → 分享对局数据」控制；本模块不依赖 Electron。
 */
import { randomBytes } from 'node:crypto'
import type { LiveAdvisorCombatSnapshot, LiveAdvisorRequestInput } from '../../../shared/live-advisor-types.ts'
import {
  buildForkAdviceCombat, buildForkAdviceRequest, type ForkAdviceSampleCombat, type ForkAdviceSampleRequest,
} from './fork-advice-samples.ts'
import {
  createForkPendingQueue, type ForkPendingDrainOptions, type ForkPendingDrainResult, type ForkPendingGame,
} from './fork-pending-upload.ts'

export const FORK_AUGMENT_OFFERS_FILE = 'fork-augment-offers-v1.json'
/** 本机最多攒多少条没传的；超过丢最旧的。 */
const MAX_PENDING_OFFERS = 400
/** 一轮里最多记多少组候选（重随很多次时只留前面这些）。 */
export const FORK_OFFER_MAX_SETS = 16
/** 一条记录 JSON 的大小上限，和收集端一致。 */
export const FORK_OFFER_MAX_BYTES = 16 * 1024
/** 候选卡消失后多久算这一轮结束；这段时间内又出现、且和上一组有相同的卡，算同一轮（重随动画）。 */
const OFFER_BRIDGE_MS = 8_000

/** 某个时刻看到的一组候选：t = 对局时间（秒），ids = 从左到右的海克斯编号。 */
export interface ForkAugmentOfferSet {
  t: number
  ids: number[]
}

export interface ForkAugmentOffer {
  offerId: string
  capturedAt: number
  locale: string
  /** 这一轮开始时的局面；candidateAugments 是第一组候选。 */
  request: ForkAdviceSampleRequest
  combat?: ForkAdviceSampleCombat
  /** 依次看到的每一组候选；没重随时只有一组。 */
  sets: ForkAugmentOfferSet[]
  /** 最后选了哪张；不确定时没有这个字段。 */
  picked?: number
}

/** 本机待传文件里的一条：多一个只留在本机的对局 ID。 */
export interface PendingForkAugmentOffer extends ForkAugmentOffer {
  gameId?: number
}

/** 用来对出「选了哪张」的本机战绩：只看自己那个英雄最终的海克斯。 */
export interface ForkOfferGame extends ForkPendingGame {
  participants?: { championId?: number; augments?: number[] }[]
}

const ids = (values: unknown, limit: number): number[] =>
  (Array.isArray(values) ? values : [])
    .map(Number)
    .filter((id) => Number.isSafeInteger(id) && id > 0)
    .slice(0, limit)

// ---------------------------------------------------------------- 对局中：跟踪一轮选择

interface OpenOffer<C> {
  startedAt: number
  owned: number[]
  sets: ForkAugmentOfferSet[]
  picked: number | null
  closedAt: number | null
  context: C | null
}

export interface ForkOfferTracker<C> {
  open: OpenOffer<C> | null
}

/** 已经结束的一轮；context 是这一轮开始时的局面快照。 */
export interface FinishedForkOffer<C> {
  startedAt: number
  sets: ForkAugmentOfferSet[]
  picked: number | null
  context: C
}

export const createForkOfferTracker = <C>(): ForkOfferTracker<C> => ({ open: null })

const finish = <C>(open: OpenOffer<C>): FinishedForkOffer<C>[] =>
  (open.context ? [{ startedAt: open.startedAt, sets: open.sets, picked: open.picked, context: open.context }] : [])

/**
 * 对局中每次轮询喂一次当前状态，返回这次轮询里刚结束的那几轮（通常是空的）。
 * candidates = 屏幕上识别到的候选；owned = 已经选了的海克斯（只有国服会实时变化）。
 */
export function trackForkAugmentOffer<C>(tracker: ForkOfferTracker<C>, input: {
  now: number
  gameTimeSeconds: number
  candidates: number[]
  owned: number[]
  context: C | null
}): FinishedForkOffer<C>[] {
  const finished: FinishedForkOffer<C>[] = []
  const candidates = ids(input.candidates, 4)
  const owned = ids(input.owned, 12)
  let open = tracker.open

  if (open) {
    if (!open.context && input.context) open.context = input.context
    // 已有的海克斯多出来了，说明这一轮选完了；正好多一张时就是选的那张。
    const startOwned = open.owned
    const added = owned.filter((id) => !startOwned.includes(id))
    if (added.length) {
      if (added.length === 1) open.picked = added[0]
      finished.push(...finish(open))
      open = null
    }
  }

  if (candidates.length) {
    const last = open?.sets.at(-1)?.ids ?? []
    // 消失过又出现：隔得太久，或者和上一组一张相同的都没有，就是新的一轮。
    if (open && open.closedAt != null
      && (input.now - open.closedAt > OFFER_BRIDGE_MS || !candidates.some((id) => last.includes(id)))) {
      finished.push(...finish(open))
      open = null
    }
    const set = { t: Math.max(0, Math.round(input.gameTimeSeconds)), ids: candidates }
    if (!open) {
      // 只从识别完整的一组开始记（至少两张），避免把读了一半的结果当成一轮。
      if (candidates.length >= 2) {
        open = { startedAt: input.now, owned, sets: [set], picked: null, closedAt: null, context: input.context }
      }
    } else {
      open.closedAt = null
      // 张数比第一组少的是切换动画里读了一半的结果，不记。
      if (candidates.length >= open.sets[0].ids.length && candidates.join(',') !== last.join(',')
        && open.sets.length < FORK_OFFER_MAX_SETS) {
        open.sets.push(set)
      }
    }
  } else if (open) {
    if (open.closedAt == null) open.closedAt = input.now
    else if (input.now - open.closedAt > OFFER_BRIDGE_MS) {
      finished.push(...finish(open))
      open = null
    }
  }

  tracker.open = open
  return finished
}

/** 对局结束时调用：把还没结束的那一轮也交出来。 */
export function flushForkOfferTracker<C>(tracker: ForkOfferTracker<C>): FinishedForkOffer<C>[] {
  const finished = tracker.open ? finish(tracker.open) : []
  tracker.open = null
  return finished
}

// ---------------------------------------------------------------- 整理成一条记录

/** 把一轮选择整理成一条记录；局面不合法、没有完整的候选或太大时返回 null。 */
export function buildForkAugmentOffer(input: {
  requestBody: LiveAdvisorRequestInput
  combat?: LiveAdvisorCombatSnapshot
  locale: string
  capturedAt: number
  sets: ForkAugmentOfferSet[]
  picked?: number | null
  gameId?: number | null
}): PendingForkAugmentOffer | null {
  const sets = (Array.isArray(input.sets) ? input.sets : [])
    .map((set) => ({ t: Number(set?.t), ids: ids(set?.ids, 4) }))
    .filter((set) => set.ids.length >= 2 && Number.isFinite(set.t) && set.t >= 0 && set.t <= 7200)
    .slice(0, FORK_OFFER_MAX_SETS)
  if (!sets.length) return null
  const request = buildForkAdviceRequest({ ...input.requestBody, candidateAugments: sets[0].ids })
  if (!request) return null
  const combat = buildForkAdviceCombat(input.combat)
  const picked = Number(input.picked)
  const offer: PendingForkAugmentOffer = {
    offerId: randomBytes(16).toString('hex'),
    capturedAt: Number.isFinite(input.capturedAt) ? Math.floor(input.capturedAt) : Date.now(),
    locale: /^[A-Za-z-]{2,12}$/.test(input.locale) ? input.locale : 'zh-CN',
    request,
    ...(combat ? { combat } : {}),
    sets,
    ...(Number.isSafeInteger(picked) && picked > 0 ? { picked } : {}),
    ...(Number.isSafeInteger(input.gameId) && Number(input.gameId) > 0 ? { gameId: Number(input.gameId) } : {}),
  }
  return Buffer.byteLength(JSON.stringify(offer), 'utf8') <= FORK_OFFER_MAX_BYTES ? offer : null
}

/**
 * 实时没读到选了哪张时，用这局战绩里自己最终的海克斯和最后一组候选对一下：
 * 正好对上一张就是它；一张都对不上或对上不止一张（比如后面又给了同一张）就不填。
 */
export function resolveForkOfferPick(offer: PendingForkAugmentOffer, game: ForkOfferGame): PendingForkAugmentOffer {
  if (offer.picked != null) return offer
  const mine = (Array.isArray(game.participants) ? game.participants : [])
    .filter((participant) => Number(participant?.championId) === offer.request.myChampion)
  if (mine.length !== 1) return offer
  const finalAugments = new Set(ids(mine[0].augments, 12))
  const hits = (offer.sets.at(-1)?.ids ?? []).filter((id) => finalAugments.has(id))
  return hits.length === 1 ? { ...offer, picked: hits[0] } : offer
}

// ---------------------------------------------------------------- 暂存和上传

// 暂存、对局哈希和上传走公共的那一套（fork-pending-upload.ts）。
const queue = createForkPendingQueue<PendingForkAugmentOffer, ForkOfferGame>({
  listKey: 'offers',
  idKey: 'offerId',
  endpoint: '/v1/offers',
  cap: (offers) => offers.slice(-MAX_PENDING_OFFERS),
  enrich: resolveForkOfferPick,
})

/** 追加一条到本机待传文件。 */
export const appendForkAugmentOffer = (filePath: string, offer: PendingForkAugmentOffer): Promise<number> =>
  queue.append(filePath, offer)

/** 上传本机攒的选择记录；带对局哈希、不带对局 ID 原文。 */
export const drainForkAugmentOffers = (options: ForkPendingDrainOptions<ForkOfferGame>): Promise<ForkPendingDrainResult> =>
  queue.drain(options)
