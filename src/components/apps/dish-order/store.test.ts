// 点菜记录存储层（统一账本库 `bk:dish:<id>`）的行为验证。
//
// 覆盖：
//  - 记录落在账本库的 `bk:dish:<id>`，带 type/date/createdAt 统一信封；
//  - 按月筛选、跨月全量读取、排序（日期倒序、同日 id 倒序）；
//  - 覆盖写不会产生冲突（拿 _rev 更新，createdAt 保留）；
//  - 批量导入默认去重、overwrite 时覆盖；
//  - 删除是真删（不留记录），重复删除不抛错；
//  - 非 dish 文档 / 坏文档不会被当成记录读出来。
//
// 真实 PouchDB（memory 适配器）+ mock 掉 `@/lib/bookkeeping-db` 的库句柄，
// 与 fridge-db.test.ts 的手法一致。

import { afterAll, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ db: null as any }))

vi.mock('@/lib/bookkeeping-db', () => ({
  getBookkeepingDb: async () => h.db,
  getBookkeepingPouchDB: async () => h.db,
  BK_PREFIX: 'bk:',
  BK_END: 'bk:\uffff',
}))

if (typeof (globalThis as any).self === 'undefined') (globalThis as any).self = globalThis

const PouchDBMod: any = (await import('pouchdb-browser')).default
const memoryAdapter: any = (await import('pouchdb-adapter-memory')).default
PouchDBMod.plugin(memoryAdapter)

let seq = 0

async function freshDb() {
  h.db = new PouchDBMod(`bk-dish-test-${Date.now()}-${seq++}`, { adapter: 'memory' })
  return import('./store')
}

function order(over: Record<string, unknown> = {}) {
  return {
    id: '2026-12-01-a1b2',
    date: '2026-12-01',
    items: [{ name: '红烧肉', qty: 1, price: 38 }],
    total: 38,
    createdAt: 1_700_000_000_000,
    source: 'manual' as const,
    ...over,
  }
}

afterAll(async () => {
  await h.db?.destroy?.().catch(() => undefined)
})

describe('点菜记录存储（bk:dish）', () => {
  it('空库读出空列表，月份列表也为空', async () => {
    const { readOrders, listMonths } = await freshDb()
    expect(await readOrders()).toEqual([])
    expect(await listMonths()).toEqual([])
  })

  it('写入后落在 bk:dish:<id> 并带统一信封，读回字段一致', async () => {
    const { readOrders, writeOrder, dishDocId } = await freshDb()
    await writeOrder(order({ restaurant: '楼下小馆', meal: 'dinner', people: 2, note: '好吃' }))

    const doc = await h.db.get(dishDocId('2026-12-01-a1b2'))
    expect(doc.type).toBe('dish')
    expect(doc.date).toBe('2026-12-01')
    expect(typeof doc.createdAt).toBe('number')
    expect(typeof doc.updatedAt).toBe('number')
    expect(doc.source).toBe('manual')

    const [back] = await readOrders()
    expect(back.id).toBe('2026-12-01-a1b2')
    expect(back.restaurant).toBe('楼下小馆')
    expect(back.meal).toBe('dinner')
    expect(back.people).toBe(2)
    expect(back.note).toBe('好吃')
    expect(back.total).toBe(38)
    expect(back.items[0].name).toBe('红烧肉')
    expect(back.createdAt).toBe(1_700_000_000_000)
  })

  it('同 id 再写是覆盖更新，不报冲突且保留 createdAt', async () => {
    const { readOrders, writeOrder } = await freshDb()
    const base = order()
    await writeOrder(base)
    await writeOrder({ ...base, total: 42, note: '加了饮料' })

    const rows = await readOrders()
    expect(rows).toHaveLength(1)
    expect(rows[0].total).toBe(42)
    expect(rows[0].createdAt).toBe(base.createdAt)
  })

  it('按月筛选只返回该月，全量读取按日期倒序再按 id 倒序', async () => {
    const { readOrders, listMonths, writeOrder } = await freshDb()
    await writeOrder(order({ id: 'a', date: '2026-11-30' }))
    await writeOrder(order({ id: 'b', date: '2026-12-02' }))
    await writeOrder(order({ id: 'c', date: '2026-12-01' }))
    await writeOrder(order({ id: 'd', date: '2026-12-01' }))

    const dec = await readOrders('2026-12')
    expect(dec.map((o) => o.id)).toEqual(['b', 'd', 'c'])
    expect(await listMonths()).toEqual(['2026-12', '2026-11'])
  })

  it('月份参数非法（不是 YYYY-MM）时按全量读取', async () => {
    const { readOrders, writeOrder } = await freshDb()
    await writeOrder(order({ id: 'x', date: '2026-10-05' }))
    await writeOrder(order({ id: 'y', date: '2026-11-05' }))
    expect((await readOrders('all')).map((o) => o.id)).toEqual(['y', 'x'])
  })

  it('批量导入默认跳过已有 id，overwrite=true 时覆盖', async () => {
    const { readOrders, writeOrder, writeOrders } = await freshDb()
    await writeOrder(order({ id: 'keep', date: '2026-12-03', total: 10 }))

    const fresh = order({ id: 'new', date: '2026-12-04', total: 20 })
    const dup = order({ id: 'keep', date: '2026-12-03', total: 99 })

    const res = await writeOrders([fresh, dup])
    expect(res).toEqual({ written: 1, skipped: 1 })
    expect((await readOrders()).find((o) => o.id === 'keep')?.total).toBe(10)

    const res2 = await writeOrders([{ ...dup, total: 99 }], true)
    expect(res2).toEqual({ written: 1, skipped: 0 })
    expect((await readOrders()).find((o) => o.id === 'keep')?.total).toBe(99)
  })

  it('删除是真删：读不到，重复删不抛错', async () => {
    const { readOrders, writeOrder, deleteOrder } = await freshDb()
    const one = order({ id: 'gone' })
    await writeOrder(one)
    await deleteOrder(one)
    expect(await readOrders()).toEqual([])
    await expect(deleteOrder(one)).resolves.toBeUndefined()
  })

  it('非 dish 文档、缺 items 的坏 doc 不会被当成记录', async () => {
    const { readOrders } = await freshDb()
    await h.db.bulkDocs([
      { _id: 'bk:tx:1', type: 'tx', date: '2026-12-01', amount: 10 },
      { _id: 'bk:dish:broken', type: 'dish', date: '2026-12-01' },
      { _id: 'bk:dish:wrongtype', type: 'other', date: '2026-12-01', items: [] },
    ])
    expect(await readOrders()).toEqual([])
  })

  it('id 里的特殊字符会被清洗成安全文档名', async () => {
    const { dishDocId } = await freshDb()
    expect(dishDocId('a/b c')).toBe('bk:dish:a_b_c')
    expect(dishDocId('x')).toBe('bk:dish:x')
  })
})
