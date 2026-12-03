// 副本读取层（浏览器侧）：读与 zip-browser 同一套 `/copies/` 事实。
//
//   /copies/<targetKey>/<年>/copies-<stamp>.json
//     { v:1, kind:'copy-batch', at, runId, host, targetId, records:[ CopyRecord, ... ] }
//
// 读法：枚举目标目录 → 跨年枚举 → 片名升序 → 重放，按 id 去重。
// 这里只读，不写：副本由 zip-browser 发布时写入，oneNAV 只用来在文件行上标徽标。
//
// 与 zip-browser/web/copy-store.js 的字段口径逐字对齐：
//   fileKey = vol:<volumeId>/<source.rel>/<node.rel>；remotePath = <年>/<bundleKey>/<rel>
//   URL 不入库，显示时按网盘登记（/drive-registry.json）现拼。

import { getDirStructGroup } from '@/lib/dir-struct-group'
import { isRemoteStorageAuthError } from '@/lib/remotestorage-connection'
import { RsAuthError, RsNotConnectedError } from './fetch'
import { normalizeRel, ufsTagKey, type UfsNode, type UfsSource } from './ufsTree'
import { safeKey } from './sharded-tags'

export const COPIES_ROOT = '/copies'
export const DRIVE_REGISTRY = '/drive-registry.json'

export type CopyStatus = 'active' | 'skipped' | 'conflict' | 'missing' | 'deleted' | 'failed'

export interface CopyRecord {
  v?: number
  kind?: string
  id: string
  fileKey: string
  contentHash: string
  size?: number
  targetId: string
  targetKind?: string
  remoteDir?: string
  remoteName?: string
  remotePath: string
  runId?: string
  publishedAt?: number
  status?: CopyStatus
  verifiedAt?: number
  /** 定位方式：'share'=有分享页；缺省=按网盘登记现拼 */
  locator?: string
  /** 发布端写入的分享信息（蓝奏等）：有 url 就能直接点开 */
  share?: { url?: string; code?: string; note?: string } | null
}

/** 网盘登记里显示 URL / 账号 / 配额需要的字段（只读） */
export interface DriveTarget {
  dir: string
  /** 稳定身份 `<backend>:<label>`；dir 是序号会漂，解析时两个键都试 */
  id?: string
  name?: string
  url?: string
  remotePath?: string
  backend?: string
  /** 账号标识（邮箱 / 手机号 / 网盘昵称） */
  label?: string
  username?: string
  upQuota?: string | null
  downQuota?: string | null
  upRemaining?: string | null
  downRemaining?: string | null
  visible?: boolean
}

interface GroupPromisesFs {
  readFile(path: string, encoding?: string): Promise<any>
  readdir(path: string, options?: any): Promise<any[]>
  stat?(path: string): Promise<any>
}

function getFs(): GroupPromisesFs {
  const group = getDirStructGroup()
  const p = (group as any)?.fs?.promises as GroupPromisesFs | undefined
  if (!p) throw new RsNotConnectedError()
  return p
}

function isMissing(err: unknown): boolean {
  const e = err as any
  return e?.code === 'ENOENT' || /ENOENT|no such file|not exist|不存在/i.test(String(e?.message || e))
}

async function readText(fs: GroupPromisesFs, path: string): Promise<string> {
  const data = await fs.readFile(path, 'utf-8')
  if (typeof data === 'string') return data
  if (data && typeof data.text === 'function') return await data.text()
  if (data instanceof ArrayBuffer) return new TextDecoder('utf-8').decode(new Uint8Array(data))
  if (ArrayBuffer.isView(data)) return new TextDecoder('utf-8').decode(data as any)
  return String(data ?? '')
}

async function listNames(fs: GroupPromisesFs, dir: string): Promise<string[]> {
  let entries: any[] = []
  for (const d of [dir, `${dir}/`]) {
    try {
      const list = await fs.readdir(d)
      if (list.length > 0) {
        entries = list
        break
      }
    } catch (e) {
      if (isMissing(e)) continue
      throw e
    }
  }
  return entries
    .map((e) => (typeof e === 'string' ? e : String((e as any)?.name ?? e)))
    .map((name) => name.replace(/^\.\//, ''))
}

interface DirEntry {
  name: string
  /** true=目录、false=文件、null=后端没给出类型（退回用 stat 判定） */
  isDir: boolean | null
}

/**
 * 列目录并带回类型。类型很重要：对「其实是文件」的路径调用 readdir，
 * zenfs 会把文件内容当成目录表去解码，于是抛出
 * `Cannot convert <内容里的字符串> to a BigInt` —— 这是读法的问题，不是数据坏了。
 */
async function listEntries(fs: GroupPromisesFs, dir: string): Promise<DirEntry[]> {
  let raw: any[] = []
  for (const d of [dir, `${dir}/`]) {
    try {
      const list = await fs.readdir(d, { withFileTypes: true })
      if (list.length > 0 || d === dir) {
        raw = list
        if (list.length > 0) break
      }
    } catch (e) {
      if (isMissing(e)) continue
      throw e
    }
  }
  return raw.map((e: any) => {
    const name = String(typeof e === 'string' ? e : (e?.name ?? e)).replace(/^\.\//, '')
    const isDir = typeof e?.isDirectory === 'function' ? !!e.isDirectory() : null
    return { name, isDir }
  })
}

/** 路径是否存在、是目录还是文件；拿不到类型返回 undefined。 */
async function statKind(fs: GroupPromisesFs, path: string): Promise<'dir' | 'file' | undefined> {
  if (typeof fs.stat !== 'function') return undefined
  try {
    const st = await fs.stat(path)
    if (typeof st?.isDirectory === 'function') return st.isDirectory() ? 'dir' : 'file'
    if (typeof st?.isFile === 'function') return st.isFile() ? 'file' : 'dir'
    return undefined
  } catch {
    return undefined
  }
}

/** contentHash 统一成裸小写十六进制（与 zip-browser 一致） */
export function normalizeHash(value: unknown): string {
  return String(value ?? '')
    .trim()
    .replace(/^sha256:/i, '')
    .toLowerCase()
}

/**
 * UFS bundle 源 + 节点 rel → fileKey，与 zip-browser volumeFileKey 同公式。
 * zip 源不参与发布，返回空串。
 */
export function volumeFileKey(source: UfsSource | undefined | null, nodeRel: string): string {
  const kind = String(source?.kind || '')
  const rel = normalizeRel(nodeRel)
  if (kind === 'volume') {
    const volumeId = String(source?.volumeId || '')
    if (!volumeId) return ''
    const base = normalizeRel(source?.rel)
    return `vol:${volumeId}/${base ? `${base}/` : ''}${rel}`.replace(/\/+$/, '')
  }
  if (kind === 'local' && source?.path) {
    const base = String(source.path).replace(/[\\/]+$/, '')
    return `local:pc:${base}${rel ? `/${rel}` : ''}`
  }
  return ''
}

/** 紧凑 SHA-1（浏览器可用，无依赖），用于 bundle 内容指纹 */
export function sha1Hex(value: string): string {
  const bytes = new TextEncoder().encode(String(value ?? ''))
  const total = (((bytes.length + 8) >> 6) + 1) * 64
  const buffer = new Uint8Array(total)
  buffer.set(bytes)
  buffer[bytes.length] = 0x80
  const view = new DataView(buffer.buffer)
  const bits = bytes.length * 8
  view.setUint32(total - 8, Math.floor(bits / 0x100000000))
  view.setUint32(total - 4, bits >>> 0)

  let h0 = 0x67452301
  let h1 = 0xefcdab89
  let h2 = 0x98badcfe
  let h3 = 0x10325476
  let h4 = 0xc3d2e1f0
  const rotl = (x: number, n: number) => ((x << n) | (x >>> (32 - n))) >>> 0
  const w = new Uint32Array(80)

  for (let offset = 0; offset < total; offset += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(offset + i * 4)
    for (let i = 16; i < 80; i += 1) w[i] = rotl(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1)
    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4
    for (let i = 0; i < 80; i += 1) {
      let f: number
      let k: number
      if (i < 20) {
        f = (b & c) | (~b & d)
        k = 0x5a827999
      } else if (i < 40) {
        f = b ^ c ^ d
        k = 0x6ed9eba1
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d)
        k = 0x8f1bbcdc
      } else {
        f = b ^ c ^ d
        k = 0xca62c1d6
      }
      const next = (rotl(a, 5) + f + e + k + w[i]) >>> 0
      e = d
      d = c
      c = rotl(b, 30)
      b = a
      a = next
    }
    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
  }
  return [h0, h1, h2, h3, h4].map((v) => v.toString(16).padStart(8, '0')).join('')
}

/** bundle 内容指纹：按 rel 排序后对 rel\0size\0mtime 求 SHA-1（与 zip-browser 同算法） */
export function manifestDigest(nodes: UfsNode[] = []): string {
  const rows = (Array.isArray(nodes) ? nodes : [])
    .filter((node) => node && node.type === 'file')
    .map((node) => `${normalizeRel(node.rel)}\u0000${Number(node.size) || 0}\u0000${Number(node.mtime) || 0}`)
    .sort()
  return sha1Hex(rows.join('\n'))
}

/** 发布用 bundleKey：标签 key + 内容指纹前 8 位；内容变了就是新 bundleKey */
export function bundleKeyFor(bundleId: string, nodes: UfsNode[]): string {
  return `${ufsTagKey(bundleId)}-${manifestDigest(nodes).slice(0, 8)}`
}

export interface CopyIndex {
  byId: Map<string, CopyRecord>
  byFileKey: Map<string, CopyRecord[]>
  byRemote: Map<string, CopyRecord>
}

export function buildCopyIndex(records: CopyRecord[] = []): CopyIndex {
  const byId = new Map<string, CopyRecord>()
  for (const record of records) {
    if (!record?.id) continue
    const previous = byId.get(record.id)
    if (previous && Number(previous.publishedAt) > Number(record.publishedAt)) continue
    byId.set(record.id, record)
  }
  const byFileKey = new Map<string, CopyRecord[]>()
  const byRemote = new Map<string, CopyRecord>()
  for (const record of byId.values()) {
    const list = byFileKey.get(record.fileKey) || []
    list.push(record)
    byFileKey.set(record.fileKey, list)
    byRemote.set(`${record.targetId}\u0000${record.remotePath}`, record)
  }
  return { byId, byFileKey, byRemote }
}

/** 列出 /copies 下的目标目录名（= safeKey(targetId)）；只取目录，文件不算目标 */
export async function listCopyTargets(): Promise<string[]> {
  const entries = await listCopyTargetEntries()
  return entries.filter((e) => e.isDir !== false).map((e) => e.name)
}

/** 列出 /copies 一级项及其类型（给诊断用：能看出某个名字其实是文件） */
export async function listCopyTargetEntries(): Promise<DirEntry[]> {
  let fs: GroupPromisesFs
  try {
    fs = getFs()
  } catch (e) {
    if (isRemoteStorageAuthError(e)) throw new RsAuthError('读取副本权限不足')
    throw e
  }
  try {
    const entries = await listEntries(fs, COPIES_ROOT)
    return entries.filter((entry) => !entry.name.startsWith('.'))
  } catch (e) {
    if (isRemoteStorageAuthError(e)) throw new RsAuthError('读取副本权限不足')
    if (isMissing(e)) return []
    throw pathError(COPIES_ROOT, e)
  }
}

/** 给错误补上「在哪个路径上失败」，便于定位是哪个目录/文件的项表坏了。 */
function pathError(path: string, e: unknown): Error {
  const err = e instanceof Error ? e : new Error(String(e))
  const wrapped = new Error(`读取 ${path} 失败：${err.message}`)
  ;(wrapped as any).stack = err.stack
  return wrapped
}

/** 读某目标的全部副本记录（跨年枚举、片名升序） */
export async function readCopyRecords(targetKey: string): Promise<CopyRecord[]> {
  const fs = getFs()
  const root = `${COPIES_ROOT}/${targetKey}`
  const out: CopyRecord[] = []
  // 先确认它是目录：对文件调用 readdir 会让 zenfs 去解码文件内容并抛 BigInt 错误，
  // 而那个文件本身是正常数据，不该被当成损坏。
  if ((await statKind(fs, root)) === 'file') return []
  let years: string[] = []
  try {
    years = (await listNames(fs, root)).filter((n) => /^\d{4}$/.test(n)).sort()
  } catch (e) {
    if (isMissing(e)) return []
    if (isRemoteStorageAuthError(e)) throw new RsAuthError('读取副本权限不足')
    throw pathError(root, e)
  }
  for (const year of years) {
    let names: string[] = []
    if ((await statKind(fs, `${root}/${year}`)) === 'file') continue
    try {
      names = (await listNames(fs, `${root}/${year}`)).filter((n) => /^copies-.*\.json$/i.test(n)).sort()
    } catch (e) {
      if (isMissing(e)) continue
      throw pathError(`${root}/${year}`, e)
    }
    for (const name of names) {
      try {
        const doc = JSON.parse(await readText(fs, `${root}/${year}/${name}`))
        const records = Array.isArray(doc?.records) ? doc.records : []
        for (const raw of records) {
          if (!raw || typeof raw !== 'object') continue
          const record = raw as CopyRecord
          if (!record.fileKey || !record.remotePath || !record.id) continue
          out.push(record)
        }
      } catch (e) {
        if (isRemoteStorageAuthError(e)) throw new RsAuthError('读取副本权限不足')
        // 单个片损坏不影响其它片
        console.warn('[copies] 副本片解析失败:', targetKey, year, name, e)
      }
    }
  }
  return out
}

/** /copies 的探测结果：区分「目录不存在（还没写过）」与「目录存在但为空」。 */
export interface CopiesProbe {
  rootExists: boolean
  /** 目标目录名（/copies 下的一级目录），未按目标过滤 */
  targets: string[]
  /** /copies 下的一级项里其实是文件的（不该当目录去 readdir） */
  files?: string[]
}

/**
 * 只探测 /copies 根目录，不读记录。
 * 目录不存在时 readdir 会抛 ENOENT；存在但为空时返回空数组——两者语义不同，
 * 界面据此区分「发布流程还没写过副本」和「写过但一条都没有」。
 */
export async function probeCopiesRoot(): Promise<CopiesProbe> {
  const fs = getFs()
  for (const dir of [COPIES_ROOT, `${COPIES_ROOT}/`]) {
    try {
      const entries = await listEntries(fs, dir)
      const targets = entries.filter((e) => !e.name.startsWith('.')).map((e) => e.name)
      const files = entries.filter((e) => e.isDir === false).map((e) => e.name)
      return { rootExists: true, targets, files }
    } catch (e) {
      if (isMissing(e)) continue
      if (isRemoteStorageAuthError(e)) throw new RsAuthError('读取副本权限不足')
      throw pathError(dir, e)
    }
  }
  return { rootExists: false, targets: [], files: [] }
}

/** 逐路径探测 readdir，用于定位「哪个目录的项表坏了」。只读，不改数据。 */
export async function probePaths(
  paths: string[],
): Promise<Array<{ path: string; ok: boolean; count?: number; error?: string }>> {
  const fs = getFs()
  const out: Array<{ path: string; ok: boolean; count?: number; error?: string }> = []
  for (const p of paths) {
    try {
      const entries = await fs.readdir(p)
      out.push({ path: p, ok: true, count: (entries || []).length })
    } catch (e) {
      out.push({ path: p, ok: false, error: String((e as any)?.message || e) })
    }
  }
  return out
}

/** 读所有目标的副本记录 + 目标名映射（目标目录名 → targetId） */
export async function readAllCopies(): Promise<{
  records: CopyRecord[]
  targets: Map<string, string>
  /** 读失败被跳过的目标：单个目标坏掉不影响其它目标，也不该让整页报错 */
  skipped: Array<{ targetKey: string; error: string }>
}> {
  const targets = new Map<string, string>()
  const records: CopyRecord[] = []
  const skipped: Array<{ targetKey: string; error: string }> = []
  for (const key of await listCopyTargets()) {
    let list: CopyRecord[] = []
    try {
      list = await readCopyRecords(key)
    } catch (e) {
      if (isRemoteStorageAuthError(e)) throw new RsAuthError('读取副本权限不足')
      skipped.push({ targetKey: key, error: String((e as any)?.message || e) })
      continue
    }
    for (const record of list) {
      targets.set(safeKey(record.targetId), record.targetId)
      records.push(record)
    }
    if (!targets.has(key) && list.length === 0) targets.set(key, key)
  }
  return { records, targets, skipped }
}

/**
 * 读网盘登记（只取显示需要的字段）；失败返回空数组。
 *
 * 登记文件的键是 `entries`（与 zip-browser web/drive-cache-store.js 同一份结构）；
 * 早期这里读的是 `targets`，恒为空数组，于是所有 WebDAV 目标都拼不出 URL。
 * 两种键都接受，优先 `entries`。
 */
export async function readDriveTargets(): Promise<DriveTarget[]> {
  try {
    const fs = getFs()
    const doc = JSON.parse(await readText(fs, DRIVE_REGISTRY))
    const list = Array.isArray(doc?.entries) ? doc.entries : Array.isArray(doc?.targets) ? doc.targets : []
    return list
      .filter((t: any) => t && typeof t.dir === 'string' && t.dir)
      .map((t: any) => {
        const str = (value: unknown): string => (typeof value === 'string' ? value : '')
        const backend = str(t.backend)
        const label = str(t.label) || str(t.name)
        return {
          dir: String(t.dir),
          // 登记里写了就用；老登记没有 id 时按「后端:账号」现算，和 zip-browser 同规则
          id: str(t.id) || (backend && label ? `${backend.toLowerCase()}:${label}` : ''),
          name: str(t.name),
          url: str(t.url),
          remotePath: str(t.remotePath),
          backend,
          label,
          username: str(t.username),
          upQuota: str(t.upQuota) || null,
          downQuota: str(t.downQuota) || null,
          upRemaining: str(t.upRemaining) || null,
          downRemaining: str(t.downRemaining) || null,
          visible: t.visible !== false,
        }
      })
  } catch {
    return []
  }
}

/** 配额文案：1G↑ / 3G↓，没有就返回空串 */
export function quotaText(entry: DriveTarget | undefined | null): string {
  const up = entry?.upQuota || ''
  const down = entry?.downQuota || ''
  if (!up && !down) return ''
  return [up && `↑${up}`, down && `↓${down}`].filter(Boolean).join(' ')
}

/** 派生远端 URL（与 zip-browser remoteUrlFor 同规则），只用于显示 */
export function remoteUrlFor(entry: DriveTarget | undefined | null, remotePath: string): string {
  const base = String(entry?.url || '').replace(/[\\/]+$/, '')
  if (!base) return ''
  const clean = normalizeRel(remotePath)
  if (!clean) return ''
  let root = base
  try {
    const parsed = new URL(base)
    const basePath = parsed.pathname.replace(/\/+$/, '')
    const remote = String(entry?.remotePath || '')
      .trim()
      .replace(/\\/g, '/')
      .replace(/^\/?/, '/')
      .replace(/\/+$/, '')
    if (remote && !(basePath === remote || basePath.endsWith(remote))) root = `${base}${remote}`
  } catch {
    return ''
  }
  let prefix = ''
  try {
    const pathname = new URL(root).pathname.replace(/\/+$/, '')
    prefix = pathname.endsWith('/public') ? '' : '/public'
  } catch {
    return ''
  }
  const encoded = clean.split('/').map((part) => encodeURIComponent(part)).join('/')
  return `${root}${prefix}/${encoded}`
}

/**
 * 副本行该显示哪个链接。
 * 优先用记录自带的分享页（蓝奏云发布时写进 share.url），没有再按网盘登记现拼。
 * WebDAV 的 dav 地址是接口地址，打开会弹 Basic Auth，所以标出来，不当作分享页。
 */
export function copyLinkOf(
  record: CopyRecord,
  entry?: DriveTarget | null,
): { url: string; code: string; needAuth: boolean } {
  const shareUrl = String(record?.share?.url || '')
  if (shareUrl) return { url: shareUrl, code: String(record?.share?.code || ''), needAuth: false }
  const derived = remoteUrlFor(entry, record?.remotePath || '')
  const backend = String(entry?.backend || record?.targetKind || '').toLowerCase()
  return { url: derived, code: '', needAuth: !!derived && backend === 'webdav' }
}

/** 远端目录树（读时聚合，不在数据组里落盘） */
export interface RemoteNode {
  name: string
  path: string
  dirs: RemoteNode[]
  files: CopyRecord[]
}

/**
 * 把一组副本记录按 remotePath 聚合成目录树。
 * 返回虚拟根（path 为空），只含实际存在的层级——空目录不存在，因此不需要目录记录。
 */
export function buildRemoteTree(records: CopyRecord[]): RemoteNode {
  const root: RemoteNode = { name: '', path: '', dirs: [], files: [] }
  const dirMap = new Map<string, RemoteNode>([['', root]])

  const ensureDir = (path: string): RemoteNode => {
    const existing = dirMap.get(path)
    if (existing) return existing
    const parts = path.split('/')
    const parentPath = parts.slice(0, -1).join('/')
    const parent = parentPath ? ensureDir(parentPath) : root
    const dir: RemoteNode = { name: parts[parts.length - 1], path, dirs: [], files: [] }
    dirMap.set(path, dir)
    parent.dirs.push(dir)
    return dir
  }

  for (const record of records) {
    const clean = normalizeRel(record.remotePath)
    if (!clean) continue
    const dirPath = clean.split('/').slice(0, -1).join('/')
    const dir = dirPath ? ensureDir(dirPath) : root
    dir.files.push(record)
  }

  const sortRec = (node: RemoteNode) => {
    node.dirs.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }))
    node.files.sort((a, b) => (a.remoteName || a.remotePath).localeCompare(b.remoteName || b.remotePath, 'zh-CN', {
      numeric: true,
    }))
    for (const d of node.dirs) sortRec(d)
  }
  sortRec(root)
  return root
}

/** 徽标文案：优先显示 active 数，其余状态单独提示 */
export function copyBadgeOf(records: CopyRecord[] | undefined): {
  count: number
  status: CopyStatus | null
  label: string
  title: string
} | null {
  if (!records || records.length === 0) return null
  const active = records.filter((r) => (r.status || 'active') === 'active')
  const bad = records.find((r) => r.status === 'conflict' || r.status === 'failed')
  const targets = new Set(records.map((r) => r.targetId))
  const status: CopyStatus | null = bad ? (bad.status as CopyStatus) : active.length ? 'active' : records[0].status || 'active'
  const label = bad ? (bad.status === 'conflict' ? '冲突' : '失败') : `副本 ${records.length}`
  const title = [
    `${records.length} 条副本记录 · ${targets.size} 个目标`,
    ...records.map((r) => `${statusText(r.status)} ${r.remotePath}`),
  ].join('\n')
  return { count: records.length, status, label, title }
}

export function statusText(status?: CopyStatus | string): string {
  switch (status) {
    case 'active':
      return '已发布'
    case 'skipped':
      return '已存在'
    case 'conflict':
      return '冲突'
    case 'missing':
      return '远端缺失'
    case 'deleted':
      return '已删除'
    case 'failed':
      return '失败'
    default:
      return String(status || '未知')
  }
}

export { safeKey }
