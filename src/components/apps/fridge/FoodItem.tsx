/**
 * 冰箱里的单条食物卡片：品类 emoji + 名称 + 数量 + 到期徽标。
 * 纯展示组件，交互（取出 / 换间室）由父组件通过 onClick 决定。
 */
import { CATEGORY_LABELS, daysLeft, expiryLevel, expiryOf, type FridgeItem } from '@/lib/fridge-model'

const CATEGORY_EMOJI: Record<FridgeItem['category'], string> = {
  vegetable: '🥦',
  fruit: '🍎',
  dairy: '🥛',
  meat: '🥩',
  frozen: '🧊',
  cooked: '🍱',
  egg: '🥚',
  drink: '🧃',
  sauce: '🧂',
  other: '🍽️',
}

const LEVEL_STYLE: Record<string, string> = {
  ok: 'bg-emerald-500/15 text-emerald-200 border-emerald-400/30',
  soon: 'bg-amber-500/15 text-amber-200 border-amber-400/30',
  today: 'bg-orange-500/20 text-orange-200 border-orange-400/40',
  over: 'bg-rose-500/20 text-rose-200 border-rose-400/40',
}

interface Props {
  item: FridgeItem
  onClick?: (item: FridgeItem) => void
  selected?: boolean
  /** 紧凑模式：只显示 emoji + 名称（冰箱架上用） */
  compact?: boolean
}

export default function FoodItem({ item, onClick, selected, compact }: Props) {
  const expires = expiryOf(item)
  const level = expiryLevel(expires)
  const left = daysLeft(expires)

  const badgeText = level === 'over' ? `过期 ${Math.abs(left)} 天` : level === 'today' ? '今天到期' : `剩 ${left} 天`

  if (compact) {
    return (
      <button
        type="button"
        onClick={() => onClick?.(item)}
        title={`${item.name} · ${item.qty}${item.unit} · ${badgeText}`}
        className={`flex w-full items-center gap-1.5 rounded-md border px-2 py-1 text-left text-xs transition ${
          selected ? 'border-white/60 bg-white/20' : 'border-white/10 bg-white/5 hover:bg-white/10'
        }`}
      >
        <span aria-hidden className="text-base leading-none">{CATEGORY_EMOJI[item.category]}</span>
        <span className="min-w-0 flex-1 truncate">{item.name}</span>
        {(level === 'over' || level === 'today') && (
          <span className={`shrink-0 rounded px-1 text-[10px] ${LEVEL_STYLE[level]}`}>{level === 'over' ? '过期' : '今天'}</span>
        )}
      </button>
    )
  }

  return (
    <button
      type="button"
      onClick={() => onClick?.(item)}
      className={`flex w-full items-center gap-2 rounded-lg border p-2 text-left transition ${
        selected ? 'border-white/60 bg-white/20' : 'border-white/10 bg-white/5 hover:bg-white/10'
      }`}
    >
      <span aria-hidden className="text-2xl leading-none">{CATEGORY_EMOJI[item.category]}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{item.name}</span>
        <span className="block text-xs text-white/50">
          {CATEGORY_LABELS[item.category]} · {item.qty}
          {item.unit}
          {item.status === 'pending' ? ' · 待放入' : ''}
        </span>
      </span>
      <span className={`shrink-0 rounded border px-1.5 py-0.5 text-[11px] ${LEVEL_STYLE[level]}`}>{badgeText}</span>
    </button>
  )
}

export { CATEGORY_EMOJI }
