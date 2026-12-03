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

function previewOf(bytes: Uint8Array | undefined): string {
  if (!bytes || bytes.length === 0) return '(空)'
  const text = decode(bytes.slice(0, 200))
  if (text && /^[\x09\x0a\x0d\x20-\x7e\u00a0-\uffff]*$/.test(text)) {
    return text.replace(/\s+/g, ' ').slice(0, 120)
  }
  return Array.from(bytes.slice(0, 12))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join(' ')
}

/** 目录 inode → data 槽 key；不是目录返回 null。 */
function directoryDataSlot(bytes: Uint8Array, key: number): number | null {
  if (bytes.byteLength !== INODE_SIZE) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (view.getUint32(58, true) !== key) return null
  const mode = view.getUint16(12, true)
  if ((mode & S_IFMT) !== S_IFDIR) return null
  const mtime = view.getFloat64(42, true)
  if (!Number.isFinite(mtime) || mtime < 1e11 || mtime > 1e13) return null
  return view.getUint32(0, true)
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
      if (name && /zen-fs|dir-struct/i.test(name)) names.add(name)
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

    const byKey = new Map<number, Uint8Array>()
    for (let i = 0; i < keys.length; i += 1) {
      const value = values[i]
      if (value instanceof Uint8Array) byKey.set(Number(keys[i]), value)
    }

    for (let i = 0; i < keys.length; i += 1) {
      const value = values[i]
      if (!(value instanceof Uint8Array)) continue
      const key = Number(keys[i])
      if (!Number.isFinite(key)) continue
      outcome.scanned += 1

      const dataSlot = directoryDataSlot(value, key)
      if (dataSlot === null) continue
      const listing = byKey.get(dataSlot)
      if (listing && isDecodableListing(listing)) continue

      outcome.repaired += 1
      outcome.details.push({
        ino: key,
        dataSlot,
        reason: listing ? '目录槽里是文件内容（非目录表）' : '目录槽缺失',
        preview: previewOf(listing),
        bytes: listing?.length ?? 0,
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
