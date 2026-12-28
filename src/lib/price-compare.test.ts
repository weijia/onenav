import { describe, expect, it } from 'vitest'
import type { OrderRecord, PriceRecord, TxRecord } from './bookkeeping-store'
import {
  buildPriceCompare,
  collectPricePoints,
  comparePointDesc,
  normalizeProductName,
  productKeyOf,
  type PricePoint,
} from './price-compare'

const NOW = 1_700_000_000_000

function price(r: Partial<PriceRecord> & { id: string; date: string }): PriceRecord {
  return {
    type: 'price',
    createdAt: NOW,
    kind: 'item',
    product: '鲜牛奶',
    unit: '盒',
    unitPrice: 12.9,
    ...r,
  } as PriceRecord
}

function order(r: Partial<OrderRecord> & { id: string; date: string }): OrderRecord {
  return {
    type: 'order',
    createdAt: NOW,
    platform: 'jd',
    orderId: `o-${r.id}`,
    amount: 100,
    ...r,
  } as OrderRecord
}

function tx(r: Partial<TxRecord> & { id: string; date: string }): TxRecord {
  return {
    type: 'tx',
    createdAt: NOW,
    direction: 'expense',
    amount: 30,
    category: '购物',
    ...r,
  } as TxRecord
}

describe('normalizeProductName / productKeyOf', () => {
  it('全半角、空白、括号、大小写都归一', () => {
    expect(normalizeProductName('  ＡＢＣ　牛奶（大盒） ')).toBe('abc牛奶(大盒)')
    expect(productKeyOf('鲜 牛奶')).toBe(productKeyOf('鲜牛奶'))
    expect(productKeyOf('Ｍilk')).toBe('milk')
  })

  it('不同商品名不合并', () => {
    expect(productKeyOf('鲜牛奶')).not.toBe(productKeyOf('酸奶'))
  })
})

describe('collectPricePoints', () => {
  it('单品报价 / 套餐计入，代金券不计', () => {
    const points = collectPricePoints([
      price({ id: 'p1', date: '2026-12-01' }),
      price({ id: 'p2', date: '2026-12-02', kind: 'combo', name: '早餐套餐', unitPrice: 15, items: [] } as any),
      price({ id: 'p3', date: '2026-12-03', kind: 'voucher', name: '代金券', cost: 80, faceValue: 100 } as any),
    ])
    expect(points.map((p) => p.refId).sort()).toEqual(['p1', 'p2'])
    expect(points.find((p) => p.refId === 'p1')?.source).toBe('比价记录')
  })

  it('采购单每行一个点，同一单同名行只算一次，订单级 product 补点', () => {
    const points = collectPricePoints([
      order({
        id: 'o1',
        date: '2026-12-05',
        shop: '盒马',
        items: [
          { name: '鲜牛奶', spec: null, price: 11.9, qty: 2, amount: 23.8 },
          { name: '鲜 牛奶', spec: null, price: 13.9, qty: 1, amount: 13.9 },
          { name: '鸡蛋', spec: null, price: null, qty: null, amount: 18 },
        ],
        product: '香蕉',
        unitPrice: 5.5,
        unit: '斤',
      }),
    ])
    expect(points).toHaveLength(2)
    expect(points.every((p) => p.source === '盒马')).toBe(true)
    expect(points.map((p) => p.name).sort()).toEqual(['香蕉', '鲜牛奶'])
  })

  it('流水只有 product + unitPrice 才算点', () => {
    const points = collectPricePoints([
      tx({ id: 't1', date: '2026-12-06', product: '鸡蛋', unitPrice: 1.2, unit: '个' }),
      tx({ id: 't2', date: '2026-12-06', note: '午饭' }),
      tx({ id: 't3', date: '2026-12-06', product: '油', unitPrice: 0 }),
    ])
    expect(points).toHaveLength(1)
    expect(points[0]).toMatchObject({ refId: 't1', name: '鸡蛋', unitPrice: 1.2, source: '记账' })
  })
})

describe('comparePointDesc', () => {
  const point = (key: string, date: string, time?: string): PricePoint => ({
    key,
    refType: 'price',
    refId: key,
    name: 'x',
    unitPrice: 1,
    date,
    time,
    source: 's',
  })

  it('date desc → time desc → key desc', () => {
    expect(comparePointDesc(point('a', '2026-12-02'), point('b', '2026-12-01'))).toBeLessThan(0)
    expect(comparePointDesc(point('a', '2026-12-01', '10:00'), point('b', '2026-12-01', '09:00'))).toBeLessThan(0)
    expect(comparePointDesc(point('b', '2026-12-01'), point('a', '2026-12-01'))).toBeLessThan(0)
    expect(comparePointDesc(point('a', '2026-12-01'), point('a', '2026-12-01'))).toBe(0)
  })
})

describe('buildPriceCompare', () => {
  it('同一商品跨来源聚合：最新 / 最低 / 最高 / 次数 / 来源', () => {
    const rows = buildPriceCompare([
      price({ id: 'p1', date: '2026-12-01', unitPrice: 12.9 }),
      order({ id: 'o1', date: '2026-12-10', shop: '盒马', items: [{ name: '鲜牛奶', spec: null, price: 11.5, qty: 1, amount: 11.5 }] }),
      tx({ id: 't1', date: '2026-12-20', product: '鲜 牛奶', unitPrice: 14.8, unit: '盒' }),
    ])
    expect(rows).toHaveLength(1)
    const row = rows[0]
    expect(row.name).toBe('鲜 牛奶') // 最新那条的写法
    expect(row.count).toBe(3)
    expect(row.latest.unitPrice).toBe(14.8)
    expect(row.lowest.unitPrice).toBe(11.5)
    expect(row.highest.unitPrice).toBe(14.8)
    expect(row.sources).toEqual(['记账', '盒马', '比价记录'])
    expect(row.mixedUnit).toBe(false)
  })

  it('单位不一致要标出来', () => {
    const rows = buildPriceCompare([
      price({ id: 'p1', date: '2026-12-01', unitPrice: 12.9, unit: '盒' }),
      price({ id: 'p2', date: '2026-12-02', unitPrice: 8.5, unit: '瓶' }),
    ])
    expect(rows[0].mixedUnit).toBe(true)
  })

  it('商品行按最新价格日期降序，limit 生效', () => {
    const rows = buildPriceCompare(
      [
        price({ id: 'p1', date: '2026-12-01', product: '牛奶', unitPrice: 10 }),
        price({ id: 'p2', date: '2026-12-05', product: '鸡蛋', unitPrice: 2 }),
        price({ id: 'p3', date: '2026-12-09', product: '面包', unitPrice: 6 }),
      ],
      { limit: 2 },
    )
    expect(rows.map((r) => r.name)).toEqual(['面包', '鸡蛋'])
  })

  it('since 过滤掉更早的点，全被过滤的商品不出现', () => {
    const rows = buildPriceCompare(
      [
        price({ id: 'p1', date: '2026-11-01', product: '牛奶', unitPrice: 10 }),
        price({ id: 'p2', date: '2026-12-05', product: '鸡蛋', unitPrice: 2 }),
      ],
      { since: '2026-12-01' },
    )
    expect(rows.map((r) => r.name)).toEqual(['鸡蛋'])
    expect(rows[0].count).toBe(1)
  })

  it('空输入与只有不能比价的记录时返回空数组', () => {
    expect(buildPriceCompare([])).toEqual([])
    expect(
      buildPriceCompare([
        price({ id: 'p3', date: '2026-12-03', kind: 'voucher', name: '代金券', cost: 80, faceValue: 100 } as any),
        tx({ id: 't9', date: '2026-12-03', note: '没有商品' }),
      ]),
    ).toEqual([])
  })
})
