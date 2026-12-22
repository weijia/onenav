// 应用清单的同步模式约束：防止以后新增应用时漏标或误开主库同步。
//
// 背景：应用页（AppHost）默认 `sync: 'off'`，一个 RS 请求都不发；只有确实要读 RemoteStorage
// 文件的页面（设备监控、文件浏览器读 ufs-nodes/ 遥测）才标 `connect`（只连接、不跑主库同步、不弹胶囊）；
// `full`（连接 + 主库双向同步 + 进度胶囊）只留给真正读写书签/配置主库的页面——目前没有应用需要。

import { describe, it, expect } from 'vitest'
import { APP_MANIFEST, type AppSyncMode } from './manifest'

const VALID: AppSyncMode[] = ['off', 'connect', 'full']

describe('APP_MANIFEST 的 sync 声明', () => {
  it('每项都显式声明 sync，且取值合法', () => {
    for (const m of APP_MANIFEST) {
      expect(m.sync, `应用 ${m.id} 未声明 sync`).toBeTruthy()
      expect(VALID).toContain(m.sync)
    }
  })

  it('只有读 RemoteStorage 文件的页面不是 off（当前：设备监控、文件浏览器）', () => {
    const nonOff = APP_MANIFEST.filter((m) => m.sync !== 'off').map((m) => m.id).sort()
    expect(nonOff).toEqual(['filebrowser', 'hostmonitor'])
  })

  it('没有应用需要 full：应用页都不读写书签/配置主库', () => {
    const full = APP_MANIFEST.filter((m) => m.sync === 'full').map((m) => m.id)
    expect(full).toEqual([])
  })

  it('应用 id 唯一', () => {
    const ids = APP_MANIFEST.map((m) => m.id)
    expect(new Set(ids).size).toBe(ids.length)
  })
})
