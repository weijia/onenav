/**
 * 备用行情源：腾讯 `qt.gtimg.cn`（纯函数，无 React）。
 *
 * 为什么需要它：东方财富 `push2.eastmoney.com` 在部分网络下会被中途重置
 * （浏览器表现为 `Failed to fetch` / `net::ERR_EMPTY_RESPONSE`，与代码无关），
 * 而 `qt.gtimg.cn` 对这些网络稳定可达，且响应带 `Access-Control-Allow-Origin: *`，
 * 静态页可以直接 fetch。
 *
 * 编码是 GBK，用 `TextDecoder('gbk')` 解码；一行一只，形如
 *   v_sh600519="1~贵州茅台~600519~1531.49~1526.75~1518.75~20681~...~20261225161444~4.74~0.31~1537.70~1518.00~1531.49/20681/3166580645~...";
 * 字段按 `~` 切分后：1 名称、2 代码、3 现价、4 昨收、5 今开、6 成交量（手）；
 * 时间字段之后依次是：涨跌额、涨跌幅%、最高、最低、「现价/成交量/成交额（元）」。
 * 各个市场（沪深/港股/美股）前面几档买卖盘的个数不同，所以时间字段用正则定位，不写死下标。
 */
import type { Quote } from './stocks-quotes'

export const TENCENT_ENDPOINT = 'https://qt.gtimg.cn/q='

const TIME_RE = /^(\d{14}|\d{4}[-/]\d{2}[-/]\d{2})/

/** secid → 腾讯代码（sh600519 / sz000001 / bj430047 / hk00700 / usAAPL） */
export function tencentSymbol(secid: string): string | null {
  const [marketId, rawCode] = String(secid || '').split('.')
  const code = (rawCode || '').trim().toUpperCase()
  if (!marketId || !code) return null
  if (marketId === '116') return `hk${code}`
  if (marketId === '105' || marketId === '106' || marketId === '107') return `us${code}`
  if (/^(43|83|87|92)/.test(code)) return `bj${code}`
  if (marketId === '1') return `sh${code}`
  return `sz${code}`
}

/** 腾讯代码 → secid（us 用响应里的 .OQ/.N/.AM 后缀判断市场号） */
export function symbolToSecid(symbol: string, nameAndCode?: string): string | null {
  const m = /^(sh|sz|bj|hk|us)(.+)$/i.exec(symbol.trim())
  if (!m) return null
  const prefix = m[1].toLowerCase()
  const code = m[2].toUpperCase()
  if (prefix === 'sh') return `1.${code}`
  if (prefix === 'sz' || prefix === 'bj') return `0.${code}`
  if (prefix === 'hk') return `116.${code}`
  const suffix = /\.(OQ|N|AM)$/i.exec(nameAndCode ?? '')?.[1]?.toUpperCase()
  const marketId = suffix === 'N' ? 106 : suffix === 'AM' ? 107 : 105
  return `${marketId}.${code}`
}

function toNum(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  const s = String(v ?? '').trim()
  if (!s || s === '-' || s === '--') return null
  const n = Number(s.replace(/,/g, ''))
  return Number.isFinite(n) ? n : null
}

function parseTencentTime(v: string | undefined): number | null {
  const s = String(v ?? '').trim()
  if (!s) return null
  if (/^\d{14}$/.test(s)) {
    // 20261225161444
    const iso = `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(8, 10)}:${s.slice(10, 12)}:${s.slice(12, 14)}`
    const t = new Date(`${iso}+08:00`).getTime()
    return Number.isFinite(t) ? Math.floor(t / 1000) : null
  }
  const m = /^(\d{4})[-/](\d{2})[-/](\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(s)
  if (!m) return null
  const t = new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}+08:00`).getTime()
  return Number.isFinite(t) ? Math.floor(t / 1000) : null
}

/** 解析一行 `v_sh600519="...";` */
export function parseTencentLine(line: string): Quote | null {
  const m = /^\s*v_([a-zA-Z0-9]+)="([^"]*)"/.exec(line)
  if (!m) return null
  const symbol = m[1]
  const body = m[2]
  if (!body) return null
  const f = body.split('~')
  if (f.length < 10) return null

  const code = (f[2] || '').trim()
  const name = (f[1] || '').trim()
  if (!code) return null

  // 时间字段定位（各市场前面的买卖档数量不同）
  let t = -1
  for (let i = 9; i < f.length; i += 1) {
    if (TIME_RE.test((f[i] || '').trim())) {
      t = i
      break
    }
  }
  const change = t > 0 ? toNum(f[t + 1]) : null
  const pct = t > 0 ? toNum(f[t + 2]) : null
  const high = t > 0 ? toNum(f[t + 3]) : null
  const low = t > 0 ? toNum(f[t + 4]) : null
  // 「现价/成交量/成交额（元）」只在 A 股/指数里有；港股/美股这一档是单价，成交额在更后面
  const composite = t > 0 ? String(f[t + 5] ?? '').split('/') : []
  const amount = composite.length >= 3 ? toNum(composite[2]) : t > 0 ? toNum(f[t + 7]) : null

  const secid = symbolToSecid(symbol, code)
  if (!secid) return null

  return {
    id: secid,
    code,
    name,
    price: toNum(f[3]),
    pct,
    diff: change,
    open: toNum(f[5]),
    high,
    low,
    prevClose: toNum(f[4]),
    volume: toNum(f[6]),
    amount,
    at: t > 0 ? parseTencentTime(f[t]) : null,
  }
}

export function parseTencentResponse(text: string): Quote[] {
  const out: Quote[] = []
  for (const line of String(text ?? '').split(/[;\n]/)) {
    const q = parseTencentLine(line)
    if (q) out.push(q)
  }
  return out
}

export function buildTencentUrl(secids: string[], endpoint: string = TENCENT_ENDPOINT): string {
  const symbols = secids.map(tencentSymbol).filter((s): s is string => Boolean(s))
  return `${endpoint}${symbols.join(',')}`
}

async function decodeGbk(res: Response): Promise<string> {
  const buf = await res.arrayBuffer()
  try {
    return new TextDecoder('gbk').decode(buf)
  } catch {
    return new TextDecoder('utf-8').decode(buf)
  }
}

export interface TencentFetchResult {
  quotes: Quote[]
  failed: string[]
  error: string | null
}

/** 抓备用行情；单批 40 只，失败不抛异常 */
export async function fetchTencentQuotes(
  secids: string[],
  opts: { endpoint?: string; timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<TencentFetchResult> {
  const unique = Array.from(new Set(secids.filter(Boolean)))
  if (unique.length === 0) return { quotes: [], failed: [], error: null }
  const endpoint = opts.endpoint || TENCENT_ENDPOINT
  const timeoutMs = opts.timeoutMs ?? 12_000
  const doFetch = opts.fetchImpl ?? fetch

  const quotes: Quote[] = []
  const failed: string[] = []
  let error: string | null = null

  for (let i = 0; i < unique.length; i += 40) {
    const batch = unique.slice(i, i + 40)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const res = await doFetch(buildTencentUrl(batch, endpoint), { cache: 'no-store', signal: controller.signal })
      if (!res.ok) throw new Error(`备用行情接口返回 ${res.status}`)
      const got = parseTencentResponse(await decodeGbk(res))
      if (got.length === 0) {
        failed.push(...batch)
        error = error ?? '备用行情接口没有返回任何数据'
        continue
      }
      quotes.push(...got)
      const gotIds = new Set(got.map((q) => q.id))
      for (const secid of batch) if (!gotIds.has(secid)) failed.push(secid)
    } catch (e) {
      failed.push(...batch)
      const msg = e instanceof Error ? (e.name === 'AbortError' ? '请求超时' : e.message) : String(e)
      error = error ?? msg
    } finally {
      clearTimeout(timer)
    }
  }

  return { quotes, failed, error }
}
