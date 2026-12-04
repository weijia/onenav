/**
 * 日历时间线视图：按日期分组的垂直时间轴。
 *
 * 分组/过滤/排序的纯逻辑在 `calendar-model.buildTimelineGroups`，这里只负责渲染，
 * 编辑与删除复用月视图的同一套 draft / remove 回调，避免两套写库逻辑。
 */
import { useMemo, useState } from 'react'
import { ArrowDownUp, CalendarDays, Clock, Pencil, Trash2 } from 'lucide-react'
import { dateKeyToDate } from '@/lib/calendar-date'
import {
  buildTimelineGroups,
  categoryMeta,
  clockLabel,
  type CalendarEvent,
  type TimelineOptions,
} from '@/lib/calendar-model'

const WEEK_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

function weekdayLabel(date: string): string {
  const d = dateKeyToDate(date)
  return d ? WEEK_NAMES[d.getDay()] : ''
}

interface Props {
  events: CalendarEvent[]
  /** 顶部搜索框的关键词，与月视图共用 */
  query: string
  /** 首次读取本地库时为 true */
  loading?: boolean
  onJumpToDate: (date: string) => void
  onEdit: (event: CalendarEvent) => void
  onRemove: (event: CalendarEvent) => void
}

type Range = NonNullable<TimelineOptions['range']>
type Order = NonNullable<TimelineOptions['order']>

const RANGES: { id: Range; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'upcoming', label: '今天及以后' },
  { id: 'past', label: '已过去' },
]

export default function TimelineView({ events, query, loading = false, onJumpToDate, onEdit, onRemove }: Props) {
  const [range, setRange] = useState<Range>('all')
  const [order, setOrder] = useState<Order>('asc')
  const groups = useMemo(() => buildTimelineGroups(events, { range, order, query }), [events, range, order, query])
  const count = groups.reduce((sum, group) => sum + group.events.length, 0)

  return (
    <section className="rounded-xl bg-white/5 border border-white/10 p-4">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <CalendarDays className="mr-1 w-4 h-4 text-sky-300" />
          {RANGES.map((item) => (
            <button
              key={item.id}
              onClick={() => setRange(item.id)}
              aria-pressed={range === item.id}
              className={`rounded-full px-3 py-1 text-xs transition-colors ${
                range === item.id ? 'bg-sky-600 text-white' : 'bg-white/10 text-white/60 hover:bg-white/20'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs text-white/40">
            {groups.length} 天 · {count} 条事件{query.trim() ? ' · 已按搜索词过滤' : ''}
          </span>
          <button
            onClick={() => setOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'))}
            title="切换时间方向"
            className="flex items-center gap-1 rounded-lg bg-white/10 px-2 py-1 text-xs text-white/70 hover:bg-white/20"
          >
            <ArrowDownUp className="w-3.5 h-3.5" />
            {order === 'asc' ? '由远到近' : '由近到远'}
          </button>
        </div>
      </div>

      {groups.length === 0 ? (
        <p className="py-12 text-center text-sm text-white/40">
          {loading
            ? '正在读取本地事件…'
            : '没有符合条件的事件，试试切换筛选，或用「粘贴导入」添加几条。'}
        </p>
      ) : (
        <ol className="relative ml-2 space-y-6 border-l border-white/15 pl-6">
          {groups.map((group) => (
            <li key={group.date} className="relative">
              <span
                className={`absolute -left-[30px] top-2 h-3 w-3 rounded-full border-2 ${
                  group.isToday ? 'border-sky-300 bg-sky-400' : 'border-white/40 bg-slate-900'
                }`}
                aria-hidden="true"
              />
              {group.gapFromPrevious && (
                <p className="mb-2 text-[11px] text-white/35">{group.gapFromPrevious}</p>
              )}
              <button
                onClick={() => onJumpToDate(group.date)}
                title="在月视图中查看这一天"
                className="group flex flex-wrap items-baseline gap-2 text-left"
              >
                <span className={`text-base font-medium group-hover:text-sky-300 ${group.isToday ? 'text-sky-300' : ''}`}>
                  {group.date}
                </span>
                <span className="text-xs text-white/40">{weekdayLabel(group.date)}</span>
                {group.isToday && <span className="rounded bg-sky-500/20 px-1.5 py-0.5 text-[11px] text-sky-200">今天</span>}
                <span className="text-xs text-white/30">{group.events.length} 条</span>
              </button>

              <ul className="mt-2 space-y-2">
                {group.events.map((event) => (
                  <li
                    key={event.id}
                    className={`rounded-lg border border-white/10 bg-white/5 p-3 ${group.isPast ? 'opacity-75' : ''}`}
                  >
                    <div className="flex items-start gap-2">
                      <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: event.color }} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-start justify-between gap-2">
                          <span className="font-medium">{event.title}</span>
                          <span className="flex shrink-0 gap-1">
                            <button
                              onClick={() => onEdit(event)}
                              aria-label={`编辑「${event.title}」`}
                              className="rounded p-1 hover:bg-white/10"
                            >
                              <Pencil className="w-3.5 h-3.5 text-white/60" />
                            </button>
                            <button
                              onClick={() => onRemove(event)}
                              aria-label={`删除「${event.title}」`}
                              className="rounded p-1 hover:bg-white/10"
                            >
                              <Trash2 className="w-3.5 h-3.5 text-rose-300" />
                            </button>
                          </span>
                        </div>
                        <p className="mt-1 flex items-center gap-1 text-xs text-white/50">
                          <Clock className="w-3 h-3" /> {clockLabel(event)} · {categoryMeta(event.category).label}
                        </p>
                        {event.body && <p className="mt-2 whitespace-pre-wrap text-sm text-white/70">{event.body}</p>}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}
