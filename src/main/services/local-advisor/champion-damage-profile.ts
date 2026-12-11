/**
 * fork：每个英雄「打出的伤害里物理占多少」的基础估计（0~1）。
 * 由 Meraki Analytics lolstaticdata（MIT 许可）的主伤害类型、各技能伤害类型和技能依赖度离线算出：
 *   技能里物理占比 a、技能依赖度 r（其余按普攻=物理）→ x = (1-r) + r×a，再和主伤害类型按 8:2 混合。
 * 只是开局时的基础值，对局中会按对方实际买的输出装再修正。表里没有的新英雄走定位粗判。
 */
export const CHAMPION_PHYSICAL_SHARE: Record<number, number> = {
  1: 0.05, // Annie
  2: 0.95, // Olaf
  3: 0.05, // Galio
  4: 0.28, // Twisted Fate
  5: 0.94, // Xin Zhao
  6: 0.95, // Urgot
  7: 0.05, // LeBlanc
  8: 0.05, // Vladimir
  9: 0.05, // Fiddlesticks
  10: 0.84, // Kayle
  11: 0.95, // Master Yi
  12: 0.28, // Alistar
  13: 0.05, // Ryze
  14: 0.79, // Sion
  15: 0.95, // Sivir
  16: 0.05, // Soraka
  17: 0.56, // Teemo
  18: 0.89, // Tristana
  19: 0.76, // Warwick
  20: 0.32, // Nunu & Willump
  21: 0.94, // Miss Fortune
  22: 0.95, // Ashe
  23: 0.95, // Tryndamere
  24: 0.94, // Jax
  25: 0.05, // Morgana
  26: 0.05, // Zilean
  27: 0.05, // Singed
  28: 0.2, // Evelynn
  29: 0.95, // Twitch
  30: 0.05, // Karthus
  31: 0.28, // Cho'Gath
  32: 0.08, // Amumu
  33: 0.48, // Rammus
  34: 0.05, // Anivia
  35: 0.78, // Shaco
  36: 0.71, // Dr. Mundo
  37: 0.08, // Sona
  38: 0.08, // Kassadin
  39: 0.86, // Irelia
  40: 0.05, // Janna
  41: 0.8, // Gangplank
  42: 0.82, // Corki
  43: 0.05, // Karma
  44: 0.4, // Taric
  45: 0.05, // Veigar
  48: 0.92, // Trundle
  50: 0.05, // Swain
  51: 0.95, // Caitlyn
  53: 0.46, // Blitzcrank
  54: 0.35, // Malphite
  55: 0.05, // Katarina
  56: 0.94, // Nocturne
  57: 0.2, // Maokai
  58: 0.93, // Renekton
  59: 0.89, // Jarvan IV
  60: 0.28, // Elise
  61: 0.08, // Orianna
  62: 0.89, // Wukong
  63: 0.05, // Brand
  64: 0.89, // Lee Sin
  67: 0.95, // Vayne
  68: 0.08, // Rumble
  69: 0.05, // Cassiopeia
  72: 0.86, // Skarner
  74: 0.05, // Heimerdinger
  75: 0.89, // Nasus
  76: 0.2, // Nidalee
  77: 0.72, // Udyr
  78: 0.76, // Poppy
  79: 0.08, // Gragas
  80: 0.95, // Pantheon
  81: 0.73, // Ezreal
  82: 0.16, // Mordekaiser
  83: 0.78, // Yorick
  84: 0.48, // Akali
  85: 0.28, // Kennen
  86: 0.95, // Garen
  89: 0.28, // Leona
  90: 0.05, // Malzahar
  91: 0.95, // Talon
  92: 0.95, // Riven
  96: 0.92, // Kog'Maw
  98: 0.82, // Shen
  99: 0.08, // Lux
  101: 0.08, // Xerath
  102: 0.67, // Shyvana
  103: 0.05, // Ahri
  104: 0.95, // Graves
  105: 0.08, // Fizz
  106: 0.9, // Volibear
  107: 0.94, // Rengar
  110: 0.88, // Varus
  111: 0.29, // Nautilus
  112: 0.08, // Viktor
  113: 0.32, // Sejuani
  114: 0.95, // Fiora
  115: 0.08, // Ziggs
  117: 0.16, // Lulu
  119: 0.95, // Draven
  120: 0.74, // Hecarim
  121: 0.94, // Kha'Zix
  122: 0.95, // Darius
  126: 0.86, // Jayce
  127: 0.05, // Lissandra
  131: 0.28, // Diana
  133: 0.95, // Quinn
  134: 0.05, // Syndra
  136: 0.05, // Aurelion Sol
  141: 0.95, // Kayn
  142: 0.05, // Zoe
  143: 0.05, // Zyra
  145: 0.75, // Kai'Sa
  147: 0.05, // Seraphine
  150: 0.95, // Gnar
  154: 0.05, // Zac
  157: 0.95, // Yasuo
  161: 0.05, // Vel'Koz
  163: 0.05, // Taliyah
  164: 0.89, // Camille
  166: 0.95, // Akshan
  200: 0.87, // Bel'Veth
  201: 0.08, // Braum
  202: 0.95, // Jhin
  203: 0.95, // Kindred
  221: 0.81, // Zeri
  222: 0.95, // Jinx
  223: 0.28, // Tahm Kench
  233: 0.95, // Briar
  234: 0.95, // Viego
  235: 0.95, // Senna
  236: 0.94, // Lucian
  238: 0.89, // Zed
  240: 0.95, // Kled
  245: 0.2, // Ekko
  246: 0.91, // Qiyana
  254: 0.95, // Vi
  266: 0.95, // Aatrox
  267: 0.08, // Nami
  268: 0.51, // Azir
  350: 0.05, // Yuumi
  360: 0.84, // Samira
  412: 0.4, // Thresh
  420: 0.95, // Illaoi
  421: 0.9, // Rek'Sai
  427: 0.74, // Ivern
  429: 0.95, // Kalista
  432: 0.28, // Bard
  497: 0.08, // Rakan
  498: 0.95, // Xayah
  516: 0.71, // Ornn
  517: 0.24, // Sylas
  518: 0.16, // Neeko
  523: 0.95, // Aphelios
  526: 0.12, // Rell
  555: 0.95, // Pyke
  711: 0.08, // Vex
  777: 0.95, // Yone
  799: 0.95, // Ambessa
  800: 0.05, // Mel
  804: 0.72, // Yunara
  875: 0.95, // Sett
  876: 0.16, // Lillia
  887: 0.4, // Gwen
  888: 0.16, // Renata Glasc
  893: 0.05, // Aurora
  895: 0.95, // Nilah
  897: 0.95, // K'Sante
  901: 0.95, // Smolder
  902: 0.16, // Milio
  910: 0.08, // Hwei
  950: 0.95, // Naafiri
}
