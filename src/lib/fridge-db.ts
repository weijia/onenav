/**
 * 电子冰箱的独立 PouchDB 库（单文档）。
 *
 *   冰箱 PouchDB `onenav-fridge`（文档 `fridge:state`） --universal-sync-v2-->  zen-fs-config 数据组 fs
 *
 * 与 bookkeeping / golf 一致：应用数据落在自己的数据同步组（appId=`fridge`、basePath `/fridge`），
 * **不写主库 `onenav`**（主库是书签/配置的「配置同步」链路，见 docs/apps-design.md §7）。
 *
 * 为什么单文档：冰箱条目量级在几十到几百，整份读写最简单；冲突场景少（同一时间通常只有一人在录入），
 * 真要并发时靠数据组文件时间戳 + 页面「覆盖/跳过」选择兜底。
 */
import { emptyFridgeState, type FridgeState } from '@/lib/fridge-model'

const DB_NAME = 'onenav-fridge'
/** 状态文档 id（单文档） */
export const FRIDGE_DOC_ID = 'fridge:state'

let fridgeDb: any = null

/** 冰箱独立库句柄（供页面与同步引擎共用） */
export async function getFridgeDb(): Promise<any> {
  if (!fridgeDb) {
    const PouchDB = (await import('pouchdb-browser')).default
    fridgeDb = new PouchDB(DB_NAME)
    console.log('[fridge-db] 独立库初始化完成')
  }
  return fridgeDb
}

/** 供 SyncEngine 使用的原始库句柄 */
export async function getFridgePouchDB(): Promise<any> {
  return getFridgeDb()
}

/** 读出冰箱状态；文档缺失或损坏时返回空状态（不抛错，避免打不开页面） */
export async function loadFridgeState(): Promise<FridgeState> {
  try {
    const db = await getFridgeDb()
    const doc = await db.get(FRIDGE_DOC_ID)
    const state = doc?.state as FridgeState | undefined
    if (!state || !Array.isArray(state.items)) return emptyFridgeState()
    return {
      version: 1,
      items: state.items,
      orders: Array.isArray(state.orders) ? state.orders : [],
      updatedAt: typeof state.updatedAt === 'string' ? state.updatedAt : new Date().toISOString(),
    }
  } catch (e: any) {
    if (e?.status !== 404) console.warn('[fridge-db] 读取失败，按空状态处理:', e)
    return emptyFridgeState()
  }
}

/** 写入整份状态（单文档 put，带 _rev 时走增量更新） */
export async function saveFridgeState(state: FridgeState): Promise<void> {
  const db = await getFridgeDb()
  let rev: string | undefined
  try {
    const existing = await db.get(FRIDGE_DOC_ID)
    rev = existing?._rev
  } catch (e: any) {
    if (e?.status !== 404) throw e
  }
  const doc = { _id: FRIDGE_DOC_ID, ...(rev ? { _rev: rev } : {}), state, updatedAt: Date.now() }
  await db.put(doc)
}
