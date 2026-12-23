/**
 * LifeLog 侧的「花费 / 价格」轻量导入归一化。
 *
 * 说明：记账应用里的解析函数是其页面私有实现，本页不改动原模块；这里只实现
 * LifeLog 入口需要的两类宽松记录归一化（流水 tx / 价格 price），字段口径与
 * `@/lib/bookkeeping-store` 的类型完全一致，入库仍走 `putRecords`。
 * 电商订单（order）schema 较复杂，仍请在原「记账」页导入，这里不重复实现。
 */
import type { BookkeepingRecord, ComboItem, PriceRecord, TxRecord } from '@/lib/bookkeeping-store'

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

function randId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

function todayStr(): string {
  const d = new Date()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${m}-${day}`
}

function toNumber(v: unknown): number {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : 0
}

function normalizeDirection(v: unknown): 'income' | 'expense' {
  const s = String(v ?? '').trim()
  if (s === 'income' || s === '收入' || s === 'in' || s === '+') return 'income'
  return 'expense'
}

function normalizeTx(raw: unknown, fallbackDate: string): TxRecord | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  let amount = toNumber(r.amount)
  const quantity = toNumber(r.quantity)
  const unitPrice = toNumber(r.unitPrice)
  if (!amount && quantity && unitPrice) amount = Math.round(quantity * unitPrice * 100) / 100
  if (!amount) return null
  const date = typeof r.date === 'string' && DATE_RE.test(r.date) ? r.date : fallbackDate
  const category = typeof r.category === 'string' && r.category.trim() ? r.category.trim() : '其他'
  const note = typeof r.note === 'string' ? r.note.trim() : ''
  const product = typeof r.product === 'string' ? r.product.trim() : ''
  const unit = typeof r.unit === 'string' ? r.unit.trim() : ''
  return {
    id: randId(),
    type: 'tx',
    direction: normalizeDirection(r.type ?? r.direction),
    amount,
    category,
    note: note || undefined,
    date,
    createdAt: typeof r.createdAt === 'number' ? r.createdAt : Date.now(),
    product: product || undefined,
    quantity: quantity || undefined,
    unit: unit || undefined,
    unitPrice: unitPrice || undefined,
  }
}

function normalizeComboItem(raw: unknown): ComboItem | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const product = typeof r.product === 'string' ? r.product.trim() : ''
  if (!product) return null
  const unit = typeof r.unit === 'string' ? r.unit.trim() : ''
  return {
    product,
    unit: unit || undefined,
    quantity: toNumber(r.quantity) || undefined,
    unitPrice: toNumber(r.unitPrice) || undefined,
  }
}

function normalizePrice(raw: unknown, fallbackDate: string): PriceRecord | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const kind = r.kind
  if (kind !== 'item' && kind !== 'combo' && kind !== 'voucher') return null
  const date = typeof r.date === 'string' && DATE_RE.test(r.date) ? r.date : fallbackDate
  const source = typeof r.source === 'string' ? r.source.trim() : ''
  const note = typeof r.note === 'string' ? r.note.trim() : ''
  const base = {
    id: randId(),
    type: 'price' as const,
    date,
    source: source || undefined,
    note: note || undefined,
    createdAt: typeof r.createdAt === 'number' ? r.createdAt : Date.now(),
  }
  if (kind === 'item') {
    const product = typeof r.product === 'string' ? r.product.trim() : ''
    const unitPrice = toNumber(r.unitPrice)
    if (!product || !unitPrice) return null
    const unit = typeof r.unit === 'string' ? r.unit.trim() : ''
    return { ...base, kind: 'item', product, unit, unitPrice, quantity: toNumber(r.quantity) || undefined }
  }
  if (kind === 'combo') {
    const name = typeof r.name === 'string' ? r.name.trim() : ''
    const unitPrice = toNumber(r.unitPrice)
    if (!name || !unitPrice) return null
    const items = Array.isArray(r.items) ? (r.items.map(normalizeComboItem).filter(Boolean) as ComboItem[]) : []
    return { ...base, kind: 'combo', name, unitPrice, items }
  }
  const name = typeof r.name === 'string' ? r.name.trim() : ''
  const cost = toNumber(r.cost)
  const faceValue = toNumber(r.faceValue)
  if (!name || !cost || !faceValue) return null
  return { ...base, kind: 'voucher', name, cost, faceValue }
}

/** 单条记录类型判定：有 kind → 价格；有 amount + (type|category) → 流水 */
function detectKind(raw: unknown): 'tx' | 'price' | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if ('kind' in r) return 'price'
  if ('amount' in r && ('type' in r || 'category' in r)) return 'tx'
  if ('unitPrice' in r && !('type' in r)) return 'price'
  return null
}

export interface BookkeepingImportResult {
  records: BookkeepingRecord[]
  /** 无法识别 / 字段不全而被跳过的条数 */
  skipped: number
}

/** 解析记账 JSON 文本（单对象 / 数组 / 混合），自动区分流水与价格记录。 */
export function parseBookkeepingImport(text: string): BookkeepingImportResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('不是有效的 JSON：请检查括号、引号是否完整')
  }
  const rows: unknown[] = Array.isArray(parsed) ? parsed : [parsed]
  const records: BookkeepingRecord[] = []
  let skipped = 0
  const fd = todayStr()

  for (const raw of rows) {
    const kind = detectKind(raw)
    if (kind === 'price') {
      const p = normalizePrice(raw, fd)
      if (p) records.push(p)
      else skipped++
    } else if (kind === 'tx') {
      const t = normalizeTx(raw, fd)
      if (t) records.push(t)
      else skipped++
    } else {
      skipped++
    }
  }
  if (records.length === 0) throw new Error('没有可导入的有效流水 / 价格记录')
  return { records, skipped }
}
