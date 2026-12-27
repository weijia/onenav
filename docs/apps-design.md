# 内置小应用（Apps）设计文档

> 目标：在 OneNav 首页里新增一类"内置小应用"。每个应用是项目内的一个**独立 HTML 页面（MPA）**，在「常用」页缺省显示为一个书签卡片；用户可在设置中自定义隐藏某些应用，隐藏配置随账号跨设备同步；应用自身的数据（如记账记录）也随同步层跨设备同步。
>
> **核心动机**：不让首页一次性把全部小程序的代码都拉下来。因此每个应用是物理上独立的 HTML 文件，各自拥有独立 JS chunk，只有访问该应用页面时才下载它的代码；首页 `index.html` 只携带轻量清单元数据，不引入任何应用组件。

## 1. 背景与约束

- OneNav 是单页应用（React 18 + TS + Vite + Tailwind + shadcn/ui），**没有 React Router**，导航靠 `window.location.hash`：`onenav`=常用、`._all_`=全部、或某个 tag。
- 小应用采用**多页面（MPA）**形态，而非 SPA 内覆盖层：每个应用一个独立 `index.html` + 入口 `entry.tsx`，由 Vite 多入口构建出独立 chunk。
- 已有完整配置同步链路：`saveToAllSources` → `localStorage` + PouchDB(`cfg:app`) + WebDAV(`app_data/onenav/config.json`) + RemoteStorage（整库同步，autoMerge）。

## 2. 整体架构（MPA）

```
   轻量清单 manifest.ts   APP_MANIFEST: AppMeta[]   ← 仅元数据（id/name/icon/accent/description/entry），不含组件
        │ isAppVisible(meta, appConfig.apps)
        ▼
   常用视图 MainPage  ──► visibleApps ──► <AppCard>  ← 渲染为 <a href="apps/<id>/index.html">
        │ 点击卡片 = 跳转到独立 HTML 页面
        ▼
   apps/<id>/index.html  （物理上独立的 HTML 文件，base './' 相对路径）
        │ entry.tsx: createRoot → <AppHost component={XxxApp} .../>
        ▼
   AppHost（纯展示：返回栏 + 应用组件）  ← 组件只被该 entry import，主 bundle 不含它
        │ useAppData(appId, fallback)
        ▼
   saveAppData ──► PouchDB(app:<id>) · WebDAV(app_data/onenav/apps/<id>.json) · RemoteStorage(整库同步)

   隐藏配置：AppConfig.apps: Record<id,{hidden}> ──► saveToAllSources 复用现有同步链路
            加载时 unionAppsVisibility 跨来源并集合并，避免多端各自隐藏不同应用相互覆盖
```

### 为什么主页面不会"一次性加载所有程序"

- `manifest.ts` **只导出元数据**，不 `import` 任何应用页面组件。
- `MainPage`、`SettingsDialog` 只引用 `APP_MANIFEST`（元数据）→ 主 bundle 只含清单，不含 `BookkeepingApp` 等组件。
- 每个应用的页面组件**只被它自己的 `apps/<id>/entry.tsx` 引入** → 被 Rollup 拆到该应用专属 chunk（`dist/assets/app-<id>-*.js`）。
- 构建产物验证：`dist/index.html` 仅引用 `main-*.js`，且 `main-*.js` 中不含记账应用代码；记账代码只存在于 `dist/assets/app-bookkeeping-*.js`，并对应独立页面 `dist/apps/bookkeeping/index.html`。

## 3. 轻量清单（manifest.ts）

`src/components/apps/manifest.ts` 只放元数据，**刻意不含组件**，以保证主 bundle 不被应用代码污染：

```ts
export interface AppMeta {
  id: string          // 唯一 id，同时作为该应用「数据同步组」的 appId（zen-fs-config）
  name: string        // 显示名称
  icon: LucideIcon    // 图标（lucide 组件）
  accent: string      // 卡片渐变背景（tailwind from-/to- 类）
  description: string // 一句话描述
  entry: string       // 该应用独立页面的相对路径（相对于主 index.html），如 'apps/bookkeeping/index.html'
}

export const APP_MANIFEST: AppMeta[] = [ /* … */ ]

// 根据全局 apps 配置判断可见性（未配置=默认显示）
export function isAppVisible(meta: AppMeta, apps?: Record<string, { hidden: boolean }>): boolean
```

> 旧版曾把 `component` 也放进注册表（`registry.ts`），导致主 bundle 静态引入全部应用组件——该文件已删除，改为上面的轻量清单 + 各应用独立入口。

可见性语义采用**拒绝清单（visibility-map）**：`AppConfig.apps[id].hidden === true` 才隐藏；不配置或 `hidden:false` 都显示。这保证"新增应用缺省显示在常用页"。

## 4. 常用页缺省显示

在 `MainPage` 渲染书签区时，搜索框下方、标签列表上方插入一个"应用"分组（仅在 `!searchQuery` 且 `visibleApps.length > 0` 时显示）。`AppCard` 渲染为 `<a href={app.entry}>`，点击即跳转到该应用的独立 HTML 页面（而非 SPA 内覆盖层）：

```tsx
{visibleApps.length > 0 && !searchQuery.trim() && (
  <div className="mb-7">
    <p className="…">应用</p>
    <div className="flex flex-wrap gap-4 justify-center">
      {visibleApps.map(a => <AppCard key={a.id} app={a} … />)}  {/* AppCard 内部是 <a href={a.entry}> */}
    </div>
  </div>
)}
```

侧边栏、"全部"、"标签"视图**不**显示应用入口（按之前确认的范围）。

## 5. 独立页面（MPA，真·单独 HTML 文件）

- 每个应用在仓库 `apps/<id>/` 下拥有独立 `index.html` 与 `entry.tsx`。
- `vite.config.ts` 自动发现 `apps/*/index.html` 并注册为多入口（`build.rollupOptions.input`），新增应用**无需手动改 vite 配置**。
- 应用入口自挂 React、引入 `AppHost` + 自身组件 + 轻量清单元数据，并自带深色背景：
  ```tsx
  // apps/bookkeeping/entry.tsx
  createRoot(root).render(<AppHost name=… description=… accent=… icon=… component={BookkeepingApp} onBack={goBack} />)
  ```
- 返回逻辑：`onBack` 优先 `history.back()`（从首页点链接进来时即退回首页），无历史则跳 `../../index.html`（相对路径，兼容子目录部署）。
- 因为是物理独立页面：**浏览器后退键只退出应用、刷新停留在应用页、可作为独立链接收藏/部署**——这些问题在旧版 SPA 覆盖层里都无法满足。
- 不引入 react-router；应用页与首页通过真实 URL（`apps/<id>/index.html`）区分。

## 6. 隐藏配置 + 跨设备同步（重点）

- 配置落点：`AppConfig.apps?: Record<string, AppVisibility>`，`AppVisibility = { hidden: boolean }`。
- 写入：设置页"应用"标签页每个应用一个开关 → `updateApps({ [id]: { hidden } })` → `handleSave → onConfigSave → saveToAllSources`，**完全复用现有四端同步**（localStorage / PouchDB / WebDAV / RemoteStorage），零额外同步代码。
- 加载并集兜底：由于配置是单文档 last-write-wins，两台设备各自隐藏不同应用时后写方会覆盖前写方。为此在 `loadAllSources` 累积 `mergedApps`，对本地 / WebDAV / RS 三处来源的 `apps` 做并集合并——**任一来源里 `hidden:true` 都保留**：
  ```ts
  export function unionAppsVisibility(base?, incoming?): Record<string, AppVisibility> {
    const out = { ...(base || {}) }
    for (const [id, v] of Object.entries(incoming || {})) {
      if (v?.hidden) out[id] = { hidden: true }
    }
    return out
  }
  ```

## 6.1 应用区分组布局（「我的应用」+「可用应用」）

> 2026-12 新增。需求：应用列表可变成层级结构，用户自建分组；上半部分是用户自己排列的「我的应用」，
> 下半部分是还没入组的「可用应用」，并支持把更下面的**书签**拖进分组。

- 数据落点：`AppConfig.layout?: AppLayout`，与其余配置同一份文档、同一套同步（`saveToAllSources` 四端）。
- 结构（只支持**一层**分组，不嵌套）：
  ```ts
  interface AppLayoutItem { kind: 'app' | 'bookmark'; id: string; url?: string; title?: string; order: number }
  interface AppLayoutGroup { id: string; name: string; order: number; items: AppLayoutItem[]; collapsed?: boolean }
  interface AppLayout { version: number; groups: AppLayoutGroup[]; looseOrder: string[] }
  ```
- **书签是引用，不是副本**：`kind:'bookmark'` 只存 `url`（并把它当 `id`），标题/图标渲染时从当前书签数据取。书签改名换图标自动跟随，书签被删则卡片置灰并可在整理模式下移除。
- `looseOrder` 是「可用应用」区的顺序偏好，**包含已入组的 id**：应用出组时天然回到原位。
- 单置位不变量：一个应用同一时刻只在 `groups` 里的**一个**组；进组后不再出现在「可用应用」。
- 纯函数层在 `src/lib/app-layout.ts`：`normalizeAppLayout`（脏数据/迁移，永不抛错）、`addGroup/renameGroup/removeGroup/moveGroup`、`addItemToGroup/removeItemFromGroup/reorderItemInGroup/moveItemBetweenGroups`、`resolveSections`、`pruneLayout`、`mergeAppLayouts`。UI 组件只做连接，避免 `MainPage.tsx` 继续膨胀。
- 交互：桌面端用 HTML5 拖拽（`application/x-onenav-item` 载荷）；触屏浏览器根本不触发 HTML5 DnD，改用 **Touch Events** 做等价拖拽（`src/components/apps/touch-drag.ts`）。
  - 为什么是 Touch Events 而不是 Pointer Events：部分安卓 App 内置 WebView 与旧系统浏览器没有（或只有残缺的）PointerEvent，`pointerdown` 不触发时拦截和拖拽全部失效，表现就是「按住不放弹原生菜单」。Touch Events 所有触屏环境都有。
  - 手势：按住卡片约 250ms 抬起一枚跟随手指的幽灵卡 → 拖动 → 松手落点；按下后先滑动超过 8px 视为滚动，直接放弃拖拽，不抢页面手势。拖动期间用非 passive 的 `touchmove` 拦掉滚动/下拉刷新，靠近屏幕上/下边缘时自动滚动 14px。
  - **长按语义与书签统一**：按住即「拿起」，一直没拖动就松手（按住 ≥400ms）不算拖拽，交给卡片自己处理——书签这时才打开编辑框，应用卡什么都不做。这样「长按编辑」和「长按拖拽」不再互相抢时序（以前书签卡片里那个 500ms 定时器会比 250ms 的抬起更早或同时触发，表现就是「有的能拖、有的长按变改链接」）。
  - 落点靠 DOM 属性，不依赖 React 树：分组容器 `data-onenav-drop="group:<id>"`，组内条目 `data-onenav-drop-index` 用来算插入位置（落点越过卡片中线就插到后面）；`data-onenav-drop="loose"`（「可用应用」区与书签网格）表示移出分组。
  - 落点处理在 `MainPage` 里注册一次（`setTouchDropHandler`），复用与桌面相同的 `onDropItem` / `removeItemFromGroup`，因此两条路径的布局结果完全一致。
  - 拖拽结束后浏览器补发的 click 会被拦截一次，避免松手顺带打开应用。
  - **按住期间就掐掉系统长按菜单**：`touchstart` 时挂 `contextmenu` / `selectstart` / `dragstart` 的捕获拦截，守到抬手（手指抖动不会提前撤）；同时把卡片里 `<a>` 的 `href` 临时摘掉——有的 WebView 不认 `contextmenu.preventDefault()`，而是原生 `onLongClick` 对链接弹「打开链接」，没有 href 就没菜单可弹。卡片本体另加 `onenav-touch-draggable`（`-webkit-touch-callout:none`、`user-select:none`、`touch-action:pan-y`，并覆盖子孙），避免选字与长按高亮；「⋯」按钮上的按住不算拖拽（判据用 `[data-onenav-menu]`，不能用 `closest('button')`，因为应用卡本身就是按钮）。
  - **应用卡不用 `<a href>`**：安卓浏览器对「链接」有原生长按契约（按住链接弹菜单并取消触摸序列），长按拖拽刚抬起来就被系统接管，表现是「书签能拖、应用拖不动」。`AppCard` 改成 `<button>` + `onClick` 显式 `location.assign`（桌面按住 Ctrl/⌘/Shift 仍是新标签页），与书签卡同为「非链接」，长按不再有原生菜单。分组里的书签引用卡 `BookmarkRefCard` 同理改成 `<button>` + `window.open`，否则组里的书签引用也拖不动。
  - **`preventDefault` 挡不住 React 的 `onContextMenu`**：书签卡上挂着一个「右键 = 打开编辑框」，安卓长按同样会派发 `contextmenu`，于是长按变成改链接、触摸序列还被系统取消，拖拽起不来。`touch-drag` 导出 `isTouchContextMenu()`（最近 1200ms 内有 `touchstart` 即判定为触摸），卡片上的右键处理函数先用它挡住；鼠标右键不受影响。
  - **公共收藏源外链（`ExternalLinkCard`）也能拖**：它们同样改成 `<button>` + 拖拽壳，载荷是 `kind:'bookmark'` 且带 `external:true`——这类链接不在本地书签库里，`BookmarkRefCard` 用这个标记避免显示成「书签已删除」（置灰 + ✕）。进组后从「可用应用」里过滤掉，保持「一个条目只在一个组」；`AppLayoutItem.external` 一并纳入 `normalizeAppLayout` 与拖拽载荷。
  - 「整理」模式与「⋯ 移动到分组」菜单保留，作为无法长按（或不想拖动）时的兜底路径。
- **折叠**：分组有 `collapsed`；整块「可用应用」有 `AppLayout.looseCollapsed`（标题栏本身就是折叠按钮，收起后显示「N 个已收起」，把书签顶上来）。两者都随布局同步、多端一致；`looseCollapsed` 缺省视为展开，保证升级后视觉不变。
- **兼容**：`layout` 缺失或为空 → 全部应用落在「可用应用」，页面保持旧的平铺「应用」区，老用户升级零感知；只有用户建了分组才切成两段式。
- **同步语义**：布局与其他配置字段一样是 last-write-wins（不并集合并）——若对 layout 取并集，删除分组就会在多端之间「复活」。想避免覆盖冲突，就在改动后立即 `saveToAllSources`。
- **写入保护**：`saveAppConfigToPouch` 是整体覆盖写文档，所以 `apps`/`layout` 在调用方没带时会回退到旧文档的值，避免「只改固定书签」这类局部保存把分组抹掉；`MainPage` 从 WebDAV 拉配置时，若对方 `config.json` 没有 `layout`（旧版本），保留本地布局。
- 测试：`src/lib/app-layout.test.ts`（34 例）覆盖迁移、单置位、出组/删组、书签去重、组内排序、隐藏应用过滤、折叠状态往返、`pruneLayout`、多端合并幂等，以及失效引用的四态判定。

### 6.1.1 失效引用的生命周期：显示过滤 vs 落盘清理

> 2026-12 补。需求：书签删掉后，分组里那张「点不动的灰卡」不会自己消失，只能进整理模式手动删（task-008 遗留）。

**两层，职责不同：看得见的（渲染）随时可逆，写得进去的（落盘）必须用户点头。**

- 判定函数 `isBookmarkRefVisible(item, state)`（`src/lib/app-layout.ts`），顺序固定：① `external === true` → 显示；② 本地库命中 → 显示；③ 软删除集合命中 → 隐藏；④ 其余**只有**本机完成过一次成功加载后才隐藏。
- 「加载成功」指 `loadBookmarksFromPouchDB()` 返回非空 store（`MainPage` 的 `bookmarksLoaded` state，所有加载点成功后置 true、失败路径不置 true）。**首屏没读完 / PouchDB 读失败 / 同步没跟上时，一张卡片都不隐藏**——宁可多留一张灰卡，也不要出现「刷新一下分组空了」。
- 渲染：`resolveSections(layout, appIds, isAppAvailable?, isBookmarkVisible?)`（第 4 参缺省不动老行为）。整理模式下传恒真判定，让失效卡片照样可见（带失效样式 + 提示），因为用户需要知道「这里原本有一张卡」。
- 落盘：设置页「应用」区块的「清理失效引用（N）」按钮（N=0 禁用）→ 先把当前布局写进本机 `localStorage['onenav:layoutBackup']`（含 `at`，**不进同步**）→ `pruneLayout(layout, appIds, 有效书签 url)` → `persistLayout` 落盘并 fan-out。`pruneLayout` 内部自己豁免 `external` 条目，不依赖调用方塞 url。
- 撤销：同一区块「撤销上次清理」→ 读本机备份 → `persistLayout` → 清备份。备份坏数据或读不到时一律禁用撤销，不恢复出坏布局。
- **多设备注意**：布局是 last-write-wins。A 设备清理后落盘，B 设备拿到的是 A 的布局，那张引用卡在 B 上也永久消失（删除标记没同步过来时更明显）。所以清理必须手动触发 + 必须有备份；跨设备时先确认各端都已同步。



> 2026-11 修订：应用数据一律走 zen-fs-config 的**数据同步组**（data-sync，appId=`<应用 id>`），
> **不写入主库 `onenav`**（主库是书签/配置的「配置同步」链路）。早期 `useAppData`（PouchDB `app:<id>`
> 单文档 + WebDAV `app_data/onenav/apps/<id>.json`）已废弃：`src/lib/app-data.ts` 仅保留为历史兼容，
> 现有应用不再调用。

各应用的数据落点：

| 应用 | 本地存储 | 同步通道 |
| --- | --- | --- |
| 在线日历 calendar | PouchDB `onenav-calendar`（`cal:<YYYY-MM-DD>:<id>` 文档） | zen-fs-config **v2** 数据组（appId=`calendar`，`AppRepo.getDefaultDataGroup()` 提供 fs，basePath `/calendar`）；PouchDB ↔ fs 走 universal-sync-v2，配置面板用 `SyncGroupConfiguratorV2` |
| 记账 bookkeeping | PouchDB `onenav-bookkeeping`（`bk:*` 文档） | 数据同步组 appId=`bookkeeping`（basePath `/bookkeeping`） |
| 点菜助手 dish-order | 数据组文件（按月 `orders/…`） | 数据同步组 appId=`dish-order` |
| 文件浏览器 filebrowser | 数据组文件（`struct/…`、`host-disks/…`） | 数据同步组 appId=`dir-struct-gen`（与 zip-browser 写侧共用） |
| 高尔夫 golf / golf-nav | PouchDB `onenav-golf` | 数据同步组 appId=`golf`（basePath `/golf`） |
| 设备监控 hostmonitor | 无本机权威数据（IndexedDB 只读快照） | 直接读 RemoteStorage `ufs-nodes/`（由 home_cloud 写入，只读展示） |

日历的同步触发（`src/lib/calendar-sync.ts`）：挂载数据组时**先 `group.flush()`**（数据组与远端双向同步，远端文件落到 fs），再用 universal-sync-v2 把 fs 变更拉进 PouchDB，避免首轮只读到本地旧数据；之后由 PouchDB live changes feed 驱动本地改动同步（用 `update_seq` 水位过滤引擎自己拉回的变更，避免循环）。

> 2026-12 补充：日历新增「时间线 View」（按日期分组的垂直时间轴，`buildTimelineGroups` 纯函数）与「粘贴导入」
> （宽松 JSON / NDJSON / 文本行 → 预览 → 去重 → 逐条 `putEvent`），并内置可一键复制的 Agent 提示词。
> 两者都不改变 `cal:` 文档结构与同步链路。格式规范见 [`calendar-import-format.md`](./calendar-import-format.md)，
> 给其他 Agent 的提示词见 [`calendar-agent-prompt.md`](./calendar-agent-prompt.md)。

页面底部（或右上角）的「数据同步组」面板 = `SyncGroupConfigurator`（zen-fs-config-ui），
负责配置该 appId 的后端（RemoteStorage / Gitee / WebDAV 等）。主库只保留 `cfg:app`、书签、点击统计等配置类文档。

## 8. 已落地示例：记账

`src/components/apps/BookkeepingApp.tsx` 演示完整链路：收支记录的增删与汇总。其独立入口位于 `apps/bookkeeping/`（`index.html` + `entry.tsx`），清单首项 `id:'bookkeeping'`，`accent: from-emerald-500 to-teal-600`，图标 `Wallet`。

> 记账的**数据与存储层**已修订为「统一 `type` 模型 + 每条记录独立 `bk:` 文档」，**不再使用** `useAppData('bookkeeping', { transactions: [] })` 单文档形态；
> 2026-11 起这些 `bk:` 文档存独立库 `onenav-bookkeeping`，经数据同步组 appId=`bookkeeping` 跨设备同步（不写主库）。详见 [`bookkeeping-data-model.md`](./bookkeeping-data-model.md)。

## 9. 如何新增一个小应用（扩展指南）

1. 在 `apps/<id>/` 下新建 `index.html`（`<script type="module" src="./entry.tsx">`）与 `entry.tsx`（默认导出页面组件，挂载 `<AppHost component={XxxApp} …/>`；如需本地数据用 `useAppData`）。
2. 在 `src/components/apps/manifest.ts` 的 `APP_MANIFEST` 追加一项（仅元数据：`id/name/icon/accent/description/entry/sync`）。
3. **无需手动改 vite 配置**——`vite.config.ts` 已自动发现 `apps/*/index.html` 作为独立入口。
4. 无需改 MainPage / Settings / 路由——可见性与入口自动生效，默认显示在常用页。
5. 如需默认隐藏，在清单项加 `defaultHidden: true`（用户仍可在设置里打开）。

## 10. 改动文件清单（相对实现前）

| 文件 | 变更 |
| --- | --- |
| `src/types/index.ts` | 新增 `AppVisibility`、`AppConfig.apps?: Record<string, AppVisibility>` |
| `src/lib/config.ts` | 读写 `apps` 字段；默认配置 `apps: {}` |
| `src/lib/pouchdb.ts` | 新增 `saveAppDataToPouch` / `loadAppDataFromPouch`（文档前缀 `app:`） |
| `src/lib/app-data.ts` | 新增（应用数据存取 + `useAppData` Hook + 同步） |
| `src/components/apps/manifest.ts` | 新增（**轻量清单**：仅元数据 + `isAppVisible`，不含组件） |
| `src/components/apps/AppCard.tsx` | 渲染为 `<a href={app.entry}>`，点击跳转到独立页面 |
| `src/components/apps/AppHost.tsx` | 纯展示容器（接收 `name/description/accent/icon/component/onBack`） |
| `src/components/apps/BookkeepingApp.tsx` | 新增（示例应用） |
| `apps/bookkeeping/index.html` + `apps/bookkeeping/entry.tsx` | 新增（记账独立页面入口） |
| `src/components/MainPage.tsx` | 接入 `visibleApps`（来自清单）、`AppCard` 链接；移除旧 `activeApp` 覆盖层；`loadAllSources` 并集合并 `apps` |
| `src/components/SettingsDialog.tsx` | "应用"标签页改用 `APP_MANIFEST`（显隐开关） |
| `vite.config.ts` | 自动发现 `apps/*/index.html` 并注册为多入口（MPA） |
| ~~`src/components/apps/registry.ts`~~ | **已删除**（原含组件静态导入，会污染主 bundle） |

## 11. 验证状态

- `tsc -b`：通过（exit 0）。
- `vite build`：通过（exit 0；仅有与本次无关的旧 `INEFFECTIVE_DYNAMIC_IMPORT` 告警）。
- **主 bundle 不含应用代码**（已用构建产物验证）：`dist/index.html` 仅引用 `main-*.js`；`main-*.js` 中不含记账应用代码；记账代码只存在于独立 chunk `dist/assets/app-bookkeeping-*.js`，对应独立页面 `dist/apps/bookkeeping/index.html`。
- **已知细微权衡（PWA 预缓存）**：`vite-plugin-pwa` 的 `injectManifest` 会把所有构建产物（含 `apps/**`）预缓存，因此 Service Worker 在首页加载后会在**后台**把各应用 chunk 也下载下来（用于离线）。这不会阻塞/拖慢首页首屏，但与该应用 chunk 不会在首页主线程执行的事实并存。若希望连后台预取都避免，可在 PWA 配置加 `globIgnores: ['**/apps/**']`（代价是应用页不再离线可用），按需开启。
- 运行期验证建议：本地 `npm run dev`，确认常用页出现"记账"卡片 → 点击进入 `apps/bookkeeping/index.html`（地址栏变为该独立页面）→ 添加一笔 → 刷新仍停留在该应用页、数据仍在；设置"应用"里关掉记账 → 首页卡片消失；配置 WebDAV/RemoteStorage 后多设备检查隐藏配置与记账数据是否同步。

## 12. 聊天应用：后端可切换的最小适配层（task-019）

聊天应用不把 HTTP 细节写进页面，而是先定义一层 `ChatBackend`，页面只认接口。换后端（自建、Matrix、
Supabase 直连）只需新增一个适配器文件 + 在 `registry.ts` 注册一行，页面与存储格式都不用动。

```
src/lib/chat/
  types.ts                 # ChatBackend / ChatSession / ChatMessage / ChatCapabilities / ChatApiError
  pkce.ts                  # verifier / challenge / state（Web Crypto，无依赖）
  storage.ts               # 4 个 localStorage 键 + 访客 visitorId
  registry.ts              # CHAT_BACKENDS：id → 适配器，resolveChatBackend 兜底默认
  backends/guest-chat-oidc.ts   # 首个适配器：guest-chat-platform 的 /oauth + /api/v1
  chat-api.test.ts         # 适配器契约测试（11 例，fetch 打桩，不联网）
src/components/apps/ChatApp.tsx
apps/chat/{index.html,entry.tsx}
```

**能力位驱动 UI**：`ChatCapabilities` 里的 `login / guestJoin / requiresBaseUrl / realtime / media /
deleteMessage` 决定页面显示哪些入口。新后端没有访客进房，就只是不渲染访客那块，不需要改页面逻辑。

**会话只存本机**：`onenav-chat:session`（`backendId/baseUrl/identity/accessToken/refreshToken/expiresAt/
scopes`）与 `onenav-chat:pkce`（授权码草稿）都是 localStorage，**不进 PouchDB、不参与跨设备同步** ——
token 不该跟着配置文件漫游。切后端只清这两项，书签与布局不受影响。

**三个不那么显然的约定**：

1. 访客 session 带 `inviteCode`：访客没有 refresh_token，续期只能「同 visitorId + 同邀请码」重换，
   所以邀请码要跟着 session 存；否则刷新一次就续不上。
2. 401 只自动 refresh 一次，第二次仍 401 就抛 `AUTH_REQUIRED` 让页面回登录页，避免死循环重试。
3. 增量轮询按 id 去重再按 `createdAt` 排序：自己刚发出的消息会被服务端再返回一遍，不去重会闪两次。

**轮询而非 WebSocket**：`subscribe` 用 `setInterval` + 「同时只有一个请求在飞」+ `document.hidden`
时跳过，回到前台立刻补拉一次。这样 4 秒一轮也不会在弱网下堆请求。

**锁房（task-020 新增）**：`ChatRoomSummary` 增 `status`（`active` / `locked`）与 `lockedAt`，
`ChatCapabilities` 增 `canLock`，适配器实现可选方法 `setRoomLock(session, roomId, locked)`。
服务端在 `POST /api/v1/rooms/:id/messages` 返回 `ROOM_LOCKED`（403），页面做三件事：顶部「已锁定」徽标、
输入框禁用 + 一条「暂停收发、历史仍可读」提示、以及在 `handleSend` 收到 `ROOM_LOCKED` 时把本地房间状态
同步成 `locked`（别人刚锁的房不用白试第二次）。

锁定/解锁按钮只在「登录用户 + 后端声明 `canLock`」时渲染 —— 这只是省事，权限在服务端：房主或本房
`role='admin'` 的成员才能改，访客与非管理员点了也是 403（`NOT_ROOM_ADMIN` / `FORBIDDEN`）。

## 13. 赛博鱼缸的防烧屏约定（task-018 收尾）

OLED 长期亮同一个像素会留影，鱼缸是"可能被挂几小时"的应用，所以防烧屏按两层做：

1. **画布内容**（`render.ts`）：整幅按 `ctx.translate(offsetX, offsetY)` 漂移，偏移由 `burn-in.ts`
   的 `pickShift()` 给出，30–90 秒随机 ±1–4 px（`MAX_SHIFT_PX = 4`）；亮度按 15 秒周期做 ±3% 呼吸；
   无交互 10 分钟进入屏保（亮度 0.3、鱼速 0.3x、停止漂移）。
2. **DOM 覆盖层**（HUD、按钮、提示）：不在 canvas 里，`ctx.translate` 带不动它们，必须单独处理 ——
   `hudPresentation(tick)` 给 HUD 容器套同一套 `translate3d(offsetX, offsetY, 0)`，不透明度跟着呼吸在
   0.85–1 之间起伏（屏保态压到 0）。屏保底部那句提示只在进入屏保后出现 3 秒就淡出，屏保可能持续几小时，
   不能留固定淡字。

判定规则：凡是"位置写死 + 高对比 + 长时间存在"的元素都算烧屏源。新增覆盖层时先问一句
「它会不会跟画面一起动、会不会在黑屏前自己消失」，两条都不满足就不要直接 `absolute top-0`。


## 14. 圣诞树（christmas-tree）

需求：一棵**能转的 3D 圣诞树**（粒子 + 背景音乐），并且可以输入名字生成一条链接，别人打开就能在树上看到
「某某某 圣诞快乐」。

### 14.1 文件与分工

| 文件 | 职责 |
| --- | --- |
| `apps/christmas-tree/{index.html,entry.tsx}` | 独立页面入口（`AppHost` + 本应用组件），与其它应用同一套 MPA 约定 |
| `src/components/apps/ChristmasTreeApp.tsx` | 页面外壳：画布区 + 底部面板（名字输入 / 生成链接 / 音乐与自转开关） |
| `src/components/apps/christmas/tree3d/createTreeScene.ts` | 全部 three.js 逻辑（树、粒子、飘带、交互），React 侧不碰 three 细节 |
| `src/components/apps/christmas/music.ts` | 背景音乐（Web Audio 现场合成） |
| `src/lib/christmas/greeting-link.ts` | 名字清洗 / `?to=` 解析 / 链接生成，纯函数 |
| `src/lib/christmas/greeting-link.test.ts` | 14 个用例覆盖清洗、往返、hash 清理、空名字 |

three 走**动态 import**：主 bundle 与其它应用都不会因为本应用变大，只有打开这一页才下载 3D 代码。

### 14.2 3D 场景的几个约定

- **转的是树，不是相机**：`tree` 组（树冠 / 彩灯 / 礼物 / 顶星）绕自身竖轴转，相机固定在正前方。
  拖动改 `yaw` + 松手惯性，空闲 3.2s 后自动慢转；竖向拖动改的是相机高度（俯仰观感），双击复位。
  这样树顶金星与树底礼物不会因为「人绕着走」而跑位。
- **彩灯是 GPU 粒子**：每层锥体表面按螺旋分布，`aColor/aSize/aPhase` 三个属性 + `uTime` 一个 uniform，
  闪烁在顶点/片元着色器里算，主线程每帧不遍历粒子。`gl_PointSize` 有上限（44×DPR），
  否则贴近相机的灯泡会糊成一团。
- **飘雪同理**：`position.y = mod(y - t*speed, 12)` 在着色器里循环下落，左右按 `sin/cos + aPhase` 摆动，
  顶部淡入、接近地面淡出，避免「凭空出现」。
- **问候飘带是 Sprite**：永远面向相机，所以树转到任何角度名字都可读；`depthTest` 打开、位置放在树前，
  前后遮挡关系仍然真实。换名字只重画一次 CanvasTexture，不重建场景。
- **固定种子**（`mulberry32`）：树冠抖动、彩灯配色、礼物摆放每次都一样，截图与分享不会「这次长得不一样」。

### 14.3 祝福链接为什么只用 URL 参数

名字只放在 `?to=<名字>` 里，**不写库、不过同步组**。原因：祝福链接是发给**别人**的，对方可能没有本机的
PouchDB / zen-fs-config 数据，只有一条 URL 是确定带得过去的。页面打开即读参数 → 飘带与标题直接显示，
不依赖任何后端。生成本地链接时同时 `history.replaceState` 把地址栏换成带名字的 URL，刷新/收藏都能复现。

- 名字清洗（`normalizeName`）：控制字符与 `<` `>` 换成空格、折叠空白、截断 20 字——画布与 DOM 都不接 HTML。
- 名字只存本机 `localStorage['onenav:christmas:v1']`，作为下次输入的默认值；不参与跨设备同步。

### 14.4 背景音乐：不加载音频文件

Jingle Bells（1857）是公有领域，圣诞歌 mp3 几乎都有版权，所以在 `music.ts` 里用 Web Audio 现场合成：
钟琴音色（正弦 + 2.01/3.02/4.98 倍非整数泛音，声音才像金属而不是纯正弦）+ 轻和弦 pad + 低音 + 雪橇铃噪声，
一步一个八分音符用「提前 0.45s 调度」的 setInterval 循环，外加一条短延迟当混响、一个压缩器兜底防爆音。

浏览器的自动播放策略要求**用户手势之后**才能出声，所以：页面挂载时不碰音频设备，首次 `pointerdown` /
`keydown` 才创建 `AudioContext` 并开始播放；底部面板的「音乐」按钮可随时开关，
关掉后本次会话不再自动起播。

### 14.5 验证

- `tsc -b`：通过；`eslint`：通过；`vitest run src/lib/christmas`：14 例通过。
- `npm run build`：通过；`dist/apps/christmas-tree/index.html` 与 `dist/assets/app-christmas-tree-*.js` 独立产出，
  `main-*.js` 中不含本应用代码。
- 运行期（dev 5199）：首页「可用应用」出现「圣诞树」卡片 → 进入后树在自转、有飘雪与彩灯 →
  输入名字生成链接，地址栏同步为 `?to=…` → 复制后在新标签打开，标题与飘带都显示「某某某 圣诞快乐」→
  拖动旋转、滚轮缩放、双击复位、音乐开关均正常。

## 15. 应用页的 RemoteStorage 同步模式（`AppMeta.sync`）

应用页默认**不碰 RemoteStorage**：`AppHost` 以前对所有应用页无条件做「建连接 + 主库双向同步 + 进度胶囊」，
导致圣诞树、鱼缸这类页面也去拉一遍书签库，失败还在底部弹「同步失败」。现在由清单显式声明：

| 模式 | 建连接 | 主库（书签+配置）双向同步 | 进度胶囊 | 用途 |
| --- | --- | --- | --- | --- |
| `off`（缺省） | ✗ | ✗ | ✗ | 纯本地 / 走外部服务；连同步代码都不下载 |
| `connect` | ✓ | ✗ | ✗ | 页面自己要读 RS 文件（`ufs-nodes/` 遥测） |
| `full` | ✓ | ✓ | ✓ | 真正读写书签/配置主库的页面（当前无） |

实现要点：

- `AppHost` 只在 `sync !== 'off'` 时**动态 import** `@/lib/app-host-sync`——off 页面连 remotestorage 相关 chunk 都不会下载（`AppHost-*.js` 里只剩 `import(...)`，5.2KB → 3.8KB）。
- `bootstrapAppRemoteStorage({ syncMainDb, reportStatus })`：`connect` 传 `syncMainDb: false`——`ensureStorageReady()` 之后就派发 `RS_SYNCED_EVENT`，**不** `getPouchDB()`、**不** `syncToRemoteStorage()`；`reportStatus: false` 时不写全局同步状态（没有胶囊可展示）。
- 应用自身数据（记账 / 冰箱 / 日历 / 点菜 / 文件目录 …）走各自的 zen-fs-config 数据组，与本字段无关，所以它们都是 `off`。
- 当前非 off 的两个：`hostmonitor`、`filebrowser`——都要读 `ufs-nodes/` 遥测（设备监控靠 `RS_SYNCED_EVENT` 把「加载中」落成「已连接 / 未连接」）。`apps/note-editor` 是独立 HTML，不走 AppHost。
- 记账页原先还监听主库的 `onenav:rs-synced`（补迁移历史 `bk:` 文档），已随主库同步一起移除，只保留自己的 `bookkeeping:synced`。
- `src/components/apps/manifest.test.ts` 锁住现状：每项必须声明合法取值；非 off 集合恰为 `['filebrowser','hostmonitor']`；没有 `full`。

## 16. 关注股票（`stocks`）

> 需求：在 OneNav 里加一个「关注股票」应用，把自选股的行情用表格/图表显示；定一份导入格式，让 Agent 能导入新内容
> 而**不把原有股票清掉**；同一份数据能同步到数据同步组。

### 16.1 文件构成

| 文件 | 职责 |
| --- | --- |
| `apps/stocks/{index.html,entry.tsx}` | 独立页面入口（`AppHost` + `sync: 'off'`） |
| `src/components/apps/StocksApp.tsx` | 页面：汇总条、新增、表格/图表切换、筛选排序、导入与同步面板 |
| `src/components/apps/stocks/{StockTable,StockCharts,StockEditor,ImportPanel,StocksSyncPanel}.tsx` | 视图层 |
| `src/lib/stocks-model.ts` | 代码写法归一化、市场推断、secid 候选、状态类型 |
| `src/lib/stocks-quotes.ts` | 行情请求/解析/归位、交易时段、格式化 |
| `src/lib/stocks-analytics.ts` | 涨跌汇总、分币种盈亏、分组统计、排序 |
| `src/lib/stocks-import.ts` | `stocks-import/v1` 解析与增量合并、Agent 提示词 |
| `src/lib/stocks-{db,sync}.ts` | PouchDB `onenav-stocks` + 数据组同步（appId=`stocks`，basePath=`/stocks`） |
| `docs/stock-import-format.md`、`docs/stock-import-sample.json` | 格式说明与样例 |

### 16.2 数据分层：清单进同步组，行情不进

- 自选清单（代码、名称、分组、成本、持仓、备注）→ `onenav-stocks` 单文档 → zen-fs-config 数据组。与 fridge 同一范式，
  不写主库 `onenav`。
- 行情快照 → 只落 `localStorage['onenav:stocks:quotes']`。原因很实际：盘中 30 秒刷一次，如果把快照写进同步文档，
  每次刷新都是一次远端提交，仓库会被刷爆；而行情本来就是「本机看、本机算」的易失数据。
- 涨跌配色按 A 股习惯**红涨绿跌**（与西方相反），`pctTone` 统一裁定，表格与图表共用。

### 16.3 行情来源

东方财富公开接口 `push2.eastmoney.com/api/qt/ulist.np/get`：

- 实测对任意 Origin 回 `Access-Control-Allow-Origin: *`，静态页可以**直连**，不必像 LLM 那样在 Caddy 上加速度路由；
- 一次多只（`secids=1.600519,116.00700`），按 40 只一批切分；返回的 `f13`（市场号）+ `f12`（代码）拼起来正好是 secid；
- 美股不写死 105：请求时把 105/106/107 三个市场号一起带上，接口只回有效的那个，省一次试错；
- 指数容易和个股撞号（`000300`），请求里加对方市场号兜底，命中后把 secid 自动纠正并写回清单，下次不再猜；
- 停牌/无数据字段是 `"-"`，解析时转成 null，页面显示「—」。

### 16.4 导入格式与「不清空」语义

格式 `stocks-import/v1`（详见 `docs/stock-import-format.md`）：

```json
{ "version": "stocks-import/v1", "stocks": [{ "code": "600519", "name": "贵州茅台", "group": "核心", "cost": 1500, "shares": 100 }] }
```

- 合并键是 secid；`merge`（默认）只补空字段、`update` 用导入值覆盖，**两者都不删除**；
- 只有 `remove: ["000001"]` 才会删，而且预览面板会单独标红提示；
- 另支持一行一只的纯文本清单（`600519 贵州茅台 cost=1500 shares=100 group=核心`），给人手贴；
- 页面「复制给 Agent 的提示词」与文档共用一份口径（`STOCKS_AGENT_PROMPT`），明确要求 Agent 不要输出 `remove`、不要估算成本。

### 16.5 图表为什么不用图表库

只有三种视图：零轴横向条（个股涨跌）、环形（涨/平/跌分布）、分组均值条。都是 SVG/CSS 几十行就能画准的东西，
引入 recharts 会把这页的独立 chunk 从十几 KB 顶到几百 KB，与「应用页只有自己的代码」的 MPA 原则冲突。

### 16.6 验证

- `vitest run src/lib/stocks-*`：41 例（代码写法、行情解析/归位、导入合并、统计排序）全绿；
- `tsc -b`、`eslint`、`npm run build`：通过；`dist/apps/stocks/index.html` 与 `dist/assets/app-stocks-*.js` 独立产出。
- 运行期：首页出现「关注股票」卡片 → 进页面加 `sh000001` / `1.000300` / `00700` / `AAPL`，表格与图表都有数据 →
  贴文本清单导入，原有自选不被清掉 → 配置数据同步组后换设备可拉回同一份清单。

### 16.7 行情源与备用源（2026-12-27 补）

- 主源：东方财富 `push2.eastmoney.com/api/qt/ulist.np/get`，`Access-Control-Allow-Origin: *`，可直连、字段最全。
- 备用源：腾讯 `qt.gtimg.cn/q=sh600519,hk00700,usAAPL`，同样带 CORS（`*`），响应为 GBK，需 `TextDecoder('gbk')` 解码。
- 为什么加备用源：东财 `push2` 在部分网络（例如家用宽带 + 浏览器默认 IPv6/网关拦截）会被中途重置，
  浏览器里表现为 `Failed to fetch` / `net::ERR_EMPTY_RESPONSE`，此时整页行情都是空的；`qt.gtimg.cn` 在这些网络通常可达。
- 触发方式：`fetchQuotesWithFallback()` 先按东财抓，凡没拿到的 secid 再交给腾讯补一遍；仍是空才提示失败。
  用备用源时页面汇总条右侧显示琥珀色「备用源」标记，避免把备用数据当成东财实时数据。
- 字段映射（腾讯）：1 名称、2 代码、3 现价、4 昨收、5 今开、6 成交量；时间字段用正则定位（各市场前面买卖档数量不同），
  其后依次为涨跌额、涨跌幅%、最高、最低；成交额优先取「现价/成交量/成交额」复合字段，港股/美股取时间字段后第 7 位。

### 16.8 剪贴板捕获（对齐 my-skills/data-import）

- 规范来源：`C:\codes\docs\my-skills\data-import\SKILL.md`（单一格式 + 单一校验器、版本写死、错误一次收全、警告不当失败）。
- 该 skill 的第四条「剪贴板能读就读」此前只有约定没有实现，本节把它补齐：
  - 导入面板**展开时才挂载**（`details open` 受控 + 条件渲染），面板一打开静默看一眼剪贴板，但仅在
    `navigator.permissions.query('clipboard-read') === 'granted'` 时真读，避免页面加载就弹权限框；
  - 没授权只提示「点『从剪贴板填入』会问你一次」，点了才真读；
  - 嗅探器 `sniffStocksClipboard()`（`src/lib/stocks-clipboard.ts`）复用 `parseStocksImport`，纯文本还要求**每一行**
    都以能认出的代码开头，宁可漏判不要误判；命中只返回 `{kind,count,names,remove}`；
  - 命中后在面板里出琥珀色条「剪贴板里有 N 只股票：… → 填入并预览 / 忽略」，**不自动填入、不自动落库**；
  - 读不到（拒绝/不支持）只给一句「直接复制后粘到下面」，不阻塞；
  - 「复制给 Agent 的提示词」失败时自动展开只读文本框，可手动全选（原实现只提示「手动选中」却没有可选的文本）。
- 测试：`src/lib/stocks-clipboard.test.ts`（13 例）覆盖 JSON/纯文本/带 remove/空内容/散文日志/半截清单/坏 JSON/版本不符/超长/行数超限。

