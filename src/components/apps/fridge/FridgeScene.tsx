/**
 * 电子冰箱的 3D 场景（纯 CSS 3D，无 three.js）。
 *
 * 做法：一个 `perspective` 容器 + 左侧为原点的门板，开门时 `rotateY(-105deg)`，
 * 门后面用三块「层架」表示冷藏室 / 果蔬抽屉 / 冷冻室，食物卡片按间室摆放。
 * 不引渲染循环，也不做拖拽 —— 换间室/取出通过点选条目后的操作菜单完成（移动端更好点）。
 */
import FoodItem from './FoodItem'
import { FRIDGE_ZONES, type FridgeItem, type FridgeZone } from '@/lib/fridge-model'

interface Props {
  items: FridgeItem[]
  open: boolean
  onToggle: () => void
  onSelect: (item: FridgeItem) => void
  selectedId?: string | null
}

const ZONE_STYLE: Record<FridgeZone, { shelf: string; label: string }> = {
  cold: { shelf: 'from-sky-100/10 to-sky-300/5', label: 'text-sky-200' },
  crisper: { shelf: 'from-emerald-100/10 to-emerald-300/5', label: 'text-emerald-200' },
  freezer: { shelf: 'from-indigo-100/10 to-indigo-300/5', label: 'text-indigo-200' },
}

export default function FridgeScene({ items, open, onToggle, onSelect, selectedId }: Props) {
  const inFridge = items.filter((i) => i.status === 'in')

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <button
          type="button"
          onClick={onToggle}
          className="rounded-lg bg-cyan-600 px-3 py-1.5 text-sm font-medium hover:bg-cyan-500"
        >
          {open ? '关门' : '开门'}
        </button>
        <span className="text-xs text-white/50">已放入 {inFridge.length} 条 · 点条目可取出或换间室</span>
      </div>

      <div className="relative" style={{ perspective: '1400px' }}>
        <div className="relative overflow-hidden rounded-3xl border border-white/15 bg-gradient-to-b from-slate-700 to-slate-900 p-4 shadow-2xl">
          {/* 内部：三间室层架 */}
          <div className="space-y-3 rounded-2xl bg-gradient-to-b from-slate-900/80 to-slate-950/80 p-3">
            {FRIDGE_ZONES.map((zone) => {
              const zoneItems = inFridge.filter((i) => i.zone === zone.id)
              const style = ZONE_STYLE[zone.id]
              return (
                <section key={zone.id} aria-label={zone.label}>
                  <div className="mb-1 flex items-baseline justify-between">
                    <h3 className={`text-xs font-semibold ${style.label}`}>
                      {zone.label}
                      <span className="ml-2 font-normal text-white/40">{zoneItems.length} 条</span>
                    </h3>
                    <span className="text-[10px] text-white/30">{zone.hint}</span>
                  </div>
                  <div className={`min-h-[72px] rounded-xl border border-white/10 bg-gradient-to-r ${style.shelf} p-2`}>
                    {zoneItems.length === 0 ? (
                      <p className="py-4 text-center text-xs text-white/30">空</p>
                    ) : (
                      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                        {zoneItems.map((item) => (
                          <FoodItem
                            key={item.id}
                            item={item}
                            compact
                            selected={selectedId === item.id}
                            onClick={onSelect}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                </section>
              )
            })}
          </div>

          {/* 门板：盖在最上层，开门时以左边缘为轴转出去 */}
          <button
            type="button"
            onClick={onToggle}
            aria-label={open ? '关上门' : '打开门'}
            className="absolute inset-0 z-20 origin-left rounded-3xl border border-white/20 bg-gradient-to-br from-slate-500 via-slate-600 to-slate-800 transition-transform duration-500 ease-out"
            style={{
              transform: open ? 'rotateY(-105deg)' : 'rotateY(0deg)',
              transformStyle: 'preserve-3d',
              backfaceVisibility: 'hidden',
              boxShadow: open ? 'inset 0 0 60px rgba(0,0,0,.5)' : '0 18px 40px rgba(0,0,0,.45)',
            }}
          >
            <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 text-center">
              <span className="block text-4xl" aria-hidden>
                🧊
              </span>
              <span className="mt-1 block text-sm font-medium tracking-wide text-white/80">电子冰箱</span>
              <span className="mt-1 block text-[11px] text-white/45">{open ? '点门板关门' : '点门板开门'}</span>
            </span>
            {/* 门把手 */}
            <span className="absolute right-3 top-1/2 h-16 w-2 -translate-y-1/2 rounded-full bg-white/30" aria-hidden />
          </button>
        </div>
      </div>
    </div>
  )
}
