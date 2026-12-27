/**
 * 关注股票的图表（纯 SVG / CSS，不引图表库）。
 *
 * 三个视角，回答三个问题：
 *  - PctBars：今天谁涨谁跌、幅度差多少（以 0 为中轴的横向条）；
 *  - Donut：整体是普涨还是普跌（上涨/平/下跌 只数占比）；
 *  - GroupBars：各分组今天的平均表现。
 */
import type { StockEntry } from '@/lib/stocks-model'
import type { Quote } from '@/lib/stocks-quotes'
import { fmtPct, pctTone } from '@/lib/stocks-quotes'
import type { GroupStat, QuoteSummary } from '@/lib/stocks-analytics'
import { toneClass } from './StockTable'

interface BarsProps {
  items: StockEntry[]
  quotes: Record<string, Quote>
}

export function PctBars({ items, quotes }: BarsProps) {
  const rows = items
    .map((item) => ({ item, pct: quotes[item.secid]?.pct ?? null }))
    .filter((r): r is { item: StockEntry; pct: number } => r.pct !== null && Number.isFinite(r.pct))
    .sort((a, b) => b.pct - a.pct)

  if (rows.length === 0) {
    return <p className="text-sm text-white/40">还没有行情数据，点「刷新」拉一次。</p>
  }

  const maxAbs = Math.max(1, ...rows.map((r) => Math.abs(r.pct)))

  return (
    <div className="space-y-1.5">
      {rows.map(({ item, pct }) => {
        const tone = pctTone(pct)
        const width = (Math.abs(pct) / maxAbs) * 50
        return (
          <div key={item.id} className="grid grid-cols-[5rem_minmax(0,1fr)_4rem] items-center gap-2 text-xs">
            <span className="truncate text-right text-white/60" title={item.name || item.code}>
              {item.name || quotes[item.secid]?.name || item.code}
            </span>
            <div className="relative h-5 rounded bg-white/[0.06]">
              <span className="absolute inset-y-0 left-1/2 w-px bg-white/20" />
              <span
                className={`absolute inset-y-0.5 rounded ${
                  tone === 'up' ? 'bg-rose-500/70' : tone === 'down' ? 'bg-emerald-500/70' : 'bg-white/30'
                }`}
                style={tone === 'down' ? { right: '50%', width: `${width}%` } : { left: '50%', width: `${width}%` }}
              />
            </div>
            <span className={`text-right font-mono ${toneClass(pct)}`}>{fmtPct(pct)}</span>
          </div>
        )
      })}
    </div>
  )
}

interface DonutProps {
  summary: QuoteSummary
}

export function Donut({ summary }: DonutProps) {
  const segments = [
    { key: 'up', label: '上涨', value: summary.up, color: '#f43f5e' },
    { key: 'flat', label: '平盘', value: summary.flat, color: '#94a3b8' },
    { key: 'down', label: '下跌', value: summary.down, color: '#10b981' },
    { key: 'missing', label: '无行情', value: summary.missing, color: '#475569' },
  ].filter((s) => s.value > 0)

  const total = segments.reduce((acc, s) => acc + s.value, 0)
  if (total === 0) return <p className="text-sm text-white/40">暂无数据</p>

  const radius = 15.9155
  let offset = 25 // 从 12 点方向开始（SVG 的 0 度在 3 点，顺时针 dashoffset 用 25 对齐）

  return (
    <div className="flex items-center gap-4">
      <svg viewBox="0 0 42 42" className="h-32 w-32 shrink-0">
        <circle cx="21" cy="21" r={radius} fill="transparent" stroke="rgba(255,255,255,0.08)" strokeWidth="6" />
        {segments.map((s) => {
          const pct = (s.value / total) * 100
          const el = (
            <circle
              key={s.key}
              cx="21"
              cy="21"
              r={radius}
              fill="transparent"
              stroke={s.color}
              strokeWidth="6"
              strokeDasharray={`${pct} ${100 - pct}`}
              strokeDashoffset={offset}
              strokeLinecap="butt"
            />
          )
          offset -= pct
          return el
        })}
      </svg>
      <ul className="space-y-1 text-xs">
        {segments.map((s) => (
          <li key={s.key} className="flex items-center gap-2">
            <span className="h-2 w-2 rounded-sm" style={{ background: s.color }} />
            <span className="text-white/60">{s.label}</span>
            <span className="font-mono text-white/80">{s.value}</span>
            <span className="text-white/30">{Math.round((s.value / total) * 100)}%</span>
          </li>
        ))}
        {summary.avgPct !== null && (
          <li className="pt-1 text-white/50">
            平均涨跌 <span className={`font-mono ${toneClass(summary.avgPct)}`}>{fmtPct(summary.avgPct)}</span>
          </li>
        )}
      </ul>
    </div>
  )
}

interface GroupProps {
  stats: GroupStat[]
}

export function GroupBars({ stats }: GroupProps) {
  if (stats.length === 0) return <p className="text-sm text-white/40">还没有分组</p>
  const maxAbs = Math.max(1, ...stats.map((s) => Math.abs(s.avgPct ?? 0)))

  return (
    <div className="space-y-1.5">
      {stats.map((s) => {
        const pct = s.avgPct
        const tone = pctTone(pct)
        const width = pct === null ? 0 : (Math.abs(pct) / maxAbs) * 50
        return (
          <div key={s.group} className="grid grid-cols-[5rem_minmax(0,1fr)_4rem_2.5rem] items-center gap-2 text-xs">
            <span className="truncate text-right text-white/60" title={s.group}>
              {s.group}
            </span>
            <div className="relative h-5 rounded bg-white/[0.06]">
              <span className="absolute inset-y-0 left-1/2 w-px bg-white/20" />
              {pct !== null && (
                <span
                  className={`absolute inset-y-0.5 rounded ${
                    tone === 'up' ? 'bg-rose-500/70' : tone === 'down' ? 'bg-emerald-500/70' : 'bg-white/30'
                  }`}
                  style={tone === 'down' ? { right: '50%', width: `${width}%` } : { left: '50%', width: `${width}%` }}
                />
              )}
            </div>
            <span className={`text-right font-mono ${toneClass(pct)}`}>{fmtPct(pct)}</span>
            <span className="whitespace-nowrap text-right text-white/30">{s.count} 只</span>
          </div>
        )
      })}
    </div>
  )
}
