/**
 * 电子冰箱侧栏「比价」面板。
 *
 * 数据来源是统一账本库里的价格点（`price` 报价、`order` 采购单行单价、`tx` 的
 * product+unitPrice），按 `productKey`（商品名归一）横向聚合，不建外键。
 * 纯逻辑在 `@/lib/price-compare`，这里只做展示：
 *  行：商品名 / 最新单价 / 历史最低价 / 记录次数 / 最近出现的来源
 *  展开：该商品的价格时间线（日期 · 时间 · 单价 · 来源）
 *
 * 展开面板时才读库（`loadAllRecords` 会扫整个 `bk:` 区间），不在页面加载时白读。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, Loader2, RefreshCw } from 'lucide-react'
import { loadAllRecords, type BookkeepingRecord } from '@/lib/bookkeeping-store'
import { buildPriceCompare } from '@/lib/price-compare'

type Range = 'all' | '90' | '30'

const RANGES: { id: Range; label: string; days: number | null }[] = [
  { id: 'all', label: '全部', days: null },
  { id: '90', label: '近 90 天', days: 90 },
  { id: '30', label: '近 30 天', days: 30 },
]

function sinceOf(days: number | null): string | undefined {
  if (days === null) return undefined
  const d = new Date()
  d.setDate(d.getDate() - days)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

function yuan(n: number): string {
  return `¥${(Math.round(n * 100) / 100).toFixed(2).replace(/\.00$/, '')}`
}

export default function PriceComparePanel() {
  const [records, setRecords] = useState<BookkeepingRecord[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [range, setRange] = useState<Range>('all')
  const [query, setQuery] = useState('')
  const [expanded, setExpanded] = useState<string | null>(null)

  const reload = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      setRecords(await loadAllRecords())
    } catch (e) {
      setRecords([])
      setError(`读取账本库失败：${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  const rows = useMemo(() => {
    if (!records) return []
    const days = RANGES.find((r) => r.id === range)?.days ?? null
    const all = buildPriceCompare(records, { since: sinceOf(days), limit: 500 })
    const q = query.trim().toLowerCase()
    return q ? all.filter((r) => r.name.toLowerCase().includes(q) || r.productKey.includes(q)) : all
  }, [records, range, query])

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <div className="flex overflow-hidden rounded border border-white/10 text-[11px]">
          {RANGES.map((r) => (
            <button
              key={r.id}
              type="button"
              onClick={() => setRange(r.id)}
              className={`px-2 py-1 ${range === r.id ? 'bg-white/20 text-white' : 'text-white/50 hover:bg-white/10'}`}
            >
              {r.label}
            </button>
          ))}
        </div>
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜商品"
          className="min-w-0 flex-1 rounded border border-white/10 bg-black/30 px-2 py-1 text-xs outline-none focus:border-white/30"
        />
        <button
          type="button"
          onClick={() => void reload()}
          disabled={loading}
          className="rounded bg-white/10 p-1.5 hover:bg-white/20 disabled:opacity-40"
          title="重新读取账本库"
        >
          {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
        </button>
      </div>

      {error && <p className="text-xs text-rose-300">{error}</p>}

      {!loading && records !== null && rows.length === 0 && (
        <p className="text-xs text-white/45">
          还没有可比的商品价格。价格来自记账的「比价」记录、采购单里的行单价，以及填了商品+单价的流水。
        </p>
      )}

      <ul className="space-y-1">
        {rows.map((row) => (
          <li key={row.productKey} className="rounded-lg border border-white/10 bg-white/5">
            <button
              type="button"
              onClick={() => setExpanded((cur) => (cur === row.productKey ? null : row.productKey))}
              className="flex w-full items-start gap-1.5 p-2 text-left"
            >
              {expanded === row.productKey ? (
                <ChevronDown className="mt-0.5 h-3.5 w-3.5 shrink-0 text-white/40" />
              ) : (
                <ChevronRight className="mt-0.5 h-3.5 w-3.5 shrink-0 text-white/40" />
              )}
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm text-white/90">
                  {row.name}
                  {row.unit && <span className="ml-1 text-[11px] text-white/40">/{row.unit}</span>}
                  {row.mixedUnit && (
                    <span className="ml-1 rounded bg-amber-500/20 px-1 text-[10px] text-amber-200">单位不一致</span>
                  )}
                </p>
                <p className="text-[11px] text-white/40">
                  最近 {row.latest.date}
                  {row.latest.time ? ` ${row.latest.time}` : ''} · 共 {row.count} 次
                  {row.sources.length > 0 ? ` · ${row.sources.join(' / ')}` : ''}
                </p>
              </div>
              <div className="shrink-0 text-right">
                <p className="text-sm text-white/90">{yuan(row.latest.unitPrice)}</p>
                <p className="text-[11px] text-white/40">
                  低 {yuan(row.lowest.unitPrice)} · 高 {yuan(row.highest.unitPrice)}
                </p>
              </div>
            </button>

            {expanded === row.productKey && (
              <div className="border-t border-white/10 px-2 py-1.5">
                <ul className="space-y-0.5 text-[11px]">
                  {row.points.slice(0, 20).map((p) => (
                    <li
                      key={p.key}
                      className={`flex items-center justify-between gap-2 ${
                        p.key === row.lowest.key
                          ? 'text-emerald-300'
                          : p.key === row.highest.key
                            ? 'text-amber-300'
                            : 'text-white/60'
                      }`}
                    >
                      <span className="truncate">
                        {p.date}
                        {p.time ? ` ${p.time}` : ''} · {p.source}
                      </span>
                      <span className="shrink-0">{yuan(p.unitPrice)}</span>
                    </li>
                  ))}
                </ul>
                {row.points.length > 20 && (
                  <p className="mt-1 text-[10px] text-white/35">只显示最近 20 条，共 {row.points.length} 条</p>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}
