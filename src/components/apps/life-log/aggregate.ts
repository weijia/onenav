/**
 * LifeLog（生活记录）聚合层：把记账（花费 / 价格）、点菜就餐账单、电子冰箱三类数据
 * 归一化为统一的聚合条目，供「生活记录」页面合并展示、筛选与排序。
 *
 * 设计原则（与 onenav 既有约定一致）：
 *  - 不改动原有模块：这里只读取它们已经暴露的存储层 / 模型函数，不复制其业务逻辑；
 *  - 本文件以纯函数为主，IO（读库）放在页面组件里，便于单测；
 *  - 聚合条目只保留展示所需字段，原始记录挂在 `raw` 上，详情仍跳转回原应用页面。
 */
import type { BookkeepingRecord, OrderRecord, PriceRecord, TxRecord } from '@/lib/bookkeeping-store'
import { priceTotalOf, platformLabelOf } from '@/lib/bookkeeping-store'
import type { FridgeItem } from '@/lib/fridge-model'
import type { DishOrder } from '@/components/apps/dish-order/format'
import { orderTotal } from '@/components/apps/dish-order/format'

/** 聚合来源大类：花费 / 价格 / 冰箱。就餐账单归入「花费」。 */
export type LogSource = 'expense' | 'price' | 'fridge'

/** 细分来源，用于卡片徽标与跳转 */
export type LogKind = 'tx' | 'order' | 'dish' | 'price' | 'fridge'

export interface AggLog {
  /** 稳定 id：来源 + 原记录 id */
  id: string
  source: LogSource
  kind: LogKind
  /** 排序日期 YYYY-MM-DD（缺失时兜底为当天，展示层再标注） */
  date: string
  /** 主标题 */
  title: string
  /** 副标题（地点 / 品类 / 数量 / 备注等） */
  subtitle: string
  /** 可显示金额；不适用（如冰箱条目）为 null */
  amount: number | null
  /** 方向：收入 / 支出（仅花费类） */
  direction?: 'income' | 'expense'
  /** 原始记录（不复制，详情跳转回原应用） */
  raw: BookkeepingRecord | FridgeItem | DishOrder
  /** 跳转到原应用页面的相对路径 */
  link: string
}

// 跳转路径相对「apps/life-log/index.html」，指向同级应用页面（不重做详情，直接回原应用）
const BOOKKEEPING_LINK = '../bookkeeping/index.html'
const FRIDGE_LINK = '../fridge/index.html'
const DISH_LINK = '../dish-order/index.html'

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/** 非法 / 缺失日期兜底为空串，排序时由调用方处理 */
function safeDate(v: unknown): string {
  return typeof v === 'string' && DATE_RE.test(v) ? v : ''
}

// ───────────────────────────────────────────────────────────
// 记账记录 → 聚合条目
// ───────────────────────────────────────────────────────────

function txTitle(r: TxRecord): string {
  return r.product || r.note || r.category || '支出记录'
}

function txSubtitle(r: TxRecord): string {
  const parts: string[] = [r.category]
  if (r.quantity && r.unit) parts.push(`${r.quantity}${r.unit}`)
  if (r.unitPrice != null) parts.push(`单价 ¥${r.unitPrice}`)
  if (r.note) parts.push(r.note)
  return parts.filter(Boolean).join(' · ')
}

function orderTitle(r: OrderRecord): string {
  return r.product || r.shop || r.orderId || '电商订单'
}

function orderSubtitle(r: OrderRecord): string {
  const parts: string[] = [r.platform ? platformLabelOf(r.platform) : '采购单']
  if (r.shop) parts.push(r.shop)
  if (r.status) parts.push(r.status)
  if (r.note) parts.push(r.note)
  return parts.filter(Boolean).join(' · ')
}

function priceTitle(r: PriceRecord): string {
  if (r.kind === 'item') return r.product
  return r.name
}

function priceSubtitle(r: PriceRecord): string {
  if (r.kind === 'item') {
    const qty = r.quantity && r.quantity > 0 ? ` × ${r.quantity}` : ''
    return `单价 ¥${r.unitPrice}/${r.unit}${qty}` + (r.note ? ` · ${r.note}` : '')
  }
  if (r.kind === 'combo') return `套餐 ¥${r.unitPrice} · 含 ${r.items.length} 项` + (r.note ? ` · ${r.note}` : '')
  return `花 ¥${r.cost} 得 ¥${r.faceValue}` + (r.note ? ` · ${r.note}` : '')
}

function priceAmount(r: PriceRecord): number | null {
  if (r.kind === 'item') return priceTotalOf(r)
  if (r.kind === 'combo') return r.unitPrice
  return r.cost
}

/** 单条记账记录转聚合条目；返回 null 表示记录形态异常，跳过。 */
export function fromBookkeeping(r: BookkeepingRecord): AggLog | null {
  if (r.type === 'tx') {
    return {
      id: `tx:${r.id}`,
      source: 'expense',
      kind: 'tx',
      date: safeDate(r.date),
      title: txTitle(r),
      subtitle: txSubtitle(r),
      amount: r.amount,
      direction: r.direction,
      raw: r,
      link: BOOKKEEPING_LINK,
    }
  }
  if (r.type === 'order') {
    return {
      id: `order:${r.id}`,
      source: 'expense',
      kind: 'order',
      date: safeDate(r.date),
      title: orderTitle(r),
      subtitle: orderSubtitle(r),
      amount: r.amount,
      direction: 'expense',
      raw: r,
      link: BOOKKEEPING_LINK,
    }
  }
  return {
    id: `price:${r.id}`,
    source: 'price',
    kind: 'price',
    date: safeDate(r.date),
    title: priceTitle(r),
    subtitle: priceSubtitle(r),
    amount: priceAmount(r),
    raw: r,
    link: BOOKKEEPING_LINK,
  }
}

/** 冰箱条目转聚合条目 */
export function fromFridge(item: FridgeItem): AggLog {
  // addedAt 是 ISO（含时分秒），只取日期部分参与排序与筛选
  const date = safeDate((item.addedAt || '').slice(0, 10))
  return {
    id: `fridge:${item.id}`,
    source: 'fridge',
    kind: 'fridge',
    date,
    title: item.name,
    subtitle: `${item.qty}${item.unit} · ${item.status === 'pending' ? '待放入' : '已放入'}${item.note ? ` · ${item.note}` : ''}`,
    amount: null,
    raw: item,
    link: FRIDGE_LINK,
  }
}

/** 点菜就餐账单转聚合条目（归入花费） */
export function fromDish(order: DishOrder): AggLog {
  return {
    id: `dish:${order.id}`,
    source: 'expense',
    kind: 'dish',
    date: safeDate(order.date),
    title: order.restaurant || order.meal || '就餐记录',
    subtitle: [
      order.meal ?? '',
      order.items.map((it) => it.name).join('、'),
      order.people ? `${order.people} 人` : '',
      order.note ?? '',
    ]
      .filter(Boolean)
      .join(' · '),
    amount: orderTotal(order),
    direction: 'expense',
    raw: order,
    link: DISH_LINK,
  }
}

// ───────────────────────────────────────────────────────────
// 聚合与筛选
// ───────────────────────────────────────────────────────────

export interface AggregateInput {
  bookkeeping: BookkeepingRecord[]
  fridge: FridgeItem[]
  dishes: DishOrder[]
}

export interface FilterOptions {
  sources: LogSource[]
  query: string
  start: string
  end: string
}

/** 合并三类来源为聚合条目；单条异常不阻断整体（跳过该条）。 */
export function buildAggregate(input: AggregateInput): AggLog[] {
  const logs: AggLog[] = []
  for (const r of input.bookkeeping) {
    const log = fromBookkeeping(r)
    if (log) logs.push(log)
  }
  for (const item of input.fridge) logs.push(fromFridge(item))
  for (const order of input.dishes) logs.push(fromDish(order))
  return logs
}

/** 关键词命中：标题 / 副标题 / 金额（数字串）。 */
function matchesQuery(log: AggLog, query: string): boolean {
  if (!query) return true
  const q = query.toLowerCase()
  const hay = `${log.title} ${log.subtitle} ${log.amount ?? ''}`.toLowerCase()
  return hay.includes(q)
}

/** 按日期倒序（新的在前）；日期缺失的排最后。同日期再按 id 稳定排序。 */
export function sortLogs(logs: AggLog[]): AggLog[] {
  return [...logs].sort((a, b) => {
    const cmp = (b.date || '').localeCompare(a.date || '')
    return cmp !== 0 ? cmp : a.id.localeCompare(b.id)
  })
}

/** 筛选：来源大类 + 关键词 + 日期区间（start/end 为 YYYY-MM-DD，可空）。 */
export function filterLogs(logs: AggLog[], opts: FilterOptions): AggLog[] {
  const { sources, query, start, end } = opts
  const filtered = logs.filter((log) => {
    if (!sources.includes(log.source)) return false
    if (start && log.date && log.date < start) return false
    if (end && log.date && log.date > end) return false
    return matchesQuery(log, query)
  })
  return sortLogs(filtered)
}
