/**
 * fork：斑马云端推荐的客户端一侧。算法放在 fork 自己的 Cloudflare 上（私有，不随安装包发布），这里只负责
 * 把这次要算的局面和本机已有的统计数据按白名单整理好发过去，收回结果，再按编号补上图标地址。
 *
 * - 发出去的内容：英雄、装备、海克斯、金币、时间、敌方等级/装备/击杀（和实时决策样本的输入是同一份白名单），
 *   加上本机已有的统计表（本英雄的装备/海克斯胜率、海克斯组合、装备信息、官方静态数值）。
 *   没有玩家名、Riot ID、PUUID、API Key、对局 ID。服务端不保存请求。
 * - 连不上、超时或回包不对时，改用本机留着的简化公式（engine.ts）兜底，建议照样能出。
 * - 本模块不依赖 Electron。
 */
import type { LiveAdvisorResponse } from '../../../shared/live-advisor-types.ts'
import { buildForkAdviceCombat, buildForkAdviceRequest } from '../live-advisor/fork-advice-samples.ts'
import { computeLocalAdvice, type LocalAdvisorInput } from './engine.ts'

export const CLOUD_ADVISOR_TIMEOUT_MS = 5000

type Dict = Record<string, unknown>
const isObject = (value: unknown): value is Dict => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/**
 * 发送前去掉取默认值的字段（空值、false、空数组；dropZero 时连 0 也去掉），服务端按同样的默认值补回。
 * 装备数值表里大部分字段是 0，这样请求体能小一大半，云端解析也快（免费额度按计算时间算）。
 */
const dropDefaults = (row: object, dropZero = false): Dict =>
  Object.fromEntries(Object.entries(row).filter(([, value]) =>
    !(value == null || value === false || (dropZero && value === 0) || (Array.isArray(value) && value.length === 0))))

/** 整理成发给云端的输入；局面不合法（没有英雄）时返回 null。 */
export function buildCloudAdvisorInput(input: LocalAdvisorInput): Dict | null {
  const request = buildForkAdviceRequest(input.snapshot.request)
  if (!request) return null
  const combat = buildForkAdviceCombat(input.snapshot.combat)
  // 这局出场的英雄：英雄定位和基础属性只带这几个。
  const inGame = new Set<number>([
    request.myChampion, ...request.allyChampions, ...request.enemyChampions,
    ...(combat?.enemies ?? []).map((enemy) => enemy.championId).filter((id): id is number => id != null),
  ])

  // 图标地址不参与计算，不用来回传；结果回来后按编号补。
  const augments: Dict = {}
  for (const [id, stat] of Object.entries(input.augments)) augments[id] = dropDefaults({ ...stat, iconUrl: null })
  const itemMeta: Dict = {}
  for (const [id, meta] of Object.entries(input.itemMeta)) itemMeta[id] = dropDefaults({ ...meta, iconUrl: null })
  const rolesByChampionId: Dict = {}
  for (const id of inGame) {
    const roles = input.rolesByChampionId[id]
    if (roles) rolesByChampionId[id] = roles
  }

  // 装备数值整张表都带（候选装备是在云端挑的）。
  let staticData: Dict | null = null
  if (input.staticData) {
    const champions: Dict = {}
    for (const id of inGame) {
      const stats = input.staticData.champions[id]
      if (stats) champions[id] = stats
    }
    const items: Dict = {}
    for (const [id, stats] of Object.entries(input.staticData.items)) items[id] = dropDefaults(stats, true)
    staticData = { version: input.staticData.version, champions, items }
  }

  return {
    snapshot: { request, ...(combat ? { combat } : {}) },
    locale: input.locale,
    champion: {
      id: input.champion.id, name: input.champion.name, alias: input.champion.alias,
      roles: input.champion.roles, winRate: input.champion.winRate,
    },
    rolesByChampionId,
    augments,
    trios: input.trios,
    itemStats: input.itemStats.map((stat) => dropDefaults(stat)),
    itemMeta,
    staticData,
    mode: input.mode ?? 'both',
    maxNextItems: input.maxNextItems ?? 3,
    gamePatch: input.gamePatch ?? null,
    dataVersion: input.dataVersion ?? null,
  }
}

/** 在结果的一个分支里，给每个带编号的条目按本机的表补上图标地址。 */
function fillIcons(node: unknown, icons: Record<number, { iconUrl: string | null } | undefined>, depth = 0): void {
  if (depth > 6 || node == null || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const entry of node) fillIcons(entry, icons, depth + 1)
    return
  }
  const record = node as Dict
  const id = Number(record.id)
  if ('iconUrl' in record && Number.isSafeInteger(id) && id > 0) record.iconUrl = icons[id]?.iconUrl ?? null
  for (const value of Object.values(record)) fillIcons(value, icons, depth + 1)
}

/** 请求云端计算。任何失败都抛错，由调用方决定怎么兜底。 */
export async function requestCloudAdvice(options: {
  origin: string
  input: LocalAdvisorInput
  clientVersion: string
  fetchImpl?: typeof fetch
  timeoutMs?: number
}): Promise<LiveAdvisorResponse> {
  const origin = options.origin.trim().replace(/\/+$/, '')
  if (!/^https:\/\/[A-Za-z0-9.-]+(:\d+)?$/.test(origin) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
    throw new Error('invalid cloud advisor origin')
  }
  const input = buildCloudAdvisorInput(options.input)
  if (!input) throw new Error('invalid snapshot')
  const send = options.fetchImpl ?? fetch
  const response = await send(`${origin}/v1/advise`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ schema: 1, clientVersion: options.clientVersion, input }),
    signal: AbortSignal.timeout(options.timeoutMs ?? CLOUD_ADVISOR_TIMEOUT_MS),
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const body = await response.json() as { data?: unknown }
  const data = body?.data
  if (!isObject(data) || !isObject(data.meta) || !isObject(data.champion) || !isObject(data.matchSummary)
    || typeof data.meta.engineVersion !== 'string') {
    throw new Error('malformed cloud response')
  }
  if (data.augmentRecommendation !== undefined && !isObject(data.augmentRecommendation)) throw new Error('malformed cloud response')
  if (data.itemRecommendation !== undefined && !isObject(data.itemRecommendation)) throw new Error('malformed cloud response')
  fillIcons(data.augmentRecommendation, options.input.augments)
  fillIcons(data.itemRecommendation, options.input.itemMeta)
  return data as unknown as LiveAdvisorResponse
}

/**
 * 斑马自己的计算：有云端地址时先问云端，失败了用本机的简化公式兜底。
 * computedBy 说明这次结果是谁算的；cloudError 是云端失败的原因（成功或没配地址时没有）。
 */
export async function computeBanmaAdvice(options: {
  origin: string
  input: LocalAdvisorInput
  clientVersion: string
  fetchImpl?: typeof fetch
  timeoutMs?: number
}): Promise<{ data: LiveAdvisorResponse; computedBy: 'cloud' | 'local'; cloudError?: string }> {
  if (options.origin) {
    try {
      return { data: await requestCloudAdvice(options), computedBy: 'cloud' }
    } catch (error) {
      const cloudError = error instanceof Error ? error.message : String(error)
      return { data: computeLocalAdvice(options.input), computedBy: 'local', cloudError }
    }
  }
  return { data: computeLocalAdvice(options.input), computedBy: 'local' }
}
