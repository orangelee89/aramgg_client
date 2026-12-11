// fork：「斑马设置」卡片文案（牛马检测器 / 无 CD 换英雄 / 高亮计算方式的标题仍复用 preferences.*）。
export const banmaSettingsMessages = {
  'zh-CN': {
    title: '斑马设置',
    autoDetectTitle: '自动检测',
    autoDetectDescription: '对局中阵亡时自动弹出实时决策速查，复活后收起。关闭后仍可点悬浮按钮手动查看。需要配置实时决策 Key。',
    floatButtonTitle: '悬浮按钮',
    floatButtonDescription: '对局中在屏幕左上角显示一个小按钮：点一下立即分析并弹出速查，按住可拖动。需要配置实时决策 Key。',
  },
  'en-US': {
    title: 'Banma settings',
    autoDetectTitle: 'Auto detect',
    autoDetectDescription: 'Show the live advisor quick guide when you die and hide it on respawn. With this off you can still open it from the floating button. Needs a live advisor key.',
    floatButtonTitle: 'Floating button',
    floatButtonDescription: 'Show a small button at the top-left in game: click to analyze and open the quick guide, hold to drag. Needs a live advisor key.',
  },
  'zh-TW': {
    title: '斑馬設定',
    autoDetectTitle: '自動偵測',
    autoDetectDescription: '對局中陣亡時自動彈出即時決策速查，復活後收起。關閉後仍可點懸浮按鈕手動查看。需要設定即時決策 Key。',
    floatButtonTitle: '懸浮按鈕',
    floatButtonDescription: '對局中在螢幕左上角顯示一個小按鈕：點一下立即分析並彈出速查，按住可拖動。需要設定即時決策 Key。',
  },
} as const
