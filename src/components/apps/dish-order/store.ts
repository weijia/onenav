/**
 * 点菜助手存储层：记录存统一账本库 `onenav-bookkeeping`（一条记录一个文档）。
 *
 * 布局：
 *   `bk:dish:<id>`   一条点菜记录一个文档，不再按月分片到数据组的 `/orders/YYYY/MM/*.json`
 *
 * 为什么并库：点菜记录和记账的 `tx`、冰箱的 `orders` 是同一批生活事实，放一个库里才能
 * 在一个页面上拼出统一时间线；PouchDB 的冲突按文档走，一条记录一次覆盖写不会互相污染。
 * 同步由账本链路（`zen-fs-pouch-sync` + `bk:` 前缀）自动驱动，这里不再持数据组句柄、
 * 也不再手动 flush。
 *
 * 旧数据（`/orders/YYYY/MM/*.json`）由 `migrate.ts` 一次性导入，旧组只读。
 */
import { getBookkeepingDb } from '@/lib/bookkeeping-db'
import type { DishOrder } from './format'
import { sanitizeKey } from './format'

/** 点菜文档 id 前缀（`bk:` 家族里的 dish 段） */
export const DISH_PREFIX = 'bk:dish:'
export const DISH_END = `${DISH_PREFIX}\uffff`

/** 记录 id → 文档 `_id`（`sanitizeKey` 与旧文件名同口径，迁移时可反解） */
export function dishDocId(id: string): string {
  return `${DISH_PREFIX}${sanitizeKey(id)}`
}

function isOrderDoc(doc: any): boolean {
  return (
    !!doc &&
    typeof doc._id === 'string' &&
    doc._id.startsWith(DISH_PREFIX) &&
    doc.type === 'dish' &&
    typeof doc.date === 'string' &&
    Array.isArray(doc.items)
  )
}

function docToOrder(doc: any): DishOrder {
  const order: DishOrder = {
    id: String(doc._id).slice(DISH_PREFIX.length),
    date: doc.date,
    items: doc.items,
    total: typeof doc.total === 'number' ? doc.total : null,
    createdAt: typeof doc.createdAt === 'number' ? doc.createdAt : Date.now(),
    source: doc.source,
  }
  if (typeof doc.restaurant === 'string' && doc.restaurant) order.restaurant = doc.restaurant
  if (typeof doc.meal === 'string' && doc.meal) order.meal = doc.meal
  if (typeof doc.people === 'number' && doc.people > 0) order.people = doc.people
  if (typeof doc.note === 'string' && doc.note) order.note = doc.note
  return order
}

/** 记录 → 账本文档（`bk:dish:<id>` + 统一信封）；导入/迁移与单条写入共用同一个构造 */
export function orderToDoc(order: DishOrder): Record<string, unknown> {
  const doc: Record<string, unknown> = {
    _id: dishDocId(order.id),
    type: 'dish',
    date: order.date,
    createdAt: order.createdAt,
    updatedAt: Date.now(),
    items: order.items,
    total: order.total,
    source: order.source ?? 'import',
  }
  if (order.restaurant) doc.restaurant = order.restaurant
  if (order.meal) doc.meal = order.meal
  if (order.people) doc.people = order.people
  if (order.note) doc.note = order.note
  return doc
}

/**
 * 点菜记录是否可用。
 *
 * 记录现在存在本地 PouchDB 里，离线、未配后端时都能读写 —— 所以恒为 true；
 * 保留这个名字是给页面做「写操作是否禁用」的统一开关（与记账页同一表达）。
 */
export function isDishGroupReady(): boolean {
  return true
}

/**
 * 读取点菜记录；`month` 传 `YYYY-MM` 时只读该月，不传读全部。
 * 排序：日期倒序，同日按 id 倒序（与旧实现一致）。
 */
export async function readOrders(month?: string): Promise<DishOrder[]> {
  const db = await getBookkeepingDb()
  const res = await db.allDocs({ startkey: DISH_PREFIX, endkey: DISH_END, include_docs: true })
  const filterMonth = month && /^\d{4}-\d{2}$/.test(month) ? month : undefined
  const out: DishOrder[] = []
  for (const row of res?.rows ?? []) {
    const doc = row?.doc
    if (!isOrderDoc(doc)) continue
    if (filterMonth && !String(doc.date).startsWith(filterMonth)) continue
    out.push(docToOrder(doc))
  }
  out.sort((a, b) => (b.date || '').localeCompare(a.date || '') || String(b.id).localeCompare(String(a.id)))
  return out
}

/** 已有记录的月份列表（`YYYY-MM`），倒序；无记录返回空 */
export async function listMonths(): Promise<string[]> {
  const rows = await readOrders()
  const months = new Set<string>()
  for (const order of rows) {
    if (/^\d{4}-\d{2}/.test(order.date)) months.add(order.date.slice(0, 7))
  }
  return [...months].sort((a, b) => b.localeCompare(a))
}

/** 写入（或覆盖）单条记录；`_rev` 变化交给同步链路处理 */
export async function writeOrder(order: DishOrder): Promise<void> {
  const db = await getBookkeepingDb()
  const doc = orderToDoc(order)
  const existing = await db.get(doc._id as string).catch(() => null)
  if (existing?._rev) doc._rev = existing._rev
  await db.put(doc)
}

/** 批量写入；`overwrite=false` 时跳过已存在的 id */
export async function writeOrders(
  orders: DishOrder[],
  overwrite = false,
): Promise<{ written: number; skipped: number }> {
  const existing = new Set((await readOrders()).map((o) => o.id))
  let written = 0
  let skipped = 0
  for (const order of orders) {
    if (existing.has(order.id) && !overwrite) {
      skipped++
      continue
    }
    await writeOrder(order)
    existing.add(order.id)
    written++
  }
  return { written, skipped }
}

/** 删除单条记录（PouchDB 真删，留下墓碑让远端也删掉） */
export async function deleteOrder(order: DishOrder): Promise<void> {
  const db = await getBookkeepingDb()
  const doc = await db.get(dishDocId(order.id)).catch(() => null)
  if (!doc?._rev) return
  await db.remove({ _id: doc._id, _rev: doc._rev })
}

/** 所有记录 id（导入去重、迁移幂等用） */
export async function listOrderIds(): Promise<Set<string>> {
  return new Set((await readOrders()).map((o) => o.id))
}

export { sanitizeKey }
