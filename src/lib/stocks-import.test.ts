// 导入格式（stocks-import）测试：两种入口、校验、**只增不删**的合并语义。
import { describe, it, expect } from 'vitest'
import {
  STOCKS_AGENT_PROMPT,
  STOCKS_IMPORT_VERSION,
  mergeStocksImport,
  parseStocksImport,
  sampleStocksImport,
} from './stocks-import'
import { emptyStocksState, type StockEntry } from './stocks-model'

const NOW = new Date('2026-12-27T02:00:00.000Z')

function ok(text: string) {
  const res = parseStocksImport(text, NOW)
  if (!res.ok) throw new Error(`应解析成功：${res.errors.join('；')}`)
  return res
}

function existing(partial: Partial<StockEntry> & Pick<StockEntry, 'secid' | 'code' | 'market'>): StockEntry {
  return {
    id: `id-${partial.secid}`,
    name: '',
    addedAt: '2026-12-01T00:00:00.000Z',
    ...partial,
  }
}

describe('parseStocksImport — JSON', () => {
  it('解析完整格式，字段归一化', () => {
    const res = ok(
      JSON.stringify({
        version: STOCKS_IMPORT_VERSION,
        stocks: [
          { code: '600519', name: '贵州茅台', group: ' 核心 ', cost: 1500, shares: 100, note: '长期' },
          { secid: '116.00700', name: '腾讯控股' },
        ],
      }),
    )
    expect(res.items).toHaveLength(2)
    expect(res.items[0]).toMatchObject({
      code: '600519',
      market: 'sh',
      secid: '1.600519',
      name: '贵州茅台',
      group: '核心',
      cost: 1500,
      shares: 100,
      source: '导入',
    })
    expect(res.items[0].addedAt).toBe(NOW.toISOString())
    expect(res.items[1].secid).toBe('116.00700')
    expect(res.remove).toEqual([])
  })

  it('market 字段优先于代码推断（530000 可写死成沪市）', () => {
    const res = ok(JSON.stringify({ version: STOCKS_IMPORT_VERSION, stocks: [{ code: '530000', market: 'sh' }] }))
    expect(res.items[0].secid).toBe('1.530000')
  })

  it('版本号不对直接失败；缺版本号只警告', () => {
    const bad = parseStocksImport(JSON.stringify({ version: 'stocks-import/v2', stocks: [{ code: '600519' }] }), NOW)
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.errors[0]).toContain('stocks-import/v1')

    const noVersion = ok(JSON.stringify({ stocks: [{ code: '600519' }] }))
    expect(noVersion.warnings.join()).toContain('没有 version')
  })

  it('顶层数组按列表解析', () => {
    const res = ok(JSON.stringify([{ code: '600519' }, { code: 'AAPL' }]))
    expect(res.items.map((i) => i.secid)).toEqual(['1.600519', '105.AAPL'])
    expect(res.warnings.join()).toContain('顶层是数组')
  })

  it('成本/持仓必须是正数', () => {
    const bad = parseStocksImport(JSON.stringify({ version: STOCKS_IMPORT_VERSION, stocks: [{ code: '600519', cost: 0 }] }), NOW)
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.errors[0]).toContain('cost')
  })

  it('同一只股票重复出现时合并成一条', () => {
    const res = ok(
      JSON.stringify({
        version: STOCKS_IMPORT_VERSION,
        stocks: [{ code: '600519', name: '茅台' }, { code: '1.600519', group: '核心' }],
      }),
    )
    expect(res.items).toHaveLength(1)
    expect(res.items[0]).toMatchObject({ name: '茅台', group: '核心' })
    expect(res.warnings.join()).toContain('重复')
  })

  it('只有 remove 也算合法（纯删除请求）', () => {
    const res = ok(JSON.stringify({ version: STOCKS_IMPORT_VERSION, remove: ['600519', 'AAPL'] }))
    expect(res.items).toHaveLength(0)
    expect(res.remove).toEqual(['1.600519', '105.aapl'])
  })
})

describe('parseStocksImport — 纯文本清单', () => {
  it('一行一只，支持注释、名称、key=value', () => {
    const res = ok(
      ['# 我的自选', '600519 贵州茅台 cost=1500 shares=100 group=核心', '00700 腾讯控股', 'AAPL'].join('\n'),
    )
    expect(res.items).toHaveLength(3)
    expect(res.items[0]).toMatchObject({ code: '600519', name: '贵州茅台', cost: 1500, shares: 100, group: '核心' })
    expect(res.items[1].secid).toBe('116.00700')
    expect(res.items[2].secid).toBe('105.AAPL')
    expect(res.warnings.join()).toContain('不会删除')
  })

  it('坏行报出行号', () => {
    const bad = parseStocksImport('600519\n随便写点什么', NOW)
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.errors[0]).toContain('第 2 行')
  })
})

describe('mergeStocksImport', () => {
  const base = emptyStocksState(NOW)
  const moutai = existing({ secid: '1.600519', code: '600519', market: 'sh', name: '贵州茅台', cost: 1400, shares: 100 })
  const tencent = existing({ secid: '116.00700', code: '00700', market: 'hk', name: '腾讯控股' })
  const state = { ...base, items: [moutai, tencent] }

  it('默认 merge：只新增 + 补空字段，未提到的股票原样保留', () => {
    const imported = ok(
      JSON.stringify({
        version: STOCKS_IMPORT_VERSION,
        stocks: [
          { code: '600519', cost: 1500, group: '核心' },
          { code: 'AAPL', name: '苹果' },
        ],
      }),
    )
    const report = mergeStocksImport(state, imported, 'merge', NOW)
    expect(report.added).toBe(1)
    expect(report.updated).toBe(1)
    expect(report.removed).toBe(0)
    expect(report.state.items).toHaveLength(3)

    const after = report.state.items.find((i) => i.secid === '1.600519')!
    expect(after.cost).toBe(1400) // 已有成本不被覆盖
    expect(after.group).toBe('核心') // 空分组被补上
    expect(report.state.items.find((i) => i.secid === '116.00700')).toEqual(tencent)
    expect(report.state.items.find((i) => i.secid === '105.AAPL')?.name).toBe('苹果')
  })

  it('update 覆盖字段但保留 id 与加入时间', () => {
    const imported = ok(
      JSON.stringify({ version: STOCKS_IMPORT_VERSION, stocks: [{ code: '600519', cost: 1500, name: '茅台' }] }),
    )
    const report = mergeStocksImport(state, imported, 'update', NOW)
    const after = report.state.items.find((i) => i.secid === '1.600519')!
    expect(after.cost).toBe(1500)
    expect(after.name).toBe('茅台')
    expect(after.id).toBe(moutai.id)
    expect(after.addedAt).toBe(moutai.addedAt)
    expect(report.updated).toBe(1)
    expect(report.state.items).toHaveLength(2)
  })

  it('完全相同的重复导入只计 kept，不改数据', () => {
    const imported = ok(JSON.stringify({ version: STOCKS_IMPORT_VERSION, stocks: [{ code: '600519', name: '贵州茅台', cost: 1400, shares: 100 }] }))
    const report = mergeStocksImport(state, imported, 'merge', NOW)
    expect(report).toMatchObject({ added: 0, updated: 0, kept: 1, removed: 0 })
  })

  it('只有显式 remove 才删除，且不影响其他条目', () => {
    const imported = ok(JSON.stringify({ version: STOCKS_IMPORT_VERSION, remove: ['00700'] }))
    const report = mergeStocksImport(state, imported, 'merge', NOW)
    expect(report.removed).toBe(1)
    expect(report.state.items.map((i) => i.secid)).toEqual(['1.600519'])
  })

  it('空导入不会清空清单', () => {
    const report = mergeStocksImport(state, { items: [] }, 'merge', NOW)
    expect(report.state.items).toHaveLength(2)
    expect(report.added + report.updated + report.removed).toBe(0)
  })
})

describe('示例与提示词', () => {
  it('sample 能被自己的校验器解析', () => {
    const res = parseStocksImport(sampleStocksImport(NOW), NOW)
    expect(res.ok).toBe(true)
    if (res.ok) expect(res.items.length).toBeGreaterThan(0)
  })

  it('提示词里写明「不要输出 remove」与版本号', () => {
    expect(STOCKS_AGENT_PROMPT).toContain('stocks-import/v1')
    expect(STOCKS_AGENT_PROMPT).toContain('绝对不要输出 remove')
  })
})
