/**
 * 电子冰箱的 3D 场景。
 *
 * 主视图是 three.js 的整机模型（可 360° 拖动旋转、开门看货架、点食物选中），
 * 见 `fridge3d/createScene.ts`；外观皮肤登记在 `fridge3d/skins.ts`，
 * 这里负责切换按钮与记忆用户选择（localStorage + URL ?skin=）。
 */
import { useEffect, useMemo, useState } from 'react'
import Fridge3D from './Fridge3D'
import { DEFAULT_SKIN_ID, FRIDGE_SKINS, getSkin } from './fridge3d/skins'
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

const SKIN_STORAGE_KEY = 'onenav-fridge-skin'

function isSkinId(value: string | null | undefined): value is string {
  return !!value && FRIDGE_SKINS.some((s) => s.id === value)
}

/** 皮肤优先级：URL 参数（方便分享/截图）> 上次选择 > 默认 */
function readInitialSkin(): string {
  if (typeof window === 'undefined') return DEFAULT_SKIN_ID
  const fromUrl = new URLSearchParams(window.location.search).get('skin')
  if (isSkinId(fromUrl)) return fromUrl
  try {
    const saved = window.localStorage.getItem(SKIN_STORAGE_KEY)
    if (isSkinId(saved)) return saved
  } catch {
    /* 隐私模式下 localStorage 可能不可用，忽略即可 */
  }
  return DEFAULT_SKIN_ID
}

export default function FridgeScene({ items, open, onToggle, onSelect, selectedId }: Props) {
  const [skinId, setSkinId] = useState<string>(readInitialSkin)
  const skin = useMemo(() => getSkin(skinId), [skinId])
  const inFridge = items.filter((i) => i.status === 'in')

  useEffect(() => {
    try {
      window.localStorage.setItem(SKIN_STORAGE_KEY, skinId)
    } catch {
      /* 存不下就算了，不影响本次浏览 */
    }
    const url = new URL(window.location.href)
    url.searchParams.set('skin', skinId)
    window.history.replaceState(null, '', url.toString())
  }, [skinId])

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={onToggle}
          className="rounded-lg bg-cyan-600 px-3 py-1.5 text-sm font-medium hover:bg-cyan-500"
        >
          {open ? '关门' : '开门'}
        </button>

        <div className="flex items-center gap-1.5" role="group" aria-label="冰箱外观">
          <span className="text-xs text-white/40">外观</span>
          {FRIDGE_SKINS.map((s) => {
            const active = s.id === skinId
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => setSkinId(s.id)}
                title={s.hint}
                aria-pressed={active}
                className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition ${
                  active
                    ? 'border-white/60 bg-white/15 text-white'
                    : 'border-white/15 bg-white/5 text-white/60 hover:bg-white/10'
                }`}
              >
                <span className="h-2.5 w-2.5 rounded-full" style={{ background: s.swatch }} />
                {s.name}
              </button>
            )
          })}
        </div>

        <span className="text-xs text-white/50">已放入 {inFridge.length} 条 · 点 3D 里的食物可取出或换间室</span>
      </div>

      <Fridge3D
        items={items}
        open={open}
        selectedId={selectedId}
        skin={skin}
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
