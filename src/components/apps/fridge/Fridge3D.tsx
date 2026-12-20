/**
 * 3D 冰箱视图的 React 外壳。
 *
 * 只做三件事：把容器 div 交给 three 场景、把 props 变更派发给场景句柄、卸载时销毁。
 * three 走动态 import，主页与其它小应用都不会因此变大，只有打开冰箱页才下载这个 chunk。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { FridgeCategory, FridgeItem } from '@/lib/fridge-model'
import type { FridgeSceneHandle, FridgeSceneItem } from './fridge3d/createScene'
import type { FridgeSkin } from './fridge3d/skins'

interface Props {
  items: FridgeItem[]
  open: boolean
  selectedId?: string | null
  /** 外观皮肤，切换时只改材质颜色，不重建场景 */
  skin: FridgeSkin
  onToggle: () => void
  onSelect: (item: FridgeItem) => void
}

const CATEGORY_EMOJI: Record<FridgeCategory, string> = {
  vegetable: '🥬',
  fruit: '🍎',
  dairy: '🥛',
  meat: '🥩',
  frozen: '🧊',
  cooked: '🍱',
  egg: '🥚',
  drink: '🥤',
  sauce: '🧂',
  other: '📦',
}

export default function Fridge3D({ items, open, selectedId, skin, onToggle, onSelect }: Props) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const handleRef = useRef<FridgeSceneHandle | null>(null)
  const [ready, setReady] = useState(false)
  const [failed, setFailed] = useState(false)

  const sceneItems = useMemo<FridgeSceneItem[]>(
    () =>
      items
        .filter((i) => i.status === 'in')
        .map((i) => ({
          id: i.id,
          name: i.name,
          emoji: CATEGORY_EMOJI[i.category] ?? '📦',
          zone: i.zone,
          selected: selectedId === i.id,
        })),
    [items, selectedId],
  )

  // 回调放 ref 里，场景只建一次，后续 props 变更走 setItems / setOpen
  const itemsRef = useRef(sceneItems)
  const openRef = useRef(open)
  const toggleRef = useRef(onToggle)
  const selectRef = useRef(onSelect)
  itemsRef.current = sceneItems
  openRef.current = open
  toggleRef.current = onToggle
  selectRef.current = onSelect

  const itemIndex = useMemo(() => new Map(items.map((i) => [i.id, i])), [items])
  const itemIndexRef = useRef(itemIndex)
  itemIndexRef.current = itemIndex

  const skinIdRef = useRef(skin.id)
  skinIdRef.current = skin.id

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    let disposed = false
    let handle: FridgeSceneHandle | null = null

    void import('./fridge3d/createScene')
      .then(({ createFridgeScene }) => {
        if (disposed) return
        handle = createFridgeScene(host, {
          open: openRef.current,
          skinId: skinIdRef.current,
          onToggle: () => toggleRef.current(),
          onSelect: (id) => {
            const item = itemIndexRef.current.get(id)
            if (item) selectRef.current(item)
          },
        })
        handleRef.current = handle
        handle.setItems(itemsRef.current)
        setReady(true)
      })
      .catch((error: unknown) => {
        console.error('[fridge3d] 初始化失败', error)
        if (!disposed) setFailed(true)
      })

    return () => {
      disposed = true
      handle?.dispose()
      handleRef.current = null
    }
  }, [])

  useEffect(() => {
    handleRef.current?.setItems(sceneItems)
  }, [sceneItems])

  useEffect(() => {
    handleRef.current?.setOpen(open)
  }, [open])

  useEffect(() => {
    handleRef.current?.setSkin(skin.id)
  }, [skin.id])

  return (
    <div
      className="relative overflow-hidden rounded-3xl border border-white/15 shadow-2xl"
      style={{ background: `radial-gradient(120% 90% at 50% 0%, ${skin.stageFrom}, ${skin.stageTo})` }}
    >
      <div ref={hostRef} className="h-[380px] w-full sm:h-[520px]" />

      {!ready && !failed && (
        <div className="pointer-events-none absolute inset-0 grid place-items-center text-xs text-white/50">
          正在加载 3D 场景…
        </div>
      )}
      {failed && (
        <div className="absolute inset-0 grid place-items-center px-6 text-center text-xs text-white/60">
          当前浏览器没能创建 WebGL 上下文，3D 视图不可用；下面的间室列表仍可正常使用。
        </div>
      )}

      <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between gap-2 bg-gradient-to-t from-black/55 to-transparent px-3 py-2 text-[11px] text-white/55">
        <span>拖动旋转 · 点门开合 · 点食物查看</span>
        <span className="hidden text-white/40 sm:inline">滚轮/双指缩放 · 双击复位 · 可绕机一周</span>
      </div>
    </div>
  )
}
