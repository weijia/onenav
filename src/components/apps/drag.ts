// 应用区拖拽的载荷约定。
//
// 只承载「拖的是什么」，不承载「拖到哪里」：目标由放置区的 handler 决定。
// 用自定义 MIME 类型，避免和外部的文件/文本拖拽、浏览器自带行为互相污染。

import type { AppLayoutItem } from '@/types'

export const DRAG_MIME = 'application/x-onenav-item'

export type DragPayload = Pick<AppLayoutItem, 'kind' | 'id' | 'url' | 'title' | 'external'>

export function writeDragPayload(event: React.DragEvent, payload: DragPayload): void {
  const data = JSON.stringify(payload)
  event.dataTransfer.setData(DRAG_MIME, data)
  // 部分浏览器只认 text/plain，兜底一份（不参与解析）
  event.dataTransfer.setData('text/plain', data)
  event.dataTransfer.effectAllowed = 'move'
}

/**
 * 从拖拽事件里读出载荷。
 * 拖拽过程中 dataTransfer 在 dragover 阶段可能被浏览器保护，拿不到内容，
 * 所以调用方需要容忍 null（只在 drop 阶段真正解析）。
 */
export function readDragPayload(event: React.DragEvent): DragPayload | null {
  let raw = ''
  try {
    raw = event.dataTransfer.getData(DRAG_MIME) || event.dataTransfer.getData('text/plain')
  } catch {
    return null
  }
  if (!raw) return null
  return parseDragPayload(raw)
}

/** 从载荷 JSON 解析（触屏拖拽用，和 readDragPayload 共用同一套校验） */
export function parseDragPayload(raw: string): DragPayload | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<DragPayload>
    if (parsed.kind !== 'app' && parsed.kind !== 'bookmark') return null
    if (typeof parsed.id !== 'string' || !parsed.id) return null
    const payload: DragPayload = { kind: parsed.kind, id: parsed.id }
    if (typeof parsed.url === 'string') payload.url = parsed.url
    if (typeof parsed.title === 'string') payload.title = parsed.title
    if (parsed.external === true) payload.external = true
    return payload
  } catch {
    return null
  }
}

/** 判断这次拖拽是否来自应用区内部（用于决定是否显示放置高亮） */
export function hasDragPayload(event: React.DragEvent): boolean {
  try {
    return Array.from(event.dataTransfer.types).includes(DRAG_MIME)
  } catch {
    return false
  }
}
