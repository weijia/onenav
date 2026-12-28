/**
 * `onenav-import/v1` 信封的解析与校验（纯函数，无 IO / 无 React）。
 *
 * 要点（设计见 docs/unified-ledger-design.md §4.2）：
 *  - 信封里**不写"这是给哪个应用的"**，只写语义 `kind`；由客户端一张表映射到目标库。
 *    用户不需要先选应用，Agent 也不需要知道目标。
 *  - 一个信封可以混多个 kind、多个目标：一张超市小票 = `shopping` + `pantry` + `price`。
 *  - `eventId` 把同一张票的多条投影串起来，预览里折叠成一条"事件"。
 *  - `kind` 缺失时回落到老格式的字段判定，用户以前粘过的纯数组 JSON 仍然能导。
 *  - 宽松度对齐 `calendar/format.ts`：中文日期、数字字符串、多余字段都接受；
 *    认不出的 kind 给 warning 不阻断，只有一条都导不进来才算失败。
 */
import type { ComboItem, OrderItem } from '@/lib/bookkeeping-store'
import { FRIDGE_IMPORT_VERSION, parseFridgeImport } from '@/lib/fridge-import'
import type { DishItem } from '../dish-order/format'
import {
  normalizeCategory,
  normalizeZone,
  type FridgeCategory,
  type FridgeItem,
  type FridgeZone,
} from '@/lib/fridge-model'

export const ONENAV_IMPORT_VERSION = 'onenav-import/v1'
/** 单信封上限：防止误粘一整段长文本/日志 */
export const MAX_IMPORT_RECORDS = 200

export type ImportKind = 'expense' | 'meal' | 'price' | 'shopping' | 'pantry' | 'event'

/** kind → 目标库（账本 / 日历）。日历是另一个库，见设计 §2.4 第 4 条 */
export const IMPORT_TARGET_OF: Record<ImportKind, 'ledger' | 'calendar'> = {
  expense: 'ledger',
  meal: 'ledger',
  price: 'ledger',
  shopping: 'ledger',
  pantry: 'ledger',
  event: 'calendar',
}

export const KIND_LABELS: Record<ImportKind, string> = {
  expense: '收/支',
  meal: '一顿饭',
  price: '报价',
  shopping: '采购单',
  pantry: '食材入库',
  event: '日程',
}

/** 落库形态（预览里给用户看"进哪个应用"） */
export const KIND_DESTINATION: Record<ImportKind, string> = {
  expense: '记账',
  meal: '点菜助手',
  price: '记账·比价',
  shopping: '记账·采购单',
  pantry: '电子冰箱',
  event: '日历',
}

const KINDS: ImportKind[] = ['expense', 'meal', 'price', 'shopping', 'pantry', 'event']

/** 信封里的附件（照片），落盘后由页面把引用塞进 doc.photos */
export interface ImportAttachment {
  /** 关联哪个 eventId（也接受 record 级 ref） */
  ref: string
  name?: string
  mime?: string
  dataUrl: string
  caption?: string
}

interface Base {
  /** 同一张票的多条投影用同一个 eventId */
  eventId?: string
  /** 业务日期 YYYY-MM-DD */
  date: string
  clientId?: string
  note?: string
  /** 该条记录关联的附件 ref（通常等于 eventId） */
  photos?: string[]
}

export interface ExpenseRecord extends Base {
  kind: 'expense'
  direction: 'income' | 'expense'
  amount: number
  category: string
  product?: string
  quantity?: number
  unit?: string
  unitPrice?: number
}

export interface MealRecord extends Base {
  kind: 'meal'
  restaurant?: string
  meal?: string
  people?: number
  items: DishItem[]
  total: number | null
}

export interface PriceRecordImport extends Base {
  kind: 'price'
  priceKind: 'item' | 'combo' | 'voucher'
  product?: string
  name?: string
  unit?: string
  unitPrice?: number
  quantity?: number
  cost?: number
  faceValue?: number
  comboItems?: ComboItem[]
}

export interface ShoppingRecord extends Base {
  kind: 'shopping'
  platform?: string
  shop?: string
  orderId?: string
  amount: number
  category?: string
  /** 拆到行（有名称的行才保留） */
  items: OrderItem[]
}

export interface PantryRecord extends Base {
  kind: 'pantry'
  /** 同名同间室已存在时：skip（默认）或 overwrite */
  merge: 'skip' | 'overwrite'
  items: FridgeItem[]
}

export interface EventRecordImport extends Base {
  kind: 'event'
  title: string
  allDay: boolean
  startTime: string
  endTime: string
  body: string
  category?: string
}

export type ImportRecord =
  | ExpenseRecord
  | MealRecord
  | PriceRecordImport
  | ShoppingRecord
  | PantryRecord
  | EventRecordImport

export interface ParsedImport {
  /** 通过校验、可提交的记录 */
  records: ImportRecord[]
  attachments: ImportAttachment[]
  /** 单条被丢弃或降级的原因（不阻断整体） */
  warnings: string[]
  /** 致命问题（version 不对、records 为空、JSON 坏）：有值就不能提交 */
  errors: string[]
  /** 信封里出现但认不出的 kind 条数（已计入 warnings） */
  unknownKinds: number
}

// ───────────────────────────────────────────────────────────
// 小工具
// ───────────────────────────────────────────────────────────

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function text(v: unknown): string {
  if (typeof v === 'string') return v.trim()
  if (typeof v === 'number' && Number.isFinite(v)) return String(v)
  return ''
}

function num(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string') {
    // 接受 ¥12.90 / 12.9元 这类写法
    const cleaned = v.replace(/[¥￥,，\s]/g, '').replace(/元$/, '')
    if (!cleaned) return null
    const n = Number(cleaned)
    if (Number.isFinite(n)) return n
  }
  return null
}

function todayStr(now: Date): string {
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

const DATE_RE = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})(?:日|号)?$/

/** 宽松日期：2026-12-27 / 2026/12/27 / 2026年12月27日 → YYYY-MM-DD；非法返回 null */
export function toDateKey(v: unknown): string | null {
  const s = text(v)
  if (!s) return null
  const m = DATE_RE.exec(s.slice(0, 12))
  if (!m) return null
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const probe = new Date(Date.UTC(y, mo - 1, d))
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== mo - 1 || probe.getUTCDate() !== d) return null
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

/** 宽松时钟：9:5 / 9：05 → 09:05；认不出返回 '' */
export function toClock(v: unknown): string {
  const s = text(v).replace(/：/g, ':')
  const m = /^(\d{1,2}):(\d{1,2})(?::\d{1,2})?$/.exec(s)
  if (!m) return ''
  const h = Number(m[1])
  const mi = Number(m[2])
  if (h > 23 || mi > 59) return ''
  return `${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}`
}

function readKind(v: unknown): ImportKind | null {
  const s = text(v).toLowerCase()
  if (!s) return null
  if ((KINDS as string[]).includes(s)) return s as ImportKind
  // 常见中文别名
  const alias: Record<string, ImportKind> = {
    支出: 'expense',
    收入: 'expense',
    流水: 'expense',
    花费: 'expense',
    就餐: 'meal',
    吃饭: 'meal',
    点菜: 'meal',
    比价: 'price',
    价格: 'price',
    报价: 'price',
    采购: 'shopping',
    订单: 'shopping',
    购物: 'shopping',
    入库: 'pantry',
    冰箱: 'pantry',
    食材: 'pantry',
    日程: 'event',
    事件: 'event',
    待办: 'event',
  }
  return alias[text(v)] ?? null
}

// ───────────────────────────────────────────────────────────
// 各类记录的归一化
// ───────────────────────────────────────────────────────────

function parseDishItems(raw: unknown): { items: DishItem[]; dropped: number } {
  const items: DishItem[] = []
  let dropped = 0
  if (!Array.isArray(raw)) return { items, dropped }
  for (const entry of raw) {
    if (typeof entry === 'string') {
      const name = entry.trim()
      if (name) items.push({ name, qty: 1, price: null })
      else dropped++
      continue
    }
    if (!isObject(entry)) {
      dropped++
      continue
    }
    const name = text(entry.name) || text(entry.product) || text(entry.title)
    if (!name) {
      dropped++
      continue
    }
    const price = num(entry.price ?? entry.unitPrice)
    const qty = num(entry.qty ?? entry.quantity)
    const item: DishItem = { name, qty: qty && qty > 0 ? qty : 1, price: price !== null ? price : null }
    const unit = text(entry.unit)
    if (unit) item.unit = unit
    const note = text(entry.note)
    if (note) item.note = note
    const tags = Array.isArray(entry.tags)
      ? [...new Set(entry.tags.map(text).filter(Boolean))].slice(0, 12)
      : text(entry.tags)
          .split(/[,，、/#]/)
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, 12)
    if (tags.length) item.tags = tags
    items.push(item)
  }
  return { items, dropped }
}

function parseOrderItems(raw: unknown): OrderItem[] {
  if (!Array.isArray(raw)) return []
  const out: OrderItem[] = []
  for (const entry of raw) {
    if (!isObject(entry)) continue
    const name = text(entry.name) || text(entry.product)
    if (!name) continue
    const qty = num(entry.qty ?? entry.quantity)
    const price = num(entry.price ?? entry.unitPrice)
    const amount = num(entry.amount) ?? (qty && price ? Math.round(qty * price * 100) / 100 : null)
    out.push({
      name,
      spec: text(entry.spec) || null,
      price: price,
      qty: qty && qty > 0 ? qty : null,
      amount,
    })
  }
  return out
}

function parseComboItems(raw: unknown): ComboItem[] {
  if (!Array.isArray(raw)) return []
  const out: ComboItem[] = []
  for (const entry of raw) {
    if (!isObject(entry)) continue
    const product = text(entry.product) || text(entry.name)
    if (!product) continue
    const item: ComboItem = { product }
    const unit = text(entry.unit)
    if (unit) item.unit = unit
    const quantity = num(entry.quantity ?? entry.qty)
    if (quantity && quantity > 0) item.quantity = quantity
    const unitPrice = num(entry.unitPrice ?? entry.price)
    if (unitPrice !== null) item.unitPrice = unitPrice
    out.push(item)
  }
  return out
}

function parsePantryItems(raw: unknown, date: string): { items: FridgeItem[]; dropped: number; warnings: string[] } {
  const items: FridgeItem[] = []
  const warnings: string[] = []
  let dropped = 0
  if (!Array.isArray(raw)) return { items, dropped: 1, warnings }
  raw.forEach((entry, i) => {
    if (!isObject(entry)) {
      dropped++
      return
    }
    const name = text(entry.name)
    if (!name) {
      dropped++
      return
    }
    const category: FridgeCategory = normalizeCategory(entry.category)
    const zone: FridgeZone = normalizeZone(entry.zone, category)
    const qty = num(entry.qty ?? entry.quantity)
    const expires = toDateKey(entry.expiresAt ?? entry.expiry)
    if (entry.expiresAt && !expires) warnings.push(`pantry[${i}].expiresAt 认不出，按品类默认天数算`)
    const status = text(entry.status)
    items.push({
      id: '',
      name,
      category,
      zone,
      status: status === 'in' || status === '已放入' ? 'in' : 'pending',
      qty: qty && qty > 0 ? qty : 1,
      unit: text(entry.unit) || '份',
      addedAt: `${date}T00:00:00.000Z`,
      expiresAt: expires,
      source: text(entry.source) || '导入',
      note: text(entry.note) || undefined,
    })
  })
  return { items, dropped, warnings }
}

// ───────────────────────────────────────────────────────────
// 单条归一化（kind 已确定）
// ───────────────────────────────────────────────────────────

interface Ctx {
  date: string
  base: Base
  warn: (msg: string) => void
}

function baseOf(raw: Record<string, unknown>, date: string, warn: (m: string) => void): Base {
  const base: Base = { date }
  const eventId = text(raw.eventId ?? raw.event_id)
  if (eventId) base.eventId = eventId
  const clientId = text(raw.clientId ?? raw.client_id)
  if (clientId) base.clientId = clientId
  const note = text(raw.note)
  if (note) base.note = note
  const photos = raw.photos ?? raw.photoRefs
  if (Array.isArray(photos) && photos.length) {
    base.photos = photos.map(text).filter(Boolean)
    if (!base.photos.length) delete base.photos
  } else if (typeof photos === 'string' && photos.trim()) {
    base.photos = [photos.trim()]
  }
  void warn
  return base
}

function normalizeOne(kind: ImportKind, raw: Record<string, unknown>, ctx: Ctx): ImportRecord | string {
  const { date, base } = ctx
  const warn = ctx.warn

  if (kind === 'expense') {
    const unitPrice = num(raw.unitPrice)
    const quantity = num(raw.quantity ?? raw.qty)
    let amount = num(raw.amount) ?? num(raw.total)
    if (amount === null && unitPrice !== null && quantity && quantity > 0) {
      amount = Math.round(unitPrice * quantity * 100) / 100
    }
    if (amount === null || amount <= 0) return '金额缺失或不是正数'
    const directionRaw = text(raw.direction ?? raw.type).toLowerCase()
    const direction: 'income' | 'expense' =
      directionRaw === 'income' || directionRaw === '收入' || directionRaw === 'in' ? 'income' : 'expense'
    const rec: ExpenseRecord = {
      ...base,
      kind: 'expense',
      direction,
      amount,
      category: text(raw.category) || '其他',
    }
    const product = text(raw.product) || text(raw.name)
    if (product) rec.product = product
    if (quantity && quantity > 0) rec.quantity = quantity
    const unit = text(raw.unit)
    if (unit) rec.unit = unit
    if (unitPrice !== null) rec.unitPrice = unitPrice
    return rec
  }

  if (kind === 'meal') {
    const { items, dropped } = parseDishItems(raw.items ?? raw.dishes)
    if (items.length === 0) return '没有可用的菜品（items 为空）'
    if (dropped > 0) warn(`${date} 就餐记录有 ${dropped} 项菜品缺少名称，已跳过`)
    const total = num(raw.total ?? raw.amount)
    const rec: MealRecord = { ...base, kind: 'meal', items, total }
    const restaurant = text(raw.restaurant) || text(raw.shop)
    if (restaurant) rec.restaurant = restaurant
    const meal = text(raw.meal)
    if (meal) rec.meal = meal
    const people = num(raw.people)
    if (people && people > 0) rec.people = people
    return rec
  }

  if (kind === 'price') {
    const declared = text(raw.priceKind ?? raw.price_kind ?? raw.kind).toLowerCase()
    const unitPrice = num(raw.unitPrice)
    const cost = num(raw.cost)
    const faceValue = num(raw.faceValue)
    const product = text(raw.product) || text(raw.name)

    // 认不出 priceKind 时按字段猜：有 cost+faceValue → 代金券；有 items → 套餐；否则单品
    let priceKind: PriceRecordImport['priceKind']
    if (declared === 'combo' || declared === 'voucher' || declared === 'item') priceKind = declared
    else if (cost !== null && faceValue !== null) priceKind = 'voucher'
    else if (Array.isArray(raw.items)) priceKind = 'combo'
    else priceKind = 'item'

    if (priceKind === 'item') {
      if (!product) return '单品报价缺少 product'
      if (unitPrice === null) return `单品报价「${product}」缺少 unitPrice`
      const rec: PriceRecordImport = { ...base, kind: 'price', priceKind, product, unitPrice }
      const unit = text(raw.unit)
      if (unit) rec.unit = unit
      const quantity = num(raw.quantity ?? raw.qty)
      if (quantity && quantity > 0) rec.quantity = quantity
      return rec
    }
    if (priceKind === 'combo') {
      const comboItems = parseComboItems(raw.items)
      if (!product) return '套餐报价缺少名称'
      if (unitPrice === null) return `套餐报价「${product}」缺少 unitPrice`
      if (comboItems.length === 0) return `套餐报价「${product}」没有可用子项`
      return { ...base, kind: 'price', priceKind, name: product, unitPrice, comboItems }
    }
    if (!product) return '代金券缺少名称'
    if (cost === null || faceValue === null) return `代金券「${product}」缺少 cost / faceValue`
    return { ...base, kind: 'price', priceKind, name: product, cost, faceValue }
  }

  if (kind === 'shopping') {
    const amount = num(raw.amount ?? raw.total)
    if (amount === null || amount <= 0) return '采购单缺少正数金额'
    const rec: ShoppingRecord = { ...base, kind: 'shopping', amount, items: parseOrderItems(raw.items) }
    const platform = text(raw.platform) || text(raw.source)
    if (platform) rec.platform = platform
    const shop = text(raw.shop) || text(raw.store)
    if (shop) rec.shop = shop
    const orderId = text(raw.orderId ?? raw.order_id)
    if (orderId) rec.orderId = orderId
    const category = text(raw.category)
    if (category) rec.category = category
    return rec
  }

  if (kind === 'pantry') {
    const { items, dropped, warnings } = parsePantryItems(raw.items ?? raw.entries, date)
    warnings.forEach(warn)
    if (items.length === 0) return '食材入库没有可用条目（items 为空或都缺名称）'
    if (dropped > 0) warn(`${date} 食材入库有 ${dropped} 项被跳过（缺名称）`)
    const mergeRaw = text(raw.merge).toLowerCase()
    return { ...base, kind: 'pantry', merge: mergeRaw === 'overwrite' ? 'overwrite' : 'skip', items }
  }

  // event
  const title = text(raw.title) || text(raw.name)
  if (!title) return '日程缺少标题 title'
  const allDayRaw = raw.allDay ?? raw.all_day
  const allDay = allDayRaw === true || text(allDayRaw) === 'true' || text(allDayRaw) === '全天'
  const startRaw = raw.startTime ?? raw.start ?? raw.time
  const endRaw = raw.endTime ?? raw.end
  const startTime = allDay ? '' : toClock(startRaw)
  const endTime = allDay ? '' : toClock(endRaw)
  if (!allDay && text(startRaw) && !startTime) warn(`日程「${title}」开始时间认不出，已留空`)
  const rec: EventRecordImport = {
    ...base,
    kind: 'event',
    title: title.slice(0, 200),
    allDay,
    startTime,
    endTime,
    body: text(raw.body ?? raw.desc ?? raw.description).slice(0, 10000),
  }
  const category = text(raw.category)
  if (category) rec.category = category
  return rec
}

/**
 * `kind` 缺失时的回落判定（兼容用户以前粘过的老格式）。
 * 顺序有意为之：先认最具体的形状，再认宽泛的。
 */
export function detectLegacyKind(raw: Record<string, unknown>): ImportKind | null {
  const has = (k: string) => Object.prototype.hasOwnProperty.call(raw, k)
  if (has('title') && (has('date') || has('startTime') || has('start'))) return 'event'
  if (has('unitPrice') && !has('amount')) return 'price'
  if (has('kind') && ['item', 'combo', 'voucher'].includes(text(raw.kind))) return 'price'
  if (Array.isArray(raw.items) && (has('total') || has('restaurant') || has('meal'))) return 'meal'
  if (has('amount') && (has('type') || has('category'))) return 'expense'
  if (has('amount') || has('total')) return 'expense'
  return null
}

// ───────────────────────────────────────────────────────────
// 入口
// ───────────────────────────────────────────────────────────

/** 抽出信封的 records / attachments；老格式（纯数组、单对象）也在这里归一 */
function unwrap(payload: unknown): { records: unknown[]; attachments: unknown[]; versionOk: boolean; version: string } {
  if (Array.isArray(payload)) return { records: payload, attachments: [], versionOk: true, version: '(数组)' }
  if (!isObject(payload)) return { records: [], attachments: [], versionOk: false, version: '' }
  const version = text(payload.version)
  if (Array.isArray(payload.records)) {
    return {
      records: payload.records,
      attachments: Array.isArray(payload.attachments) ? payload.attachments : [],
      versionOk: !version || version === ONENAV_IMPORT_VERSION,
      version: version || ONENAV_IMPORT_VERSION,
    }
  }
  // { items: [...] } / { events: [...] } / 单个记录对象
  const wrapped = ['items', 'events', 'data', '事件']
    .map((k) => (payload as Record<string, unknown>)[k])
    .find((c) => Array.isArray(c))
  if (Array.isArray(wrapped)) {
    return { records: wrapped, attachments: [], versionOk: !version || version === ONENAV_IMPORT_VERSION, version }
  }
  return { records: [payload], attachments: [], versionOk: !version || version === ONENAV_IMPORT_VERSION, version }
}

function parseAttachments(raw: unknown[]): { attachments: ImportAttachment[]; warnings: string[] } {
  const attachments: ImportAttachment[] = []
  const warnings: string[] = []
  raw.forEach((entry, i) => {
    if (!isObject(entry)) {
      warnings.push(`attachments[${i}] 不是对象，已跳过`)
      return
    }
    const dataUrl = text(entry.dataUrl ?? entry.data)
    if (!dataUrl.startsWith('data:')) {
      warnings.push(`attachments[${i}] 缺少 dataUrl（只接受 data: 内联图片）`)
      return
    }
    const ref = text(entry.ref ?? entry.eventId)
    if (!ref) {
      warnings.push(`attachments[${i}] 缺少 ref，无法归属到记录`)
      return
    }
    const att: ImportAttachment = { ref, dataUrl }
    const name = text(entry.name)
    if (name) att.name = name
    const mime = text(entry.mime) || /^data:([^;,]+)/.exec(dataUrl)?.[1] || ''
    if (mime) att.mime = mime
    const caption = text(entry.caption)
    if (caption) att.caption = caption
    attachments.push(att)
  })
  return { attachments, warnings }
}

export interface ParseImportOptions {
  now?: Date
  /** 单信封上限，默认 MAX_IMPORT_RECORDS */
  limit?: number
}

/**
 * 老格式 `fridge-import/v1` 直通：整份转成一条 `pantry` 记录。
 * 冰箱自己的解析器已经处理了「订单派生成待放入条目」，这里不再重复实现。
 */
function parseLegacyFridge(input: string, now: Date): ParsedImport {
  const res = parseFridgeImport(input, now)
  if (!res.ok) return { records: [], attachments: [], warnings: [], errors: res.errors, unknownKinds: 0 }
  const today = todayStr(now)
  const record: PantryRecord = {
    kind: 'pantry',
    date: today,
    merge: 'skip',
    items: res.items,
  }
  return {
    records: [record],
    attachments: [],
    warnings: [`按老格式 fridge-import/v1 解析为「食材入库」${res.items.length} 项`, ...res.warnings],
    errors: [],
    unknownKinds: 0,
  }
}

/**
 * 解析一份导入文本（JSON 字符串）。
 * 致命错误放 `errors`（不提交），单条问题放 `warnings`（其余照常提交）。
 */
export function parseOnenavImport(input: string, opts: ParseImportOptions = {}): ParsedImport {
  const now = opts.now ?? new Date()
  const limit = opts.limit ?? MAX_IMPORT_RECORDS
  const empty: ParsedImport = { records: [], attachments: [], warnings: [], errors: [], unknownKinds: 0 }

  const src = (input ?? '').trim()
  if (!src) return { ...empty, errors: ['内容为空：请粘贴 JSON，或选择 .json 文件'] }

  let payload: unknown
  try {
    payload = JSON.parse(stripFence(src))
  } catch (e) {
    return { ...empty, errors: [`不是合法 JSON：${e instanceof Error ? e.message : String(e)}`] }
  }

  // 老格式兜底：冰箱自己的 fridge-import/v1 也直通（旧提示词产出的 JSON 仍然能导）
  if (isObject(payload) && text((payload as Record<string, unknown>).version) === FRIDGE_IMPORT_VERSION) {
    return parseLegacyFridge(input, now)
  }

  const { records: rawRecords, attachments: rawAtts, versionOk, version } = unwrap(payload)
  if (!versionOk) {
    return {
      ...empty,
      errors: [`version 必须是 "${ONENAV_IMPORT_VERSION}"，当前是 "${version}"（老格式可以不带 version）`],
    }
  }
  if (rawRecords.length === 0) return { ...empty, errors: ['没有任何记录：records 为空'] }
  if (rawRecords.length > limit) {
    return { ...empty, errors: [`一次最多导 ${limit} 条，当前 ${rawRecords.length} 条：请分批粘贴`] }
  }

  const warnings: string[] = []
  const { attachments, warnings: attWarns } = parseAttachments(rawAtts)
  warnings.push(...attWarns)

  const records: ImportRecord[] = []
  let unknownKinds = 0
  const today = todayStr(now)

  rawRecords.forEach((entry, i) => {
    if (!isObject(entry)) {
      warnings.push(`第 ${i + 1} 条不是对象，已跳过`)
      return
    }
    const declared = readKind(entry.kind)
    const kind = declared ?? detectLegacyKind(entry)
    if (!kind) {
      unknownKinds++
      warnings.push(`第 ${i + 1} 条的 kind 认不出，也不像老格式（已跳过）：${text(entry.kind) || '(缺失)'}`)
      return
    }
    if (!declared) warnings.push(`第 ${i + 1} 条没有 kind，按字段判定为「${KIND_LABELS[kind]}」`)

    const rawDate = entry.date ?? entry.day
    const date = toDateKey(rawDate) ?? today
    if (rawDate !== undefined && toDateKey(rawDate) === null) {
      warnings.push(`第 ${i + 1} 条日期认不出（${text(rawDate)}），已用今天`)
    }

    const ctx: Ctx = { date, base: baseOf(entry, date, (m) => warnings.push(m)), warn: (m) => warnings.push(m) }
    const out = normalizeOne(kind, entry, ctx)
    if (typeof out === 'string') {
      warnings.push(`第 ${i + 1} 条（${KIND_LABELS[kind]}）已跳过：${out}`)
      return
    }
    // 附件按 eventId 归属；单条自带 clientId 时也认
    if (out.eventId || out.clientId) {
      const refs = attachments.filter((a) => a.ref === out.eventId || a.ref === out.clientId).map((a) => a.ref)
      if (refs.length) out.photos = [...new Set([...(out.photos ?? []), ...refs])]
    }
    records.push(out)
  })

  if (records.length === 0) {
    return {
      records: [],
      attachments,
      warnings,
      unknownKinds,
      errors: [`没有一条能导入的记录${warnings.length ? `：${warnings[0]}` : ''}`],
    }
  }

  // 只保留真正被引用的附件
  const usedRefs = new Set<string>()
  for (const rec of records) for (const ref of rec.photos ?? []) usedRefs.add(ref)
  const usedAttachments = attachments.filter((a) => usedRefs.has(a.ref))
  const orphan = attachments.length - usedAttachments.length
  if (orphan > 0) warnings.push(`有 ${orphan} 张照片没有归属记录，已忽略`)

  return { records, attachments: usedAttachments, warnings, errors: [], unknownKinds }
}

/** 去掉 AI 常输出的代码围栏 / 前后说明文字 */
export function stripFence(text: string): string {
  let s = text.trim()
  s = s.replace(/^\s*```(?:json|JSON)?\s*\r?\n?/, '').replace(/\r?\n?```\s*$/, '')
  if (!/^[[{]/.test(s)) {
    const start = s.search(/[[{]/)
    const end = Math.max(s.lastIndexOf(']'), s.lastIndexOf('}'))
    if (start >= 0 && end > start) s = s.slice(start, end + 1)
  }
  return s.trim()
}
