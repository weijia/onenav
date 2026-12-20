// 遥测覆盖层（纯函数）：把 `ufs-nodes/{uuid}_disks.json` 的卷容量/剩余/占用，盖到数据组文档
// （host-disks.v2.json）上——但只在「遥测这一份比文档更新」时盖。
//
// 口径：
// - 主机按 device_uuid 精确对齐（文档 hosts[].hostId 就是 lower(uuid)；再兜 deviceUuid 字段）；
//   对不上就整台不动，不按主机名猜，避免串机。
// - 卷按盘符对齐（遥测 DeviceID `C:` ↔ 文档 deviceId / drive），经 driveKeyOf 归一；
//   没有盘符的卷（openlist-* 之类）不动。
// - 只改 sizeGB / freeSpaceGB / usagePercent / online，并打 telemetryAtMs 标记；
//   型号、温度、健康、SN、别名、文件数、目录树一律保留文档的。
// - 遥测缺某个字段就保留文档原值，不写 0；两边都有时间才比新旧，遥测没时间就不盖。
// - 不设「多久算过期」的阈值：文档 generatedAt 与遥测 collection_time 谁新听谁的。

import type { HostDisksDoc, RawHost, RawLogicalDisk, RawVolume } from './diskTree'
import { driveKeyOf } from './diskTree'
import type { TelemetryHost, TelemetryVolume } from './telemetry'
import { parseTimeMs } from './telemetry'

export interface TelemetryOverlayStats {
  /** 被遥测覆盖的主机数 */
  hosts: number
  /** 被覆盖的卷/分区条数（逻辑盘 + 卷记录各算一条） */
  entries: number
  /** 遥测不比文档新（含相同），保留文档 */
  skippedOlder: number
  /** 遥测没有采集时间，无法比较新旧，保留文档 */
  skippedNoTime: number
  /** 遥测里没有、无法对齐的文档主机数 */
  unmatchedHosts: number
  /** 本次真正用到的遥测里最新的采集时间 */
  newestAtMs: number | null
}

export interface TelemetryOverlayResult {
  doc: HostDisksDoc
  stats: TelemetryOverlayStats
}

const lower = (v: unknown): string => (typeof v === 'string' ? v.trim().toLowerCase() : '')

function pick<T>(next: T | null | undefined, prev: T | undefined): T | undefined {
  return next === null || next === undefined ? prev : next
}

/** 把一条遥测卷的数值盖到逻辑盘记录上；返回是否有变化 */
function overlayLogical(logical: RawLogicalDisk, tel: TelemetryVolume, atMs: number): boolean {
  const sizeGB = pick(tel.sizeGB, logical.sizeGB)
  const freeSpaceGB = pick(tel.freeSpaceGB, logical.freeSpaceGB)
  const usagePercent = pick(tel.usagePercent, logical.usagePercent)
  const changed =
    sizeGB !== logical.sizeGB ||
    freeSpaceGB !== logical.freeSpaceGB ||
    usagePercent !== logical.usagePercent ||
    logical.online !== tel.online ||
    logical.telemetryAtMs !== atMs
  logical.sizeGB = sizeGB
  logical.freeSpaceGB = freeSpaceGB
  logical.usagePercent = usagePercent
  logical.online = tel.online
  logical.telemetryAtMs = atMs
  return changed
}

/** 把一条遥测卷的数值盖到卷记录（volumes[].telemetry）上；返回是否有变化 */
function overlayVolumeRecord(rec: RawVolume, tel: TelemetryVolume, atMs: number): boolean {
  const t = rec.telemetry || (rec.telemetry = {})
  const sizeGB = pick(tel.sizeGB, t.sizeGB)
  const freeSpaceGB = pick(tel.freeSpaceGB, t.freeSpaceGB)
  const usagePercent = pick(tel.usagePercent, t.usagePercent)
  const changed =
    sizeGB !== t.sizeGB ||
    freeSpaceGB !== t.freeSpaceGB ||
    usagePercent !== t.usagePercent ||
    t.online !== tel.online ||
    t.telemetryAtMs !== atMs
  t.sizeGB = sizeGB
  t.freeSpaceGB = freeSpaceGB
  t.usagePercent = usagePercent
  t.online = tel.online
  t.telemetryAtMs = atMs
  return changed
}

/** 一台主机的逻辑盘按盘符索引遥测卷（同盘符出现多条时取第一条） */
function indexTelemetryVolumes(host: TelemetryHost): Map<string, TelemetryVolume> {
  const map = new Map<string, TelemetryVolume>()
  for (const v of host.volumes) {
    if (!v.driveKey || map.has(v.driveKey)) continue
    map.set(v.driveKey, v)
  }
  return map
}

/**
 * 应用遥测覆盖。不修改入参（深拷贝 hosts / volumes 里需要改的条目），返回新文档与统计。
 */
export function applyTelemetryOverlay(
  doc: HostDisksDoc | null | undefined,
  telemetryHosts: TelemetryHost[] | null | undefined,
): TelemetryOverlayResult {
  const stats: TelemetryOverlayStats = {
    hosts: 0,
    entries: 0,
    skippedOlder: 0,
    skippedNoTime: 0,
    unmatchedHosts: 0,
    newestAtMs: null,
  }
  if (!doc || !Array.isArray(doc.hosts) || !telemetryHosts?.length) {
    return { doc: doc || {}, stats }
  }

  const docAtMs = parseTimeMs(doc.generatedAt)
  // 深拷贝需要改的部分：主机 → 磁盘 → 逻辑盘；以及 volumes 里的 telemetry
  const nextHosts: RawHost[] = doc.hosts.map((h) => ({
    ...h,
    disks: (h.disks || []).map((d) => ({ ...d, logicalDisks: (d.logicalDisks || []).map((l) => ({ ...l })) })),
  }))
  const nextVolumes: RawVolume[] = (doc.volumes || []).map((v) =>
    v?.telemetry ? { ...v, telemetry: { ...v.telemetry } } : { ...v },
  )
  // 改的是副本，按 uuid 建索引（同一 uuid 可能被拆成两条，全部命中）
  const targetByUuid = new Map<string, RawHost[]>()
  for (const h of nextHosts) {
    for (const key of [lower(h.hostId), lower(h.deviceUuid)]) {
      if (!key) continue
      const list = targetByUuid.get(key) || []
      list.push(h)
      targetByUuid.set(key, list)
    }
  }
  const volumeRecords = nextVolumes
  // 文档的卷记录里没有 uuid，只有 sourceHost（主机名）。名字唯一（只对应一台遥测主机）
  // 才拿来对齐，同名主机一律不猜。
  const nameToHost = new Map<string, TelemetryHost | null>()
  for (const t of telemetryHosts) {
    for (const name of [lower(t.hostname), lower(t.deviceName)]) {
      if (!name) continue
      if (!nameToHost.has(name)) nameToHost.set(name, t)
      else if (nameToHost.get(name) !== t) nameToHost.set(name, null)
    }
  }

  for (const tel of telemetryHosts) {
    const targets = targetByUuid.get(tel.uuidKey)
    if (!targets?.length) {
      stats.unmatchedHosts += 1
      continue
    }
    if (tel.collectedAtMs == null) {
      stats.skippedNoTime += 1
      continue
    }
    // 文档没有 generatedAt 时无法证明自己更新：用有时间的遥测
    if (docAtMs != null && tel.collectedAtMs <= docAtMs) {
      stats.skippedOlder += 1
      continue
    }

    const vols = indexTelemetryVolumes(tel)
    if (!vols.size) {
      stats.skippedNoTime += 1
      continue
    }

    let touched = 0
    for (const host of targets) {
      for (const disk of host.disks || []) {
        for (const logical of disk.logicalDisks || []) {
          const key = driveKeyOf(logical.deviceId)
          const tv = key ? vols.get(key) : undefined
          if (!tv) continue
          if (overlayLogical(logical, tv, tel.collectedAtMs)) touched += 1
        }
      }
    }

    // 卷记录：按「主机名唯一 + 盘符」对齐
    for (const rec of volumeRecords) {
      const src = lower(rec.sourceHost)
      if (!src || nameToHost.get(src) !== tel) continue
      const key = driveKeyOf(rec.drive) || driveKeyOf(rec?.telemetry?.deviceId)
      const tv = key ? vols.get(key) : undefined
      if (!tv) continue
      if (overlayVolumeRecord(rec, tv, tel.collectedAtMs)) touched += 1
    }

    stats.hosts += 1
    stats.entries += touched
    if (stats.newestAtMs == null || tel.collectedAtMs > stats.newestAtMs) stats.newestAtMs = tel.collectedAtMs
  }

  if (!stats.hosts) return { doc, stats }
  return { doc: { ...doc, hosts: nextHosts, volumes: nextVolumes }, stats }
}
