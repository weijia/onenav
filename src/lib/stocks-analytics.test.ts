// 关注股票统计（stocks-analytics）测试：涨跌汇总、分币种盈亏、分组、排序。
import { describe, it, expect } from 'vitest'
import { groupStats, portfolioByCurrency, sortEntries, summarize } from './stocks-analytics'
import type { StockEntry } from './stocks-model'
import type { Quote } from './stocks-quotes'

function e(partial: Partial<StockEntry> & Pick<StockEntry, 'secid' | 'code' | 'market'>): StockEntry {
  return { id: partial.secid, name: partial.code, addedAt: '2026-12-01T00:00:00.000Z', ...partial }
}

function q(secid: string, price: number, pct: number, diff: number): Quote {
  return {
    id: secid,
    code: secid.split('.')[1],
    name: secid,
    price,
    pct,
    diff,
    open: null,
    high: null,
    low: null,
    prevClose: null,
    volume: null,
    amount: null,
    at: null,
  }
}

describe('summarize', () => {
  it('统计涨/跌/平与缺失，平均涨跌只算有行情的', () => {
    const items = [
      e({ secid: '1.600519', code: '600519', market: 'sh' }),
      e({ secid: '0.000001', code: '000001', market: 'sz' }),
      e({ secid: '116.00700', code: '00700', market: 'hk' }),
      e({ secid: '105.AAPL', code: 'AAPL', market: 'us' }),
    ]
    const quotes = {
      '1.600519': q('1.600519', 1500, 2, 30),
      '0.000001': q('0.000001', 10, -1, -0.1),
      '116.00700': q('116.00700', 300, 0, 0),
    }
    expect(summarize(items, quotes)).toEqual({ total: 4, up: 1, down: 1, flat: 1, missing: 1, avgPct: 1 / 3 })
  })

  it('全空时 avgPct 为 null', () => {
    expect(summarize([e({ secid: '1.600519', code: '600519', market: 'sh' })], {})).toMatchObject({
      missing: 1,
      avgPct: null,
    })
  })
})

describe('portfolioByCurrency', () => {
  it('按币种分开算市值/成本/盈亏，不跨币种相加', () => {
    const items = [
      e({ secid: '1.600519', code: '600519', market: 'sh', cost: 1000, shares: 100 }),
      e({ secid: '1.000001', code: '000001', market: 'sh', cost: 20, shares: 100 }), // 没行情，跳过
      e({ secid: '116.00700', code: '00700', market: 'hk', cost: 300, shares: 200 }),
      e({ secid: '105.AAPL', code: 'AAPL', market: 'us' }), // 没填成本，不计入
    ]
    const quotes = {
      '1.600519': q('1.600519', 1500, 1, 15),
      '116.00700': q('116.00700', 280, -1, -3),
    }
    const rows = portfolioByCurrency(items, quotes)
    expect(rows.map((r) => r.currency)).toEqual(['CNY', 'HKD'])

    const cny = rows[0]
    expect(cny).toMatchObject({ count: 1, marketValue: 150000, costValue: 100000, pnl: 50000, todayPnl: 1500 })
    expect(cny.pnlPct).toBeCloseTo(50)

    const hkd = rows[1]
    expect(hkd).toMatchObject({ count: 1, marketValue: 56000, costValue: 60000, pnl: -4000, todayPnl: -600 })
    expect(hkd.pnlPct).toBeCloseTo(-6.6667, 3)
  })
})

describe('groupStats / sortEntries', () => {
  const items = [
    e({ secid: '1.600519', code: '600519', market: 'sh', group: '核心' }),
    e({ secid: '0.000001', code: '000001', market: 'sz', group: '核心' }),
    e({ secid: '116.00700', code: '00700', market: 'hk' }),
  ]
  const quotes = {
    '1.600519': q('1.600519', 1, 2, 0),
    '0.000001': q('0.000001', 1, -2, 0),
    '116.00700': q('116.00700', 1, 1, 0),
  }

  it('未分组归到「未分组」，分组均值只算有行情的', () => {
    const stats = groupStats(items, quotes)
    expect(stats.map((s) => [s.group, s.count, s.up, s.down, s.avgPct])).toEqual([
      ['核心', 2, 1, 1, 0],
      ['未分组', 1, 1, 0, 1],
    ])
  })

  it('按涨跌幅排序，缺行情的排最后；custom 保持原序', () => {
    expect(sortEntries(items, quotes, 'pct').map((i) => i.code)).toEqual(['600519', '00700', '000001'])
    expect(sortEntries(items, quotes, 'custom')).toBe(items)
    expect(sortEntries(items, {}, 'pct').map((i) => i.code)).toEqual(['600519', '000001', '00700'])
  })
})
