// 行情抓取/解析（stocks-quotes）纯函数测试：响应解析、字段缺失、secid 归位与自愈、格式化。
import { describe, it, expect } from 'vitest'
import {
  buildQuoteUrl,
  fetchQuotes,
  fmtAmount,
  fmtPct,
  formatQuoteTime,
  matchQuotes,
  parseQuoteResponse,
  pctTone,
} from './stocks-quotes'
import type { StockEntry } from './stocks-model'

function entry(partial: Partial<StockEntry> & Pick<StockEntry, 'secid' | 'code' | 'market'>): StockEntry {
  return {
    id: partial.secid,
    name: partial.name ?? '',
    addedAt: '2026-12-27T00:00:00.000Z',
    ...partial,
  }
}

const SAMPLE = JSON.stringify({
  rc: 0,
  data: {
    total: 3,
    diff: [
      { f2: 1531.49, f3: 0.31, f4: 4.74, f5: 20681, f6: 3166580645.0, f12: '600519', f13: 1, f14: '贵州茅台', f15: 1537.7, f16: 1518.0, f17: 1518.75, f18: 1526.75, f124: 1798186301 },
      { f2: '-', f3: '-', f4: '-', f12: '000002', f13: 0, f14: '万科A' },
      { f2: 359.0, f3: -0.44, f12: '00700', f13: 116, f14: '腾讯控股' },
    ],
  },
})

describe('parseQuoteResponse', () => {
  it('解析正常字段，并把 "-" 转成 null', () => {
    const quotes = parseQuoteResponse(SAMPLE)
    expect(quotes).toHaveLength(3)
    expect(quotes[0]).toMatchObject({ id: '1.600519', code: '600519', name: '贵州茅台', price: 1531.49, pct: 0.31 })
    expect(quotes[0].at).toBe(1798186301)
    expect(quotes[1]).toMatchObject({ id: '0.000002', price: null, pct: null })
    expect(quotes[2]).toMatchObject({ id: '116.00700', pct: -0.44 })
  })

  it('兼容 JSONP 包装，坏内容返回空数组', () => {
    const wrapped = `cb(${SAMPLE});`
    expect(parseQuoteResponse(wrapped)).toHaveLength(3)
    expect(parseQuoteResponse('<html>502</html>')).toEqual([])
    expect(parseQuoteResponse('')).toEqual([])
    expect(parseQuoteResponse('{"data":null}')).toEqual([])
  })
})

describe('buildQuoteUrl / fetchQuotes', () => {
  it('URL 带 secids、fltt=2 与时间戳', () => {
    const url = buildQuoteUrl(['1.600519', '116.00700'], 'https://push2.eastmoney.com/api/qt/ulist.np/get', 123)
    expect(url).toContain('fltt=2')
    expect(url).toContain(`secids=${encodeURIComponent('1.600519,116.00700')}`)
    expect(url).toContain('_=123')
  })

  it('按批请求，单批内的无效 secid 记进 failed', async () => {
    const calls: string[] = []
    const fetchImpl = (async (input: any) => {
      calls.push(String(input))
      return {
        ok: true,
        text: async () =>
          JSON.stringify({
            data: { diff: [{ f2: 1, f3: 0, f12: '600519', f13: 1, f14: '贵州茅台' }] },
          }),
      } as any
    }) as unknown as typeof fetch

    const res = await fetchQuotes(['1.600519', '0.999999'], { fetchImpl })
    expect(calls).toHaveLength(1)
    expect(res.quotes.map((q) => q.id)).toEqual(['1.600519'])
    expect(res.failed).toEqual(['0.999999'])
    expect(res.error).toBe(null)
  })

  it('接口整体失败时返回 error，不抛异常', async () => {
    const fetchImpl = (async () => {
      throw new Error('network down')
    }) as unknown as typeof fetch
    const res = await fetchQuotes(['1.600519'], { fetchImpl })
    expect(res.quotes).toEqual([])
    expect(res.error).toContain('network down')
    expect(res.failed).toEqual(['1.600519'])
  })
})

describe('matchQuotes', () => {
  it('按 secid 归位；指数市场号猜错时给出 correction', () => {
    const items = [
      entry({ secid: '1.600519', code: '600519', market: 'sh' }),
      entry({ secid: '0.000300', code: '000300', market: 'sz' }),
      entry({ secid: '105.AAPL', code: 'AAPL', market: 'us' }),
    ]
    const quotes = parseQuoteResponse(
      JSON.stringify({
        data: {
          diff: [
            { f2: 1531.49, f3: 0.31, f12: '600519', f13: 1, f14: '贵州茅台' },
            { f2: 3902.84, f3: -0.68, f12: '000300', f13: 1, f14: '沪深300' },
            { f2: 345.67, f3: 0.95, f12: 'AAPL', f13: 105, f14: '苹果' },
          ],
        },
      }),
    )
    const res = matchQuotes(items, quotes)
    expect(Object.keys(res.bySecid).sort()).toEqual(['0.000300', '1.600519', '105.AAPL'])
    expect(res.bySecid['0.000300'].id).toBe('1.000300')
    expect(res.corrections).toEqual([{ id: '0.000300', secid: '1.000300', market: 'sh', name: '沪深300' }])
    expect(res.missing).toBe(0)
  })

  it('没取到的条目只计 missing', () => {
    const items = [entry({ secid: '1.600519', code: '600519', market: 'sh' })]
    const res = matchQuotes(items, [])
    expect(res.missing).toBe(1)
    expect(res.bySecid).toEqual({})
  })
})

describe('格式化', () => {
  it('涨跌幅/涨跌额带符号，成交额按万/亿', () => {
    expect(fmtPct(1.234)).toBe('+1.23%')
    expect(fmtPct(-0.4)).toBe('-0.40%')
    expect(fmtPct(null)).toBe('—')
    expect(fmtAmount(3166580645)).toBe('31.67 亿')
    expect(fmtAmount(12345)).toBe('1.23 万')
  })

  it('pctTone 红涨绿跌', () => {
    expect(pctTone(1)).toBe('up')
    expect(pctTone(-1)).toBe('down')
    expect(pctTone(0)).toBe('flat')
    expect(pctTone(null)).toBe('flat')
  })

  it('formatQuoteTime 把秒级时间戳转本地时间', () => {
    const ts = Math.floor(new Date(2026, 11, 26, 14, 3, 5).getTime() / 1000)
    expect(formatQuoteTime(ts)).toBe('14:03:05')
    expect(formatQuoteTime(null)).toBe('—')
  })
})
