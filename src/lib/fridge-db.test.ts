// 冰箱状态存储（搬进统一账本库）的行为验证。
//
// 覆盖：
//  - 读写在账本库的 `bk:fridge-state`（不再有独立库 `onenav-fridge` 的写入）；
//  - 首次读取时把旧库 `fridge:state` 整条搬过来（一次、幂等）；
//  - 统一库已有状态时，旧库不会覆盖它；
//  - 文档缺失/损坏时返回空状态而不是抛错（页面能打开）。
//
// 真实 PouchDB（memory 适配器）+ mock 掉 `@/lib/bookkeeping-db` 的库句柄，
// 与 calendar-sync.integration.test.ts 的手法一致。

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  db: null as any,
  legacyDb: null as any,
}))

vi.mock('@/lib/bookkeeping-db', () => ({
  getBookkeepingDb: async () => h.db,
  getBookkeepingPouchDB: async () => h.db,
  BK_PREFIX: 'bk:',
  BK_END: 'bk:\uffff',
}))

// 旧库路径（`new PouchDB('onenav-fridge')` 不带 adapter 选项）落到测试给的 fixture 库，
// 统一库由测试自己带 `{ adapter: 'memory' }` 建，两者都走真实 PouchDB。
vi.mock('pouchdb-browser', async (importOriginal) => {
  const mod: any = await importOriginal()
  const real = mod.default
  const memory: any = (await import('pouchdb-adapter-memory')).default
  real.plugin(memory)
  function Ctor(name: string, opts?: Record<string, unknown>) {
    if (opts?.adapter) return new real(name, opts)
    if (!h.legacyDb) h.legacyDb = new real(name, { adapter: 'memory' })
    return h.legacyDb
  }
  Ctor.plugin = real.plugin.bind(real)
  // `...mod` 里也有 default，必须放在后面覆盖掉
  return { ...mod, default: Ctor }
})

// pouchdb-browser 顶层假设有 `self`（Node 里没有），本文件在 import 之前补齐
if (typeof (globalThis as any).self === 'undefined') (globalThis as any).self = globalThis

const PouchDBMod: any = (await import('pouchdb-browser')).default
const memoryAdapter: any = (await import('pouchdb-adapter-memory')).default
PouchDBMod.plugin(memoryAdapter)

let seq = 0

/** 每个用例一份全新的「统一库」；迁移按 db 实例缓存，换库即重新尝试 */
async function freshFridgeDb() {
  h.db = new PouchDBMod(`bk-fridge-test-${Date.now()}-${seq++}`, { adapter: 'memory' })
  return import('./fridge-db')
}

/** 造一个「旧独立库」并把内容塞进去 */
async function makeLegacyDb(doc: Record<string, unknown>) {
  const legacy = new PouchDBMod(`legacy-fixture-${Date.now()}-${seq++}`, { adapter: 'memory' })
  await legacy.put(doc)
  h.legacyDb = legacy
  return legacy
}

beforeEach(() => {
  h.legacyDb = null
})

afterAll(async () => {
  await h.db?.destroy?.().catch(() => undefined)
})

describe('冰箱状态存储（统一账本库 bk:fridge-state）', () => {
  it('空库读出空状态，且不会凭空写出一条文档', async () => {
    const { loadFridgeState, FRIDGE_DOC_ID } = await freshFridgeDb()
    const state = await loadFridgeState()
    expect(state.items).toEqual([])
    expect(state.orders).toEqual([])
    expect(await h.db.get(FRIDGE_DOC_ID).catch(() => null)).toBeNull()
  })

  it('保存后能原样读回，文档落在 bk:fridge-state 并带统一信封字段', async () => {
    const { loadFridgeState, saveFridgeState, FRIDGE_DOC_ID } = await freshFridgeDb()
    expect(FRIDGE_DOC_ID).toBe('bk:fridge-state')

    const items = [
      {
        id: 'fi-1',
        name: '鲜牛奶',
        category: 'dairy' as const,
        zone: 'cold' as const,
        status: 'in' as const,
        qty: 2,
        unit: '盒',
        addedAt: '2026-12-27T10:00:00.000Z',
        expiresAt: '2027-01-03',
        source: '手动',
      },
    ]
    await saveFridgeState({ version: 1, items, orders: [], updatedAt: new Date().toISOString() })

    const doc = await h.db.get(FRIDGE_DOC_ID)
    expect(doc.type).toBe('fridgeState')
    expect(typeof doc.date).toBe('string')
    expect(typeof doc.createdAt).toBe('number')

    const back = await loadFridgeState()
    expect(back.items).toHaveLength(1)
    expect(back.items[0].name).toBe('鲜牛奶')
    expect(back.version).toBe(1)
  })

  it('统一库为空时，把旧库 fridge:state 整条搬过来', async () => {
    await makeLegacyDb({
      _id: 'fridge:state',
      state: {
        version: 1,
        items: [
          {
            id: 'fi-old',
            name: '鸡蛋',
            category: 'egg',
            zone: 'cold',
            status: 'in',
            qty: 6,
            unit: '个',
            addedAt: '2026-12-20T10:00:00.000Z',
            expiresAt: null,
            source: '手动',
          },
        ],
        orders: [],
        updatedAt: '2026-12-20T10:00:00.000Z',
      },
      updatedAt: 1,
    })

    const { loadFridgeState } = await freshFridgeDb()
    const state = await loadFridgeState()
    expect(state.items).toHaveLength(1)
    expect(state.items[0].name).toBe('鸡蛋')
  })

  it('统一库已有状态时，旧库不会覆盖它', async () => {
    await makeLegacyDb({
      _id: 'fridge:state',
      state: { version: 1, items: [{ id: 'fi-old', name: '旧数据' }], orders: [] },
      updatedAt: 1,
    })

    const { loadFridgeState, saveFridgeState } = await freshFridgeDb()
    await saveFridgeState({
      version: 1,
      items: [
        {
          id: 'fi-new',
          name: '新数据',
          category: 'other' as const,
          zone: 'cold' as const,
          status: 'in' as const,
          qty: 1,
          unit: '份',
          addedAt: '2026-12-27T10:00:00.000Z',
          expiresAt: null,
          source: '手动',
        },
      ],
      orders: [],
      updatedAt: new Date().toISOString(),
    })

    const state = await loadFridgeState()
    expect(state.items.map((i) => i.name)).toEqual(['新数据'])
  })

  it('文档结构损坏（items 不是数组）时按空状态处理', async () => {
    const { loadFridgeState, FRIDGE_DOC_ID } = await freshFridgeDb()
    await h.db.put({ _id: FRIDGE_DOC_ID, type: 'fridgeState', items: '坏数据' })
    const state = await loadFridgeState()
    expect(state.items).toEqual([])
  })
})
