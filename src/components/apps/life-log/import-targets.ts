/**
 * 导入目标适配器：`onenav-import/v1` 解析出来的记录，由这里路由到各自的库。
 *
 * 为什么不是 if/else 分支（设计见 docs/unified-ledger-design.md §4.3）：
 *  - `ledgerTarget` 与 `calendarTarget` 是两个库、两条同步通道，一方失败完全不牵连另一方；
 *  - 未来加新目标（收藏、股票…）只要再实现一个 `ImportTarget`，信封与校验器不动。
 *
 * 本模块只做本地写入，同步由各自链路自己驱动：
 *  - 账本侧写 `onenav-bookkeeping` → `scheduleBookkeepingSync()`
 *  - 日历侧走 `calendar-store.putEvent()` → `syncCalendarNow()`
 */
import {
  type BookkeepingRecord,
  type LedgerPhotoRef,
  type OrderItem,
  type OrderRecord,
  type PriceRecord,
  type TxRecord,
  putRecords,
} from '@/lib/bookkeeping-store'
import { getBookkeepingDb, BK_PREFIX, BK_END } from '@/lib/bookkeeping-db'
import { scheduleBookkeepingSync } from '@/lib/bookkeeping-sync'
import { loadFridgeState, saveFridgeState } from '@/lib/fridge-db'
import { mergeImport, type MergeMode } from '@/lib/fridge-import'
import { loadEventsByDate, putEvent } from '@/lib/calendar-store'
import { syncCalendarNow } from '@/lib/calendar-sync'
import { eventFingerprint, normalizeImportedEvent } from '../calendar/format'
import { orderToDoc, writeOrder } from '../dish-order/store'
import type { DishOrder } from '../dish-order/format'
import { hash64 } from './hash'
import {
  KIND_DESTINATION,
  KIND_LABELS,
  type EventRecordImport,
  type ImportKind,
  type ImportRecord,
} from './import-envelope'

// ───────────────────────────────────────────────────────────
// 幂等指纹
// ───────────────────────────────────────────────────────────

export { hash64 } from './hash'

function sanitizeId(s: string): string {
  return (s || '').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80)
}

/** 参与指纹的稳定内容：排除附件与展示用字段，只留业务事实 */
function canonicalOf(rec: ImportRecord): string {
  const { photos: _photos, ...rest } = rec
  return JSON.stringify(rest)
}

/**
 * 记录 → 文档 id 里的幂等段。
 *  - 有 `clientId` 就直接用它（同一信封重复导入、或多条投影共享一个外部 id）；
 *  - 否则按内容指纹（同一条事实重复导入不会产生第二条）。
 */
export function identityOf(rec: ImportRecord): string {
  if (rec.clientId && rec.clientId.trim()) return `imp-c-${sanitizeId(rec.clientId)}`
  return `imp-${hash64(canonicalOf(rec)).slice(0, 12)}`
}

// ───────────────────────────────────────────────────────────
// 预览
// ───────────────────────────────────────────────────────────

export interface ImportPreviewItem {
  key: string
  kind: ImportKind
  target: 'ledger' | 'calendar'
  /** 给用户看的一行字：日期 + 摘要 */
  label: string
  /** 预览里默认勾选 */
  checked: boolean
  /** 同一张票的多条投影用同一个 eventId，预览里折叠 */
  eventId?: string
}

function money(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—'
  return `¥${Math.round(n * 100) / 100}`
}

/** 一条记录的人话摘要（同时用于预览与导入结果） */
export function describeRecord(rec: ImportRecord): string {
  const head = `${rec.date} ${KIND_LABELS[rec.kind]}·${KIND_DESTINATION[rec.kind]}`
  switch (rec.kind) {
    case 'expense':
      return `${head} ${rec.direction === 'income' ? '+' : '-'}${money(rec.amount)} ${rec.category}${rec.product ? ` · ${rec.product}` : ''}`
    case 'meal':
      return `${head} ${rec.restaurant ?? rec.meal ?? '就餐'} · ${rec.items.length} 道 · ${money(rec.total)}`
    case 'price': {
      const name = rec.product ?? rec.name ?? ''
      if (rec.priceKind === 'item') return `${head} ${name} ${money(rec.unitPrice)}${rec.unit ? `/${rec.unit}` : ''}`
      if (rec.priceKind === 'combo') return `${head} 套餐 ${name} ${money(rec.unitPrice)}`
      return `${head} 代金券 ${name} ${money(rec.cost)} 抵 ${money(rec.faceValue)}`
    }
    case 'shopping':
      return `${head} ${rec.platform ?? rec.shop ?? '采购'} ${money(rec.amount)} · ${rec.items.length} 项`
    case 'pantry':
      return `${head} ${rec.items.length} 项食材（${rec.merge === 'overwrite' ? '重复覆盖' : '重复跳过'}）`
    case 'event':
      return `${head} ${rec.title}${rec.allDay ? '（全天）' : rec.startTime ? ` ${rec.startTime}` : ''}`
  }
}

/** 逐条生成预览项（顺序与记录一致，勾选状态由页面持有） */
export function previewImport(records: ImportRecord[]): ImportPreviewItem[] {
  return records.map((rec) => {
    const item: ImportPreviewItem = {
      key: identityOf(rec),
      kind: rec.kind,
      target: rec.kind === 'event' ? 'calendar' : 'ledger',
      label: describeRecord(rec),
      checked: true,
    }
    if (rec.eventId) item.eventId = rec.eventId
    return item
  })
}

/** 预览分组报数（按 kind，数量与实际提交同源） */
export function groupPreview(items: ImportPreviewItem[]): { kind: ImportKind; count: number; target: 'ledger' | 'calendar' }[] {
  const order: ImportKind[] = ['expense', 'meal', 'price', 'shopping', 'pantry', 'event']
  const counts = new Map<ImportKind, number>()
  for (const it of items) counts.set(it.kind, (counts.get(it.kind) ?? 0) + 1)
  return order
    .filter((k) => counts.has(k))
    .map((k) => ({ kind: k, count: counts.get(k)!, target: k === 'event' ? 'calendar' : 'ledger' }))
}

// ───────────────────────────────────────────────────────────
// 目标适配器
// ───────────────────────────────────────────────────────────

export interface CommitResult {
  added: number
  skipped: number
  failed: number
  errors: string[]
}

export interface CommitOptions {
  /** 附件已落盘的引用：attachment ref → 照片元信息 */
  photos?: Record<string, LedgerPhotoRef[]>
  /** 食材入库遇到同名同间室：skip / overwrite */
  mergeMode?: MergeMode
}

export interface ImportTarget {
  readonly id: 'ledger' | 'calendar'
  readonly kinds: ImportKind[]
  commit(records: ImportRecord[], opts?: CommitOptions): Promise<CommitResult>
}

function photosOf(rec: ImportRecord, opts?: CommitOptions): LedgerPhotoRef[] | undefined {
  const refs = rec.photos ?? []
  const out: LedgerPhotoRef[] = []
  for (const ref of refs) for (const p of opts?.photos?.[ref] ?? []) out.push(p)
  return out.length ? out : undefined
}

function baseFields(rec: ImportRecord, id: string, opts?: CommitOptions) {
  return {
    id,
    date: rec.date,
    createdAt: Date.now(),
    source: 'import',
    ...(rec.clientId ? { clientId: rec.clientId } : {}),
    ...(rec.note ? { note: rec.note } : {}),
    ...(photosOf(rec, opts) ? { photos: photosOf(rec, opts) } : {}),
  }
}

function toTx(rec: Extract<ImportRecord, { kind: 'expense' }>, id: string, opts?: CommitOptions): TxRecord {
  return {
    ...baseFields(rec, id, opts),
    type: 'tx',
    direction: rec.direction,
    amount: rec.amount,
    category: rec.category,
    ...(rec.product ? { product: rec.product } : {}),
    ...(rec.quantity ? { quantity: rec.quantity } : {}),
    ...(rec.unit ? { unit: rec.unit } : {}),
    ...(rec.unitPrice !== undefined ? { unitPrice: rec.unitPrice } : {}),
  }
}

function toDish(rec: Extract<ImportRecord, { kind: 'meal' }>, id: string): DishOrder {
  const order: DishOrder = {
    id,
    date: rec.date,
    items: rec.items,
    total: rec.total,
    createdAt: Date.now(),
    source: 'import',
  }
  if (rec.restaurant) order.restaurant = rec.restaurant
  if (rec.meal) order.meal = rec.meal
  if (rec.people) order.people = rec.people
  if (rec.note) order.note = rec.note
  return order
}

function toPrice(rec: Extract<ImportRecord, { kind: 'price' }>, id: string, opts?: CommitOptions): PriceRecord {
  const base = { ...baseFields(rec, id, opts), type: 'price' as const }
  if (rec.priceKind === 'item') {
    return {
      ...base,
      kind: 'item',
      product: rec.product ?? '',
      unit: rec.unit ?? '',
      unitPrice: rec.unitPrice ?? 0,
      ...(rec.quantity ? { quantity: rec.quantity } : {}),
    }
  }
  if (rec.priceKind === 'combo') {
    return {
      ...base,
      kind: 'combo',
      name: rec.name ?? rec.product ?? '',
      unitPrice: rec.unitPrice ?? 0,
      items: rec.comboItems ?? [],
    }
  }
  return {
    ...base,
    kind: 'voucher',
    name: rec.name ?? rec.product ?? '',
    cost: rec.cost ?? 0,
    faceValue: rec.faceValue ?? 0,
  }
}

function toOrder(rec: Extract<ImportRecord, { kind: 'shopping' }>, id: string, opts?: CommitOptions): OrderRecord {
  return {
    ...baseFields(rec, id, opts),
    type: 'order',
    platform: rec.platform ?? 'other',
    orderId: rec.orderId ?? id,
    amount: rec.amount,
    category: rec.category ?? '购物',
    ...(rec.shop ? { shop: rec.shop } : {}),
    items: rec.items as OrderItem[],
  }
}

/**
 * 账本目标：`expense / meal / price / shopping` 各写一份独立文档，
 * `pantry` 是对单文档 `bk:fridge-state` 的 patch（沿用 `fridge-import` 的合并函数）。
 */
export const ledgerTarget: ImportTarget = {
  id: 'ledger',
  kinds: ['expense', 'meal', 'price', 'shopping', 'pantry'],

  async commit(records, opts) {
    const ledgerRecords = records.filter((r) => r.kind !== 'event')
    const pantryRecords = ledgerRecords.filter((r) => r.kind === 'pantry') as Extract<ImportRecord, { kind: 'pantry' }>[]
    const docRecords = ledgerRecords.filter((r) => r.kind !== 'pantry')

    const result: CommitResult = { added: 0, skipped: 0, failed: 0, errors: [] }
    const fail = (msg: string) => {
      result.failed++
      if (result.errors.length < 5) result.errors.push(msg)
    }

    // ── 普通文档：先查已有 id，避免重复写
    const db = await getBookkeepingDb()
    const existing = new Set<string>(
      ((await db.allDocs({ startkey: BK_PREFIX, endkey: BK_END })).rows ?? []).map((r: any) => String(r.id)),
    )

    const bkRecords: BookkeepingRecord[] = []
    const dishDocs: Record<string, unknown>[] = []
    const dishOrders: DishOrder[] = []
    const planned = new Set<string>()

    for (const rec of docRecords) {
      const id = identityOf(rec)
      if (rec.kind === 'expense') {
        const docId = `bk:tx:${id}`
        if (existing.has(docId) || planned.has(docId)) {
          result.skipped++
          continue
        }
        planned.add(docId)
        bkRecords.push(toTx(rec, id, opts))
      } else if (rec.kind === 'price') {
        const docId = `bk:price:${id}`
        if (existing.has(docId) || planned.has(docId)) {
          result.skipped++
          continue
        }
        planned.add(docId)
        bkRecords.push(toPrice(rec, id, opts))
      } else if (rec.kind === 'shopping') {
        const docId = `bk:order:${id}`
        if (existing.has(docId) || planned.has(docId)) {
          result.skipped++
          continue
        }
        planned.add(docId)
        bkRecords.push(toOrder(rec, id, opts))
      } else {
        // meal → 点菜文档（结构与 store 单条写入完全一致）
        const docId = `bk:dish:${id}`
        if (existing.has(docId) || planned.has(docId)) {
          result.skipped++
          continue
        }
        planned.add(docId)
        const order = toDish(rec, id)
        dishOrders.push(order)
        dishDocs.push(orderToDoc(order))
      }
    }

    if (bkRecords.length) {
      try {
        await putRecords(bkRecords)
        result.added += bkRecords.length
      } catch (e) {
        // 整批失败时逐条重试，把坏的那条定位出来（批量写一条坏会全灭）
        for (const record of bkRecords) {
          try {
            await putRecords([record])
            result.added++
          } catch (err) {
            fail(`${record.type}/${record.id}：${err instanceof Error ? err.message : String(err)}`)
          }
        }
        void e
      }
    }

    for (const order of dishOrders) {
      try {
        await writeOrder(order)
        result.added++
      } catch (err) {
        fail(`dish/${order.id}：${err instanceof Error ? err.message : String(err)}`)
      }
    }

    // ── 食材入库：patch 单文档（不新增文档）
    if (pantryRecords.length) {
      try {
        let state = await loadFridgeState()
        let added = 0
        let updated = 0
        let skipped = 0
        for (const rec of pantryRecords) {
          const merged = mergeImport(
            state,
            { items: rec.items, orders: [] },
            opts?.mergeMode ?? rec.merge ?? 'skip',
          )
          state = merged.state
          added += merged.added
          updated += merged.updated
          skipped += merged.skipped
        }
        if (added || updated) {
          await saveFridgeState(state)
          result.added += added + updated
        }
        result.skipped += skipped
      } catch (e) {
        fail(`食材入库：${e instanceof Error ? e.message : String(e)}`)
      }
    }

    if (result.added > 0) scheduleBookkeepingSync()
    return result
  },
}

/**
 * 日历目标：只走 `calendar-store.putEvent()`，不碰账本库。
 * 去重沿用日历自己的 `eventFingerprint()`（日期+标题+起时+正文），
 * 归一化也复用 `normalizeImportedEvent()`，不写第二套。
 */
export const calendarTarget: ImportTarget = {
  id: 'calendar',
  kinds: ['event'],

  async commit(records) {
    const result: CommitResult = { added: 0, skipped: 0, failed: 0, errors: [] }
    const events = records.filter((r) => r.kind === 'event') as EventRecordImport[]
    if (!events.length) return result

    // 先按日期分组读一次现有事件，指纹集合用于去重
    const byDate = new Map<string, Set<string>>()
    for (const rec of events) {
      if (byDate.has(rec.date)) continue
      const existing = await loadEventsByDate(rec.date).catch(() => [])
      byDate.set(rec.date, new Set(existing.map((e) => eventFingerprint(e))))
    }

    for (const rec of events) {
      const normalized = normalizeImportedEvent(rec)
      if (!normalized.ok) {
        result.failed++
        if (result.errors.length < 5) result.errors.push(`${rec.date} ${rec.title}：${normalized.error}`)
        continue
      }
      const fp = eventFingerprint(normalized.event)
      const seen = byDate.get(normalized.event.date) ?? new Set<string>()
      if (seen.has(fp)) {
        result.skipped++
        continue
      }
      try {
        await putEvent(normalized.event)
        seen.add(fp)
        byDate.set(normalized.event.date, seen)
        result.added++
      } catch (e) {
        result.failed++
        if (result.errors.length < 5) {
          result.errors.push(`${rec.date} ${rec.title}：${e instanceof Error ? e.message : String(e)}`)
        }
      }
    }

    if (result.added > 0) void syncCalendarNow().catch(() => undefined)
    return result
  },
}

export const IMPORT_TARGETS: ImportTarget[] = [ledgerTarget, calendarTarget]

/**
 * 按目标分派提交：两个库互不影响，各自返回自己的"新增 / 跳过 / 失败"。
 */
export async function commitImport(
  records: ImportRecord[],
  opts: CommitOptions = {},
): Promise<Record<'ledger' | 'calendar', CommitResult>> {
  const out: Record<'ledger' | 'calendar', CommitResult> = {
    ledger: { added: 0, skipped: 0, failed: 0, errors: [] },
    calendar: { added: 0, skipped: 0, failed: 0, errors: [] },
  }
  for (const target of IMPORT_TARGETS) {
    const mine = records.filter((r) => target.kinds.includes(r.kind))
    if (!mine.length) continue
    try {
      out[target.id] = await target.commit(mine, opts)
    } catch (e) {
      out[target.id] = {
        added: 0,
        skipped: 0,
        failed: mine.length,
        errors: [`${target.id} 目标整体失败：${e instanceof Error ? e.message : String(e)}`],
      }
    }
  }
  return out
}
