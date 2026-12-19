/**
 * `fridge-import/v1` 的解析、校验与合并（纯函数）。
 *
 * 设计目标：手工粘贴、选文件、Agent 拍照/截屏产出**共用同一份格式与同一个校验器**，
 * 页面只负责把解析结果预览、选覆盖/跳过后落库。格式说明见 docs/ai-app-prompt-fridge.md。
 *
 * 输入样例：
 * {
 *   "version": "fridge-import/v1",
 *   "items": [{ "name": "鲜牛奶", "qty": 2, "unit": "盒", "category": "dairy", "zone": "cold" }],
 *   "orders": [{ "source": "盒马", "orderedAt": "2026-12-18", "items": [{ "name": "鸡蛋", "qty": 30 }] }]
 * }
 */
import {
  createId,
  dedupeKey,
  normalizeCategory,
  normalizeZone,
  todayISO,
  type FridgeCategory,
  type FridgeItem,
  type FridgeOrder,
  type FridgeOrderItem,
  type FridgeState,
  type FridgeStatus,
  type FridgeZone,
} from './fridge-model'

export const FRIDGE_IMPORT_VERSION = 'fridge-import/v1'

export interface FridgeImportSuccess {
  ok: true
  /** 直接条目 + 由 orders 派生出的待放入条目 */
  items: FridgeItem[]
  orders: FridgeOrder[]
  /** 非致命问题（例如品类认不出、数量被纠正） */
  warnings: string[]
}

export interface FridgeImportFailure {
  ok: false
  errors: string[]
}

export type FridgeImportResult = FridgeImportSuccess | FridgeImportFailure

export type MergeMode = 'skip' | 'overwrite'

export interface MergeResult {
  state: FridgeState
  added: number
  updated: number
  skipped: number
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function validDate(s: string): boolean {
  if (!DATE_RE.test(s)) return false
  const [y, m, d] = s.split('-').map((x) => Number.parseInt(x, 10))
  if (m < 1 || m > 12 || d < 1 || d > 31) return false
  const dt = new Date(y, m - 1, d)
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d
}

function readQty(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw
  if (typeof raw === 'string' && raw.trim()) {
    const n = Number(raw.trim())
    if (Number.isFinite(n) && n > 0) return n
  }
  return null
}

function readText(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim() : ''
}

/** 解析并校验一份导入 JSON；失败时把全部错误一次性返回，方便页面直接展示 */
export function parseFridgeImport(text: string, now: Date = new Date()): FridgeImportResult {
  const errors: string[] = []
  const warnings: string[] = []

  const raw = (text ?? '').trim()
  if (!raw) return { ok: false, errors: ['内容为空：请粘贴 fridge-import/v1 的 JSON'] }

  let payload: unknown
  try {
    payload = JSON.parse(raw)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return { ok: false, errors: [`不是合法 JSON：${msg}`] }
  }

  if (!isRecord(payload)) return { ok: false, errors: ['顶层必须是对象 { version, items?, orders? }'] }

  const version = readText(payload.version)
  if (version !== FRIDGE_IMPORT_VERSION) {
    return {
      ok: false,
      errors: [
        `version 必须是 "${FRIDGE_IMPORT_VERSION}"，当前是 "${version || '(缺失)'}" —— 该格式只认这一个版本号`,
      ],
    }
  }

  const rawItems = payload.items
  const rawOrders = payload.orders
  if (rawItems !== undefined && !Array.isArray(rawItems)) errors.push('items 必须是数组')
  if (rawOrders !== undefined && !Array.isArray(rawOrders)) errors.push('orders 必须是数组')

  const items: FridgeItem[] = []
  const orders: FridgeOrder[] = []
  const addedAt = now.toISOString()

  const parseItem = (entry: unknown, path: string, order?: { id: string; source: string }): void => {
    if (!isRecord(entry)) {
      errors.push(`${path} 必须是对象`)
      return
    }

    const name = readText(entry.name)
    if (!name) {
      errors.push(`${path}.name 缺失或为空`)
      return
    }
    if (name.length > 40) {
      errors.push(`${path}.name 超过 40 字：${name}`)
      return
    }

    let qty = 1
    if (entry.qty !== undefined) {
      const parsed = readQty(entry.qty)
      if (parsed === null) {
        errors.push(`${path}.qty 必须是大于 0 的数字：${String(entry.qty)}`)
        return
      }
      qty = parsed
    } else {
      warnings.push(`${path}.qty 缺失，按 1 处理`)
    }

    const unit = readText(entry.unit) || '份'

    const rawCategory = entry.category
    const category: FridgeCategory = normalizeCategory(rawCategory)
    if (typeof rawCategory === 'string' && rawCategory.trim() && category === 'other' && rawCategory.trim() !== '其他') {
      warnings.push(`${path}.category "${rawCategory}" 认不出，按 other 处理（可在页面手动改）`)
    }

    const zone: FridgeZone = normalizeZone(entry.zone, category)

    let expiresAt: string | null = null
    if (entry.expiresAt !== undefined && entry.expiresAt !== null && entry.expiresAt !== '') {
      const s = readText(entry.expiresAt).slice(0, 10)
      if (!validDate(s)) {
        errors.push(`${path}.expiresAt 不是合法日期（要 YYYY-MM-DD）：${String(entry.expiresAt)}`)
        return
      }
      expiresAt = s
    }

    const statusRaw = readText(entry.status)
    let status: FridgeStatus = order ? 'pending' : 'pending'
    if (statusRaw === 'in' || statusRaw === '已放入') status = 'in'
    else if (statusRaw && statusRaw !== 'pending' && statusRaw !== '待放入') {
      warnings.push(`${path}.status "${statusRaw}" 无法识别，按「待放入」处理`)
    }

    items.push({
      id: createId('fi'),
      name,
      category,
      zone,
      status,
      qty,
      unit,
      addedAt,
      expiresAt,
      source: order ? `订单:${order.source}` : (readText(entry.source) || '手动导入'),
      orderRef: order?.id,
      note: readText(entry.note) || undefined,
    })
  }

  if (Array.isArray(rawItems)) {
    rawItems.forEach((entry, i) => parseItem(entry, `items[${i}]`))
  }

  if (Array.isArray(rawOrders)) {
    rawOrders.forEach((entry, i) => {
      const path = `orders[${i}]`
      if (!isRecord(entry)) {
        errors.push(`${path} 必须是对象`)
        return
      }

      const source = readText(entry.source) || '未知来源'
      const orderedAtRaw = readText(entry.orderedAt)
      let orderedAt = todayISO(now)
      if (orderedAtRaw) {
        const s = orderedAtRaw.slice(0, 10)
        if (!validDate(s)) {
          errors.push(`${path}.orderedAt 不是合法日期（要 YYYY-MM-DD）：${orderedAtRaw}`)
          return
        }
        orderedAt = s
      } else {
        warnings.push(`${path}.orderedAt 缺失，按今天处理`)
      }

      const rawLines = entry.items
      if (!Array.isArray(rawLines) || rawLines.length === 0) {
        errors.push(`${path}.items 必须是非空数组`)
        return
      }

      const order: FridgeOrder = {
        id: createId('fo'),
        source,
        orderedAt,
        ref: readText(entry.ref) || undefined,
        items: [],
      }

      rawLines.forEach((line, j) => {
        const linePath = `${path}.items[${j}]`
        if (!isRecord(line)) {
          errors.push(`${linePath} 必须是对象`)
          return
        }
        const name = readText(line.name)
        if (!name) {
          errors.push(`${linePath}.name 缺失或为空`)
          return
        }
        const qty = line.qty === undefined ? 1 : readQty(line.qty)
        if (qty === null) {
          errors.push(`${linePath}.qty 必须是大于 0 的数字：${String(line.qty)}`)
          return
        }
        const orderItem: FridgeOrderItem = {
          name,
          qty,
          unit: readText(line.unit) || '份',
          category: normalizeCategory(line.category),
        }
        order.items.push(orderItem)
        // 订单里的每一行都派生一条「待放入」条目，放进冰箱后 status 再变 in
        parseItem({ ...line, qty }, linePath, { id: order.id, source })
      })

      orders.push(order)
    })
  }

  if (items.length === 0 && errors.length === 0) {
    errors.push('没有任何条目：items 与 orders 至少要有内容')
  }

  if (errors.length > 0) return { ok: false, errors }
  return { ok: true, items, orders, warnings }
}

/**
 * 合并导入结果到现有状态。
 *  - skip：同（名称 + 间室）已存在就跳过；
 *  - overwrite：同键已存在则用导入内容覆盖（保留原 id 与「已放入」状态，避免把已放进冰箱的条目打回待放入）。
 */
export function mergeImport(
  state: FridgeState,
  imported: { items: FridgeItem[]; orders: FridgeOrder[] },
  mode: MergeMode,
  now: Date = new Date(),
): MergeResult {
  const items = [...state.items]
  const index = new Map<string, number>()
  items.forEach((item, i) => index.set(dedupeKey(item.name, item.zone), i))

  let added = 0
  let updated = 0
  let skipped = 0

  for (const incoming of imported.items) {
    const key = dedupeKey(incoming.name, incoming.zone)
    const existingIdx = index.get(key)

    if (existingIdx === undefined) {
      items.push(incoming)
      index.set(key, items.length - 1)
      added += 1
      continue
    }

    if (mode === 'skip') {
      skipped += 1
      continue
    }

    const existing = items[existingIdx]
    items[existingIdx] = {
      ...incoming,
      id: existing.id,
      addedAt: existing.addedAt,
      // 已经放进冰箱的，不因为一次覆盖导入退回「待放入」
      status: existing.status === 'in' ? 'in' : incoming.status,
      // 用户在页面上手改过间室时以页面为准，键相同说明间室本来就一致
    }
    updated += 1
  }

  const orderKeys = new Set(state.orders.map((o) => `${o.source}|${o.orderedAt}|${o.ref ?? ''}`))
  const orders = [...state.orders]
  for (const order of imported.orders) {
    const key = `${order.source}|${order.orderedAt}|${order.ref ?? ''}`
    if (orderKeys.has(key)) continue
    orderKeys.add(key)
    orders.push(order)
  }

  return {
    state: { ...state, items, orders, updatedAt: now.toISOString() },
    added,
    updated,
    skipped,
  }
}

/** 页面「复制给 Agent 的提示词」用的示例 JSON（与校验器保持一致） */
export function sampleFridgeImport(now: Date = new Date()): string {
  const payload = {
    version: FRIDGE_IMPORT_VERSION,
    items: [
      { name: '鲜牛奶', qty: 2, unit: '盒', category: 'dairy', zone: 'cold' },
      { name: '西兰花', qty: 1, unit: '颗', category: 'vegetable', expiresAt: todayISO(now) },
    ],
    orders: [
      {
        source: '盒马',
        orderedAt: todayISO(now),
        items: [
          { name: '鸡蛋', qty: 30, unit: '个', category: 'egg' },
          { name: '三文鱼', qty: 1, unit: '份', category: 'meat', zone: 'freezer' },
        ],
      },
    ],
  }
  return JSON.stringify(payload, null, 2)
}
