import { useState, useEffect } from 'react'
import type { AppConfig, TagConfig, WebDAVConfig, ArchiveResult, FavoritesCleanupMode, FavoritesCleanupResult } from '@/types'
import { loadWebDAVConfig, saveWebDAVConfig, saveAppConfigToWebDAV, getDefaultAppConfig } from '@/lib/config'
import { archiveFavorites } from '@/lib/favorites'
import { archiveFavoritesOnRS, cleanupArchivedFavoritesOnRS, isRemoteStorageFavoritesAvailable } from '@/lib/favorites-remotestorage'
import { listBookmarkUrls } from '@/lib/pouchdb'
import { getStorageCredentials, onStatusChange } from '@/lib/remotestorage-connection'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Loader2, Plus, Trash2, GripVertical } from 'lucide-react'
import RemoteStorageSync from '@/components/RemoteStorageSync'
import { getPouchDB } from '@/lib/pouchdb'
import { APP_MANIFEST } from '@/components/apps/manifest'

// Wrapper to load PouchDB instance
function RemoteStorageSyncWrapper() {
  const [db, setDb] = useState<PouchDB.Database | null>(null)
  
  useEffect(() => {
    getPouchDB().then(setDb)
  }, [])
  
  return <RemoteStorageSync db={db} />
}

// 归档结果日志视图（WebDAV / RemoteStorage 共用）
function ArchiveLogView({ log }: { log: ArchiveResult }) {
  if (!log) return null
  return (
    <div className="space-y-3 text-sm">
      {log.archived.length > 0 && (
        <div>
          <p className="text-green-400 mb-1">已归档（{log.archived.length}）</p>
          <div className="flex flex-wrap gap-1">
            {log.archived.map((ym) => (
              <span key={ym} className="px-2 py-0.5 rounded bg-green-500/15 text-green-300 text-xs">{ym}</span>
            ))}
          </div>
        </div>
      )}
      {log.skipped.length > 0 && (
        <div>
          <p className="text-white/40 mb-1">已跳过（{log.skipped.length}）</p>
          <div className="flex flex-wrap gap-1">
            {log.skipped.map((ym) => (
              <span key={ym} className="px-2 py-0.5 rounded bg-white/10 text-white/50 text-xs">{ym}</span>
            ))}
          </div>
        </div>
      )}
      {log.errors.length > 0 && (
        <div>
          <p className="text-red-400 mb-1">失败（{log.errors.length}）</p>
          <div className="space-y-1">
            {log.errors.map((e, i) => (
              <p key={i} className="text-red-300 text-xs">{e.ym}: {e.message}</p>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

// 历史月份清理结果视图（RemoteStorage 侧）
function CleanupLogView({ log }: { log: FavoritesCleanupResult }) {
  if (!log) return null
  const nothing = log.moved === 0 && log.removed === 0 && log.errors.length === 0 && log.skipped.length === 0
  return (
    <div className="space-y-3 text-sm">
      {nothing && <p className="text-white/40">没有需要清理的历史月份。</p>}
      {(log.moved > 0 || log.removed > 0) && (
        <p className="text-green-400">
          {log.moved > 0 && `已移入 archive：${log.moved} 个文件`}
          {log.moved > 0 && log.removed > 0 && '；'}
          {log.removed > 0 && `已删除：${log.removed} 个文件（不可恢复）`}
        </p>
      )}
      {log.skipped.length > 0 && (
        <div>
          <p className="text-white/40 mb-1">已跳过（{log.skipped.length}）</p>
          <div className="space-y-1">
            {log.skipped.map((s, i) => (
              <p key={i} className="text-white/50 text-xs">{s}</p>
            ))}
          </div>
        </div>
      )}
      {log.errors.length > 0 && (
        <div>
          <p className="text-red-400 mb-1">失败（{log.errors.length}）</p>
          <div className="space-y-1">
            {log.errors.map((e, i) => (
              <p key={i} className="text-red-300 text-xs">{e.ym}: {e.message}</p>
            ))}
          </div>
          <p className="text-yellow-300/80 text-xs mt-1">
            出现失败时该月不会被部分清理，下次运行会重试；已移走的文件保留在 archive/ 下，可手动挪回。
          </p>
        </div>
      )}
    </div>
  )
}

interface SettingsDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  config: AppConfig
  onConfigSave: (config: AppConfig) => void
  /** 组内指向已删除书签的卡片数量（0 时「清理失效引用」禁用） */
  layoutInvalidCount?: number
  /** 清理失效引用：由 MainPage 负责备份 + prune + 落盘 */
  onCleanupLayout?: () => void
  /** 本机上次清理的备份时间戳；null 表示没有可撤销的清理 */
  layoutBackupAt?: number | null
  onUndoLayoutCleanup?: () => void
}

type SettingsTab = 'tags' | 'display' | 'background' | 'widgets' | 'apps' | 'webdav' | 'remotestorage' | 'favorites'

/** 历史月份清理档位（UI 顺序即展示顺序） */
const CLEANUP_MODES: { value: FavoritesCleanupMode; label: string; hint: string }[] = [
  {
    value: 'off',
    label: '关闭',
    hint: '只归档，不移动也不删除任何文件。',
  },
  {
    value: 'move',
    label: '移到 archive（默认）',
    hint: '移到该月目录下的 archive/ 子目录，可随时手动挪回；不删除数据。',
  },
  {
    value: 'delete',
    label: '直接删除',
    hint: '直接删除历史月份的 bm_*.json，文件数归零最快，但不可恢复。',
  },
]

const ICON_NAMES = [
  'Globe', 'Code', 'BookOpen', 'Music', 'Video', 'Gamepad2',
  'ShoppingCart', 'Briefcase', 'GraduationCap', 'Heart',
  'Star', 'Camera', 'Palette', 'Wrench', 'Terminal',
  'Database', 'Cloud', 'Mail', 'MessageCircle', 'Newspaper',
  'Cpu', 'Smartphone', 'Monitor', 'Headphones', 'Mic',
  'Film', 'Tv', 'Radio', 'Disc', 'Library',
  'FileText', 'FolderOpen', 'Archive', 'Image', 'PenTool',
  'LayoutGrid', 'Layers', 'Boxes', 'Package', 'Home',
  'Map', 'Compass', 'Plane', 'Car', 'Bike',
  'Utensils', 'Coffee', 'Wine', 'Cake', 'Pizza',
  'Dumbbell', 'HeartPulse', 'Stethoscope', 'Pill', 'Thermometer',
  'Banknote', 'TrendingUp', 'BarChart3', 'PieChart', 'Activity',
  'Shield', 'Lock', 'Key', 'Fingerprint', 'Eye',
  'Github', 'Gitlab', 'Twitter', 'Youtube', 'Twitch',
]

export default function SettingsDialog({
  open,
  onOpenChange,
  config,
  onConfigSave,
  layoutInvalidCount = 0,
  onCleanupLayout,
  layoutBackupAt = null,
  onUndoLayoutCleanup,
}: SettingsDialogProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>('tags')
  const [localConfig, setLocalConfig] = useState<AppConfig>(config)
  const [saving, setSaving] = useState(false)
  const [webdavInfo, setWebdavInfo] = useState<WebDAVConfig | null>(null)
  const [archiving, setArchiving] = useState(false)
  const [archiveLog, setArchiveLog] = useState<ArchiveResult | null>(null)
  const [rsConnected, setRsConnected] = useState(false)
  const [rsArchiving, setRsArchiving] = useState(false)
  const [rsArchiveLog, setRsArchiveLog] = useState<ArchiveResult | null>(null)
  const [rsCleaning, setRsCleaning] = useState(false)
  const [rsCleanupLog, setRsCleanupLog] = useState<FavoritesCleanupResult | null>(null)

  useEffect(() => {
    if (open) {
      setLocalConfig(config)
      setWebdavInfo(loadWebDAVConfig())
      setRsConnected(isRemoteStorageFavoritesAvailable())
    }
  }, [open, config])

  // 订阅 RemoteStorage 连接状态变化
  useEffect(() => {
    const unsubscribe = onStatusChange((info) => {
      setRsConnected(info.status === 'connected' && !!getStorageCredentials())
    })
    return unsubscribe
  }, [])

  const handleSave = async () => {
    setSaving(true)
    try {
      const wdav = loadWebDAVConfig()
      if (wdav) {
        await saveAppConfigToWebDAV(wdav, localConfig)
      }
      onConfigSave(localConfig)
      onOpenChange(false)
    } catch (err) {
      console.error('Failed to save config:', err)
    } finally {
      setSaving(false)
    }
  }

  const updateConfig = (updates: Partial<AppConfig>) => {
    setLocalConfig((prev) => ({ ...prev, ...updates }))
  }

  const updateDisplay = (updates: Partial<AppConfig['display']>) => {
    setLocalConfig((prev) => ({ ...prev, display: { ...prev.display, ...updates } }))
  }

  const updateBackground = (updates: Partial<AppConfig['background']>) => {
    setLocalConfig((prev) => ({ ...prev, background: { ...prev.background, ...updates } }))
  }

  const updateWidgets = (updates: Partial<AppConfig['widgets']>) => {
    setLocalConfig((prev) => ({ ...prev, widgets: { ...prev.widgets, ...updates } }))
  }

  // 内置应用显隐
  const updateApps = (updates: Record<string, { hidden: boolean }>) => {
    setLocalConfig((prev) => ({ ...prev, apps: { ...prev.apps, ...updates } }))
  }

  // Tag management
  const addTag = () => {
    const newTag: TagConfig = {
      id: `tag-${Date.now()}`,
      label: 'New Tag',
      tag: 'new-tag',
      icon: 'Globe',
      order: localConfig.tags.length,
    }
    updateConfig({ tags: [...localConfig.tags, newTag] })
  }

  const removeTag = (id: string) => {
    updateConfig({ tags: localConfig.tags.filter((t) => t.id !== id) })
  }

  const updateTag = (id: string, updates: Partial<TagConfig>) => {
    updateConfig({
      tags: localConfig.tags.map((t) => (t.id === id ? { ...t, ...updates } : t)),
    })
  }

  const moveTag = (index: number, direction: 'up' | 'down') => {
    const tags = [...localConfig.tags].sort((a, b) => a.order - b.order)
    const newIndex = direction === 'up' ? index - 1 : index + 1
    if (newIndex < 0 || newIndex >= tags.length) return

    const temp = tags[index]
    tags[index] = tags[newIndex]
    tags[newIndex] = temp

    updateConfig({
      tags: tags.map((t, i) => ({ ...t, order: i })),
    })
  }

  const resetToDefaults = () => {
    setLocalConfig(getDefaultAppConfig())
  }

  const tabs: { key: SettingsTab; label: string }[] = [
    { key: 'tags', label: 'Tags' },
    { key: 'display', label: 'Display' },
    { key: 'background', label: 'Background' },
    { key: 'widgets', label: 'Widgets' },
    { key: 'apps', label: '应用' },
    { key: 'webdav', label: 'WebDAV' },
    { key: 'remotestorage', label: 'RemoteStorage' },
    { key: 'favorites', label: '收藏归档' },
  ]

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl max-h-[85vh] overflow-hidden flex flex-col bg-gray-900/95 backdrop-blur-xl border-white/10 text-white">
        <DialogHeader>
          <DialogTitle className="text-white">Settings</DialogTitle>
          <DialogDescription className="text-white/50">Configure your OneNav homepage</DialogDescription>
        </DialogHeader>

        {/* Tab bar */}
        <div className="flex gap-1 border-b border-white/10 pb-0 overflow-x-auto scrollbar-hide -mx-1 px-1">
          {tabs.map((tab) => (
            <button
              key={tab.key}
              onClick={() => setActiveTab(tab.key)}
              className={`px-3 py-2 text-sm whitespace-nowrap transition-colors border-b-2 shrink-0 ${
                activeTab === tab.key
                  ? 'border-white text-white'
                  : 'border-transparent text-white/50 hover:text-white/70'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Tab content */}
        <div className="flex-1 overflow-y-auto py-4 space-y-4">
          {activeTab === 'tags' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <p className="text-sm text-white/60">Configure tag categories for sidebar navigation</p>
                <Button onClick={addTag} size="sm" className="bg-white/10 hover:bg-white/20 text-white border border-white/20">
                  <Plus className="w-4 h-4 mr-1" /> Add Tag
                </Button>
              </div>

              {localConfig.tags.length === 0 && (
                <p className="text-center text-white/40 py-8">No tags configured. Add tags to organize your bookmarks.</p>
              )}

              {[...localConfig.tags].sort((a, b) => a.order - b.order).map((tag, index) => (
                <div key={tag.id} className="flex items-center gap-2 bg-white/5 rounded-lg p-3">
                  <div className="flex flex-col gap-0.5 text-white/30">
                    <button onClick={() => moveTag(index, 'up')} disabled={index === 0} className="hover:text-white/60 disabled:opacity-30">
                      <GripVertical className="w-3 h-3 rotate-180" />
                    </button>
                    <button onClick={() => moveTag(index, 'down')} disabled={index === localConfig.tags.length - 1} className="hover:text-white/60 disabled:opacity-30">
                      <GripVertical className="w-3 h-3" />
                    </button>
                  </div>

                  <div className="flex-1 grid grid-cols-3 gap-2">
                    <div>
                      <Label className="text-white/60 text-xs">Label</Label>
                      <Input
                        value={tag.label}
                        onChange={(e) => updateTag(tag.id, { label: e.target.value })}
                        className="bg-white/10 border-white/20 text-white text-sm h-7"
                      />
                    </div>
                    <div>
                      <Label className="text-white/60 text-xs">Tag Name</Label>
                      <Input
                        value={tag.tag}
                        onChange={(e) => updateTag(tag.id, { tag: e.target.value })}
                        className="bg-white/10 border-white/20 text-white text-sm h-7"
                        placeholder="多个 tag 用逗号分隔"
                      />
                    </div>
                    <div>
                      <Label className="text-white/60 text-xs">Icon</Label>
                      <select
                        value={tag.icon}
                        onChange={(e) => updateTag(tag.id, { icon: e.target.value })}
                        className="w-full h-7 rounded-lg bg-white/10 border border-white/20 text-white text-sm px-2 outline-none focus:border-white/40"
                      >
                        {ICON_NAMES.map((name) => (
                          <option key={name} value={name} className="bg-gray-900">{name}</option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <Button
                    onClick={() => removeTag(tag.id)}
                    variant="ghost"
                    size="icon-sm"
                    className="text-white/40 hover:text-red-400 hover:bg-red-500/10 shrink-0"
                  >
                    <Trash2 className="w-4 h-4" />
                  </Button>
                </div>
              ))}
            </div>
          )}

          {activeTab === 'display' && (
            <div className="space-y-4">
              <div className="space-y-2">
                <div className="flex justify-between">
                  <Label className="text-white/80">Icon Size</Label>
                  <span className="text-white/60 text-sm">{localConfig.display.iconSize}px</span>
                </div>
                <input
                  type="range"
                  min="32"
                  max="120"
                  value={localConfig.display.iconSize}
                  onChange={(e) => updateDisplay({ iconSize: Number(e.target.value) })}
                  className="w-full accent-white"
                />
              </div>

              <div className="space-y-2">
                <div className="flex justify-between">
                  <Label className="text-white/80">Border Radius</Label>
                  <span className="text-white/60 text-sm">{localConfig.display.iconBorderRadius}px</span>
                </div>
                <input
                  type="range"
                  min="0"
                  max="32"
                  value={localConfig.display.iconBorderRadius}
                  onChange={(e) => updateDisplay({ iconBorderRadius: Number(e.target.value) })}
                  className="w-full accent-white"
                />
              </div>

              <div className="space-y-2">
                <div className="flex justify-between">
                  <Label className="text-white/80">Spacing</Label>
                  <span className="text-white/60 text-sm">{localConfig.display.iconSpacing}px</span>
                </div>
                <input
                  type="range"
                  min="8"
                  max="60"
                  value={localConfig.display.iconSpacing}
                  onChange={(e) => updateDisplay({ iconSpacing: Number(e.target.value) })}
                  className="w-full accent-white"
                />
              </div>

              <div className="space-y-2">
                <div className="flex justify-between">
                  <Label className="text-white/80">Name Size</Label>
                  <span className="text-white/60 text-sm">{localConfig.display.nameSize}px</span>
                </div>
                <input
                  type="range"
                  min="8"
                  max="20"
                  value={localConfig.display.nameSize}
                  onChange={(e) => updateDisplay({ nameSize: Number(e.target.value) })}
                  className="w-full accent-white"
                />
              </div>

              <div className="space-y-2">
                <div className="flex justify-between">
                  <Label className="text-white/80">Max Width</Label>
                  <span className="text-white/60 text-sm">{localConfig.display.maxWidth}px</span>
                </div>
                <input
                  type="range"
                  min="600"
                  max="2400"
                  step="100"
                  value={localConfig.display.maxWidth}
                  onChange={(e) => updateDisplay({ maxWidth: Number(e.target.value) })}
                  className="w-full accent-white"
                />
              </div>

              <div className="flex items-center justify-between">
                <Label className="text-white/80">Show Name</Label>
                <button
                  onClick={() => updateDisplay({ showName: !localConfig.display.showName })}
                  className={`w-10 h-5 rounded-full transition-colors relative ${
                    localConfig.display.showName ? 'bg-white/30' : 'bg-white/10'
                  }`}
                >
                  <span
                    className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-transform ${
                      localConfig.display.showName ? 'left-5' : 'left-0.5'
                    }`}
                  />
                </button>
              </div>

              <div className="flex items-center justify-between">
                <Label className="text-white/80">Open in New Tab</Label>
                <button
                  onClick={() => updateDisplay({ openInNewTab: !localConfig.display.openInNewTab })}
                  className={`w-10 h-5 rounded-full transition-colors relative ${
                    localConfig.display.openInNewTab ? 'bg-white/30' : 'bg-white/10'
                  }`}
                >
                  <span
                    className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-transform ${
                      localConfig.display.openInNewTab ? 'left-5' : 'left-0.5'
                    }`}
                  />
                </button>
              </div>

              <div className="space-y-2">
                <Label className="text-white/80">Default Icon Color</Label>
                <div className="flex gap-2 items-center">
                  <input
                    type="color"
                    value={localConfig.display.defaultColor}
                    onChange={(e) => updateDisplay({ defaultColor: e.target.value })}
                    className="w-8 h-8 rounded cursor-pointer bg-transparent border-0"
                  />
                  <Input
                    value={localConfig.display.defaultColor}
                    onChange={(e) => updateDisplay({ defaultColor: e.target.value })}
                    className="bg-white/10 border-white/20 text-white text-sm h-8 flex-1"
                  />
                </div>
              </div>
            </div>
          )}

          {activeTab === 'background' && (
            <div className="space-y-4">
              <div className="space-y-2">
                <Label className="text-white/80">Background Type</Label>
                <div className="flex gap-2">
                  {(['gradient', 'image', 'color'] as const).map((type) => (
                    <button
                      key={type}
                      onClick={() => updateBackground({ type })}
                      className={`px-3 py-1.5 rounded-lg text-sm transition-colors capitalize ${
                        localConfig.background.type === type
                          ? 'bg-white/20 text-white'
                          : 'bg-white/5 text-white/50 hover:bg-white/10'
                      }`}
                    >
                      {type}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <Label className="text-white/80">
                  {localConfig.background.type === 'gradient' ? 'Gradient Classes' :
                   localConfig.background.type === 'image' ? 'Image URL' : 'Color Value'}
                </Label>
                <Input
                  value={localConfig.background.value}
                  onChange={(e) => updateBackground({ value: e.target.value })}
                  placeholder={
                    localConfig.background.type === 'gradient'
                      ? 'from-blue-900 via-purple-900 to-indigo-900'
                      : localConfig.background.type === 'image'
                      ? 'https://example.com/image.jpg'
                      : '#1a1a2e'
                  }
                  className="bg-white/10 border-white/20 text-white text-sm"
                />
                {localConfig.background.type === 'gradient' && (
                  <p className="text-xs text-white/40">Use Tailwind gradient classes (from-X via-Y to-Z)</p>
                )}
              </div>

              <div className="space-y-2">
                <div className="flex justify-between">
                  <Label className="text-white/80">Mask Opacity</Label>
                  <span className="text-white/60 text-sm">{localConfig.background.maskOpacity}</span>
                </div>
                <input
                  type="range"
                  min="0"
                  max="0.8"
                  step="0.05"
                  value={localConfig.background.maskOpacity}
                  onChange={(e) => updateBackground({ maskOpacity: Number(e.target.value) })}
                  className="w-full accent-white"
                />
              </div>

              <div className="space-y-2">
                <div className="flex justify-between">
                  <Label className="text-white/80">Background Blur</Label>
                  <span className="text-white/60 text-sm">{localConfig.background.blur}px</span>
                </div>
                <input
                  type="range"
                  min="0"
                  max="20"
                  value={localConfig.background.blur}
                  onChange={(e) => updateBackground({ blur: Number(e.target.value) })}
                  className="w-full accent-white"
                />
              </div>
            </div>
          )}

          {activeTab === 'widgets' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <Label className="text-white/80">Show Time</Label>
                <button
                  onClick={() => updateWidgets({ showTime: !localConfig.widgets.showTime })}
                  className={`w-10 h-5 rounded-full transition-colors relative ${
                    localConfig.widgets.showTime ? 'bg-white/30' : 'bg-white/10'
                  }`}
                >
                  <span
                    className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-transform ${
                      localConfig.widgets.showTime ? 'left-5' : 'left-0.5'
                    }`}
                  />
                </button>
              </div>

              <div className="flex items-center justify-between">
                <Label className="text-white/80">Show Search Bar</Label>
                <button
                  onClick={() => updateWidgets({ showSearchBar: !localConfig.widgets.showSearchBar })}
                  className={`w-10 h-5 rounded-full transition-colors relative ${
                    localConfig.widgets.showSearchBar ? 'bg-white/30' : 'bg-white/10'
                  }`}
                >
                  <span
                    className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-transform ${
                      localConfig.widgets.showSearchBar ? 'left-5' : 'left-0.5'
                    }`}
                  />
                </button>
              </div>

              <div className="flex items-center justify-between">
                <Label className="text-white/80">Show Seconds</Label>
                <button
                  onClick={() => updateWidgets({ showSeconds: !localConfig.widgets.showSeconds })}
                  className={`w-10 h-5 rounded-full transition-colors relative ${
                    localConfig.widgets.showSeconds ? 'bg-white/30' : 'bg-white/10'
                  }`}
                >
                  <span
                    className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-transform ${
                      localConfig.widgets.showSeconds ? 'left-5' : 'left-0.5'
                    }`}
                  />
                </button>
              </div>

              <div className="space-y-2">
                <Label className="text-white/80">Search Engine</Label>
                <select
                  value={localConfig.widgets.searchEngine}
                  onChange={(e) => updateWidgets({ searchEngine: e.target.value })}
                  className="w-full h-8 rounded-lg bg-white/10 border border-white/20 text-white text-sm px-2 outline-none focus:border-white/40"
                >
                  <option value="google" className="bg-gray-900">Google</option>
                  <option value="bing" className="bg-gray-900">Bing</option>
                  <option value="baidu" className="bg-gray-900">Baidu</option>
                  <option value="duckduckgo" className="bg-gray-900">DuckDuckGo</option>
                </select>
              </div>

              <div className="space-y-2">
                <div className="flex justify-between">
                  <Label className="text-white/80">Font Size</Label>
                  <span className="text-white/60 text-sm">{localConfig.widgets.fontSize}px</span>
                </div>
                <input
                  type="range"
                  min="30"
                  max="150"
                  value={localConfig.widgets.fontSize}
                  onChange={(e) => updateWidgets({ fontSize: Number(e.target.value) })}
                  className="w-full accent-white"
                />
              </div>

              <div className="space-y-2">
                <Label className="text-white/80">Font Color</Label>
                <div className="flex gap-2 items-center">
                  <input
                    type="color"
                    value={localConfig.widgets.fontColor}
                    onChange={(e) => updateWidgets({ fontColor: e.target.value })}
                    className="w-8 h-8 rounded cursor-pointer bg-transparent border-0"
                  />
                  <Input
                    value={localConfig.widgets.fontColor}
                    onChange={(e) => updateWidgets({ fontColor: e.target.value })}
                    className="bg-white/10 border-white/20 text-white text-sm h-8 flex-1"
                  />
                </div>
              </div>
            </div>
          )}

          {activeTab === 'apps' && (
            <div className="space-y-3">
              <p className="text-sm text-white/60">选择要在书签区显示的内置应用；关闭后该应用从首页隐藏。此配置会随账号跨设备同步。</p>
              {APP_MANIFEST.length === 0 && (
                <p className="text-center text-white/40 py-8">暂无内置应用</p>
              )}
              {APP_MANIFEST.map((app) => {
                const hidden = localConfig.apps?.[app.id]?.hidden ?? false
                const Icon = app.icon
                return (
                  <div key={app.id} className="flex items-center gap-3 bg-white/5 rounded-lg p-3">
                    <div className={`w-9 h-9 rounded-lg bg-gradient-to-br ${app.accent} flex items-center justify-center`}>
                      <Icon className="w-5 h-5 text-white" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-white/90 text-sm">{app.name}</p>
                      <p className="text-white/40 text-xs">{app.description}</p>
                    </div>
                    <button
                      onClick={() => updateApps({ [app.id]: { hidden: !hidden } })}
                      className={`w-10 h-5 rounded-full transition-colors relative ${
                        !hidden ? 'bg-white/30' : 'bg-white/10'
                      }`}
                      title={hidden ? '显示' : '隐藏'}
                    >
                      <span
                        className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-transform ${
                          !hidden ? 'left-5' : 'left-0.5'
                        }`}
                      />
                    </button>
                  </div>
                )
              })}

              <div className="border-t border-white/10 pt-3 space-y-2">
                <p className="text-sm text-white/80">应用布局 · 失效引用</p>
                <p className="text-xs text-white/40">
                  书签被删掉后，分组里的卡片会先隐藏但不落盘；这里才真正清理。
                  清理前会把旧布局备份到本机（不随配置同步），可以撤销。
                </p>
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    onClick={() => onCleanupLayout?.()}
                    disabled={layoutInvalidCount === 0 || !onCleanupLayout}
                    className="bg-white/10 hover:bg-white/20 text-white border border-white/20"
                  >
                    清理失效引用（{layoutInvalidCount}）
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => onUndoLayoutCleanup?.()}
                    disabled={!layoutBackupAt || !onUndoLayoutCleanup}
                    className="text-white/70 hover:text-white hover:bg-white/10"
                  >
                    撤销上次清理
                  </Button>
                </div>
                {layoutBackupAt ? (
                  <p className="text-xs text-white/40">
                    备份时间：{new Date(layoutBackupAt).toLocaleString()}
                  </p>
                ) : null}
                {layoutInvalidCount === 0 ? (
                  <p className="text-xs text-white/40">当前没有失效引用，无需清理。</p>
                ) : null}
              </div>
            </div>
          )}

          {activeTab === 'webdav' && (
            <div className="space-y-4">
              <div className="space-y-2">
                <Label className="text-white/80">WebDAV URL</Label>
                <Input
                  value={webdavInfo?.url || ''}
                  onChange={(e) => setWebdavInfo(prev => prev ? { ...prev, url: e.target.value } : { url: e.target.value, username: '', password: '' })}
                  placeholder="https://example.com/dav"
                  className="bg-white/10 border-white/20 text-white text-sm"
                />
              </div>

              <div className="space-y-2">
                <Label className="text-white/80">Username</Label>
                <Input
                  value={webdavInfo?.username || ''}
                  onChange={(e) => setWebdavInfo(prev => prev ? { ...prev, username: e.target.value } : { url: '', username: e.target.value, password: '' })}
                  placeholder="username"
                  className="bg-white/10 border-white/20 text-white text-sm"
                />
              </div>

              <div className="space-y-2">
                <Label className="text-white/80">Password</Label>
                <Input
                  type="password"
                  value={webdavInfo?.password || ''}
                  onChange={(e) => setWebdavInfo(prev => prev ? { ...prev, password: e.target.value } : { url: '', username: '', password: e.target.value })}
                  placeholder="password"
                  className="bg-white/10 border-white/20 text-white text-sm"
                />
              </div>

              <div className="space-y-2">
                <Label className="text-white/80">Bookmark Data Path</Label>
                <Input
                  value={localConfig.bookmarkPath}
                  onChange={(e) => updateConfig({ bookmarkPath: e.target.value })}
                  className="bg-white/10 border-white/20 text-white text-sm"
                />
                <p className="text-xs text-white/40">Path to the utags-bookmarks.json file on WebDAV</p>
              </div>

              <div className="space-y-2">
                <div className="flex justify-between">
                  <Label className="text-white/80">Auto Refresh Interval</Label>
                  <span className="text-white/60 text-sm">
                    {localConfig.autoRefreshInterval ?? 60} min
                  </span>
                </div>
                <input
                  type="range"
                  min="0"
                  max="240"
                  step="5"
                  value={localConfig.autoRefreshInterval ?? 60}
                  onChange={(e) => updateConfig({ autoRefreshInterval: Number(e.target.value) })}
                  className="w-full accent-white"
                />
                <p className="text-xs text-white/40">
                  {localConfig.autoRefreshInterval === 0
                    ? 'Auto refresh disabled'
                    : `Automatically refresh data every ${localConfig.autoRefreshInterval ?? 60} minutes`}
                </p>
              </div>

              <div className="pt-4 flex gap-2 border-t border-white/10">
                <Button
                  onClick={() => {
                    if (webdavInfo) {
                      saveWebDAVConfig(webdavInfo)
                      alert('WebDAV 配置已保存')
                    }
                  }}
                  className="bg-white/10 hover:bg-white/20 text-white border border-white/20"
                >
                  保存 WebDAV 配置
                </Button>
                <Button
                  onClick={resetToDefaults}
                  variant="outline"
                  className="bg-white/5 border-white/20 text-white/60 hover:text-white hover:bg-white/10"
                >
                  Reset to Defaults
                </Button>
              </div>
            </div>
          )}

          {activeTab === 'remotestorage' && (
            <div className="space-y-4">
              <p className="text-sm text-white/60">
                Sync your PouchDB data to RemoteStorage for distributed storage across cloud providers.
              </p>
              <RemoteStorageSyncWrapper />
            </div>
          )}

          {activeTab === 'favorites' && (
            <div className="space-y-4">
              <p className="text-sm text-white/60">
                收藏书签位于 WebDAV 的 <code className="text-white/80">app_data/favorites/YYYY/YYYY-MM/bm_*.json</code>。
                归档会把历史月份的单文件合并为 <code className="text-white/80">archive-YYYY-MM.json</code> 快照（当前月永不归档）。
                系统会在新月份第一天自动归档；也可在此手动触发。
              </p>

              <div className="flex items-center gap-2">
                <Button
                  onClick={async () => {
                    const wdav = loadWebDAVConfig()
                    if (!wdav) {
                      alert('请先在 WebDAV 标签页配置连接')
                      return
                    }
                    setArchiving(true)
                    setArchiveLog(null)
                    try {
                      const res = await archiveFavorites(wdav)
                      setArchiveLog(res)
                    } catch (e) {
                      setArchiveLog({ archived: [], skipped: [], errors: [{ ym: '-', message: e instanceof Error ? e.message : String(e) }] })
                    } finally {
                      setArchiving(false)
                    }
                  }}
                  disabled={archiving}
                  className="bg-white/10 hover:bg-white/20 text-white border border-white/20"
                >
                  {archiving ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin mr-1" />
                      归档中...
                    </>
                  ) : (
                    '运行归档'
                  )}
                </Button>
              </div>

              {archiveLog && <ArchiveLogView log={archiveLog} />}

              <hr className="border-white/10" />

              <div className="space-y-3 pt-1">
                <p className="text-sm font-medium text-white/80">RemoteStorage 收藏源</p>
                <p className="text-sm text-white/60">
                  复用上方「RemoteStorage」标签页已登录的连接（同一个存储账号），
                  书签同样位于 <code className="text-white/80">app_data/favorites/...</code>，无需单独配置地址与 Token。
                </p>

                {rsConnected ? (
                  <div className="flex items-center gap-2">
                    <Button
                      onClick={async () => {
                        setRsArchiving(true)
                        setRsArchiveLog(null)
                        try {
                          const res = await archiveFavoritesOnRS()
                          setRsArchiveLog(res)
                        } catch (e) {
                          setRsArchiveLog({ archived: [], skipped: [], errors: [{ ym: '-', message: e instanceof Error ? e.message : String(e) }] })
                        } finally {
                          setRsArchiving(false)
                        }
                      }}
                      disabled={rsArchiving}
                      className="bg-white/10 hover:bg-white/20 text-white border border-white/20"
                    >
                      {rsArchiving ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin mr-1" />
                          归档中...
                        </>
                      ) : (
                        '运行归档（RemoteStorage）'
                      )}
                    </Button>
                  </div>
                ) : (
                  <p className="text-sm text-yellow-300/80">
                    尚未连接 RemoteStorage。请先在「RemoteStorage」标签页完成登录，即可使用收藏归档功能。
                  </p>
                )}

                {rsArchiveLog && <ArchiveLogView log={rsArchiveLog} />}

                <hr className="border-white/10" />

                <div className="space-y-3 pt-1">
                  <p className="text-sm font-medium text-white/80">历史月份清理</p>
                  <p className="text-sm text-white/60">
                    归档完成后，把更早月份的 <code className="text-white/80">bm_*.json</code> 移入该月目录下的{' '}
                    <code className="text-white/80">archive/</code> 子目录（默认，可回滚）。
                    只有「快照存在、条目齐全、书签库里每个 URL 都还在」时才动手，任何一项不满足就整月跳过；
                    当月与上月不动。
                  </p>

                  <div className="flex flex-wrap gap-1">
                    {CLEANUP_MODES.map((m) => {
                      const active = (localConfig.favoritesCleanup ?? 'move') === m.value
                      return (
                        <button
                          key={m.value}
                          type="button"
                          onClick={() => updateConfig({ favoritesCleanup: m.value })}
                          className={`px-3 py-1.5 text-xs rounded border transition-colors ${
                            active
                              ? 'bg-white/20 border-white/40 text-white'
                              : 'bg-white/5 border-white/10 text-white/50 hover:text-white/80'
                          }`}
                          title={m.hint}
                        >
                          {m.label}
                        </button>
                      )
                    })}
                  </div>
                  <p className="text-xs text-white/40">
                    {CLEANUP_MODES.find((m) => m.value === (localConfig.favoritesCleanup ?? 'move'))?.hint}
                  </p>
                  {(localConfig.favoritesCleanup ?? 'move') === 'delete' && (
                    <p className="text-xs text-red-400">
                      直接删除不可恢复（RemoteStorage 没有回收站）。建议先用「移到 archive」观察一个月。
                    </p>
                  )}

                  <div className="flex items-center gap-2">
                    <Button
                      onClick={async () => {
                        setRsCleaning(true)
                        setRsCleanupLog(null)
                        try {
                          const knownUrls = await listBookmarkUrls()
                          const res = await cleanupArchivedFavoritesOnRS({
                            mode: localConfig.favoritesCleanup ?? 'move',
                            keepMonths: 1,
                            knownUrls,
                          })
                          setRsCleanupLog(res)
                        } catch (e) {
                          setRsCleanupLog({
                            moved: 0,
                            removed: 0,
                            skipped: [],
                            errors: [{ ym: '-', message: e instanceof Error ? e.message : String(e) }],
                          })
                        } finally {
                          setRsCleaning(false)
                        }
                      }}
                      disabled={
                        rsCleaning || !rsConnected || (localConfig.favoritesCleanup ?? 'move') === 'off'
                      }
                      className="bg-white/10 hover:bg-white/20 text-white border border-white/20"
                    >
                      {rsCleaning ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin mr-1" />
                          清理中...
                        </>
                      ) : (
                        '立即清理（RemoteStorage）'
                      )}
                    </Button>
                  </div>

                  {rsCleanupLog && <CleanupLogView log={rsCleanupLog} />}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex justify-end gap-2 pt-4 border-t border-white/10">
          <Button
            onClick={() => onOpenChange(false)}
            variant="outline"
            className="bg-white/5 border-white/20 text-white/60 hover:text-white hover:bg-white/10"
          >
            Cancel
          </Button>
          <Button
            onClick={handleSave}
            disabled={saving}
            className="bg-white/20 hover:bg-white/30 text-white border border-white/20"
          >
            {saving ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin mr-1" />
                Saving...
              </>
            ) : (
              'Save'
            )}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
