# 统一生活账本：一个 PouchDB + 一个同步组（设计稿）

| 项 | 内容 |
|---|---|
| 状态 | **设计稿，未实现** |
| 日期 | 2026-12-27 |
| 范围 | 新包 `zen-fs-pouch-sync`；onenav 的记账 / 电子冰箱 / 点菜助手 / 生活记录 |
| 关联文档 | [apps-design.md](./apps-design.md) §7、[bookkeeping-data-model.md](./bookkeeping-data-model.md)、[pouchdb-design.md](./pouchdb-design.md) |

---

## 0. 结论（TL;DR）

1. **要做的是"一个三层能力"，不是一个页面功能**：`PouchSync`（组 ⇄ PouchDB 的绑定与自动同步）→ 组合组件（渲染 config-ui 面板 + 把连上的组交给 binder，一行拿到 db）→ 各应用的仓储层。核心做成独立包 `zen-fs-pouch-sync`。
2. **它不是 zen-fs-config-ui 的封装**：`zen-fs-pouch-sync` 只依赖 headless 的 `zen-fs-config`，与 `zen-fs-config-ui` **平级**——config-ui 是"把组配出来"的 UI 控制器（`SyncGroupConfiguratorCore` 必须传一个 container 并直接往里面渲染 DOM），数据同步库反过来依赖它就是把依赖方向搞倒。config-ui 目前对 PouchDB 零依赖（`grep -i pouch` 零命中），`pouchdb-browser + universal-sync-v2` 也不该由它背；而 onenav / kids-point / universal-pim 三个工程同时装了这两个包，说明这对组合适合独立复用。
3. **统一库沿用 `onenav-bookkeeping`**，appId 仍为 `bookkeeping`、basePath 仍为 `/bookkeeping`：记账数据零迁移、远端路径不变；点菜数据一次性导入这一个库，旧组冻结不删，可回滚。**冰箱现有数据基本为空，不设计迁移**。
4. **日历不并库**（结论已修正）。它本来就已经是 PouchDB——`onenav-calendar` 库 + `cal:` 文档 + universal-sync-v2 同步到 `/calendar`——所以"换成 PouchDB"这件事早就做完了，"并库 + 迁移"是额外的一步。并库的收益只有三条（少一个数据组、导入 event 少一个目标库、生活记录能把日程和消费排进同一条时间线），成本却是高频写入混进账本库 + 一次两源迁移 + 一套软删语义切换 + 8 个文件改动。**收益不抵成本，默认不并**；只在"主时间线必须混排日程"成立时才值得，列为可选 P6（§8）。
5. **数据模型按"一条事实一个文档"重排**，新增 `dish` / `fridgeState` / `product` / `meta` 四类，全部带 `bk:` 前缀与统一信封。**冰箱保持原来 `{version, items[], orders[]}` 的单文档结构不变**——字段、页面交互、模型函数全部不动，只是搬进统一库并换成经 PouchDB 同步（冲突被限制在这条 doc 内，不会污染其他文档）。
6. **"买的东西"靠 `productKey` 弱关联，不建外键**；比价仍用 `price` 文档承载，product 文档不存价格数组（会制造写冲突）。
7. **最大的代价要提前接受**：账本这一个库 = 一个后端 = 一个失败点，记账/冰箱/点菜/生活记录一起同步、一起故障（原来这三份是三个组隔离）。这是"只要一个账本库"的对价，不是可以顺便消掉的副作用。日历仍在自己的库、自己的失败点里，不吃这个代价。
8. 生活记录从"只读聚合"升级为**可写入口 + 统一导入中心**：快速记一笔、`onenav-import/v1` 自动判断目标（账本 or 日历，一张票可同时投多份）、照片、删除；复杂字段编辑仍跳回原应用。照片走数据组 fs 的 `/photos`，**不进 PouchDB**（base64 会撞 `maxFileSize`，且每次改动重写整份），只保留压缩后的 1600px 版本。
9. **"只配一次"是成立的，而且不用改库**：配置组 id 恒为 `config`、身份按 `profile` 派生，库文档写明"多个应用共享同一个配置组时，只要 profile 与根相同，各端派生值天然一致"。全系统共用**一个**配置组（同根 + 同 `profile: 'onenav'`），后端只填一次；数据组仍是**两个**（账本 `bookkeeping`、日历 `calendar`），这是数据分仓的必然，不是配置负担——各建一次、幂等。
---

## 1. 库的定位与 API

### 1.1 为什么不是"封装 config-ui"

这个疑问值得正面回答，因为两者都对"组"做事，很容易被当成一层。

| 判据 | 事实 |
|---|---|
| config-ui 的"core"是不是 headless | **不是**。`SyncGroupConfiguratorCore` 的构造函数要一个 `HTMLElement` container，`mount()` 直接把面板 DOM 渲染进去（`core/render.ts`、`core/views/*`）；它导出的是 UI 控制器，不是领域 API |
| config 核心的职责 | 组身份、后端、墓碑、版本、冲突、pair 同步；与"用什么本地数据库"无关，也不需要 DOM |
| config-ui 现状 | `grep -i pouch` 零命中，刻意不绑定本地库实现 |
| 已有横向用例 | onenav、kids-point、universal-pim 都装了 `pouchdb(-browser)` + `universal-sync-v2` |
| 反向用例 | zip-browser / filebrowser / config-admin 只用 fs 层，不需要 PouchDB |

所以正确的依赖方向是：

```
zen-fs-config            (headless：组 / 后端 / 数据组实例)
   ├── zen-fs-pouch-sync (headless：组 ⇄ PouchDB 绑定与自动同步)
   └── zen-fs-config-ui  (可选：配置面板，React / Web Component)
            ↑
          宿主组合层：渲染 config-ui 面板，把 onConnected 的 group 交给 pouch-sync
```

如果反过来让 `zen-fs-pouch-sync` 依赖 config-ui，数据同步库就背上 React / DOM / 面板行为，只能在没有 panel 的场景（Node、CLI、服务端校验）里失效——那是把能力关小，不是抽象。

### 1.2 包结构

```
zen-fs-pouch-sync/
├─ src/
│  ├─ core/
│  │   ├─ binder.ts        # createPouchSync：组 ⇄ PouchDB 绑定 + 引擎调度
│  │   ├─ status.ts        # 状态机 + 订阅
│  │   ├─ lock.ts          # 跨页面串行化（navigator.locks，退化为页面内互斥）
│  │   └─ db-guard.ts      # 从 onenav 抽出的 createSyncSafeDb（脏 doc 兜底）
│  ├─ react/
│  │   └─ useSyncedPouchDb.ts   # 可选：给传进来的 group 建 binder，或自己用 zen-fs-config 的 connect() 自动连
│  └─ index.ts
```

peer 依赖：`zen-fs-config`（≥0.14）、`pouchdb-browser`；依赖：`universal-sync-v2`。**不依赖 `zen-fs-config-ui`、不依赖 React**（React 只在 `./react` 子路径用）。

### 1.3 核心 API

```ts
export interface PouchSyncOptions {
  basePath: string                    // 组内目录，如 '/bookkeeping'
  debounceMs?: number                 // 写后合并延迟，默认 1500
  pullIntervalMs?: number             // 定时拉远端，默认 5 * 60_000
  maxFileSize?: number                // 默认 500 * 1024
  mergeThreshold?: number             // 默认 50 * 1024
  autoMerge?: boolean                 // 默认 false（与现有一致）
  watchChanges?: boolean              // 默认 true：changes feed 驱动自动推送
  conflictResolver?: SyncConflictResolver
  onProgress?(p: SyncProgress): void
}

export interface PouchSyncState {
  status: 'no-group' | 'idle' | 'syncing' | 'error'
  lastError: string | null
  lastSyncedAt: number | null
  groupId: string | null
}

export interface PouchSyncHandle {
  readonly db: PouchDB.Database
  readonly state: PouchSyncState
  attach(group: AppDataGroup): Promise<void>   // flush → 首轮双向 sync（不阻塞 UI）
  detach(): void
  syncNow(): Promise<boolean>
  schedule(delay?: number): void
  subscribe(fn: (s: PouchSyncState) => void): () => void
  dispose(): Promise<void>
}

export function createPouchSync(db: PouchDB.Database, options: PouchSyncOptions): PouchSyncHandle
```

```ts
// React：宿主已经连好组（例如 config-ui 的 onConnected 回调给了 group）
const { db, handle, status, error } = useSyncedPouchDb({ dbName: 'onenav-bookkeeping', basePath: '/bookkeeping', group })

// 或者不给 group：钩子自己用 zen-fs-config 的 connect() + ensureDataGroup() 连（不用 config-ui）
const { db, handle, status, error, group } = useSyncedPouchDb({
  appId: 'bookkeeping',
  profile: 'onenav',          // 必填：全系统同一个 profile，才能和别的 app 共用同一个配置组
  basePath: '/bookkeeping',
  dbName: 'onenav-bookkeeping',
})
```

钩子对"组"只有两种来源：**外部传入**，或**自己用 zen-fs-config core 连**。两种都不需要 config-ui。它内部收敛的正是现在四个页面各抄一遍的三段：`registerFsConfigBackends()` → `ensureDataGroup(appId, {preferPath})` → `handle.attach(group)`，并订阅 `onBackendAdded` / `onDataGroupCreated` 重新解析，替代现在每份面板里的 `uiNonce` 重挂技巧。

### 1.4 宿主组合层（"从 UI 拿到 db"实际发生的地方）

面板与同步在宿主里拼一次，配置面板仍然是 config-ui 的原样组件：

```tsx
// onenav: components/apps/bookkeeping/LedgerSyncPanel.tsx
const { db, handle, status } = useSyncedPouchDb({ appId: 'bookkeeping', basePath: '/bookkeeping', dbName: 'onenav-bookkeeping' })

<SyncGroupConfigurator
  appId="bookkeeping"
  onConnected={({ connection }) => handle.attach(connection.dataGroup)}  // 连上就把组交给 binder
  onDataGroupCreated={({ dataGroup }) => handle.attach(dataGroup)}
/>
```

这样"从 UI 拿到一个会自动同步的 PouchDB"成立，但 `pouch-sync` 本身不知道 React、不知道面板、不知道 config-ui——它只认一个 `AppDataGroup`。

**"只配一次"就发生在这里**：配置组全系统共用一条（§2.1.1），所以面板只跑一次——加一次后端，配置组就配好了；剩下的动作不是"再配一遍后端"，而是**给两个 appId 各建/复用一个数据组**（headless，不渲染 UI）：

```ts
// 加完后端之后：两个数据组，各建一次，幂等
for (const [appId, preferPath] of [['bookkeeping', '/bookkeeping'], ['calendar', '/calendar']] as const) {
  const conn = await connect(appId, { profile: 'onenav' })
  await ensureDataGroup(conn, appId, { preferPath })
}
```

这就是"配一次后端"的全部含义：后端只填一次，数据组仍按 appId 分（账本 / 日历），这是数据分仓的必然。日历、冰箱、点菜以后都不用再进各自的"同步设置"页配后端。

### 1.5 与现有手写同步的差异（这是"等价替换 + 三处增强"）

| 维度 | 现在（bookkeeping-sync / fridge-sync / calendar-sync / dish-order store） | 库化后 |
|---|---|---|
| 触发 | 写完后各页面手动 `scheduleXxxSync()` | `db.changes` 监听统一触发，任何写入口都不会漏 |
| 首轮 | `attach` 里 `await syncNow()`，页面卡在"未连接" | `attach` 立即返回，状态位 + 事件；UI 先画本地库 |
| 跨页面并发 | 无保护（两个页面同时同步同一组） | `navigator.locks` 命名锁串行化，拿不到锁排队 |
| 删除 | dish 靠 `group.deleteFile` 墓碑；日历靠 `deleted:true` 软删 | 账本侧统一走 `_deleted` 文档 + `_revisions`（引擎已实现）；日历保持现状，可选替换 |
| 脏数据 | 每个 sync 文件各带一份 `createSyncSafeDb` | 抽进库内一处 |
| 错误 | 各自的 `lastError` + 手写文案 | 统一状态机 + 结构化错误 |

---

## 2. 统一数据模型

### 2.1 库、组、路径

- 本地库：`onenav-bookkeeping`（PouchDB），语义改称「生活账本」，但库名不动 → 记账历史零迁移。
- 数据组：appId = `bookkeeping`，组内 basePath = `/bookkeeping`。
- 远端文件：`<后端根>/bookkeeping/data/YYYY/MM/data-<ts>-*.json`（引擎分片规则不变）。
- 四个页面（记账 / 冰箱 / 点菜 / 生活记录）都挂**同一个** appId 的组：`golf` 与 `golf-nav` 共用 `appId=golf` 已是既有先例。
- **日历不在这条线上**：它继续用 `onenav-calendar` 库 + appId=`calendar` + basePath `/calendar`（§2.4 第 4 条）。
- 冰箱 / 点菜原有的组（`fridge`、`dish-order`）**冻结**：不再写入，保留只读用于回滚与旧数据核对。

#### 2.1.1 配置组是"全系统共用一个"，不是每个 appId 一套

这一点决定了"到底要配几次"。查过库的实现与文档：

- `CONFIG_GROUP_ID` 恒为常量 `config`（`config-repo.ts:229`），"哪一条配置组"对所有 app 是同一条；
- 区分应用的不是组身份，而是配置组根里的目录：`/.config/app-data-groups/{appId}/{groupId}.json`（引导副本）与 `/.config/app-data-groups/{appId}/backends/`；
- 配置组身份 `instanceId` 按 `profile` 派生（缺省 `config`），`GROUP-IDENTITY-INIT.zh-CN.md` §3.3 写明："一个远端根只承载一个 profile；**多个应用共享同一个配置组**时，只要 profile 与根相同，各端派生值天然一致。"

所以：**同一个后端根 + 同一个 profile `onenav`**，记账、冰箱、点菜、日历、生活记录共享同一个配置组。**"配一次"指的是配这一个配置组**（后端只填一次），不包含"数据组也只有一个"——数据组按 appId 分仓，账本一个、日历一个。

| 项 | 共享 | 不共享 |
|---|---|---|
| 后端凭据 / 配置组根 | ✅ 配一次，全体生效 | — |
| 数据组（数据本体） | — | ❌ 账本 `bookkeeping` / 日历 `calendar` 各一个，`instanceId` 按 `appId+groupId` 派生 |
| 本地主存储 | — | ❌ 每个数据组在本机各一份（`resolveLocalPrimary`） |

落地约束两条：**（1）所有 `connect()` 必须传同一个 `profile: 'onenav'`，且指向同一个根**；（2）新增应用时不需要再配后端，但需要给它建一个 default 数据组（幂等一次调用）。

### 2.2 文档信封

```
_id      : 'bk:<type>:<id>'      // 保持现有 bk: 前缀，type 段扩展
type     : 'tx' | 'order' | 'price' | 'dish' | 'fridgeState' | 'product' | 'meta'
date     : 'YYYY-MM-DD'          // 业务日期（本地）
createdAt: number                // ms
updatedAt?: number               // ms；冲突裁决用
clientId?: string                // 导入幂等键（同一信封重复导入不会产生第二条）
source?  : string
note?    : string
tags?    : string[]
links?   : { productKey?, purchaseId?, dishId?, txId?, orderId?, eventId? }   // eventId 是跨库弱引用，见 §2.4 第 4 条
photos?  : { path, mime, w, h, bytes, takenAt, caption?, source? }[]   // 照片在组 fs 里，这里只是引用
```

### 2.3 各类型

| type | 来源 | 关键字段 | 备注 |
|---|---|---|---|
| `tx` | 记账（现有） | `direction, amount, category, product?, quantity?, unit?, unitPrice?, items?` | 不变，只补 `links.productKey` |
| `order` | 记账电商订单（现有） | `platform, account, orderId, status, shop, payment, amount, items[]` | 不变；`items[].productKey` 可选补 |
| `price` | 记账比价（现有） | `kind: item\|combo\|voucher`，`unitPrice / cost / faceValue` | 一条报价一个文档，去重规则沿用 `mergePrices`（商品名 + 时间粒度） |
| `dish` | 点菜助手（原 `/orders/*.json`） | `restaurant?, meal?, people?, items[{name,qty,unit,price,tags}], total` | **整单一个文档**，不拆菜 |
| `fridgeState` | 冰箱（原有结构） | `{ version:1, items[], orders[], updatedAt }`，与 `fridge-model.ts` 完全一致 | **单文档保持不动**（`_id = bk:fridge-state`），不拆条 |
| `product` | 新增 | `name, aliases[], category?, defaultUnit?` | `_id = bk:product:<nameKey>`，**不存价格数组** |
| `meta` | 新增 | `{ schemaVersion, migrated?: {...} }` | `bk:meta:*`，随库同步，天然跨设备一次性 |

### 2.4 关键取舍

1. **冰箱保持单文档，不拆条**：现在 `fridge:state` 是"一份 items[] + orders[]"，改动整份覆盖写。看起来该拆，但（a）现有数据基本为空，（b）单人录入、几乎不会两台设备同时改同一个冰箱，（c）PouchDB 的冲突是**按文档**的——这一条 doc 的冲突不会污染记账/点菜的任何文档。拆条要把 `fridge-model.ts`、`FridgeApp` 的读写、`fridge-import` 的合并逻辑全动一遍，收益只有"并发写更细"，不值得。**保留 `{version, items[], orders[]}` 结构和全部模型函数，只把它从独立库搬到统一库、换掉同步实现。**
2. **点菜不拆到菜级**：一道菜没有独立生命周期（改价、补菜、删单都归属整单），拆细只会把"整单改一次"变成 N 次写、N 个冲突点。
3. **商品层是弱关联，不是外键**：`productKey = normalizeName(name)`（去空白、全半角归一、小写；可选别名表）。所有类型的 items/tx 都带这个 key；`product` 文档只负责"这个 key 的展示名 / 品类 / 别名"，**缺失也能正常工作**（按 key 现算显示名）。这样离线、单端录入永远不会因为"主数据没同步到"而写失败。
4. **日历不并库**（这条是航向修正，先说结论再说理由）：

   | 并库能得到什么 | 不并库保留什么 |
   |---|---|
   | 少一个数据组（一次幂等调用） | 日历高频写入不拖累账本首轮 pull 与分片体积 |
   | 导入 event 时少挂一个目标库 | 一份数据坏了不连累另一份（故障隔离） |
   | 生活记录能把日程与消费排进同一条时间线 | 零迁移、零软删语义切换、零 id 前缀改动（省 8 个文件与一次两源迁移） |

   并库的三条收益都不是硬需求：数据组创建本来就是一次幂等调用；导入 event 只需调 `calendar-store.putEvent()`（同一个模块 API，不必持有那个 db）；混排时间线是唯一真收益，但它同时要处理"两个库的分页与排序"，代价比收益大。**所以默认不并，并库列为可选 P6**（§8）。真要做，§8 里保留了完整的实施路径与完成标准。

   跨库怎么关联：账本文档上的 `links.eventId` 是**弱引用**（只存 id，不 join、不物化），日历那边不存反向引用；展示时按需 `get` 一次，拿不到就当没有。这与"商品层是弱关联"是同一个哲学。

### 2.5 金额口径（防止报表双计）

三个来源都可能表示"花了钱"：`tx.amount`、`order.amount`、`dish.total`、`fridgeState.orders`（本身无金额，只有采购条目）。

- **一个事实只计一次**：聚合层按以下优先级计入 —— `dish.links.txId` 存在 → 只算 tx；否则 dish 计入；order 计入；`fridgeState.orders` 一律不计（它是采购来源，不是支出）。
- **不自动生成 tx**：点菜保存后只在生活记录里给"补记一笔"按钮，生成后回填 `dish.links.txId` 与 `tx.links.dishId`（双向弱引用）。
- 比价与支出分离：`price` 文档只用于"这东西多少钱"的横向对比，不进支出合计（现状即如此）。

### 2.6 查询方式

不使用 `_design/` 视图：design doc 会在同步文件里出现，且引擎的墓碑收集对 `_design/` 有特例。沿用现有做法：
- 按类型：`allDocs({ startkey: 'bk:<type>:', endkey: 'bk:<type>:\uffff', include_docs: true })`
- 按月：`bk:` 文档自带 `date`，读取后在内存按 `YYYY-MM` 过滤（现有 `readOrders` 的做法）
- 比价：按 `links.productKey` 过滤 `price` 文档，取 `date desc, time desc` 的最新/最低
- 日历仍用自己的前缀区间：`cal:YYYY-MM-01:` → `cal:YYYY-MM-31:\uffff`（`monthRange()` 不动）

---

## 3. 迁移设计（只迁点菜；冰箱与日历都不迁）

原则：**显式触发、幂等、可回滚、绝不覆盖**。冰箱现有数据基本为空，不为它做迁移流程；**日历不并库，所以没有迁移这件事**——它本来就在自己的 PouchDB 里、照常同步。

| 来源 | 现状 | 迁移动作 | 标记 | 旧数据处置 |
|---|---|---|---|---|
| 记账 | 已在 `onenav-bookkeeping` | 无需迁移；`productKey` 懒补（读取时现算，不批量改写） | — | — |
| 冰箱 | 旧库 `onenav-fridge` 的 `fridge:state`（数据基本为空） | **无迁移 UI**：首次打开冰箱页时，若统一库没有 `bk:fridge-state` 而旧库有，就把整条 doc 原样复制过来（一次 get/put，幂等） | 不需要（`_id` 本身就是幂等键） | 旧库保留不删，只不再写 |
| 点菜 | 数据组文件 `/orders/YYYY/MM/*.json` | 每条 → `bk:dish:<原稳定 id>`（不重新生成 id） | `bk:meta:dishMigrated`（含条数） | 旧文件保留不删，旧组冻结 |
| 日历 | `onenav-calendar` 库 + `cal:` 文档 + `/calendar` 组 | **不迁**（不并库） | — | 原地继续用 |

实现细节：

- 迁移只走"库里没有这个 `_id` 才写"，重复点导入安全；已存在则跳过并计数。
- 标记文档写进库内（`bk:meta:*`）而不是 localStorage：它随同步走，一台设备迁完，其他设备不再重复迁移，也不会因为清缓存而重跑。
- 点菜迁移前先在 UI 显示"将导入 K 条就餐记录"，用户确认后执行；执行完显示"新增 x，跳过 y"。
- 回滚：`onenav-fridge` 库与 `fridge` / `dish-order` 两个组保留。真要回退，清空统一库里的 `bk:dish:*` 即可，旧端逻辑未删。

> 若将来启用可选 P6（日历并库），迁移路径已在 §8 保留：两源读取（本机 `cal:*` + 旧组 `/calendar` 分片）、按 `_id` 与 `eventFingerprint` 去重、软删文档跳过、完成标准为"事件总数 − 已软删数"对齐。

---

## 4. 生活记录页：可写 + 全类型导入 + 照片

### 4.1 写入范围：新建 / 删除 / 补记，复杂编辑跳回原应用

- **可写**：快速记一笔（`tx`）、记一顿饭（`dish`）、记一条日程（写进日历库的 `cal:` 文档，走 `calendar-store.putEvent()`）、把就餐账单补记成一笔支出（`dish → tx` 双向弱链接）、删除自己建的记录（`_deleted`）、给任意记录加备注与照片、导入。
- **不可写**：`tx` 的分期/账户/订单明细等复杂字段仍跳回记账；冰箱的"放入 / 取出 / 吃完"仍跳回冰箱。理由见 4.1.1。
- 可写意味着生活记录页**也要挂组、也要同步**；组未连接时保留"只读本地库"的降级，写入按钮置灰并写明原因。

#### 4.1.1 要防的不是"后写覆盖先写"，而是"用旧快照写回没改的字段"

LWW 本身合理：同一个字段、两边都基于最新版本，谁后写谁赢就行。问题出在**整份文档提交**：

| 时刻 | 记账页 | 生活记录页 |
|---|---|---|
| T0 | 打开 tx#123（base: 金额 58、备注 空） | 打开同一条（同一 base） |
| T1 | 改金额 → 60，整份保存 ✅ | — |
| T2 | — | 只改备注 → "和朋友吃"，整份保存（base 仍是 T0） |
| T3 | 结果：备注 ✅，**金额被写回 58** | 用户以为只改了备注 |

这不是"后写赢了先写"，而是后写把自己没碰过的字段按旧值写回去（lost update）。PouchDB 的 `_rev` 能把它变成 409 冲突，但冲突解决如果按"整条新者胜"，赢的那份仍然只有自己的字段，另一份的改动进了 `bk:conflict:*` 而没人看——结果一样是悄悄丢数据。同一条 doc 的整份覆盖在冰箱（`fridge:state`）和旧的设备面板草稿里都踩过。

所以约束是三条，而不是"禁止多入口"：

1. **一个字段只有一个写者**：`tx` 由记账写、`dish` 由点菜写；生活记录只新建自己的记录（`source: 'life'`）和删除，编辑别人的 doc 就跳回原应用。
2. 真要两处改同一条 doc，就写**字段级 patch**：`get` 拿最新 `_rev` → 只改自己那几个字段 → `put`；409 就重读重试，不整份覆盖。
3. 冲突按 doc 隔离，但仍然保留冲突副本并可提示"这条有两个版本"，不静默吞掉。

### 4.2 `onenav-import/v1`：一个信封装所有类型

沿用 `fridge-import/v1` 的"版本化信封 + 共用校验器 + 预览确认"，但信封里**不写"这是给哪个应用的"，只写语义**——用户不需要知道目标，Agent 也不需要知道：

```json
{
  "version": "onenav-import/v1",
  "source": "agent",
  "records": [
    { "eventId": "e1", "kind": "shopping", "date": "2026-12-27", "platform": "盒马", "amount": 87.6, "items": [{"name":"鲜牛奶","qty":2,"unit":"盒","price":12.9}] },
    { "eventId": "e1", "kind": "pantry",   "date": "2026-12-27", "merge": "skip", "items": [{"name":"鲜牛奶","qty":2,"unit":"盒","category":"dairy"}] },
    { "eventId": "e1", "kind": "price",    "date": "2026-12-27", "priceKind": "item", "product": "鲜牛奶", "unitPrice": 12.9 },
    { "eventId": "e2", "kind": "meal",     "date": "2026-12-27", "restaurant": "老张面馆", "total": 58 },
    { "eventId": "e3", "kind": "expense",  "date": "2026-12-27", "amount": 58, "category": "餐饮", "product": "牛肉面" },
    { "eventId": "e4", "kind": "event",    "date": "2026-12-30", "title": "体检", "startTime": "09:00" }
  ],
  "attachments": [
    { "ref": "e1", "name": "receipt.jpg", "mime": "image/jpeg", "dataUrl": "data:image/jpeg;base64,...", "caption": "小票" }
  ]
}
```

`kind` 是唯一的语义标签，客户端一张表把它映射到目标库：

| kind | 含义 | 目标 | 落库形态 |
|---|---|---|---|
| `expense` | 收/支 | 账本 | `bk:tx:*` |
| `meal` | 一顿饭 | 账本 | `bk:dish:*` |
| `price` | 报价 / 比价 | 账本 | `bk:price:*` |
| `shopping` | 采购单 / 电商订单 | 账本 | `bk:order:*` |
| `pantry` | 食材入库 | 账本 | `bk:fridge-state` 的 patch |
| `event` | 日程 | 日历（另一个库） | `cal:<date>:<id>`，走 `calendar-store.putEvent()` |

规则：

- `version` 严格等于 `onenav-import/v1`；`records` 非空；单信封上限 200 条（防止误粘一整段文本）。
- **一个信封可以混多个 kind、多个目标**：一张超市小票会同时产出 `shopping` + `pantry` + `price`；一张餐厅小票产出 `meal`（+ 可选的 `expense`）。这正是"用户不用区分"的关键——不是猜一个应用，而是一次投递多份投影。
- `eventId` 把同一张票的多条投影串起来，预览里折叠成一条"事件"，避免用户看到三条记录以为是重复。
- **幂等**：账本侧 `_id = bk:<type>:imp-<sha1(source|clientId)>`，没给 `clientId` 就用 `kind|date|金额|名称` 指纹；日历侧用现成的 `eventFingerprint()`，重复导入的同一事件不会再写一条。
- 兼容老格式：`kind` 缺失时回落到记账的 `detectRowKind()`（`type` 写法也认），用户以前粘过的纯数组 JSON 仍然能导。
- 宽松度对齐 `calendar/format.ts`：中文日期、数字字符串、多余字段都接受；认不出的 `kind` 给 warning 不阻断；只有一条都导不进来才整体失败。

### 4.3 目标适配器：路由而不是分支

导入不再硬编码"记账分支 / 冰箱分支"，每个目标实现同一个接口，路由器只做分派：

```ts
export interface ImportTarget {
  readonly id: 'ledger' | 'calendar'
  readonly kinds: string[]
  fingerprint(record): string                       // 幂等指纹（各目标自己的口径）
  preview(records): ImportPreviewItem[]             // 逐条可勾选
  commit(records, opts): Promise<{ added: number; skipped: number; failed: number }>
}
```

- `ledgerTarget`：写统一 PouchDB（`tx` / `dish` / `price` / `order` / `pantry` patch，复用 `fridge-import.ts` 的合并函数）。
- `calendarTarget`：**不碰账本数据库**，直接 `calendar-store.putEvent()`（同一个模块 API，不需要生活记录页持有日历 db 句柄）；复用日历现有 `parseImportText()` / `normalizeImportedEvent()` / `eventFingerprint()`，不重写第二套。写入后触发一次 `syncCalendarNow()`，日历照旧用 `calendar-sync` 推到自己组。
- **失败隔离**：两个目标本来就是两个库、两条同步通道，一方失败完全不牵连另一方；结果按目标分别回报"新增 / 跳过 / 失败"。
- 未来加新目标（比如收藏、股票）只需再实现一个 `ImportTarget`，信封和校验器不动。
- 未来加新目标（比如收藏、股票）只需再实现一个 `ImportTarget`，信封和校验器不动。

### 4.4 三条通道，同一套校验与路由

| 通道 | 现状参照 | 统一后 |
|---|---|---|
| 粘贴 JSON（全局 Ctrl+V 拦截） | 记账已有 | 生活记录页接全局粘贴 → `parseOnenavImport()` → 路由 |
| 选 `.json` 文件 | 记账 / 冰箱已有 | 同上 |
| Agent（文本或照片 → 输出 JSON 再粘回） | `ai-app-prompt-fridge.md`、日历提示词 | 新增 `docs/ai-app-prompt-import.md` + 页面内"复制给 Agent 的提示词" |

预览按 **kind 分组**报数（expense 2 / meal 1 / shopping 1 / pantry 新增 2 跳过 1 / event 1 / 照片 1），每条标出"→ 账本"或"→ 日历"，可逐条取消勾选。两个目标确实落在两个库（账本 PouchDB / 日历 PouchDB），但用户看到的是"进了哪个应用"，所以文案按应用写，不暴露库。口径照 `ui-numbers-must-be-honest`：预览数与最终落库数同源。

Agent 提示词里要写死两条判断规则，避免瞎猜：**（1）能确认的事实才输出，不确定的字段留空而不是编；（2）一张票据的多条投影用同一个 `eventId`，不要拆成互不相关的事件。**

### 4.5 照片：走组 fs，不进 PouchDB

PouchDB 里塞 base64 会让数据文件暴涨、撞 `maxFileSize 500KB`、每次改动重写整份，所以照片必须是二进制文件：

- **路径**：`/photos/YYYY/MM/<sha1>.<ext>`（组内，`data/` 之外）。
- **已验证安全**：`universal-sync-v2` 只收集 `data-*` / `merged-*` 命名的文件（`storage-manager.ts` 的 `isDataFile/isMergedFile`），`photos/` 既不在 `data/` 的层级下钻范围内，兜底全树枚举也会按文件名过滤掉。
- **写入**：`group.fs.promises.writeFile(path, Uint8Array)`（`writeFile` 本身接受 `string | Uint8Array`）；照片的跨设备同步由数据组自己的文件复制负责，和 PouchDB 同步是两条独立通道。
- **压缩**：落盘前 canvas 缩到最长边 1600px、JPEG q≈0.82，目标 < 400KB；原图不入库。
- **引用**：doc 上 `photos[]` 只存路径与元信息；渲染时读 fs → Blob URL（内存 LRU，离页释放）。
- **删除与孤儿**：删记录时连带 `group.deleteFile(path)`；另设一个手动 GC 入口"扫 `/photos` 找无引用文件"（内容哈希去重后仍可能留孤儿）。
- **降级**：组未连接或照片还在传 → 显示占位与"照片待同步"，不显示破图。

### 4.6 与"只读聚合"的边界

生活记录仍然不复制别的应用的数据：它读的是同一个账本库，四类查询（`tx` / `dish` / `price` / `fridgeState` 单文档）在页面里组成主时间线；跨应用只有弱链接（`dish.links.txId`）。**日程不混进主时间线**（§2.4 第 4 条）：`links.eventId` 是跨库弱引用，展示时按需 `get` 一次，拿不到就当没有；想看日程去日历页。

---

## 5. 同步行为

| 场景 | 行为 |
|---|---|
| 任一页面写入（账本） | `db.changes` 触发 → debounce 1.5s → `sync()`（push + pull） |
| 日历页写入 | 仍走 `calendar-sync` 的 changes feed（本轮不动；可选替换见 §8 P5） |
| 远端有新数据 | 定时 pull（默认 5 分钟）+ `visibilitychange` 回前台 + `online` 事件立即 pull |
| 首轮接入 | `attach()` 立即返回，`flush()` 与首轮 `sync()` 在后台跑，UI 用状态位显示"同步中 / 已完成 / 失败：原因" |
| 多页面同时同步 | `navigator.locks.request('pouch-sync:bookkeeping:/bookkeeping')` 串行；不支持则退化为页面内互斥 + 定时错峰（±30s 抖动） |
| 照片 | 不触发 `db.changes`（走组文件同步），状态位单独一行"照片 N 张待同步" |
| 冲突 | `conflictResolver` 写死"整条新者胜"（比较 `updatedAt`，缺失退 `createdAt`），并保留冲突副本为 `bk:conflict:<id>`，不静默丢弃 |
| 体积 | `maxFileSize 500KB` / `mergeThreshold 50KB` 维持不变；1 万条以内可接受，超过再评估 |

---

## 6. 对现有代码的改动面（设计层面）

| 位置 | 变更 |
|---|---|
| 新包 `zen-fs-pouch-sync` | 新增（binder / status / lock / db-guard / react hook） |
| 新增 `src/lib/onenav-import.ts` | `onenav-import/v1` 解析 / 校验 / 指纹 / 按 kind 分组预览（纯函数，可单测） |
| 新增 `src/lib/import-targets.ts` | `ImportTarget` 接口 + `ledgerTarget` / `calendarTarget` + 路由器（分派、失败隔离、按目标回报） |
| 新增 `src/lib/life-photos.ts` | 压缩、写读、引用收集、孤儿 GC |
| 新增 `docs/ai-app-prompt-import.md` | 给 Agent 的提示词与样例（对齐 `ai-app-prompt-fridge.md`），说明"多 kind 一次投递 + eventId 串联" |
| `src/lib/bookkeeping-sync.ts` | 删除，改用 `createPouchSync` |
| `src/lib/fridge-sync.ts` | 删除，冰箱并入统一库 |
| `src/lib/fridge-import.ts` | 合并逻辑保留，被 `ledgerTarget` 的 `pantry` 分支调用 |
| `src/components/apps/dish-order/store.ts` | 改写为 PouchDB 仓储（`bk:dish:*`），删除目录遍历/建目录/`deleteFile` 逻辑 |
| `src/components/apps/dish-order/cache.ts` | 退役（本地库即快照） |
| `src/lib/fridge-db.ts` | 读写目标从独立库改成统一库的 `bk:fridge-state`（结构、模型函数、页面交互都不变） |
| `src/lib/bookkeeping-store.ts` | 扩展类型联合，加 `product` / `dish` / `fridgeState` 读写 |
| `BookkeepingApp` 的 `parseImport` | 收敛到 `onenav-import.ts`，页面不再保留第二套识别逻辑 |
| `src/components/apps/calendar/format.ts` | 不改；被 `calendarTarget` 直接复用（`parseImportText` / `eventFingerprint`） |
| `src/lib/calendar-db.ts` / `calendar-store.ts` / `calendar-sync.ts` / `CalendarSyncPanel.tsx` / `CalendarApp.tsx` | **本轮不动**（日历不并库）。可选 P6：`calendar-sync` 换成 `createPouchSync`（等价替换，其余文件仍不动） |
| 测试 | 现有 `calendar-*.test.ts` 不动；新增 `calendarTarget` 的导入用例（写 `cal:` 文档 + 指纹去重） |
| `LifeLogApp` | 从"只读聚合"改为"时间线 + 录入入口（记一笔 / 导入 / 拍照 / 删除）"，并挂账本组 |
| `BookkeepingApp` / `FridgeApp` / `DishOrderApp` | 统一用 `useSyncedPouchDb` |
| 三个 `*SyncPanel` | 已收敛为 `bookkeeping/LedgerSyncPanel.tsx`（同步组 + 旧数据导入一个面板，`legacyImport` 决定是否显示导入折叠）；日历面板保留 |
| `src/lib/fs-config-backends.ts` + 各 `connect` 调用点 | 统一传 `profile: 'onenav'`，指向同一个配置组根；`ensureDataGroup` 给 `bookkeeping` 与 `calendar` 各建一次 |
| `manifest.ts` / `apps/*/entry.tsx` | 不变（仍是独立页面） |

---

## 7. 风险与取舍

| 风险 | 说明 | 缓解 |
|---|---|---|
| 单点故障 | 账本这一个库一个后端：RemoteStorage 挂了，记账/冰箱/点菜/生活记录一起停；原来这三份是三组隔离。日历在自己的库与自己的失败点上，不吃这个代价 | 接受（这是"只要一个账本库"的对价）；UI 明确显示"同步失败：原因"，本地读写不受影响 |
| 单库体积 | 记账导入过 2000+ 条订单，加上冰箱/点菜；pull 时 `listAllDataFiles` 全量遍历 | 1 万条以内观察；超限再调 `maxFileSize`；日历事件不计入这个库 |
| 日历独立库的取舍 | 日历与账本跨库关联只能靠 `links.eventId` 弱引用，主时间线不混排日程 | 这是刻意选择（§2.4 第 4 条）；真需要混排时按可选 P6 并库，路径已备好 |
| 日历迁移源不全 | 只读本机库会漏掉"本机没同步下来但远端有"的事件 | 两源合并（本机库 + 旧组 `/calendar` 分片），按 `_id` + 指纹去重 |
| 跨页面并发 | 4 个独立 HTML 可能同时挂同一组、同一个本地库；冰箱是一条 doc，两个页面同时改会整份冲突 | Web Locks 串行；冲突按 doc 隔离，不影响其他文档；冲突副本不丢 |
| 报表双计 | 三类"花钱"事实混在一个库 | §2.5 的"只计一次"规则 + 单测锁住 |
| 照片体积 | `/photos` 是纯二进制，远端空间与首轮同步时长随张数线性增长 | 压缩到 1600px、内容哈希去重、只留一份 |
| 照片孤儿 | 删记录与删文件之间中断会留下无引用文件 | 手动 GC 入口 + 删除失败进重试队列 |
| 照片与文档瞬时不一致 | doc 已同步、文件还在传，另一端看到占位 | UI 明写"照片待同步"，不当作错误 |
| 旧组冻结后的困惑 | 用户在旧面板看不到数据了 | 面板写明"点菜旧数据已导入 K 条，源在 /orders；冰箱无历史数据"，保留只读核对入口 |
| 导入投错目标 | Agent 把日程判成支出、把采购判成支出，用户不核对就落库 | 预览逐条标注目标并默认全选可取消；高不确定条目排在预览顶部；每个 target 独立回报"新增/跳过/失败" |
| 配置组成了全系统单点 | 共享一条配置组后，它的根不可用 / 身份被改，所有应用都解析不出自己的数据组（原来各 app 互不影响） | 数据组描述符本地已登记，已配好的应用离线仍可读写与同步；面板写明"配置组不可达：后果与已可用应用"；profile 与根写死在代码里，不给用户改 |

---

## 8. 分期落地

1. **P1**：`zen-fs-pouch-sync` 包 + 记账接入（行为与现状等价，跑通等价性测试）；同时把各 `connect()` 统一传 `profile: 'onenav'`、指向同一个配置组根
2. **P2**：冰箱并库（一条 doc 换库，页面与结构不动，无迁移）
3. **P3**：点菜换 PouchDB + 迁移（无外部读者，可直接切换；保留旧文件只读兜底一轮）
4. **P4**：生活记录可写 + `onenav-import/v1` 自动判断目标的导入（账本 + 日历两个 target）+ 照片；导入校验器与 target 先行（纯函数单测），UI 后接
5. **P5**：`product` / 比价视图 + 三个面板收敛为一个（已落地：`lib/price-compare.ts` 按 `productKey` 聚合 `price` / `order.items` / `tx.product+unitPrice` 三类价格点，`fridge/PriceComparePanel.tsx` 挂在冰箱侧栏；`bookkeeping/LedgerSyncPanel.tsx` 合并同步组与旧点菜数据导入，`BookkeepingSyncPanel` / `DishOrderSyncPanel` 删除）
6. **P6（可选，默认不做）**：日历并库。触发条件只有一个——**生活记录主时间线必须把日程与消费混排**。真要做时按以下路径，且必须先于"混排时间线"这版 UI：

   1. `bk:event:<date>:<id>`，`calendar-store` 换库换前缀，`monthRange()` 前缀参数化
   2. `calendar-sync.ts` 整份删除，日历页改挂 `useSyncedPouchDb`
   3. 两源迁移：本机 `onenav-calendar` 的 `cal:*`（`allDocs` 前缀全扫）+ 旧组 `/calendar` 分片（临时 `connect('calendar')` 只读拿 fs），按 `_id` 与 `eventFingerprint` 去重，`deleted:true` 跳过，`bk:meta:calendarMigrated` 打标
   4. 软删语义改真 `_deleted`：引擎侧已支持（push 收墓碑并补 `_revisions`，`sync-engine.ts:342-370`；pull 遇"本地无 + 远端墓碑"跳过，`sync-engine.ts:200-207`），补一个"删了三端都不复活"的用例
   5. 完成标准：**迁移前后"事件总数 − 已软删数"对齐**，少一条就不算完成；旧库与旧组冻结不删，可回滚

每期都以"旧路径仍可读、可回滚"为完成标准，不做跨期大爆炸上线。
