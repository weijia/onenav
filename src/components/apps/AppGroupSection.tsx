import { useState } from 'react'
import { ChevronDown, ChevronUp, GripVertical, Pencil, Plus, Settings2, Trash2, X } from 'lucide-react'
import type { AppLayoutItem, DisplayBookmark } from '@/types'
import type { ResolvedGroup } from '@/lib/app-layout'
import { itemKey } from '@/lib/app-layout'
import type { AppMeta } from './manifest'
import AppDragCard from './AppDragCard'
import BookmarkRefCard from './BookmarkRefCard'
import { hasDragPayload, readDragPayload, writeDragPayload, type DragPayload } from './drag'
import { beginTouchDrag } from './touch-drag'

interface AppGroupSectionProps {
  groups: ResolvedGroup[]
  appsById: Map<string, AppMeta>
  bookmarksByUrl: Map<string, DisplayBookmark>
  iconSize: number
  borderRadius: number
  nameSize: number
  manage: boolean
  onToggleManage: () => void
  onCreateGroup: () => void
  onRenameGroup: (groupId: string, name: string) => void
  onRemoveGroup: (groupId: string) => void
  onToggleGroup: (groupId: string) => void
  onMoveGroup: (groupId: string, delta: number) => void
  onDropItem: (groupId: string, payload: DragPayload, index?: number) => void
  onRemoveItem: (groupId: string, key: string) => void
  onMoveApp: (appId: string, toGroupId: string | null) => void
}

const GROUP_HEADER = '我的应用'

/** 「我的应用」区：用户自建的分组，组内可混排应用卡片与书签引用 */
export default function AppGroupSection({
  groups,
  appsById,
  bookmarksByUrl,
  iconSize,
  borderRadius,
  nameSize,
  manage,
  onToggleManage,
  onCreateGroup,
  onRenameGroup,
  onRemoveGroup,
  onToggleGroup,
  onMoveGroup,
  onDropItem,
  onRemoveItem,
  onMoveApp,
}: AppGroupSectionProps) {
  const [editingId, setEditingId] = useState<string | null>(null)
  const [draftName, setDraftName] = useState('')
  const [dropTarget, setDropTarget] = useState<string | null>(null)

  const beginRename = (group: ResolvedGroup) => {
    setEditingId(group.id)
    setDraftName(group.name)
  }

  const commitRename = () => {
    if (editingId) onRenameGroup(editingId, draftName)
    setEditingId(null)
  }

  return (
    <div className="mb-7">
      <div className="mb-3 flex items-center justify-between px-2">
        <p className="text-xs uppercase tracking-[0.18em] text-white/35">{GROUP_HEADER}</p>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onCreateGroup}
            className="flex items-center gap-1 rounded-lg border border-white/15 bg-white/5 px-2 py-1 text-xs text-white/70 hover:bg-white/10 hover:text-white transition-colors"
          >
            <Plus className="w-3 h-3" /> 新建分组
          </button>
          <button
            type="button"
            onClick={onToggleManage}
            className={`flex items-center gap-1 rounded-lg border px-2 py-1 text-xs transition-colors ${
              manage
                ? 'border-emerald-300/40 bg-emerald-400/15 text-emerald-100'
                : 'border-white/15 bg-white/5 text-white/70 hover:bg-white/10 hover:text-white'
            }`}
            title="整理模式：每张卡片出现「⋯」，可把应用移动到任意分组（触屏用）"
          >
            <Settings2 className="w-3 h-3" /> {manage ? '整理中' : '整理'}
          </button>
        </div>
      </div>

      <div className="space-y-4">
        {groups.map((group, index) => {
          const isDropTarget = dropTarget === group.id
          return (
            <section
              key={group.id}
              data-onenav-drop={`group:${group.id}`}
              className={`rounded-xl border px-2.5 py-2.5 transition-colors ${
                isDropTarget ? 'border-emerald-300/50 bg-emerald-400/10' : 'border-white/10 bg-white/[0.03]'
              }`}
              onDragOver={(event) => {
                if (!hasDragPayload(event)) return
                event.preventDefault()
                event.dataTransfer.dropEffect = 'move'
                setDropTarget(group.id)
              }}
              onDragLeave={() => setDropTarget((current) => (current === group.id ? null : current))}
              onDrop={(event) => {
                event.preventDefault()
                setDropTarget(null)
                const payload = readDragPayload(event)
                if (payload) onDropItem(group.id, payload)
              }}
            >
              <div className="mb-2 flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => onToggleGroup(group.id)}
                  className="w-5 h-5 flex items-center justify-center rounded text-white/40 hover:text-white/80 hover:bg-white/10 transition-colors"
                  title={group.collapsed ? '展开' : '折叠'}
                >
                  {group.collapsed ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
                </button>

                {editingId === group.id ? (
                  <input
                    autoFocus
                    value={draftName}
                    onChange={(event) => setDraftName(event.target.value)}
                    onBlur={commitRename}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') commitRename()
                      if (event.key === 'Escape') setEditingId(null)
                    }}
                    maxLength={20}
                    className="min-w-0 flex-1 rounded border border-white/20 bg-white/10 px-1.5 py-0.5 text-xs text-white outline-none"
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => beginRename(group)}
                    className="min-w-0 flex items-center gap-1 text-left text-xs font-medium text-white/80 hover:text-white transition-colors"
                    title="点击重命名"
                  >
                    <span className="truncate max-w-[10rem]">{group.name}</span>
                    <Pencil className="w-3 h-3 shrink-0 text-white/30" />
                  </button>
                )}

                <span className="rounded-full bg-white/10 px-1.5 py-0.5 text-[10px] text-white/40">
                  {group.entries.length}
                </span>

                <span className="flex-1" />

                <button
                  type="button"
                  onClick={() => onMoveGroup(group.id, -1)}
                  disabled={index === 0}
                  className="w-5 h-5 flex items-center justify-center rounded text-white/40 hover:text-white/80 hover:bg-white/10 disabled:opacity-20 disabled:hover:bg-transparent transition-colors"
                  title="上移"
                >
                  <ChevronUp className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => onMoveGroup(group.id, 1)}
                  disabled={index === groups.length - 1}
                  className="w-5 h-5 flex items-center justify-center rounded text-white/40 hover:text-white/80 hover:bg-white/10 disabled:opacity-20 disabled:hover:bg-transparent transition-colors"
                  title="下移"
                >
                  <ChevronDown className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => onRemoveGroup(group.id)}
                  className="w-5 h-5 flex items-center justify-center rounded text-white/40 hover:text-red-300 hover:bg-red-400/10 transition-colors"
                  title="删除分组（组内应用会回到「可用应用」）"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>

              {!group.collapsed && (
                <div className="flex flex-wrap items-start justify-center gap-4">
                  {group.entries.length === 0 && (
                    <p className="py-4 text-xs text-white/35">把下面「可用应用」里的应用拖进来，或从书签区拖一个书签过来</p>
                  )}
                  {group.entries.map((entry, entryIndex) => (
                    <div
                      key={itemKey(entry)}
                      className="relative"
                      draggable
                      data-onenav-drop-index={entryIndex}
                      // 组内的书签引用也能用触屏拖走：换组或拖回书签区即移出
                      onTouchStart={
                        entry.kind === 'bookmark'
                          ? (event) =>
                              beginTouchDrag(
                                event,
                                {
                                  kind: 'bookmark',
                                  id: entry.id,
                                  url: entry.url,
                                  title: entry.title,
                                  external: entry.external ? true : undefined,
                                },
                                event.currentTarget,
                              )
                          : undefined
                      }
                      onDragStart={(event) => {
                        // 组内条目也能再次拖动：应用去别的组，书签也能换组
                        writeDragPayload(event, {
                          kind: entry.kind,
                          id: entry.id,
                          url: entry.url,
                          title: entry.title,
                          external: entry.external ? true : undefined,
                        })
                      }}
                      onDragOver={(event) => {
                        if (!hasDragPayload(event)) return
                        event.preventDefault()
                      }}
                      onDrop={(event) => {
                        event.preventDefault()
                        event.stopPropagation()
                        const payload = readDragPayload(event)
                        if (payload) {
                          const targetIndex = group.entries.findIndex((candidate) => itemKey(candidate) === itemKey(entry))
                          onDropItem(group.id, payload, targetIndex)
                        }
                      }}
                    >
                      {entry.kind === 'app'
                        ? (() => {
                            const app = appsById.get(entry.id)
                            if (!app) return null
                            return (
                              <AppDragCard
                                app={app}
                                groupId={group.id}
                                groups={groups.map((g) => ({ id: g.id, name: g.name }))}
                                manage={manage}
                                iconSize={iconSize}
                                borderRadius={borderRadius}
                                nameSize={nameSize}
                                onMoveTo={(targetGroupId) => onMoveApp(app.id, targetGroupId)}
                              />
                            )
                          })()
                        : (
                            <BookmarkRefCard
                              item={entry as AppLayoutItem}
                              bookmark={bookmarksByUrl.get(entry.url || entry.id)}
                              iconSize={iconSize}
                              borderRadius={borderRadius}
                              nameSize={nameSize}
                            />
                          )}
                      {manage && (
                        <button
                          type="button"
                          onClick={() => onRemoveItem(group.id, itemKey(entry))}
                          className="absolute -top-1 -left-1 z-10 w-5 h-5 rounded-full bg-white/20 text-white/70 hover:bg-red-500/70 hover:text-white flex items-center justify-center transition-colors"
                          title="从这里移除"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>
          )
        })}
      </div>

      {/* 组间排序的视觉提示：拖动时高亮说明（桌面 HTML5 DnD、触屏长按拖拽，另有上移/下移按钮兜底） */}
      <p className="mt-2 flex items-center gap-1 px-2 text-[10px] text-white/25">
        <GripVertical className="w-3 h-3" /> 拖动卡片可换组或调序；手机上按住卡片约半秒再拖，或用「整理」里的「⋯」
      </p>
    </div>
  )
}
