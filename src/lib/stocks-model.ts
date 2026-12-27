/**
 * 「关注股票」的数据模型（纯函数，无 IO / 无 React）。
 *
 * 约定：
 *  - 一条自选 = 一个 `StockEntry`，去重键是行情源的 `secid`（`市场号.代码`，如 `1.600519` / `116.00700` / `105.AAPL`）；
 *  - `secid` 由「市场 + 代码」拼出来，是行情接口的唯一寻址方式；用户输入的人类写法
 *    （`600519` / `sh600519` / `00700` / `AAPL` / `1.000300`）统一由 `parseStockRef` 归一化；
 *  - 行情快照**不**存在这里（不入同步组，见 `stocks-quotes.ts` 的本地缓存），同步组里只有自选清单与成本/分组等用户数据；
 *  - 模块里不碰存储，存储/同步由页面层决定（见 docs/apps-design.md §7 / §16）。
 */

/** 交易市场。`sh/sz/bj` 走沪深北交易所编码，`hk` 港股，`us` 美股。 */
export type StockMarket = 'sh' | 'sz' | 'bj' | 'hk' | 'us'

export interface StockEntry {
  /** 本地条目 id，仅用于 React key / 编辑定位 */
  id: string
  /** 规范化后的代码：A 股 6 位、港股 5 位、美股大写字母 */
  code: string
  market: StockMarket
  /** 行情源寻址：`${marketId}.${code}`，如 `1.600519`、`116.00700`、`105.AAPL` */
  secid: string
  /** 显示名称；空串表示「等行情回填」 */
  name: string
  /** 自选分组（自由文本，如「核心」「观察」），空表示未分组 */
  group?: string
  /** 成本价（每股，原币） */
  cost?: number
  /** 持仓数量（股 / 份）；有 cost 与 shares 才算浮动盈亏 */
  shares?: number
  note?: string
  /** 加入时间（ISO） */
  addedAt: string
  /** 来源说明：手动 / 导入 / Agent */
  source?: string
}

export interface StocksState {
  version: 1
  items: StockEntry[]
  updatedAt: string
}

export const MARKET_LABELS: Record<StockMarket, string> = {
  sh: '沪A',
  sz: '深A',
  bj: '北交所',
  hk: '港股',
  us: '美股',
}

export const MARKET_BADGES: Record<StockMarket, string> = {
  sh: 'SH',
  sz: 'SZ',
  bj: 'BJ',
  hk: 'HK',
  us: 'US',
}

/** 市场 → 计价货币（跨币种不能直接相加，统计时按币种分组） */
export type Currency = 'CNY' | 'HKD' | 'USD'

export const MARKET_CURRENCY: Record<StockMarket, Currency> = {
  sh: 'CNY',
  sz: 'CNY',
  bj: 'CNY',
  hk: 'HKD',
  us: 'USD',
}

export const CURRENCY_LABELS: Record<Currency, string> = {
  CNY: '元',
  HKD: '港元',
  USD: '美元',
}

/** 行情源的「市场号」：0=深/北，1=沪，116=港，105/106/107=美（NASDAQ/NYSE/AMEX） */
const MARKET_IDS: Record<StockMarket, number[]> = {
  sh: [1],
  sz: [0],
  bj: [0],
  hk: [116],
  us: [105, 106, 107],
}

/** 由代码前缀推断市场（6/9/5 开头沪市，4/8 开头北交所，其余深市；4–5 位数字港股；字母美股） */
export function inferMarketFromCode(code: string): StockMarket | null {
  if (/^\d{6}$/.test(code)) {
    const head = code[0]
    if (head === '6' || head === '9' || head === '5') return 'sh'
    if (head === '4' || head === '8') return 'bj'
    return 'sz'
  }
  if (/^\d{4,5}$/.test(code)) return 'hk'
  if (/^[A-Z][A-Z0-9.-]{0,9}$/.test(code)) return 'us'
  return null
}

/** 由 secid 反推市场；`0.` 开头要结合代码判断是深市还是北交所 */
export function marketOfSecid(secid: string, code?: string): StockMarket | null {
  const id = Number(String(secid).split('.')[0])
  if (id === 1) return 'sh'
  if (id === 116) return 'hk'
  if (id === 105 || id === 106 || id === 107) return 'us'
  if (id === 0) {
    if (code && /^\d{6}$/.test(code)) {
      const head = code[0]
      if (head === '4' || head === '8') return 'bj'
    }
    return 'sz'
  }
  return null
}

/** 主 secid（美股缺省 NASDAQ；取不到时由 `secidCandidates` 兜底） */
export function secidFor(market: StockMarket, code: string): string {
  return `${MARKET_IDS[market][0]}.${code}`
}

/** 规范化代码：港股补足 5 位，美股大写，A 股保持 6 位 */
export function normalizeStockCode(raw: string, market: StockMarket): string {
  const code = raw.trim().toUpperCase().replace(/\s+/g, '')
  if (market === 'hk') return code.padStart(5, '0')
  return code
}

export interface StockRef {
  code: string
  market: StockMarket
  secid: string
}

export type StockRefResult = { ok: true; ref: StockRef } | { ok: false; error: string }

/**
 * 解析用户/Agent 给的各种代码写法：
 *   600519 · sh600519 · 600519.SH · 1.600519 · 00700 · 0700 · HK00700 · AAPL · usAAPL · 106.BABA
 */
export function parseStockRef(raw: string): StockRefResult {
  const text = String(raw ?? '').trim()
  if (!text) return { ok: false, error: '代码为空' }
  const cleaned = text.replace(/\s+/g, '').toUpperCase()

  // 1) 显式 secid：1.600519 / 0.000001 / 116.00700 / 105.AAPL / 106.BABA
  const secidMatch = /^(\d{1,3})\.([0-9A-Z.-]+)$/.exec(cleaned)
  if (secidMatch) {
    const marketId = Number(secidMatch[1])
    const market = marketOfSecid(`${marketId}.x`, secidMatch[2])
    if (!market) return { ok: false, error: `认不出市场号 ${marketId}（可用 0/1/116/105/106/107）` }
    const code = normalizeStockCode(secidMatch[2], market)
    if (!isCodeValid(code, market)) return { ok: false, error: `代码不合法：${secidMatch[2]}` }
    return { ok: true, ref: { code, market, secid: `${marketId}.${code}` } }
  }

  // 2) 后缀式：600519.SH / 00700.HK / AAPL.US
  const suffixMatch = /^([0-9A-Z.-]+)\.(SH|SZ|BJ|HK|US)$/.exec(cleaned)
  if (suffixMatch) {
    const market = suffixMatch[2].toLowerCase() as StockMarket
    const code = normalizeStockCode(suffixMatch[1], market)
    if (!isCodeValid(code, market)) return { ok: false, error: `代码不合法：${suffixMatch[1]}（${MARKET_LABELS[market]}）` }
    return { ok: true, ref: { code, market, secid: secidFor(market, code) } }
  }

  // 3) 前缀式：SH600519 / HK00700（只认「字母前缀 + 纯数字」，避免把 USB 这类美股代码误判成 US + B）
  const prefixMatch = /^(SH|SZ|BJ|HK)(\d{4,6})$/.exec(cleaned)
  if (prefixMatch) {
    const market = prefixMatch[1].toLowerCase() as StockMarket
    const code = normalizeStockCode(prefixMatch[2], market)
    if (!isCodeValid(code, market)) return { ok: false, error: `代码不合法：${prefixMatch[2]}（${MARKET_LABELS[market]}）` }
    return { ok: true, ref: { code, market, secid: secidFor(market, code) } }
  }

  // 4) 裸代码
  const market = inferMarketFromCode(cleaned)
  if (!market) {
    return { ok: false, error: `认不出「${text}」：A 股写 6 位数字，港股写 5 位数字，美股写字母代码` }
  }
  const code = normalizeStockCode(cleaned, market)
  return { ok: true, ref: { code, market, secid: secidFor(market, code) } }
}

function isCodeValid(code: string, market: StockMarket): boolean {
  if (market === 'hk') return /^\d{5}$/.test(code)
  if (market === 'us') return /^[A-Z][A-Z0-9.-]{0,9}$/.test(code)
  return /^\d{6}$/.test(code)
}

/**
 * 一次行情请求要带的 secid 候选（按优先级）。
 *  - 美股：105/106/107 三个市场号都带，接口只回有效的那个，省掉一次「试错」；
 *  - 沪深：带上对方的市场号，用于自愈「000300 这类指数被推断成深市」的错配。
 */
export function secidCandidates(item: Pick<StockEntry, 'secid' | 'code' | 'market'>): string[] {
  const out: string[] = [item.secid]
  const push = (s: string) => {
    if (!out.includes(s)) out.push(s)
  }
  if (item.market === 'us') {
    for (const id of MARKET_IDS.us) push(`${id}.${item.code}`)
  } else if (item.market === 'sh' || item.market === 'sz' || item.market === 'bj') {
    push(`1.${item.code}`)
    push(`0.${item.code}`)
  }
  return out
}

/** 去重键：secid 小写（美股代码大小写不敏感） */
export function stockKey(item: Pick<StockEntry, 'secid'>): string {
  return item.secid.toLowerCase()
}

/** 生成条目 id（优先 crypto.randomUUID，老浏览器退回时间戳 + 随机） */
export function createStockId(): string {
  const cryptoObj = typeof crypto !== 'undefined' ? crypto : undefined
  if (cryptoObj?.randomUUID) return `st_${cryptoObj.randomUUID()}`
  return `st_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

export function emptyStocksState(now: Date = new Date()): StocksState {
  return { version: 1, items: [], updatedAt: now.toISOString() }
}

/** 分组名规范化：去空白、限长；空串表示未分组 */
export function normalizeGroup(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const v = raw.trim().replace(/\s+/g, ' ')
  if (!v) return undefined
  return v.slice(0, 12)
}
