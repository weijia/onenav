// 关注股票的数据模型（stocks-model）纯函数测试：代码写法归一化、市场推断、secid 候选。
import { describe, it, expect } from 'vitest'
import {
  inferMarketFromCode,
  marketOfSecid,
  normalizeStockCode,
  parseStockRef,
  secidCandidates,
  secidFor,
  stockKey,
} from './stocks-model'

function ref(raw: string) {
  const res = parseStockRef(raw)
  if (!res.ok) throw new Error(`应解析成功：${raw} → ${res.error}`)
  return res.ref
}

describe('parseStockRef', () => {
  it('裸 A 股代码按首位推断市场', () => {
    expect(ref('600519')).toEqual({ code: '600519', market: 'sh', secid: '1.600519' })
    expect(ref('000001')).toEqual({ code: '000001', market: 'sz', secid: '0.000001' })
    expect(ref('300750')).toEqual({ code: '300750', market: 'sz', secid: '0.300750' })
    expect(ref('510300')).toEqual({ code: '510300', market: 'sh', secid: '1.510300' })
    expect(ref('830799')).toEqual({ code: '830799', market: 'bj', secid: '0.830799' })
  })

  it('港股 4/5 位补足 5 位，美股字母大写', () => {
    expect(ref('00700')).toEqual({ code: '00700', market: 'hk', secid: '116.00700' })
    expect(ref('0700')).toEqual({ code: '00700', market: 'hk', secid: '116.00700' })
    expect(ref('aapl')).toEqual({ code: 'AAPL', market: 'us', secid: '105.AAPL' })
  })

  it('前缀 / 后缀 / 显式 secid 三种写法', () => {
    expect(ref('sh600519').secid).toBe('1.600519')
    expect(ref('SZ000001').secid).toBe('0.000001')
    expect(ref('HK00700').secid).toBe('116.00700')
    expect(ref('600519.SH').secid).toBe('1.600519')
    expect(ref('00700.HK').secid).toBe('116.00700')
    expect(ref('1.600519').secid).toBe('1.600519')
    expect(ref('116.00700').secid).toBe('116.00700')
    expect(ref('106.BABA')).toEqual({ code: 'BABA', market: 'us', secid: '106.BABA' })
  })

  it('「USB」这类以 US 开头的美股代码不会被当成市场前缀', () => {
    expect(ref('USB')).toEqual({ code: 'USB', market: 'us', secid: '105.USB' })
  })

  it('指数用显式市场号能落到沪市', () => {
    expect(ref('1.000300')).toEqual({ code: '000300', market: 'sh', secid: '1.000300' })
    expect(ref('sh000001')).toEqual({ code: '000001', market: 'sh', secid: '1.000001' })
  })

  it('非法输入给出可读错误', () => {
    const bad = parseStockRef('不是代码!!')
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.error).toContain('认不出')
    expect(parseStockRef('').ok).toBe(false)
    expect(parseStockRef('999.BABA').ok).toBe(false)
  })
})

describe('市场与 secid 工具', () => {
  it('marketOfSecid 用代码区分深市与北交所', () => {
    expect(marketOfSecid('1.600519', '600519')).toBe('sh')
    expect(marketOfSecid('0.000001', '000001')).toBe('sz')
    expect(marketOfSecid('0.830799', '830799')).toBe('bj')
    expect(marketOfSecid('116.00700', '00700')).toBe('hk')
    expect(marketOfSecid('106.BABA', 'BABA')).toBe('us')
    expect(marketOfSecid('9.XXXX')).toBe(null)
  })

  it('inferMarketFromCode 覆盖 A 股 / 港股 / 美股', () => {
    expect(inferMarketFromCode('600519')).toBe('sh')
    expect(inferMarketFromCode('430047')).toBe('bj')
    expect(inferMarketFromCode('00700')).toBe('hk')
    expect(inferMarketFromCode('AAPL')).toBe('us')
    expect(inferMarketFromCode('60051')).toBe('hk')
  })

  it('secidCandidates：美股带三个市场号，沪深带对方市场号兜底', () => {
    expect(secidCandidates({ secid: '105.AAPL', code: 'AAPL', market: 'us' })).toEqual([
      '105.AAPL',
      '106.AAPL',
      '107.AAPL',
    ])
    expect(secidCandidates({ secid: '0.000300', code: '000300', market: 'sz' })).toEqual([
      '0.000300',
      '1.000300',
    ])
    expect(secidCandidates({ secid: '116.00700', code: '00700', market: 'hk' })).toEqual(['116.00700'])
  })

  it('其他小工具', () => {
    expect(normalizeStockCode('700', 'hk')).toBe('00700')
    expect(secidFor('us', 'AAPL')).toBe('105.AAPL')
    expect(stockKey({ secid: '106.BABA' })).toBe('106.baba')
  })
})
