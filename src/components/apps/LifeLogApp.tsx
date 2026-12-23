/**
 * 生活记录（LifeLog）：把「花费 / 价格 / 冰箱」三类数据统一到一个聚合视图里。
 *
 * 边界（严格不侵入原模块）：
 *  - 只读各自的存储层：`loadAllRecords`（记账独立库）、`loadFridgeState`（冰箱单文档）、
 *    `readOrders` / 快照（点菜助手数据组）；
 *  - 写入只走各模块已暴露的存储函数（见 LifeLogImportPanel），不改数据结构与同步链路；
 *  - 卡片点击跳回原应用页面，详情 / 编辑仍在原模块里完成。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { FileUp, Filter, Loader2, RefreshCw, Settings2 } from 'lucide-react'
import { loadAllRecords, type BookkeepingRecord } from '@/lib/bookkeeping-store'
import { BOOKKEEPING_SYNCED_EVENT } from '@/lib/bookkeeping-sync'
import { loadFridgeState } from '@/lib/fridge-db'
import { FRIDGE_SYNCED_EVENT } from '@/lib/fridge-sync'
import { emptyFridgeState, type FridgeState } from '@/lib/fridge-model'
import type { DishOrder } from './dish-order/format'
import { readOrdersSnapshot } from './dish-order/cache'
import { isDishGroupReady, readOrders } from './dish-order/store'
import BookkeepingSyncPanel from './bookkeeping/BookkeepingSyncPanel'
import FridgeSyncPanel from './fridge/FridgeSyncPanel'
import DishOrderSyncPanel from './dish-order/DishOrderSyncPanel'
import { buildAggregate, filterLogs, type AggLog, type LogSource } from './life-log/aggregate'
import LifeLogImportPanel from './life-log/LifeLogImportPanel'

const SOURCE_META: Record<LogSource, { label: string; chip: string }> = {
  expense: { label: '花费', chip: 'bg-emerald-500/20 text-emerald-200' },
  price: { label: '价格', chip: 'bg-sky-500/20 text-sky-200' },
  fridge: { label: '冰箱', chip: 'bg-cyan-500/20 text-cyan-200' },
}

const KIND_LABEL: Record<AggLog['kind'], string> = {
  tx: '流水',
  order: '订单',
  dish: '就餐',
  price: '价格',
  fridge: '冰箱',
}

const PAGE_STEP = 100

export default function LifeLogApp() {
  const [bookkeeping, setBookkeeping] = useState<BookkeepingRecord[]>([])
  const [fridge, setFridge] = useState<FridgeState>(() => emptyFridgeState())
  const [dishes, setDishes] = useState<DishOrder[]>([])
  const [loading, setLoading] = useState(true)
  const [warnings, setWarnings] = useState<string[]>([])
  const [tick, setTick] = useState(0)

  // 筛选
  const [sources, setSources] = useState<LogSource[]>(['expense', 'price', 'fridge'])
  const [query, setQuery] = useState('')
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const [visible, setVisible] = useState(PAGE_STEP)

  const load = useCallback(async () => {
    setLoading(true)
    const warns: string[] = []

    const [bkRes, frRes] = await Promise.allSettled([loadAllRecords(), loadFridgeState()])
    if (bkRes.status === 'fulfilled') setBookkeeping(bkRes.value)
    else warns.push(`花费数据读取失败：${String(bkRes.reason)}`)

    if (frRes.status === 'fulfilled') setFridge(frRes.value)
    else warns.push(`冰箱数据读取失败：${String(frRes.reason)}`)

    // 点菜记录在数据组里：已连接读实时数据，未连接先用本机快照，避免整块空白
    let dish: DishOrder[] = []
    if (isDishGroupReady()) {
      try {
        dish = await readOrders()
      } catch (e) {
        warns.push(`就餐记录读取失败：${String(e)}`)
      }
    }
    if (dish.length === 0) {
      try {
        const snap = await readOrdersSnapshot('all')
        if (snap?.orders.length) dish = snap.orders
      } catch {
        /* 快照不可用就当没有 */
      }
    }
    setDishes(dish)

    setWarnings(warns)
    setLoading(false)
  }, [tick])

  useEffect(() => {
    void load()
  }, [load])

  // 三个模块各自同步完成后刷新聚合视图
  useEffect(() => {
    const refresh = () => setTick((n) => n + 1)
    window.addEventListener(BOOKKEEPING_SYNCED_EVENT, refresh)
    window.addEventListener(FRIDGE_SYNCED_EVENT, refresh)
    return () => {
      window.removeEventListener(BOOKKEEPING_SYNCED_EVENT, refresh)
      window.removeEventListener(FRIDGE_SYNCED_EVENT, refresh)
    }
  }, [])

  const allLogs = useMemo(
    () => buildAggregate({ bookkeeping, fridge: fridge.items, dishes }),
    [bookkeeping, fridge.items, dishes],
  )

  const list = useMemo(
    () => filterLogs(allLogs, { sources, query: query.trim(), start, end }),
    [allLogs, sources, query, start, end],
  )

  const shown = list.slice(0, visible)

  const stats = useMemo(() => {
    const spend = list
      .filter((l) => l.source === 'expense' && l.direction !== 'income')
      .reduce((sum, l) => sum + (l.amount ?? 0), 0)
    return {
      total: list.length,
      spend: Math.round(spend * 100) / 100,
      counts: {
        expense: list.filter((l) => l.source === 'expense').length,
        price: list.filter((l) => l.source === 'price').length,
        fridge: list.filter((l) => l.source === 'fridge').length,
      },
    }
  }, [list])

  function toggleSource(s: LogSource) {
    setSources((cur) => (cur.includes(s) ? cur.filter((x) => x !== s) : [...cur, s]))
    setVisible(PAGE_STEP)
  }

  return (
    <div className="h-full overflow-y-auto p-3 sm:p-4">
      <div className="mx-auto max-w-4xl space-y-4">
        {/* 概览 */}
        <div className="rounded-xl border border-white/10 bg-white/5 p-3">
          <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm">
            <span className="text-white/80">
              共 <b className="text-white">{stats.total}</b> 条
            </span>
            <span className="text-white/50">花费 {stats.counts.expense}</span>
            <span className="text-white/50">价格 {stats.counts.price}</span>
            <span className="text-white/50">冰箱 {stats.counts.fridge}</span>
            <span className="text-emerald-200">支出合计 ¥{stats.spend}</span>
            <button
              type="button"
              onClick={() => setTick((n) => n + 1)}
              className="ml-auto flex items-center gap-1 rounded bg-white/10 px-2 py-1 text-xs hover:bg-white/20"
              title="重新读取三类数据"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> 刷新
            </button>
          </div>
          {warnings.length > 0 && (
            <ul className="mt-2 space-y-0.5 text-[11px] text-amber-200/80">
              {warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          )}
        </div>

        {/* 筛选 */}
        <div className="space-y-2 rounded-xl border border-white/10 bg-white/5 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <Filter className="h-4 w-4 text-white/40" />
            {(Object.keys(SOURCE_META) as LogSource[]).map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => toggleSource(s)}
                className={`rounded-lg px-2.5 py-1 text-xs transition ${
                  sources.includes(s) ? SOURCE_META[s].chip : 'bg-white/5 text-white/35 line-through'
                }`}
              >
                {SOURCE_META[s].label}
              </button>
            ))}
            <input
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                setVisible(PAGE_STEP)
              }}
              placeholder="搜索名称 / 备注 / 金额"
              className="min-w-[9rem] flex-1 rounded border border-white/10 bg-black/30 px-2 py-1 text-sm outline-none focus:border-white/30"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-white/50">
            <input
              type="date"
              value={start}
              onChange={(e) => setStart(e.target.value)}
              className="rounded border border-white/10 bg-black/30 px-2 py-1 text-white/80"
            />
            <span>至</span>
            <input
              type="date"
              value={end}
              onChange={(e) => setEnd(e.target.value)}
              className="rounded border border-white/10 bg-black/30 px-2 py-1 text-white/80"
            />
            {(start || end || query) && (
              <button
                type="button"
                onClick={() => {
                  setStart('')
                  setEnd('')
                  setQuery('')
                }}
                className="rounded bg-white/10 px-2 py-1 hover:bg-white/20"
              >
                清空
              </button>
            )}
          </div>
        </div>

        {/* 导入 */}
        <details className="rounded-xl border border-white/10 bg-white/5 p-3">
          <summary className="flex cursor-pointer items-center gap-1.5 text-sm font-medium">
            <FileUp className="h-4 w-4" /> 导入 / 照片识别
          </summary>
          <div className="mt-3">
            <LifeLogImportPanel onImported={() => setTick((n) => n + 1)} />
          </div>
        </details>

        {/* 聚合列表 */}
        <div className="space-y-2">
          {loading && list.length === 0 && (
            <p className="flex items-center gap-2 text-xs text-white/40">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> 正在读取花费 / 冰箱 / 就餐数据…
            </p>
          )}
          {!loading && list.length === 0 && (
            <div className="rounded-xl border border-white/10 bg-white/5 p-4 text-sm text-white/50">
              还没有匹配的记录。可以先用上方「导入 / 照片识别」补数据，或到原应用录入；
              就餐记录需要先在下方「数据同步」里连上点菜助手的数据组。
            </div>
          )}

          {shown.map((log) => (
            <button
              key={log.id}
              type="button"
              onClick={() => {
                location.href = log.link
              }}
              className="block w-full rounded-xl border border-white/10 bg-white/5 p-3 text-left transition hover:border-white/25 hover:bg-white/10"
            >
              <div className="flex items-start gap-2">
                <span className={`mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-[11px] ${SOURCE_META[log.source].chip}`}>
                  {SOURCE_META[log.source].label} · {KIND_LABEL[log.kind]}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-white/90">{log.title}</p>
                  {log.subtitle && <p className="truncate text-xs text-white/45">{log.subtitle}</p>}
                </div>
                <div className="shrink-0 text-right">
                  {log.amount != null && (
                    <p className={`text-sm ${log.direction === 'income' ? 'text-emerald-300' : 'text-white/85'}`}>
                      {log.direction === 'income' ? '+' : '−'}¥{log.amount}
                    </p>
                  )}
                  <p className="text-[11px] text-white/35">{log.date || '无日期'}</p>
                </div>
              </div>
            </button>
          ))}

          {list.length > shown.length && (
            <button
              type="button"
              onClick={() => setVisible((n) => n + PAGE_STEP)}
              className="w-full rounded-lg bg-white/10 py-2 text-xs text-white/70 hover:bg-white/20"
            >
              再看 {Math.min(PAGE_STEP, list.length - shown.length)} 条（剩余 {list.length - shown.length}）
            </button>
          )}
        </div>

        {/* 数据同步：复用三个原面板，不另建同步逻辑 */}
        <details className="rounded-xl border border-white/10 bg-white/5 p-3">
          <summary className="flex cursor-pointer items-center gap-1.5 text-sm font-medium">
            <Settings2 className="h-4 w-4" /> 数据同步（记账 / 冰箱 / 点菜助手）
          </summary>
          <div className="mt-3 space-y-2">
            <BookkeepingSyncPanel onReady={() => setTick((n) => n + 1)} />
            <FridgeSyncPanel onReady={() => setTick((n) => n + 1)} />
            <DishOrderSyncPanel onReady={() => setTick((n) => n + 1)} />
          </div>
        </details>

        <p className="pb-2 text-[11px] text-white/30">
          三类记录仍分别存放在原模块里，本页只是统一视图；详情与编辑请点开卡片回到对应应用。
        </p>
      </div>
    </div>
  )
}
