import type { AppMeta } from './manifest'

interface AppCardProps {
  app: AppMeta
  iconSize: number
  borderRadius: number
  nameSize: number
}

/**
 * 书签区中展示的一个应用入口卡片（外观与书签卡片一致）。点击跳转到该应用的独立页面。
 *
 * 为什么不用 `<a href>`：安卓 Chrome / 部分 WebView 对「链接」有原生长按契约
 * （按住链接就弹「打开链接 / 复制链接」，并且会把触摸序列取消掉），
 * 这会让长按拖拽刚抬起来就被系统接管、拖不动。书签卡是 `<button>`，
 * 所以书签能拖、应用不能拖。这里改成按钮 + 显式跳转，行为与书签卡一致，
 * 长按不再触发任何原生菜单。桌面端按住 Ctrl/⌘/Shift 点击仍开新标签页。
 */
export default function AppCard({ app, iconSize, borderRadius, nameSize }: AppCardProps) {
  const Icon = app.icon

  const open = (event: React.MouseEvent) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey) {
      window.open(app.entry, '_blank', 'noopener')
      return
    }
    window.location.assign(app.entry)
  }

  return (
    <button
      type="button"
      onClick={open}
      className="flex flex-col items-center gap-1.5 cursor-pointer bg-transparent border-0 p-0 select-none group no-underline"
      style={{
        width: `${iconSize + 24}px`,
        touchAction: 'manipulation',
        WebkitTouchCallout: 'none',
        WebkitUserSelect: 'none',
        WebkitTapHighlightColor: 'transparent',
        userSelect: 'none',
        WebkitUserDrag: 'none',
        color: 'inherit',
      } as React.CSSProperties}
      title={app.description}
      data-onenav-app-entry={app.entry}
    >
      <div
        className={`relative overflow-hidden transition-transform duration-200 group-hover:scale-105 flex items-center justify-center bg-gradient-to-br ${app.accent}`}
        style={{
          width: `${iconSize}px`,
          height: `${iconSize}px`,
          borderRadius: `${borderRadius}px`,
          WebkitUserDrag: 'none',
        } as React.CSSProperties}
      >
        <Icon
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
        {app.name}
      </span>
    </button>
  )
}
