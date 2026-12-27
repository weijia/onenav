/**
 * 行情抓取与解析（纯函数 + 一个 fetch 封装；无 React）。
 *
 * 数据源：东方财富公开行情接口 `push2.eastmoney.com/api/qt/ulist.np/get`。
 *  - 该接口对任意 Origin 回 `Access-Control-Allow-Origin: *`，静态页可直连，**不需要**自建转发；
 *  - 一次可查多只（用 `secids=1.600519,0.000001`），本模块按 40 个一批切分；
 *  - 返回里的 `f13`（市场号）+ `f12`（代码）拼起来正好是请求用的 secid，据此一一对应；
 *  - 停牌/无数据的字段是字符串 `"-"`，统一转成 null，页面显示「—」。
 *
 * 行情只缓存到本机 localStorage（`stocks-quotes.ts` 的 UI 侧调用），**不写同步组**，
 * 避免盘中每 30 秒刷新把同步仓库刷成几百个提交。
 */
import type { StockEntry } from './stocks-model'
import { marketOfSecid, secidCandidates } from './stocks-model'
import { fetchTencentQuotes } from './stocks-tencent'

export interface Quote {
  /** `${f13}.${f12}`，与请求 secid 一一对应 */
  id: string
  code: string
  name: string
  price: number | null
  /** 涨跌幅（%） */
  pct: number | null
  /** 涨跌额（原币） */
  diff: number | null
  open: number | null
  high: number | null
  low: number | null
  prevClose: number | null
  /** 成交量（手） */
  volume: number | null
  /** 成交额（原币） */
  amount: number | null
  /** 行情时间（unix 秒，来自 f124） */
  at: number | null
}

export const QUOTE_ENDPOINT = 'https://push2.eastmoney.com/api/qt/ulist.np/get'

const QUOTE_FIELDS = 'f2,f3,f4,f5,f6,f12,f13,f14,f15,f16,f17,f18,f124'
/** 单次请求的 secid 上限（URL 长度与接口稳定性的折中） */
const MAX_PER_REQUEST = 40
const DEFAULT_TIMEOUT_MS = 12_000

function toNum(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'string') {
    const s = v.trim()
    if (!s || s === '-' || s === '--') return null
    const n = Number(s.replace(/,/g, ''))
    return Number.isFinite(n) ? n : null
  }
  return null
}

export function buildQuoteUrl(secids: string[], endpoint: string = QUOTE_ENDPOINT, now: number = Date.now()): string {
  const base = endpoint.includes('?') ? endpoint : `${endpoint}?`
  const params = new URLSearchParams({
    fltt: '2',
    fields: QUOTE_FIELDS,
    secids: secids.join(','),
    _: String(now),
  })
  return `${base}${params.toString()}`
}

/** 解析接口响应；兼容带 `cb(...)` 的 JSONP 包装与裸 JSON，坏数据一律跳过 */
export function parseQuoteResponse(text: string): Quote[] {
  const raw = String(text ?? '').trim()
  if (!raw) return []
  const body = raw.startsWith('{') || raw.startsWith('[') ? raw : stripJsonp(raw)
  let payload: any
  try {
    payload = JSON.parse(body)
  } catch {
    return []
  }
  const diff = payload?.data?.diff
  if (!Array.isArray(diff)) return []
  const quotes: Quote[] = []
  for (const row of diff) {
    if (!row || typeof row !== 'object') continue
    const code = String(row.f12 ?? '').trim()
    const marketId = toNum(row.f13)
    if (!code || marketId === null) continue
    quotes.push({
      id: `${marketId}.${code}`,
      code,
      name: String(row.f14 ?? '').trim(),
      price: toNum(row.f2),
      pct: toNum(row.f3),
      diff: toNum(row.f4),
      volume: toNum(row.f5),
      amount: toNum(row.f6),
      open: toNum(row.f17),
      high: toNum(row.f15),
      low: toNum(row.f16),
      prevClose: toNum(row.f18),
      at: toNum(row.f124),
    })
  }
  return quotes
}

function stripJsonp(text: string): string {
  const start = text.indexOf('(')
  const end = text.lastIndexOf(')')
  if (start >= 0 && end > start) return text.slice(start + 1, end).trim()
  return text
}

export interface FetchQuotesOptions {
  endpoint?: string
  timeoutMs?: number
  /** 便于测试注入 */
  fetchImpl?: typeof fetch
}

export interface FetchQuotesResult {
  quotes: Quote[]
  /** 没有拿到行情的 secid */
  failed: string[]
  /** 整体失败原因（部分成功时为 null） */
  error: string | null
  /** 实际用到的行情源；一条都没拿到时为 null */
  source: 'eastmoney' | 'tencent' | null
}

/** 批量抓行情：按 40 个一批请求，去重；单批失败不阻塞其他批 */
export async function fetchQuotes(secids: string[], opts: FetchQuotesOptions = {}): Promise<FetchQuotesResult> {
  const unique = Array.from(new Set(secids.filter(Boolean)))
  if (unique.length === 0) return { quotes: [], failed: [], error: null, source: null }

  const endpoint = opts.endpoint || QUOTE_ENDPOINT
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const doFetch = opts.fetchImpl ?? fetch

  const quotes: Quote[] = []
  const failed: string[] = []
  let error: string | null = null

  for (let i = 0; i < unique.length; i += MAX_PER_REQUEST) {
    const batch = unique.slice(i, i + MAX_PER_REQUEST)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const res = await doFetch(buildQuoteUrl(batch, endpoint), {
        cache: 'no-store',
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      })
      if (!res.ok) throw new Error(`行情接口返回 ${res.status}`)
      const text = await res.text()
      const got = parseQuoteResponse(text)
      if (got.length === 0 && batch.length > 0) {
        // 接口正常但一条都没解析出来：整批记为失败，页面会提示手动刷新
        failed.push(...batch)
        error = error ?? '行情接口没有返回任何数据'
        continue
      }
      quotes.push(...got)
      const gotIds = new Set(got.map((q) => q.id))
      for (const secid of batch) {
        if (!gotIds.has(secid)) failed.push(secid)
      }
    } catch (e) {
      failed.push(...batch)
      const msg = e instanceof Error ? (e.name === 'AbortError' ? '请求超时' : e.message) : String(e)
      error = error ?? msg
    } finally {
      clearTimeout(timer)
    }
  }

  return { quotes: dedupeQuotes(quotes), failed, error, source: quotes.length > 0 ? 'eastmoney' : null }
}

/**
 * 带兜底的抓取：东财拿不到的，用腾讯补一遍。
 *
 * 东财 `push2.eastmoney.com` 在部分网络会被中途重置（`Failed to fetch`），
 * 这时整页行情都会空着；腾讯 `qt.gtimg.cn` 通常可达且带 CORS，作为备用源补上。
 */
export async function fetchQuotesWithFallback(
  secids: string[],
  opts: FetchQuotesOptions = {},
): Promise<FetchQuotesResult> {
  const primary = await fetchQuotes(secids, opts)
  if (primary.failed.length === 0) return primary
  const fallback = await fetchTencentQuotes(primary.failed, {
    timeoutMs: opts.timeoutMs,
    fetchImpl: opts.fetchImpl,
  })
  if (fallback.quotes.length === 0) {
    return { ...primary, error: primary.error ?? fallback.error }
  }
  const quotes = dedupeQuotes([...primary.quotes, ...fallback.quotes])
  const filled = new Set(fallback.quotes.map((q) => q.id))
  const stillFailed = primary.failed.filter((secid) => !filled.has(secid))
  // 备用源补上了就不再报错：真正缺几只由调用方按「条目」统计后提示
  return {
    quotes,
    failed: stillFailed,
    error: quotes.length > 0 ? null : fallback.error,
    source: primary.quotes.length > 0 ? 'eastmoney' : 'tencent',
  }
}

function dedupeQuotes(quotes: Quote[]): Quote[] {
  const map = new Map<string, Quote>()
  for (const q of quotes) map.set(q.id, q)
  return Array.from(map.values())
}

export interface QuoteMatchResult {
  /** secid → 行情 */
  bySecid: Record<string, Quote>
  /** 需要纠正 secid 的条目（指数/美股市场号猜错时自愈） */
  corrections: { id: string; secid: string; market: StockEntry['market']; name: string }[]
  missing: number
}

/**
 * 把散装行情按「条目」归位：
 *  - 先按条目自己的 secid 找；
 *  - 找不到再用 `secidCandidates` 的备选（美股其他市场号、沪深另一个市场号）；
 *  - 备选命中时记一条 correction，由页面把 secid 修正后写回（下次就不用再猜）。
 */
export function matchQuotes(items: StockEntry[], quotes: Quote[]): QuoteMatchResult {
  const byId = new Map(quotes.map((q) => [q.id, q]))
  const bySecid: Record<string, Quote> = {}
  const corrections: QuoteMatchResult['corrections'] = []
  let missing = 0

  for (const item of items) {
    const direct = byId.get(item.secid)
    if (direct) {
      bySecid[item.secid] = direct
      continue
    }
    let hit: Quote | undefined
    for (const candidate of secidCandidates(item).slice(1)) {
      hit = byId.get(candidate)
      if (hit) break
    }
    if (!hit) {
      missing += 1
      continue
    }
    bySecid[item.secid] = hit
    if (hit.id !== item.secid) {
      corrections.push({
        id: item.id,
        secid: hit.id,
        market: marketOfSecid(hit.id, hit.code) ?? item.market,
        name: hit.name,
      })
    }
  }

  return { bySecid, corrections, missing }
}

/** 工作日 A 股交易时段（不含法定节假日；只用来决定自动刷新频率与文案） */
export function isCnTradingTime(now: Date = new Date()): boolean {
  const day = now.getDay()
  if (day === 0 || day === 6) return false
  const minutes = now.getHours() * 60 + now.getMinutes()
  const morning = minutes >= 9 * 60 + 15 && minutes <= 11 * 60 + 30
  const afternoon = minutes >= 13 * 60 && minutes <= 15 * 60 + 5
  return morning || afternoon
}

/** 行情时间戳 → 本地 HH:mm:ss */
export function formatQuoteTime(at: number | null): string {
  if (!at) return '—'
  const d = new Date(at * 1000)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/** 价格：两位小数，缺失显示 — */
export function fmtPrice(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—'
  return v.toFixed(2)
}

/** 涨跌幅：带符号两位小数 + % */
export function fmtPct(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—'
  const sign = v > 0 ? '+' : ''
  return `${sign}${v.toFixed(2)}%`
}

/** 涨跌额：带符号两位小数 */
export function fmtDiff(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—'
  const sign = v > 0 ? '+' : ''
  return `${sign}${v.toFixed(2)}`
}

/** 成交额/市值：亿 / 万 */
export function fmtAmount(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—'
  const abs = Math.abs(v)
  if (abs >= 1e8) return `${(v / 1e8).toFixed(2)} 亿`
  if (abs >= 1e4) return `${(v / 1e4).toFixed(2)} 万`
  return v.toFixed(0)
}

export function fmtVolume(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—'
  const abs = Math.abs(v)
  if (abs >= 1e8) return `${(v / 1e8).toFixed(2)} 亿手`
  if (abs >= 1e4) return `${(v / 1e4).toFixed(2)} 万手`
  return `${v.toFixed(0)} 手`
}

/** 涨跌配色：A 股习惯红涨绿跌 */
export function pctTone(v: number | null | undefined): 'up' | 'down' | 'flat' {
  if (v === null || v === undefined || !Number.isFinite(v) || v === 0) return 'flat'
  return v > 0 ? 'up' : 'down'
}
