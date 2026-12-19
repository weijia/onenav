// fridge-import/v1 解析、校验、合并（fridge-import）测试。
// 覆盖计划里的六类：合法、缺字段、版本不符、重复条目、坏日期、空数组。

import { describe, it, expect } from 'vitest'
import { mergeImport, parseFridgeImport, sampleFridgeImport, FRIDGE_IMPORT_VERSION } from './fridge-import'
import { emptyFridgeState, type FridgeItem, type FridgeState } from './fridge-model'

const NOW = new Date(2026, 11, 19, 10, 0, 0)

function wrap(payload: unknown): string {
  return JSON.stringify(payload)
}

function baseItem(over: Record<string, unknown> = {}) {
  return { name: '鲜牛奶', qty: 2, unit: '盒', category: 'dairy', ...over }
}

describe('parseFridgeImport · 合法输入', () => {
  it('items + orders 都合法时全部产出，订单行派生「待放入」条目', () => {
    const r = parseFridgeImport(
      wrap({
        version: FRIDGE_IMPORT_VERSION,
        items: [baseItem()],
        orders: [{ source: '盒马', orderedAt: '2026-12-18', items: [baseItem({ name: '鸡蛋', category: 'egg', qty: 30, unit: '个' })] }],
      }),
      NOW,
    )
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.items).toHaveLength(2)
    expect(r.orders).toHaveLength(1)
    expect(r.orders[0].source).toBe('盒马')
    const egg = r.items.find((x) => x.name === '鸡蛋')!
    expect(egg.status).toBe('pending')
    expect(egg.orderRef).toBe(r.orders[0].id)
    expect(r.items.find((x) => x.name === '鲜牛奶')!.status).toBe('pending')
  })

  it('缺 qty 时按 1 并给 warning；认不出的品类归 other 也留 warning', () => {
    const r = parseFridgeImport(wrap({ version: FRIDGE_IMPORT_VERSION, items: [{ name: '神秘食物', category: 'xyz' }] }), NOW)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.items[0].qty).toBe(1)
    expect(r.items[0].unit).toBe('份')
    expect(r.items[0].category).toBe('other')
    expect(r.warnings.length).toBeGreaterThanOrEqual(2)
  })

  it('显式 status 为 in 时保留「已放入」', () => {
    const r = parseFridgeImport(wrap({ version: FRIDGE_IMPORT_VERSION, items: [baseItem({ status: 'in' })] }), NOW)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.items[0].status).toBe('in')
  })
})

describe('parseFridgeImport · 校验失败', () => {
  it('空内容 / 非 JSON', () => {
    expect(parseFridgeImport('', NOW).ok).toBe(false)
    const r = parseFridgeImport('not json', NOW)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.errors[0]).toContain('不是合法 JSON')
  })

  it('版本号不符', () => {
    const r = parseFridgeImport(wrap({ version: 'fridge-import/v2', items: [baseItem()] }), NOW)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.errors[0]).toContain('version 必须是')
  })

  it('缺 name / qty 非法', () => {
    const r = parseFridgeImport(
      wrap({ version: FRIDGE_IMPORT_VERSION, items: [{ qty: 1 }, baseItem({ qty: -2 }), baseItem({ qty: 'abc' })] }),
      NOW,
    )
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.errors.some((e) => e.includes('items[0].name'))).toBe(true)
    expect(r.errors.some((e) => e.includes('items[1].qty'))).toBe(true)
    expect(r.errors.some((e) => e.includes('items[2].qty'))).toBe(true)
  })

  it('坏日期（格式不对 / 不存在的日期）', () => {
    const r = parseFridgeImport(wrap({ version: FRIDGE_IMPORT_VERSION, items: [baseItem({ expiresAt: '2026/12/31' }), baseItem({ name: '酸奶', expiresAt: '2026-02-30' })] }), NOW)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.errors.some((e) => e.includes('expiresAt'))).toBe(true)
  })

  it('空数组：items 与 orders 都没有内容', () => {
    const r = parseFridgeImport(wrap({ version: FRIDGE_IMPORT_VERSION, items: [], orders: [] }), NOW)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.errors.some((e) => e.includes('没有任何条目'))).toBe(true)
  })

  it('orders.items 为空数组也算错误', () => {
    const r = parseFridgeImport(wrap({ version: FRIDGE_IMPORT_VERSION, orders: [{ source: '盒马', orderedAt: '2026-12-18', items: [] }] }), NOW)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.errors.some((e) => e.includes('orders[0].items'))).toBe(true)
  })
})

describe('mergeImport · 去重与覆盖', () => {
  function stateWith(items: FridgeItem[]): FridgeState {
    return { ...emptyFridgeState(NOW), items }
  }

  const existing: FridgeItem = {
    id: 'fi_existing',
    name: '鲜牛奶',
    category: 'dairy',
    zone: 'cold',
    status: 'in',
    qty: 1,
    unit: '盒',
    addedAt: '2026-12-10T00:00:00.000Z',
    expiresAt: null,
  }

  it('skip：同「名称 + 间室」跳过，不同间室照加', () => {
    const incoming = parseFridgeImport(wrap({ version: FRIDGE_IMPORT_VERSION, items: [baseItem({ qty: 3 }), baseItem({ name: '牛排', category: 'meat', zone: 'freezer' })] }), NOW)
    expect(incoming.ok).toBe(true)
    if (!incoming.ok) return
    const res = mergeImport(stateWith([existing]), incoming, 'skip', NOW)
    expect(res.added).toBe(1)
    expect(res.skipped).toBe(1)
    expect(res.state.items).toHaveLength(2)
    expect(res.state.items.find((x) => x.id === 'fi_existing')!.qty).toBe(1)
  })

  it('overwrite：覆盖字段但保留原 id，且不把已放入打回待放入', () => {
    const incoming = parseFridgeImport(wrap({ version: FRIDGE_IMPORT_VERSION, items: [baseItem({ qty: 3, status: 'pending' })] }), NOW)
    expect(incoming.ok).toBe(true)
    if (!incoming.ok) return
    const res = mergeImport(stateWith([existing]), incoming, 'overwrite', NOW)
    expect(res.updated).toBe(1)
    const merged = res.state.items.find((x) => x.id === 'fi_existing')!
    expect(merged.qty).toBe(3)
    expect(merged.status).toBe('in')
    expect(merged.addedAt).toBe(existing.addedAt)
  })

  it('orders 按「来源 + 下单日 + ref」去重，重复导入不会产生两份订单', () => {
    const text = wrap({ version: FRIDGE_IMPORT_VERSION, orders: [{ source: '盒马', orderedAt: '2026-12-18', ref: 'A1', items: [baseItem()] }] })
    const first = parseFridgeImport(text, NOW)
    expect(first.ok).toBe(true)
    if (!first.ok) return
    const once = mergeImport(emptyFridgeState(NOW), first, 'overwrite', NOW)
    const again = mergeImport(once.state, first, 'overwrite', NOW)
    expect(once.state.orders).toHaveLength(1)
    expect(again.state.orders).toHaveLength(1)
    // 条目同键，overwrite 下更新而不是新增
    expect(again.state.items).toHaveLength(1)
  })
})

describe('sampleFridgeImport', () => {
  it('示例 JSON 能被自己的校验器接受', () => {
    const r = parseFridgeImport(sampleFridgeImport(NOW), NOW)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.items.length).toBeGreaterThan(0)
  })
})
