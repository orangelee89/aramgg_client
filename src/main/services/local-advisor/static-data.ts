/**
 * fork：本地智能推荐用的静态数值（英雄基础属性、装备数值），来自 Riot 官方 Data Dragon。
 * 运行时按版本拉取并缓存到运行时数据目录；拉不到就用上次缓存，再没有就用内置的保守默认值，
 * 引擎永远能出结果，只是数值会粗一些。
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import logger from '../../modules/logger.ts'

export interface ChampionBaseStats {
  hp: number; hpPerLevel: number
  armor: number; armorPerLevel: number
  magicResist: number; magicResistPerLevel: number
  attackDamage: number; attackDamagePerLevel: number
  /** Data Dragon 的 info.attack / info.magic（0~10），用来粗判物理/魔法倾向 */
  attackRating: number; magicRating: number
  tags: string[]
}

export interface ItemCombatStats {
  armor: number
  magicResist: number
  health: number
  attackDamage: number
  abilityPower: number
  armorPenPercent: number
  magicPenPercent: number
  lethality: number
  magicPenFlat: number
  /** 暴击几率 0~1、攻击速度加成 0~1（旧缓存里可能没有） */
  critChance?: number
  attackSpeed?: number
  goldTotal: number
  tags: string[]
}

export interface LocalAdvisorStaticData {
  version: string
  champions: Record<number, ChampionBaseStats>
  items: Record<number, ItemCombatStats>
}

const DDRAGON = 'https://ddragon.leagueoflegends.com'
const REFRESH_INTERVAL_MS = 12 * 60 * 60 * 1000
const FETCH_TIMEOUT_MS = 8000
// 字段有增减时换文件名，旧缓存自动作废。
const CACHE_FILE = 'static-v2.json'

/** 没有 Data Dragon 数据时用的近似值（接近全英雄中位数）。 */
export const FALLBACK_CHAMPION_STATS: ChampionBaseStats = {
  hp: 620, hpPerLevel: 100, armor: 30, armorPerLevel: 4.5, magicResist: 30, magicResistPerLevel: 1.5,
  attackDamage: 60, attackDamagePerLevel: 3, attackRating: 5, magicRating: 5, tags: [],
}

const number = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0)

function parsePenetration(description: string) {
  const result = { armorPenPercent: 0, magicPenPercent: 0, lethality: 0, magicPenFlat: 0 }
  const pattern = /<attention>\s*(\d+(?:\.\d+)?)\s*(%?)\s*<\/attention>\s*(Armor Penetration|Magic Penetration|Lethality)/gi
  for (const match of description.matchAll(pattern)) {
    const value = Number(match[1])
    const percent = match[2] === '%'
    const stat = match[3].toLowerCase()
    if (stat === 'lethality') result.lethality += value
    else if (stat === 'armor penetration' && percent) result.armorPenPercent += value / 100
    else if (stat === 'magic penetration') {
      if (percent) result.magicPenPercent += value / 100
      else result.magicPenFlat += value
    }
  }
  return result
}

export function parseDataDragon(version: string, championJson: any, itemJson: any): LocalAdvisorStaticData {
  const champions: Record<number, ChampionBaseStats> = {}
  for (const entry of Object.values(championJson?.data ?? {}) as any[]) {
    const id = Number(entry?.key)
    if (!Number.isSafeInteger(id) || id <= 0) continue
    const stats = entry.stats ?? {}
    champions[id] = {
      hp: number(stats.hp), hpPerLevel: number(stats.hpperlevel),
      armor: number(stats.armor), armorPerLevel: number(stats.armorperlevel),
      magicResist: number(stats.spellblock), magicResistPerLevel: number(stats.spellblockperlevel),
      attackDamage: number(stats.attackdamage), attackDamagePerLevel: number(stats.attackdamageperlevel),
      attackRating: number(entry.info?.attack), magicRating: number(entry.info?.magic),
      tags: Array.isArray(entry.tags) ? entry.tags.map(String) : [],
    }
  }
  const items: Record<number, ItemCombatStats> = {}
  for (const [key, entry] of Object.entries(itemJson?.data ?? {}) as [string, any][]) {
    const id = Number(key)
    if (!Number.isSafeInteger(id) || id <= 0) continue
    const stats = entry.stats ?? {}
    items[id] = {
      armor: number(stats.FlatArmorMod),
      magicResist: number(stats.FlatSpellBlockMod),
      health: number(stats.FlatHPPoolMod),
      attackDamage: number(stats.FlatPhysicalDamageMod),
      abilityPower: number(stats.FlatMagicDamageMod),
      critChance: number(stats.FlatCritChanceMod),
      attackSpeed: number(stats.PercentAttackSpeedMod),
      ...parsePenetration(String(entry.description ?? '')),
      goldTotal: number(entry.gold?.total),
      tags: Array.isArray(entry.tags) ? entry.tags.map(String) : [],
    }
  }
  return { version, champions, items }
}

async function fetchJson(url: string): Promise<any> {
  const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response.json()
}

let cached: LocalAdvisorStaticData | null = null
let lastRefreshAt = 0
let refreshInFlight: Promise<void> | null = null
let cacheDirResolver: () => string = () => ''

/** 由主进程启动时注入缓存目录（避免本模块直接依赖 Electron）。 */
export function configureLocalAdvisorStaticData(options: { cacheDir: () => string }): void {
  cacheDirResolver = options.cacheDir
}

async function readDiskCache(): Promise<LocalAdvisorStaticData | null> {
  try {
    const dir = cacheDirResolver()
    if (!dir) return null
    const parsed = JSON.parse(await readFile(path.join(dir, CACHE_FILE), 'utf8'))
    return parsed && typeof parsed.version === 'string' && parsed.champions && parsed.items ? parsed : null
  } catch {
    return null
  }
}

async function refresh(): Promise<void> {
  const versions = await fetchJson(`${DDRAGON}/api/versions.json`)
  const version = Array.isArray(versions) && typeof versions[0] === 'string' ? versions[0] : null
  if (!version) throw new Error('no Data Dragon version')
  if (cached?.version === version) return
  const [championJson, itemJson] = await Promise.all([
    fetchJson(`${DDRAGON}/cdn/${version}/data/en_US/champion.json`),
    fetchJson(`${DDRAGON}/cdn/${version}/data/en_US/item.json`),
  ])
  const data = parseDataDragon(version, championJson, itemJson)
  if (Object.keys(data.champions).length < 100 || Object.keys(data.items).length < 100) {
    throw new Error('Data Dragon payload looks incomplete')
  }
  cached = data
  const dir = cacheDirResolver()
  if (dir) {
    await mkdir(dir, { recursive: true })
    await writeFile(path.join(dir, CACHE_FILE), JSON.stringify(data), 'utf8')
  }
  logger.info('[local-advisor] static data refreshed', {
    version, champions: Object.keys(data.champions).length, items: Object.keys(data.items).length,
  })
}

/** 后台刷新，不阻塞调用方。 */
export function refreshLocalAdvisorStaticDataInBackground(): void {
  if (refreshInFlight || Date.now() - lastRefreshAt < REFRESH_INTERVAL_MS) return
  lastRefreshAt = Date.now()
  refreshInFlight = refresh()
    .catch((error) => logger.debug('[local-advisor] static data refresh skipped', (error as Error).message))
    .finally(() => { refreshInFlight = null })
}

/** 取当前可用的静态数据：内存 → 磁盘缓存 → null（引擎用默认值）。顺便触发后台刷新。 */
export async function getLocalAdvisorStaticData(): Promise<LocalAdvisorStaticData | null> {
  if (!cached) cached = await readDiskCache()
  refreshLocalAdvisorStaticDataInBackground()
  if (!cached && refreshInFlight) await refreshInFlight
  return cached
}
