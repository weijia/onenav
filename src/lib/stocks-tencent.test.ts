import { describe, it, expect } from 'vitest'
import {
  buildTencentUrl,
  parseTencentLine,
  parseTencentResponse,
  symbolToSecid,
  tencentSymbol,
} from './stocks-tencent'
import { fetchQuotesWithFallback } from './stocks-quotes'

const A_SHARE =
  'v_sh600519="1~贵州茅台~600519~1531.49~1526.75~1518.75~20681~13018~7663~1531.30~1~1531.26~1~1531.14~1~1531.11~1~1531.10~1~1531.49~44~1531.50~2~1531.90~2~1531.91~2~1531.99~2~~20261225161444~4.74~0.31~1537.70~1518.00~1531.49/20681/3166580645~20681~316658~0.17~23.30";'
const HK =
  'v_hk00700="100~腾讯控股~00700~359.000~360.600~356.800~10113183.0~0~0~359.000~0~0~0~0~0~0~0~0~0~359.000~0~0~0~0~0~0~0~0~0~10113183.0~2026/12/24 11:59:59~-1.600~-0.44~361.600~355.800~359.000~10113183.0~3621";'
const US =
  'v_usAAPL="200~苹果~AAPL.OQ~345.67~342.43~343.58~12929927~0~0~345.52~40~0~0~0~0~0~0~0~0~345.55~80~0~0~0~0~0~0~0~0~~2026-12-24 13:00:01~3.24~0.95~345.83~342.60~USD~12929927~4459499790";'
const INDEX =
  'v_sh000001="1~上证指数~000001~3557.74~3583.72~3577.83~386261986~0~0~0.00~0~0.00~0~0.00~0~0.00~0~0.00~0~0.00~0~0.00~0~0.00~0~0.00~0~0.00~0~~20261225161427~-25.98~-0.72~3600.39~3555.59~3557.74/386261986/556000000000";'

describe('tencentSymbol / symbolToSecid', () => {
  it('secid 映射到腾讯代码', () => {
    expect(tencentSymbol('1.600519')).toBe('sh600519')
    expect(tencentSymbol('0.000001')).toBe('sz000001')
    expect(tencentSymbol('116.00700')).toBe('hk00700')
    expect(tencentSymbol('105.aapl')).toBe('usAAPL')
    expect(tencentSymbol('0.430047')).toBe('bj430047')
    expect(tencentSymbol('')).toBe(null)
  })

  it('腾讯代码回到 secid，美股按后缀判市场号', () => {
    expect(symbolToSecid('sh600519')).toBe('1.600519')
    expect(symbolToSecid('sz000001')).toBe('0.000001')
    expect(symbolToSecid('hk00700')).toBe('116.00700')
    expect(symbolToSecid('usAAPL', 'AAPL.OQ')).toBe('105.AAPL')
    expect(symbolToSecid('usIBM', 'IBM.N')).toBe('106.IBM')
    expect(symbolToSecid('usXYZ', 'XYZ.AM')).toBe('107.XYZ')
  })

  it('URL 用逗号拼代码', () => {
    expect(buildTencentUrl(['1.600519', '116.00700'], 'https://qt.gtimg.cn/q=')).toBe(
      'https://qt.gtimg.cn/q=sh600519,hk00700',
    )
  })
})

describe('parseTencentLine', () => {
  it('A 股：现价/涨跌幅/开高低/成交额/时间都对得上', () => {
    const q = parseTencentLine(A_SHARE)!
    expect(q.id).toBe('1.600519')
    expect(q.code).toBe('600519')
    expect(q.name).toBe('贵州茅台')
    expect(q.price).toBe(1531.49)
    expect(q.prevClose).toBe(1526.75)
    expect(q.open).toBe(1518.75)
    expect(q.diff).toBe(4.74)
    expect(q.pct).toBe(0.31)
    expect(q.high).toBe(1537.7)
    expect(q.low).toBe(1518)
    expect(q.amount).toBe(3166580645)
    expect(q.at).toBe(Math.floor(new Date('2026-12-25T16:14:44+08:00').getTime() / 1000))
  })

  it('港股时间格式不同也能定位', () => {
    const q = parseTencentLine(HK)!
    expect(q.id).toBe('116.00700')
    expect(q.price).toBe(359)
    expect(q.pct).toBe(-0.44)
    expect(q.diff).toBe(-1.6)
    expect(q.high).toBe(361.6)
    expect(q.low).toBe(355.8)
  })

  it('美股按 .OQ 归到 105', () => {
    const q = parseTencentLine(US)!
    expect(q.id).toBe('105.AAPL')
    expect(q.price).toBe(345.67)
    expect(q.pct).toBe(0.95)
    expect(q.high).toBe(345.83)
    expect(q.low).toBe(342.6)
  })

  it('指数走 sh 前缀', () => {
    const q = parseTencentLine(INDEX)!
    expect(q.id).toBe('1.000001')
    expect(q.price).toBe(3557.74)
    expect(q.pct).toBe(-0.72)
    expect(q.amount).toBe(556000000000)
  })

  it('空值/坏行跳过', () => {
    expect(parseTencentLine('v_sz600519="";')).toBe(null)
    expect(parseTencentLine('garbage')).toBe(null)
    expect(parseTencentLine('')).toBe(null)
    expect(parseTencentResponse(`${A_SHARE}\nv_sz600519="";`)).toHaveLength(1)
  })
})

describe('fetchQuotesWithFallback', () => {
  it('东财不可达时用腾讯补上，source 标 tencent', async () => {
    const calls: string[] = []
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input)
      calls.push(url)
      if (url.includes('push2.eastmoney.com')) throw new TypeError('Failed to fetch')
      return new Response(`${A_SHARE}\n${HK}`, { status: 200 })
    }) as unknown as typeof fetch

    const res = await fetchQuotesWithFallback(['1.600519', '116.00700'], { fetchImpl })
    expect(calls.some((u) => u.includes('push2.eastmoney.com'))).toBe(true)
    expect(calls.some((u) => u.includes('qt.gtimg.cn'))).toBe(true)
    expect(res.quotes.map((q) => q.id).sort()).toEqual(['1.600519', '116.00700'])
    expect(res.failed).toEqual([])
    expect(res.source).toBe('tencent')
    expect(res.error).toBe(null)
  })

  it('东财正常时不打备用源', async () => {
    const calls: string[] = []
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input)
      calls.push(url)
      return new Response(
        JSON.stringify({ rc: 0, data: { diff: [{ f12: '600519', f13: 1, f14: '贵州茅台', f2: 1531.49, f3: 0.31 }] } }),
        { status: 200 },
      )
    }) as unknown as typeof fetch

    const res = await fetchQuotesWithFallback(['1.600519'], { fetchImpl })
    expect(calls.some((u) => u.includes('qt.gtimg.cn'))).toBe(false)
    expect(res.source).toBe('eastmoney')
  })
})
