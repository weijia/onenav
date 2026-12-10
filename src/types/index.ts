// WebDAV connection config (shared)
export interface WebDAVConfig {
  url: string
  username: string
  password: string
}

// App config (app_data/onenav/config.json)
export interface TagConfig {
  id: string
  label: string
  tag: string
  icon: string // Lucide icon name
  order: number
}

export interface DisplayConfig {
  iconSize: number
  iconBorderRadius: number
  iconSpacing: number
  showName: boolean
  nameSize: number
  maxWidth: number
  openInNewTab: boolean
  defaultColor: string
}

export interface BackgroundConfig {
  type: 'gradient' | 'image' | 'color'
  value: string
  maskOpacity: number
  blur: number
}

export interface WidgetsConfig {
  showTime: boolean
  showSearchBar: boolean
  showSeconds: boolean
  searchEngine: string
  fontSize: number
  fontColor: string
}

export interface AppConfig {
  version: number
  tags: TagConfig[]
  bookmarkPath: string
  display: DisplayConfig
  background: BackgroundConfig
  widgets: WidgetsConfig
  pinnedBookmarks?: string[] // 固定的书签 URL 列表
  autoRefreshInterval?: number // 自动刷新间隔（分钟），0 表示禁用，默认 60
  apps?: Record<string, AppVisibility> // 内置小应用（如记账）的显示/隐藏配置，跨设备同步
  layout?: AppLayout // 应用区分组布局（「我的应用」分组 + 「可用应用」排序），跨设备同步
  /** 历史月份收藏清理档位；缺省视为 'move'（旧配置升级后行为不变，且不删除数据） */
  favoritesCleanup?: FavoritesCleanupMode
}

/** 单个内置应用的可见性配置 */
export interface AppVisibility {
  hidden: boolean
}

/**
 * 应用区布局里的一个条目。
 * - kind=app：id 为 APP_MANIFEST 的应用 id
 * - kind=bookmark：id 为书签 url，url 冗余存一份，title 仅作显示兜底
 */
export interface AppLayoutItem {
  kind: 'app' | 'bookmark'
  id: string
  url?: string
  title?: string
  order: number
  /** 来自公共收藏源的外链（不在本地书签库里）：只按 title/url 渲染，不当作「书签已删除」 */
  external?: boolean
}

/** 一层分组，不支持嵌套 */
export interface AppLayoutGroup {
  id: string
  name: string
  order: number
  items: AppLayoutItem[]
  collapsed?: boolean
}

/**
 * 应用区分组布局。
 * looseOrder 是「可用应用」区的顺序偏好（包含已入组的 id，出组时天然复原位置）。
 */
export interface AppLayout {
  version: number
  groups: AppLayoutGroup[]
  looseOrder: string[]
  /** 「可用应用」区是否折叠；缺省视为展开，保证升级后行为不变 */
  looseCollapsed?: boolean
}

// utags bookmark types (simplified)
export interface BookmarkMeta {
  url?: string
  title?: string
  shortTitle?: string
  description?: string
  note?: string
  favicon?: string
  coverImage?: string
  mainUrl?: string
  created?: number
  updated?: number
  deleted?: number
  lang?: string
  rating?: number
  read?: boolean
}

export interface BookmarkEntry {
  tags: string[]
  meta: BookmarkMeta
  hilights?: Array<{ text: string; color: string; note?: string }>
  deletedMeta?: { deleted: number; actionType: string }
}

export interface BookmarksStore {
  data: Record<string, BookmarkEntry>
  meta: {
    databaseVersion: number
    extensionVersion?: string
    created: number
    updated: number
  }
}

// Processed bookmark for display
export interface DisplayBookmark {
  url: string
  title: string
  description: string
  favicon: string
  color: string
  tags: string[]
  isPinned: boolean
}

// 收藏书签原始结构（app_data/favorites/YYYY/YYYY-MM/bm_*.json）
// 字段与 PouchDB BookmarkDoc 基本一致
export interface RawFavoritesBookmark {
  _id?: string
  type?: string
  url: string
  title?: string
  tags?: string[]
  description?: string
  icon?: string
  clicks?: number
  lastClickedAt?: number
  createdAt?: number
  updatedAt?: number
  deleted?: boolean
}

// 归档执行结果
export interface ArchiveResult {
  archived: string[] // 成功归档的 YYYY-MM
  skipped: string[] // 跳过的 YYYY-MM（已存在 / 当月）
  errors: { ym: string; message: string }[] // 失败月份
}

/**
 * 历史月份收藏清理档位：
 * - off：只归档不清理
 * - move：移到该月目录下的 archive/ 子目录（默认，可回滚）
 * - delete：直接删除（RemoteStorage 无回收站，不可恢复）
 */
export type FavoritesCleanupMode = 'off' | 'move' | 'delete'

/** 历史月份清理结果 */
export interface FavoritesCleanupResult {
  moved: number // 移动成功的文件数
  removed: number // 删除成功的文件数
  skipped: string[] // 跳过的原因（形如 "2026-10 (快照缺失)"）
  errors: { ym: string; message: string }[] // 失败月份
}
