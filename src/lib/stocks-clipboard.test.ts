// 剪贴板嗅探测试：只提示不落库，宁可漏判不要误判。
import { describe, it, expect } from 'vitest'
import { sniffStocksClipboard } from './stocks-clipboard'
import { STOCKS_IMPORT_VERSION } from './stocks-import'

describe('sniffStocksClipboard — 命中', () => {
  it('识别 stocks-import/v1 JSON', () => {
    const hit = sniffStocksClipboard(
      JSON.stringify({
        version: STOCKS_IMPORT_VERSION,
        stocks: [{ code: '600519', name: '贵州茅台' }, { code: '00700', name: '腾讯控股' }],
      }),
    )
    expect(hit).toMatchObject({ kind: 'json', count: 2, remove: 0 })
    expect(hit?.names).toEqual(['贵州茅台', '腾讯控股'])
  })

  it('识别没有 version 的顶层数组（页面按 v1 解析）', () => {
    const hit = sniffStocksClipboard('[{"code":"AAPL"},{"secid":"1.600519"}]')
    expect(hit).toMatchObject({ kind: 'json', count: 2 })
  })

  it('识别带 remove 的内容', () => {
    const hit = sniffStocksClipboard(
      JSON.stringify({ version: STOCKS_IMPORT_VERSION, stocks: [{ code: '600519' }], remove: ['00700'] }),
    )
    expect(hit).toMatchObject({ kind: 'json', count: 1, remove: 1 })
  })

  it('识别一行一只的代码清单', () => {
    const hit = sniffStocksClipboard('600519 贵州茅台 cost=1500\n# 注释行\n300750 宁德时代\n00700')
    expect(hit).toMatchObject({ kind: 'text', count: 3 })
    expect(hit?.names).toEqual(['贵州茅台', '宁德时代', '00700'])
  })

  it('名字缺失时用代码兜底', () => {
    const hit = sniffStocksClipboard('600519')
    expect(hit?.names).toEqual(['600519'])
  })
})

describe('sniffStocksClipboard — 不命中', () => {
  it('空内容', () => {
    expect(sniffStocksClipboard('')).toBeNull()
    expect(sniffStocksClipboard('   \n ')).toBeNull()
  })

  it('普通文章/日志', () => {
    expect(sniffStocksClipboard('今天的复盘：大盘缩量反弹，明天关注量能。')).toBeNull()
    expect(sniffStocksClipboard('2026-12-27 13:20:39 INFO server started')).toBeNull()
  })

  it('清单里有一行认不出就整段忽略（避免半截导入）', () => {
    expect(sniffStocksClipboard('600519 贵州茅台\n我的持仓如下\n300750 宁德时代')).toBeNull()
  })

  it('非法 JSON', () => {
    expect(sniffStocksClipboard('{"version":"stocks-import/v1","stocks":[')).toBeNull()
  })

  it('版本号不对', () => {
    expect(
      sniffStocksClipboard(JSON.stringify({ version: 'stocks-import/v0', stocks: [{ code: '600519' }] })),
    ).toBeNull()
  })

  it('空数组', () => {
    expect(sniffStocksClipboard(JSON.stringify({ version: STOCKS_IMPORT_VERSION, stocks: [] }))).toBeNull()
  })

  it('超长内容（整篇文档）', () => {
    const long = `${'600519 贵州茅台\n'.repeat(4000)}`
    expect(sniffStocksClipboard(long)).toBeNull()
  })

  it('行数超上限', () => {
    const many = Array.from({ length: 320 }, (_, i) => `60${String(i).padStart(4, '0')}`).join('\n')
    expect(sniffStocksClipboard(many)).toBeNull()
  })
})
