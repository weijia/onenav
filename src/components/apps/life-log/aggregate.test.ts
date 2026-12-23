import { describe, it, expect } from 'vitest'
import type { BookkeepingRecord } from '@/lib/bookkeeping-store'
import type { FridgeItem } from '@/lib/fridge-model'
import type { DishOrder } from '@/components/apps/dish-order/format'
import { buildAggregate, filterLogs, sortLogs } from './aggregate'

const tx: BookkeepingRecord = {
  id: 't1',
  type: 'tx',
  direction: 'expense',
  amount: 35,
  category: '餐饮',
  note: '午餐',
  date: '2026-12-20',
  createdAt: 1,
}

const price: BookkeepingRecord = {
  id: 'p1',
  type: 'price',
  kind: 'item',
  product: '鸡蛋',
  unit: '斤',
  unitPrice: 5.8,
  quantity: 3,
  date: '2026-12-18',
  createdAt: 2,
}

const fridgeItem: FridgeItem = {
  id: 'f1',
  name: '鲜牛奶',
  category: 'dairy',
  zone: 'cold',
  status: 'in',
  qty: 2,
  unit: '盒',
  addedAt: '2026-12-19T10:00:00.000Z',
  expiresAt: null,
}

const dish: DishOrder = {
  id: 'd1',
  date: '2026-12-21',
  meal: '晚餐',
  restaurant: '老地方',
  items: [{ name: '宫保鸡丁', qty: 1, price: 38 }],
  total: 38,
  createdAt: 3,
}

describe('buildAggregate', () => {
  it('三类来源都能聚合，就餐账单归入花费', () => {
    const logs = buildAggregate({ bookkeeping: [tx, price], fridge: [fridgeItem], dishes: [dish] })
    expect(logs).toHaveLength(4)
    expect(logs.filter((l) => l.source === 'expense').map((l) => l.kind).sort()).toEqual(['dish', 'tx'])
    expect(logs.find((l) => l.kind === 'price')?.source).toBe('price')
    expect(logs.find((l) => l.kind === 'fridge')?.amount).toBeNull()
  })

  it('价格单品用「单价 × 数量」作为展示金额', () => {
    const logs = buildAggregate({ bookkeeping: [price], fridge: [], dishes: [] })
    expect(logs[0].amount).toBe(17.4)
  })

  it('缺日期的记录不会抛错，date 为空串', () => {
    const bad = { ...fridgeItem, addedAt: '' } as FridgeItem
    const logs = buildAggregate({ bookkeeping: [], fridge: [bad], dishes: [] })
    expect(logs[0].date).toBe('')
  })
})

describe('sortLogs / filterLogs', () => {
  const logs = buildAggregate({ bookkeeping: [tx, price], fridge: [fridgeItem], dishes: [dish] })

  it('按日期倒序，日期缺失排最后', () => {
    const sorted = sortLogs([...logs, { ...logs[0], id: 'no-date', date: '' }])
    expect(sorted[sorted.length - 1].id).toBe('no-date')
    expect(sorted[0].date).toBe('2026-12-21')
  })

  it('按来源筛选', () => {
    const only = filterLogs(logs, { sources: ['fridge'], query: '', start: '', end: '' })
    expect(only.every((l) => l.source === 'fridge')).toBe(true)
  })

  it('按关键词与日期区间筛选', () => {
    const hit = filterLogs(logs, { sources: ['expense', 'price', 'fridge'], query: '鸡蛋', start: '', end: '' })
    expect(hit).toHaveLength(1)
    const ranged = filterLogs(logs, { sources: ['expense', 'price', 'fridge'], query: '', start: '2026-12-20', end: '2026-12-20' })
    expect(ranged.map((l) => l.kind)).toEqual(['tx'])
  })
})
