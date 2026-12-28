/**
 * 点菜旧数据一次性导入：数据组 `/orders/YYYY/MM/*.json` → 统一账本库 `bk:dish:<id>`。
 *
 * 背景：点菜助手原来把每条记录写进自己数据组的按月分片（`/orders/2026/11/<id>.json`）。
 * 现在记录存进统一账本库（`onenav-bookkeeping`），旧组只读、不再写。
 *
 * 幂等：
 *  - 每条按 `bk:dish:<原 id>` 写，已存在就跳过 —— 重复点几次不会产生第二份；
 *  - 迁移结果写进 `bk:meta:dishMigrated`（随库同步，跨设备看到的是同一份结论）。
 *
 * 旧文件解析失败的单条只计数不阻断（旧数据里可能有手改过的 JSON）。
 */
import type { AppDataGroup } from 'zen-fs-config'
import { getBookkeepingDb } from '@/lib/bookkeeping-db'
import { normalizeOrder, ORDERS_DIR, sanitizeKey } from './format'
import type { DishOrder } from './format'
import { dishDocId, listOrderIds, writeOrder } from './store'

/** 迁移结论文档（随账本库同步） */
export const DISH_MIGRATION_META_ID = 'bk:meta:dishMigrated'

export interface DishMigrationResult {
  /** 扫到几个月份目录（YYYY-MM） */
  months: number
  /** 扫到几个 .json 文件 */
  files: number
  /** 新写入账本库的条数 */
  imported: number
  /** 账本库已有同 id，跳过的条数 */
  skipped: number
  /** 解析失败/校验不通过的条数 */
  failed: number
  /** 前几条失败原因（给面板展示，最多 3 条） */
  errors: string[]
}

interface GroupPromisesFs {
  readdir(path: string): Promise<unknown[]>
  readFile(path: string, encoding?: string): Promise<unknown>
}

function fsOf(group: AppDataGroup): GroupPromisesFs {
  const p = (group as unknown as { fs?: { promises?: GroupPromisesFs } })?.fs?.promises
  if (!p) throw new Error('旧点菜数据组未就绪（缺少 fs.promises）')
  return p
}

function names(entries: unknown[]): string[] {
  return (entries ?? [])
    .map((e) => (typeof e === 'string' ? e : String((e as { name?: unknown })?.name ?? e)))
    .map((s) => s.replace(/^\.\//, ''))
}

function parseJson(text: unknown): unknown {
  if (typeof text === 'string') return JSON.parse(text)
  return JSON.parse(new TextDecoder().decode(text as Uint8Array))
}

/**
 * 旧文件里的一条记录 → DishOrder。
 *
 * 关键：旧文件是点菜助手自己写出的**存储格式**，`id` 已经是最终 id（含内容 hash 后缀）。
 * 如果这里走 `normalizeOrder` 的 id 生成逻辑，会给已存在的 id 再拼一个 hash 后缀，
 * 导致 id 漂移、去重失效、每导一次多一条。所以校验仍复用 `normalizeOrder`，
 * 但 `id` 以文件里的原值为准（只做文件名安全化，与旧文件名同口径）。
 */
function readStoredOrder(raw: unknown): DishOrder {
  const normalized = normalizeOrder(raw)
  if (!normalized.ok) throw new Error(normalized.error)
  const order = normalized.order
  const givenId = typeof (raw as { id?: unknown })?.id === 'string' ? (raw as { id: string }).id.trim() : ''
  if (givenId) order.id = sanitizeKey(givenId)
  return order
}

/**
 * 把旧数据组里的点菜记录导入统一账本库。
 * 旧组未连接/目录不存在时返回全 0（不抛错，面板提示即可）。
 */
export async function migrateDishOrdersFromGroup(group: AppDataGroup): Promise<DishMigrationResult> {
  const result: DishMigrationResult = { months: 0, files: 0, imported: 0, skipped: 0, failed: 0, errors: [] }

  try {
    if (typeof group.flush === 'function') await group.flush().catch(() => undefined)
  } catch {
    /* flush 失败也继续读本地已有文件 */
  }

  const fs = fsOf(group)
  const years = names(await fs.readdir(ORDERS_DIR).catch(() => [] as unknown[]))
  const dirs: string[] = []
  for (const year of years) {
    if (!/^\d{4}$/.test(year)) continue
    const months = names(await fs.readdir(`${ORDERS_DIR}/${year}`).catch(() => [] as unknown[]))
    for (const month of months) {
      if (/^\d{2}$/.test(month)) dirs.push(`${ORDERS_DIR}/${year}/${month}`)
    }
  }
  result.months = dirs.length

  // 现有 id 一次性读全（导入过程中新写入的 id 也记进来，避免同批重复文件重复写）
  const knownIds = await listOrderIds()

  for (const dir of dirs) {
    const files = names(await fs.readdir(dir).catch(() => [] as unknown[])).filter((n) => n.endsWith('.json'))
    for (const name of files) {
      result.files++
      const path = `${dir}/${name}`
      let order: DishOrder
      try {
        order = readStoredOrder(parseJson(await fs.readFile(path, 'utf8')))
      } catch (e) {
        result.failed++
        if (result.errors.length < 3) result.errors.push(`${path}：${e instanceof Error ? e.message : String(e)}`)
        continue
      }

      const docId = dishDocId(order.id)
      const already = knownIds.has(order.id)
      if (already) {
        result.skipped++
        continue
      }
      try {
        await writeOrder(order)
        knownIds.add(order.id)
        result.imported++
      } catch (e) {
        result.failed++
        if (result.errors.length < 3) result.errors.push(`${docId}：${e instanceof Error ? e.message : String(e)}`)
      }
    }
  }

  // 迁移结论随库同步（重复跑只会更新这份摘要）
  try {
    const db = await getBookkeepingDb()
    const prev = await db.get(DISH_MIGRATION_META_ID).catch(() => null)
    const now = Date.now()
    await db.put({
      _id: DISH_MIGRATION_META_ID,
      ...(prev?._rev ? { _rev: prev._rev } : {}),
      type: 'meta',
      date: new Date(now).toISOString().slice(0, 10),
      createdAt: typeof prev?.createdAt === 'number' ? prev.createdAt : now,
      updatedAt: now,
      schemaVersion: 1,
      migrated: { dish: { source: ORDERS_DIR, ...result, at: now } },
    })
  } catch (e) {
    console.warn('[dish-order] 写迁移结论失败（不影响已导入的数据）:', e)
  }

  return result
}

/** 读上次迁移结论（页面显示「已导入 K 条」用）；没有返回 null */
export async function readDishMigrationMeta(): Promise<DishMigrationResult | null> {
  try {
    const db = await getBookkeepingDb()
    const doc = await db.get(DISH_MIGRATION_META_ID)
    const dish = doc?.migrated?.dish
    if (!dish) return null
    return {
      months: Number(dish.months) || 0,
      files: Number(dish.files) || 0,
      imported: Number(dish.imported) || 0,
      skipped: Number(dish.skipped) || 0,
      failed: Number(dish.failed) || 0,
      errors: Array.isArray(dish.errors) ? dish.errors : [],
    }
  } catch {
    return null
  }
}
