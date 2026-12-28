// 点菜旧数据导入（`/orders/YYYY/MM/*.json` → `bk:dish`）的行为验证。
//
// 覆盖：
//  - 只扫 YYYY/MM 目录下的 .json，正常记录逐条写进账本库；
//  - 重复执行幂等：已有同 id 记 skipped，不产生第二份；
//  - 坏 JSON / 校验不过的单条只计入 failed，不阻断其他条；
//  - 迁移结论文档 `bk:meta:dishMigrated` 随库写入，`readDishMigrationMeta` 能读回；
//  - 旧组目录不存在时返回全 0 而不是抛错。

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
  h.db = new PouchDBMod(`bk-dish-migrate-${Date.now()}-${seq++}`, { adapter: 'memory' })
  return import('./migrate')
}

/** 用内存里的路径 → 文本表冒充旧数据组的 fs（逐级登记目录，父目录里能看到子目录名） */
function fakeGroup(files: Record<string, string>) {
  const dirs = new Map<string, Set<string>>()
  const add = (dir: string, name: string) => {
    if (!dirs.has(dir)) dirs.set(dir, new Set())
    dirs.get(dir)!.add(name)
  }
  for (const path of Object.keys(files)) {
    const parts = path.split('/').filter(Boolean)
    let dir = ''
    for (let i = 0; i < parts.length; i++) {
      add(dir || '/', parts[i])
      dir = `${dir}/${parts[i]}`
    }
  }
  return {
    flush: async () => undefined,
    fs: {
      promises: {
        readdir: async (path: string) => [...(dirs.get(path) ?? [])],
        readFile: async (path: string) => {
          const text = files[path]
          if (text === undefined) throw new Error(`ENOENT: ${path}`)
          return text
        },
      },
    },
  } as any
}

function orderJson(id: string, date: string, extra: Record<string, unknown> = {}) {
  return JSON.stringify({
    id,
    date,
    items: [{ name: '小笼包', qty: 1, price: 12 }],
    total: 12,
    source: 'manual',
    ...extra,
  })
}

afterAll(async () => {
  await h.db?.destroy?.().catch(() => undefined)
})

describe('点菜旧数据导入（/orders → bk:dish）', () => {
  it('把各月分片里的记录逐条写进账本库，并记下迁移结论', async () => {
    const { migrateDishOrdersFromGroup, readDishMigrationMeta } = await freshDb()
    const store = await import('./store')

    const group = fakeGroup({
      '/orders/2026/10/a.json': orderJson('a', '2026-10-01'),
      '/orders/2026/11/b.json': orderJson('b', '2026-11-02'),
      '/orders/2026/11/c.json': orderJson('c', '2026-11-03'),
      '/orders/readme.txt': 'ignored',
      '/orders/2026/11/note.md': 'ignored',
    })

    const res = await migrateDishOrdersFromGroup(group)
    expect(res.months).toBe(2)
    expect(res.files).toBe(3)
    expect(res.imported).toBe(3)
    expect(res.skipped).toBe(0)
    expect(res.failed).toBe(0)

    const rows = await store.readOrders()
    expect(rows.map((o) => o.id).sort()).toEqual(['a', 'b', 'c'])
    expect(await store.listMonths()).toEqual(['2026-11', '2026-10'])

    const meta = await readDishMigrationMeta()
    expect(meta?.imported).toBe(3)
    expect(meta?.files).toBe(3)
  })

  it('重复导入幂等：已有记录跳过，不写第二份', async () => {
    const { migrateDishOrdersFromGroup, readDishMigrationMeta } = await freshDb()
    const store = await import('./store')
    await store.writeOrder({
      id: 'already',
      date: '2026-11-05',
      items: [{ name: '旧菜', qty: 1, price: 1 }],
      total: 1,
      createdAt: 1,
      source: 'manual',
    })

    const group = fakeGroup({
      '/orders/2026/11/already.json': orderJson('already', '2026-11-05'),
      '/orders/2026/11/new.json': orderJson('new', '2026-11-06'),
    })

    const res = await migrateDishOrdersFromGroup(group)
    expect(res).toMatchObject({ imported: 1, skipped: 1, failed: 0 })
    const rows = await store.readOrders()
    expect(rows).toHaveLength(2)
    // 跳过的记录保留账本库原值，没被旧文件覆盖
    expect(rows.find((o) => o.id === 'already')?.total).toBe(1)

    // 第二次跑全部跳过，结论摘要更新但不重复写
    const again = await migrateDishOrdersFromGroup(group)
    expect(again).toMatchObject({ imported: 0, skipped: 2 })
    expect((await readDishMigrationMeta())?.skipped).toBe(2)
  })

  it('坏 JSON 与校验不过的单条只计数，不影响其他条', async () => {
    const { migrateDishOrdersFromGroup } = await freshDb()
    const store = await import('./store')

    const group = fakeGroup({
      '/orders/2026/12/good.json': orderJson('good', '2026-12-01'),
      '/orders/2026/12/bad-json.json': '{oops',
      '/orders/2026/12/bad-date.json': orderJson('bad-date', '2026-02-30'),
      '/orders/2026/12/no-items.json': JSON.stringify({ id: 'no-items', date: '2026-12-02' }),
    })

    const res = await migrateDishOrdersFromGroup(group)
    expect(res.files).toBe(4)
    expect(res.imported).toBe(1)
    expect(res.failed).toBe(3)
    expect(res.errors).toHaveLength(3)
    expect(res.errors[0]).toContain('/orders/2026/12/bad-json.json')

    expect((await store.readOrders()).map((o) => o.id)).toEqual(['good'])
  })

  it('旧组里没有 /orders 目录时返回全 0，不抛错', async () => {
    const { migrateDishOrdersFromGroup, readDishMigrationMeta } = await freshDb()
    const res = await migrateDishOrdersFromGroup(fakeGroup({}))
    expect(res).toMatchObject({ months: 0, files: 0, imported: 0, skipped: 0, failed: 0 })
    expect(await readDishMigrationMeta()).not.toBeNull()
  })

  it('重复写迁移结论是更新同一份文档，不会冲突', async () => {
    const { migrateDishOrdersFromGroup, DISH_MIGRATION_META_ID, readDishMigrationMeta } = await freshDb()
    const group = fakeGroup({ '/orders/2026/12/a.json': orderJson('a', '2026-12-01') })
    const first = await migrateDishOrdersFromGroup(group)
    expect(first.imported).toBe(1)
    const createdAt = (await h.db.get(DISH_MIGRATION_META_ID)).createdAt
    const second = await migrateDishOrdersFromGroup(group)
    expect(second).toMatchObject({ imported: 0, skipped: 1 })

    // 结论记的是「最近一次运行」，文档只有一份（不追加），createdAt 保持首次
    const doc = await h.db.get(DISH_MIGRATION_META_ID)
    expect(doc.migrated.dish.imported).toBe(0)
    expect(doc.migrated.dish.skipped).toBe(1)
    expect(doc.schemaVersion).toBe(1)
    expect(doc.createdAt).toBe(createdAt)
    const all = await h.db.allDocs({ startkey: 'bk:meta:', endkey: 'bk:meta:\uffff' })
    expect(all.rows).toHaveLength(1)
    expect(await readDishMigrationMeta()).toMatchObject({ imported: 0, skipped: 1 })
  })
})
