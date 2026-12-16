// 应用区布局（分组）纯函数层的行为验证。
//
// 这些用例是 P1 数据层的验收基线，覆盖：
//  - 脏数据 / 旧版本配置能修成合法结构（不抛错，默认零分组）
//  - 单置位不变量：一个应用只能出现在一个组，入组后不再算「可用应用」
//  - 出组与删组：应用回到可用区，书签引用随组丢弃
//  - 书签引用用 url 作 stable id，同组/跨组重复都会被去重
//  - 多端合并取并集，不让某一端覆盖另一端的布局
//  - prune 清理掉已失效的应用与已删除的书签

import { describe, it, expect } from 'vitest'
import {
  APP_LAYOUT_VERSION,
  addGroup,
  addItemToGroup,
  createEmptyAppLayout,
  groupedAppIds,
  isBookmarkRefVisible,
  itemKey,
  mergeAppLayouts,
  moveGroup,
  moveItemBetweenGroups,
  newGroupId,
  normalizeAppLayout,
  pruneLayout,
  removeGroup,
  removeItemFromGroup,
  renameGroup,
  reorderItemInGroup,
  resolveSections,
  setLooseOrder,
  toggleLooseCollapsed,
} from './app-layout'
import type { AppLayoutItem } from '@/types'

const APPS = ['calendar', 'bookkeeping', 'note-editor']

describe('normalizeAppLayout', () => {
  it('无数据时返回空白布局，且不影响「全部应用都可用」的表现', () => {
    const layout = normalizeAppLayout(undefined)
    expect(layout).toEqual({ version: APP_LAYOUT_VERSION, groups: [], looseOrder: [] })
    expect(resolveSections(layout, APPS).looseAppIds).toEqual(APPS)
  })

  it('脏数据不抛错：非法分组/条目被过滤，order 被重排', () => {
    const layout = normalizeAppLayout({
      groups: [
        null,
        { id: 'g1', name: '  工具 ', order: 5, items: [null, { kind: 'app' }, { kind: 'app', id: 'note-editor', order: 9 }] },
        { id: 'g1', name: '重复 id', items: [] },
        { id: 'g2', parentId: 'g1', order: 0, items: [{ kind: 'bookmark', id: 'https://a.com' }] },
      ],
      looseOrder: ['bookkeeping', 'bookkeeping', 123, ''],
    })
    expect(layout.groups.map((g) => g.id)).toEqual(['g2', 'g1'])
    expect(layout.groups[1].name).toBe('工具')
    expect(layout.groups[1].items).toEqual([{ kind: 'app', id: 'note-editor', order: 0 }])
    expect(layout.groups[0].items[0]).toEqual({
      kind: 'bookmark',
      id: 'https://a.com',
      url: 'https://a.com',
      order: 0,
    })
    // parentId 不认：只支持一层
    expect(layout.groups[0]).not.toHaveProperty('parentId')
    expect(layout.looseOrder).toEqual(['bookkeeping'])
  })

  it('同一条目出现在两个组时只保留先出现的组', () => {
    const layout = normalizeAppLayout({
      groups: [
        { id: 'a', name: 'A', items: [{ kind: 'app', id: 'calendar' }] },
        { id: 'b', name: 'B', items: [{ kind: 'app', id: 'calendar' }, { kind: 'app', id: 'bookkeeping' }] },
      ],
    })
    expect(layout.groups[0].items.map(itemKey)).toEqual(['app:calendar'])
    expect(layout.groups[1].items.map(itemKey)).toEqual(['app:bookkeeping'])
  })
})

describe('分组管理', () => {
  it('新建分组追加到末尾，id 自动避让', () => {
    let layout = addGroup(createEmptyAppLayout(), '常用')
    expect(layout.groups).toHaveLength(1)
    expect(layout.groups[0].id).toBe('g1')
    expect(layout.groups[0].name).toBe('常用')

    layout = addGroup(layout, '工作')
    expect(layout.groups.map((g) => g.id)).toEqual(['g1', 'g2'])
    expect(newGroupId(layout.groups)).toBe('g3')
  })

  it('空名字回退为「未命名分组」，改名忽略空白', () => {
    const layout = addGroup(createEmptyAppLayout(), '   ')
    expect(layout.groups[0].name).toBe('未命名分组')
    const renamed = renameGroup(layout, layout.groups[0].id, '  ')
    expect(renamed).toBe(layout) // 无变化时返回原引用
  })

  it('移动分组按目标下标重排', () => {
    let layout = addGroup(createEmptyAppLayout(), 'A')
    layout = addGroup(layout, 'B')
    layout = addGroup(layout, 'C')
    expect(layout.groups.map((g) => g.name)).toEqual(['A', 'B', 'C'])

    layout = moveGroup(layout, 'g3', 0)
    expect(layout.groups.map((g) => g.name)).toEqual(['C', 'A', 'B'])
    expect(layout.groups.map((g) => g.order)).toEqual([0, 1, 2])
  })
})

describe('条目入库与单置位不变量', () => {
  it('应用入组后不再出现在「可用应用」区', () => {
    let layout = addGroup(createEmptyAppLayout(), '常用')
    layout = addItemToGroup(layout, 'g1', { kind: 'app', id: 'calendar' })

    const sections = resolveSections(layout, APPS)
    expect(sections.groups[0].appIds).toEqual(['calendar'])
    expect(sections.looseAppIds).toEqual(['bookkeeping', 'note-editor'])
    expect(groupedAppIds(layout).has('calendar')).toBe(true)
  })

  it('同一个应用入第二个组时从原组摘除', () => {
    let layout = addGroup(createEmptyAppLayout(), 'A')
    layout = addGroup(layout, 'B')
    layout = addItemToGroup(layout, 'g1', { kind: 'app', id: 'calendar' })
    layout = addItemToGroup(layout, 'g2', { kind: 'app', id: 'calendar' })

    expect(layout.groups[0].items).toHaveLength(0)
    expect(layout.groups[1].items.map(itemKey)).toEqual(['app:calendar'])
  })

  it('出组后应用回到可用区，并保持 looseOrder 位置', () => {
    let layout = setLooseOrder(createEmptyAppLayout(), ['note-editor', 'calendar', 'bookkeeping'])
    layout = addGroup(layout, 'A')
    layout = addItemToGroup(layout, 'g1', { kind: 'app', id: 'calendar' })
    expect(resolveSections(layout, APPS).looseAppIds).toEqual(['note-editor', 'bookkeeping'])

    layout = removeItemFromGroup(layout, 'g1', 'app:calendar')
    expect(resolveSections(layout, APPS).looseAppIds).toEqual(['note-editor', 'calendar', 'bookkeeping'])
  })

  it('删除分组：应用全部回到可用区，书签引用一起消失', () => {
    let layout = addGroup(createEmptyAppLayout(), 'A')
    layout = addItemToGroup(layout, 'g1', { kind: 'app', id: 'bookkeeping' })
    layout = addItemToGroup(layout, 'g1', { kind: 'bookmark', id: 'https://a.com', url: 'https://a.com', title: 'A 站' })

    layout = removeGroup(layout, 'g1')
    expect(layout.groups).toHaveLength(0)
    expect(resolveSections(layout, APPS).looseAppIds).toEqual(APPS)
    expect(groupedAppIds(layout).size).toBe(0)
  })
})

describe('书签引用', () => {
  it('以 url 作为 id，保留 title 作为显示兜底', () => {
    let layout = addGroup(createEmptyAppLayout(), 'A')
    layout = addItemToGroup(layout, 'g1', { kind: 'bookmark', id: 'https://example.com', url: 'https://example.com', title: '示例' })
    const [bookmark] = resolveSections(layout, APPS).groups[0].bookmarks
    expect(bookmark).toMatchObject({ kind: 'bookmark', id: 'https://example.com', url: 'https://example.com', title: '示例' })
  })

  it('同一书签重复拖入同组只保留一份', () => {
    let layout = addGroup(createEmptyAppLayout(), 'A')
    layout = addItemToGroup(layout, 'g1', { kind: 'bookmark', id: 'https://a.com', url: 'https://a.com' })
    layout = addItemToGroup(layout, 'g1', { kind: 'bookmark', id: 'https://a.com', url: 'https://a.com' })
    expect(layout.groups[0].items).toHaveLength(1)
  })

  it('书签与应用不会因同名 id 而互相覆盖（键里带 kind）', () => {
    let layout = addGroup(createEmptyAppLayout(), 'A')
    layout = addItemToGroup(layout, 'g1', { kind: 'app', id: 'calendar' })
    layout = addItemToGroup(layout, 'g1', { kind: 'bookmark', id: 'calendar', url: 'https://calendar.example' })
    expect(layout.groups[0].items.map(itemKey)).toEqual(['app:calendar', 'bookmark:calendar'])
  })
})

describe('组内排序与跨组移动', () => {
  it('组内重排后 order 重新编号', () => {
    let layout = addGroup(createEmptyAppLayout(), 'A')
    layout = addItemToGroup(layout, 'g1', { kind: 'app', id: 'calendar' })
    layout = addItemToGroup(layout, 'g1', { kind: 'app', id: 'bookkeeping' })
    layout = addItemToGroup(layout, 'g1', { kind: 'app', id: 'note-editor' })

    layout = reorderItemInGroup(layout, 'g1', 'app:note-editor', 0)
    expect(layout.groups[0].items.map((i) => i.id)).toEqual(['note-editor', 'calendar', 'bookkeeping'])
    expect(layout.groups[0].items.map((i) => i.order)).toEqual([0, 1, 2])
  })

  it('跨组移动保留条目信息并落到目标位置', () => {
    let layout = addGroup(createEmptyAppLayout(), 'A')
    layout = addGroup(layout, 'B')
    layout = addItemToGroup(layout, 'g1', { kind: 'bookmark', id: 'https://a.com', url: 'https://a.com', title: 'A 站' })
    layout = addItemToGroup(layout, 'g2', { kind: 'app', id: 'calendar' })

    layout = moveItemBetweenGroups(layout, 'g1', 'g2', 'bookmark:https://a.com', 0)
    expect(layout.groups[0].items).toHaveLength(0)
    expect(layout.groups[1].items.map(itemKey)).toEqual(['bookmark:https://a.com', 'app:calendar'])
    expect(layout.groups[1].items[0].title).toBe('A 站')
  })
})

describe('可用应用区排序', () => {
  it('looseOrder 只影响未入组应用的顺序，已入组的不重复出现', () => {
    let layout = setLooseOrder(createEmptyAppLayout(), ['note-editor', 'calendar'])
    layout = addGroup(layout, 'A')
    layout = addItemToGroup(layout, 'g1', { kind: 'app', id: 'calendar' })

    // 未列出的 bookkeeping 排在已列出的 note-editor 之后
    expect(resolveSections(layout, APPS).looseAppIds).toEqual(['note-editor', 'bookkeeping'])
  })

  it('隐藏的应用不出现在任何一区', () => {
    let layout = addGroup(createEmptyAppLayout(), 'A')
    layout = addItemToGroup(layout, 'g1', { kind: 'app', id: 'calendar' })
    const sections = resolveSections(layout, APPS, (id) => id !== 'calendar' && id !== 'note-editor')
    expect(sections.groups[0].appIds).toEqual([])
    expect(sections.looseAppIds).toEqual(['bookkeeping'])
  })
})

describe('可用应用区折叠', () => {
  it('默认展开：布局里没有 looseCollapsed 字段', () => {
    const layout = normalizeAppLayout({ groups: [], looseOrder: ['calendar'] })
    expect(layout.looseCollapsed).toBeUndefined()
    expect(toggleLooseCollapsed(layout).looseCollapsed).toBe(true)
  })

  it('折叠后能再展开，且展开时不残留 false（保持字段可选语义）', () => {
    const collapsed = toggleLooseCollapsed(createEmptyAppLayout())
    expect(collapsed.looseCollapsed).toBe(true)
    expect(toggleLooseCollapsed(collapsed)).not.toHaveProperty('looseCollapsed')
  })

  it('折叠状态过一遍 normalize 仍然保留（序列化往返不丢）', () => {
    const collapsed = toggleLooseCollapsed(createEmptyAppLayout())
    expect(normalizeAppLayout(JSON.parse(JSON.stringify(collapsed))).looseCollapsed).toBe(true)
  })

  it('折叠只影响渲染：应用仍全部在「可用应用」里', () => {
    const collapsed = toggleLooseCollapsed(createEmptyAppLayout())
    expect(resolveSections(collapsed, APPS).looseAppIds).toEqual(APPS)
  })
})

describe('清理与多端合并', () => {
  it('pruneLayout 剔掉不存在的应用与已删除的书签', () => {
    let layout = addGroup(createEmptyAppLayout(), 'A')
    layout = addItemToGroup(layout, 'g1', { kind: 'app', id: 'not-an-app' })
    layout = addItemToGroup(layout, 'g1', { kind: 'bookmark', id: 'https://gone.com', url: 'https://gone.com' })
    layout = setLooseOrder(layout, ['calendar', 'not-an-app'])

    const pruned = pruneLayout(layout, ['calendar'], ['https://alive.com'])
    expect(pruned.groups[0].items).toHaveLength(0)
    expect(pruned.looseOrder).toEqual(['calendar'])
  })

  it('两端合并取并集：组不互相覆盖，条目按 key 去重', () => {
    let a = addGroup(createEmptyAppLayout(), 'A 机分组')
    a = addItemToGroup(a, 'g1', { kind: 'app', id: 'calendar' })
    a = setLooseOrder(a, ['bookkeeping'])

    let b = addGroup(createEmptyAppLayout(), 'B 机分组')
    b = addItemToGroup(b, 'g1', { kind: 'app', id: 'note-editor' })
    b = setLooseOrder(b, ['calendar'])

    const merged = mergeAppLayouts([a, b])
    expect(merged.groups).toHaveLength(1) // 同 id 的组合并成一份
    expect(merged.groups[0].name).toBe('A 机分组') // 名字取先到的
    expect(merged.groups[0].items.map((i) => i.id)).toEqual(['calendar', 'note-editor'])
    expect(merged.looseOrder).toEqual(['bookkeeping', 'calendar'])
  })

  it('合并结果自身再合并一次保持不变（幂等）', () => {
    let a = addGroup(createEmptyAppLayout(), 'A')
    a = addItemToGroup(a, 'g1', { kind: 'app', id: 'calendar' })
    const merged = mergeAppLayouts([a])
    expect(mergeAppLayouts([merged])).toEqual(merged)
  })
})

describe('失效引用：prune 保留外链 + 显示判定四态', () => {
  const bookmarkItem = (url: string, extra: Partial<AppLayoutItem> = {}): AppLayoutItem => ({
    kind: 'bookmark',
    id: url,
    url,
    order: 0,
    ...extra,
  })

  it('pruneLayout 保留 external 条目，即使 url 不在有效集合里', () => {
    let layout = addGroup(createEmptyAppLayout(), 'A')
    layout = addItemToGroup(layout, 'g1', bookmarkItem('https://fav.example/x'))
    layout = addItemToGroup(layout, 'g1', { kind: 'bookmark', id: 'https://gone.com', url: 'https://gone.com' })
    // 让 external 条目带上标记（addItemToGroup 会重建条目，这里直接改）
    layout.groups[0].items[0].external = true

    const pruned = pruneLayout(layout, [], ['https://alive.com'])
    expect(pruned.groups[0].items.map((item) => item.url)).toEqual(['https://fav.example/x'])
    expect(pruned.groups[0].items[0].order).toBe(0)
  })

  it('pruneLayout 移除普通失效书签后 order 连续', () => {
    let layout = addGroup(createEmptyAppLayout(), 'A')
    layout = addItemToGroup(layout, 'g1', { kind: 'app', id: 'calendar' })
    layout = addItemToGroup(layout, 'g1', { kind: 'bookmark', id: 'https://gone.com', url: 'https://gone.com' })
    layout = addItemToGroup(layout, 'g1', { kind: 'app', id: 'note-editor' })

    const pruned = pruneLayout(layout, ['calendar', 'note-editor'], [])
    expect(pruned.groups[0].items.map((item) => item.id)).toEqual(['calendar', 'note-editor'])
    expect(pruned.groups[0].items.map((item) => item.order)).toEqual([0, 1])
  })

  it('resolveSections 不传判定时行为不变（回归保护）', () => {
    let layout = addGroup(createEmptyAppLayout(), 'A')
    layout = addItemToGroup(layout, 'g1', { kind: 'bookmark', id: 'https://gone.com', url: 'https://gone.com' })
    const sections = resolveSections(layout, APPS)
    expect(sections.groups[0].bookmarks).toHaveLength(1)
  })

  it('resolveSections 传入判定后，隐藏的条目从 entries/bookmarks 里消失，组顺序不变', () => {
    let layout = addGroup(createEmptyAppLayout(), 'A')
    layout = addGroup(layout, 'B')
    layout = addItemToGroup(layout, 'g1', { kind: 'bookmark', id: 'https://gone.com', url: 'https://gone.com' })
    layout = addItemToGroup(layout, 'g1', { kind: 'app', id: 'calendar' })

    const sections = resolveSections(layout, APPS, undefined, (item) => item.id !== 'https://gone.com')
    expect(sections.groups.map((group) => group.id)).toEqual(['g1', 'g2'])
    expect(sections.groups[0].entries.map((item) => item.id)).toEqual(['calendar'])
    expect(sections.groups[0].bookmarks).toHaveLength(0)
  })

  it('判定函数只作用于书签，应用仍由 isAppAvailable 决定', () => {
    let layout = addGroup(createEmptyAppLayout(), 'A')
    layout = addItemToGroup(layout, 'g1', { kind: 'app', id: 'calendar' })
    const sections = resolveSections(layout, APPS, (id) => id !== 'calendar', () => true)
    expect(sections.groups[0].entries).toHaveLength(0)
  })

  it('isBookmarkRefVisible：外链永远可见', () => {
    const state = { known: new Set<string>(), deleted: new Set<string>(), loaded: true }
    expect(isBookmarkRefVisible(bookmarkItem('https://fav.example/x', { external: true }), state)).toBe(true)
  })

  it('isBookmarkRefVisible：软删除命中即隐藏', () => {
    const url = 'https://gone.com'
    const state = { known: new Set<string>(), deleted: new Set([url]), loaded: true }
    expect(isBookmarkRefVisible(bookmarkItem(url), state)).toBe(false)
  })

  it('isBookmarkRefVisible：本地库命中即可见', () => {
    const url = 'https://alive.com'
    const state = { known: new Set([url]), deleted: new Set<string>(), loaded: true }
    expect(isBookmarkRefVisible(bookmarkItem(url), state)).toBe(true)
  })

  it('isBookmarkRefVisible：本地库缺失但还没加载成功 → 可见（防误删）', () => {
    const state = { known: new Set<string>(), deleted: new Set<string>(), loaded: false }
    expect(isBookmarkRefVisible(bookmarkItem('https://unknown.com'), state)).toBe(true)
  })

  it('isBookmarkRefVisible：本地库缺失且已加载成功 → 不可见', () => {
    const state = { known: new Set<string>(), deleted: new Set<string>(), loaded: true }
    expect(isBookmarkRefVisible(bookmarkItem('https://unknown.com'), state)).toBe(false)
  })
})
