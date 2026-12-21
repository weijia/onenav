import type { ChatMessage } from './types'

/** 一条消息可复制的文本：优先正文，纯媒体消息退回它的资源链接 */
export function messageCopyText(m: Pick<ChatMessage, 'content' | 'mediaUrl'>): string {
  const text = (m.content ?? '').trim()
  if (text) return text
  return (m.mediaUrl ?? '').trim()
}

/**
 * 复制文本到剪贴板。
 *
 * 线上是 https（安全上下文），直接走 Clipboard API；本地 http 调试或老浏览器
 * 没有该 API 时，用一个离屏 textarea + execCommand 兜底，失败返回 false。
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  if (!text) return false
  const secure = typeof window !== 'undefined' && window.isSecureContext
  try {
    if (secure && typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // 权限被拒或 API 异常，落到下面的兜底方案
  }
  try {
    if (typeof document === 'undefined') return false
    const ta = document.createElement('textarea')
    ta.value = text
    ta.setAttribute('readonly', '')
    ta.style.position = 'fixed'
    ta.style.top = '-1000px'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    ta.setSelectionRange(0, ta.value.length)
    const ok = document.execCommand('copy')
    document.body.removeChild(ta)
    return ok
  } catch {
    return false
  }
}
