/**
 * 覆盖注册 IndexedDB 后端：给 StoreFS 补上官方 `Store.allocId` 钩子。
 *
 * 为什么需要
 * ----------
 * `@zenfs/core` 的 StoreFS 在打开库时用 `_populate` 把目录树展开成内存索引，
 * 之后 `allocNew()` 在没有 `store.allocId` 的情况下用
 * `max(_paths.keys()) + 2` 推导下一个 inode 号。`_populate` 只要遇到一个
 * 解不开的目录表就会整体中断，索引残缺 → 推导出的号落在已有节点上 →
 * `commitNew` 覆盖别人的 data slot（目录表被文件字节顶掉），此后每次
 * readdir 都报 `Cannot convert <path> to a BigInt`，同步再把这个损坏推给远端。
 *
 * 修法
 * ----
 * `allocNew` 的第一行是 `if (this.store.allocId) { ... }`，官方把发号权留给
 * Store（SingleBuffer v2 就是这么做的：持久化的原子计数器）。IndexedDB 的
 * store（@zenfs/dom）没有实现它，所以永远走推导分支。
 *
 * 这里在打开库时一次性从持久化高水位里**预占一段连续号**，把区间放在内存，
 * `allocId()` 同步从区间里取号 —— 满足接口的同步签名，也彻底不再依赖索引。
 * 预占写在独立的 meta 库里，用 readwrite 事务完成；IndexedDB 对同一 object
 * store 的读写事务天然串行，因此多个标签页拿到的是互不相交的区间，无需加锁。
 *
 * 打开库之前的 `repairIndexedDBStore` 逻辑保持原样（内置后端本来每次打开都
 * 会跑），它负责把解不开的目录槽重置成空目录，让 `_populate` 能走完。
 */

import { StoreFS } from '@zenfs/core'
import { IndexedDBStore } from '@zenfs/dom'
import { registerBackend, wrapZenFSFileSystem } from 'zen-fs-config'

/** 每次打开预占的号段长度（含 ino 与 data 槽，实际可用 16384 个新节点）。 */
const INO_BLOCK = 0x8000

const META_DB_SUFFIX = '__ino'
const META_STORE = 'meta'
const HWM_KEY = 'inoHwm'

const INODE_SIZE = 4096
const S_IFMT = 0o170000
const S_IFDIR = 0o40000
const LEGACY_LISTING_MAGIC = 0x7b

type IdbRequest = {
  onsuccess: ((this: any, ev: any) => any) | null
  onerror: ((this: any, ev: any) => any) | null
  onupgradeneeded?: ((this: any, ev: any) => any) | null
  onblocked?: ((this: any, ev: any) => any) | null
  result?: any
  error?: any
  transaction?: any
}

function idbFactory(): any {
  return (globalThis as any).indexedDB ?? null
}

function req<T>(request: IdbRequest): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result as T)
    request.onerror = () => reject(request.error)
  })
}

function txDone(tx: any): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error)
  })
}

/** 只读打开已有库；库不存在时中断升级，绝不创建（与 idb-repair 语义一致）。 */
function openExisting(name: string): Promise<any | null> {
  const factory = idbFactory()
  if (!factory) return Promise.resolve(null)
  return new Promise((resolve) => {
    let request: IdbRequest
    try {
      request = factory.open(name)
    } catch {
      resolve(null)
      return
    }
    request.onupgradeneeded = () => {
      try {
        request.transaction?.abort()
      } catch {
        /* ignore */
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => resolve(null)
    request.onblocked = () => resolve(null)
  })
}

/** 打开（必要时创建）StoreFS 使用的库，与 @zenfs/dom 的 createDB 行为一致。 */
function openStoreDb(name: string): Promise<any> {
  const factory = idbFactory()
  if (!factory) throw new Error('IndexedDB 不可用')
  return new Promise((resolve, reject) => {
    const request = factory.open(name)
    request.onupgradeneeded = () => {
      const db = request.result
      if (db.objectStoreNames.contains(name)) db.deleteObjectStore(name)
      db.createObjectStore(name)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

/** 打开存放 ino 高水位的 meta 库（与数据库分开，避免污染 StoreFS 的 key 空间）。 */
function openMetaDb(name: string): Promise<any> {
  const factory = idbFactory()
  if (!factory) throw new Error('IndexedDB 不可用')
  return new Promise((resolve, reject) => {
    const request = factory.open(name, 1)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(META_STORE)) db.createObjectStore(META_STORE)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function isDecodableListing(bytes: Uint8Array): boolean {
  if (bytes.length === 0) return false
  // 非 JSON 字节：新的二进制目录表格式（magic 头），视为有效。
  if (bytes[0] !== LEGACY_LISTING_MAGIC) return true
  let text: string
  try {
    text = new TextDecoder().decode(bytes)
  } catch {
    return false
  }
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

function directoryDataSlot(bytes: Uint8Array, key: number): number | null {
  if (bytes.byteLength !== INODE_SIZE) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const ino = view.getUint32(58, true)
  if (ino !== key) return null
  const mode = view.getUint16(12, true)
  if ((mode & S_IFMT) !== S_IFDIR) return null
  const mtime = view.getFloat64(42, true)
  if (!Number.isFinite(mtime) || mtime < 1e11 || mtime > 1e13) return null
  return view.getUint32(0, true)
}

/** 打开库前重置解不开的目录槽，保证 `_populate` 能完整跑完（原内置行为）。 */
async function repairStore(storeName: string): Promise<number> {
  if (!idbFactory()) return 0
  const db = await openExisting(storeName)
  if (!db) return 0
  const objectStore: string | undefined = Array.from(db.objectStoreNames as ArrayLike<string>)[0]
  if (!objectStore) {
    db.close?.()
    return 0
  }
  let repaired = 0
  try {
    const tx = db.transaction(objectStore, 'readwrite')
    const done = txDone(tx)
    const store = tx.objectStore(objectStore)
    const keys = await req<number[]>(store.getAllKeys())
    const values = await req<any[]>(store.getAll())
    const byKey = new Map<number, Uint8Array>()
    for (let i = 0; i < keys.length; i++) {
      const value = values[i]
      if (value instanceof Uint8Array) byKey.set(Number(keys[i]), value)
    }
    for (let i = 0; i < keys.length; i++) {
      const value = values[i]
      if (!(value instanceof Uint8Array)) continue
      const key = Number(keys[i])
      if (!Number.isFinite(key)) continue
      const slot = directoryDataSlot(value, key)
      if (slot === null) continue
      const listing = byKey.get(slot)
      if (listing && isDecodableListing(listing)) continue
      await req(store.put(new TextEncoder().encode('{}'), slot))
      repaired++
    }
    await done
  } catch {
    return 0
  } finally {
    try {
      db.close?.()
    } catch {
      /* ignore */
    }
  }
  if (repaired > 0) {
    console.warn(`[idb-inode-alloc] ${storeName}: 重置 ${repaired} 个损坏的目录表槽`)
  }
  return repaired
}

/**
 * 给 IndexedDBStore 挂上 `allocId`：
 *   高水位 = max(持久化值, 磁盘上已有的最大 key)，再原子地推进一整段。
 * 号段用完即抛错（每段 3 万多个号，单次会话不可能用尽）。
 */
async function attachAllocId(store: any, storeName: string, db: any): Promise<void> {
  const keys = await req<Array<unknown>>(
    db.transaction(storeName, 'readonly').objectStore(storeName).getAllKeys(),
  )
  let diskMax = 0
  for (const raw of keys) {
    const n = Number(raw)
    if (Number.isFinite(n) && n > diskMax) diskMax = n
  }

  const metaDb = await openMetaDb(storeName + META_DB_SUFFIX)
  let base: number
  let end: number
  try {
    const tx = metaDb.transaction(META_STORE, 'readwrite')
    const meta = tx.objectStore(META_STORE)
    const persisted = Number(await req<any>(meta.get(HWM_KEY))) || 0
    base = Math.max(persisted, diskMax)
    if (base % 2 !== 0) base += 1
    end = base + INO_BLOCK
    meta.put(end, HWM_KEY)
    await txDone(tx)
  } finally {
    try {
      metaDb.close?.()
    } catch {
      /* ignore */
    }
  }

  let next = base + 2
  store.allocId = (): [number, number] => {
    if (next >= end) {
      throw new Error(
        `[idb-inode-alloc] ${storeName}: ino 号段已用尽（${base}~${end}），请刷新页面重新预占`,
      )
    }
    const id = next
    next += 2
    return [id, id + 1]
  }
}

/** 后端描述符：名字沿用 'IndexedDB'，但 create 里构造带 allocId 的 store。 */
const AllocIndexedDB = {
  name: 'IndexedDB',
  options: { storeName: { type: 'string', required: false } },
  isAvailable(): boolean {
    return !!idbFactory()
  },
  async create(options: any): Promise<any> {
    const storeName = String(options?.storeName ?? 'zen-fs-config')
    await repairStore(storeName)
    const db = await openStoreDb(storeName)
    const store: any = new IndexedDBStore(db as any)
    await attachAllocId(store, storeName, db)
    const fs = new StoreFS(store)
    if (!options?.disableAsyncCache) {
      await store.transaction().preload()
    }
    return fs
  },
}

let registered = false

/** @internal 仅供单测：暴露内部步骤，便于直接验证号段不重叠与目录槽修复。 */
export const __testInternals = { repairStore, attachAllocId, openStoreDb, INO_BLOCK }

/** 覆盖 zen-fs-config 内置的 IndexedDB 工厂（重复注册是安全的，后者覆盖前者）。 */
export function registerIndexedDBInodeAlloc(): void {
  if (registered) return
  registered = true
  registerBackend(
    'IndexedDB',
    async (options: Record<string, unknown>) => {
      const storeName = String(options?.storeName ?? 'zen-fs-config')
      const label = String(options?.label ?? storeName)
      return wrapZenFSFileSystem({ backend: AllocIndexedDB, storeName, label })
    },
    {
      type: 'IndexedDB',
      label: 'IndexedDB',
      icon: '💾',
      fields: [{ key: 'storeName', label: 'Store Name', type: 'text' }],
      defaultOptions: { storeName: '' },
      identityFields: ['storeName'],
    },
  )
}
