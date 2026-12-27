/**
 * 关注股票的统计（纯函数）：涨跌汇总、分币种持仓盈亏、分组统计、排序。
 *
 * 为什么按币种拆：A 股记人民币、港股记港元、美股记美元，直接相加是错的，
 * 所以「总盈亏」按币种给出几行，而不是一个跨币种的数。
 */
import type { Currency, StockEntry } from './stocks-model'
import { MARKET_CURRENCY, MARKET_LABELS } from './stocks-model'
import type { Quote } from './stocks-quotes'

export interface QuoteSummary {
  total: number
  up: number
  down: number
  flat: number
  /** 没取到行情的条数 */
  missing: number
  /** 有行情的条目的平均涨跌幅（%），全缺为 null */
  avgPct: number | null
}

export function summarize(items: StockEntry[], quotes: Record<string, Quote>): QuoteSummary {
  let up = 0
  let down = 0
  let flat = 0
  let missing = 0
  let sum = 0
  let counted = 0

  for (const item of items) {
    const pct = quotes[item.secid]?.pct
    if (pct === null || pct === undefined || !Number.isFinite(pct)) {
      missing += 1
      continue
    }
    counted += 1
    sum += pct
    if (pct > 0) up += 1
    else if (pct < 0) down += 1
    else flat += 1
  }

  return {
    total: items.length,
    up,
    down,
    flat,
    missing,
    avgPct: counted > 0 ? sum / counted : null,
  }
}

export interface CurrencyPnl {
  currency: Currency
  /** 参与计算的条数 */
  count: number
  marketValue: number
  costValue: number
  /** 浮动盈亏（市值 − 成本） */
  pnl: number
  /** 浮动盈亏率（%），成本为 0 时 null */
  pnlPct: number | null
  /** 当日盈亏（涨跌额 × 持仓） */
  todayPnl: number
}

/** 只统计「同时填了成本价与持仓数量」且拿到行情的条目 */
export function portfolioByCurrency(items: StockEntry[], quotes: Record<string, Quote>): CurrencyPnl[] {
  const buckets = new Map<Currency, CurrencyPnl>()

  for (const item of items) {
    const cost = item.cost
    const shares = item.shares
    const price = quotes[item.secid]?.price
    if (!cost || !shares || cost <= 0 || shares <= 0) continue
    if (price === null || price === undefined || !Number.isFinite(price)) continue

    const currency = MARKET_CURRENCY[item.market]
    const bucket = buckets.get(currency) ?? {
      currency,
      count: 0,
      marketValue: 0,
      costValue: 0,
      pnl: 0,
      pnlPct: null,
      todayPnl: 0,
    }
    bucket.count += 1
    bucket.marketValue += price * shares
    bucket.costValue += cost * shares
    bucket.todayPnl += (quotes[item.secid]?.diff ?? 0) * shares
    buckets.set(currency, bucket)
  }

  const out = Array.from(buckets.values()).map((b) => ({
    ...b,
    pnl: b.marketValue - b.costValue,
    pnlPct: b.costValue > 0 ? ((b.marketValue - b.costValue) / b.costValue) * 100 : null,
  }))
  const order: Currency[] = ['CNY', 'HKD', 'USD']
  return out.sort((a, b) => order.indexOf(a.currency) - order.indexOf(b.currency))
}

export interface GroupStat {
  group: string
  count: number
  up: number
  down: number
  avgPct: number | null
}

export const UNGROUPED = '未分组'

export function groupStats(items: StockEntry[], quotes: Record<string, Quote>): GroupStat[] {
  const map = new Map<string, { count: number; up: number; down: number; sum: number; counted: number }>()

  for (const item of items) {
    const key = item.group?.trim() || UNGROUPED
    const bucket = map.get(key) ?? { count: 0, up: 0, down: 0, sum: 0, counted: 0 }
    bucket.count += 1
    const pct = quotes[item.secid]?.pct
    if (pct !== null && pct !== undefined && Number.isFinite(pct)) {
      bucket.sum += pct
      bucket.counted += 1
      if (pct > 0) bucket.up += 1
      else if (pct < 0) bucket.down += 1
    }
    map.set(key, bucket)
  }

  return Array.from(map.entries())
    .map(([group, b]) => ({
      group,
      count: b.count,
      up: b.up,
      down: b.down,
      avgPct: b.counted > 0 ? b.sum / b.counted : null,
    }))
    .sort((a, b) => b.count - a.count || a.group.localeCompare(b.group, 'zh-Hans-CN'))
}

export function groupNames(items: StockEntry[]): string[] {
  const set = new Set<string>()
  for (const item of items) {
    const g = item.group?.trim()
    if (g) set.add(g)
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'))
}

export type StockSort = 'custom' | 'pct' | 'name'

export function sortEntries(items: StockEntry[], quotes: Record<string, Quote>, by: StockSort): StockEntry[] {
  if (by === 'custom') return items
  const copy = [...items]
  if (by === 'name') {
    return copy.sort((a, b) => (a.name || a.code).localeCompare(b.name || b.code, 'zh-Hans-CN'))
  }
  return copy.sort((a, b) => {
    const pa = quotes[a.secid]?.pct
    const pb = quotes[b.secid]?.pct
    const va = pa === null || pa === undefined || !Number.isFinite(pa) ? -Infinity : pa
    const vb = pb === null || pb === undefined || !Number.isFinite(pb) ? -Infinity : pb
    return vb - va
  })
}

/** 表格/图表里显示代码用的「市场 + 代码」 */
export function symbolOf(item: Pick<StockEntry, 'market' | 'code'>): string {
  return `${MARKET_LABELS[item.market]} ${item.code}`
}
