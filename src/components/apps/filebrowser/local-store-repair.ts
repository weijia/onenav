/**
 * 本地 StoreFS（IndexedDB）目录表巡检与修复。
 *
 * 症状：readdir 抛 `Cannot convert <path> to a BigInt`。
 * 原因：`@zenfs/core` 的目录项表按 `{名字: inode号}` 存；某个目录的 data 槽
 * 被文件字节（常见是 tombstone/缓存 JSON，里面有 path 字符串）覆盖后，
 * 解码时会把 "/struct" 这类字符串丢进 `BigInt()` 直接抛错，
 * 并且 `_populate` 索引构建会中断，后续还会继续分配重复 inode → 扩散损坏。
 *
 * 这里做的事与 zen-fs-config 内部修复一致：
 *   1. 扫全部记录，找出「inode 结构完整、mode 是目录、但 data 槽不是合法目录表」的项；
 *   2. 记下 ino / data 槽 / 原因 / 槽内容预览（能看到是谁覆盖的）；
 *   3. 把该槽重置为 `{}`，让索引构建能继续，不再扩散。
 * 远端数据不受影响：这份只是本机缓存副本，重载后会从远端重新拉。
 */

const INODE_SIZE = 4096
const S_IFMT = 0o170000
const S_IFDIR = 0o40000
const LEGACY_LISTING_MAGIC = 0x7b // '{'

export interface CorruptDir {
  /** 目录 inode 的 key */
  ino: number
  /** 目录表所在的 data 槽 key */
  dataSlot: number
  reason: string
  /** 槽内容前 120 字符（解码失败时给十六进制前缀） */
  preview: string
  bytes: number
  /** 能解析出来时给出组内路径，如 /copies/Lanzou-1 */
  path?: string
}

export interface RepairOutcome {
  dbName: string
  scanned: number
  repaired: number
  details: CorruptDir[]
}

function openDB(name: string): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    let req: IDBOpenDBRequest
    try {
      req = indexedDB.open(name)
    } catch {
      resolve(null)
      return
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => resolve(null)
    req.onblocked = () => resolve(null)
  })
}

const asPromise = <T>(req: IDBRequest): Promise<T> =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result as T)
    req.onerror = () => reject(req.error)
  })

function decode(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder().decode(bytes)
  } catch {
    return null
  }
}

/** 目录表是否可解码：JSON 对象，且值全是数字或纯数字字符串。 */
function isDecodableListing(bytes: Uint8Array): boolean {
  if (bytes.length === 0) return false
  if (bytes[0] !== LEGACY_LISTING_MAGIC) return true // 新版二进制格式，假定合法
  const text = decode(bytes)
  if (text === null) return false
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return false
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false
  return Object.values(parsed as Record<string, unknown>).every(
    (v) => typeof v === 'number' || (typeof v === 'string' && /^\d+$/.test(v)),
  )
}

/** 文本是否「可读」：只允许制表/换行/回车和可见字符，出现其它控制字符就退回十六进制预览。 */
function isMostlyReadable(text: string): boolean {
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0
    if (code === 0x09 || code === 0x0a || code === 0x0d) continue
    if (code < 0x20 || code === 0x7f) return false
  }
  return true
}

function previewOf(bytes: Uint8Array | undefined): string {
  if (!bytes || bytes.length === 0) return '(空)'
  const text = decode(bytes.slice(0, 200))
  if (text && isMostlyReadable(text)) {
    return text.replace(/\s+/g, ' ').slice(0, 120)
  }
  return Array.from(bytes.slice(0, 12))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join(' ')
}

/**
 * 判定「这条记录是不是目录」并取出它的 data 槽。
 *
 * 与 zen-fs-config 内部实现相比有两处放宽，都是为了不漏检：
 *   - inode 号与记录键不一致也认（重复分配 inode 正是损坏的表现之一）；
 *   - 只校验 mode 和 mtime，不要求 ino 字段可读。
 */
function directoryInfo(bytes: Uint8Array, key: number): { dataSlot: number; inoMatches: boolean } | null {
  if (bytes.byteLength !== INODE_SIZE) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const mode = view.getUint16(12, true)
  if ((mode & S_IFMT) !== S_IFDIR) return null
  const mtime = view.getFloat64(42, true)
  if (!Number.isFinite(mtime) || mtime < 1e11 || mtime > 1e13) return null
  return { dataSlot: view.getUint32(0, true), inoMatches: view.getUint32(58, true) === key }
}

/** 目录表字节 → {名字: inode 号}；不是可识别目录表返回 null。 */
function listingEntries(bytes: Uint8Array | undefined): Map<string, number> | null {
  if (!bytes || bytes.length === 0) return null
  if (bytes[0] !== LEGACY_LISTING_MAGIC) return null
  const text = decode(bytes)
  if (text === null) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const out = new Map<string, number>()
  for (const [name, value] of Object.entries(parsed as Record<string, unknown>)) {
    const ino = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN
    if (!Number.isFinite(ino)) return null
    out.set(name, ino)
  }
  return out
}

function toBytesMap(keys: IDBValidKey[], values: any[]): Map<number, Uint8Array> {
  const byKey = new Map<number, Uint8Array>()
  for (let i = 0; i < keys.length; i += 1) {
    const value = values[i]
    if (value instanceof Uint8Array) byKey.set(Number(keys[i]), value)
  }
  return byKey
}

/** 从目录表反推每个目录的组内路径（根 = 没有被任何目录引用的目录）。 */
function resolveDirPaths(dirs: Map<number, number>, byKey: Map<number, Uint8Array>): Map<number, string> {
  const referenced = new Set<number>()
  const edges = new Map<number, Map<string, number>>()
  for (const [ino, slot] of dirs) {
    const entries = listingEntries(byKey.get(slot))
    if (!entries) continue
    edges.set(ino, entries)
    for (const child of entries.values()) referenced.add(child)
  }
  const unreferenced = Array.from(dirs.keys()).filter((ino) => !referenced.has(ino)).sort((a, b) => a - b)
  const root = dirs.has(1) && !referenced.has(1) ? 1 : unreferenced[0]
  const paths = new Map<number, string>()
  if (root === undefined) return paths
  paths.set(root, '/')
  const queue = [root]
  while (queue.length) {
    const cur = queue.shift() as number
    const entries = edges.get(cur)
    if (!entries) continue
    const base = paths.get(cur) as string
    for (const [name, child] of entries) {
      if (paths.has(child)) continue
      paths.set(child, base === '/' ? `/${name}` : `${base}/${name}`)
      queue.push(child)
    }
  }
  return paths
}

/**
 * 列出可能需要巡检的本地库名：
 *   - 数据组自己的缓存库（dataGroupLocalStoreName）
 *   - zen-fs-config 记录的本地同步库（localSyncStoreNames）
 *   - 浏览器里所有 zen-fs / dir-struct 相关的 IndexedDB（目录表损坏可能在缓存库里）
 */
export async function listLocalStoreNames(extra: string[] = []): Promise<string[]> {
  const names = new Set<string>(extra.filter(Boolean))
  try {
    const anyIdb = indexedDB as IDBFactory & { databases?: () => Promise<Array<{ name?: string }>> }
    const dbs = await anyIdb.databases?.()
    for (const entry of dbs || []) {
      const name = entry?.name
      // `__ino` 是发号高水位 meta 库（store 名 meta、值全是数字），不是目录库，
      // 扫它只会产生噪音，且不该被 repair 碰。
      if (name && /zen-fs|dir-struct/i.test(name) && !name.endsWith('__ino')) names.add(name)
    }
  } catch {
    // databases() 不可用（Firefox 老版本）：只扫已知名字
  }
  return Array.from(names).sort()
}

/**
 * 扫描并修复一个 StoreFS 数据库。
 * `dryRun` 只报告不改数据，用于「先看看到底坏在哪」。
 */
export async function repairLocalStore(dbName: string, options: { dryRun?: boolean } = {}): Promise<RepairOutcome | null> {
  const db = await openDB(dbName)
  if (!db) return null
  const objectStoreName = Array.from(db.objectStoreNames as ArrayLike<string>)[0]
  if (!objectStoreName) {
    db.close()
    return null
  }
  const outcome: RepairOutcome = { dbName, scanned: 0, repaired: 0, details: [] }
  try {
    const tx = db.transaction(objectStoreName, options.dryRun ? 'readonly' : 'readwrite')
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error)
    })
    const store = tx.objectStore(objectStoreName)
    const keys = await asPromise<IDBValidKey[]>(store.getAllKeys())
    const values = await asPromise<any[]>(store.getAll())
    const byKey = toBytesMap(keys, values)

    // 先建 ino → data 槽 的索引，再反推路径，报告里能直接写出坏在哪个目录
    const dirs = new Map<number, number>()
    for (let i = 0; i < keys.length; i += 1) {
      const value = values[i]
      if (!(value instanceof Uint8Array)) continue
      const key = Number(keys[i])
      if (!Number.isFinite(key)) continue
      outcome.scanned += 1
      const info = directoryInfo(value, key)
      if (info) dirs.set(key, info.dataSlot)
    }
    const paths = resolveDirPaths(dirs, byKey)

    for (const [key, dataSlot] of dirs) {
      const listing = byKey.get(dataSlot)
      if (listing && isDecodableListing(listing)) continue

      outcome.repaired += 1
      outcome.details.push({
        ino: key,
        dataSlot,
        reason: listing ? '目录槽里是文件内容（非目录表）' : '目录槽缺失',
        preview: previewOf(listing),
        bytes: listing?.length ?? 0,
        path: paths.get(key),
      })
      if (!options.dryRun) {
        await asPromise(store.put(new TextEncoder().encode('{}'), dataSlot))
      }
    }
    await done
  } catch {
    try {
      db.close()
    } catch {
      /* ignore */
    }
    return null
  }
  try {
    db.close()
  } catch {
    /* ignore */
  }
  return outcome
}

/** 多个库依次巡检；打不开的库跳过，不中断其它库。 */
export async function repairLocalStores(
  dbNames: string[],
  options: { dryRun?: boolean } = {},
): Promise<RepairOutcome[]> {
  const out: RepairOutcome[] = []
  for (const name of dbNames) {
    const outcome = await repairLocalStore(name, options)
    if (outcome) out.push(outcome)
  }
  return out
}

export interface PathRepairResult {
  /** 是否真的重置了某个目录表 */
  fixed: boolean
  /** 被重置的目录路径（可能是目标本身，也可能是它的上级） */
  path: string
  /** 被覆盖进目录槽的内容预览，用来看是谁写坏的 */
  preview?: string
  /** 没能修的原因 */
  reason?: string
}

/**
 * 定点修复：按组内路径找到出问题的那个目录，只把这个目录的表重置为 `{}`。
 *
 * 与全库扫描的区别是「靠上级目录表导航」，不依赖损坏记录自身的 mode/ino 字段
 * ——整条 inode 被文件内容覆盖时那些字段也会一起坏掉，扫描会漏掉它，
 * 但上级目录仍然知道这个名字对应哪个 inode。
 */
export async function repairPathListing(dbName: string, targetPath: string): Promise<PathRepairResult | null> {
  const db = await openDB(dbName)
  if (!db) return null
  const objectStoreName = Array.from(db.objectStoreNames as ArrayLike<string>)[0]
  if (!objectStoreName) {
    db.close()
    return null
  }
  const parts = targetPath.split('/').filter(Boolean)
  try {
    const tx = db.transaction(objectStoreName, 'readwrite')
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error)
    })
    const store = tx.objectStore(objectStoreName)
    const keys = await asPromise<IDBValidKey[]>(store.getAllKeys())
    const values = await asPromise<any[]>(store.getAll())
    const byKey = toBytesMap(keys, values)

    const dirs = new Map<number, number>()
    for (let i = 0; i < keys.length; i += 1) {
      const value = values[i]
      if (!(value instanceof Uint8Array)) continue
      const key = Number(keys[i])
      if (!Number.isFinite(key)) continue
      const info = directoryInfo(value, key)
      if (info) dirs.set(key, info.dataSlot)
    }
    const paths = resolveDirPaths(dirs, byKey)
    let cur: number | undefined
    for (const [ino, p] of paths) {
      if (p === '/') {
        cur = ino
        break
      }
    }
    if (cur === undefined) {
      db.close()
      return { fixed: false, path: targetPath, reason: '找不到根目录' }
    }

    let walked = ''
    for (const part of parts) {
      const slot = dirs.get(cur)
      const entries = listingEntries(slot === undefined ? undefined : byKey.get(slot))
      if (!entries) {
        // 走到这一层时它的表已经坏了（上级能指过来，说明这个 inode 确实存在）：坏的就是它
        if (slot === undefined) {
          db.close()
          return { fixed: false, path: walked || '/', reason: 'inode 记录已损坏，无法定位目录表' }
        }
        const preview = previewOf(byKey.get(slot))
        await asPromise(store.put(new TextEncoder().encode('{}'), slot))
        await done
        db.close()
        return { fixed: true, path: walked || '/', preview }
      }
      const next = entries.get(part)
      if (next === undefined) {
        db.close()
        return { fixed: false, path: targetPath, reason: `上级目录表里没有「${part}」` }
      }
      walked = `${walked}/${part}`
      cur = next
    }

    const slot = dirs.get(cur)
    if (slot === undefined) {
      db.close()
      return { fixed: false, path: targetPath, reason: '目标 inode 记录已损坏（可能是重复分配覆盖），需要清理本地缓存重拉' }
    }
    if (isDecodableListing(byKey.get(slot) ?? new Uint8Array())) {
      db.close()
      return { fixed: false, path: targetPath, reason: '目标目录表可解码，未发现损坏' }
    }
    const preview = previewOf(byKey.get(slot))
    await asPromise(store.put(new TextEncoder().encode('{}'), slot))
    await done
    db.close()
    return { fixed: true, path: walked, preview }
  } catch {
    try {
      db.close()
    } catch {
      /* ignore */
    }
    return null
  }
}
