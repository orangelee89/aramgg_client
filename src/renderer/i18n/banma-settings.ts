// fork：「斑马设置」卡片文案（牛马检测器 / 无 CD 换英雄 / 高亮计算方式的标题仍复用 preferences.*）。
export const banmaSettingsMessages = {
  'zh-CN': {
    title: '斑马设置',
    localEngineTitle: '本地智能推荐',
    localEngineDescription: '出装和海克斯建议在本机计算：按对面每个人的实际护甲、魔抗和伤害类型套公式，不消耗额度、不上传对局。关闭后改用线上服务（需要 Key，失败时仍会用本机计算兜底）。',
    autoDetectTitle: '自动检测',
    autoDetectDescription: '对局中阵亡时自动弹出实时决策速查，复活后收起。关闭后仍可点悬浮按钮手动查看。',
    floatButtonTitle: '悬浮按钮',
    floatButtonDescription: '对局中在屏幕左上角显示一个小按钮：点一下立即分析并弹出速查，按住可拖动。',
  },
  'en-US': {
    title: 'Banma settings',
    localEngineTitle: 'Local smart advisor',
    localEngineDescription: 'Compute item and augment advice on this PC from each enemy\'s real armor, magic resist and damage type. Uses no credits and uploads nothing. Turn off to use the online service (needs a key; falls back to local on failure).',
    autoDetectTitle: 'Auto detect',
    autoDetectDescription: 'Show the live advisor quick guide when you die and hide it on respawn. With this off you can still open it from the floating button.',
    floatButtonTitle: 'Floating button',
    floatButtonDescription: 'Show a small button at the top-left in game: click to analyze and open the quick guide, hold to drag.',
  },
  'zh-TW': {
    title: '斑馬設定',
    localEngineTitle: '本機智慧推薦',
    localEngineDescription: '出裝和增幅裝置建議在本機計算：按對面每個人的實際物防、魔防和傷害類型套公式，不消耗額度、不上傳對局。關閉後改用線上服務（需要 Key，失敗時仍會用本機計算兜底）。',
    autoDetectTitle: '自動偵測',
    autoDetectDescription: '對局中陣亡時自動彈出即時決策速查，復活後收起。關閉後仍可點懸浮按鈕手動查看。',
    floatButtonTitle: '懸浮按鈕',
    floatButtonDescription: '對局中在螢幕左上角顯示一個小按鈕：點一下立即分析並彈出速查，按住可拖動。',
  },
} as const
