import { useEffect } from 'react'
import type { ComponentType } from 'react'
import type { LucideIcon } from 'lucide-react'
import { ArrowLeft } from 'lucide-react'
import { versionDisplay, buildTimeDisplay } from '@/lib/version'
import { registerServiceWorker } from '@/lib/sw-register'
import UpdateToast from '@/components/UpdateToast'
import UpdateCheckButton from '@/components/UpdateCheckButton'
import SyncStatusChip from '@/components/apps/SyncStatusChip'
import type { AppSyncMode } from '@/components/apps/manifest'

interface AppHostProps {
  /** 应用名称 */
  name: string
  /** 一句话描述 */
  description: string
  /** 卡片渐变背景（tailwind from-/to- 类） */
  accent: string
  /** 图标（lucide 组件） */
  icon: LucideIcon
  /** 应用页面组件（由各自入口直接传入，主 bundle 不含此组件） */
  component: ComponentType
  /** 返回书签区 */
  onBack: () => void
  /** 配色主题：dark=深色底（默认），light=浅色底 */
  theme?: 'dark' | 'light'
  /**
   * RemoteStorage 同步模式（由各入口传 `meta.sync`，见 manifest.ts 的 AppSyncMode）：
   *  - off（缺省）：不建连接、不同步、不显示胶囊；
   *  - connect：只建立连接（供页面读 RS 文件），不跑主库同步、不显示胶囊；
   *  - full：连接 + 主库双向同步 + 进度胶囊。
   */
  sync?: AppSyncMode
}

/**
 * 内置应用的独立页面容器：顶部返回栏 + 应用页面主体。
 * 这是一个纯展示组件——页面组件由各应用入口（apps/<id>/entry.tsx）直接传入，
 * 从而保持主 bundle 不含任何应用代码。
 *
 * 所有独立应用页（apps/<id>/index.html，位于仓库两级深度）共用本容器，
 * 因此在这里统一做这几件「主页已有」的事：
 *  1. 注册根目录 Service Worker（路径 ../../sw.js，作用域覆盖全站）——离线可用 + 可检测新版本；
 *  2. 渲染 UpdateToast——与主页一致的「新版本可用 / 点击刷新」提示与重载；
 *  3. 按 `sync` 模式引导 RemoteStorage 连接/同步（见 AppSyncMode），只有 `full` 才渲染同步胶囊。
 *
 * 关键设计：**不同步的页面（off）一个 RS 请求都不发**；即便要连（connect）也不跑主库同步、
 * 不弹胶囊，因为应用页并不读写书签/配置主库。需要连的页面（如设备监控读 ufs-nodes/）在
 * 连接就绪后收到 RS_SYNCED_EVENT，据此刷新或落成「未连接」提示。
 */
export default function AppHost({ name, description, accent, icon: Icon, component: AppComp, onBack, theme = 'dark', sync = 'off' }: AppHostProps) {
  const light = theme === 'light'
  // 注册根 SW：../../sw.js 相对 apps/<id>/index.html 解析到根目录，作用域覆盖全站。
  // 幂等——若主页或其他应用页已注册同一 SW，浏览器返回同一 registration。
  useEffect(() => {
    registerServiceWorker('../../sw.js')
  }, [])

  // 独立应用页的 RemoteStorage 引导：只有声明了 connect / full 的页面才建连接。
  // 用动态 import 引入 app-host-sync：off 页面连同步代码都不会下载（该模块静态依赖
  // remotestorage-connection / remotestorage-sync / pouchdb，体积不小）。
  // 不阻塞渲染：应用主体已在下方立即挂载；只有 full 模式会写同步状态并由 SyncStatusChip 展示，
  // connect 模式到「连接就绪」即止（不跑主库同步、不显示胶囊）。
  useEffect(() => {
    if (sync === 'off') return
    let cancelled = false
    void import('@/lib/app-host-sync').then(({ bootstrapAppRemoteStorage }) => {
      if (cancelled) return
      void bootstrapAppRemoteStorage({ syncMainDb: sync === 'full', reportStatus: sync === 'full' })
    })
    return () => {
      cancelled = true
    }
  }, [sync])

  return (
    <div className={`w-full h-full flex flex-col ${light ? 'text-slate-800' : ''}`}>
      <div className={`flex items-center gap-3 px-4 py-3 border-b shrink-0 ${light ? 'border-slate-200 bg-white/70' : 'border-white/10'}`}>
        <button
          onClick={onBack}
          className={`w-9 h-9 rounded-lg flex items-center justify-center transition-all ${
            light ? 'text-slate-500 hover:text-slate-800 hover:bg-slate-200/70' : 'text-white/60 hover:text-white hover:bg-white/10'
          }`}
          title="返回书签"
        >
          <ArrowLeft className="w-5 h-5" />
        </button>
        <div className={`w-9 h-9 rounded-lg bg-gradient-to-br ${accent} flex items-center justify-center`}>
          <Icon className="w-5 h-5 text-white" />
        </div>
        <div>
          <h2 className={`font-medium leading-tight ${light ? 'text-slate-800' : 'text-white/90'}`}>{name}</h2>
          <p className={`text-xs ${light ? 'text-slate-500' : 'text-white/40'}`}>{description}</p>
        </div>
        {/* 每个独立应用页都有「强制检查更新」：站点根 version.json + SW 双通道，不依赖 sw.js 定时检查 */}
        <UpdateCheckButton className="ml-auto" theme={theme} />
      </div>
      <div className="flex-1 overflow-y-auto">
        <AppComp />
      </div>
      <div className={`text-center py-2 text-xs shrink-0 flex items-center justify-center gap-2 ${light ? 'text-slate-400' : 'text-white/20'}`}>
        <span>{versionDisplay}</span>
        <span>·</span>
        <span>{buildTimeDisplay}</span>
      </div>
      {/* 同步进度胶囊：只有 full 模式（真正跑主库同步）才挂载，off/connect 页面不留任何同步提示 */}
      {sync === 'full' && <SyncStatusChip />}
      {/* 与主页一致的版本更新提示（新版本可用 → 点击刷新 → SKIP_WAITING + 重载） */}
      <UpdateToast />
    </div>
  )
}
