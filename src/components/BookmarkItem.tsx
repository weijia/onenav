import { useState, useRef } from 'react'
import type { DisplayBookmark } from '@/types'
import { Edit3, Pin, Globe } from 'lucide-react'
import { parseDragPayload } from '@/components/apps/drag'
import { beginTouchDrag, isTouchContextMenu } from '@/components/apps/touch-drag'

interface BookmarkItemProps {
  bookmark: DisplayBookmark
  iconSize: number
  borderRadius: number
  showName: boolean
  nameSize: number
  openInNewTab: boolean
  onClick?: (bookmark: DisplayBookmark) => void
  onTogglePin?: (url: string) => void
  onEdit?: (bookmark: DisplayBookmark) => void
  /** 有分组时传入：让书签可以被拖进上方分组（值为拖拽载荷 JSON） */
  dragPayload?: string
}

export default function BookmarkItem({
  bookmark,
  iconSize,
  borderRadius,
  showName,
  nameSize,
  openInNewTab,
  onClick,
  onTogglePin,
  onEdit,
  dragPayload,
}: BookmarkItemProps) {
  const [imgError, setImgError] = useState(false)
  const [imgLoaded, setImgLoaded] = useState(false)
  const [showTooltip, setShowTooltip] = useState(false)
  const longPressTimer = useRef<number | null>(null)
  const longPressTriggered = useRef(false)
  const touchMoved = useRef(false)
  const rootRef = useRef<HTMLDivElement>(null)

  const firstLetter = bookmark.title.charAt(0).toUpperCase()

  // 生成完整的提示文本
  const tooltipContent = () => {
    const parts = [
      bookmark.title,
      bookmark.url,
    ]
    if (bookmark.tags.length > 0) {
      parts.push(`标签: ${bookmark.tags.join(', ')}`)
    }
    if (bookmark.description) {
      parts.push(`描述: ${bookmark.description}`)
    }
    return parts.join('\n')
  }

  const handleClick = (e: React.MouseEvent) => {
    if (longPressTriggered.current) {
      e.preventDefault()
      e.stopPropagation()
      longPressTriggered.current = false
      return
    }
    onClick?.(bookmark)
    if (openInNewTab) {
      window.open(bookmark.url, '_blank')
    } else {
      window.location.href = bookmark.url
    }
  }

  const handlePinClick = (e: React.MouseEvent) => {
    e.stopPropagation()
    onTogglePin?.(bookmark.url)
  }

  const handleEditClick = (e: React.MouseEvent) => {
    e.stopPropagation()
    onEdit?.(bookmark)
  }

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault()
    // 安卓长按也会派发 contextmenu：preventDefault 只挡住浏览器菜单，挡不住这里。
    // 触摸来的 contextmenu 一律不理——长按要交给拖拽；真想改书签，按住不动再松手才弹编辑框。
    if (isTouchContextMenu()) return
    onEdit?.(bookmark)
  }

  // 长按处理（移动端）
  //
  // 统一的语义：长按 = 拿起卡片（交给 touch-drag）；长按后一直没拖动再抬手，才算
  // 「长按菜单」，这时才打开编辑框。之前这里是 500ms 定时器直接开编辑框，
  // 会和 250ms 的抬起抢时序，表现就是「有的书签能拖、有的长按变成改链接」。
  const handleTouchStart = () => {
    longPressTriggered.current = false
    touchMoved.current = false
    // 可拖时由 touch-drag 裁决长按，这里再开一个 500ms 定时器只会抢跑
    if (dragPayload) return
    longPressTimer.current = window.setTimeout(() => {
      if (touchMoved.current) return
      longPressTriggered.current = true
      setShowTooltip(false)
      onEdit?.(bookmark)
    }, 500) // 500ms 长按
  }

  const handleTouchMove = () => {
    touchMoved.current = true
    if (longPressTimer.current) {
      clearTimeout(longPressTimer.current)
      longPressTimer.current = null
    }
  }

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (longPressTimer.current) {
      clearTimeout(longPressTimer.current)
      longPressTimer.current = null
    }
    if (longPressTriggered.current) {
      e.preventDefault()
      e.stopPropagation()
    }
    setTimeout(() => setShowTooltip(false), 2000) // 2秒后隐藏
  }

  return (
    <div
      ref={rootRef}
      className="relative flex flex-col items-center gap-1.5 group w-full"
      draggable={!!dragPayload}
      // 触屏拖拽：有分组时按住卡片即可拖进分组（书签本身留在这里，组里只存引用）
      onTouchStart={
        dragPayload
          ? (event) => {
              const payload = parseDragPayload(dragPayload)
              if (payload && rootRef.current) {
                beginTouchDrag(event, payload, rootRef.current, {
                  // 长按后没拖动就松手 = 用户想改这条书签，这时才弹编辑框
                  onLongPressNoMove: () => {
                    setShowTooltip(false)
                    onEdit?.(bookmark)
                  },
                })
              }
            }
          : undefined
      }
      onDragStart={
        dragPayload
          ? (event) => {
              // 书签拖进应用分组时，分组只保存一份引用（url），书签本身不动
              event.dataTransfer.setData('application/x-onenav-item', dragPayload)
              event.dataTransfer.setData('text/plain', dragPayload)
              event.dataTransfer.effectAllowed = 'copyMove'
            }
          : undefined
      }
    >
      {/* Pin button */}
      <button
        onClick={handlePinClick}
        className={`absolute -top-1 -right-1 z-10 w-5 h-5 rounded-full flex items-center justify-center transition-all ${
          bookmark.isPinned
            ? 'bg-yellow-500 text-white opacity-100'
            : 'bg-white/20 text-white/60 opacity-40 group-hover:opacity-100 hover:bg-white/40'
        }`}
        title={bookmark.isPinned ? '取消固定' : '固定书签'}
      >
        <Pin className="w-3 h-3" fill={bookmark.isPinned ? 'currentColor' : 'none'} />
      </button>

      {/* Edit button（桌面端 hover 显示） */}
      <button
        onClick={handleEditClick}
        className="absolute -top-1 left-1 z-10 w-5 h-5 rounded-full bg-white/20 text-white/60 opacity-0 group-hover:opacity-100 hover:bg-white/40 hover:text-white flex items-center justify-center transition-all"
        title="编辑书签"
      >
        <Edit3 className="w-3 h-3" />
      </button>

      {/* 长按提示（移动端） */}
      {showTooltip && (
        <div className="absolute -top-16 left-1/2 -translate-x-1/2 z-50 bg-black/90 text-white text-xs p-3 rounded-lg whitespace-pre-line max-w-xs pointer-events-none">
          {tooltipContent()}
        </div>
      )}

      <button
        onClick={handleClick}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchMove}
        onContextMenu={handleContextMenu}
        onMouseEnter={() => setShowTooltip(true)}
        onMouseLeave={() => setShowTooltip(false)}
        className="flex flex-col items-center gap-1.5 cursor-pointer bg-transparent border-0 p-0 w-full select-none"
        style={{ touchAction: 'manipulation', WebkitTouchCallout: 'none', WebkitUserSelect: 'none', userSelect: 'none' } as React.CSSProperties}
        title={tooltipContent()}
      >
        <div
          className="relative overflow-hidden transition-transform duration-200 group-hover:scale-105 flex items-center justify-center"
          style={{
            width: `${iconSize}px`,
            height: `${iconSize}px`,
            borderRadius: `${borderRadius}px`,
            backgroundColor: bookmark.favicon && !imgError ? 'transparent' : bookmark.color,
          }}
        >
          {bookmark.favicon && !imgError ? (
            <img
              src={bookmark.favicon}
              alt=""
              className="object-contain w-full h-full transition-opacity duration-200"
              style={{ opacity: imgLoaded ? 1 : 0 }}
              onLoad={() => setImgLoaded(true)}
              onError={() => setImgError(true)}
              loading="lazy"
            />
          ) : (
            <div className="flex flex-col items-center justify-center gap-0.5">
              <Globe className="text-white/80" style={{ width: `${iconSize * 0.45}px`, height: `${iconSize * 0.45}px` }} />
              <span
                className="font-semibold text-white/90 select-none leading-none"
                style={{ fontSize: `${iconSize * 0.28}px` }}
              >
                {firstLetter}
              </span>
            </div>
          )}
        </div>
        {showName && (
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
            {bookmark.title}
          </span>
        )}
      </button>
    </div>
  )
}
