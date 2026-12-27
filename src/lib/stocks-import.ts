/**
 * `stocks-import/v1` 的解析、校验与合并（纯函数）。
 *
 * 设计目标（对齐用户诉求「导入新内容不要把原有其他股票清掉」）：
 *  1. **只增不删**：导入只做「新增」与「补字段/覆盖字段」，绝不会把清单里没出现的自选删掉；
 *     真要删除必须在 JSON 里显式写 `remove: ["600519"]`，删除是独立的、可见的动作；
 *  2. 手工粘贴、选文件、Agent 产出共用同一份格式与同一个校验器；页面只负责预览与落库；
 *  3. 两种入口：严格 JSON（给 Agent）与纯文本清单（给人快速贴一行行代码）。
 *
 * JSON 样例见 docs/stock-import-sample.json，格式说明见 docs/stock-import-format.md。
 */
import {
  createStockId,
  normalizeGroup,
  normalizeStockCode,
  parseStockRef,
  secidFor,
  stockKey,
  type StockEntry,
  type StockMarket,
  type StocksState,
} from './stocks-model'

export const STOCKS_IMPORT_VERSION = 'stocks-import/v1'

export interface StocksImportSuccess {
  ok: true
  /** 解析出的自选（id/addedAt 已生成） */
  items: StockEntry[]
  /** 显式要求删除的键（secid 小写，或原始代码大写） */
  remove: string[]
  /** 非致命问题（缺版本号、重复条目被合并等） */
  warnings: string[]
}

export interface StocksImportFailure {
  ok: false
  errors: string[]
}

export type StocksImportResult = StocksImportSuccess | StocksImportFailure

/** merge=只补空字段（默认，最安全）；update=用导入值覆盖已有字段（仍不删除） */
export type StocksMergeMode = 'merge' | 'update'

export interface MergeReport {
  state: StocksState
  added: number
  updated: number
  /** 已存在且无需改动 */
  kept: number
  removed: number
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function readText(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim() : typeof raw === 'number' ? String(raw) : ''
}

function readPositive(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw
  if (typeof raw === 'string' && raw.trim()) {
    const n = Number(raw.trim())
    if (Number.isFinite(n) && n > 0) return n
  }
  return null
}

interface ParsedStock {
  code: string
  market: StockMarket
  secid: string
  name: string
  group?: string
  cost?: number
  shares?: number
  note?: string
  source?: string
}

/**
 * 解析并校验一份导入内容。
 * - 以 `{` / `[` 开头按 JSON 处理，否则按「一行一只」的纯文本清单处理；
 * - 一次性返回全部错误，方便页面直接列表展示。
 */
export function parseStocksImport(text: string, now: Date = new Date()): StocksImportResult {
  const raw = String(text ?? '').trim()
  if (!raw) return { ok: false, errors: ['内容为空：请粘贴 stocks-import/v1 的 JSON，或一行一只的代码清单'] }

  const looksJson = raw.startsWith('{') || raw.startsWith('[')
  return looksJson ? parseJsonImport(raw, now) : parseTextImport(raw, now)
}

function parseJsonImport(raw: string, now: Date): StocksImportResult {
  const errors: string[] = []
  const warnings: string[] = []

  let payload: unknown
  try {
    payload = JSON.parse(raw)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return { ok: false, errors: [`不是合法 JSON：${msg}`] }
  }

  let version = ''
  let rawStocks: unknown
  let rawRemove: unknown
  if (Array.isArray(payload)) {
    rawStocks = payload
    warnings.push('顶层是数组，按「仅自选列表」解析（建议用 { version, stocks } 的完整格式）')
  } else if (isRecord(payload)) {
    version = readText(payload.version)
    rawStocks = payload.stocks ?? payload.items
    rawRemove = payload.remove
  } else {
    return { ok: false, errors: ['顶层必须是对象 { version, stocks[] } 或自选数组'] }
  }

  if (version && version !== STOCKS_IMPORT_VERSION) {
    return {
      ok: false,
      errors: [`version 必须是 "${STOCKS_IMPORT_VERSION}"，当前是 "${version}"`],
    }
  }
  if (!version && !Array.isArray(payload)) warnings.push(`没有 version 字段，按 ${STOCKS_IMPORT_VERSION} 解析`)

  if (rawStocks !== undefined && !Array.isArray(rawStocks)) errors.push('stocks 必须是数组')
  if (rawRemove !== undefined && !Array.isArray(rawRemove)) errors.push('remove 必须是数组（要删除的代码）')

  const parsed: ParsedStock[] = []
  if (Array.isArray(rawStocks)) {
    rawStocks.forEach((entry, i) => {
      const path = `stocks[${i}]`
      const one = parseStockObject(entry, path, errors, warnings)
      if (one) parsed.push(one)
    })
  }

  const remove = parseRemoveList(rawRemove, warnings)

  if (parsed.length === 0 && remove.length === 0 && errors.length === 0) {
    errors.push('没有任何内容：stocks 与 remove 至少要有一样')
  }
  if (errors.length > 0) return { ok: false, errors }

  const items = finalizeItems(parsed, warnings, now)
  return { ok: true, items, remove, warnings }
}

function parseStockObject(
  entry: unknown,
  path: string,
  errors: string[],
  warnings: string[],
): ParsedStock | null {
  if (!isRecord(entry)) {
    errors.push(`${path} 必须是对象`)
    return null
  }

  const rawRef = readText(entry.secid) || readText(entry.code) || readText(entry.symbol)
  if (!rawRef) {
    errors.push(`${path} 缺少 code（如 "600519" / "00700" / "AAPL"）`)
    return null
  }

  let ref
  const explicitMarket = readText(entry.market).toLowerCase()
  if (explicitMarket && /^(sh|sz|bj|hk|us)$/.test(explicitMarket)) {
    const market = explicitMarket as StockMarket
    const code = normalizeStockCode(rawRef, market)
    if (market === 'hk' && !/^\d{4,5}$/.test(rawRef.replace(/\s/g, ''))) {
      errors.push(`${path}.code 不是港股代码：${rawRef}`)
      return null
    }
    ref = { ok: true as const, ref: { code, market, secid: secidFor(market, code) } }
  } else {
    ref = parseStockRef(rawRef)
  }

  if (!ref.ok) {
    errors.push(`${path}: ${ref.error}`)
    return null
  }

  const name = readText(entry.name).slice(0, 24)
  const group = normalizeGroup(entry.group)
  const note = readText(entry.note).slice(0, 80)

  let cost: number | undefined
  if (entry.cost !== undefined && entry.cost !== null && entry.cost !== '') {
    const v = readPositive(entry.cost)
    if (v === null) {
      errors.push(`${path}.cost 必须是大于 0 的数字：${String(entry.cost)}`)
      return null
    }
    cost = v
  }

  let shares: number | undefined
  if (entry.shares !== undefined && entry.shares !== null && entry.shares !== '') {
    const v = readPositive(entry.shares)
    if (v === null) {
      errors.push(`${path}.shares 必须是大于 0 的数字：${String(entry.shares)}`)
      return null
    }
    shares = v
  }

  if (shares !== undefined && cost === undefined) warnings.push(`${path} 只给了 shares 没给 cost，页面无法算盈亏`)

  return {
    code: ref.ref.code,
    market: ref.ref.market,
    secid: ref.ref.secid,
    name,
    group,
    cost,
    shares,
    note: note || undefined,
    source: readText(entry.source) || '导入',
  }
}

function parseRemoveList(raw: unknown, warnings: string[]): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const entry of raw) {
    const token = readText(entry)
    if (!token) continue
    const ref = parseStockRef(token)
    if (ref.ok) out.push(ref.ref.secid.toLowerCase())
    else {
      out.push(token.toUpperCase())
      warnings.push(`remove 里的「${token}」认不出代码，按原样匹配`)
    }
  }
  return Array.from(new Set(out))
}

/** 纯文本清单：一行一只，`代码 [名称] [key=value ...]`，`#` 之后是注释 */
function parseTextImport(raw: string, now: Date): StocksImportResult {
  const errors: string[] = []
  const warnings: string[] = []
  const parsed: ParsedStock[] = []

  const lines = raw.split(/\r?\n/)
  lines.forEach((line, i) => {
    const text = line.split('#')[0].trim()
    if (!text) return
    const tokens = text.split(/[\s,，、\t]+/).filter(Boolean)
    if (tokens.length === 0) return

    const path = `第 ${i + 1} 行`
    const ref = parseStockRef(tokens[0])
    if (!ref.ok) {
      errors.push(`${path}: ${ref.error}`)
      return
    }

    let name = ''
    let group: string | undefined
    let cost: number | undefined
    let shares: number | undefined
    let note: string | undefined

    for (const token of tokens.slice(1)) {
      const eq = token.indexOf('=')
      if (eq > 0) {
        const key = token.slice(0, eq).trim().toLowerCase()
        const value = token.slice(eq + 1).trim()
        if (key === 'cost' || key === '成本' || key === '成本价') {
          const v = readPositive(value)
          if (v === null) errors.push(`${path}: cost 必须是大于 0 的数字：${value}`)
          else cost = v
        } else if (key === 'shares' || key === 'qty' || key === '持仓' || key === '数量') {
          const v = readPositive(value)
          if (v === null) errors.push(`${path}: shares 必须是大于 0 的数字：${value}`)
          else shares = v
        } else if (key === 'group' || key === '分组') {
          group = normalizeGroup(value)
        } else if (key === 'note' || key === '备注') {
          note = value.slice(0, 80)
        } else {
          warnings.push(`${path}: 不认识的字段 ${key}=，已忽略`)
        }
      } else if (!name) {
        name = token.slice(0, 24)
      } else {
        note = [note, token].filter(Boolean).join(' ').slice(0, 80)
      }
    }

    parsed.push({
      code: ref.ref.code,
      market: ref.ref.market,
      secid: ref.ref.secid,
      name,
      group,
      cost,
      shares,
      note,
      source: '文本导入',
    })
  })

  if (errors.length > 0) return { ok: false, errors }
  if (parsed.length === 0) return { ok: false, errors: ['没有解析到任何代码'] }

  // 纯文本没有 remove 语义：显式说明「不动已有自选」
  warnings.push('文本清单只做新增/补字段，不会删除任何已有自选')
  const items = finalizeItems(parsed, warnings, now)
  return { ok: true, items, remove: [], warnings }
}

/** 生成条目并把导入内部的重复项合并（同一只股票出现两次时后写的字段优先） */
function finalizeItems(parsed: ParsedStock[], warnings: string[], now: Date): StockEntry[] {
  const map = new Map<string, StockEntry>()
  let merged = 0

  for (const p of parsed) {
    const key = `${p.secid}`.toLowerCase()
    const existing = map.get(key)
    if (!existing) {
      map.set(key, {
        id: createStockId(),
        code: p.code,
        market: p.market,
        secid: p.secid,
        name: p.name,
        group: p.group,
        cost: p.cost,
        shares: p.shares,
        note: p.note,
        addedAt: now.toISOString(),
        source: p.source,
      })
      continue
    }
    merged += 1
    map.set(key, {
      ...existing,
      name: p.name || existing.name,
      group: p.group ?? existing.group,
      cost: p.cost ?? existing.cost,
      shares: p.shares ?? existing.shares,
      note: p.note ?? existing.note,
    })
  }

  if (merged > 0) warnings.push(`导入内容里有 ${merged} 处重复，已按同一只股票合并`)
  return Array.from(map.values())
}

/**
 * 合并到现有清单。
 *  - **永不删除**：`state.items` 里没出现在导入内容中的条目原样保留；
 *  - merge（默认）：已存在的只补空字段（名称/分组/成本/持仓/备注），不覆盖用户改过的值；
 *  - update：已存在的用导入值覆盖对应字段（仍保留 id 与加入时间）；
 *  - remove：只有 JSON 里显式列出才会删。
 */
export function mergeStocksImport(
  state: StocksState,
  imported: { items: StockEntry[]; remove?: string[] },
  mode: StocksMergeMode = 'merge',
  now: Date = new Date(),
): MergeReport {
  const items = [...state.items]
  const index = new Map<string, number>()
  items.forEach((item, i) => index.set(stockKey(item), i))

  let added = 0
  let updated = 0
  let kept = 0

  for (const incoming of imported.items) {
    const key = stockKey(incoming)
    const at = index.get(key)
    if (at === undefined) {
      items.push(incoming)
      index.set(key, items.length - 1)
      added += 1
      continue
    }

    const cur = items[at]
    let next: StockEntry
    if (mode === 'merge') {
      next = { ...cur }
      if (!next.name || next.name === next.code) next.name = incoming.name || next.name
      if (!next.group && incoming.group) next.group = incoming.group
      if (next.cost === undefined && incoming.cost !== undefined) next.cost = incoming.cost
      if (next.shares === undefined && incoming.shares !== undefined) next.shares = incoming.shares
      if (!next.note && incoming.note) next.note = incoming.note
      // source 记录「这条是怎么进来的」，重复导入不覆盖它，避免无意义的同步改动
    } else {
      next = {
        ...cur,
        name: incoming.name || cur.name,
        group: incoming.group ?? cur.group,
        cost: incoming.cost ?? cur.cost,
        shares: incoming.shares ?? cur.shares,
        note: incoming.note ?? cur.note,
        source: incoming.source ?? cur.source,
      }
    }

    if (JSON.stringify(next) === JSON.stringify(cur)) {
      kept += 1
    } else {
      items[at] = next
      updated += 1
    }
  }

  let removed = 0
  const removeKeys = new Set((imported.remove ?? []).map((k) => k.trim().toLowerCase()).filter(Boolean))
  if (removeKeys.size > 0) {
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const item = items[i]
      const hit = removeKeys.has(stockKey(item)) || removeKeys.has(item.code.toLowerCase())
      if (hit) {
        items.splice(i, 1)
        removed += 1
      }
    }
  }

  return {
    state: { ...state, items, updatedAt: now.toISOString() },
    added,
    updated,
    kept,
    removed,
  }
}

/** 页面/文档共用的一份示例（与校验器保持一致） */
export function sampleStocksImport(now: Date = new Date()): string {
  const payload = {
    version: STOCKS_IMPORT_VERSION,
    stocks: [
      { code: '600519', name: '贵州茅台', group: '核心', cost: 1500, shares: 100, note: '长期持有' },
      { code: '300750', name: '宁德时代', group: '成长' },
      { code: '00700', name: '腾讯控股', group: '港股' },
      { code: 'AAPL', name: '苹果' },
    ],
    updatedAt: now.toISOString(),
  }
  return JSON.stringify(payload, null, 2)
}

/**
 * 给外部 Agent 的提示词（页面「复制提示词」与 docs/stock-import-format.md 同一份口径）。
 * 关键约束：只增不删 —— 没出现在输出里的股票一律视为「保持原样」。
 */
export const STOCKS_AGENT_PROMPT = `你是「关注股票」应用的导入助手。请把我给的文字/截图里的股票，整理成**一个 JSON**，不要任何解释文字，格式必须严格如下：

{
  "version": "stocks-import/v1",
  "stocks": [
    { "code": "600519", "name": "贵州茅台", "market": "sh", "group": "核心", "cost": 1500, "shares": 100, "note": "长期持有" }
  ]
}

规则：
1. 只输出 JSON，不加注释、不加 Markdown 代码块标记。
2. version 必须是 "stocks-import/v1"；顶层只放 stocks 数组。
3. code 写原始代码：A 股 6 位（600519）、港股 5 位（00700）、美股字母（AAPL）；也可以用 secid（1.600519 / 116.00700 / 105.AAPL）。
4. market 可省略（按代码自动推断），可选值：sh / sz / bj / hk / us。
5. name 用中文简称（≤24 字），不确定就留空字符串，页面会从行情里自动补全。
6. group 是可选的自由分组（如「核心」「观察」「港股」），不带分组就别写这个字段。
7. cost=成本价、shares=持仓数量，都是正数，**只有我明确提供时才写**，禁止估算或编造。
8. note 是可选备注（≤80 字）。
9. **绝对不要输出 remove 字段**，除非我在指令里明确说「删除某只股票」；导入是增量的，不会清空我原有的自选。
10. 我给的列表里如果同一只股票出现多次，只输出一条。`
