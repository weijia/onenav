/**
 * 电子冰箱主页面：3D 冰箱场景 + 侧栏（新增/待放入/到期提醒/导入/数据同步组）。
 *
 * 数据链路：统一账本库 `onenav-bookkeeping` 的单文档 `bk:fridge-state`
 * → zen-fs-pouch-sync（与记账、点菜共用同一个数据同步组）。
 * 页面只依赖 @/lib/fridge-* 的纯函数与存储层，不直接碰 zen-fs。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { loadFridgeState, saveFridgeState } from '@/lib/fridge-db'
// 冰箱数据现在在统一账本库里，同步由记账链路统一驱动
import { BOOKKEEPING_SYNCED_EVENT, scheduleBookkeepingSync } from '@/lib/bookkeeping-sync'
import {
  CATEGORY_LABELS,
  FRIDGE_ZONES,
  createId,
  emptyFridgeState,
  expiryOf,
  expiryLevel,
  todayISO,
  type FridgeCategory,
  type FridgeItem,
  type FridgeState,
  type FridgeZone,
} from '@/lib/fridge-model'
import { mergeImport, type MergeMode, type FridgeImportSuccess } from '@/lib/fridge-import'
import FridgeScene from './fridge/FridgeScene'
import FoodItem from './fridge/FoodItem'
import ImportPanel from './fridge/ImportPanel'
import PriceComparePanel from './fridge/PriceComparePanel'
import LedgerSyncPanel from './bookkeeping/LedgerSyncPanel'

const CATEGORY_OPTIONS = Object.entries(CATEGORY_LABELS) as [FridgeCategory, string][]

export default function FridgeApp() {
  const [state, setState] = useState<FridgeState>(() => emptyFridgeState())
  const [loaded, setLoaded] = useState(false)
  const [open, setOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [compareOpen, setCompareOpen] = useState(false)
  const [selected, setSelected] = useState<FridgeItem | null>(null)
  const [hint, setHint] = useState('')

  const reload = useCallback(async () => {
    const next = await loadFridgeState()
    setState(next)
    setLoaded(true)
  }, [])

  useEffect(() => {
    void reload()
    const onSynced = () => void reload()
    window.addEventListener(BOOKKEEPING_SYNCED_EVENT, onSynced)
    return () => window.removeEventListener(BOOKKEEPING_SYNCED_EVENT, onSynced)
  }, [reload])

  const persist = useCallback((next: FridgeState) => {
    const stamped = { ...next, updatedAt: new Date().toISOString() }
    setState(stamped)
    void saveFridgeState(stamped)
      .then(() => scheduleBookkeepingSync())
      .catch((e) => setHint(`保存失败：${String(e)}`))
  }, [])

  const pending = useMemo(() => state.items.filter((i) => i.status === 'pending'), [state.items])
  const inFridge = useMemo(() => state.items.filter((i) => i.status === 'in'), [state.items])

  const reminders = useMemo(() => {
    return inFridge
      .map((item) => ({ item, expires: expiryOf(item), level: expiryLevel(expiryOf(item)) }))
      .filter((x) => x.level === 'over' || x.level === 'today' || x.level === 'soon')
      .sort((a, b) => (a.expires < b.expires ? -1 : 1))
  }, [inFridge])

  // —— 新增表单 ——
  const [name, setName] = useState('')
  const [category, setCategory] = useState<FridgeCategory>('other')
  const [zone, setZone] = useState<FridgeZone>('cold')
  const [qty, setQty] = useState('1')
  const [unit, setUnit] = useState('份')
  const [expiresAt, setExpiresAt] = useState('')

  function addItem() {
    const trimmed = name.trim()
    if (!trimmed) {
      setHint('先填食物名称')
      return
    }
    const n = Number(qty)
    if (!Number.isFinite(n) || n <= 0) {
      setHint('数量要大于 0')
      return
    }
    const item: FridgeItem = {
      id: createId('fi'),
      name: trimmed,
      category,
      zone,
      status: 'in',
      qty: n,
      unit: unit.trim() || '份',
      addedAt: new Date().toISOString(),
      expiresAt: expiresAt || null,
      source: '手动',
    }
    persist({ ...state, items: [...state.items, item] })
    setName('')
    setQty('1')
    setExpiresAt('')
    setHint(`已放入：${trimmed}`)
  }

  function takeOut(item: FridgeItem) {
    persist({ ...state, items: state.items.filter((i) => i.id !== item.id) })
    setSelected((cur) => (cur?.id === item.id ? null : cur))
    setHint(`已取出：${item.name}`)
  }

  function moveTo(item: FridgeItem, target: FridgeZone) {
    persist({
      ...state,
      items: state.items.map((i) =>
        i.id === item.id ? { ...i, zone: target, status: 'in' as const, addedAt: i.addedAt } : i,
      ),
    })
    setHint(`已移到：${FRIDGE_ZONES.find((z) => z.id === target)?.label ?? target}`)
  }

  function applyImport(result: FridgeImportSuccess, mode: MergeMode) {
    const res = mergeImport(state, result, mode)
    persist(res.state)
    return { added: res.added, updated: res.updated, skipped: res.skipped }
  }

  return (
    <div className="h-full overflow-y-auto p-3 sm:p-4">
      <div className="mx-auto grid max-w-6xl gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(320px,1fr)]">
        {/* 左：冰箱场景 */}
        <section className="space-y-3">
          <FridgeScene
            items={state.items}
            open={open}
            onToggle={() => setOpen((v) => !v)}
            onSelect={(item) => setSelected((cur) => (cur?.id === item.id ? null : item))}
            selectedId={selected?.id ?? null}
          />

          {selected && (
            <div className="rounded-xl border border-white/15 bg-white/5 p-3 text-sm">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="font-medium">{selected.name}</p>
                  <p className="text-xs text-white/50">
                    {CATEGORY_LABELS[selected.category]} · {selected.qty}
                    {selected.unit} · 放入于 {selected.addedAt.slice(0, 10)} · 到期 {expiryOf(selected)}
                    {selected.source ? ` · 来源 ${selected.source}` : ''}
                  </p>
                </div>
                <button type="button" onClick={() => setSelected(null)} className="text-white/40 hover:text-white">
                  关闭
                </button>
              </div>
              <div className="mt-2 flex flex-wrap gap-2">
                {FRIDGE_ZONES.filter((z) => z.id !== selected.zone).map((z) => (
                  <button
                    key={z.id}
                    type="button"
                    onClick={() => moveTo(selected, z.id)}
                    className="rounded bg-white/10 px-2.5 py-1 text-xs hover:bg-white/20"
                  >
                    移到{z.label}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => takeOut(selected)}
                  className="rounded bg-rose-600/80 px-2.5 py-1 text-xs hover:bg-rose-500"
                >
                  取出
                </button>
              </div>
            </div>
          )}

          {reminders.length > 0 && (
            <div className="rounded-xl border border-amber-400/30 bg-amber-500/10 p-3">
              <p className="text-sm font-medium text-amber-200">到期提醒（{reminders.length}）</p>
              <ul className="mt-1 space-y-1 text-xs text-amber-100/80">
                {reminders.slice(0, 6).map(({ item, expires, level }) => (
                  <li key={item.id}>
                    {level === 'over' ? '已过期' : level === 'today' ? '今天到期' : '3 天内到期'}：{item.name}（{expires}）
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>

        {/* 右：侧栏 */}
        <aside className="space-y-3">
          {!loaded && <p className="text-xs text-white/40">正在读取本地冰箱数据…</p>}

          {pending.length > 0 && (
            <div className="rounded-xl border border-white/15 bg-white/5 p-3">
              <p className="text-sm font-medium">待放入（{pending.length}）</p>
              <ul className="mt-2 space-y-1.5">
                {pending.map((item) => (
                  <li key={item.id} className="space-y-1">
                    <FoodItem item={item} onClick={() => setSelected(item)} />
                    <div className="flex flex-wrap gap-1">
                      {FRIDGE_ZONES.map((z) => (
                        <button
                          key={z.id}
                          type="button"
                          onClick={() => moveTo(item, z.id)}
                          className="rounded bg-white/10 px-2 py-0.5 text-[11px] hover:bg-white/20"
                        >
                          放入{z.label}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => takeOut(item)}
                        className="rounded bg-white/10 px-2 py-0.5 text-[11px] text-rose-200 hover:bg-white/20"
                      >
                        忽略
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <details className="rounded-xl border border-white/15 bg-white/5 p-3" open>
            <summary className="cursor-pointer text-sm font-medium">手动放入</summary>
            <div className="mt-2 grid grid-cols-2 gap-2 text-sm">
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="名称，如 鲜牛奶"
                className="col-span-2 rounded border border-white/10 bg-black/30 px-2 py-1.5 outline-none focus:border-white/30"
              />
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value as FridgeCategory)}
                className="rounded border border-white/10 bg-black/30 px-2 py-1.5"
              >
                {CATEGORY_OPTIONS.map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
              <select
                value={zone}
                onChange={(e) => setZone(e.target.value as FridgeZone)}
                className="rounded border border-white/10 bg-black/30 px-2 py-1.5"
              >
                {FRIDGE_ZONES.map((z) => (
                  <option key={z.id} value={z.id}>
                    {z.label}
                  </option>
                ))}
              </select>
              <input
                value={qty}
                onChange={(e) => setQty(e.target.value)}
                inputMode="decimal"
                className="rounded border border-white/10 bg-black/30 px-2 py-1.5"
              />
              <input
                value={unit}
                onChange={(e) => setUnit(e.target.value)}
                placeholder="单位"
                className="rounded border border-white/10 bg-black/30 px-2 py-1.5"
              />
              <input
                type="date"
                value={expiresAt}
                onChange={(e) => setExpiresAt(e.target.value)}
                className="col-span-2 rounded border border-white/10 bg-black/30 px-2 py-1.5"
                title="不填就按品类默认天数算"
              />
              <button
                type="button"
                onClick={addItem}
                className="col-span-2 rounded bg-cyan-600 px-3 py-1.5 font-medium hover:bg-cyan-500"
              >
                放入冰箱（到期日可留空）
              </button>
            </div>
          </details>

          <details
            className="rounded-xl border border-white/15 bg-white/5 p-3"
            open={importOpen}
            onToggle={(e) => setImportOpen(e.currentTarget.open)}
          >
            <summary className="cursor-pointer text-sm font-medium">导入（JSON / Agent 订单）</summary>
            {/* 展开后才挂载：剪贴板只在用户真正打开面板时看一眼，不在页面加载时偷读 */}
            {importOpen && (
              <div className="mt-2">
                <ImportPanel onApply={applyImport} />
              </div>
            )}
          </details>

          {/* 比价：只在真正展开时读账本库（loadAllRecords 会扫整个 bk: 区间） */}
          <details
            className="rounded-xl border border-white/15 bg-white/5 p-3"
            open={compareOpen}
            onToggle={(e) => setCompareOpen(e.currentTarget.open)}
          >
            <summary className="cursor-pointer text-sm font-medium">比价（同一商品的历史价）</summary>
            {compareOpen && (
              <div className="mt-2">
                <PriceComparePanel />
              </div>
            )}
          </details>

          <LedgerSyncPanel title="数据同步组（生活账本）" onReady={() => void reload()} />

          {hint && <p className="text-xs text-white/60">{hint}</p>}
          <p className="text-[11px] text-white/40">
            今日 {todayISO()} · 共 {state.items.length} 条（冰箱内 {inFridge.length}，待放入 {pending.length}）
          </p>
        </aside>
      </div>
    </div>
  )
}
