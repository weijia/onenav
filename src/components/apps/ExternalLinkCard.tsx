import { useRef, useState } from 'react'
import { Check, Globe, MoreVertical } from 'lucide-react'
import { writeDragPayload } from './drag'
import { beginTouchDrag } from './touch-drag'

interface ExternalLinkCardProps {
  /** 链接地址 */
  url: string
  /** 显示名称 */
  title: string
  iconSize: number
  borderRadius: number
  nameSize: number
  /** 有分组时允许把这张外链拖进分组（组里只存引用） */
  draggable?: boolean
  /** 整理模式下给出可选的「移动到分组」，触屏没有「按住拖动」时的兜底 */
  manage?: boolean
  groups?: Array<{ id: string; name: string }>
  groupId?: string | null
  onMoveTo?: (targetGroupId: string | null) => void
}

// 一组好看的渐变，按 URL 哈希稳定取色，让外链卡片也有统一风格
const ACCENTS = [
  'from-sky-500 to-blue-600',
  'from-violet-500 to-purple-600',
  'from-rose-500 to-pink-600',
  'from-amber-500 to-orange-600',
  'from-cyan-500 to-teal-600',
  'from-indigo-500 to-blue-700',
  'from-fuchsia-500 to-pink-700',
  'from-emerald-500 to-green-600',
]

function pickAccent(url: string): string {
  let h = 0
  for (let i = 0; i < url.length; i++) h = (h * 31 + url.charCodeAt(i)) >>> 0
  return ACCENTS[h % ACCENTS.length]
}

/**
 * 来自公共收藏源（如 Gitee favorites.json）的外链入口卡片。
 * 外观与内置 AppCard 一致，但点击会在新标签页打开目标网址。
 *
 * 和 AppCard 一样不用 `<a href>`：安卓对链接的原生长按契约会抢走触摸序列，
 * 长按拖拽起不来。这里改成 `<button>` + `window.open`，外层包一层拖拽壳，
 * 载荷是 `kind:'bookmark'`（+ `external:true`），落进分组后按引用渲染。
 */
export default function ExternalLinkCard({
  url,
  title,
  iconSize,
  borderRadius,
  nameSize,
  draggable = false,
  manage = false,
  groups = [],
  groupId = null,
  onMoveTo,
}: ExternalLinkCardProps) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const payload = { kind: 'bookmark' as const, id: url, url, title, external: true }

  return (
    <div
      ref={wrapRef}
      className="relative onenav-touch-draggable"
      draggable={draggable}
      onContextMenu={(event) => event.preventDefault()}
      onDragStart={
        draggable
          ? (event) => writeDragPayload(event, payload)
          : undefined
      }
      onTouchStart={
        draggable
          ? (event) => {
              if ((event.target as HTMLElement).closest('[data-onenav-menu]')) return
              if (wrapRef.current) beginTouchDrag(event, payload, wrapRef.current)
            }
          : undefined
      }
    >
      <button
        type="button"
        onClick={() => window.open(url, '_blank', 'noopener')}
        className="flex flex-col items-center gap-1.5 cursor-pointer bg-transparent border-0 p-0 select-none group no-underline"
        style={
          {
            width: `${iconSize + 24}px`,
            touchAction: 'manipulation',
            WebkitTouchCallout: 'none',
            WebkitUserSelect: 'none',
            WebkitTapHighlightColor: 'transparent',
            userSelect: 'none',
            WebkitUserDrag: 'none',
            color: 'inherit',
          } as React.CSSProperties
        }
        title={title}
      >
        <div
          className={`relative overflow-hidden transition-transform duration-200 group-hover:scale-105 flex items-center justify-center bg-gradient-to-br ${pickAccent(url)}`}
          style={{
            width: `${iconSize}px`,
            height: `${iconSize}px`,
            borderRadius: `${borderRadius}px`,
          }}
        >
          <Globe
            className="text-white"
            style={{ width: `${iconSize * 0.45}px`, height: `${iconSize * 0.45}px` }}
          />
        </div>
        <span
          className="text-white/80 text-center leading-tight overflow-hidden transition-colors group-hover:text-white"
          style={{
            fontSize: `${nameSize}px`,
            maxWidth: `${iconSize + 8}px`,
            display: '-webkit-box',
            WebkitLineClamp: 2,
            WebkitBoxOrient: 'vertical',
          }}
        >
          {title}
        </span>
      </button>

      {manage && (
        <>
          <button
            type="button"
            data-onenav-menu
            onClick={() => setMenuOpen((open) => !open)}
            className="absolute -top-1 -right-1 z-10 w-5 h-5 rounded-full bg-white/20 text-white/70 hover:bg-white/40 hover:text-white flex items-center justify-center transition-colors"
            title="移动到分组"
            aria-label={`移动 ${title} 到分组`}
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
                    onMoveTo?.(group.id)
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
                    onMoveTo?.(null)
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
