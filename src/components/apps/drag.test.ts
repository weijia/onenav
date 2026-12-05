import { describe, it, expect } from 'vitest'
import { parseDragPayload } from './drag'

describe('parseDragPayload（触屏拖拽载荷解析）', () => {
  it('解析应用载荷', () => {
    expect(parseDragPayload(JSON.stringify({ kind: 'app', id: 'calendar' }))).toEqual({
      kind: 'app',
      id: 'calendar',
    })
  })

  it('保留书签的 url 与标题', () => {
    expect(
      parseDragPayload(JSON.stringify({ kind: 'bookmark', id: 'https://a.com', url: 'https://a.com', title: 'A' })),
    ).toEqual({ kind: 'bookmark', id: 'https://a.com', url: 'https://a.com', title: 'A' })
  })

  it('拒绝空值、坏 JSON、未知 kind、缺 id', () => {
    expect(parseDragPayload('')).toBeNull()
    expect(parseDragPayload('not json')).toBeNull()
    expect(parseDragPayload(JSON.stringify({ kind: 'file', id: 'x' }))).toBeNull()
    expect(parseDragPayload(JSON.stringify({ kind: 'app' }))).toBeNull()
    expect(parseDragPayload(JSON.stringify({ kind: 'app', id: 42 }))).toBeNull()
  })
})
