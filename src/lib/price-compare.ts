/**
 * 比价（productKey 维度的价格横比）。
 *
 * 数据来源只有统一账本库里的三类文档，不建外键、不物化：
 *  - `price`（kind=item / combo）：一条报价一个点（代金券不比价）；
 *  - `order` 的 `items[]`：采购单里每行的单价；
 *  - `tx` 的 `product + unitPrice`：直接记的"这东西多少钱"。
 *
 * 关联键是 `productKeyOf(name)`（设计稿 §2.4：去空白、全半角归一、小写），
 * 所以商品主数据（`bk:product:*`）缺失也能正常工作。
 *
 * 排序口径：`date` 降序 → `time` 降序 → `refId` 降序；`latest / lowest / highest`
 * 都从同一个点集里取，保证「最新价」与「历史最低」不会来自不同的过滤条件。
 */
import {
  platformLabelOf,
  type BookkeepingRecord,
  type OrderRecord,
  type PriceRecord,
  type TxRecord,
} from './bookkeeping-store'

/** 商品名归一：NFKC（全角字母数字→半角）→ 中文括号转 ASCII → 去掉全部空白 → 小写 */
export function normalizeProductName(raw: string): string {
  return raw
    .normalize('NFKC')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/[\s\u3000]+/g, '')
    .toLowerCase()
}

/** 商品弱关联键（与设计稿 §2.4 一致：只按名字归一，不含单位） */
export function productKeyOf(name: string): string {
  return normalizeProductName(name)
}

export interface PricePoint {
  /** `<refType>:<refId>`，同一来源同一商品只出一个点 */
  key: string
  refType: 'price' | 'order' | 'tx'
  refId: string
  /** 展示名：保留原始写法（取到的那一份） */
  name: string
  unitPrice: number
  unit?: string
  date: string
  time?: string
  /** 来源标签：京东 / 淘宝 / 盒马 / 比价记录 / 记账 */
  source: string
}

export interface ProductCompare {
  productKey: string
  /** 展示名：最新那条的写法 */
  name: string
  /** 最新那条的单位（单位不一致时见 `mixedUnit`） */
  unit?: string
  /** 同一商品出现过多种单位（盒 / 瓶），此时价格不可直接横比 */
  mixedUnit: boolean
  points: PricePoint[]
  latest: PricePoint
  lowest: PricePoint
  highest: PricePoint
  count: number
  /** 最近出现过的来源（去重，最多 3 个，最新在前） */
  sources: string[]
}

function timeKey(p: PricePoint): string {
  return p.time ?? ''
}

/** date desc → time desc → key desc */
export function comparePointDesc(a: PricePoint, b: PricePoint): number {
  if (a.date !== b.date) return a.date < b.date ? 1 : -1
  const ta = timeKey(a)
  const tb = timeKey(b)
  if (ta !== tb) return ta < tb ? 1 : -1
  if (a.key !== b.key) return a.key < b.key ? 1 : -1
  return 0
}

function num(v: unknown): number | null {
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) && n > 0 ? n : null
}

function text(v: unknown): string {
  return typeof v === 'string' ? v.trim() : ''
}

/** 把一条 `price` 文档拆成一个点（代金券 / 认不出名字的跳过） */
function pointsOfPrice(r: PriceRecord): PricePoint[] {
  if (r.kind === 'voucher') return []
  const name = text(r.kind === 'item' ? r.product : r.name)
  const unitPrice = num(r.unitPrice)
  if (!name || unitPrice === null) return []
  return [
    {
      key: `price:${r.id}`,
      refType: 'price',
      refId: r.id,
      name,
      unitPrice,
      unit: r.kind === 'item' ? text(r.unit) || undefined : undefined,
      date: r.date,
      time: r.time,
      source: text(r.source) || '比价记录',
    },
  ]
}

/** 采购单：每行一个点，按 name 去重（同一张单里同名行只算一次） */
function pointsOfOrder(r: OrderRecord): PricePoint[] {
  const out: PricePoint[] = []
  const seen = new Set<string>()
  const source = text(r.shop) || platformLabelOf(text(r.platform) || '采购单')
  for (const item of r.items ?? []) {
    const name = text(item?.name)
    const unitPrice = num(item?.price)
    if (!name || unitPrice === null) {
      // 没有行单价时退化到订单级 product/unitPrice（导入单常只给总价）
      continue
    }
    const key = productKeyOf(name)
    if (seen.has(key)) continue
    seen.add(key)
    out.push({
      key: `order:${r.id}:${key}`,
      refType: 'order',
      refId: r.id,
      name,
      unitPrice,
      date: r.date,
      source,
    })
  }
  // 订单级别也带了 product + unitPrice 时补一个点（有的导入只填这两个字段）
  const flatName = text(r.product)
  const flatPrice = num(r.unitPrice)
  if (flatName && flatPrice !== null && !seen.has(productKeyOf(flatName))) {
    out.push({
      key: `order:${r.id}`,
      refType: 'order',
      refId: r.id,
      name: flatName,
      unitPrice: flatPrice,
      unit: text(r.unit) || undefined,
      date: r.date,
      source,
    })
  }
  return out
}

/** 直接记的流水：有 product + unitPrice 才算一个价格点 */
function pointsOfTx(r: TxRecord): PricePoint[] {
  const name = text(r.product)
  const unitPrice = num(r.unitPrice)
  if (!name || unitPrice === null) return []
  return [
    {
      key: `tx:${r.id}`,
      refType: 'tx',
      refId: r.id,
      name,
      unitPrice,
      unit: text(r.unit) || undefined,
      date: r.date,
      source: text(r.platform) ? platformLabelOf(text(r.platform)) : '记账',
    },
  ]
}

/** 从账本记录里抽出全部价格点（顺序不保证） */
export function collectPricePoints(records: BookkeepingRecord[]): PricePoint[] {
  const out: PricePoint[] = []
  for (const r of records) {
    if (r.type === 'price') out.push(...pointsOfPrice(r))
    else if (r.type === 'order') out.push(...pointsOfOrder(r))
    else if (r.type === 'tx') out.push(...pointsOfTx(r))
  }
  return out
}

export interface BuildCompareOptions {
  /** 最多返回多少个商品（按最近出现时间排） */
  limit?: number
  /** 只要这个日期之后的点（YYYY-MM-DD，含当天） */
  since?: string
}

/**
 * 按商品聚合比价。
 *
 * 返回按「最新一条价格的日期」降序排列的商品数组；没有价格记录的记录类型
 * 不会产生任何商品行。
 */
export function buildPriceCompare(
  records: BookkeepingRecord[],
  opts: BuildCompareOptions = {},
): ProductCompare[] {
  const limit = opts.limit && opts.limit > 0 ? opts.limit : 200
  const since = opts.since
  const groups = new Map<string, PricePoint[]>()

  for (const point of collectPricePoints(records)) {
    if (since && point.date < since) continue
    const key = productKeyOf(point.name)
    if (!key) continue
    const bucket = groups.get(key)
    if (bucket) bucket.push(point)
    else groups.set(key, [point])
  }

  const rows: ProductCompare[] = []
  for (const [productKey, points] of groups) {
    points.sort(comparePointDesc)
    const latest = points[0]
    const units = new Set(points.map((p) => p.unit ?? '').filter(Boolean))
    const sources: string[] = []
    for (const p of points) {
      if (p.source && !sources.includes(p.source)) sources.push(p.source)
      if (sources.length >= 3) break
    }
    let lowest = points[0]
    let highest = points[0]
    for (const p of points) {
      if (p.unitPrice < lowest.unitPrice) lowest = p
      if (p.unitPrice > highest.unitPrice) highest = p
    }
    rows.push({
      productKey,
      name: latest.name,
      unit: latest.unit,
      mixedUnit: units.size > 1,
      points,
      latest,
      lowest,
      highest,
      count: points.length,
      sources,
    })
  }

  rows.sort((a, b) => comparePointDesc(a.latest, b.latest))
  return rows.slice(0, limit)
}
