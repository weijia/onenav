import type { AppMeta } from './manifest'
import AppDragCard from './AppDragCard'
import ExternalLinkCard from './ExternalLinkCard'

interface AppLooseSectionProps {
  title: string
  appIds: string[]
  appsById: Map<string, AppMeta>
  groups: Array<{ id: string; name: string }>
  manage: boolean
  iconSize: number
  borderRadius: number
  nameSize: number
  /** 来自公共收藏源的额外外链，仍按原方式渲染在这一区 */
  externalLinks?: Array<{ url: string; title: string }>
  onMoveApp: (appId: string, toGroupId: string | null) => void
}

/** 「可用应用」区：尚未入组的应用，也是拖入分组时的来源池 */
export default function AppLooseSection({
  title,
  appIds,
  appsById,
  groups,
  manage,
  iconSize,
  borderRadius,
  nameSize,
  externalLinks = [],
  onMoveApp,
}: AppLooseSectionProps) {
  const count = appIds.length + externalLinks.length
  if (count === 0) return null

  return (
    <div className="mb-7">
      <div className="mb-3 flex items-baseline gap-2 px-2">
        <p className="text-xs uppercase tracking-[0.18em] text-white/35">{title}</p>
        <span className="text-[10px] text-white/25">{count}</span>
      </div>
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
          />
        ))}
      </div>
    </div>
  )
}
