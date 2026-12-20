/**
 * 电子冰箱的 3D 场景。
 *
 * 主视图是 three.js 的整机模型（可 360° 拖动旋转、开门看货架、点食物选中），
 * 见 `fridge3d/createScene.ts`；下方保留三个间室的数量条，作为选中/取出的快速入口。
 */
import Fridge3D from './Fridge3D'
import { FRIDGE_ZONES, type FridgeItem } from '@/lib/fridge-model'

interface Props {
  items: FridgeItem[]
  open: boolean
  onToggle: () => void
  onSelect: (item: FridgeItem) => void
  selectedId?: string | null
}

const ZONE_TONE: Record<string, string> = {
  cold: 'text-sky-200 border-sky-300/30 bg-sky-400/10',
  crisper: 'text-emerald-200 border-emerald-300/30 bg-emerald-400/10',
  freezer: 'text-indigo-200 border-indigo-300/30 bg-indigo-400/10',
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
        <span className="text-xs text-white/50">已放入 {inFridge.length} 条 · 点 3D 里的食物可取出或换间室</span>
      </div>

      <Fridge3D
        items={items}
        open={open}
        selectedId={selectedId}
        onToggle={onToggle}
        onSelect={onSelect}
      />

      <div className="grid gap-2 sm:grid-cols-3">
        {FRIDGE_ZONES.map((zone) => {
          const zoneItems = inFridge.filter((i) => i.zone === zone.id)
          return (
            <div key={zone.id} className={`rounded-xl border p-2 ${ZONE_TONE[zone.id] ?? 'border-white/15 bg-white/5'}`}>
              <p className="flex items-baseline justify-between text-xs font-semibold">
                <span>{zone.label}</span>
                <span className="font-normal opacity-70">{zoneItems.length} 条</span>
              </p>
              <p className="mt-0.5 truncate text-[11px] text-white/45" title={zoneItems.map((i) => i.name).join('、')}>
                {zoneItems.length ? zoneItems.map((i) => i.name).join('、') : zone.hint}
              </p>
            </div>
          )
        })}
      </div>
    </div>
  )
}
