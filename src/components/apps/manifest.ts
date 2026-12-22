import type { LucideIcon } from 'lucide-react'
import { CalendarDays, Castle, Compass, Fish, Flag, FolderTree, MessagesSquare, NotebookPen, Refrigerator, Server, TreePine, UtensilsCrossed, Wallet } from 'lucide-react'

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
}

/**
 * 内置应用清单。新增小应用时：
 *   1) 在此追加一项（仅元数据）；
 *   2) 在 apps/<id>/ 下放置 index.html + entry.tsx（entry 引入其页面组件）；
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
  },
  {
    id: 'bookkeeping',
    name: '记账',
    icon: Wallet,
    accent: 'from-emerald-500 to-teal-600',
    description: '日常收支记账',
    entry: 'apps/bookkeeping/index.html',
  },
  {
    id: 'dish-order',
    name: '点菜助手',
    icon: UtensilsCrossed,
    accent: 'from-amber-500 to-orange-600',
    description: '点菜记录与价格导入',
    entry: 'apps/dish-order/index.html',
  },
  {
    id: 'golf',
    name: '高尔夫球场地图',
    icon: Flag,
    accent: 'from-green-500 to-emerald-600',
    description: '球场地图与码数标注',
    entry: 'apps/golf/index.html',
  },
  {
    id: 'golf-nav',
    name: '球场避障导航',
    icon: Compass,
    accent: 'from-emerald-500 to-teal-700',
    description: '场内找路与击球决策',
    entry: 'apps/golf-nav/index.html',
  },
  {
    id: 'hostmonitor',
    name: '设备监控',
    icon: Server,
    accent: 'from-cyan-500 to-blue-600',
    description: '主机与磁盘状态监控',
    entry: 'apps/hostmonitor/index.html',
  },
  {
    id: 'note-editor',
    name: '笔记编辑器',
    icon: NotebookPen,
    accent: 'from-indigo-500 to-blue-600',
    description: 'Git/Gitee 多文档库笔记',
    entry: 'apps/note-editor/index.html',
  },
  {
    id: 'filebrowser',
    name: '文件浏览器',
    icon: FolderTree,
    accent: 'from-slate-500 to-indigo-600',
    description: '多主机目录结构浏览',
    entry: 'apps/filebrowser/index.html',
  },
  {
    id: 'tower-defense',
    name: '塔防游戏',
    icon: Castle,
    accent: 'from-rose-500 to-purple-600',
    description: '导入地图 JSON 的塔防小游戏',
    entry: 'apps/tower-defense/index.html',
  },
  {
    id: 'aquarium',
    name: '赛博鱼缸',
    icon: Fish,
    accent: 'from-cyan-500 to-blue-600',
    description: '全屏观赏 · 点击喂鱼 · 屏幕常亮',
    entry: 'apps/aquarium/index.html',
  },
  {
    id: 'chat',
    name: '聊天',
    icon: MessagesSquare,
    accent: 'from-sky-500 to-indigo-600',
    description: '账号登录 / 访客进房 · 实时收发',
    entry: 'apps/chat/index.html',
  },
  {
    id: 'fridge',
    name: '电子冰箱',
    icon: Refrigerator,
    accent: 'from-cyan-500 to-sky-600',
    description: '开门看库存 · 订单 JSON 导入 · 到期提醒',
    entry: 'apps/fridge/index.html',
  },
  {
    id: 'christmas-tree',
    name: '圣诞树',
    icon: TreePine,
    accent: 'from-green-500 to-emerald-700',
    description: '3D 圣诞树 · 飘雪彩灯 · 生成专属祝福链接',
    entry: 'apps/christmas-tree/index.html',
  },
]

/** 根据全局 apps 配置判断应用是否可见（未配置时默认显示） */
export function isAppVisible(meta: AppMeta, apps?: Record<string, { hidden: boolean }>): boolean {
  return !(apps?.[meta.id]?.hidden)
}
