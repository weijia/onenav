/**
 * 「关注股票」的独立 PouchDB 库（单文档）。
 *
 *   自选 PouchDB `onenav-stocks`（文档 `stocks:state`） --universal-sync-v2-->  zen-fs-config 数据组 fs
 *
 * 与 fridge / bookkeeping / golf 一致：应用数据落在自己的数据同步组（appId=`stocks`、basePath `/stocks`），
 * **不写主库 `onenav`**（主库是书签/配置的「配置同步」链路，见 docs/apps-design.md §7）。
 *
 * 单文档的理由：自选数量级在几十只，整份读写最简单；行情快照不在这里（只存本机缓存），
 * 所以这份文档只在用户增删自选/改成本时变化，不会因为盘中刷新而频繁同步。
 */
import { emptyStocksState, type StocksState } from '@/lib/stocks-model'

const DB_NAME = 'onenav-stocks'
/** 状态文档 id（单文档） */
export const STOCKS_DOC_ID = 'stocks:state'

let stocksDb: any = null

export async function getStocksDb(): Promise<any> {
  if (!stocksDb) {
    const PouchDB = (await import('pouchdb-browser')).default
    stocksDb = new PouchDB(DB_NAME)
    console.log('[stocks-db] 独立库初始化完成')
  }
  return stocksDb
}

/** 供 SyncEngine 使用的原始库句柄 */
export async function getStocksPouchDB(): Promise<any> {
  return getStocksDb()
}

/** 读出清单；文档缺失或损坏时返回空状态（不抛错，避免打不开页面） */
export async function loadStocksState(): Promise<StocksState> {
  try {
    const db = await getStocksDb()
    const doc = await db.get(STOCKS_DOC_ID)
    const state = doc?.state as StocksState | undefined
    if (!state || !Array.isArray(state.items)) return emptyStocksState()
    return {
      version: 1,
      items: state.items,
      updatedAt: typeof state.updatedAt === 'string' ? state.updatedAt : new Date().toISOString(),
    }
  } catch (e: any) {
    if (e?.status !== 404) console.warn('[stocks-db] 读取失败，按空状态处理:', e)
    return emptyStocksState()
  }
}

/** 写入整份清单（单文档 put，带 _rev 时走增量更新） */
export async function saveStocksState(state: StocksState): Promise<void> {
  const db = await getStocksDb()
  let rev: string | undefined
  try {
    const existing = await db.get(STOCKS_DOC_ID)
    rev = existing?._rev
  } catch (e: any) {
    if (e?.status !== 404) throw e
  }
  const doc = { _id: STOCKS_DOC_ID, ...(rev ? { _rev: rev } : {}), state, updatedAt: Date.now() }
  await db.put(doc)
}
