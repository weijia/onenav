// 冰箱数据模型（fridge-model）纯函数测试：品类映射、保质期兜底、到期等级、去重键。
// 全部函数无 IO / 无 React，可在 vitest 里重复运行。

import { describe, it, expect } from 'vitest'
import {
  addDays,
  CATEGORY_DEFAULT_DAYS,
  daysLeft,
  dedupeKey,
  defaultShelfDays,
  expiryLevel,
  expiryOf,
  normalizeCategory,
  normalizeZone,
  todayISO,
} from './fridge-model'

describe('normalizeCategory / normalizeZone', () => {
  it('认得出中文别名，认不出的归 other', () => {
    expect(normalizeCategory('牛奶')).toBe('dairy')
    expect(normalizeCategory('鸡蛋')).toBe('egg')
    expect(normalizeCategory('速冻')).toBe('frozen')
    expect(normalizeCategory('dairy')).toBe('dairy')
    expect(normalizeCategory('不是品类')).toBe('other')
    expect(normalizeCategory(undefined)).toBe('other')
  })

  it('未指定间室时按品类给缺省：冷冻→冷冻室、果蔬→抽屉、其余冷藏', () => {
    expect(normalizeZone(undefined, 'frozen')).toBe('freezer')
    expect(normalizeZone(undefined, 'vegetable')).toBe('crisper')
    expect(normalizeZone(undefined, 'meat')).toBe('cold')
    expect(normalizeZone('冷藏室', 'frozen')).toBe('cold')
    expect(normalizeZone('freezer', 'dairy')).toBe('freezer')
  })
})

describe('defaultShelfDays / expiryOf', () => {
  it('冷冻室里的非冷冻品类至少按 60 天算', () => {
    expect(defaultShelfDays('meat', 'cold')).toBe(CATEGORY_DEFAULT_DAYS.meat)
    expect(defaultShelfDays('meat', 'freezer')).toBe(60)
    expect(defaultShelfDays('frozen', 'freezer')).toBe(CATEGORY_DEFAULT_DAYS.frozen)
  })

  it('自带 expiresAt 时优先用它', () => {
    expect(
      expiryOf({ addedAt: '2026-12-01T10:00:00.000Z', expiresAt: '2026-12-25', category: 'dairy', zone: 'cold' }),
    ).toBe('2026-12-25')
  })

  it('缺 expiresAt 时按「放入日 + 默认天数」，跨月也正确', () => {
    expect(
      expiryOf({ addedAt: '2026-12-30T09:00:00.000Z', expiresAt: null, category: 'meat', zone: 'cold' }),
    ).toBe('2027-01-02')
  })
})

describe('daysLeft / expiryLevel', () => {
  const now = new Date(2026, 11, 19) // 2026-12-19

  it('剩余天数为正/零/负分别对应 ok、today/soon、over', () => {
    expect(daysLeft('2026-12-25', now)).toBe(6)
    expect(daysLeft('2026-12-19', now)).toBe(0)
    expect(daysLeft('2026-12-15', now)).toBe(-4)
  })

  it('到期等级：3 天内为 soon', () => {
    expect(expiryLevel('2026-12-22', now)).toBe('soon')
    expect(expiryLevel('2026-12-19', now)).toBe('today')
    expect(expiryLevel('2026-12-18', now)).toBe('over')
    expect(expiryLevel('2026-12-30', now)).toBe('ok')
  })
})

describe('dedupeKey / 日期工具', () => {
  it('去重键忽略大小写与空白，但区分间室', () => {
    expect(dedupeKey(' 鲜牛奶 ', 'cold')).toBe(dedupeKey('鲜牛奶', 'cold'))
    expect(dedupeKey('Milk', 'cold')).toBe(dedupeKey('milk', 'cold'))
    expect(dedupeKey('鲜牛奶', 'cold')).not.toBe(dedupeKey('鲜牛奶', 'freezer'))
  })

  it('addDays / todayISO 按本地日期算', () => {
    expect(addDays('2026-02-28', 1)).toBe('2026-03-01')
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(todayISO(new Date(2026, 11, 5))).toBe('2026-12-05')
  })
})
