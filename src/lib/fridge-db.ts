/**
 * 电子冰箱的状态存储（搬进统一账本库，单文档）。
 *
 *   统一库 `onenav-bookkeeping` 文档 `bk:fridge-state`  --zen-fs-pouch-sync-->  zen-fs-config 数据组
 *
 * 为什么不再有独立库/独立同步链路：
 *  - 冰箱条目量级在几十到几百，整份读写最简单；冲突场景少（同一时间通常只有一人在录入），
 *    PouchDB 的冲突是**按文档**的，这一条 doc 的冲突不会污染记账/点菜的文档。
 *  - 冰箱的 `orders`（采购来源）与记账的 `tx`、点菜的 `dish` 本来就是同一批生活事实，
 *    放一个库里才能在一个页面上拼出统一时间线（见 docs/unified-ledger-design.md §2.4）。
 *
 * 结构与模型不变：`FridgeState = { version, items[], orders[], updatedAt }`，
 * 只是把这份状态存在 `bk:fridge-state` 的根字段上（`type: 'fridgeState'` 走统一信封）。
 *
 * 旧库 `onenav-fridge` 的 `fridge:state`（多为空）不做 UI 迁移：首次读取时若统一库还没有
 * 这条 doc 就整条复制一次（get/put，幂等），旧库保留不删、只不再写。
 */
import { emptyFridgeState, type FridgeState } from '@/lib/fridge-model'
import { getBookkeepingDb } from './bookkeeping-db'

/** 统一库里的状态文档 id（单文档） */
export const FRIDGE_DOC_ID = 'bk:fridge-state'
/** 旧独立库与旧文档（只读一次，用于搬数据） */
const LEGACY_DB_NAME = 'onenav-fridge'
const LEGACY_DOC_ID = 'fridge:state'

function todayISO(): string {
  return new Date().toISOString().slice(0, 10)
}

/**
 * 从旧独立库搬一次冰箱状态（幂等：统一库已有该 doc 就跳过）。
 *
 * 每个库实例只尝试一次（按 db 对象缓存结果），失败也不阻断读取；换库/重建库会重新尝试。
 */
const migrationByDb = new WeakMap<object, Promise<void>>()

export function migrateFridgeStateFromLegacy(): Promise<void> {
  return (async () => {
    const db = await getBookkeepingDb()
    const cached = migrationByDb.get(db)
    if (cached) return cached
    const run = (async () => {
      try {
        const existing = await db.get(FRIDGE_DOC_ID).catch(() => null)
        if (existing) return
        const PouchDB = (await import('pouchdb-browser')).default
        const legacyDb: any = new PouchDB(LEGACY_DB_NAME)
        try {
          const legacy = await legacyDb.get(LEGACY_DOC_ID).catch(() => null)
          const state = legacy?.state as FridgeState | undefined
          if (!state || !Array.isArray(state.items)) return
          const now = Date.now()
          await db.put({
            _id: FRIDGE_DOC_ID,
            type: 'fridgeState',
            date: todayISO(),
            createdAt: now,
            updatedAt: now,
            version: 1,
            items: state.items,
            orders: Array.isArray(state.orders) ? state.orders : [],
          })
          console.log(`[fridge-db] 已把旧库 ${LEGACY_DOC_ID} 搬进统一库 ${FRIDGE_DOC_ID}`)
        } finally {
          await legacyDb.close().catch(() => undefined)
        }
      } catch (e) {
        console.warn('[fridge-db] 搬冰箱旧数据失败（忽略，按空状态继续）:', e)
      }
    })()
    migrationByDb.set(db, run)
    return run
  })()
}

/** 统一库句柄（冰箱不再有独立库；保留此别名给页面与未来仓储层用） */
export async function getFridgeDb(): Promise<any> {
  return getBookkeepingDb()
}

/** 读出冰箱状态；文档缺失或损坏时返回空状态（不抛错，避免打不开页面） */
export async function loadFridgeState(): Promise<FridgeState> {
  try {
    await migrateFridgeStateFromLegacy()
    const db = await getBookkeepingDb()
    const doc = await db.get(FRIDGE_DOC_ID)
    if (!doc || !Array.isArray(doc.items)) return emptyFridgeState()
    return {
      version: 1,
      items: doc.items,
      orders: Array.isArray(doc.orders) ? doc.orders : [],
      updatedAt:
        typeof doc.updatedAt === 'number'
          ? new Date(doc.updatedAt).toISOString()
          : new Date().toISOString(),
    }
  } catch (e: any) {
    if (e?.status !== 404) console.warn('[fridge-db] 读取失败，按空状态处理:', e)
    return emptyFridgeState()
  }
}

/** 写入整份状态（单文档 put，带 _rev 时走增量更新） */
export async function saveFridgeState(state: FridgeState): Promise<void> {
  const db = await getBookkeepingDb()
  const existing = await db.get(FRIDGE_DOC_ID).catch(() => null)
  const now = Date.now()
  const doc: Record<string, unknown> = {
    _id: FRIDGE_DOC_ID,
    ...(existing?._rev ? { _rev: existing._rev } : {}),
    type: 'fridgeState',
    date: todayISO(),
    createdAt: typeof existing?.createdAt === 'number' ? existing.createdAt : now,
    updatedAt: now,
    version: 1,
    items: state.items,
    orders: Array.isArray(state.orders) ? state.orders : [],
  }
  await db.put(doc)
}
