/**
 * 自选股表格：一行一只，红涨绿跌（A 股习惯）；窄屏自动收起次要列。
 * 只负责展示与回调，排序/统计都在上层（stocks-analytics.ts）。
 */
import type { StockEntry } from '@/lib/stocks-model'
import { MARKET_BADGES } from '@/lib/stocks-model'
import type { Quote } from '@/lib/stocks-quotes'
import { fmtAmount, fmtDiff, fmtPct, fmtPrice, pctTone } from '@/lib/stocks-quotes'

interface Props {
  items: StockEntry[]
  quotes: Record<string, Quote>
  onEdit: (id: string) => void
  onRemove: (item: StockEntry) => void
}

export function toneClass(v: number | null | undefined): string {
  const tone = pctTone(v)
  if (tone === 'up') return 'text-rose-400'
  if (tone === 'down') return 'text-emerald-400'
  return 'text-white/60'
}

export default function StockTable({ items, quotes, onEdit, onRemove }: Props) {
  if (items.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-white/15 p-6 text-center text-sm text-white/50">
        还没有关注任何股票。右侧「添加」一只，或到「导入」粘贴代码清单 / JSON。
      </div>
    )
  }

  return (
    <div className="overflow-x-auto rounded-xl border border-white/10">
      <table className="w-full min-w-[360px] border-collapse text-sm">
        <thead>
          <tr className="bg-white/5 text-left text-xs text-white/50">
            <th className="px-3 py-2 font-normal">名称 / 代码</th>
            <th className="px-2 py-2 text-right font-normal">现价</th>
            <th className="px-2 py-2 text-right font-normal">涨跌幅</th>
            <th className="hidden px-2 py-2 text-right font-normal sm:table-cell">涨跌额</th>
            <th className="hidden px-2 py-2 text-right font-normal md:table-cell">今开</th>
            <th className="hidden px-2 py-2 text-right font-normal md:table-cell">最高</th>
            <th className="hidden px-2 py-2 text-right font-normal md:table-cell">最低</th>
            <th className="hidden px-2 py-2 text-right font-normal lg:table-cell">成交额</th>
            <th className="hidden px-2 py-2 text-right font-normal sm:table-cell">成本 / 持仓</th>
            <th className="hidden px-2 py-2 text-right font-normal sm:table-cell">盈亏</th>
            <th className="px-2 py-2 font-normal" />
          </tr>
        </thead>
        <tbody>
          {items.map((item) => {
            const q = quotes[item.secid]
            const pnl =
              item.cost && item.shares && q?.price !== null && q?.price !== undefined
                ? (q.price - item.cost) * item.shares
                : null
            const pnlPct =
              item.cost && q?.price !== null && q?.price !== undefined ? ((q.price - item.cost) / item.cost) * 100 : null

            return (
              <tr key={item.id} className="border-t border-white/5 hover:bg-white/[0.04]">
                <td className="px-3 py-2">
                  <button type="button" onClick={() => onEdit(item.id)} className="block max-w-[180px] text-left">
                    <span className="block truncate font-medium">{q?.name || item.name || item.code}</span>
                    <span className="mt-0.5 flex items-center gap-1 text-[11px] text-white/40">
                      <span className="shrink-0 whitespace-nowrap rounded bg-white/10 px-1">{MARKET_BADGES[item.market]}</span>
                      {item.code}
                      {item.group ? <span className="shrink-0 whitespace-nowrap rounded bg-sky-500/20 px-1 text-sky-200">{item.group}</span> : null}
                    </span>
                  </button>
                </td>
                <td className={`whitespace-nowrap px-2 py-2 text-right font-mono ${toneClass(q?.pct)}`}>{fmtPrice(q?.price)}</td>
                <td className={`whitespace-nowrap px-2 py-2 text-right font-mono ${toneClass(q?.pct)}`}>{fmtPct(q?.pct)}</td>
                <td className={`hidden whitespace-nowrap px-2 py-2 text-right font-mono sm:table-cell ${toneClass(q?.pct)}`}>
                  {fmtDiff(q?.diff)}
                </td>
                <td className="hidden whitespace-nowrap px-2 py-2 text-right font-mono text-white/60 md:table-cell">{fmtPrice(q?.open)}</td>
                <td className="hidden whitespace-nowrap px-2 py-2 text-right font-mono text-white/60 md:table-cell">{fmtPrice(q?.high)}</td>
                <td className="hidden whitespace-nowrap px-2 py-2 text-right font-mono text-white/60 md:table-cell">{fmtPrice(q?.low)}</td>
                <td className="hidden whitespace-nowrap px-2 py-2 text-right font-mono text-white/50 lg:table-cell">{fmtAmount(q?.amount)}</td>
                <td className="hidden whitespace-nowrap px-2 py-2 text-right text-xs text-white/50 sm:table-cell">
                  {item.cost ? fmtPrice(item.cost) : '—'}
                  <span className="text-white/25"> / </span>
                  {item.shares ?? '—'}
                </td>
                <td className={`hidden whitespace-nowrap px-2 py-2 text-right font-mono text-xs sm:table-cell ${toneClass(pnl)}`}>
                  {pnl === null ? (
                    <span className="text-white/25">—</span>
                  ) : (
                    <>
                      {pnl > 0 ? '+' : ''}
                      {pnl.toFixed(2)}
                      {pnlPct !== null && <span className="ml-1 text-[11px] opacity-70">{fmtPct(pnlPct)}</span>}
                    </>
                  )}
                </td>
                <td className="whitespace-nowrap px-2 py-2 text-right">
                  <button
                    type="button"
                    onClick={() => onEdit(item.id)}
                    className="rounded px-1.5 py-0.5 text-[11px] text-white/50 hover:bg-white/10 hover:text-white"
                  >
                    编辑
                  </button>
                  <button
                    type="button"
                    onClick={() => onRemove(item)}
                    className="rounded px-1.5 py-0.5 text-[11px] text-rose-300/70 hover:bg-rose-500/20 hover:text-rose-200"
                  >
                    删除
                  </button>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
