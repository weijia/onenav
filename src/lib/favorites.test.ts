// 收藏源历史月份清理的回归测试。
// 用内存版 FavoritesFs 覆盖四步校验、幂等、档位、以及 RemoteStorage 适配器
// 「readdir 只返回名字、月份目录下的 archive 被猜成文件」这种形态。
import { describe, it, expect } from 'vitest'
import { cleanupArchivedFavoritesGeneric } from './favorites'
import type { FavoritesFs } from './favorites'

const ROOT = 'app_data/favorites'
/** 固定「当前时间」为 2026-12-10，让月份计算可复现 */
const NOW = new Date(Date.UTC(2026, 11, 10))

function parentOf(path: string): string {
  const i = path.lastIndexOf('/')
  return i < 0 ? '' : path.slice(0, i)
}

function baseName(path: string): string {
  const i = path.lastIndexOf('/')
  return i < 0 ? path : path.slice(i + 1)
}

function monthDir(ym: string): string {
  return `${ROOT}/${ym.slice(0, 4)}/${ym}`
}

/** 内存文件系统；rsStyle=true 时模拟 zen-fs-remotestoragejs：readdir 只有名字 */
class MemFs implements FavoritesFs {
  files = new Map<string, string>()
  dirs = new Set<string>()
  rsStyle = false
  /** 移动时把该月快照改成空数组，用于覆盖「清理后复核不一致」分支 */
  corruptSnapshotOnMove = false
  moves: Array<{ from: string; to: string }> = []

  readFile(path: string): Promise<string> {
    const v = this.files.get(path)
    if (v === undefined) return Promise.reject(new Error(`ENOENT ${path}`))
    return Promise.resolve(v)
  }

  writeFile(path: string, content: string): Promise<void> {
    this.files.set(path, content)
    this.ensureDir(parentOf(path))
    return Promise.resolve()
  }

  listDir(path: string): Promise<Array<{ name: string; isDir: boolean }>> {
    const out: Array<{ name: string; isDir: boolean }> = []
    for (const d of this.dirs) {
      if (d !== path && parentOf(d) === path) {
        out.push({ name: baseName(d), isDir: this.rsStyle ? this.rsDirGuess(path, baseName(d)) : true })
      }
    }
    for (const f of this.files.keys()) {
      if (parentOf(f) === path) out.push({ name: baseName(f), isDir: false })
    }
    return Promise.resolve(out)
  }

  exists(path: string): Promise<boolean> {
    return Promise.resolve(this.files.has(path) || this.dirs.has(path))
  }

  ensureDir(path: string): Promise<void> {
    let p = path
    while (p) {
      this.dirs.add(p)
      const next = parentOf(p)
      if (!next || next === p) break
      p = next
    }
    return Promise.resolve()
  }

  moveFile(from: string, to: string): Promise<void> {
    const content = this.files.get(from)
    if (content === undefined) return Promise.reject(new Error(`ENOENT ${from}`))
    this.moves.push({ from, to })
    this.files.set(to, content)
    this.files.delete(from)
    this.ensureDir(parentOf(to))
    if (this.corruptSnapshotOnMove) {
      const dir = parentOf(from)
      const snapshot = `${dir}/archive-${baseName(dir)}.json`
      if (this.files.has(snapshot)) this.files.set(snapshot, '[]')
    }
    return Promise.resolve()
  }

  removeFile(path: string): Promise<void> {
    if (!this.files.delete(path)) return Promise.reject(new Error(`ENOENT ${path}`))
    return Promise.resolve()
  }

  /** 与 onenav toEntries 同款启发式：只有「年份 / 月份」两层能认出是目录 */
  private rsDirGuess(parentPath: string, name: string): boolean {
    const isRoot = parentPath === ROOT
    const isYearDir = /^app_data\/favorites\/\d{4}$/.test(parentPath)
    return (isRoot && /^\d{4}$/.test(name)) || (isYearDir && /^\d{4}-\d{2}$/.test(name))
  }
}

/** 造一个「已归档」月份：每条 URL 一个 bm 文件 + 一份完整快照 */
function seedMonth(fs: MemFs, ym: string, urls: string[]) {
  const dir = monthDir(ym)
  fs.ensureDir(dir)
  urls.forEach((u, i) => {
    fs.files.set(`${dir}/bm_${i}.json`, JSON.stringify({ url: u, title: u }))
  })
  fs.files.set(
    `${dir}/archive-${ym}.json`,
    JSON.stringify(urls.map((u) => ({ url: u, title: u })), null, 2),
  )
}

function bmFilesOf(fs: MemFs, ym: string): string[] {
  const dir = monthDir(ym)
  return [...fs.files.keys()]
    .filter((p) => parentOf(p) === dir && /bm_.*\.json$/.test(baseName(p)))
    .sort()
}

function archivedFilesOf(fs: MemFs, ym: string): string[] {
  const dir = `${monthDir(ym)}/archive`
  return [...fs.files.keys()]
    .filter((p) => parentOf(p) === dir)
    .sort()
}

const urls = ['https://a.com', 'https://b.com', 'https://c.com']
const known = new Set(urls)

describe('cleanupArchivedFavoritesGeneric', () => {
  it('move：把历史月份 bm_*.json 移到 archive/ 子目录，快照原地保留', async () => {
    const fs = new MemFs()
    seedMonth(fs, '2026-10', urls)

    const res = await cleanupArchivedFavoritesGeneric(fs, {
      mode: 'move',
      keepMonths: 1,
      knownUrls: known,
      now: NOW,
    })

    expect(res.errors).toEqual([])
    expect(res.moved).toBe(3)
    expect(bmFilesOf(fs, '2026-10')).toEqual([])
    expect(archivedFilesOf(fs, '2026-10')).toHaveLength(3)
    // 快照必须留在月份目录里
    expect(fs.files.has(`${monthDir('2026-10')}/archive-2026-10.json`)).toBe(true)
    expect(fs.moves.every((m) => m.to.startsWith(`${monthDir('2026-10')}/archive/`))).toBe(true)
  })

  it('幂等：重复执行不会重复移动、不报错', async () => {
    const fs = new MemFs()
    seedMonth(fs, '2026-10', urls)
    const options = { mode: 'move' as const, keepMonths: 1, knownUrls: known, now: NOW }

    await cleanupArchivedFavoritesGeneric(fs, options)
    const second = await cleanupArchivedFavoritesGeneric(fs, options)

    expect(second.errors).toEqual([])
    expect(second.moved).toBe(0)
    expect(archivedFilesOf(fs, '2026-10')).toHaveLength(3)
  })

  it('RS 形态（archive 被 toEntries 猜成文件）下仍只移动一次', async () => {
    const fs = new MemFs()
    fs.rsStyle = true
    seedMonth(fs, '2026-10', urls)
    const options = { mode: 'move' as const, keepMonths: 1, knownUrls: known, now: NOW }

    const first = await cleanupArchivedFavoritesGeneric(fs, options)
    const second = await cleanupArchivedFavoritesGeneric(fs, options)

    expect(first.moved).toBe(3)
    expect(second.moved).toBe(0)
    expect(second.errors).toEqual([])
    expect(archivedFilesOf(fs, '2026-10')).toHaveLength(3)
  })

  it('当月与上月不动（keepMonths = 1）', async () => {
    const fs = new MemFs()
    seedMonth(fs, '2026-12', ['https://now.com'])
    seedMonth(fs, '2026-11', ['https://last.com'])

    const res = await cleanupArchivedFavoritesGeneric(fs, {
      mode: 'move',
      keepMonths: 1,
      knownUrls: new Set(['https://now.com', 'https://last.com']),
      now: NOW,
    })

    expect(res.moved).toBe(0)
    expect(res.errors).toEqual([])
    expect(bmFilesOf(fs, '2026-12')).toHaveLength(1)
    expect(bmFilesOf(fs, '2026-11')).toHaveLength(1)
  })

  it('keepMonths = 0 时上月也清理', async () => {
    const fs = new MemFs()
    seedMonth(fs, '2026-11', ['https://last.com'])

    const res = await cleanupArchivedFavoritesGeneric(fs, {
      mode: 'move',
      keepMonths: 0,
      knownUrls: new Set(['https://last.com']),
      now: NOW,
    })

    expect(res.moved).toBe(1)
    expect(bmFilesOf(fs, '2026-11')).toEqual([])
  })

  it('快照缺失 → 整月跳过，文件不动', async () => {
    const fs = new MemFs()
    const dir = monthDir('2026-10')
    fs.ensureDir(dir)
    fs.files.set(`${dir}/bm_0.json`, JSON.stringify({ url: 'https://a.com' }))

    const res = await cleanupArchivedFavoritesGeneric(fs, {
      mode: 'move',
      keepMonths: 1,
      knownUrls: new Set(['https://a.com']),
      now: NOW,
    })

    expect(res.moved).toBe(0)
    expect(res.skipped.join()).toContain('快照缺失')
    expect(bmFilesOf(fs, '2026-10')).toHaveLength(1)
  })

  it('快照条目数不足 → 整月跳过', async () => {
    const fs = new MemFs()
    seedMonth(fs, '2026-10', ['https://a.com', 'https://b.com'])
    const dir = monthDir('2026-10')
    fs.files.set(`${dir}/archive-2026-10.json`, JSON.stringify([{ url: 'https://a.com' }]))

    const res = await cleanupArchivedFavoritesGeneric(fs, {
      mode: 'move',
      keepMonths: 1,
      knownUrls: new Set(['https://a.com', 'https://b.com']),
      now: NOW,
    })

    expect(res.moved).toBe(0)
    expect(res.skipped.join()).toContain('快照条目不足')
    expect(bmFilesOf(fs, '2026-10')).toHaveLength(2)
  })

  it('快照缺少 bm 里的 URL → 整月跳过（否则移走就再也读不回来）', async () => {
    const fs = new MemFs()
    seedMonth(fs, '2026-10', ['https://a.com', 'https://b.com'])
    const dir = monthDir('2026-10')
    fs.files.set(
      `${dir}/archive-2026-10.json`,
      JSON.stringify([{ url: 'https://a.com' }, { url: 'https://other.com' }]),
    )

    const res = await cleanupArchivedFavoritesGeneric(fs, {
      mode: 'move',
      keepMonths: 1,
      knownUrls: new Set(['https://a.com', 'https://b.com', 'https://other.com']),
      now: NOW,
    })

    expect(res.moved).toBe(0)
    expect(res.skipped.join()).toContain('快照缺少')
    expect(bmFilesOf(fs, '2026-10')).toHaveLength(2)
  })

  it('本机书签库缺少快照里的 URL → 整月跳过', async () => {
    const fs = new MemFs()
    seedMonth(fs, '2026-10', urls)

    const res = await cleanupArchivedFavoritesGeneric(fs, {
      mode: 'move',
      keepMonths: 1,
      knownUrls: new Set(['https://a.com']),
      now: NOW,
    })

    expect(res.moved).toBe(0)
    expect(res.skipped.join()).toContain('本机书签库缺少')
    expect(bmFilesOf(fs, '2026-10')).toHaveLength(3)
  })

  it('某个 bm_*.json 解析失败 → 整月跳过', async () => {
    const fs = new MemFs()
    seedMonth(fs, '2026-10', urls)
    fs.files.set(`${monthDir('2026-10')}/bm_1.json`, '{不是 JSON')

    const res = await cleanupArchivedFavoritesGeneric(fs, {
      mode: 'move',
      keepMonths: 1,
      knownUrls: known,
      now: NOW,
    })

    expect(res.moved).toBe(0)
    expect(res.skipped.join()).toContain('解析失败')
    expect(bmFilesOf(fs, '2026-10')).toHaveLength(3)
  })

  it('mode = off：完全不处理', async () => {
    const fs = new MemFs()
    seedMonth(fs, '2026-10', urls)

    const res = await cleanupArchivedFavoritesGeneric(fs, {
      mode: 'off',
      keepMonths: 1,
      knownUrls: known,
      now: NOW,
    })

    expect(res).toEqual({ moved: 0, removed: 0, skipped: [], errors: [] })
    expect(bmFilesOf(fs, '2026-10')).toHaveLength(3)
    expect(fs.moves).toEqual([])
  })

  it('delete 档位：删除 bm_*.json，快照保留', async () => {
    const fs = new MemFs()
    seedMonth(fs, '2026-10', urls)

    const res = await cleanupArchivedFavoritesGeneric(fs, {
      mode: 'delete',
      keepMonths: 1,
      knownUrls: known,
      now: NOW,
    })

    expect(res.errors).toEqual([])
    expect(res.removed).toBe(3)
    expect(bmFilesOf(fs, '2026-10')).toEqual([])
    expect(fs.files.has(`${monthDir('2026-10')}/archive-2026-10.json`)).toBe(true)
  })

  it('移动后复核不一致 → 记错误并停止后续月份', async () => {
    const fs = new MemFs()
    fs.corruptSnapshotOnMove = true
    seedMonth(fs, '2026-09', ['https://a.com'])
    seedMonth(fs, '2026-10', ['https://b.com'])

    const res = await cleanupArchivedFavoritesGeneric(fs, {
      mode: 'move',
      keepMonths: 1,
      knownUrls: new Set(['https://a.com', 'https://b.com']),
      now: NOW,
    })

    expect(res.errors.length).toBeGreaterThan(0)
    expect(res.errors[0].ym).toBe('2026-09')
    // 复核失败后不再处理更晚的月份
    expect(bmFilesOf(fs, '2026-10')).toHaveLength(1)
  })

  it('收藏源不支持移动（缺 moveFile）→ 记错误且不处理任何月份', async () => {
    const bare: FavoritesFs = {
      readFile: () => Promise.reject(new Error('nope')),
      writeFile: () => Promise.resolve(),
      listDir: () => Promise.resolve([]),
      exists: () => Promise.resolve(false),
    }

    const res = await cleanupArchivedFavoritesGeneric(bare, { mode: 'move', now: NOW })

    expect(res.errors).toHaveLength(1)
    expect(res.errors[0].message).toContain('moveFile')
  })
})