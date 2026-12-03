import 'fake-indexeddb/auto'
import { describe, expect, it, beforeEach } from 'vitest'
import { __testInternals } from './idb-inode-alloc'

const { attachAllocId, openStoreDb, repairStore, INO_BLOCK } = __testInternals

/** 造一个 StoreFS 格式的目录 inode（4096 字节）。 */
function dirInodeBytes(ino: number, dataSlot: number, mtime = 1.7e12): Uint8Array {
  const bytes = new Uint8Array(4096)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, dataSlot, true) // data 槽
  view.setUint16(12, 0o40000, true) // mode = S_IFDIR
  view.setFloat64(42, mtime, true) // mtime
  view.setUint32(58, ino, true) // ino
  return bytes
}

function put(db: any, storeName: string, value: unknown, key: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite')
    tx.objectStore(storeName).put(value, key)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
}

function get(db: any, storeName: string, key: number): Promise<any> {
  return new Promise((resolve, reject) => {
    const req = db.transaction(storeName, 'readonly').objectStore(storeName).get(key)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

describe('idb-inode-alloc — 号段分配', () => {
  const dbName = 'test-alloc-store'

  beforeEach(() => {
    // 每次用不同的库名，避免用例之间互相污染高水位
  })

  it('从磁盘已有最大 key 之后开始发号，且严格递增', async () => {
    const name = `${dbName}-1`
    const db = await openStoreDb(name)
    await put(db, name, new Uint8Array([1]), 40)

    const store: any = {}
    await attachAllocId(store, name, db)

    const ids = [store.allocId(), store.allocId(), store.allocId()]
    expect(ids.map((x: number[]) => x[0])).toEqual([42, 44, 46])
    expect(ids.every((x: number[]) => x[1] === x[0] + 1)).toBe(true)
    db.close?.()
  })

  it('再次打开（新实例）接着上一段之后发号，两次不重叠', async () => {
    const name = `${dbName}-2`
    const db = await openStoreDb(name)
    const first: any = {}
    await attachAllocId(first, name, db)
    const firstId = first.allocId()[0]

    const second: any = {}
    await attachAllocId(second, name, db)
    const secondId = second.allocId()[0]

    expect(firstId).toBe(2)
    expect(secondId).toBeGreaterThanOrEqual(2 + INO_BLOCK)
    expect(secondId).not.toBe(firstId)
    db.close?.()
  })

  it('两个实例并发预占，拿到互不相交的区间', async () => {
    const name = `${dbName}-3`
    const db = await openStoreDb(name)
    const a: any = {}
    const b: any = {}
    await Promise.all([attachAllocId(a, name, db), attachAllocId(b, name, db)])
    const idsA = [a.allocId()[0], a.allocId()[0]]
    const idsB = [b.allocId()[0], b.allocId()[0]]
    const overlap = idsA.some((x: number) => idsB.includes(x))
    expect(overlap).toBe(false)
    expect(Math.abs(idsA[0] - idsB[0])).toBeGreaterThanOrEqual(INO_BLOCK)
    db.close?.()
  })

  it('号段用尽时抛错而不是回退到推导', async () => {
    const name = `${dbName}-4`
    const db = await openStoreDb(name)
    const store: any = {}
    await attachAllocId(store, name, db)
    let count = 0
    while (true) {
      try {
        store.allocId()
        count++
      } catch {
        break
      }
    }
    // 区间是 [base+2, base+INO_BLOCK)，起点与终点都留出边界，实际可发放 INO_BLOCK/2 - 1 对
    expect(count).toBe(INO_BLOCK / 2 - 1)
    expect(() => store.allocId()).toThrow()
    db.close?.()
  })
})

describe('idb-inode-alloc — 目录槽修复', () => {
  it('把被文件字节覆盖的目录表槽重置为空目录', async () => {
    const name = 'test-alloc-repair'
    const db = await openStoreDb(name)
    // ino=2 的目录，data 槽=3；槽里放墓碑 JSON（不是合法目录表）
    await put(db, name, dirInodeBytes(2, 3), 2)
    await put(db, name, new TextEncoder().encode('{"path":"/struct","type":"directory"}'), 3)
    db.close?.()

    const repaired = await repairStore(name)
    expect(repaired).toBe(1)

    const db2 = await openStoreDb(name)
    const slot = await get(db2, name, 3)
    expect(new TextDecoder().decode(slot)).toBe('{}')
    db2.close?.()
  })

  it('合法目录表不动', async () => {
    const name = 'test-alloc-repair-ok'
    const db = await openStoreDb(name)
    await put(db, name, dirInodeBytes(2, 3), 2)
    await put(db, name, new TextEncoder().encode('{"a":2}'), 3)
    db.close?.()

    expect(await repairStore(name)).toBe(0)
  })
})
