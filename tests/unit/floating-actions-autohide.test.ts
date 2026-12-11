import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// 右下角「分享战报」「反馈建议」悬浮按钮：平时缩到窗口右缘，悬停/键盘聚焦滑出。
describe('floating action buttons auto-hide', () => {
  const display = readFileSync('src/renderer/components/Display.vue', 'utf8')
  const feedback = readFileSync('src/renderer/styles/feedback-widget.css', 'utf8')
  const collapsed = 'translateX(calc(128px + var(--fab-edge-gap) - var(--fab-peek)))'
  const revealed = 'translateX(var(--fab-edge-gap))'

  it('collapses both buttons to the same peek and reveals them on hover or keyboard focus', () => {
    for (const styles of [display, feedback]) {
      expect(styles).toContain('--fab-peek: 30px')
      expect(styles).toContain('--fab-edge-gap: 16px')
      expect(styles).toContain(collapsed)
      expect(styles).toContain(revealed)
      expect(styles).toContain('transition-delay: 0s')
    }
    expect(display).toMatch(/\.post-game-floating-share:hover,\s+\.post-game-floating-share:focus-visible \{/)
    expect(display).toMatch(/transform 240ms cubic-bezier\(0\.22, 1, 0\.36, 1\) 300ms/)
    expect(feedback).toContain(".feedback-morph:not([data-open='true']):hover")
    expect(feedback).toContain(".feedback-morph:not([data-open='true']):has(.feedback-morph-trigger:focus-visible)")
    expect(feedback).toContain('--fab-leave-delay: 300ms')
  })

  it('never shifts the opened feedback panel', () => {
    expect(feedback).toMatch(/\.feedback-morph\[data-open='true'\] \{\s+transform: none;/)
    // 收起规则只作用于未打开状态
    expect(feedback).not.toMatch(/\.feedback-morph \{[^}]*translateX\(calc\(128px/)
  })
})
