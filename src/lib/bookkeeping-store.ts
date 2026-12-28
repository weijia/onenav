/**
 * 记账数据存储层（统一 type 模型 + 每条记录一个独立 PouchDB 文档）
 *
 * 设计目标（详见 docs/bookkeeping-data-model.md）：
 *  - 所有记账数据（流水 / 价格 / 电商订单）用顶层 `type` 字段区分，存为判别联合 BookkeepingRecord。
 *  - 每条记录一个独立 PouchDB 文档，ID 前缀 `bk:<type>:<id>`，避免单文档体积问题（导入 2290 条订单也不膨胀）。
 *  - 对齐 pouchdb-design.md 的"每条数据独立文档"原则（新增 `bk:` 前缀）。
 *  - 旧的单文档 `app:bookkeeping`（{ transactions, prices }）在首次加载时自动迁移为 `bk:` 多文档。
 *  - 存储位置：**独立库 `onenav-bookkeeping`**（见 bookkeeping-db.ts），同步走 zen-fs-config
 *    「数据同步组」（appId=bookkeeping，见 bookkeeping-sync.ts）。记账数据不再写入主库
 *    `onenav`，即不落在书签/配置的同步链路里。
 */
import { getBookkeepingDb, migrateBookkeepingDocsFromMain, BK_PREFIX, BK_END } from '@/lib/bookkeeping-db'
import { scheduleBookkeepingSync } from '@/lib/bookkeeping-sync'
import { loadWebDAVConfig } from '@/lib/config'
import { getFileContents } from '@/lib/webdav'

// ───────────────────────────────────────────────────────────
// 类型定义
// ───────────────────────────────────────────────────────────
export interface OrderItem {
  name: string
  spec: string | null
  price: number | null
  qty: number | null
  amount: number | null
}

export interface ComboItem {
  product: string
  unit?: string
  quantity?: number
  unitPrice?: number
}

export type PriceKind = 'item' | 'combo' | 'voucher'
export type BookkeepingType = 'tx' | 'price' | 'order'

/** 照片引用：二进制存在数据组的 fs（/photos/YYYY/MM/…），doc 里只留元信息 */
export interface LedgerPhotoRef {
  /** 组内路径，例如 /photos/2026/12/ab12cd.jpg */
  path: string
  mime: string
  w?: number
  h?: number
  bytes?: number
  takenAt?: string
  caption?: string
  source?: string
}

/** 跨类型弱引用（不 join、不物化；持有方按需 get 一次） */
export interface LedgerLinks {
  productKey?: string
  purchaseId?: string
  dishId?: string
  txId?: string
  orderId?: string
  /** 跨库弱引用：日历库的 cal: 文档 id */
  eventId?: string
}

interface BaseRecord {
  id: string
  type: BookkeepingType
  date: string // YYYY-MM-DD
  createdAt: number
  source?: string
  /** 统一信封字段：导入幂等键 */
  clientId?: string
  photos?: LedgerPhotoRef[]
  links?: LedgerLinks
}

/** 电商 / 采购平台：京东、淘宝，或导入时的任意来源名（例如「盒马」） */
export type BookkeepingPlatform = 'jd' | 'taobao' | (string & {})

/** 平台显示名：认得出京东/淘宝就翻译，其他（盒马、叮咚…）原样显示 */
export function platformLabelOf(platform: string): string {
  if (platform === 'jd') return '京东'
  if (platform === 'taobao') return '淘宝'
  return platform
}
export interface TxRecord extends BaseRecord {
  type: 'tx'
  direction: 'income' | 'expense'
  amount: number
  category: string
  note?: string
  product?: string
  quantity?: number
  unit?: string
  unitPrice?: number
  items?: OrderItem[]
  // 以下电商订单字段仅订单记录使用（普通流水恒为 undefined），放到此处仅为让 tx/order 共用渲染逻辑
  platform?: BookkeepingPlatform
  account?: string
  orderId?: string
  status?: string
  shop?: string
  payment?: string
}

/** 价格记录公共部分：type + 可选时间（HH:MM:SS，订单导入时从 order_time 保留完整时间）+ 可选备注 */
type PriceBase = BaseRecord & { type: 'price'; time?: string; note?: string }

/** 价格（单品 / 套餐 / 代金券） */
export type PriceRecord =
  | (PriceBase & { kind: 'item'; product: string; unit: string; unitPrice: number; quantity?: number })
  | (PriceBase & { kind: 'combo'; name: string; unitPrice: number; items: ComboItem[] })
  | (PriceBase & { kind: 'voucher'; name: string; cost: number; faceValue: number })

/**
 * 单品价格记录的整体价（总价）：单价 × 数量；无数量时即单价。
 * 用于「显示单价的同时显示整体价格」。
 */
export function priceTotalOf(r: Extract<PriceRecord, { kind: 'item' }>): number {
  return r.quantity && r.quantity > 0
    ? Math.round(r.unitPrice * r.quantity * 100) / 100
    : r.unitPrice
}

/** 电商订单（京东 / 淘宝） */
export interface OrderRecord extends BaseRecord {
  type: 'order'
  platform: BookkeepingPlatform
  account?: string
  orderId: string
  status?: string
  shop?: string
  payment?: string
  amount: number // 订单总额
  category?: string // 通常 '购物'
  note?: string
  product?: string
  quantity?: number
  unit?: string
  unitPrice?: number
  items?: OrderItem[]
}

export type BookkeepingRecord = TxRecord | PriceRecord | OrderRecord

/** 流水 / 订单的方向（订单一律视为支出） */
export function directionOf(r: TxRecord | OrderRecord): 'income' | 'expense' {
  return r.type === 'order' ? 'expense' : r.direction
}

// ───────────────────────────────────────────────────────────
// 存储实现
// ───────────────────────────────────────────────────────────
const APPS_DIR = 'app_data/onenav/apps'
const WEBDAV_FILE = `${APPS_DIR}/bookkeeping-records.json`

function randId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

function bkId(type: string, id: string): string {
  return `${BK_PREFIX}${type}:${id}`
}

function isBookkeepingDoc(d: any): d is Record<string, unknown> {
  return !!d && typeof d._id === 'string' && d._id.startsWith(BK_PREFIX) && !d.deleted
}

/** 从 PouchDB doc 还原为记录（剥离 _id/_rev） */
function docToRecord(d: any): BookkeepingRecord {
  const { _id, _rev, ...rec } = d
  return rec as BookkeepingRecord
}

async function readAllRecords(db: any): Promise<BookkeepingRecord[]> {
  const res = await db.allDocs({ startkey: BK_PREFIX, endkey: BK_END, include_docs: true })
  return res.rows.map((r: any) => r.doc).filter(isBookkeepingDoc).map(docToRecord)
}

/**
 * 迁移旧单文档 app:bookkeeping（{ transactions, prices }）→ bk: 多文档。
 * 幂等：无旧文档则直接返回。
 */
async function migrateLegacy(db: any): Promise<void> {
  const legacy = await db.get('app:bookkeeping').catch(() => null)
  if (!legacy || !legacy.data) return
  const data = legacy.data as { transactions?: any[]; prices?: any[] }
  const txs = Array.isArray(data.transactions) ? data.transactions : []
  const prices = Array.isArray(data.prices) ? data.prices : []
  const out: BookkeepingRecord[] = []

  for (const t of txs) {
    if (t && (t.platform === 'jd' || t.platform === 'taobao') && t.order_id) {
      // 电商订单 → OrderRecord
      out.push({
        type: 'order',
        id: t.id || randId(),
        platform: t.platform,
        account: t.account,
        orderId: t.order_id,
        status: t.status,
        shop: t.shop,
        payment: t.payment,
        amount: Number(t.amount) || 0,
        date: t.date || '',
        createdAt: Number(t.createdAt) || Date.now(),
        category: t.category,
        note: t.note,
        product: t.product,
        items: t.items,
      })
    } else {
      // 普通流水 → TxRecord
      out.push({
        type: 'tx',
        id: t.id || randId(),
        direction: t.type === 'income' ? 'income' : 'expense',
        amount: Number(t.amount) || 0,
        category: t.category || '其他',
        note: t.note,
        date: t.date || '',
        createdAt: Number(t.createdAt) || Date.now(),
        product: t.product,
        quantity: t.quantity,
        unit: t.unit,
        unitPrice: t.unitPrice,
      })
    }
  }

  for (const p of prices) {
    if (!p || typeof p !== 'object') continue
    out.push({ ...p, type: 'price' } as PriceRecord)
  }

  if (out.length) {
    await db.bulkDocs(out.map((r) => ({ _id: bkId(r.type, r.id), ...r })))
  }
  await db.remove(legacy).catch(() => null)
}

/**
 * 写后同步：交给「记账数据同步组」debounce 触发。
 * 数据组未连接时同步层静默跳过（数据仍在本机独立库，连上后会自动补同步）。
 * 不再写 WebDAV 聚合文件，也不再触发主库（配置同步）的 RemoteStorage 同步。
 */
function afterWrite(): void {
  scheduleBookkeepingSync()
}

/** WebDAV 旧聚合文件的一次性兜底：导入过（或确认已有数据）后不再触发，避免删空后又被复活 */
const WEBDAV_IMPORTED_KEY = 'onenav:bookkeeping-webdav-imported'

function isWebdavImported(): boolean {
  try {
    return !!localStorage.getItem(WEBDAV_IMPORTED_KEY)
  } catch {
    return false
  }
}

function markWebdavImported(): void {
  try {
    localStorage.setItem(WEBDAV_IMPORTED_KEY, '1')
  } catch {
    // 忽略
  }
}

/** 加载全部记账记录（含旧主库迁移、旧单文档迁移 + WebDAV 一次性兜底导入） */
export async function loadAllRecords(): Promise<BookkeepingRecord[]> {
  const db = await getBookkeepingDb()
  // 先把主库里历史 bk: / app:bookkeeping 文档增量搬到独立库（幂等）
  await migrateBookkeepingDocsFromMain()
  await migrateLegacy(db)
  const records = await readAllRecords(db)
  if (records.length > 0) {
    // 独立库已有数据：WebDAV 兜底永久不再需要
    markWebdavImported()
    return records
  }
  // 已经做过兜底导入就不再读（否则用户删空台账后旧文件会把记录复活）
  if (isWebdavImported()) return []

  // 独立库仍为空：尝试 WebDAV 旧聚合文件做一次性兜底（历史数据，不常写）
  const wdav = loadWebDAVConfig()
  if (wdav) {
    try {
      const raw = await getFileContents(wdav, WEBDAV_FILE)
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed.records) && parsed.records.length) {
        const imported = parsed.records as BookkeepingRecord[]
        await db.bulkDocs(imported.map((r) => ({ _id: bkId(r.type, r.id), ...r })))
        markWebdavImported()
        return imported
      }
    } catch {
      // WebDAV 无数据或读取失败，忽略
    }
  }
  markWebdavImported()
  return []
}

/** 批量写入记录（仅用于新增文档：调用方需保证这些是尚未入库的新记录） */
export async function putRecords(records: BookkeepingRecord[]): Promise<void> {
  if (!records.length) return
  const db = await getBookkeepingDb()
  await db.bulkDocs(records.map((r) => ({ _id: bkId(r.type, r.id), ...r })))
  afterWrite()
}

/** 删除单条记录（按 id + type 精确定位，软删除） */
export async function removeRecord(record: BookkeepingRecord): Promise<void> {
  const db = await getBookkeepingDb()
  const doc = await db.get(bkId(record.type, record.id)).catch(() => null)
  if (doc) await db.remove(doc)
  afterWrite()
}

/** 批量删除记录 */
export async function removeRecords(records: BookkeepingRecord[]): Promise<void> {
  if (!records.length) return
  const db = await getBookkeepingDb()
  const docs = await Promise.all(records.map((r) => db.get(bkId(r.type, r.id)).catch(() => null)))
  const existing = docs.filter(Boolean)
  if (existing.length) {
    await db.bulkDocs(existing.map((d: any) => ({ _id: d._id, _rev: d._rev, _deleted: true })))
  }
  afterWrite()
}

/** 更新已有记录（按 id + type 精确 upsert，保留 _rev 避免版本冲突） */
export async function updateRecord(record: BookkeepingRecord): Promise<void> {
  const db = await getBookkeepingDb()
  const existing = await db.get(bkId(record.type, record.id)).catch(() => null)
  const doc = existing
    ? { _id: existing._id, _rev: existing._rev, ...record }
    : { _id: bkId(record.type, record.id), ...record }
  await db.put(doc as any)
  afterWrite()
}
