// `onenav-import/v1` 信封解析的行为验证。
//
// 覆盖：
//  - 一个信封混多 kind、多目标（超市小票 = shopping + pantry + price）；
//  - 中文别名 kind、宽松日期/时间/金额写法；
//  - 老格式兼容：无 version 的纯数组（按字段判 kind）、fridge-import/v1 直通；
//  - 单条坏数据只进 warnings，其余照常导入；一条都不剩才进 errors；
//  - kind 认不出计入 unknownKinds；附件按 eventId 归属，孤儿照片被忽略；
//  - 超过单信封上限直接拒绝。

import { describe, expect, it } from 'vitest'
import {
  MAX_IMPORT_RECORDS,
  ONENAV_IMPORT_VERSION,
  detectLegacyKind,
  parseOnenavImport,
  toClock,
  toDateKey,
} from './import-envelope'

const NOW = new Date('2026-12-27T10:00:00+08:00')

describe('宽松字段解析', () => {
  it('日期支持 - / . 年月日，非法日期返回 null', () => {
    expect(toDateKey('2026-12-27')).toBe('2026-12-27')
    expect(toDateKey('2026/1/5')).toBe('2026-01-05')
    expect(toDateKey('2026年12月7日')).toBe('2026-12-07')
    expect(toDateKey('2026-02-30')).toBeNull()
    expect(toDateKey('下周')).toBeNull()
  })

  it('时间支持中文冒号与单位数', () => {
    expect(toClock('9:5')).toBe('09:05')
    expect(toClock('09：30')).toBe('09:30')
    expect(toClock('25:00')).toBe('')
    expect(toClock('晚上')).toBe('')
  })
})

describe('信封解析', () => {
  it('一个信封混六个 kind，目标映射正确', () => {
    const text = JSON.stringify({
      version: ONENAV_IMPORT_VERSION,
      source: 'agent',
      records: [
        { eventId: 'e1', kind: 'shopping', date: '2026-12-27', platform: '盒马', amount: '87.6' },
        { eventId: 'e1', kind: 'pantry', date: '2026-12-27', items: [{ name: '鲜牛奶', qty: '2', unit: '盒', category: 'dairy' }] },
        { eventId: 'e1', kind: 'price', date: '2026-12-27', priceKind: 'item', product: '鲜牛奶', unitPrice: '12.9' },
        { eventId: 'e2', kind: 'meal', date: '2026-12-27', restaurant: '老张面馆', items: ['牛肉面'], total: '58' },
        { eventId: 'e3', kind: 'expense', date: '2026-12-27', amount: 58, category: '餐饮', product: '牛肉面' },
        { eventId: 'e4', kind: 'event', date: '2026-12-30', title: '体检', startTime: '9:00' },
      ],
    })
    const res = parseOnenavImport(text, { now: NOW })
    expect(res.errors).toEqual([])
    expect(res.warnings).toEqual([])
    expect(res.records.map((r) => r.kind)).toEqual([
      'shopping',
      'pantry',
      'price',
      'meal',
      'expense',
      'event',
    ])

    const shopping = res.records[0] as any
    expect(shopping.amount).toBe(87.6)
    expect(shopping.platform).toBe('盒马')

    const pantry = res.records[1] as any
    expect(pantry.items[0]).toMatchObject({ name: '鲜牛奶', qty: 2, unit: '盒', category: 'dairy' })
    expect(pantry.merge).toBe('skip')

    const price = res.records[2] as any
    expect(price).toMatchObject({ priceKind: 'item', product: '鲜牛奶', unitPrice: 12.9 })

    const meal = res.records[3] as any
    expect(meal.items).toEqual([{ name: '牛肉面', qty: 1, price: null }])
    expect(meal.total).toBe(58)

    const event = res.records[5] as any
    expect(event).toMatchObject({ title: '体检', startTime: '09:00', allDay: false })
  })

  it('中文别名 kind 与中文日期也能认', () => {
    const res = parseOnenavImport(
      JSON.stringify({
        version: ONENAV_IMPORT_VERSION,
        records: [
          { kind: '支出', date: '2026年12月1号', amount: '35' },
          { kind: '就餐', date: '2026/12/2', items: [{ name: '小笼包' }] },
          { kind: '日程', date: '2026-12-03', title: '取快递' },
        ],
      }),
      { now: NOW },
    )
    expect(res.errors).toEqual([])
    expect(res.records.map((r) => r.kind)).toEqual(['expense', 'meal', 'event'])
    expect(res.records[0].date).toBe('2026-12-01')
    expect(res.records[1].date).toBe('2026-12-02')
  })

  it('商品报价的套餐/代金券按字段自动判定', () => {
    const res = parseOnenavImport(
      JSON.stringify([
        { kind: 'price', date: '2026-12-01', product: '双人餐', unitPrice: 128, items: [{ product: '牛排', quantity: 2 }] },
        { kind: 'price', date: '2026-12-01', product: '100 元代金券', cost: 88, faceValue: 100 },
      ]),
      { now: NOW },
    )
    expect(res.errors).toEqual([])
    expect((res.records[0] as any).priceKind).toBe('combo')
    expect((res.records[1] as any).priceKind).toBe('voucher')
  })

  it('没有 version 的纯数组按字段判 kind（老格式仍能导）', () => {
    const res = parseOnenavImport(
      JSON.stringify([
        { date: '2026-12-01', type: 'expense', amount: 35, category: '餐饮' },
        { date: '2026-12-01', kind: 'item', product: '牛奶', unitPrice: 12 },
        { date: '2026-12-01', restaurant: '面馆', items: [{ name: '面' }], total: 20 },
        { date: '2026-12-05', title: '开会', startTime: '10:00' },
      ]),
      { now: NOW },
    )
    expect(res.errors).toEqual([])
    expect(res.records.map((r) => r.kind)).toEqual(['expense', 'price', 'meal', 'event'])
    expect(res.warnings.filter((w) => w.includes('没有 kind')).length).toBe(4)
  })

  it('fridge-import/v1 老格式直通为一条食材入库', () => {
    const res = parseOnenavImport(
      JSON.stringify({
        version: 'fridge-import/v1',
        items: [{ name: '鸡蛋', qty: 6, unit: '个', category: 'egg' }],
        orders: [{ source: '盒马', orderedAt: '2026-12-20', items: [{ name: '三文鱼', qty: 1, category: 'meat' }] }],
      }),
      { now: NOW },
    )
    expect(res.errors).toEqual([])
    expect(res.records).toHaveLength(1)
    const rec = res.records[0] as any
    expect(rec.kind).toBe('pantry')
    expect(rec.items.map((i: any) => i.name).sort()).toEqual(['三文鱼', '鸡蛋'])
  })

  it('单条坏数据只进 warnings，其余照常；全部坏才进 errors', () => {
    const mixed = parseOnenavImport(
      JSON.stringify({
        version: ONENAV_IMPORT_VERSION,
        records: [
          { kind: 'meal', date: '2026-12-01', items: [] },
          { kind: 'expense', date: '2026-12-01', amount: 20 },
        ],
      }),
      { now: NOW },
    )
    expect(mixed.errors).toEqual([])
    expect(mixed.records).toHaveLength(1)
    expect(mixed.warnings[0]).toContain('没有可用的菜品')

    const allBad = parseOnenavImport(
      JSON.stringify({
        version: ONENAV_IMPORT_VERSION,
        records: [{ kind: 'expense', date: '2026-12-01', amount: 0 }],
      }),
      { now: NOW },
    )
    expect(allBad.records).toEqual([])
    expect(allBad.errors.length).toBe(1)
    expect(allBad.errors[0]).toContain('没有一条能导入')
  })

  it('kind 认不出计入 unknownKinds，且不阻断其他条', () => {
    const res = parseOnenavImport(
      JSON.stringify({
        version: ONENAV_IMPORT_VERSION,
        records: [{ kind: '外星记录', date: '2026-12-01' }, { kind: 'expense', date: '2026-12-01', amount: 9 }],
      }),
      { now: NOW },
    )
    expect(res.unknownKinds).toBe(1)
    expect(res.records).toHaveLength(1)
    expect(res.warnings.some((w) => w.includes('kind 认不出'))).toBe(true)
  })

  it('附件按 eventId 归属到记录，孤儿照片被忽略并提示', () => {
    const res = parseOnenavImport(
      JSON.stringify({
        version: ONENAV_IMPORT_VERSION,
        records: [
          { eventId: 'e1', kind: 'meal', date: '2026-12-01', restaurant: 'A', items: [{ name: '菜' }] },
          { eventId: 'e2', kind: 'expense', date: '2026-12-01', amount: 10 },
        ],
        attachments: [
          { ref: 'e1', dataUrl: 'data:image/jpeg;base64,AAA', caption: '小票' },
          { ref: 'zzz', dataUrl: 'data:image/jpeg;base64,BBB' },
        ],
      }),
      { now: NOW },
    )
    expect(res.errors).toEqual([])
    expect(res.attachments).toHaveLength(1)
    expect(res.attachments[0]).toMatchObject({ ref: 'e1', mime: 'image/jpeg' })
    expect(res.records[0].photos).toEqual(['e1'])
    expect(res.records[1].photos).toBeUndefined()
    expect(res.warnings.some((w) => w.includes('没有归属记录'))).toBe(true)
  })

  it('超过单信封上限直接拒绝', () => {
    const records = Array.from({ length: MAX_IMPORT_RECORDS + 1 }, (_, i) => ({
      kind: 'expense',
      date: '2026-12-01',
      amount: i + 1,
    }))
    const res = parseOnenavImport(JSON.stringify({ version: ONENAV_IMPORT_VERSION, records }), { now: NOW })
    expect(res.records).toEqual([])
    expect(res.errors[0]).toContain(`最多导 ${MAX_IMPORT_RECORDS} 条`)
  })

  it('version 不对时报错，空内容/坏 JSON 也报错', () => {
    expect(
      parseOnenavImport(JSON.stringify({ version: 'onenav-import/v2', records: [] })).errors[0],
    ).toContain('version 必须是')
    expect(parseOnenavImport('   ').errors[0]).toContain('内容为空')
    expect(parseOnenavImport('{oops').errors[0]).toContain('不是合法 JSON')
  })

  it('AI 输出的代码围栏与前后说明文字能被剥掉', () => {
    const res = parseOnenavImport(
      '好的，这是结果：\n```json\n' +
        JSON.stringify({ version: ONENAV_IMPORT_VERSION, records: [{ kind: 'expense', date: '2026-12-01', amount: 5 }] }) +
        '\n```\n需要我再补充吗？',
      { now: NOW },
    )
    expect(res.errors).toEqual([])
    expect(res.records).toHaveLength(1)
  })

  it('detectLegacyKind 的优先级：日程 > 报价 > 就餐 > 支出', () => {
    expect(detectLegacyKind({ title: '开会', date: '2026-12-01' })).toBe('event')
    expect(detectLegacyKind({ unitPrice: 12, product: '奶' })).toBe('price')
    expect(detectLegacyKind({ items: [{ name: 'a' }], restaurant: 'x' })).toBe('meal')
    expect(detectLegacyKind({ amount: 10, category: '餐饮' })).toBe('expense')
    expect(detectLegacyKind({ nothing: true })).toBeNull()
  })
})
