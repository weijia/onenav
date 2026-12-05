import { useRef, useState } from 'react'
import { Check, MoreVertical } from 'lucide-react'
import type { AppMeta } from './manifest'
import AppCard from './AppCard'
import { writeDragPayload } from './drag'
import { beginTouchDrag } from './touch-drag'

interface AppDragCardProps {
  app: AppMeta
  /** 当前所在分组；null 表示还在「可用应用」区 */
  groupId: string | null
  groups: Array<{ id: string; name: string }>
  /** 整理模式下显示「⋯」菜单——触屏没有 HTML5 拖拽，这是等价操作路径 */
  manage: boolean
  iconSize: number
  borderRadius: number
  nameSize: number
  onMoveTo: (targetGroupId: string | null) => void
}

/**
 * 可拖拽的应用卡片容器。
 *
 * 包一层而不是改 AppCard：AppCard 只负责外观，点击即跳转，
 * 这里负责拖拽载荷与「移动到分组」菜单，两者生命周期互不干扰。
 */
export default function AppDragCard({
  app,
  groupId,
  groups,
  manage,
  iconSize,
  borderRadius,
  nameSize,
  onMoveTo,
}: AppDragCardProps) {
  const [menuOpen, setMenuOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)

  return (
    <div
      ref={wrapRef}
      className="relative onenav-touch-draggable"
      draggable
      onContextMenu={(event) => event.preventDefault()}
      onDragStart={(event) => writeDragPayload(event, { kind: 'app', id: app.id })}
      // 触屏：普通模式按住约 250ms 抬起卡片；整理模式按下即拖，少一次「按住不动」
      onTouchStart={(event) => {
        // 「⋯」菜单（按钮与展开的弹层）上的按住是点菜单，不是拖卡片。
        // 注意不能用 closest('button')：卡片本身现在就是按钮（见 AppCard 注释），
        // 那会把整张卡都排除掉，表现就是「应用拖不动」。
        if ((event.target as HTMLElement).closest('[data-onenav-menu]')) return
        if (wrapRef.current) {
          beginTouchDrag(event, { kind: 'app', id: app.id }, wrapRef.current, {
            holdMs: manage ? 0 : undefined,
          })
        }
      }}
    >
      <AppCard app={app} iconSize={iconSize} borderRadius={borderRadius} nameSize={nameSize} />

      {manage && (
        <>
          <button
            type="button"
            data-onenav-menu
            onClick={() => setMenuOpen((open) => !open)}
            className="absolute -top-1 -right-1 z-10 w-5 h-5 rounded-full bg-white/20 text-white/70 hover:bg-white/40 hover:text-white flex items-center justify-center transition-colors"
            title="移动到分组"
            aria-label={`移动 ${app.name} 到分组`}
          >
            <MoreVertical className="w-3 h-3" />
          </button>
          {menuOpen && (
            <div
              data-onenav-menu
              className="absolute left-1/2 top-full -translate-x-1/2 z-50 mt-1 w-40 rounded-lg border border-white/15 bg-slate-900/95 backdrop-blur px-1.5 py-1.5 shadow-xl"
            >
              {groups.map((group) => (
                <button
                  key={group.id}
                  type="button"
                  onClick={() => {
                    setMenuOpen(false)
                    onMoveTo(group.id)
                  }}
                  className="w-full flex items-center gap-1.5 rounded px-2 py-1.5 text-left text-xs text-white/75 hover:bg-white/10 hover:text-white transition-colors"
                >
                  {groupId === group.id ? <Check className="w-3 h-3 shrink-0 text-emerald-300" /> : <span className="w-3 h-3 shrink-0" />}
                  <span className="truncate">{group.name}</span>
                </button>
              ))}
              {groupId !== null && (
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false)
                    onMoveTo(null)
                  }}
                  className="w-full flex items-center gap-1.5 rounded px-2 py-1.5 text-left text-xs text-white/55 hover:bg-white/10 hover:text-white transition-colors"
                >
                  <span className="w-3 h-3 shrink-0" />
                  移出分组
                </button>
              )}
            </div>
          )}
        </>
      )}
    </div>
  )
}
