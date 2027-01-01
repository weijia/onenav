import { describe, expect, it } from 'vitest'

import { hiddenCounts, isHidden, restoreAll, toggleHiddenFlag, withHidden } from './visibility'
import type { AreaShape, DistanceLine, FacilityPoint } from './types'

const fac = (patch: Partial<FacilityPoint> = {}): FacilityPoint => ({
  id: 'f1',
  type: 'bunker',
  lng: 114.12,
  lat: 22.49,
  ...patch,
})
const area = (patch: Partial<AreaShape> = {}): AreaShape => ({
  id: 'a1',
  type: 'bunker',
  kind: 'polygon',
  path: [
    [114.12, 22.49],
    [114.1201, 22.4901],
    [114.1202, 22.4902],
  ],
  ...patch,
})
const line = (patch: Partial<DistanceLine> = {}): DistanceLine => ({
  id: 'l1',
  from: [114.12, 22.49],
  to: [114.121, 22.491],
  ...patch,
})

describe('单目标显示 / 隐藏', () => {
  it('未设置 hidden 视为显示；隐藏后再翻一次回来', () => {
    const f = fac()
    expect(isHidden(f)).toBe(false)

    const hidden = toggleHiddenFlag(f)
    expect(isHidden(hidden)).toBe(true)
    // 不改入参：翻一下必须返回新对象，否则 React 侧的浅比较看不出变化
    expect(isHidden(f)).toBe(false)

    expect(isHidden(toggleHiddenFlag(hidden))).toBe(false)
  })

  it('隐藏只加/去 hidden 一个字段，其它字段一个都不动', () => {
    const a = area({ name: '沙坑-试画E', hole: 7 })
    const hidden = withHidden(a, true)
    const { hidden: h, ...restHidden } = hidden
    const { hidden: _omit, ...restRaw } = a as AreaShape & { hidden?: boolean }
    expect(h).toBe(true)
    expect(restHidden).toEqual(restRaw)
    expect(hidden.path).toEqual(a.path)
    expect(hidden.hole).toBe(7)
  })

  it('三类都支持：设施 / 区域 / 线，统计各算各的', () => {
    const d = {
      facilities: [fac({ hidden: true }), fac({ id: 'f2' })],
      areas: [area({ hidden: true }), area({ id: 'a2', hidden: true }), area({ id: 'a3' })],
      lines: [line({ hidden: true })],
    }
    expect(hiddenCounts(d)).toEqual({ facility: 1, area: 2, line: 1, total: 4 })
  })

  it('全部恢复：找回所有被隐藏的目标，未隐藏的原样保留（同引用）', () => {
    const keep = fac({ id: 'f2' })
    const out = restoreAll([fac({ hidden: true }), keep])
    expect(out.map((x) => x.hidden)).toEqual([false, undefined])
    expect(out[1]).toBe(keep)
    expect(restoreAll(undefined)).toEqual([])
  })
})
