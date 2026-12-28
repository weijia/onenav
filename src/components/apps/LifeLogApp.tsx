/**
 * 生活记录（LifeLog）：把「花费 / 价格 / 冰箱 / 就餐」统一到一个聚合视图里。
 *
 * 数据都在统一账本库 onenav-bookkeeping 里：
 *  - 读：`loadAllRecords`（记账）、`loadFridgeState`（冰箱单文档）、`readOrders`（点菜）；
 *  - 写：快速记一笔与导入都走各模块已暴露的存储函数（`putRecords` / `writeOrder` /
 *    `putEvent`），不新建第二套结构，也不绕开同步链路；
 *  - 卡片点击跳回原应用页面做复杂编辑；本页只删自己建的记录（`source: 'life'`）。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { FileUp, Filter, Loader2, Plus, RefreshCw, Settings2, Trash2 } from 'lucide-react'
import { loadAllRecords, removeRecord, type BookkeepingRecord } from '@/lib/bookkeeping-store'
import { BOOKKEEPING_SYNCED_EVENT } from '@/lib/bookkeeping-sync'
import { loadFridgeState } from '@/lib/fridge-db'
import { emptyFridgeState, type FridgeState } from '@/lib/fridge-model'
import type { DishOrder } from './dish-order/format'
import { deleteOrder, readOrders } from './dish-order/store'
import LedgerSyncPanel from './bookkeeping/LedgerSyncPanel'
import { buildAggregate, filterLogs, type AggLog, type LogSource } from './life-log/aggregate'
import LifeLogImportPanel from './life-log/LifeLogImportPanel'
import LifeLogQuickAdd from './life-log/LifeLogQuickAdd'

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

/**
 * 只有「生活记录自己建的记录」能在这个页面删（`source: 'life'`）。
 * 记账/冰箱/点菜的记录由各自应用写，这里删会绕过它们的写者，所以点卡片回原应用删。
 */
function isOwnRecord(log: AggLog): boolean {
  const raw = log.raw as { source?: string }
  return raw?.source === 'life' && (log.kind === 'tx' || log.kind === 'dish')
}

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

    // 点菜记录也在账本库里，直接读（本地 PouchDB，不需要快照兜底）
    let dish: DishOrder[] = []
    try {
      dish = await readOrders()
    } catch (e) {
      warns.push(`就餐记录读取失败：${String(e)}`)
    }
    setDishes(dish)

    setWarnings(warns)
    setLoading(false)
  }, [tick])

  useEffect(() => {
    void load()
  }, [load])

  // 记账、冰箱、点菜现在共用同一个账本库，一轮同步完成统一刷新
  useEffect(() => {
    const refresh = () => setTick((n) => n + 1)
    window.addEventListener(BOOKKEEPING_SYNCED_EVENT, refresh)
    return () => {
      window.removeEventListener(BOOKKEEPING_SYNCED_EVENT, refresh)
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

  /** 删除自己建的记录：记账类软删、点菜真删，其余类型不在这里删 */
  const onDelete = useCallback(async (log: AggLog) => {
    try {
      if (log.kind === 'tx') await removeRecord(log.raw as BookkeepingRecord)
      else if (log.kind === 'dish') await deleteOrder(log.raw as DishOrder)
      setTick((n) => n + 1)
    } catch (e) {
      setWarnings((prev) => [...prev, `删除失败：${e instanceof Error ? e.message : String(e)}`])
    }
  }, [])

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

        {/* 快速记一笔：只新建自己建的记录（source: life），复杂编辑仍回原应用 */}
        <details className="rounded-xl border border-white/10 bg-white/5 p-3">
          <summary className="flex cursor-pointer items-center gap-1.5 text-sm font-medium">
            <Plus className="h-4 w-4" /> 快速记一笔
          </summary>
          <div className="mt-3">
            <LifeLogQuickAdd onAdded={() => setTick((n) => n + 1)} />
          </div>
        </details>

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
              还没有匹配的记录。可以先用上方「快速记一笔」或「导入 / 照片识别」补数据，
              也可以去原应用录入（花费→记账、价格/冰箱→电子冰箱、就餐→点菜助手）。
            </div>
          )}

          {shown.map((log) => (
            <div
              key={log.id}
              role="button"
              tabIndex={0}
              onClick={() => {
                location.href = log.link
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') location.href = log.link
              }}
              className="block w-full cursor-pointer rounded-xl border border-white/10 bg-white/5 p-3 text-left transition hover:border-white/25 hover:bg-white/10"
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
                {isOwnRecord(log) && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      void onDelete(log)
                    }}
                    className="ml-1 shrink-0 rounded p-1 text-white/30 hover:bg-rose-500/20 hover:text-rose-200"
                    title="删除这条（生活记录建的记录，删除后同步给其它设备）"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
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

        {/* 数据同步：账本库一条同步组；点菜面板只用于导旧数据 */}
        <details className="rounded-xl border border-white/10 bg-white/5 p-3">
          <summary className="flex cursor-pointer items-center gap-1.5 text-sm font-medium">
            <Settings2 className="h-4 w-4" /> 数据同步（生活账本）
          </summary>
          <div className="mt-3 space-y-2">
            <LedgerSyncPanel
              title="生活账本（记账 / 冰箱 / 点菜 / 本页记录）"
              legacyImport
              onReady={() => setTick((n) => n + 1)}
            />
          </div>
        </details>

        <p className="pb-2 text-[11px] text-white/30">
          花费、价格、冰箱、就餐记录都存放在同一个「生活账本」库（onenav-bookkeeping）里，同步一次全部到位；
          本页做统一视图和快速录入，复杂编辑点开卡片回对应应用。
        </p>
      </div>
    </div>
  )
}
