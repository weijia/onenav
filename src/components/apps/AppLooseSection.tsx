import { ChevronDown, ChevronUp } from 'lucide-react'
import type { AppMeta } from './manifest'
import AppDragCard from './AppDragCard'
import ExternalLinkCard from './ExternalLinkCard'

interface AppLooseSectionProps {
  title: string
  appIds: string[]
  appsById: Map<string, AppMeta>
  groups: Array<{ id: string; name: string }>
  manage: boolean
  collapsed: boolean
  onToggleCollapsed: () => void
  iconSize: number
  borderRadius: number
  nameSize: number
  /** 来自公共收藏源的额外外链，仍按原方式渲染在这一区 */
  externalLinks?: Array<{ url: string; title: string }>
  onMoveApp: (appId: string, toGroupId: string | null) => void
  /** 公共收藏源外链也能「移动到分组」（触屏兜底菜单用） */
  onMoveExternalLink?: (url: string, title: string, toGroupId: string | null) => void
}

/** 「可用应用」区：尚未入组的应用，也是拖入分组时的来源池 */
export default function AppLooseSection({
  title,
  appIds,
  appsById,
  groups,
  manage,
  collapsed,
  onToggleCollapsed,
  iconSize,
  borderRadius,
  nameSize,
  externalLinks = [],
  onMoveApp,
  onMoveExternalLink,
}: AppLooseSectionProps) {
  const count = appIds.length + externalLinks.length
  if (count === 0) return null

  return (
    <div className="mb-7" data-onenav-drop="loose">
      {/* 标题栏本身即折叠按钮：这一区常年占一整行图标，收起后书签能顶上来 */}
      <button
        type="button"
        onClick={onToggleCollapsed}
        className="mb-3 flex w-full items-center gap-1.5 rounded-lg px-2 py-1 text-left hover:bg-white/5 transition-colors group"
        title={collapsed ? '展开可用应用' : '收起可用应用'}
      >
        {collapsed ? (
          <ChevronDown className="w-3.5 h-3.5 shrink-0 text-white/35 group-hover:text-white/70" />
        ) : (
          <ChevronUp className="w-3.5 h-3.5 shrink-0 text-white/35 group-hover:text-white/70" />
        )}
        <span className="text-xs uppercase tracking-[0.18em] text-white/35 group-hover:text-white/60">{title}</span>
        <span className="text-[10px] text-white/25">{collapsed ? `${count} 个已收起` : count}</span>
      </button>

      {!collapsed && (
        <div className="flex flex-wrap items-start justify-center gap-4">
          {appIds.map((id) => {
            const app = appsById.get(id)
            if (!app) return null
            return (
              <AppDragCard
                key={id}
                app={app}
                groupId={null}
                groups={groups}
                manage={manage}
                iconSize={iconSize}
                borderRadius={borderRadius}
                nameSize={nameSize}
                onMoveTo={(targetGroupId) => onMoveApp(id, targetGroupId)}
              />
            )
          })}
          {externalLinks.map((link) => (
            <ExternalLinkCard
              key={link.url}
              url={link.url}
              title={link.title}
              iconSize={iconSize}
              borderRadius={borderRadius}
              nameSize={nameSize}
              draggable
              manage={manage}
              groups={groups}
              groupId={null}
              onMoveTo={(targetGroupId) => onMoveExternalLink?.(link.url, link.title, targetGroupId)}
            />
          ))}
        </div>
      )}
    </div>
  )
}
