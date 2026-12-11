/**
 * fork：每个海克斯「是干什么的」特征表，用来判断海克斯之间、海克斯和装备之间搭不搭。
 * 由人工读本机 234 条海克斯描述后打的标签（不是统计结果），所以可能有漏标或标错——
 * 打的时候发现哪对联动没识别出来，在这里改一行就行。没列出的海克斯表示没有明显的联动特征。
 *
 *   gives   它带来什么（例如 cast = 技能放得更勤，crit = 暴击几率）
 *   wants   它靠什么才更强（例如 cast = 每次放技能触发，kill = 靠击杀/助攻叠层）
 *   removes 它会把什么变没（例如「纯粹主义者 - 术师」把攻速全转成技能急速）
 *   items   绑定的装备（「升级：无尽之刃」→ 无尽之刃）；itemsAll = 这些装备要凑齐才生效
 */
export type AugmentTag =
  | 'cast' | 'as' | 'onhit' | 'crit' | 'ap' | 'ad' | 'hp' | 'resist' | 'heal' | 'shield' | 'surv' | 'ms'
  | 'cc' | 'burn' | 'dash' | 'ult' | 'kill' | 'support' | 'range' | 'pen' | 'item' | 'pet' | 'snow'

export interface AugmentFeature {
  gives: AugmentTag[]
  wants: AugmentTag[]
  removes?: AugmentTag[]
  items?: number[]
  itemsAll?: boolean
}

const tags = (value: string): AugmentTag[] => (value ? value.split(' ') as AugmentTag[] : [])
const feature = (gives: string, wants: string, removes = '', items: number[] = [], itemsAll = false): AugmentFeature => ({
  gives: tags(gives), wants: tags(wants),
  ...(removes ? { removes: tags(removes) } : {}),
  ...(items.length ? { items } : {}),
  ...(itemsAll ? { itemsAll: true } : {}),
})

export const AUGMENT_FEATURES: Record<number, AugmentFeature> = {
  1001: feature('ap ad resist', ''), // 泰坦的坚决
  1002: feature('item', 'item'), // 尖端发明家
  1004: feature('cast heal shield', 'cast', 'ult'), // 回归基本功
  1005: feature('ms', 'support'), // 喂呜喂呜
  1007: feature('ad', 'ad'), // 大力
  1011: feature('surv', 'ult'), // 你摸不到
  1013: feature('hp', ''), // 星界躯体
  1015: feature('', 'heal'), // 死亡之环
  1018: feature('shield', 'cc'), // 巨像的勇气
  1019: feature('cast', 'dash'), // 全凭身法
  1020: feature('heal', ''), // 黎明使者的坚决
  1022: feature('as', ''), // 灵巧
  1026: feature('', 'ms'), // 唯快不破
  1027: feature('', 'dash'), // 大地苏醒
  1028: feature('', 'as burn'), // 侵蚀
  1029: feature('onhit', 'onhit cast'), // 虚幻武器
  1030: feature('cast', 'ap'), // 尤里卡
  1034: feature('surv', ''), // 防护面纱
  1036: feature('burn', 'as'), // 火上浇油
  1037: feature('', 'heal shield support'), // 急救用具
  1041: feature('hp ap ad', ''), // 歌利亚巨人
  1045: feature('burn cast', 'cast burn'), // 炼狱导管
  1047: feature('crit', 'as'), // 关键暴击
  1048: feature('crit', 'cast crit'), // 珠光护手
  1051: feature('', 'as'), // 点亮他们！
  1054: feature('ap ad', 'as cast'), // 物法皆修
  1056: feature('hp', ''), // 由心及物
  1057: feature('shield', ''), // 山脉龙魂
  1058: feature('cast', 'onhit as'), // 秘术冲拳
  1060: feature('heal', ''), // 海洋龙魂
  1063: feature('resist', 'dash'), // 狂徒豪气
  1067: feature('heal', 'cast'), // 活力焕发
  1068: feature('cast', ''), // 循环往复
  1071: feature('range', 'as'), // 更万用的瞄准镜
  1072: feature('', 'cast'), // 炽烈黎明
  1073: feature('ms', 'dash'), // 暗影疾奔
  1074: feature('surv', 'as'), // 缩小射线
  1076: feature('', 'support'), // 天音爆
  1077: feature('crit heal', 'crit as'), // 灵魂虹吸
  1079: feature('as heal', 'as'), // 战争交响乐
  1080: feature('crit surv', 'crit'), // 会心防御
  1081: feature('ms as', 'as'), // 踢踏舞
  1084: feature('pen', ''), // 穿针引线
  1087: feature('onhit', 'onhit as'), // 台风
  1088: feature('', 'ult'), // 终极刷新
  1092: feature('crit', 'crit burn item'), // 易损
  1095: feature('', 'support'), // 风语者的祝福
  1097: feature('ap', ''), // 巫师式思考
  1098: feature('ms', ''), // 急急小子
  1103: feature('cast', ''), // 面包和黄油
  1104: feature('', 'pet'), // 仆从大师
  1105: feature('ms', ''), // 家园卫士
  1112: feature('surv', 'ult'), // 终极不可阻挡
  1113: feature('cast', 'cast'), // 老练狙神
  1115: feature('range', 'as'), // 最万用的瞄准镜
  1118: feature('crit', 'heal shield support crit'), // 会心治疗
  1129: feature('onhit', 'as'), // 神射法师
  1133: feature('', 'cast'), // 魔法飞弹
  1134: feature('ad hp as heal ms', 'as', 'range'), // 亮出你的剑
  1136: feature('ap ad', 'cc'), // 扇巴掌
  1138: feature('heal', ''), // 渴血
  1141: feature('', 'support'), // 全心为你
  1149: feature('resist', 'cc'), // 不动如山
  1150: feature('cast', ''), // 面包和果酱
  1151: feature('cast', ''), // 面包和奶酪
  1152: feature('hp', '', '', [3084]), // 钢化你心
  1154: feature('', 'kill'), // 海牛阿福的勇士
  1156: feature('ap', '', '', [3089, 3157], true), // 沃格勒特的巫师帽
  1170: feature('range', 'as'), // 万用瞄准镜
  1180: feature('shield', ''), // 超强大脑
  1181: feature('onhit', 'as'), // 重量级打击手
  1194: feature('cc', 'ult'), // 精怪魔法
  1195: feature('ms', ''), // 巨人杀手
  1205: feature('ap', 'ad', 'ad'), // 物理转魔法
  1206: feature('ad', 'ap', 'ap'), // 魔法转物理
  1211: feature('', 'ult'), // 杀戮时间到了
  1225: feature('as onhit', 'onhit as'), // 双刀流
  1301: feature('surv', ''), // 神圣干预
  1305: feature('ms', ''), // 练腿日
  1308: feature('ms', ''), // 火狐
  1311: feature('', 'cast heal shield'), // 溢流
  1314: feature('ap ad', 'shield'), // 强力护盾
  1315: feature('shield', 'dash'), // 快中求稳
  1318: feature('surv', '', '', [3157]), // 升级：中娅
  1319: feature('', '', '', [3068, 6664]), // 升级：献祭
  1320: feature('', 'kill', '', [6676]), // 升级：收集者
  1322: feature('ms as', 'kill'), // 罪恶快感
  1323: feature('', 'cc'), // 残忍
  1324: feature('', 'resist heal shield'), // 蛋白粉奶昔
  1326: feature('ms', 'kill'), // 夜狩
  1328: feature('crit as', 'crit as'), // 暴击律动
  1329: feature('snow', 'snow'), // 史上最大雪球
  1331: feature('shield', 'support'), // 至高天诺言
  1332: feature('ap ms heal', 'cast'), // 不祥契约
  1333: feature('shield surv', ''), // 逃跑计划
  1335: feature('ms', ''), // 夺金
  1336: feature('', 'crit as', '', [3031]), // 升级：无尽之刃
  1344: feature('shield heal ms', 'ult'), // 最终形态
  1347: feature('shield ms', ''), // 吵闹鬼
  1349: feature('cast', 'ult'), // 终极唤醒
  1353: feature('hp', 'kill'), // 坦克引擎
  1358: feature('snow', 'snow'), // 弹球
  1361: feature('', '', '', [3068, 6664], true), // 艾卡西亚的陷落
  1373: feature('cast ms', 'kill'), // 缩小引擎
  1375: feature('hp', 'cc'), // 吞噬灵魂
  1379: feature('as', 'as support'), // 升级：花晓之剑
  1388: feature('cast', 'kill'), // 无限循环往复
  1389: feature('ap ad', ''), // 男爵之手
  1390: feature('ap', 'cast'), // 超凡邪恶
  1392: feature('snow surv', 'snow'), // 神圣雪球
  1401: feature('hp cc', ''), // 生机迸发
  1413: feature('surv cc', 'ult'), // 和我一起困在这里
  1415: feature('crit', 'cast'), // 双生火焰
  1420: feature('heal shield ms', ''), // 咏叹奏鸣
  1421: feature('cc', ''), // 舞会女王
  1996: feature('heal', 'cast', '', [3078, 3100, 6662]), // 升级：耀光
  2004: feature('', 'support'), // 信念者的强化
  2005: feature('ms', 'cast as'), // 扳机炼狱
  2009: feature('crit as', 'ap'), // 狂热者
  2010: feature('crit onhit', 'crit onhit as'), // 双发快射
  2016: feature('onhit', 'onhit as crit'), // 注魔
  2018: feature('cast', 'as', 'as'), // 纯粹主义者 - 术师
  2026: feature('ms', ''), // 杀意翻涌
  2043: feature('heal', ''), // 自然即是治愈
  2054: feature('', 'cast'), // 三重射击
  2055: feature('', 'cast'), // 多重射击
  2062: feature('', 'cast'), // 回响施放
  2064: feature('dash', 'cast'), // 快步
  2065: feature('cc', 'cast'), // 惊惧
  2072: feature('', 'cast'), // 咒语裂变
  2073: feature('heal', 'cast'), // 虹吸
  2076: feature('resist', 'cast'), // 保持坚定
  2077: feature('heal', 'cc'), // 贪欲束缚
  2078: feature('cc', ''), // 连锁反应
  2083: feature('pen', ''), // 牙仙子
  2087: feature('cast', 'cast'), // 大法师
  2088: feature('snow', 'snow'), // 下雪天
  2091: feature('heal', ''), // 无尽大杀四方
  2096: feature('range as', 'as'), // 小小的额外帮助
  2098: feature('heal ms', ''), // 吃过路兵
  2099: feature('heal ms', 'kill'), // 飞升仪式
  2104: feature('', 'support'), // 灵魄炸弹
  2107: feature('surv ap ad', ''), // 濒死悟道
  2115: feature('cc shield', ''), // 软弹啪叽抓
  2123: feature('cast', 'cast'), // 超负荷
  2125: feature('ms', ''), // 前进时间到
  2127: feature('', 'item'), // 大师铸就
  2131: feature('shield', ''), // 别停止引导
  2132: feature('heal', 'ap'), // 术士果汁盒
  2133: feature('', 'support'), // 仁慈打击
  2135: feature('', 'as'), // 针插垫
  2136: feature('', 'cast'), // 可靠武器
  2138: feature('resist', 'cast'), // 自适应防护
  2139: feature('', 'hp'), // 豪猪
  2140: feature('heal', 'cast', '', [3074]), // 升级：贪欲九头蛇
  2141: feature('', '', '', [3074, 6698, 3748], true), // 终极九头蛇
  2143: feature('heal', '', '', [6610]), // 升级：焚天
  2144: feature('shield', 'shield'), // 加固护盾
  2157: feature('heal surv', 'kill', '', [6333]), // 升级：死亡之舞
  3016: feature('', 'as'), // 伤不过三
  3018: feature('ad', 'crit as'), // 大腕
  3025: feature('ms', 'support'), // 音之屏障
  3036: feature('', 'cast'), // 翻倍时间
  3039: feature('heal', ''), // 拯救
  3048: feature('ad', 'cast'), // 弹跳蜜蜂
  3049: feature('', 'cast'), // 装甲冲击
  3051: feature('shield', 'cast'), // 蓝色屏障
  3052: feature('onhit', 'as'), // 远射天资
  3053: feature('hp', ''), // 热舞怪兽
  3055: feature('', 'ult'), // 终极循环往复
  3058: feature('as onhit', 'ad onhit'), // 嗡嗡怪兽
  3059: feature('ap', 'ap'), // 没法力，没问题
  3060: feature('', 'cast'), // 单曲红人
  3063: feature('pen', 'hp'), // 溺水之赠礼
  3078: feature('onhit ms', 'cast'), // 鼓声暴起 低音轰鸣
  3079: feature('surv', 'kill'), // 死之舞
  3081: feature('', 'kill'), // 命运之武器
  3085: feature('as', 'cast'), // 灵魂乐流
  3086: feature('', 'cast onhit'), // 小蜜蜂！！！
  3088: feature('cast', 'cast as'), // 深红钴蓝闪光
  3094: feature('ap', ''), // 巫妖大脑
  3116: feature('heal', 'as cast'), // 将他们放倒倒倒
  3118: feature('', 'kill ult'), // 奥术公理
  3121: feature('heal', 'kill'), // 水果化
  3123: feature('crit', 'cast crit'), // 珠光手镯
  3129: feature('heal onhit', 'cast'), // 吸元秘术
  3131: feature('as heal', ''), // 屹立不倒
  3132: feature('ad ap as', 'kill'), // 王冠之重
  3134: feature('as resist', ''), // 孤勇者
  3149: feature('', 'support'), // 一起抱抱
  3150: feature('', '', '', [4646]), // 升级：风暴狂涌
  3159: feature('', 'kill'), // 登峰造极境
  3163: feature('', 'support'), // 迷人蝴蝶
  3262: feature('heal', 'hp'), // 史莱姆时间
  3263: feature('resist surv', 'resist'), // 超坚定风采
  3264: feature('resist', 'resist'), // 秘术卫士
  3265: feature('resist', 'resist'), // 坚不可破
}
