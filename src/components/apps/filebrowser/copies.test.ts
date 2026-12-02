// 副本读取侧一致性测试：与 zip-browser/web/copy-store.js 的输出逐字对齐。
// 期望值由 zip-browser 侧同一组输入算出，任何一边改算法这里都会红。

import { describe, expect, it } from 'vitest'
import {
  buildCopyIndex,
  buildRemoteTree,
  bundleKeyFor,
  copyBadgeOf,
  manifestDigest,
  normalizeHash,
  remoteUrlFor,
  statusText,
  volumeFileKey,
  type CopyRecord,
} from './copies'
import { ufsTagKey, type UfsNode } from './ufsTree'

const nodes: UfsNode[] = [
  { type: 'file', rel: 'a.jpg', name: 'a.jpg', size: 10, mtime: 1000 },
  { type: 'file', rel: 'b/c.txt', name: 'c.txt', size: 2, mtime: 5 },
  { type: 'dir', rel: 'b', name: 'b' },
]

function record(patch: Partial<CopyRecord> = {}): CopyRecord {
  return {
    id: 'cp_a',
    fileKey: 'vol:v1/Photos/a.jpg',
    contentHash: 'aa',
    targetId: 'D:\\Dav\\pub',
    remotePath: '2026/bundle-1/Photos/a.jpg',
    status: 'active',
    publishedAt: 1,
    ...patch,
  }
}

describe('fileKey / bundleKey', () => {
  it('卷源拼出卷内相对路径', () => {
    expect(volumeFileKey({ kind: 'volume', volumeId: 'v1', rel: 'Photos' }, 'a.jpg')).toBe('vol:v1/Photos/a.jpg')
    // bundle 根就是文件时不带尾斜杠
    expect(volumeFileKey({ kind: 'volume', volumeId: 'v1', rel: 'Photos/a.jpg' }, '')).toBe('vol:v1/Photos/a.jpg')
  })

  it('本机源带主机前缀，zip 源不参与发布', () => {
    expect(volumeFileKey({ kind: 'local', path: 'D:\\Pics' }, 'a.jpg')).toBe('local:pc:D:\\Pics/a.jpg')
    expect(volumeFileKey({ kind: 'zip', zipPath: 'x.zip', entry: 'a' }, 'a.jpg')).toBe('')
  })

  it('内容指纹与 zip-browser 同值', () => {
    expect(manifestDigest(nodes)).toBe('b007cdaaac0bcc8875f8cb70ea9de770a453f6a8')
    expect(bundleKeyFor('vol:v1/Photos', nodes)).toBe('vol_v1_Photos-r611kb-b007cdaa')
  })

  it('内容不变 → 同一 bundleKey；尺寸或时间变 → 新 bundleKey', () => {
    const key = bundleKeyFor('vol:v1/Photos', nodes)
    expect(bundleKeyFor('vol:v1/Photos', [...nodes])).toBe(key)
    const changed = nodes.map((n) => (n.rel === 'a.jpg' ? { ...n, size: 11 } : n))
    expect(bundleKeyFor('vol:v1/Photos', changed)).not.toBe(key)
  })

  it('标签 key 不受指纹影响', () => {
    expect(ufsTagKey('vol:v1/Photos')).toBe('vol_v1_Photos-r611kb')
  })
})

describe('索引与徽标', () => {
  it('同 id 取 publishedAt 新的那条', () => {
    const index = buildCopyIndex([record({ publishedAt: 5 }), record({ publishedAt: 9, status: 'skipped' })])
    expect(index.byId.size).toBe(1)
    expect(index.byFileKey.get('vol:v1/Photos/a.jpg')?.[0].status).toBe('skipped')
  })

  it('同文件多目标并列', () => {
    const index = buildCopyIndex([
      record({ id: 'cp_1' }),
      record({ id: 'cp_2', targetId: 'E:\\Bak', remotePath: '2026/other/a.jpg' }),
    ])
    expect(index.byFileKey.get('vol:v1/Photos/a.jpg')).toHaveLength(2)
  })

  it('徽标：active 显示条数，conflict 优先显示冲突', () => {
    expect(copyBadgeOf([])).toBeNull()
    expect(copyBadgeOf([record()])?.label).toBe('副本 1')
    expect(copyBadgeOf([record({ status: 'conflict' })])?.label).toBe('冲突')
    expect(statusText('active')).toBe('已发布')
  })

  it('hash 归一化去掉算法前缀', () => {
    expect(normalizeHash('sha256:ABCD')).toBe('abcd')
  })
})

describe('远端目录树与 URL', () => {
  it('按 remotePath 聚合出目录层级，空目录不存在', () => {
    const tree = buildRemoteTree([
      record({ id: 'cp_1' }),
      record({ id: 'cp_2', remotePath: '2026/bundle-1/Photos/sub/b.jpg' }),
      record({ id: 'cp_3', remotePath: '2026/bundle-1/readme.txt' }),
    ])
    const bundle = tree.dirs[0]
    expect(bundle.name).toBe('2026')
    const inner = bundle.dirs[0]
    expect(inner.name).toBe('bundle-1')
    expect(inner.files.map((r) => r.id)).toEqual(['cp_3'])
    const photos = inner.dirs[0]
    expect(photos.name).toBe('Photos')
    expect(photos.files.map((r) => r.id)).toEqual(['cp_1'])
    expect(photos.dirs[0].files.map((r) => r.id)).toEqual(['cp_2'])
  })

  it('URL 现拼，与 zip-browser 同规则', () => {
    expect(remoteUrlFor({ dir: 'D:\\Dav\\pub', url: 'https://dav.example.com/dav/user/' }, '2026/x/a.jpg')).toBe(
      'https://dav.example.com/dav/user/public/2026/x/a.jpg',
    )
    expect(remoteUrlFor({ dir: 'x' }, '2026/x/a.jpg')).toBe('')
  })
})
