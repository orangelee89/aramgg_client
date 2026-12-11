/**
 * fork：本地智能推荐引擎（纯函数，不联网、不读文件）。
 * 输入：对局快照（敌我英雄、逐人等级与装备、金币、候选海克斯）+ 本地已有的英雄统计 + 官方静态数值；
 * 输出：和线上「实时决策」同一格式的结果，所以速查浮窗、复盘、海克斯高亮都能直接复用。
 *
 * 出装：本英雄的装备胜率/出场率只做打底，针对性加分全部来自公式（不从胜负统计里学，
 * 因为「被打惨了才补防御装」会让统计把因果学反）——
 *   · 进攻：按对面每个人当前的实际护甲/魔抗算穿透装多打多少。目标权重一半人人平等、
 *     一半压在最肉的两个人身上（大乱斗地图窄，伤害大多被前排吃掉）；
 *   · 防御：对面物理/魔法占比按威胁加权（人头多、装备贵的人权重高），算这件装备多扛多少；
 *   · 输出和生存的比例：按英雄类型定（脆皮偏输出、坦克偏生存），这局死得比队友多就往生存挪；
 *   · 针对：对面回复多时提高重伤装。
 * 海克斯：本英雄 × 海克斯胜率打底（按场次收缩），加上和已选海克斯凑成高胜率组合的加分。
 */
import type {
  LiveAdvisorAugmentCandidate,
  LiveAdvisorBootsRecommendation,
  LiveAdvisorMatchSnapshot,
  LiveAdvisorMode,
  LiveAdvisorNextItem,
  LiveAdvisorResponse,
} from '../../../shared/live-advisor-types.ts'
import {
  damageMultiplierAfterPen,
  effectiveHealth,
  stackPercentPenetration,
  statAtLevel,
  type Penetration,
} from './combat-math.ts'
import { AUGMENT_FEATURES, type AugmentTag } from './augment-features.ts'
import { CHAMPION_PHYSICAL_SHARE } from './champion-damage-profile.ts'
import { FALLBACK_CHAMPION_STATS, type ItemCombatStats, type LocalAdvisorStaticData } from './static-data.ts'

export const LOCAL_ADVISOR_ENGINE_VERSION = 'banma-local-3'

export type LocalAdvisorLocale = 'zh-CN' | 'zh-TW' | 'en-US'
export type DamageType = LiveAdvisorResponse['champion']['damageType']

export interface LocalAdvisorChampion {
  id: number
  name: string
  alias: string
  roles: string[]
  winRate: number | null
}

export interface LocalAdvisorAugmentStat {
  name: string
  rarity: string | null
  iconUrl: string | null
  winRate: number | null
  pickRate: number | null
  games: number | null
  tier: number | null
  rank: number | null
}

export interface LocalAdvisorItemStat {
  id: number
  games: number | null
  winRate: number | null
  pickRate: number | null
  core: boolean
}

export interface LocalAdvisorItemMeta {
  name: string
  iconUrl: string | null
  priceTotal: number | null
  from: number[]
  categories: string[]
}

export interface LocalAdvisorInput {
  snapshot: LiveAdvisorMatchSnapshot
  locale: LocalAdvisorLocale
  champion: LocalAdvisorChampion
  /** 全英雄的定位（tank/mage/...），用来判断敌方阵容 */
  rolesByChampionId: Record<number, string[]>
  augments: Record<number, LocalAdvisorAugmentStat>
  trios: Array<{ augmentIds: number[]; winRate: number | null; games: number | null }>
  itemStats: LocalAdvisorItemStat[]
  itemMeta: Record<number, LocalAdvisorItemMeta>
  staticData: LocalAdvisorStaticData | null
  mode?: LiveAdvisorMode
  maxNextItems?: number
  gamePatch?: string | null
  dataVersion?: string | null
  startedAt?: number
}

// 回复/吸血明显的英雄与护盾明显的英雄（英雄 ID）。只用于「对面回复多 → 重伤」这类针对判断。
const HIGH_HEAL_CHAMPIONS = new Set([
  2, 8, 9, 16, 19, 36, 37, 48, 50, 75, 106, 122, 147, 154, 233, 235, 266, 267, 350, 420, 517, 887, 902,
])
const HEAVY_SHIELD_CHAMPIONS = new Set([40, 43, 61, 117, 147, 201, 223, 427, 497, 526, 875, 888])
const BOOT_IDS = new Set([1001, 3005, 3006, 3008, 3009, 3010, 3020, 3047, 3111, 3117, 3158])
// 带重伤效果的装备（本地装备数据没有重伤分类，按 ID 列出）。
const ANTI_HEAL_ITEMS = new Set([3011, 3033, 3075, 3076, 3123, 3165, 3916, 6609])
const MERCURY_TREADS = 3111
const PLATED_STEELCAPS = 3047
const EMPTY_ITEM: ItemCombatStats = {
  armor: 0, magicResist: 0, health: 0, attackDamage: 0, abilityPower: 0,
  armorPenPercent: 0, magicPenPercent: 0, lethality: 0, magicPenFlat: 0, critChance: 0, attackSpeed: 0, goldTotal: 0, tags: [],
}

const TEXT = {
  'zh-CN': {
    core: '本英雄常用核心装（胜率 {wr}%）',
    situational: '本英雄可选装备（胜率 {wr}%）',
    armorPen: '对面护甲约 {resist}（偏重前排），比一般阵容高，这件的穿甲让物理伤害 +{gain}%',
    magicPen: '对面魔抗约 {resist}（偏重前排），比一般阵容高，这件的法穿让魔法伤害 +{gain}%',
    lowResist: '对面抗性不高（约 {resist}），穿透收益比平时低',
    mixedDefense: '对面物理 {phys}% / 魔法 {magic}%，这件让你多扛 {gain}%',
    wrongResist: '对面只有 {share}% 是{type}伤害，这件的抗性用处不大',
    physical: '物理',
    magic: '魔法',
    survivalShift: '你这局阵亡 {deaths} 次，比队友平均多 {diff} 次，已提高生存装权重',
    armor: '对面 {share}% 是物理伤害，这件让你多扛 {gain}%',
    magicResist: '对面 {share}% 是魔法伤害，这件让你多扛 {gain}%',
    antiHeal: '对面有 {count} 个回复型英雄，需要重伤',
    affordable: '当前金币可直接购买',
    component: '钱不够整件，可先买 {name}',
    bootsMagic: '对面魔法伤害占 {share}%，选水银鞋',
    bootsPhysical: '对面物理伤害占 {share}%，选布甲鞋',
    bootsOwned: '已有鞋子',
    augmentBase: '本英雄选它的胜率 {wr}%（{games} 场）',
    augmentLowSample: '样本偏少（{games} 场），仅供参考',
    augmentNoData: '本英雄没有这个海克斯的统计',
    augmentTrio: '和已选海克斯能凑成高胜率组合（{wr}%，{games} 场）',
    synergyUses: '你已有「{owned}」（{tag}），「{name}」正好靠这个生效',
    synergyFeeds: '「{name}」带来{tag}，能强化你已有的「{owned}」',
    synergyItems: '你的装备已经有{tag}，「{name}」能直接吃到',
    conflict: '和你已有的「{owned}」冲突：{tag}对不上',
    survivalAugment: '你这局阵亡偏多，这个能补生存',
    snowballAhead: '你方优势，靠击杀叠层的效果更容易滚起来',
    snowballBehind: '你方劣势，靠击杀叠层的效果不容易叠起来',
    upgradeOwned: '你已经有{item}，拿了立刻生效',
    upgradePool: '这英雄常出{item}，能用上',
    upgradeMiss: '这英雄一般不出{item}，拿了可能用不上',
    itemUpgrade: '你拿了「{augment}」，做出这件才生效，优先做',
    tags: {
      cast: '技能放得更勤', as: '攻击速度', onhit: '攻击特效', crit: '暴击', ap: '法术强度', ad: '攻击力', hp: '生命值',
      resist: '双抗', heal: '回复', shield: '护盾', surv: '保命', ms: '移动速度', cc: '控制', burn: '灼烧', dash: '位移',
      ult: '大招', kill: '击杀', support: '治疗/护盾队友', range: '攻击距离', pen: '穿透', item: '装备效果', pet: '召唤物', snow: '雪球',
    },
  },
  'zh-TW': {
    core: '本英雄常用核心裝（勝率 {wr}%）',
    situational: '本英雄可選裝備（勝率 {wr}%）',
    armorPen: '對面物防約 {resist}（偏重前排），比一般陣容高，這件的穿甲讓物理傷害 +{gain}%',
    magicPen: '對面魔防約 {resist}（偏重前排），比一般陣容高，這件的法穿讓魔法傷害 +{gain}%',
    lowResist: '對面抗性不高（約 {resist}），穿透收益比平時低',
    mixedDefense: '對面物理 {phys}% / 魔法 {magic}%，這件讓你多扛 {gain}%',
    wrongResist: '對面只有 {share}% 是{type}傷害，這件的抗性用處不大',
    physical: '物理',
    magic: '魔法',
    survivalShift: '你這局陣亡 {deaths} 次，比隊友平均多 {diff} 次，已提高生存裝權重',
    armor: '對面 {share}% 是物理傷害，這件讓你多扛 {gain}%',
    magicResist: '對面 {share}% 是魔法傷害，這件讓你多扛 {gain}%',
    antiHeal: '對面有 {count} 個回復型英雄，需要重傷',
    affordable: '目前金幣可直接購買',
    component: '錢不夠整件，可先買 {name}',
    bootsMagic: '對面魔法傷害佔 {share}%，選水銀鞋',
    bootsPhysical: '對面物理傷害佔 {share}%，選布甲鞋',
    bootsOwned: '已有鞋子',
    augmentBase: '本英雄選它的勝率 {wr}%（{games} 場）',
    augmentLowSample: '樣本偏少（{games} 場），僅供參考',
    augmentNoData: '本英雄沒有這個增幅裝置的統計',
    augmentTrio: '和已選增幅裝置能湊成高勝率組合（{wr}%，{games} 場）',
    synergyUses: '你已有「{owned}」（{tag}），「{name}」正好靠這個生效',
    synergyFeeds: '「{name}」帶來{tag}，能強化你已有的「{owned}」',
    synergyItems: '你的裝備已經有{tag}，「{name}」能直接吃到',
    conflict: '和你已有的「{owned}」衝突：{tag}對不上',
    survivalAugment: '你這局陣亡偏多，這個能補生存',
    snowballAhead: '你方優勢，靠擊殺疊層的效果更容易滾起來',
    snowballBehind: '你方劣勢，靠擊殺疊層的效果不容易疊起來',
    upgradeOwned: '你已經有{item}，拿了立刻生效',
    upgradePool: '這英雄常出{item}，能用上',
    upgradeMiss: '這英雄一般不出{item}，拿了可能用不上',
    itemUpgrade: '你拿了「{augment}」，做出這件才生效，優先做',
    tags: {
      cast: '技能放得更勤', as: '攻擊速度', onhit: '攻擊特效', crit: '暴擊', ap: '魔法攻擊', ad: '物理攻擊', hp: '生命值',
      resist: '雙防', heal: '回復', shield: '護盾', surv: '保命', ms: '跑速', cc: '控場', burn: '灼燒', dash: '位移',
      ult: '大絕', kill: '擊殺', support: '治療/護盾隊友', range: '攻擊距離', pen: '穿透', item: '裝備效果', pet: '召喚物', snow: '雪球',
    },
  },
  'en-US': {
    core: 'Core item for this champion ({wr}% win rate)',
    situational: 'Situational item for this champion ({wr}% win rate)',
    armorPen: 'Enemy armor is about {resist} (frontline-weighted), above a typical team; its penetration adds +{gain}% physical damage',
    magicPen: 'Enemy MR is about {resist} (frontline-weighted), above a typical team; its penetration adds +{gain}% magic damage',
    lowResist: 'Enemy resistances are low (about {resist}); penetration is worth less than usual',
    mixedDefense: 'Enemy damage is {phys}% physical / {magic}% magic; this makes you {gain}% tankier',
    wrongResist: 'Only {share}% of enemy damage is {type}; this resistance does little',
    physical: 'physical',
    magic: 'magic',
    survivalShift: 'You died {deaths} times, {diff} more than your teammates on average; defensive items weigh more',
    armor: '{share}% of enemy damage is physical; this makes you {gain}% tankier',
    magicResist: '{share}% of enemy damage is magic; this makes you {gain}% tankier',
    antiHeal: '{count} enemy champions heal a lot; buy Grievous Wounds',
    affordable: 'Affordable right now',
    component: 'Not enough gold yet; buy {name} first',
    bootsMagic: '{share}% of enemy damage is magic; take Mercury\'s Treads',
    bootsPhysical: '{share}% of enemy damage is physical; take Plated Steelcaps',
    bootsOwned: 'Boots already owned',
    augmentBase: '{wr}% win rate on this champion ({games} games)',
    augmentLowSample: 'Small sample ({games} games); treat as a hint',
    augmentNoData: 'No stats for this augment on this champion',
    augmentTrio: 'Completes a high win-rate combo with your augments ({wr}%, {games} games)',
    synergyUses: 'You have "{owned}" ({tag}); "{name}" works off exactly that',
    synergyFeeds: '"{name}" adds {tag}, which strengthens your "{owned}"',
    synergyItems: 'Your items already give {tag}; "{name}" benefits directly',
    conflict: 'Conflicts with your "{owned}": {tag} does not line up',
    survivalAugment: 'You are dying a lot this game; this adds survivability',
    snowballAhead: 'Your team is ahead; takedown-stacking effects snowball more easily',
    snowballBehind: 'Your team is behind; takedown-stacking effects are hard to stack',
    upgradeOwned: 'You already own {item}; this works immediately',
    upgradePool: 'This champion often builds {item}',
    upgradeMiss: 'This champion rarely builds {item}; it may go unused',
    itemUpgrade: 'You took "{augment}"; it only works once this is built, so prioritise it',
    tags: {
      cast: 'more frequent casts', as: 'attack speed', onhit: 'on-hit effects', crit: 'crit', ap: 'ability power', ad: 'attack damage', hp: 'health',
      resist: 'resistances', heal: 'healing', shield: 'shields', surv: 'survivability', ms: 'move speed', cc: 'crowd control', burn: 'burn', dash: 'dashes',
      ult: 'ultimate', kill: 'takedowns', support: 'ally heals/shields', range: 'attack range', pen: 'penetration', item: 'item effects', pet: 'summons', snow: 'snowball',
    },
  },
} as const

const fill = (template: string, values: Record<string, string | number>) =>
  template.replace(/\{(\w+)\}/g, (_match, key: string) => String(values[key] ?? ''))
const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max)
const round1 = (value: number) => Math.round(value * 10) / 10
const percent = (value: number) => Math.round(value * 1000) / 10

/** 场次越少越往 50% 收缩，避免几十场的 70% 胜率盖过几千场的 55%。 */
export function shrinkWinRate(winRate: number | null, games: number | null, prior = 0.5, priorGames = 300): number | null {
  if (winRate == null || !Number.isFinite(winRate)) return null
  const sample = games != null && Number.isFinite(games) && games > 0 ? games : priorGames
  return (winRate * sample + prior * priorGames) / (sample + priorGames)
}

interface CombatantEstimate {
  championId: number | null
  armor: number
  magicResist: number
  health: number
  physicalShare: number
  level: number
  /** 身上装备总价 */
  itemGold: number
  /** 威胁权重：装备越多、人头越多，他的伤害类型越该被重视 */
  weight: number
}

function itemCombat(staticData: LocalAdvisorStaticData | null, id: number): ItemCombatStats {
  return staticData?.items[id] ?? EMPTY_ITEM
}

function physicalShareFromRoles(roles: string[], attackRating: number, magicRating: number): number {
  const lower = roles.map((role) => role.toLowerCase())
  if (lower.includes('marksman') || lower.includes('assassin')) return magicRating > attackRating + 2 ? 0.35 : 0.85
  if (lower.includes('mage')) return attackRating > magicRating + 2 ? 0.6 : 0.12
  if (lower.includes('support') && !lower.includes('tank') && !lower.includes('fighter')) return 0.2
  const total = attackRating + magicRating
  return total > 0 ? clamp(attackRating / total, 0.15, 0.85) : 0.5
}

function estimateCombatant(
  combatant: { championId: number | null; level: number; itemIds: number[]; kills: number },
  input: LocalAdvisorInput,
): CombatantEstimate {
  const base = (combatant.championId != null ? input.staticData?.champions[combatant.championId] : null) ?? FALLBACK_CHAMPION_STATS
  const roles = combatant.championId != null ? input.rolesByChampionId[combatant.championId] ?? base.tags : base.tags
  let armor = statAtLevel(base.armor, base.armorPerLevel, combatant.level)
  let magicResist = statAtLevel(base.magicResist, base.magicResistPerLevel, combatant.level)
  let health = statAtLevel(base.hp, base.hpPerLevel, combatant.level)
  let attackGold = 0
  let magicGold = 0
  let totalGold = 0
  for (const id of combatant.itemIds) {
    const stats = itemCombat(input.staticData, id)
    armor += stats.armor
    magicResist += stats.magicResist
    health += stats.health
    totalGold += stats.goldTotal
    if (stats.attackDamage > 0 || stats.lethality > 0 || stats.armorPenPercent > 0) attackGold += stats.goldTotal
    if (stats.abilityPower > 0 || stats.magicPenFlat > 0 || stats.magicPenPercent > 0) magicGold += stats.goldTotal
  }
  const byRoles = (combatant.championId != null ? CHAMPION_PHYSICAL_SHARE[combatant.championId] : undefined)
    ?? physicalShareFromRoles(roles, base.attackRating, base.magicRating)
  // 装备比定位更说明问题：买了多少输出装，就按输出装的比例修正物理/魔法倾向。
  const damageGold = attackGold + magicGold
  const itemWeight = clamp(damageGold / 6000, 0, 0.8)
  const physicalShare = damageGold > 0
    ? byRoles * (1 - itemWeight) + (attackGold / damageGold) * itemWeight
    : byRoles
  return {
    championId: combatant.championId,
    armor, magicResist, health, physicalShare,
    level: combatant.level, itemGold: totalGold,
    weight: 1 + totalGold / 6000 + combatant.kills / 10,
  }
}

function inferDamageType(input: LocalAdvisorInput, ownItems: number[]): DamageType {
  const base = input.staticData?.champions[input.champion.id] ?? FALLBACK_CHAMPION_STATS
  const roles = input.champion.roles.length ? input.champion.roles : base.tags
  let attackGold = 0
  let magicGold = 0
  let tankGold = 0
  for (const id of ownItems) {
    const stats = itemCombat(input.staticData, id)
    if (stats.attackDamage > 0 || stats.lethality > 0 || stats.armorPenPercent > 0) attackGold += stats.goldTotal
    else if (stats.abilityPower > 0 || stats.magicPenFlat > 0 || stats.magicPenPercent > 0) magicGold += stats.goldTotal
    else if (stats.armor > 0 || stats.magicResist > 0 || stats.health > 0) tankGold += stats.goldTotal
  }
  const combat = input.snapshot.combat?.me
  // 面板法强明显时直接判 AP（例如走 AP 的战士/坦克）。
  if ((combat?.abilityPower ?? 0) >= 120 && magicGold >= attackGold) return 'ap'
  const committed = attackGold + magicGold + tankGold
  if (committed >= 2500) {
    if (tankGold > attackGold + magicGold) return 'tank'
    if (attackGold > 0 && magicGold > 0 && Math.min(attackGold, magicGold) / Math.max(attackGold, magicGold) > 0.6) return 'hybrid'
    if (attackGold !== magicGold) return attackGold > magicGold ? 'ad' : 'ap'
  }
  const physicalShare = CHAMPION_PHYSICAL_SHARE[input.champion.id] ?? physicalShareFromRoles(roles, base.attackRating, base.magicRating)
  const lower = roles.map((role) => role.toLowerCase())
  if (lower[0] === 'tank') return 'tank'
  if (physicalShare >= 0.65) return 'ad'
  if (physicalShare <= 0.35) return 'ap'
  return 'hybrid'
}

const DAMAGE_WEIGHTS: Record<DamageType, { physical: number; magic: number }> = {
  ad: { physical: 1, magic: 0.1 },
  ap: { physical: 0.15, magic: 1 },
  hybrid: { physical: 0.6, magic: 0.6 },
  tank: { physical: 0.5, magic: 0.5 },
}

/**
 * 「我打谁」的目标权重：一半人人平等，一半压在最肉的两个人身上。
 * 肉的程度按我的伤害类型算有效生命（物理看护甲、魔法看魔抗）。
 */
export function targetWeights(enemies: Array<{ health: number; armor: number; magicResist: number }>, myPhysicalShare: number): number[] {
  const count = enemies.length
  if (!count) return []
  const toughness = enemies.map((enemy) => effectiveHealth(enemy.health, enemy.armor, enemy.magicResist, myPhysicalShare))
  const frontline = toughness
    .map((value, index) => ({ value, index }))
    .sort((left, right) => right.value - left.value)
    .slice(0, Math.min(2, count))
  const weights = new Array<number>(count).fill(0.5 / count)
  for (const entry of frontline) weights[entry.index] += 0.5 / frontline.length
  return weights
}

function weightedMultiplier(resists: number[], weights: number[], pen: Penetration): number {
  if (!resists.length) return 1
  return resists.reduce((sum, resist, index) => sum + damageMultiplierAfterPen(resist, pen) * (weights[index] ?? 0), 0)
}

const weightedAverage = (values: number[], weights: number[]) =>
  values.reduce((sum, value, index) => sum + value * (weights[index] ?? 0), 0)

/**
 * 输出/生存的比例。返回「生存占比」0.25~0.8：
 * 脆皮输出（射手/法师/刺客）0.3，坦克 0.7，其余 0.5；这局死得比队友平均多 2 次以上再往生存挪。
 */
export function survivalStance(damageType: DamageType, roles: string[], deaths: number | null, allyAverageDeaths: number | null) {
  const lower = roles.map((role) => role.toLowerCase())
  let share = 0.5
  if (damageType === 'tank') share = 0.7
  else if (lower.some((role) => role === 'marksman' || role === 'mage' || role === 'assassin') && !lower.includes('tank')) share = 0.3
  const diff = deaths != null && allyAverageDeaths != null ? deaths - allyAverageDeaths : 0
  // 每多死 1 次（超过 2 次的部分）+0.05，最多 +0.2。
  const shift = clamp((diff - 2) * 0.05 + (diff >= 2 ? 0.05 : 0), 0, 0.2)
  return { share: clamp(share + shift, 0.25, 0.8), shifted: shift > 0, diff }
}

/**
 * 「一般阵容」的参照值：同等级、花了同样多钱的普通英雄大概有多少护甲/魔抗。
 * 每 1000 金币买到的护甲 2.3 / 魔抗 1.3 来自本机 6630 条终局出装记录的平均值（只是描述性统计，不涉及胜负）。
 * 装备胜率里已经包含了「穿透装平均能打出的效果」，所以针对分只算「比一般阵容多/少出来的那部分」，避免重复计算。
 */
const TYPICAL_ARMOR_PER_1000_GOLD = 2.3
const TYPICAL_MAGIC_RESIST_PER_1000_GOLD = 1.3
function typicalResists(enemies: CombatantEstimate[]) {
  const base = FALLBACK_CHAMPION_STATS
  return {
    armors: enemies.map((enemy) => statAtLevel(base.armor, base.armorPerLevel, enemy.level) + enemy.itemGold / 1000 * TYPICAL_ARMOR_PER_1000_GOLD),
    magicResists: enemies.map((enemy) => statAtLevel(base.magicResist, base.magicResistPerLevel, enemy.level) + enemy.itemGold / 1000 * TYPICAL_MAGIC_RESIST_PER_1000_GOLD),
    weights: enemies.map(() => 1 / Math.max(enemies.length, 1)),
  }
}

function collectPenetration(staticData: LocalAdvisorStaticData | null, itemIds: number[]) {
  const armorPercent: number[] = []
  const magicPercent: number[] = []
  let lethality = 0
  let magicFlat = 0
  for (const id of itemIds) {
    const stats = itemCombat(staticData, id)
    if (stats.armorPenPercent > 0) armorPercent.push(stats.armorPenPercent)
    if (stats.magicPenPercent > 0) magicPercent.push(stats.magicPenPercent)
    lethality += stats.lethality
    magicFlat += stats.magicPenFlat
  }
  return {
    armor: { percent: stackPercentPenetration(armorPercent), flat: lethality } satisfies Penetration,
    magic: { percent: stackPercentPenetration(magicPercent), flat: magicFlat } satisfies Penetration,
  }
}

function buildEnemyProfile(enemies: CombatantEstimate[], input: LocalAdvisorInput) {
  const totalWeight = enemies.reduce((sum, enemy) => sum + enemy.weight, 0)
  const adShare = totalWeight > 0
    ? enemies.reduce((sum, enemy) => sum + enemy.physicalShare * enemy.weight, 0) / totalWeight
    : 0.5
  const ids = input.snapshot.request.enemyChampions ?? enemies.map((enemy) => enemy.championId).filter((id): id is number => id != null)
  const rolesOf = (id: number) => (input.rolesByChampionId[id] ?? input.staticData?.champions[id]?.tags ?? []).map((role) => role.toLowerCase())
  const tankCount = ids.filter((id) => rolesOf(id).includes('tank')).length
  const highHealCount = ids.filter((id) => HIGH_HEAL_CHAMPIONS.has(id)).length
  const heavyShieldCount = ids.filter((id) => HEAVY_SHIELD_CHAMPIONS.has(id)).length
  const burstCount = ids.filter((id) => rolesOf(id).some((role) => role === 'assassin' || role === 'mage')).length
  const burstThreat: 'high' | 'medium' | 'low' = burstCount >= 3 ? 'high' : burstCount >= 2 ? 'medium' : 'low'
  const threats: string[] = []
  if (tankCount >= 2) threats.push('heavy_frontline')
  if (highHealCount >= 2) threats.push('high_heal')
  if (heavyShieldCount >= 2) threats.push('heavy_shield')
  if (burstThreat === 'high') threats.push('high_burst')
  if (adShare >= 0.65) threats.push('ad_heavy')
  else if (adShare <= 0.35) threats.push('ap_heavy')
  else threats.push('mixed_damage')
  return {
    sampleSize: ids.length, adShare: Math.round(adShare * 100) / 100, apShare: Math.round((1 - adShare) * 100) / 100,
    tankCount, highHealCount, heavyShieldCount, burstThreat, threats,
  }
}

function scoreItems(
  input: LocalAdvisorInput,
  enemies: CombatantEstimate[],
  enemyProfile: ReturnType<typeof buildEnemyProfile>,
  damageType: DamageType,
): { nextItems: LiveAdvisorNextItem[]; boots: LiveAdvisorBootsRecommendation | null } {
  const text = TEXT[input.locale]
  const owned = new Set(input.snapshot.combat?.me.itemIds ?? input.snapshot.request.myItems ?? [])
  const gold = input.snapshot.request.gold ?? null
  const staticData = input.staticData
  const ownedPen = collectPenetration(staticData, [...owned])
  const armors = enemies.map((enemy) => enemy.armor)
  const magicResists = enemies.map((enemy) => enemy.magicResist)
  const weights = DAMAGE_WEIGHTS[damageType]
  const myPhysicalShare = weights.physical / (weights.physical + weights.magic)
  const focus = targetWeights(enemies, myPhysicalShare)
  const avgArmor = weightedAverage(armors, focus)
  const avgMagicResist = weightedAverage(magicResists, focus)
  const me = input.snapshot.combat?.me
  const stance = survivalStance(damageType, input.champion.roles, me?.deaths ?? null, input.snapshot.combat?.allyAverageDeaths ?? null)
  // 生存占比 0.5 时两边都是 1 倍；脆皮输出 1.4 / 生存 0.6，坦克反过来。
  const offenseFactor = 2 * (1 - stance.share)
  const defenseFactor = 2 * stance.share
  const myArmor = me?.armor ?? 60
  const myMagicResist = me?.magicResist ?? 45
  const myHealth = me?.maxHealth ?? 1800
  const physShareEnemy = enemyProfile.adShare
  const currentEhp = effectiveHealth(myHealth, myArmor, myMagicResist, physShareEnemy)
  const neutralEhp = effectiveHealth(myHealth, myArmor, myMagicResist, 0.5)
  const typical = typicalResists(enemies)

  // 已选海克斯绑定的装备（「升级：无尽之刃」→ 无尽之刃）：没做出来就不生效，所以要优先做。
  const upgradeTargets = new Map<number, string>()
  for (const augmentId of input.snapshot.request.myAugments ?? []) {
    for (const itemId of AUGMENT_FEATURES[augmentId]?.items ?? []) {
      if (!owned.has(itemId)) upgradeTargets.set(itemId, input.augments[augmentId]?.name ?? String(augmentId))
    }
  }
  // 绑定的装备即使不在本英雄的常用出装里，也要进候选。
  const candidates = [...input.itemStats]
  for (const itemId of upgradeTargets.keys()) {
    if (!candidates.some((stat) => stat.id === itemId)) candidates.push({ id: itemId, games: null, winRate: null, pickRate: null, core: false })
  }

  const scored: LiveAdvisorNextItem[] = []
  for (const stat of candidates) {
    const meta = input.itemMeta[stat.id]
    if (!meta || owned.has(stat.id) || BOOT_IDS.has(stat.id) || meta.categories.includes('Boots')) continue
    const combat = itemCombat(staticData, stat.id)
    const reasons: string[] = []
    const tags: string[] = []
    const shrunk = shrinkWinRate(stat.winRate, stat.games)
    let score = 50
    if (shrunk != null) score += (shrunk - 0.5) * 250
    score += clamp(stat.pickRate ?? 0, 0, 0.7) * 25
    if (stat.winRate != null) {
      reasons.push(fill(stat.core ? text.core : text.situational, { wr: percent(stat.winRate) }))
    }
    let matchup = 0

    // 进攻：只算这件装备里「穿透」带来的额外伤害，面板属性的价值已经体现在胜率里。
    const hasArmorPen = combat.armorPenPercent > 0 || combat.lethality > 0
    const hasMagicPen = combat.magicPenPercent > 0 || combat.magicPenFlat > 0
    if (hasArmorPen && enemies.length) {
      const withItem: Penetration = {
        percent: stackPercentPenetration([ownedPen.armor.percent, combat.armorPenPercent]),
        flat: ownedPen.armor.flat + combat.lethality,
      }
      const gain = weightedMultiplier(armors, focus, withItem) / weightedMultiplier(armors, focus, ownedPen.armor) - 1
      const usual = weightedMultiplier(typical.armors, typical.weights, withItem) / weightedMultiplier(typical.armors, typical.weights, ownedPen.armor) - 1
      const extra = gain - usual
      matchup += extra * 100 * 1.2 * weights.physical * (extra > 0 ? offenseFactor : 1)
      if (extra >= 0.03 && weights.physical >= 0.5) {
        reasons.push(fill(text.armorPen, { resist: Math.round(avgArmor), gain: percent(gain) }))
        tags.push('armor_pen')
      } else if (extra <= -0.03 && weights.physical >= 0.5) reasons.push(fill(text.lowResist, { resist: Math.round(avgArmor) }))
    }
    if (hasMagicPen && enemies.length) {
      const withItem: Penetration = {
        percent: stackPercentPenetration([ownedPen.magic.percent, combat.magicPenPercent]),
        flat: ownedPen.magic.flat + combat.magicPenFlat,
      }
      const gain = weightedMultiplier(magicResists, focus, withItem) / weightedMultiplier(magicResists, focus, ownedPen.magic) - 1
      const usual = weightedMultiplier(typical.magicResists, typical.weights, withItem) / weightedMultiplier(typical.magicResists, typical.weights, ownedPen.magic) - 1
      const extra = gain - usual
      matchup += extra * 100 * 1.2 * weights.magic * (extra > 0 ? offenseFactor : 1)
      if (extra >= 0.03 && weights.magic >= 0.5) {
        reasons.push(fill(text.magicPen, { resist: Math.round(avgMagicResist), gain: percent(gain) }))
        tags.push('magic_pen')
      } else if (extra <= -0.03 && weights.magic >= 0.5) reasons.push(fill(text.lowResist, { resist: Math.round(avgMagicResist) }))
    }

    // 防御：这件装备让有效生命涨多少。针对分 = 按对面真实伤害占比算的涨幅 − 按物理魔法各半算的涨幅，
    // 也就是「这件的抗性类型对不对路」；纯生命装两边一样，不加不减。
    if (combat.armor > 0 || combat.magicResist > 0) {
      const withHealth = myHealth + combat.health
      const gain = currentEhp > 0
        ? effectiveHealth(withHealth, myArmor + combat.armor, myMagicResist + combat.magicResist, physShareEnemy) / currentEhp - 1
        : 0
      const neutralGain = neutralEhp > 0
        ? effectiveHealth(withHealth, myArmor + combat.armor, myMagicResist + combat.magicResist, 0.5) / neutralEhp - 1
        : 0
      const fit = clamp((gain - neutralGain) * 100 * 0.8, -18, 18)
      // 对路的防御装按生存比例放大；不对路的照常扣分，不因为「偏输出」就少扣。
      matchup += fit > 0 ? fit * defenseFactor : fit
      // 这局死得比队友多：不管对不对路，能多扛的装备都额外加分。
      if (stance.shifted) {
        matchup += clamp(gain * 100 * 0.25, 0, 10)
        reasons.push(fill(text.survivalShift, { deaths: me?.deaths ?? 0, diff: round1(stance.diff) }))
      }
      const armorItem = combat.armor > combat.magicResist
      const share = armorItem ? physShareEnemy : 1 - physShareEnemy
      if (share >= 0.55) {
        reasons.push(fill(armorItem ? text.armor : text.magicResist, { share: Math.round(share * 100), gain: percent(gain) }))
        tags.push(armorItem ? 'armor' : 'magic_resist')
      } else if (share <= 0.35) {
        reasons.push(fill(text.wrongResist, { share: Math.round(share * 100), type: armorItem ? text.physical : text.magic }))
      } else {
        reasons.push(fill(text.mixedDefense, {
          phys: Math.round(physShareEnemy * 100), magic: Math.round((1 - physShareEnemy) * 100), gain: percent(gain),
        }))
      }
    }

    // 针对：对面回复多 → 重伤。
    const antiHeal = ANTI_HEAL_ITEMS.has(stat.id)
    if (antiHeal && enemyProfile.highHealCount >= 2) {
      matchup += 6 + enemyProfile.highHealCount * 3
      reasons.push(fill(text.antiHeal, { count: enemyProfile.highHealCount }))
      tags.push('anti_heal')
    }

    score += matchup
    const upgradeFor = upgradeTargets.get(stat.id)
    if (upgradeFor) {
      // 固定加分：对面抗性极高时，穿透装的针对分仍然可以超过它。
      score += 14
      reasons.unshift(fill(text.itemUpgrade, { augment: upgradeFor }))
      tags.push('augment_upgrade')
    }
    const priceTotal = meta.priceTotal ?? (combat.goldTotal || null)
    let componentTip: LiveAdvisorNextItem['componentTip']
    if (gold != null && priceTotal != null) {
      if (gold >= priceTotal) reasons.push(text.affordable)
      else {
        const affordable = meta.from
          .map((id) => ({ id, meta: input.itemMeta[id], price: input.itemMeta[id]?.priceTotal ?? itemCombat(staticData, id).goldTotal }))
          .filter((component) => component.meta && component.price > 0 && component.price <= gold && !owned.has(component.id))
          .sort((left, right) => right.price - left.price)[0]
        if (affordable?.meta) {
          componentTip = {
            id: affordable.id, name: affordable.meta.name, iconUrl: affordable.meta.iconUrl,
            priceTotal: affordable.price, reason: fill(text.component, { name: affordable.meta.name }),
          }
        }
      }
    }
    const priority: LiveAdvisorNextItem['priority'] = matchup >= 14 ? 'urgent_counter' : matchup >= 7 ? 'counter' : stat.core || upgradeFor ? 'core' : 'situational'
    scored.push({
      id: stat.id, name: meta.name, iconUrl: meta.iconUrl, priceTotal,
      priority, score: round1(clamp(score, 0, 100)), tags, reasons: reasons.slice(0, 4),
      ...(componentTip ? { componentTip } : {}),
    })
  }
  scored.sort((left, right) => right.score - left.score)

  // 鞋子：按对面伤害类型给一个明确建议；已经有成品鞋就不再推荐。
  const ownedBootsId = [...owned].find((id) => BOOT_IDS.has(id) && id !== 1001) ?? null
  let boots: LiveAdvisorBootsRecommendation | null = null
  const bootsId = physShareEnemy <= 0.42 ? MERCURY_TREADS : physShareEnemy >= 0.62 ? PLATED_STEELCAPS : null
  const bootsMeta = bootsId != null ? input.itemMeta[bootsId] : null
  if (bootsId != null && bootsMeta && damageType !== 'ap' && damageType !== 'ad') {
    boots = {
      id: bootsId, name: bootsMeta.name, iconUrl: bootsMeta.iconUrl,
      alreadyOwned: ownedBootsId === bootsId, ownedBootsId,
      note: ownedBootsId != null
        ? text.bootsOwned
        : fill(bootsId === MERCURY_TREADS ? text.bootsMagic : text.bootsPhysical, {
            share: Math.round((bootsId === MERCURY_TREADS ? 1 - physShareEnemy : physShareEnemy) * 100),
          }),
    }
  }
  return { nextItems: scored.slice(0, clamp(input.maxNextItems ?? 3, 1, 8)), boots }
}

const SURVIVAL_TAGS: AugmentTag[] = ['hp', 'resist', 'shield', 'heal', 'surv']
// 联动分：泛用属性（技能频率、法强、攻击力、移速）分低，专门的机制（暴击、攻击特效、护盾……）分高。
const tagWeight = (tag: AugmentTag) => (tag === 'cast' ? 4 : tag === 'ap' || tag === 'ad' || tag === 'ms' ? 3 : 6)

/** 我身上的装备已经提供了哪些特征。 */
function itemProvidedTags(staticData: LocalAdvisorStaticData | null, itemIds: number[]): Set<AugmentTag> {
  const total = { crit: 0, as: 0, ap: 0, ad: 0, hp: 0, resist: 0 }
  for (const id of itemIds) {
    const stats = itemCombat(staticData, id)
    total.crit += stats.critChance ?? 0
    total.as += stats.attackSpeed ?? 0
    total.ap += stats.abilityPower
    total.ad += stats.attackDamage
    total.hp += stats.health
    total.resist += stats.armor + stats.magicResist
  }
  const provided = new Set<AugmentTag>()
  if (total.crit >= 0.25) provided.add('crit')
  if (total.as >= 0.3) provided.add('as')
  if (total.ap >= 120) provided.add('ap')
  if (total.ad >= 80) provided.add('ad')
  if (total.hp >= 600) provided.add('hp')
  if (total.resist >= 80) provided.add('resist')
  return provided
}

/**
 * 候选海克斯和「我已经有的东西」搭不搭：
 *   · 它靠的东西我已有的海克斯/装备正好提供 → 加分；
 *   · 它带来的东西正好是我已有海克斯需要的 → 加分；
 *   · 一方会把另一方依赖的属性转化掉 → 扣分；
 *   · 绑定装备的（升级类）：已有或常出 → 加分，这英雄不出 → 扣分；
 *   · 这局死得多 → 保命类加分；优势/劣势 → 靠击杀叠层的加/减分。
 */
function augmentFit(
  id: number,
  input: LocalAdvisorInput,
  context: { stanceShifted: boolean; ownedItems: number[] },
): { synergy: number; adjustment: number; reasons: string[]; warnings: string[] } {
  const text = TEXT[input.locale]
  const candidate = AUGMENT_FEATURES[id]
  const result = { synergy: 0, adjustment: 0, reasons: [] as string[], warnings: [] as string[] }
  if (!candidate) return result
  const name = input.augments[id]?.name ?? String(id)
  const tagName = (tag: AugmentTag) => text.tags[tag]

  for (const ownedId of input.snapshot.request.myAugments ?? []) {
    const owned = AUGMENT_FEATURES[ownedId]
    if (!owned || ownedId === id) continue
    const ownedName = input.augments[ownedId]?.name ?? String(ownedId)
    const clash = (candidate.removes ?? []).find((tag) => owned.wants.includes(tag))
      ?? (owned.removes ?? []).find((tag) => candidate.wants.includes(tag))
    if (clash) {
      result.synergy -= 8
      result.warnings.push(fill(text.conflict, { owned: ownedName, tag: tagName(clash) }))
    }
    for (const tag of candidate.wants) {
      if (!owned.gives.includes(tag) || tag === clash) continue
      result.synergy += tagWeight(tag)
      result.reasons.push(fill(text.synergyUses, { owned: ownedName, tag: tagName(tag), name }))
    }
    for (const tag of candidate.gives) {
      if (!owned.wants.includes(tag) || tag === clash) continue
      result.synergy += tagWeight(tag) * 0.8
      result.reasons.push(fill(text.synergyFeeds, { owned: ownedName, tag: tagName(tag), name }))
    }
  }

  const fromItems = itemProvidedTags(input.staticData, context.ownedItems)
  let itemPoints = 0
  for (const tag of candidate.wants) {
    if (!fromItems.has(tag)) continue
    itemPoints += 4
    result.reasons.push(fill(text.synergyItems, { tag: tagName(tag), name }))
  }
  result.synergy += Math.min(itemPoints, 6)
  result.synergy = clamp(result.synergy, -12, 16)

  if (candidate.items?.length) {
    const itemName = (itemId: number) => input.itemMeta[itemId]?.name ?? String(itemId)
    const have = candidate.items.filter((itemId) => context.ownedItems.includes(itemId))
    const usual = candidate.items.filter((itemId) => input.itemStats.some((stat) => stat.id === itemId))
    const reachable = candidate.itemsAll
      ? candidate.items.every((itemId) => have.includes(itemId) || usual.includes(itemId))
      : have.length + usual.length > 0
    if (!reachable) {
      result.adjustment -= 10
      result.warnings.push(fill(text.upgradeMiss, { item: candidate.items.map(itemName).join(' / ') }))
    } else if (have.length) {
      result.adjustment += candidate.itemsAll && have.length < candidate.items.length ? 5 : 10
      result.reasons.unshift(fill(text.upgradeOwned, { item: have.map(itemName).join(' / ') }))
    } else {
      const pickRate = Math.max(...usual.map((itemId) => input.itemStats.find((stat) => stat.id === itemId)?.pickRate ?? 0))
      result.adjustment += 2 + clamp(pickRate, 0, 0.6) * 10
      result.reasons.unshift(fill(text.upgradePool, { item: usual.map(itemName).join(' / ') }))
    }
  }

  if (context.stanceShifted && candidate.gives.some((tag) => SURVIVAL_TAGS.includes(tag))) {
    result.adjustment += 5
    result.reasons.push(text.survivalAugment)
  }
  if (candidate.wants.includes('kill')) {
    const advantage = input.snapshot.request.gameState?.advantage
    if (advantage === 'ahead') { result.adjustment += 4; result.reasons.push(text.snowballAhead) }
    else if (advantage === 'behind') { result.adjustment -= 4; result.warnings.push(text.snowballBehind) }
  }
  return result
}

function scoreAugments(
  input: LocalAdvisorInput,
  context: { stanceShifted: boolean; ownedItems: number[] },
): NonNullable<LiveAdvisorResponse['augmentRecommendation']> | undefined {
  const candidates = input.snapshot.request.candidateAugments ?? []
  if (!candidates.length) return undefined
  const text = TEXT[input.locale]
  const owned = input.snapshot.request.myAugments ?? []
  const prior = input.champion.winRate ?? 0.5
  const results: LiveAdvisorAugmentCandidate[] = candidates.map((id) => {
    const stat = input.augments[id]
    const reasons: string[] = []
    const warnings: string[] = []
    const found = Boolean(stat) && stat!.winRate != null
    let baseline = 45
    if (found) {
      const shrunk = shrinkWinRate(stat!.winRate, stat!.games, prior, 200) ?? prior
      // 以本英雄平均胜率为 50 分，每高 1% 胜率 +4 分。
      baseline = clamp(50 + (shrunk - prior) * 400, 5, 95)
      reasons.push(fill(text.augmentBase, { wr: percent(stat!.winRate!), games: stat!.games ?? 0 }))
      if ((stat!.games ?? 0) < 150) warnings.push(fill(text.augmentLowSample, { games: stat!.games ?? 0 }))
    } else warnings.push(text.augmentNoData)

    // 和已选海克斯凑组合：组合里包含候选，且其余至少有一个已经选了。
    let synergy = 0
    const matchedTrios: LiveAdvisorAugmentCandidate['matchedTrios'] = []
    for (const trio of input.trios) {
      if (!trio.augmentIds.includes(id) || trio.winRate == null) continue
      const overlap = trio.augmentIds.filter((other) => other !== id && owned.includes(other)).length
      if (overlap === 0) continue
      const shrunk = shrinkWinRate(trio.winRate, trio.games, prior, 150) ?? prior
      const bonus = clamp((shrunk - prior) * 100 * (overlap >= 2 ? 1.6 : 0.8), 0, 16)
      if (bonus > synergy) synergy = bonus
      matchedTrios.push({
        augments: trio.augmentIds.map((other) => input.augments[other]?.name ?? String(other)),
        winRatePercent: percent(trio.winRate), games: trio.games ?? 0,
      })
      if (bonus >= 2) reasons.push(fill(text.augmentTrio, { wr: percent(trio.winRate), games: trio.games ?? 0 }))
    }
    // 海克斯之间、海克斯和装备之间的联动（按特征表判断），理由放在胜率前面。
    const fit = augmentFit(id, input, context)
    synergy = clamp(synergy + fit.synergy, -12, 24)
    reasons.unshift(...fit.reasons)
    warnings.unshift(...fit.warnings)
    return {
      found, id, name: stat?.name ?? String(id), rarity: stat?.rarity ?? null, iconUrl: stat?.iconUrl ?? null,
      totalScore: round1(clamp(baseline + synergy + fit.adjustment, 0, 100)),
      verdict: 'unknown' as LiveAdvisorAugmentCandidate['verdict'],
      stats: stat ? {
        rank: stat.rank, tier: stat.tier,
        winRatePercent: stat.winRate != null ? percent(stat.winRate) : null, games: stat.games,
      } : null,
      breakdown: { baseline: round1(baseline), synergyWithOwned: round1(synergy), matchupAdjustment: round1(fit.adjustment) },
      matchedTrios: matchedTrios.slice(0, 3),
      reasons: [...new Set(reasons)].slice(0, 3),
      warnings,
    }
  })
  const ranked = results.filter((candidate) => candidate.found).sort((left, right) => right.totalScore - left.totalScore)
  const best = ranked[0] ?? null
  for (const candidate of results) {
    if (!candidate.found) candidate.verdict = 'unknown'
    else if (candidate === best) candidate.verdict = 'best'
    else if (candidate.totalScore >= 58 && best && best.totalScore - candidate.totalScore <= 6) candidate.verdict = 'strong'
    else if (candidate.totalScore < 45) candidate.verdict = 'skip'
    else candidate.verdict = 'situational'
  }
  results.sort((left, right) => right.totalScore - left.totalScore)
  return { bestId: best?.id ?? null, candidates: results }
}

export function computeLocalAdvice(input: LocalAdvisorInput): LiveAdvisorResponse {
  const startedAt = input.startedAt ?? Date.now()
  const request = input.snapshot.request
  const mode = input.mode ?? 'both'
  const combat = input.snapshot.combat
  const enemyCombatants = combat?.enemies.length
    ? combat.enemies
    // 没有逐人数据（例如选人阶段）时按英雄名单估一个中期状态。
    : (request.enemyChampions ?? []).map((championId) => ({ championId, level: 9, itemIds: [], kills: 0 }))
  const enemies = enemyCombatants.map((enemy) => estimateCombatant(enemy, input))
  const enemyProfile = buildEnemyProfile(enemies, input)
  const ownItems = combat?.me.itemIds ?? request.myItems ?? []
  const damageType = inferDamageType(input, ownItems)

  const allyIds = request.allyChampions ?? []
  const allyRoles = allyIds.map((id) => (input.rolesByChampionId[id] ?? []).map((role) => role.toLowerCase()))
  const hasFrontline = damageType === 'tank' || allyRoles.some((roles) => roles.includes('tank'))
  const allyPhysical = allyIds.length
    ? allyIds.reduce((sum, id) => {
        const base = input.staticData?.champions[id] ?? FALLBACK_CHAMPION_STATS
        return sum + (CHAMPION_PHYSICAL_SHARE[id] ?? physicalShareFromRoles(input.rolesByChampionId[id] ?? base.tags, base.attackRating, base.magicRating))
      }, 0) / allyIds.length
    : 0.5

  const items = mode === 'augments' ? null : scoreItems(input, enemies, enemyProfile, damageType)
  const stance = survivalStance(damageType, input.champion.roles, combat?.me.deaths ?? null, combat?.allyAverageDeaths ?? null)
  const augments = mode === 'items' ? undefined : scoreAugments(input, { stanceShifted: stance.shifted, ownedItems: ownItems })
  const hasStatic = Boolean(input.staticData)
  const confidence: LiveAdvisorResponse['meta']['confidence'] =
    hasStatic && combat?.enemies.length ? 'high' : hasStatic || combat?.enemies.length ? 'medium' : 'low'

  return {
    meta: {
      locale: input.locale,
      gamePatch: input.gamePatch ?? null,
      publicPatch: input.gamePatch ?? null,
      dataVersion: input.dataVersion ?? null,
      engineVersion: LOCAL_ADVISOR_ENGINE_VERSION,
      confidence,
      phase: request.gameState?.phase ?? 'mid',
      advantage: request.gameState?.advantage ?? 'even',
      latencyMs: Math.max(0, Date.now() - startedAt),
    },
    champion: { id: input.champion.id, name: input.champion.name, alias: input.champion.alias, damageType },
    matchSummary: {
      enemyProfile,
      allyProfile: {
        sampleSize: allyIds.length, hasFrontline,
        adShare: Math.round(allyPhysical * 100) / 100, apShare: Math.round((1 - allyPhysical) * 100) / 100,
        gaps: hasFrontline ? [] : ['no_frontline'],
      },
      matchedBuildPath: null,
    },
    ...(augments ? { augmentRecommendation: augments } : {}),
    ...(items ? { itemRecommendation: { nextItems: items.nextItems, bootsRecommendation: items.boots } } : {}),
    sourceUrl: '',
  }
}
