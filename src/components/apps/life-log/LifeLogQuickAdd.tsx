/**
 * 生活记录的快速录入：记一笔（支出/收入）、记一顿饭、记一条日程。
 *
 * 写入范围（设计见 docs/unified-ledger-design.md §4.1）：
 *  - 只新建自己的记录（`source: 'life'`），复杂编辑仍跳回原应用；
 *    `tx` 的分期/账户、冰箱的放入取出都不在这里做；
 *  - 写入即走各自存储层的公开函数（`putRecords` / `writeOrder` / `putEvent`），
 *    同步由账本链路与日历链路各自驱动，这里不碰同步；
 *  - 日程落在日历库（`cal:` 文档），不混进主时间线。
 */
import { useState } from 'react'
import { Loader2, Plus, Trash2, UtensilsCrossed, CalendarPlus, Receipt } from 'lucide-react'
import { putRecords, type TxRecord } from '@/lib/bookkeeping-store'
import { putEvent } from '@/lib/calendar-store'
import { categoryMeta } from '@/lib/calendar-model'
import { writeOrder } from '../dish-order/store'
import type { DishOrder, DishItem } from '../dish-order/format'

type Mode = 'expense' | 'meal' | 'event'

interface Props {
  onAdded?: () => void
}

const MODES: { id: Mode; label: string; icon: typeof Receipt }[] = [
  { id: 'expense', label: '记一笔', icon: Receipt },
  { id: 'meal', label: '一顿饭', icon: UtensilsCrossed },
  { id: 'event', label: '日程', icon: CalendarPlus },
]

/** 常用分类（可自由输入其他值） */
const CATEGORIES = ['餐饮', '日用', '交通', '购物', '娱乐', '医疗', '居住', '其他']

function todayStr(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function randSuffix(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

export default function LifeLogQuickAdd({ onAdded }: Props) {
  const [mode, setMode] = useState<Mode>('expense')
  const [date, setDate] = useState(todayStr())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [ok, setOk] = useState('')

  // 记一笔
  const [direction, setDirection] = useState<'expense' | 'income'>('expense')
  const [amount, setAmount] = useState('')
  const [category, setCategory] = useState('餐饮')
  const [product, setProduct] = useState('')
  const [note, setNote] = useState('')

  // 一顿饭
  const [restaurant, setRestaurant] = useState('')
  const [dishLines, setDishLines] = useState<{ name: string; price: string }[]>([{ name: '', price: '' }])
  const [total, setTotal] = useState('')

  // 日程
  const [title, setTitle] = useState('')
  const [startTime, setStartTime] = useState('')
  const [allDay, setAllDay] = useState(false)

  function clearFeedback() {
    setError('')
    setOk('')
  }

  async function submit() {
    clearFeedback()
    const day = /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : todayStr()
    setBusy(true)
    try {
      if (mode === 'expense') {
        const value = Number(amount)
        if (!Number.isFinite(value) || value <= 0) throw new Error('金额要填一个正数')
        const record: TxRecord = {
          id: `life-${randSuffix()}`,
          type: 'tx',
          direction,
          amount: Math.round(value * 100) / 100,
          category: category.trim() || '其他',
          date: day,
          createdAt: Date.now(),
          source: 'life',
          ...(product.trim() ? { product: product.trim() } : {}),
          ...(note.trim() ? { note: note.trim() } : {}),
        }
        await putRecords([record])
        setOk(`已记一笔：${direction === 'income' ? '+' : '−'}¥${record.amount} ${record.category}`)
        setAmount('')
        setProduct('')
        setNote('')
      } else if (mode === 'meal') {
        const items: DishItem[] = dishLines
          .map((l) => ({ name: l.name.trim(), price: l.price.trim() ? Number(l.price) : null }))
          .filter((l) => l.name)
          .map((l) => ({ name: l.name, qty: 1, price: l.price !== null && Number.isFinite(l.price) ? l.price : null }))
        if (!items.length) throw new Error('至少填一道菜')
        const explicitTotal = total.trim() ? Number(total) : null
        const sum = items.reduce((s, it) => s + (it.price ?? 0), 0)
        const order: DishOrder = {
          id: `life-${randSuffix()}`,
          date: day,
          items,
          total:
            explicitTotal !== null && Number.isFinite(explicitTotal) && explicitTotal > 0
              ? Math.round(explicitTotal * 100) / 100
              : sum > 0
                ? Math.round(sum * 100) / 100
                : null,
          createdAt: Date.now(),
          source: 'life',
        }
        if (restaurant.trim()) order.restaurant = restaurant.trim()
        await writeOrder(order)
        setOk(`已记一顿饭：${order.restaurant ?? ''} ${items.length} 道${order.total ? ` · ¥${order.total}` : ''}`)
        setRestaurant('')
        setTotal('')
        setDishLines([{ name: '', price: '' }])
      } else {
        if (!title.trim()) throw new Error('日程要填标题')
        await putEvent({
          date: day,
          title: title.trim().slice(0, 200),
          body: note.trim(),
          allDay,
          startTime: allDay ? '' : startTime,
          endTime: '',
          category: 'other',
          color: categoryMeta('other').color,
        })
        setOk(`已记日程：${day} ${title.trim()}${allDay ? '（全天）' : startTime ? ` ${startTime}` : ''}`)
        setTitle('')
        setStartTime('')
        setNote('')
      }
      onAdded?.()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        {MODES.map((m) => {
          const Icon = m.icon
          return (
            <button
              key={m.id}
              type="button"
              onClick={() => {
                setMode(m.id)
                clearFeedback()
              }}
              className={`flex items-center gap-1 rounded-lg px-2.5 py-1 text-sm transition ${
                mode === m.id ? 'bg-emerald-600 text-white' : 'bg-white/10 text-white/70 hover:bg-white/20'
              }`}
            >
              <Icon className="h-3.5 w-3.5" /> {m.label}
            </button>
          )
        })}
        <input
          type="date"
          value={date}
          onChange={(e) => setDate(e.target.value)}
          className="rounded border border-white/10 bg-black/30 px-2 py-1 text-xs text-white/80"
        />
      </div>

      {mode === 'expense' && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <button
            type="button"
            onClick={() => setDirection(direction === 'expense' ? 'income' : 'expense')}
            className={`rounded px-2 py-1 text-xs ${
              direction === 'expense' ? 'bg-rose-500/20 text-rose-200' : 'bg-emerald-500/20 text-emerald-200'
            }`}
            title="点一下切换 支出 / 收入"
          >
            {direction === 'expense' ? '支出' : '收入'}
          </button>
          <input
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            inputMode="decimal"
            placeholder="金额"
            className="w-24 rounded border border-white/10 bg-black/30 px-2 py-1 outline-none focus:border-white/30"
          />
          <input
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            list="lifelog-categories"
            placeholder="分类"
            className="w-28 rounded border border-white/10 bg-black/30 px-2 py-1 outline-none focus:border-white/30"
          />
          <datalist id="lifelog-categories">
            {CATEGORIES.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
          <input
            value={product}
            onChange={(e) => setProduct(e.target.value)}
            placeholder="买了什么（可空）"
            className="min-w-[8rem] flex-1 rounded border border-white/10 bg-black/30 px-2 py-1 outline-none focus:border-white/30"
          />
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="备注（可空）"
            className="min-w-[8rem] flex-1 rounded border border-white/10 bg-black/30 px-2 py-1 outline-none focus:border-white/30"
          />
        </div>
      )}

      {mode === 'meal' && (
        <div className="space-y-2 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <input
              value={restaurant}
              onChange={(e) => setRestaurant(e.target.value)}
              placeholder="店名（可空）"
              className="w-40 rounded border border-white/10 bg-black/30 px-2 py-1 outline-none focus:border-white/30"
            />
            <input
              value={total}
              onChange={(e) => setTotal(e.target.value)}
              inputMode="decimal"
              placeholder="合计（可空，默认累加）"
              className="w-44 rounded border border-white/10 bg-black/30 px-2 py-1 outline-none focus:border-white/30"
            />
            <input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="备注（可空）"
              className="min-w-[8rem] flex-1 rounded border border-white/10 bg-black/30 px-2 py-1 outline-none focus:border-white/30"
            />
          </div>
          {dishLines.map((line, i) => (
            <div key={i} className="flex items-center gap-2">
              <input
                value={line.name}
                onChange={(e) =>
                  setDishLines((prev) => prev.map((l, j) => (j === i ? { ...l, name: e.target.value } : l)))
                }
                placeholder={`第 ${i + 1} 道菜`}
                className="min-w-[8rem] flex-1 rounded border border-white/10 bg-black/30 px-2 py-1 outline-none focus:border-white/30"
              />
              <input
                value={line.price}
                onChange={(e) =>
                  setDishLines((prev) => prev.map((l, j) => (j === i ? { ...l, price: e.target.value } : l)))
                }
                inputMode="decimal"
                placeholder="单价"
                className="w-24 rounded border border-white/10 bg-black/30 px-2 py-1 outline-none focus:border-white/30"
              />
              <button
                type="button"
                onClick={() => setDishLines((prev) => (prev.length > 1 ? prev.filter((_, j) => j !== i) : prev))}
                className="rounded p-1 text-white/40 hover:bg-white/10 hover:text-white/80"
                title="删掉这一行"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
          <button
            type="button"
            onClick={() => setDishLines((prev) => [...prev, { name: '', price: '' }])}
            className="flex items-center gap-1 rounded bg-white/10 px-2 py-1 text-xs text-white/70 hover:bg-white/20"
          >
            <Plus className="h-3.5 w-3.5" /> 加一道
          </button>
        </div>
      )}

      {mode === 'event' && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="日程标题"
            className="min-w-[10rem] flex-1 rounded border border-white/10 bg-black/30 px-2 py-1 outline-none focus:border-white/30"
          />
          <label className="flex items-center gap-1 text-xs text-white/60">
            <input type="checkbox" checked={allDay} onChange={(e) => setAllDay(e.target.checked)} /> 全天
          </label>
          <input
            type="time"
            value={startTime}
            disabled={allDay}
            onChange={(e) => setStartTime(e.target.value)}
            className="rounded border border-white/10 bg-black/30 px-2 py-1 text-xs text-white/80 disabled:opacity-40"
          />
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="内容（可空）"
            className="min-w-[8rem] flex-1 rounded border border-white/10 bg-black/30 px-2 py-1 outline-none focus:border-white/30"
          />
        </div>
      )}

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => void submit()}
          disabled={busy}
          className="flex items-center gap-1 rounded bg-emerald-600 px-3 py-1.5 text-sm hover:bg-emerald-500 disabled:opacity-40"
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} 保存
        </button>
        {ok && <span className="text-xs text-emerald-200/80">{ok}</span>}
        {error && <span className="text-xs text-rose-200">{error}</span>}
      </div>
    </div>
  )
}
