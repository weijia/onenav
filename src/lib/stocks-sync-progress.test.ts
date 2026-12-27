/**
 * 后端级同步进度视图模型：只做「把事实翻译成人话」，不改事实。
 *
 * 最要紧的两条断言：
 *  - 上游没给进度时不许出现百分比/`N/M`；
 *  - 多后端同时同步时汇总取最靠后的那个，而不是平均值。
 */
import { describe, it, expect } from 'vitest'
import { buildSyncOverview } from './stocks-sync-progress'
import type { BackendSyncState } from 'zen-fs-config'
import { SyncPairState, type SyncPairStatus } from 'zen-fs-sync'

const be = (id: string, over: Record<string, unknown> = {}) => ({ id, type: 'remotestoragejs', ...over })

const pair = (over: Partial<SyncPairStatus> = {}): SyncPairStatus =>
  ({ pairId: 'p1', state: SyncPairState.Syncing, watching: true, paused: false, totalSyncs: 1, ...over }) as SyncPairStatus

const state = (over: Partial<BackendSyncState> = {}): BackendSyncState =>
  ({ backendId: 'b1', pairId: 'p1', ...over }) as BackendSyncState

describe('buildSyncOverview', () => {
  it('单后端 12/40：汇总行带百分比分母，行内 ratio 正确', () => {
    const o = buildSyncOverview({
      backends: [be('b1')],
      states: new Map([['b1', state({ syncProgress: { phase: 'apply', processed: 12, total: 40 } })]]),
      statuses: new Map([['p1', pair()]]),
    })
    expect(o.syncingCount).toBe(1)
    expect(o.headline).toBe('同步中 12/40 文件')
    expect(o.rows[0].state).toBe('syncing')
    expect(o.rows[0].ratio).toBeCloseTo(0.3, 5)
    expect(o.rows[0].progressText).toBe('12/40 文件')
  })

  it('多后端同时同步：报个数 + 取最靠后的进度（不是平均值）', () => {
    const o = buildSyncOverview({
      backends: [be('b1'), be('b2')],
      states: new Map([
        ['b1', state({ backendId: 'b1', pairId: 'p1', syncProgress: { phase: 'apply', processed: 3, total: 40 } })],
        ['b2', state({ backendId: 'b2', pairId: 'p2', syncProgress: { phase: 'apply', processed: 30, total: 40 } })],
      ]),
      statuses: new Map([
        ['p1', pair({ pairId: 'p1' })],
        ['p2', pair({ pairId: 'p2' })],
      ]),
    })
    expect(o.syncingCount).toBe(2)
    expect(o.headline).toBe('2 个后端同步中 · 最靠后 30/40 文件')
    // 平均值会是 16/40，这里必须看到 30/40
    expect(o.headline).not.toContain('16/40')
  })

  it('上游没给进度：只说同步中，不编数字', () => {
    const o = buildSyncOverview({
      backends: [be('b1')],
      states: new Map([['b1', state()]]),
      statuses: new Map([['p1', pair()]]),
    })
    expect(o.headline).toBe('同步中（上游未给进度）')
    expect(o.rows[0].progressText).toBe('')
    expect(o.rows[0].ratio).toBeNull()
    expect(o.headline).not.toMatch(/\d+\/\d+/)
  })

  it('detect 阶段（无 total）：只报已处理数，ratio 为 null', () => {
    const o = buildSyncOverview({
      backends: [be('b1')],
      states: new Map([['b1', state({ syncProgress: { phase: 'detect', processed: 3 } })]]),
      statuses: new Map([['p1', pair()]]),
    })
    expect(o.rows[0].progressText).toBe('已处理 3')
    expect(o.rows[0].ratio).toBeNull()
    expect(o.headline).toBe('同步中 已处理 3')
  })

  it('收尾（hook）阶段保留数字，不回退成 0', () => {
    const o = buildSyncOverview({
      backends: [be('b1')],
      states: new Map([['b1', state({ syncProgress: { phase: 'hook', processed: 40, total: 40 } })]]),
      statuses: new Map([['p1', pair()]]),
    })
    expect(o.rows[0].progressText).toBe('40/40 文件')
    expect(o.rows[0].ratio).toBe(1)
  })

  it('空闲时不给进度字样', () => {
    const o = buildSyncOverview({
      backends: [be('b1')],
      states: new Map([['b1', state({ pairId: 'p1' })]]),
      statuses: new Map([['p1', pair({ state: SyncPairState.Watching })]]),
    })
    expect(o.syncingCount).toBe(0)
    expect(o.headline).toBe('空闲（没有后端在同步）')
    expect(o.rows[0].state).toBe('idle')
    expect(o.rows[0].progressText).toBe('')
  })

  it('本机暂停的后端标出来，不算在同步中', () => {
    const o = buildSyncOverview({
      backends: [be('b1', { paused: true })],
      states: new Map([['b1', state({ pairId: 'p1' })]]),
      statuses: new Map([['p1', pair({ state: SyncPairState.Paused, paused: true })]]),
    })
    expect(o.rows[0].state).toBe('paused')
    expect(o.rows[0].note).toBe('已暂停（本机）')
    expect(o.syncingCount).toBe(0)
  })

  it('描述符在但没建起同步对：明确说「未建立同步对」', () => {
    const o = buildSyncOverview({
      backends: [be('b1')],
      states: new Map([['b1', state({ pairId: undefined })]]),
      statuses: new Map(),
    })
    expect(o.rows[0].state).toBe('unpaired')
    expect(o.rows[0].note).toBe('未建立同步对')
  })

  it('名字：描述优先，其次 类型 · id 前缀（长 id 截断）', () => {
    const o = buildSyncOverview({
      backends: [
        be('abcdef0123456789', { description: '我的坚果云' }),
        be('abcdef0123456789', { type: 'gitee' }),
      ],
      states: new Map(),
      statuses: new Map(),
    })
    expect(o.rows[0].name).toBe('我的坚果云')
    expect(o.rows[1].name).toBe('gitee · abcdef01…')
  })

  it('没有后端时汇总行说清"没有可同步的后端"', () => {
    expect(buildSyncOverview({ backends: [] }).headline).toBe('没有可同步的后端')
  })

  // zen-fs-config ≥ 0.14：addBackend 立刻返回，首轮同步在后台跑 —— 这段窗口
  // 必须显示成「在同步」，而不是「空闲」。
  it('首轮同步 pending（pair 还没切到 syncing）：算在同步中，不报数字', () => {
    const o = buildSyncOverview({
      backends: [be('b1')],
      states: new Map([['b1', state({ firstSync: { state: 'pending', startedAt: Date.now() } } as never)]]),
      statuses: new Map([['p1', pair({ state: SyncPairState.Watching })]]),
    })
    expect(o.rows[0].state).toBe('syncing')
    expect(o.syncingCount).toBe(1)
    expect(o.rows[0].progressText).toBe('')
    expect(o.headline).not.toMatch(/\d+\/\d+/)
  })

  it('首轮同步失败：行内注明原因，但不冒充「未建立同步对」', () => {
    const o = buildSyncOverview({
      backends: [be('b1')],
      states: new Map([['b1', state({
        firstSync: { state: 'error', startedAt: Date.now(), message: '远端拒绝读取' },
      } as never)]]),
      statuses: new Map([['p1', pair({ state: SyncPairState.Watching })]]),
    })
    expect(o.rows[0].state).not.toBe('unpaired')
    expect(o.rows[0].note).toBe('首轮同步失败：远端拒绝读取')
  })
})
