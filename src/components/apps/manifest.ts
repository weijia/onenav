import type { LucideIcon } from 'lucide-react'
import { CalendarDays, Castle, ClipboardList, Compass, Fish, Flag, FolderTree, MessagesSquare, NotebookPen, Refrigerator, Server, TreePine, TrendingUp, UtensilsCrossed, Wallet } from 'lucide-react'

/**
 * 应用页的 RemoteStorage 同步模式（AppHost 据此决定是否建立连接、是否跑主库同步、是否显示同步胶囊）：
 *  - `off`：完全不碰 RemoteStorage——不建连接、不同步、不显示胶囊（缺省值）。纯本地 / 走外部服务的应用；
 *  - `connect`：只建立连接（`ensureStorageReady`），让页面能读 RS 上的文件（如 `ufs-nodes/` 遥测），
 *    但**不跑主库（书签 + 配置）双向同步**，也不显示胶囊；
 *  - `full`：连接 + 主库双向同步 + 进度胶囊——只有真正读写书签/配置主库的页面才需要。
 *
 * 注意：应用自己的数据（记账、冰箱、日历、点菜…）走各自的 zen-fs-config 数据组，
 * 由各页面自己的同步面板负责，与本字段无关，所以它们都是 `off`。
 */
export type AppSyncMode = 'off' | 'connect' | 'full'

/**
 * 内置小应用的轻量元信息。
 * 注意：本清单【不含】页面组件，仅保留元数据，目的是让主 bundle（index.html）在加载时
 * 不会引入任何应用代码。每个应用的页面组件只被它自己的独立入口（apps/<id>/entry.tsx）import，
 * 这样主页面打开时不会一次性下载/执行所有小程序。
 */
export interface AppMeta {
  /** 唯一 id，同时作为数据文档前缀（app:<id>） */
  id: string
  /** 显示名称 */
  name: string
  /** 图标（lucide 组件） */
  icon: LucideIcon
  /** 卡片渐变背景（tailwind from-/to- 类） */
  accent: string
  /** 一句话描述 */
  description: string
  /** 该应用独立页面的相对路径（相对于主 index.html） */
  entry: string
  /** 该应用页需要的 RemoteStorage 同步模式（缺省 `off`，见 AppSyncMode） */
  sync?: AppSyncMode
}

/**
 * 内置应用清单。新增小应用时：
 *   1) 在此追加一项（仅元数据，含 `sync`）；
 *   2) 在 apps/<id>/ 下放置 index.html + entry.tsx（entry 引入其页面组件，并把 `sync={meta.sync}` 传给 AppHost）；
 *   3) vite.config.ts 已自动发现 apps 下各应用的 index.html 作为独立入口，无需手动注册。
 */
export const APP_MANIFEST: AppMeta[] = [
  {
    id: 'calendar',
    name: '在线日历',
    icon: CalendarDays,
    accent: 'from-sky-500 to-indigo-600',
    description: '月视图 / 时间线，支持粘贴导入事件',
    entry: 'apps/calendar/index.html',
    sync: 'off',
  },
  {
    id: 'bookkeeping',
    name: '记账',
    icon: Wallet,
    accent: 'from-emerald-500 to-teal-600',
    description: '日常收支记账',
    entry: 'apps/bookkeeping/index.html',
    sync: 'off',
  },
  {
    id: 'dish-order',
    name: '点菜助手',
    icon: UtensilsCrossed,
    accent: 'from-amber-500 to-orange-600',
    description: '点菜记录与价格导入',
    entry: 'apps/dish-order/index.html',
    sync: 'off',
  },
  {
    id: 'golf',
    name: '高尔夫球场地图',
    icon: Flag,
    accent: 'from-green-500 to-emerald-600',
    description: '球场地图与码数标注',
    entry: 'apps/golf/index.html',
    sync: 'off',
  },
  {
    id: 'golf-nav',
    name: '球场避障导航',
    icon: Compass,
    accent: 'from-emerald-500 to-teal-700',
    description: '场内找路与击球决策',
    entry: 'apps/golf-nav/index.html',
    sync: 'off',
  },
  {
    id: 'hostmonitor',
    name: '设备监控',
    icon: Server,
    accent: 'from-cyan-500 to-blue-600',
    description: '主机与磁盘状态监控',
    entry: 'apps/hostmonitor/index.html',
    // 要读 RS 上的 ufs-nodes/ 遥测，但主库（书签/配置）与它无关 → 只连接
    sync: 'connect',
  },
  {
    id: 'note-editor',
    name: '笔记编辑器',
    icon: NotebookPen,
    accent: 'from-indigo-500 to-blue-600',
    description: 'Git/Gitee 多文档库笔记',
    entry: 'apps/note-editor/index.html',
    // 独立 HTML，不走 AppHost（此字段仅为清单一致性保留）
    sync: 'off',
  },
  {
    id: 'filebrowser',
    name: '文件浏览器',
    icon: FolderTree,
    accent: 'from-slate-500 to-indigo-600',
    description: '多主机目录结构浏览',
    entry: 'apps/filebrowser/index.html',
    // 目录清单走数据组，但磁盘视图还要读 RS 上的 ufs-nodes/ 遥测 → 只连接
    sync: 'connect',
  },
  {
    id: 'tower-defense',
    name: '塔防游戏',
    icon: Castle,
    accent: 'from-rose-500 to-purple-600',
    description: '导入地图 JSON 的塔防小游戏',
    entry: 'apps/tower-defense/index.html',
    sync: 'off',
  },
  {
    id: 'aquarium',
    name: '赛博鱼缸',
    icon: Fish,
    accent: 'from-cyan-500 to-blue-600',
    description: '全屏观赏 · 点击喂鱼 · 屏幕常亮',
    entry: 'apps/aquarium/index.html',
    sync: 'off',
  },
  {
    id: 'chat',
    name: '聊天',
    icon: MessagesSquare,
    accent: 'from-sky-500 to-indigo-600',
    description: '账号登录 / 访客进房 · 实时收发',
    entry: 'apps/chat/index.html',
    sync: 'off',
  },
  {
    id: 'fridge',
    name: '电子冰箱',
    icon: Refrigerator,
    accent: 'from-cyan-500 to-sky-600',
    description: '开门看库存 · 订单 JSON 导入 · 到期提醒',
    entry: 'apps/fridge/index.html',
    sync: 'off',
  },
  {
    id: 'life-log',
    name: '生活记录',
    icon: ClipboardList,
    accent: 'from-emerald-500 to-slate-700',
    description: '花费 / 价格 / 冰箱统一视图 · 导入与照片识别',
    entry: 'apps/life-log/index.html',
    // 只读各模块自己的独立库与数据组，不碰书签/配置主库
    sync: 'off',
  },
  {
    id: 'christmas-tree',
    name: '圣诞树',
    icon: TreePine,
    accent: 'from-green-500 to-emerald-700',
    description: '3D 圣诞树 · 飘雪彩灯 · 生成专属祝福链接',
    entry: 'apps/christmas-tree/index.html',
    sync: 'off',
  },
  {
    id: 'stocks',
    name: '关注股票',
    icon: TrendingUp,
    accent: 'from-rose-500 to-red-700',
    description: '自选行情表 / 涨跌图 · JSON 增量导入 · 数据组同步',
    entry: 'apps/stocks/index.html',
    // 自选清单走 appId=stocks 的数据组；行情直连公开接口，不碰主库
    sync: 'off',
  },
]

/** 根据全局 apps 配置判断应用是否可见（未配置时默认显示） */
export function isAppVisible(meta: AppMeta, apps?: Record<string, { hidden: boolean }>): boolean {
  return !(apps?.[meta.id]?.hidden)
}
