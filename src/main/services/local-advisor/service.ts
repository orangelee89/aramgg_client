/**
 * fork：斑马自己的推荐的数据适配层——把本机已有的英雄/海克斯/装备统计和官方静态数值整理成引擎的输入，
 * 返回和线上「实时决策」同一格式的结果，不消耗上游额度。
 *
 * 打包后的 fork 构建先把这份输入发给 fork 自己的云端去算（cloud-advisor.ts，算法在私有仓库）；
 * 连不上、超时或回包不对时，用本机留着的简化公式（engine.ts）兜底。开发环境默认只用本机公式，
 * 设了环境变量 BANMA_ADVISOR_ORIGIN 才会请求云端。
 */
import { app } from 'electron'
import type {
  LiveAdvisorAnalyzeOptions,
  LiveAdvisorAnalyzeResult,
  LiveAdvisorMatchSnapshot,
} from '../../../shared/live-advisor-types.ts'
import {
  loadAugmentDetail,
  loadChampionAugments,
  loadChampionAugmentTrios,
  loadChampionBuild,
  loadChampionRoster,
  loadItems,
} from '../../data-loader.ts'
import logger from '../../modules/logger.ts'
import { FORK_ADVISOR_CLOUD_ORIGIN } from '../../fork-info.ts'
import { computeBanmaAdvice } from './cloud-advisor.ts'
import {
  type LocalAdvisorAugmentStat,
  type LocalAdvisorInput,
  type LocalAdvisorItemMeta,
  type LocalAdvisorItemStat,
  type LocalAdvisorLocale,
} from './engine.ts'
import { configureLocalAdvisorStaticData, getLocalAdvisorStaticData } from './static-data.ts'
import path from 'node:path'
import { getAppDataDir } from '../../modules/app-paths.ts'

// 官方静态数值缓存到运行时数据目录，下次启动不用重新下载；取目录失败时只是不落盘。
configureLocalAdvisorStaticData({
  cacheDir: () => {
    try { return path.join(getAppDataDir(), 'local-advisor') } catch { return '' }
  },
})

const num = (value: unknown): number | null => {
  const parsed = Number(value)
  return value != null && Number.isFinite(parsed) ? parsed : null
}
const positive = (value: unknown): number | null => {
  const parsed = num(value)
  return parsed != null && parsed > 0 ? parsed : null
}
const localized = (value: unknown): string =>
  typeof value === 'string' ? value : String((value as any)?.zh_cn ?? (value as any)?.zh_CN ?? (value as any)?.en_us ?? '')

/** 把一个英雄的多套出装统计合并成「单件装备」的场次/胜率（核心装按出装组合拆开累加）。 */
export function collectItemStats(build: any): LocalAdvisorItemStat[] {
  const merged = new Map<number, { games: number; wins: number; pickRate: number; core: boolean; winRate: number | null }>()
  const add = (id: number, record: any, core: boolean) => {
    if (!Number.isSafeInteger(id) || id <= 0) return
    const games = positive(record?.games) ?? 0
    const winRate = positive(record?.winRate)
    const entry = merged.get(id) ?? { games: 0, wins: 0, pickRate: 0, core: false, winRate: null }
    entry.games += games
    if (winRate != null) entry.wins += games * winRate
    if (winRate != null && entry.winRate == null) entry.winRate = winRate
    entry.pickRate = Math.max(entry.pickRate, positive(record?.pickRate) ?? 0)
    entry.core = entry.core || core
    merged.set(id, entry)
  }
  const builds = Array.isArray(build?.builds) && build.builds.length ? build.builds : build ? [build] : []
  for (const entry of builds) {
    for (const key of ['coreItems', 'fullItems', 'itemExtensions'] as const) {
      for (const record of entry?.[key] ?? []) {
        for (const id of record?.itemIds ?? []) add(Number(id), record, key === 'coreItems')
      }
    }
    for (const record of entry?.situationalItems ?? []) add(Number(record?.id ?? record?.itemId), record, false)
  }
  return [...merged.entries()].map(([id, entry]) => ({
    id,
    games: entry.games || null,
    winRate: entry.games > 0 && entry.wins > 0 ? entry.wins / entry.games : entry.winRate,
    pickRate: entry.pickRate || null,
    core: entry.core,
  }))
}

/** 云端计算服务的地址：只有打包后的构建默认会用，开发时用环境变量指定。 */
const cloudAdvisorOrigin = (): string =>
  process.env.BANMA_ADVISOR_ORIGIN || (app?.isPackaged ? FORK_ADVISOR_CLOUD_ORIGIN : '')

export async function analyzeLiveMatchWithBanma(
  snapshot: LiveAdvisorMatchSnapshot,
  options: LiveAdvisorAnalyzeOptions = {},
): Promise<LiveAdvisorAnalyzeResult> {
  const startedAt = Date.now()
  try {
    const locale = snapshot.locale
    const championId = snapshot.request.myChampion
    const candidateOverride = Array.isArray(options.candidateAugmentsOverride)
      ? options.candidateAugmentsOverride.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0).slice(0, 4)
      : []
    const effective: LiveAdvisorMatchSnapshot = candidateOverride.length
      ? { ...snapshot, request: { ...snapshot.request, candidateAugments: candidateOverride } }
      : snapshot

    const [roster, augmentStats, augmentBase, trios, build, items, staticData] = await Promise.all([
      loadChampionRoster(locale).catch(() => []),
      loadChampionAugments(championId, locale),
      loadAugmentDetail(locale).catch(() => ({} as Record<string, any>)),
      loadChampionAugmentTrios(championId, locale),
      loadChampionBuild(championId, locale),
      loadItems(locale).catch(() => []),
      getLocalAdvisorStaticData().catch(() => null),
    ])

    const rolesByChampionId: Record<number, string[]> = {}
    let me: any = null
    for (const entry of roster as any[]) {
      const id = Number(entry?.championId ?? entry?.id)
      if (!Number.isSafeInteger(id) || id <= 0) continue
      rolesByChampionId[id] = Array.isArray(entry.roles) ? entry.roles.map(String) : []
      if (id === championId) me = entry
    }

    const augments: Record<number, LocalAdvisorAugmentStat> = {}
    const ids = new Set<string>([...Object.keys(augmentStats), ...effective.request.candidateAugments?.map(String) ?? []])
    for (const key of ids) {
      const id = Number(key)
      const stats = augmentStats[key]
      const base = augmentBase[key]
      if (!stats && !base) continue
      augments[id] = {
        name: base?.name ?? key,
        rarity: base?.rarity != null ? String(base.rarity) : null,
        iconUrl: base?.iconUrl ?? null,
        winRate: positive(stats?.win_rate),
        pickRate: positive(stats?.pick_rate),
        games: positive(stats?.num_games),
        tier: num(stats?.tier),
        rank: num(stats?.rank),
      }
    }

    const itemMeta: Record<number, LocalAdvisorItemMeta> = {}
    for (const item of items as any[]) {
      const id = Number(item?.id)
      if (!Number.isSafeInteger(id) || id <= 0) continue
      itemMeta[id] = {
        name: localized(item.name) || String(id),
        iconUrl: item.iconUrl ?? null,
        priceTotal: positive(item.priceTotal),
        from: Array.isArray(item.from) ? item.from.map(Number).filter((value: number) => Number.isSafeInteger(value) && value > 0) : [],
        categories: Array.isArray(item.categories) ? item.categories.map(String) : [],
      }
    }

    const input: LocalAdvisorInput = {
      snapshot: effective,
      locale: locale as LocalAdvisorLocale,
      champion: {
        id: championId,
        name: me?.nameCN || snapshot.summary.myChampionName || String(championId),
        alias: me?.alias || '',
        roles: rolesByChampionId[championId] ?? [],
        winRate: positive(me?.winRate),
      },
      rolesByChampionId,
      augments,
      trios: (trios as any[]).map((trio) => ({
        augmentIds: (trio?.augmentIds ?? []).map(Number).filter((id: number) => Number.isSafeInteger(id) && id > 0),
        winRate: positive(trio?.winRate),
        games: positive(trio?.games),
      })),
      itemStats: collectItemStats(build),
      itemMeta,
      staticData,
      mode: options.mode ?? 'both',
      maxNextItems: options.maxNextItems ?? 3,
      gamePatch: build?.patch || me?.version || null,
      dataVersion: staticData?.version ?? null,
      startedAt,
    }
    const { data, computedBy, cloudError } = await computeBanmaAdvice({
      origin: cloudAdvisorOrigin(), clientVersion: app?.getVersion?.() ?? '0.0.0', input,
    })
    if (cloudError) logger.warn('[local-advisor] cloud advisor failed, used local formulas', { error: cloudError })
    logger.info('[local-advisor] analyze succeeded', {
      durationMs: Date.now() - startedAt,
      computedBy,
      engineVersion: data.meta.engineVersion,
      champion: championId,
      damageType: data.champion.damageType,
      confidence: data.meta.confidence,
      staticVersion: staticData?.version ?? null,
      enemyProfile: data.matchSummary.enemyProfile,
      nextItems: data.itemRecommendation?.nextItems.map((item) => `${item.id}:${item.score}:${item.priority}`) ?? [],
      augments: data.augmentRecommendation?.candidates.map((item) => `${item.id}:${item.totalScore}`) ?? [],
    })
    return { success: true, data, snapshot: effective }
  } catch (error) {
    logger.warn('[local-advisor] analyze failed', { error: (error as Error).message })
    return { success: false, errorCode: 'upstream_error', error: (error as Error).message, snapshot }
  }
}
