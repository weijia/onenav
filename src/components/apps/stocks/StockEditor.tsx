/**
 * 单只自选的行内编辑：名称、分组、成本价、持仓数量、备注。
 * 只改用户数据；代码/市场不在这里改（要换标的就删掉重新加，避免 secid 与行情错配）。
 */
import { useState } from 'react'
import type { StockEntry } from '@/lib/stocks-model'
import { MARKET_LABELS } from '@/lib/stocks-model'
import type { Quote } from '@/lib/stocks-quotes'
import { fmtPrice } from '@/lib/stocks-quotes'

interface Props {
  item: StockEntry
  quote?: Quote
  onSave: (patch: Partial<StockEntry>) => void
  onRemove: () => void
  onClose: () => void
}

export default function StockEditor({ item, quote, onSave, onRemove, onClose }: Props) {
  const [name, setName] = useState(item.name)
  const [group, setGroup] = useState(item.group ?? '')
  const [cost, setCost] = useState(item.cost !== undefined ? String(item.cost) : '')
  const [shares, setShares] = useState(item.shares !== undefined ? String(item.shares) : '')
  const [note, setNote] = useState(item.note ?? '')
  const [error, setError] = useState('')

  function save() {
    const costNum = cost.trim() ? Number(cost) : undefined
    const sharesNum = shares.trim() ? Number(shares) : undefined
    if (costNum !== undefined && (!Number.isFinite(costNum) || costNum <= 0)) {
      setError('成本价要是大于 0 的数字')
      return
    }
    if (sharesNum !== undefined && (!Number.isFinite(sharesNum) || sharesNum <= 0)) {
      setError('持仓数量要是大于 0 的数字')
      return
    }
    onSave({
      name: name.trim(),
      group: group.trim() || undefined,
      cost: costNum,
      shares: sharesNum,
      note: note.trim() || undefined,
    })
  }

  const price = quote?.price
  const preview =
    price !== null && price !== undefined && Number(cost) > 0 && Number(shares) > 0
      ? (price - Number(cost)) * Number(shares)
      : null

  return (
    <div className="rounded-xl border border-sky-400/30 bg-sky-500/10 p-3 text-sm">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="font-medium">
            {item.name || item.code}
            <span className="ml-2 text-xs font-normal text-white/40">
              {MARKET_LABELS[item.market]} {item.code} · {item.secid}
            </span>
          </p>
          <p className="mt-0.5 text-xs text-white/50">
            现价 {fmtPrice(price)} {preview !== null && <>· 浮动盈亏 {preview > 0 ? '+' : ''}{preview.toFixed(2)}</>}
          </p>
        </div>
        <button type="button" onClick={onClose} className="text-xs text-white/40 hover:text-white">
          关闭
        </button>
      </div>

      <div className="mt-3 grid grid-cols-2 gap-2">
        <label className="col-span-2 space-y-1">
          <span className="text-xs text-white/50">显示名称（留空则用行情名）</span>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="贵州茅台"
            className="w-full rounded border border-white/10 bg-black/30 px-2 py-1.5 outline-none focus:border-white/30"
          />
        </label>
        <label className="space-y-1">
          <span className="text-xs text-white/50">分组</span>
          <input
            value={group}
            onChange={(e) => setGroup(e.target.value)}
            placeholder="核心 / 观察"
            maxLength={12}
            className="w-full rounded border border-white/10 bg-black/30 px-2 py-1.5 outline-none focus:border-white/30"
          />
        </label>
        <label className="space-y-1">
          <span className="text-xs text-white/50">备注</span>
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="可选"
            maxLength={80}
            className="w-full rounded border border-white/10 bg-black/30 px-2 py-1.5 outline-none focus:border-white/30"
          />
        </label>
        <label className="space-y-1">
          <span className="text-xs text-white/50">成本价（原币）</span>
          <input
            value={cost}
            onChange={(e) => setCost(e.target.value)}
            inputMode="decimal"
            placeholder="不填就不算盈亏"
            className="w-full rounded border border-white/10 bg-black/30 px-2 py-1.5 outline-none focus:border-white/30"
          />
        </label>
        <label className="space-y-1">
          <span className="text-xs text-white/50">持仓数量</span>
          <input
            value={shares}
            onChange={(e) => setShares(e.target.value)}
            inputMode="decimal"
            placeholder="股 / 份"
            className="w-full rounded border border-white/10 bg-black/30 px-2 py-1.5 outline-none focus:border-white/30"
          />
        </label>
      </div>

      {error && <p className="mt-2 text-xs text-rose-300">{error}</p>}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" onClick={save} className="rounded bg-emerald-600 px-3 py-1.5 text-sm hover:bg-emerald-500">
          保存
        </button>
        <button type="button" onClick={onRemove} className="rounded bg-rose-600/80 px-3 py-1.5 text-sm hover:bg-rose-500">
          从关注中删除
        </button>
      </div>
    </div>
  )
}
