/**
 * 「关注股票」主页面：自选清单 + 实时行情（表格 / 图表双视图）+ 增量导入 + 数据同步组。
 *
 * 数据链路：
 *   自选清单 → PouchDB `onenav-stocks`（单文档 stocks:state）→ stocks-sync（数据组 appId=stocks，basePath=/stocks）
 *   行情快照 → 东方财富公开接口直连 → 只落本机 localStorage，**不进同步组**（避免盘中每 30 秒刷一次仓库）
 *
 * 页面只依赖 @/lib/stocks-* 的纯函数与存储/同步层，不直接碰 zen-fs。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { RefreshCw, Star, TrendingDown, TrendingUp } from 'lucide-react'
import { loadStocksState, saveStocksState } from '@/lib/stocks-db'
import { STOCKS_SYNCED_EVENT, scheduleStocksSync } from '@/lib/stocks-sync'
import {
  CURRENCY_LABELS,
  createStockId,
  emptyStocksState,
  marketOfSecid,
  normalizeGroup,
  parseStockRef,
  secidCandidates,
  stockKey,
  type StockEntry,
  type StocksState,
} from '@/lib/stocks-model'
import { fetchQuotesWithFallback, fmtPct, formatQuoteTime, isCnTradingTime, matchQuotes, type Quote } from '@/lib/stocks-quotes'
import {
  groupNames,
  groupStats,
  portfolioByCurrency,
  sortEntries,
  summarize,
  type StockSort,
} from '@/lib/stocks-analytics'
import { mergeStocksImport, type StocksImportSuccess, type StocksMergeMode } from '@/lib/stocks-import'
import StockTable, { toneClass } from './stocks/StockTable'
import StockEditor from './stocks/StockEditor'
import ImportPanel from './stocks/ImportPanel'
import StocksSyncPanel from './stocks/StocksSyncPanel'
import { Donut, GroupBars, PctBars } from './stocks/StockCharts'

const QUOTE_CACHE_KEY = 'onenav:stocks:quotes'
/** 盘中 30 秒、其余时段 3 分钟（休市时行情本来不动） */
const REFRESH_OPEN_MS = 30_000
const REFRESH_IDLE_MS = 180_000

interface QuoteCache {
  at: number
  quotes: Record<string, Quote>
}

function loadQuoteCache(): QuoteCache | null {
  try {
    const raw = localStorage.getItem(QUOTE_CACHE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as QuoteCache
    if (!parsed?.quotes || typeof parsed.at !== 'number') return null
    return parsed
  } catch {
    return null
  }
}

function saveQuoteCache(cache: QuoteCache): void {
  try {
    localStorage.setItem(QUOTE_CACHE_KEY, JSON.stringify(cache))
  } catch {
    // 隐私模式/配额满：只影响下次首屏有没有旧行情，忽略
  }
}

export default function StocksApp() {
  const cached = useRef<QuoteCache | null>(null)
  if (cached.current === null) cached.current = loadQuoteCache()

  const [state, setState] = useState<StocksState>(() => emptyStocksState())
  const stateRef = useRef(state)
  const [loaded, setLoaded] = useState(false)
  const [quotes, setQuotes] = useState<Record<string, Quote>>(() => cached.current?.quotes ?? {})
  const [quoteAt, setQuoteAt] = useState<number | null>(cached.current?.at ?? null)
  const [quoteErr, setQuoteErr] = useState('')
  const [fetching, setFetching] = useState(false)
  const [quoteSource, setQuoteSource] = useState<'eastmoney' | 'tencent' | null>(null)
  const [auto, setAuto] = useState(true)
  const [view, setView] = useState<'table' | 'chart'>('table')
  const [sort, setSort] = useState<StockSort>('custom')
  const [groupFilter, setGroupFilter] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [importOpen, setImportOpen] = useState(false)
  const [hint, setHint] = useState('')

  // —— 新增表单 ——
  const [codeInput, setCodeInput] = useState('')
  const [nameInput, setNameInput] = useState('')
  const [groupInput, setGroupInput] = useState('')
  const [costInput, setCostInput] = useState('')
  const [sharesInput, setSharesInput] = useState('')
  const [moreOpen, setMoreOpen] = useState(false)

  const commit = useCallback((mutate: (prev: StocksState) => StocksState) => {
    const next: StocksState = { ...mutate(stateRef.current), updatedAt: new Date().toISOString() }
    stateRef.current = next
    setState(next)
    void saveStocksState(next)
      .then(() => scheduleStocksSync())
      .catch((e) => setHint(`保存失败：${String(e)}`))
  }, [])

  const reload = useCallback(async () => {
    const next = await loadStocksState()
    stateRef.current = next
    setState(next)
    setLoaded(true)
  }, [])

  useEffect(() => {
    void reload()
    const onSynced = () => void reload()
    window.addEventListener(STOCKS_SYNCED_EVENT, onSynced)
    return () => window.removeEventListener(STOCKS_SYNCED_EVENT, onSynced)
  }, [reload])

  /** 拉行情；explicit 用于「刚加/刚导入」时立刻带上新清单，不等 state 生效 */
  const refresh = useCallback(
    async (explicit?: StockEntry[]) => {
      const items = explicit ?? stateRef.current.items
      if (items.length === 0) {
        setQuotes({})
        setQuoteAt(null)
        setQuoteErr('')
        return
      }
      setFetching(true)
      setQuoteErr('')
      const { quotes: list, error, source } = await fetchQuotesWithFallback(items.flatMap((item) => secidCandidates(item)))
      const { bySecid, corrections, missing } = matchQuotes(items, list)

      setQuotes(bySecid)
      setQuoteSource(source)
      const at = Date.now()
      setQuoteAt(at)
      saveQuoteCache({ at, quotes: bySecid })

      if (error) setQuoteErr(`行情接口异常：${error}`)
      else if (missing > 0) setQuoteErr(`有 ${missing} 只没取到行情（代码可能不对，或停牌/该市场休市）`)

      // 行情回填：名称空缺补上、市场号猜错的自愈（指数 / 美股 106、107）
      const corrById = new Map(corrections.map((c) => [c.id, c]))
      const patchById = new Map<string, StockEntry>()
      for (const item of items) {
        const corr = corrById.get(item.id)
        let next: StockEntry = corr
          ? { ...item, secid: corr.secid, market: marketOfSecid(corr.secid, item.code) ?? item.market }
          : item
        const q = bySecid[item.secid]
        if (q?.name && (!next.name || next.name === next.code)) next = { ...next, name: q.name }
        if (next !== item) patchById.set(item.id, next)
      }
      if (patchById.size > 0) {
        commit((prev) => ({
          ...prev,
          items: prev.items.map((item) => patchById.get(item.id) ?? item),
        }))
      }
      // 「已加入 xx，正在取行情…」这类占位提示，行情回来了就收掉
      setHint((prev) => (prev.includes('正在取行情') ? '' : prev))
      setFetching(false)
    },
    [commit],
  )

  // 打开页面时：有缓存就先展示，超过 1 分钟再后台刷一次
  const bootstrapped = useRef(false)
  useEffect(() => {
    if (!loaded || bootstrapped.current) return
    bootstrapped.current = true
    if (stateRef.current.items.length === 0) return
    if (quoteAt && Date.now() - quoteAt < 60_000) return
    void refresh()
  }, [loaded, quoteAt, refresh])

  // 自动刷新
  useEffect(() => {
    if (!auto) return
    let timer: ReturnType<typeof setInterval> | null = null
    const start = () => {
      if (timer) clearInterval(timer)
      const ms = isCnTradingTime() ? REFRESH_OPEN_MS : REFRESH_IDLE_MS
      timer = setInterval(() => {
        if (document.visibilityState === 'visible') void refresh()
      }, ms)
    }
    start()
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh()
      start()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      if (timer) clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [auto, refresh])

  const visibleItems = useMemo(() => {
    const filtered = groupFilter
      ? state.items.filter((item) => (item.group ?? '') === groupFilter)
      : state.items
    return sortEntries(filtered, quotes, sort)
  }, [state.items, quotes, groupFilter, sort])

  const summary = useMemo(() => summarize(visibleItems, quotes), [visibleItems, quotes])
  const groups = useMemo(() => groupStats(visibleItems, quotes), [visibleItems, quotes])
  const portfolio = useMemo(() => portfolioByCurrency(visibleItems, quotes), [visibleItems, quotes])
  const allGroups = useMemo(() => groupNames(state.items), [state.items])
  const editing = useMemo(() => state.items.find((item) => item.id === editingId) ?? null, [state.items, editingId])

  const quoteTime = useMemo(() => {
    const list = Object.values(quotes)
    const max = list.reduce((acc, q) => Math.max(acc, q.at ?? 0), 0)
    return max > 0 ? formatQuoteTime(max) : null
  }, [quotes])

  function addStock() {
    const parsed = parseStockRef(codeInput)
    if (!parsed.ok) {
      setHint(parsed.error)
      return
    }
    const { code, market, secid } = parsed.ref
    if (stateRef.current.items.some((item) => stockKey(item) === secid.toLowerCase())) {
      setHint(`${code} 已经在关注里了`)
      return
    }
    const cost = costInput.trim() ? Number(costInput) : undefined
    const shares = sharesInput.trim() ? Number(sharesInput) : undefined
    if (cost !== undefined && (!Number.isFinite(cost) || cost <= 0)) {
      setHint('成本价要是大于 0 的数字')
      return
    }
    if (shares !== undefined && (!Number.isFinite(shares) || shares <= 0)) {
      setHint('持仓数量要是大于 0 的数字')
      return
    }
    const entry: StockEntry = {
      id: createStockId(),
      code,
      market,
      secid,
      name: nameInput.trim(),
      group: normalizeGroup(groupInput),
      cost,
      shares,
      addedAt: new Date().toISOString(),
      source: '手动',
    }
    const nextItems = [...stateRef.current.items, entry]
    commit((prev) => ({ ...prev, items: [...prev.items, entry] }))
    setCodeInput('')
    setNameInput('')
    setGroupInput('')
    setCostInput('')
    setSharesInput('')
    setHint(`已加入 ${code}，正在取行情…`)
    void refresh(nextItems)
  }

  function removeStock(item: StockEntry) {
    if (!window.confirm(`从关注里删除 ${item.name || item.code}？行情缓存会一起清掉。`)) return
    commit((prev) => ({ ...prev, items: prev.items.filter((it) => it.id !== item.id) }))
    setEditingId((cur) => (cur === item.id ? null : cur))
    setHint(`已删除 ${item.name || item.code}`)
  }

  function saveEdit(patch: Partial<StockEntry>) {
    if (!editing) return
    commit((prev) => ({
      ...prev,
      items: prev.items.map((item) => (item.id === editing.id ? { ...item, ...patch } : item)),
    }))
    setEditingId(null)
    setHint('已保存')
  }

  function applyImport(result: StocksImportSuccess, mode: StocksMergeMode) {
    const report = mergeStocksImport(stateRef.current, { items: result.items, remove: result.remove }, mode)
    commit(() => report.state)
    void refresh(report.state.items)
    return { added: report.added, updated: report.updated, kept: report.kept, removed: report.removed }
  }

  const trading = isCnTradingTime()

  return (
    <div className="h-full overflow-y-auto p-3 sm:p-4">
      <div className="mx-auto max-w-7xl space-y-4">
        {/* 顶部：汇总 + 刷新 + 新增 */}
        <section className="rounded-xl border border-white/10 bg-white/[0.04] p-3 sm:p-4">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <div className="flex items-baseline gap-2">
              <span className="text-2xl font-semibold">{summary.total}</span>
              <span className="text-xs text-white/50">只关注</span>
            </div>
            <div className="flex items-center gap-3 text-xs">
              <span className="flex items-center gap-1 text-rose-400">
                <TrendingUp className="h-3.5 w-3.5" />
                {summary.up} 涨
              </span>
              <span className="flex items-center gap-1 text-emerald-400">
                <TrendingDown className="h-3.5 w-3.5" />
                {summary.down} 跌
              </span>
              <span className="text-white/50">{summary.flat} 平</span>
              {summary.missing > 0 && <span className="text-amber-300/80">{summary.missing} 无行情</span>}
            </div>
            <div className="text-xs text-white/50">
              平均 <span className={`font-mono ${toneClass(summary.avgPct)}`}>{fmtPct(summary.avgPct)}</span>
            </div>
            <div className="ml-auto flex items-center gap-2 text-xs text-white/40">
              <span>
                {quoteTime ? `行情 ${quoteTime}` : '未取行情'}
                {quoteAt ? ` · 更新 ${new Date(quoteAt).toLocaleTimeString('zh-CN', { hour12: false })}` : ''}
                {trading ? ' · 盘中' : ' · 休市'}
              </span>
              {quoteSource === 'tencent' && (
                <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[11px] text-amber-200" title="东财行情接口在当前网络不可达，已自动改用腾讯行情作为备用源">
                  备用源
                </span>
              )}
              <button
                type="button"
                onClick={() => void refresh()}
                disabled={fetching || state.items.length === 0}
                className="flex items-center gap-1 rounded bg-white/10 px-2 py-1 text-white/70 hover:bg-white/20 disabled:opacity-40"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${fetching ? 'animate-spin' : ''}`} />
                刷新
              </button>
              <label className="flex items-center gap-1">
                <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
                自动
              </label>
            </div>
          </div>

          {quoteErr && <p className="mt-2 text-xs text-amber-300/80">{quoteErr}</p>}

          {/* 新增 */}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <input
              value={codeInput}
              onChange={(e) => setCodeInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') addStock()
              }}
              placeholder="代码：600519 / sh600519 / 00700 / AAPL / 1.000300"
              className="min-w-[240px] flex-1 rounded border border-white/10 bg-black/30 px-2 py-1.5 text-sm outline-none focus:border-white/30"
            />
            <button type="button" onClick={addStock} className="rounded bg-rose-600 px-3 py-1.5 text-sm hover:bg-rose-500">
              添加关注
            </button>
            <button
              type="button"
              onClick={() => setMoreOpen((v) => !v)}
              className="rounded bg-white/10 px-2.5 py-1.5 text-xs text-white/60 hover:bg-white/20"
            >
              {moreOpen ? '收起' : '名称/分组/成本'}
            </button>
          </div>

          {moreOpen && (
            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
              <input
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
                placeholder="名称（可留空自动补）"
                className="rounded border border-white/10 bg-black/30 px-2 py-1.5 text-sm outline-none focus:border-white/30"
              />
              <input
                value={groupInput}
                onChange={(e) => setGroupInput(e.target.value)}
                placeholder="分组（核心/观察）"
                maxLength={12}
                className="rounded border border-white/10 bg-black/30 px-2 py-1.5 text-sm outline-none focus:border-white/30"
              />
              <input
                value={costInput}
                onChange={(e) => setCostInput(e.target.value)}
                inputMode="decimal"
                placeholder="成本价（可选）"
                className="rounded border border-white/10 bg-black/30 px-2 py-1.5 text-sm outline-none focus:border-white/30"
              />
              <input
                value={sharesInput}
                onChange={(e) => setSharesInput(e.target.value)}
                inputMode="decimal"
                placeholder="持仓数量（可选）"
                className="rounded border border-white/10 bg-black/30 px-2 py-1.5 text-sm outline-none focus:border-white/30"
              />
            </div>
          )}

          {hint && <p className="mt-2 text-xs text-white/60">{hint}</p>}
        </section>

        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
          {/* 左：清单 / 图表 */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex overflow-hidden rounded-lg border border-white/10">
                {(['table', 'chart'] as const).map((v) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => setView(v)}
                    className={`px-3 py-1.5 text-sm ${view === v ? 'bg-white/15 text-white' : 'text-white/50 hover:bg-white/10'}`}
                  >
                    {v === 'table' ? '表格' : '图表'}
                  </button>
                ))}
              </div>
              <select
                value={groupFilter}
                onChange={(e) => setGroupFilter(e.target.value)}
                className="rounded border border-white/10 bg-black/30 px-2 py-1.5 text-xs"
              >
                <option value="">全部分组</option>
                {allGroups.map((g) => (
                  <option key={g} value={g}>
                    {g}
                  </option>
                ))}
              </select>
              <select
                value={sort}
                onChange={(e) => setSort(e.target.value as StockSort)}
                className="rounded border border-white/10 bg-black/30 px-2 py-1.5 text-xs"
              >
                <option value="custom">按加入顺序</option>
                <option value="pct">按涨跌幅</option>
                <option value="name">按名称</option>
              </select>
              {groupFilter && (
                <button
                  type="button"
                  onClick={() => setGroupFilter('')}
                  className="text-xs text-white/40 underline hover:text-white/70"
                >
                  清除筛选
                </button>
              )}
            </div>

            {!loaded ? (
              <p className="text-xs text-white/40">正在读取本地自选…</p>
            ) : view === 'table' ? (
              <StockTable items={visibleItems} quotes={quotes} onEdit={setEditingId} onRemove={removeStock} />
            ) : (
              <div className="space-y-4 rounded-xl border border-white/10 bg-white/[0.03] p-3">
                <div>
                  <p className="mb-2 text-xs text-white/50">今日涨跌幅（以 0 为中轴，红涨绿跌）</p>
                  <PctBars items={visibleItems} quotes={quotes} />
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <p className="mb-2 text-xs text-white/50">涨跌分布</p>
                    <Donut summary={summary} />
                  </div>
                  <div>
                    <p className="mb-2 text-xs text-white/50">分组平均涨跌</p>
                    <GroupBars stats={groups} />
                  </div>
                </div>
              </div>
            )}

            {editing && (
              <StockEditor
                item={editing}
                quote={quotes[editing.secid]}
                onSave={saveEdit}
                onRemove={() => removeStock(editing)}
                onClose={() => setEditingId(null)}
              />
            )}

            {portfolio.length > 0 && (
              <div className="rounded-xl border border-white/10 bg-white/5 p-3">
                <p className="text-xs text-white/50">按币种的持仓汇总（只算填了成本价与持仓的）</p>
                <div className="mt-2 grid gap-3 sm:grid-cols-3">
                  {portfolio.map((p) => (
                    <div key={p.currency} className="rounded-lg bg-black/20 p-2">
                      <p className="text-xs text-white/40">
                        {CURRENCY_LABELS[p.currency]} · {p.count} 只
                      </p>
                      <p className={`mt-1 font-mono text-sm ${toneClass(p.pnl)}`}>
                        {p.pnl > 0 ? '+' : ''}
                        {p.pnl.toFixed(2)}
                        {p.pnlPct !== null && <span className="ml-1 text-xs opacity-70">{fmtPct(p.pnlPct)}</span>}
                      </p>
                      <p className="mt-0.5 text-[11px] text-white/40">
                        市值 {p.marketValue.toFixed(0)} · 成本 {p.costValue.toFixed(0)} · 今日{' '}
                        <span className={toneClass(p.todayPnl)}>
                          {p.todayPnl > 0 ? '+' : ''}
                          {p.todayPnl.toFixed(0)}
                        </span>
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {loaded && state.items.length === 0 && (
              <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3 text-xs text-white/50">
                <p className="mb-2 text-sm text-white/70">第一次用？先加两只指数看看效果：</p>
                <div className="flex flex-wrap gap-2">
                  {[
                    { code: 'sh000001', label: '上证指数' },
                    { code: '1.000300', label: '沪深300' },
                    { code: '00700', label: '腾讯控股' },
                    { code: 'AAPL', label: '苹果' },
                  ].map((preset) => (
                    <button
                      key={preset.code}
                      type="button"
                      onClick={() => setCodeInput(preset.code)}
                      className="rounded bg-white/10 px-2 py-1 hover:bg-white/20"
                    >
                      {preset.label}（{preset.code}）
                    </button>
                  ))}
                </div>
              </div>
            )}
          </section>

          {/* 右：导入 / 同步 / 说明 */}
          <aside className="space-y-3">
            <details
              className="rounded-xl border border-white/15 bg-white/5 p-3"
              open={importOpen}
              onToggle={(e) => setImportOpen(e.currentTarget.open)}
            >
              <summary className="cursor-pointer text-sm font-medium">导入（JSON / 代码清单 / Agent）</summary>
              {/* 展开后才挂载：剪贴板只在用户真正打开面板时看一眼，不在页面加载时偷读 */}
              {importOpen && (
                <div className="mt-3">
                  <ImportPanel existing={state.items} onApply={applyImport} />
                </div>
              )}
            </details>

            <StocksSyncPanel onReady={() => void reload()} />

            <details className="rounded-xl border border-white/10 bg-white/5 p-3 text-xs text-white/50">
              <summary className="cursor-pointer text-sm font-medium text-white/80">格式与数据说明</summary>
              <div className="mt-2 space-y-2 leading-relaxed">
                <p>
                  导入格式 <code className="text-white/70">stocks-import/v1</code>：顶层 {'{ version, stocks[], remove? }'}；
                  每只写 <code>code</code>（600519 / 00700 / AAPL），可选 <code>name/market/group/cost/shares/note</code>。
                </p>
                <p>也支持一行一只的纯文本：<code>600519 贵州茅台 cost=1500 shares=100 group=核心</code>。</p>
                <p className="text-white/40">
                  导入只增不删：没出现在导入内容里的股票保持原样，只有显式写 <code>remove</code> 才会删除。
                </p>
                <p className="text-white/40">
                  行情来自东方财富公开行情接口（浏览器直连），仅作看盘参考，可能有延迟或缺失；不构成任何投资建议。
                  行情快照只存本机，同步组里只有自选与成本/分组。
                </p>
              </div>
            </details>

            <p className="flex items-center gap-1 px-1 text-[11px] text-white/30">
              <Star className="h-3 w-3" />
              数据同步组里只放自选清单，不放进行情，仓库不会因为刷新而膨胀。
            </p>
          </aside>
        </div>
      </div>
    </div>
  )
}
