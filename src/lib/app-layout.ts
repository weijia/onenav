// 应用区布局（分组）的纯函数层。
//
// 目标：把「我的应用」（用户自建分组）与「可用应用」（尚未入组的应用池）这件事
// 收敛成一份可序列化的数据 + 一组不依赖 React 的纯函数，便于单测与多端合并。
//
// 几条恒定约束（后续改动请勿破坏，单测会检查）：
// 1. 只有一层分组：组内不再嵌套子组（parentId 一律不认，迁移时直接丢弃）。
// 2. 一个应用同一时刻只能出现在一个位置：进了组就不再算「可用应用」。
// 3. 书签卡片是**引用**：只记 url（作为 id），标题只作显示兜底，不复制书签本身。
// 4. `order` 是派生字段：任何变更后都重新编号为 0..n-1，避免数组顺序与 order 打架。
// 5. 任何入口读到的脏数据都要能被 normalizeAppLayout 修成合法结构，不抛错。

import type { AppLayout, AppLayoutGroup, AppLayoutItem } from '@/types'

export const APP_LAYOUT_VERSION = 1

const UNNAMED_GROUP = '未命名分组'

/** 应用与书签条目在布局里的稳定键，用于去重与移动 */
export function itemKey(item: Pick<AppLayoutItem, 'kind' | 'id'>): string {
  return `${item.kind}:${item.id}`
}

/** 空白布局：无分组、无顺序偏好，全部应用都落在「可用应用」区，行为与旧版一致 */
export function createEmptyAppLayout(): AppLayout {
  return { version: APP_LAYOUT_VERSION, groups: [], looseOrder: [] }
}

/** 生成不会与已有分组冲突的 id */
export function newGroupId(existing: AppLayoutGroup[] = []): string {
  const used = new Set(existing.map((g) => g.id))
  let n = 1
  while (used.has(`g${n}`)) n += 1
  return `g${n}`
}

function renumber<T extends { order: number }>(list: T[]): T[] {
  return list.map((entry, index) => ({ ...entry, order: index }))
}

function asFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function sortByOrder<T extends { order: number }>(list: T[]): T[] {
  return list.slice().sort((a, b) => a.order - b.order)
}

function normalizeItem(raw: unknown): AppLayoutItem | null {
  if (!raw || typeof raw !== 'object') return null
  const candidate = raw as Partial<AppLayoutItem>
  const kind = candidate.kind === 'bookmark' ? 'bookmark' : candidate.kind === 'app' ? 'app' : null
  if (!kind) return null
  const id = typeof candidate.id === 'string' ? candidate.id.trim() : ''
  if (!id) return null
  const order = asFiniteNumber(candidate.order) ?? 0
  const item: AppLayoutItem = { kind, id, order }
  if (kind === 'bookmark') {
    // 书签条目以 url 为 id；两者不一致时以 id 为准并回填 url
    item.url = typeof candidate.url === 'string' && candidate.url ? candidate.url : id
    if (typeof candidate.title === 'string' && candidate.title.trim()) {
      item.title = candidate.title.trim()
    }
    if (candidate.external === true) item.external = true
  }
  return item
}

function normalizeGroup(raw: unknown): AppLayoutGroup | null {
  if (!raw || typeof raw !== 'object') return null
  const candidate = raw as Partial<AppLayoutGroup> & { parentId?: unknown; items?: unknown }
  const id = typeof candidate.id === 'string' ? candidate.id.trim() : ''
  if (!id) return null
  const name = typeof candidate.name === 'string' && candidate.name.trim() ? candidate.name.trim() : UNNAMED_GROUP
  const order = asFiniteNumber(candidate.order) ?? 0
  const rawItems = Array.isArray(candidate.items) ? candidate.items : []

  const seen = new Set<string>()
  const items: AppLayoutItem[] = []
  for (const rawItem of rawItems) {
    const item = normalizeItem(rawItem)
    if (!item) continue
    const key = itemKey(item)
    if (seen.has(key)) continue // 同组内重复条目只留第一份
    seen.add(key)
    items.push(item)
  }

  const group: AppLayoutGroup = {
    id,
    name,
    order,
    items: renumber(sortByOrder(items)),
  }
  // 只保留显式 true 的折叠状态，避免默认值把旧数据「改坏」
  if (candidate.collapsed === true) group.collapsed = true
  // parentId 一律忽略：本布局只支持一层
  return group
}

/**
 * 把任意来源（localStorage / PouchDB / WebDAV / 旧版本配置）的布局修成合法结构。
 * 永远不会抛错：拿不到有效数据就返回空白布局。
 */
export function normalizeAppLayout(raw: unknown): AppLayout {
  if (!raw || typeof raw !== 'object') return createEmptyAppLayout()
  const candidate = raw as Partial<AppLayout> & { groups?: unknown; looseOrder?: unknown }

  const rawGroups = Array.isArray(candidate.groups) ? candidate.groups : []
  const groups: AppLayoutGroup[] = []
  const usedGroupIds = new Set<string>()
  // 跨组去重：同一个应用/书签只归属最先出现的那个组
  const usedItemKeys = new Set<string>()

  for (const rawGroup of rawGroups) {
    const group = normalizeGroup(rawGroup)
    if (!group) continue
    if (usedGroupIds.has(group.id)) continue
    usedGroupIds.add(group.id)
    group.items = group.items.filter((item) => {
      const key = itemKey(item)
      if (usedItemKeys.has(key)) return false
      usedItemKeys.add(key)
      return true
    })
    groups.push(group)
  }

  const rawLoose = Array.isArray(candidate.looseOrder) ? candidate.looseOrder : []
  const looseOrder: string[] = []
  const seenLoose = new Set<string>()
  for (const entry of rawLoose) {
    if (typeof entry !== 'string') continue
    const id = entry.trim()
    if (!id || seenLoose.has(id)) continue
    seenLoose.add(id)
    looseOrder.push(id)
  }

  return {
    version: APP_LAYOUT_VERSION,
    groups: renumber(sortByOrder(groups)),
    looseOrder,
    // 只保留显式 true，缺省即展开——升级后视觉与旧版一致
    ...(candidate.looseCollapsed === true ? { looseCollapsed: true } : {}),
  }
}

/** 已被分组的应用 id 集合 */
export function groupedAppIds(layout: AppLayout): Set<string> {
  const ids = new Set<string>()
  for (const group of layout.groups) {
    for (const item of group.items) {
      if (item.kind === 'app') ids.add(item.id)
    }
  }
  return ids
}

function findGroup(layout: AppLayout, groupId: string): AppLayoutGroup | undefined {
  return layout.groups.find((group) => group.id === groupId)
}

/** 从所有组里摘掉某条目，返回新布局 */
function detachEverywhere(layout: AppLayout, key: string): AppLayout {
  return {
    ...layout,
    groups: layout.groups.map((group) => ({
      ...group,
      items: renumber(group.items.filter((item) => itemKey(item) !== key)),
    })),
  }
}

// ==================== 分组管理 ====================

/** 新建分组，默认追加在末尾 */
export function addGroup(layout: AppLayout, name: string, id?: string): AppLayout {
  const groupId = id && !findGroup(layout, id) ? id : newGroupId(layout.groups)
  const group: AppLayoutGroup = {
    id: groupId,
    name: name.trim() || UNNAMED_GROUP,
    order: layout.groups.length,
    items: [],
  }
  return { ...layout, groups: [...layout.groups, group] }
}

export function renameGroup(layout: AppLayout, groupId: string, name: string): AppLayout {
  const trimmed = name.trim()
  if (!trimmed) return layout
  return {
    ...layout,
    groups: layout.groups.map((group) => (group.id === groupId ? { ...group, name: trimmed } : group)),
  }
}

/**
 * 删除分组：组内的应用回到「可用应用」区（looseOrder 里本来就有，天然复原），
 * 组内的书签引用随组一起丢弃（书签本身不受影响）。
 */
export function removeGroup(layout: AppLayout, groupId: string): AppLayout {
  if (!findGroup(layout, groupId)) return layout
  return {
    ...layout,
    groups: renumber(layout.groups.filter((group) => group.id !== groupId)),
  }
}

/**
 * 把分组移动到目标下标（用于上移/下移或拖拽排序）。
 * targetIndex 以「原列表」的下标计：移走自身后再插入，语义与互换一致。
 */
export function moveGroup(layout: AppLayout, groupId: string, targetIndex: number): AppLayout {
  const index = layout.groups.findIndex((group) => group.id === groupId)
  if (index < 0) return layout
  const groups = layout.groups.slice()
  const [moved] = groups.splice(index, 1)
  const bounded = Math.max(0, Math.min(groups.length, targetIndex))
  groups.splice(bounded, 0, moved)
  return { ...layout, groups: renumber(groups) }
}

/** 折叠/展开分组（纯展示状态，随布局一起同步） */
export function toggleGroupCollapsed(layout: AppLayout, groupId: string): AppLayout {
  return {
    ...layout,
    groups: layout.groups.map((group) =>
      group.id === groupId ? { ...group, collapsed: !group.collapsed } : group,
    ),
  }
}

/** 折叠/展开「可用应用」区（同样随布局同步，多端一致） */
export function toggleLooseCollapsed(layout: AppLayout): AppLayout {
  const next = { ...layout }
  if (layout.looseCollapsed) {
    delete next.looseCollapsed
  } else {
    next.looseCollapsed = true
  }
  return next
}

// ==================== 条目管理 ====================

/**
 * 把条目放进分组（应用或书签引用共用）。
 * 同一置位约束：会先从其他所有组摘掉，再插到目标组指定位置。
 */
export function addItemToGroup(
  layout: AppLayout,
  groupId: string,
  item: Omit<AppLayoutItem, 'order'>,
  index?: number,
): AppLayout {
  const group = findGroup(layout, groupId)
  if (!group) return layout
  const detached = detachEverywhere(layout, itemKey(item))

  const next: AppLayoutItem = { ...item, order: 0 }
  const items = findGroup(detached, groupId)!.items.slice()
  const at = index === undefined ? items.length : Math.max(0, Math.min(items.length, index))
  items.splice(at, 0, next)

  return {
    ...detached,
    groups: detached.groups.map((entry) =>
      entry.id === groupId ? { ...entry, items: renumber(items) } : entry,
    ),
  }
}

/** 从分组移除条目；应用会回到「可用应用」，书签引用直接丢弃 */
export function removeItemFromGroup(layout: AppLayout, _groupId: string, key: string): AppLayout {
  // 单置位不变量保证条目最多只在一个组里，所以按 key 全局摘除即可
  return detachEverywhere(layout, key)
}

/** 在组内重排（拖拽排序用） */
export function reorderItemInGroup(layout: AppLayout, groupId: string, key: string, targetIndex: number): AppLayout {
  const group = findGroup(layout, groupId)
  if (!group) return layout
  const index = group.items.findIndex((item) => itemKey(item) === key)
  if (index < 0) return layout
  const items = group.items.slice()
  const [moved] = items.splice(index, 1)
  const bounded = Math.max(0, Math.min(items.length, targetIndex))
  items.splice(bounded, 0, moved)
  return {
    ...layout,
    groups: layout.groups.map((entry) =>
      entry.id === groupId ? { ...entry, items: renumber(items) } : entry,
    ),
  }
}

/** 跨组移动（拖拽用），保留条目自身信息 */
export function moveItemBetweenGroups(
  layout: AppLayout,
  fromGroupId: string,
  toGroupId: string,
  key: string,
  targetIndex?: number,
): AppLayout {
  if (fromGroupId === toGroupId) {
    return targetIndex === undefined ? layout : reorderItemInGroup(layout, fromGroupId, key, targetIndex)
  }
  const from = findGroup(layout, fromGroupId)
  const item = from?.items.find((entry) => itemKey(entry) === key)
  if (!item) return layout
  const removed = removeItemFromGroup(layout, fromGroupId, key)
  return addItemToGroup(removed, toGroupId, { kind: item.kind, id: item.id, url: item.url, title: item.title }, targetIndex)
}

/** 调整「可用应用」区顺序；未列出的应用按原有顺序补在后面 */
export function setLooseOrder(layout: AppLayout, order: string[]): AppLayout {
  const seen = new Set<string>()
  const looseOrder: string[] = []
  for (const id of order) {
    if (typeof id !== 'string') continue
    const trimmed = id.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    looseOrder.push(trimmed)
  }
  return { ...layout, looseOrder }
}

// ==================== 渲染解析 ====================

export interface ResolvedGroup {
  id: string
  name: string
  order: number
  collapsed: boolean
  /** 组内条目（应用与书签引用按原顺序混排，已剔除不可用应用） */
  entries: AppLayoutItem[]
  /** 组内应用 id（entries 的子集，便于判断与测试） */
  appIds: string[]
  /** 组内书签引用（原样保留，由调用方判断书签是否还存在） */
  bookmarks: AppLayoutItem[]
}

/**
 * 把布局解析成可直接渲染的两段结构：
 * - groups：每个组的应用 id 与书签引用（已按 order 排好）
 * - looseAppIds：「可用应用」区，按 looseOrder 优先、其余按 manifest 原顺序
 */
export function resolveSections(
  layout: AppLayout,
  appIds: string[],
  isAppAvailable?: (id: string) => boolean,
  isBookmarkVisible?: (item: AppLayoutItem) => boolean,
): { groups: ResolvedGroup[]; looseAppIds: string[] } {
  const available = (id: string) => (isAppAvailable ? isAppAvailable(id) : true)
  const visibleBookmark = (item: AppLayoutItem) => (isBookmarkVisible ? isBookmarkVisible(item) : true)
  const grouped = groupedAppIds(layout)

  const groups: ResolvedGroup[] = sortByOrder(layout.groups).map((group) => {
    // 保持组内原有混排顺序：应用与书签卡片可以交错
    const entries = group.items
      .slice()
      .sort((a, b) => a.order - b.order)
      .filter((item) => (item.kind === 'bookmark' ? visibleBookmark(item) : available(item.id)))
    return {
      id: group.id,
      name: group.name,
      order: group.order,
      collapsed: group.collapsed === true,
      entries,
      appIds: entries.filter((item) => item.kind === 'app').map((item) => item.id),
      bookmarks: entries.filter((item) => item.kind === 'bookmark'),
    }
  })

  const looseIds = appIds.filter((id) => !grouped.has(id) && available(id))
  const rank = new Map<string, number>()
  layout.looseOrder.forEach((id, index) => rank.set(id, index))
  const looseAppIds = looseIds
    .map((id, index) => ({ id, index }))
    .sort((a, b) => {
      const ra = rank.has(a.id) ? rank.get(a.id)! : Number.MAX_SAFE_INTEGER
      const rb = rank.has(b.id) ? rank.get(b.id)! : Number.MAX_SAFE_INTEGER
      return ra === rb ? a.index - b.index : ra - rb
    })
    .map((entry) => entry.id)

  return { groups, looseAppIds }
}

/**
 * 清理失效引用：不存在于 manifest 的应用条目、已被删除的书签条目。
 * 用于书签被删后不留下「点了没反应」的卡片。
 *
 * `external: true` 的收藏源外链从来不在本地书签库里，由本函数自己豁免，
 * 不依赖调用方把外链 url 混进有效集合（混进去反而会掩盖调用方的口径错误）。
 */
export function pruneLayout(
  layout: AppLayout,
  appIds: string[],
  bookmarkUrls: string[] | Set<string>,
): AppLayout {
  const validApps = new Set(appIds)
  const validBookmarks = bookmarkUrls instanceof Set ? bookmarkUrls : new Set(bookmarkUrls)
  return {
    ...layout,
    groups: layout.groups.map((group) => ({
      ...group,
      items: renumber(
        group.items.filter((item) => {
          if (item.kind === 'app') return validApps.has(item.id)
          if (item.external === true) return true
          return validBookmarks.has(item.url || item.id)
        }),
      ),
    })),
    looseOrder: layout.looseOrder.filter((id) => validApps.has(id)),
  }
}

/** 判定失效引用所需的三份事实。 */
export interface BookmarkVisibilityState {
  /** 本地书签库里现存的 key（url 或 id）。 */
  known: ReadonlySet<string>
  /** 已被软删除的 key（`deleted: true` 的书签，删除标记同步到本机后才有）。 */
  deleted: ReadonlySet<string>
  /** 本机是否已完成过一次成功的书签库加载。false 时一律「未知 → 显示」。 */
  loaded: boolean
}

/**
 * 组内书签引用是否该显示。顺序固定，任何一条改动都可能造成误删或死卡：
 * 1. `external === true` → 显示（外链不在本地库，永远不算失效）；
 * 2. 本地库命中 → 显示；
 * 3. 软删除集合命中 → 隐藏（删除是明确信号）；
 * 4. 其余情况只有在「本机已成功加载过一次」时才隐藏。
 *
 * 第 4 条是刻意的：宁可多留一张灰卡，也不要在同步还没跟上时让卡片凭空消失。
 */
export function isBookmarkRefVisible(
  item: AppLayoutItem,
  state: BookmarkVisibilityState,
): boolean {
  const key = item.url || item.id
  if (item.external === true) return true
  if (state.known.has(key)) return true
  if (state.deleted.has(key)) return false
  return !state.loaded
}

/**
 * 多端合并：组按 id 取并集、组内条目按 key 取并集、looseOrder 取并集。
 *
 * 沿用 `unionAppsVisibility` 的思路——宁可保留两边的自定义，也不让某一端
 * 覆盖另一端的布局。冲突（同一条目出现在不同组）以先出现者为准。
 */
export function mergeAppLayouts(layouts: AppLayout[]): AppLayout {
  const normalized = layouts.map((layout) => normalizeAppLayout(layout))
  const merged: AppLayout = createEmptyAppLayout()
  const usedItemKeys = new Set<string>()

  for (const layout of normalized) {
    for (const group of layout.groups) {
      const existing = merged.groups.find((entry) => entry.id === group.id)
      const items = group.items.filter((item) => {
        const key = itemKey(item)
        if (usedItemKeys.has(key)) return false
        usedItemKeys.add(key)
        return true
      })
      if (!existing) {
        merged.groups.push({ ...group, items })
        continue
      }
      // 同名组：保留先到的名字与折叠状态，追加对方新增的条目
      existing.items = renumber([...existing.items, ...items])
    }
    for (const id of layout.looseOrder) {
      if (!merged.looseOrder.includes(id)) merged.looseOrder.push(id)
    }
  }

  merged.groups = renumber(merged.groups)
  return merged
}
