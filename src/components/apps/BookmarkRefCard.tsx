import { useState } from 'react'
import { Globe, X } from 'lucide-react'
import type { AppLayoutItem, DisplayBookmark } from '@/types'

interface BookmarkRefCardProps {
  item: AppLayoutItem
  /** 引用的书签当前是否还存在；不存在时卡片置灰、点不动（移除入口在「整理」模式的 ⋯ 菜单） */
  bookmark?: DisplayBookmark
  iconSize: number
  borderRadius: number
  nameSize: number
}

/**
 * 分组里的一张「书签卡片」。
 *
 * 这是**引用**，不是副本：卡片只记 url，标题与图标都从当前书签数据里取，
 * 书签改名或换图标后这里自动跟随；书签被删了也不会崩，只是显示为失效——
 * 真正移除要走「整理」模式里的 ⋯ 菜单（这张卡本身是禁用态）。
 *
 * 元素不用 `<a href>`：安卓对链接有原生长按契约（按住弹「打开链接」菜单并取消触摸序列），
 * 长按拖拽刚抬起来就被系统抢走，表现就是组里的书签「拖不动」。改成 `<button>` +
 * `window.open`，与「可用应用」里的应用卡同一套做法。
 */
export default function BookmarkRefCard({ item, bookmark, iconSize, borderRadius, nameSize }: BookmarkRefCardProps) {
  const [imgError, setImgError] = useState(false)
  const title = bookmark?.title || item.title || item.url || item.id
  const url = bookmark?.url || item.url || item.id
  const favicon = bookmark?.favicon
  const firstLetter = title.charAt(0).toUpperCase()
  // 公共收藏源带来的外链本来就不在本地书签库里，不能显示成「已删除」
  const missing = !bookmark && item.external !== true

  return (
    <button
      type="button"
      disabled={missing}
      onClick={() => {
        if (!missing) window.open(url, '_blank', 'noopener')
      }}
      className={`flex flex-col items-center gap-1.5 cursor-pointer bg-transparent border-0 p-0 select-none group no-underline ${
        missing ? 'opacity-50' : ''
      }`}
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
      title={missing ? `书签已不存在：${url}（可在整理模式移除这张卡片）` : `${title}\n${url}`}
    >
      <div
        className={`relative overflow-hidden transition-transform duration-200 flex items-center justify-center ${
          missing ? '' : 'group-hover:scale-105'
        }`}
        style={{
          width: `${iconSize}px`,
          height: `${iconSize}px`,
          borderRadius: `${borderRadius}px`,
          backgroundColor: favicon && !imgError ? 'transparent' : bookmark?.color || '#334155',
        }}
      >
        {favicon && !imgError ? (
          <img src={favicon} alt="" className="object-contain w-full h-full" onError={() => setImgError(true)} loading="lazy" />
        ) : (
          <div className="flex flex-col items-center justify-center gap-0.5">
            <Globe className="text-white/80" style={{ width: `${iconSize * 0.45}px`, height: `${iconSize * 0.45}px` }} />
            <span className="font-semibold text-white/90 leading-none" style={{ fontSize: `${iconSize * 0.28}px` }}>
              {firstLetter}
            </span>
          </div>
        )}
        {missing && (
          <span className="absolute inset-0 flex items-center justify-center bg-black/40">
            <X className="text-white/70" style={{ width: `${iconSize * 0.35}px`, height: `${iconSize * 0.35}px` }} />
          </span>
        )}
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
  )
}
