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
//
// 骨架兜底（文档里没有 zip-browser 的扫描结果时，磁盘视图不能是空的）：
// - 遥测带 `physical_disks` / `disk_partition_mappings` 时按**真实盘**分组：一块盘一张卡，
//   卡上只有映射到它的分区；不再把一台主机的所有卷塞进同一块假盘。
// - 遥测只有逻辑卷（老上报格式）时，才退回「一块汇总盘」：这时盘的分界确实无从得知。
// - 网络盘（DriveType=4 / UNC 挂载）没有物理盘，单列到主机的「网络盘」组，不进任何盘卡。
// - 文档里没有这台主机（uuid 对不上任何 hostId）→ 按上面两条整台现搭，只补这一台，
//   不碰文档里已有的主机；不按主机名并进同名主机。
// - 文档里有这台主机、但这条盘符没登记 → 补一条卷记录：主机连盘都没有时现搭汇总盘，
//   已有盘且盘符能对上那块盘时挂到该盘，否则挂进「未归属的卷」，文档已登记的分区/卷一个不改。
// - 现搭的东西都带 telemetryOnly 标记，页面上写明「仅遥测 · 无 SN / SMART」。

import type { HostDisksDoc, RawDisk, RawHost, RawLogicalDisk, RawVolume } from './diskTree'
import { driveKeyOf } from './diskTree'
import type { TelemetryHost, TelemetryPhysicalDisk, TelemetryVolume } from './telemetry'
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
  /** 文档里没有、用遥测现搭骨架的主机台数 */
  synthesizedHosts: number
  /** 现搭骨架补出来的卷记录条数（含挂到已有主机上的未映射卷与网络盘） */
  synthesizedVolumes: number
  /** 现搭骨架补出来的物理盘块数 */
  synthesizedDisks: number
  /** 单列出来的网络盘（本地挂载）条数 */
  synthesizedNets: number
  /** 本次真正用到的遥测里最新的采集时间 */
  newestAtMs: number | null
}

export interface TelemetryOverlayResult {
  doc: HostDisksDoc
  stats: TelemetryOverlayStats
}

/** 现搭盘的显示名：遥测只到逻辑卷这一层、没有物理盘明细时的兜底。 */
const SYNTHETIC_DISK_LABEL = '遥测汇总'

const lower = (v: unknown): string => (typeof v === 'string' ? v.trim().toLowerCase() : '')
const plain = (v: unknown): string => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim())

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

/** 现补卷记录的 volumeId：带遥测来源前缀，绝不与清单/文档里的卷 ID 撞。 */
function syntheticVolumeId(tel: TelemetryHost, vol: TelemetryVolume): string {
  return `telemetry:${tel.uuidKey}:${vol.driveKey || lower(vol.deviceId)}`
}

function syntheticLogicalDisk(vol: TelemetryVolume, atMs: number | null): RawLogicalDisk {
  return {
    deviceId: vol.deviceId,
    volumeName: vol.volumeName,
    sizeGB: vol.sizeGB ?? undefined,
    freeSpaceGB: vol.freeSpaceGB ?? undefined,
    usagePercent: vol.usagePercent ?? undefined,
    online: vol.online,
    telemetryAtMs: atMs ?? undefined,
  }
}

function syntheticVolumeRecord(tel: TelemetryHost, vol: TelemetryVolume): RawVolume {
  return {
    volumeId: syntheticVolumeId(tel, vol),
    drive: vol.deviceId,
    sourceHost: tel.hostname || tel.deviceName,
    telemetryOnly: true,
    telemetry: {
      deviceId: vol.deviceId,
      volumeName: vol.volumeName,
      hostname: tel.hostname,
      sizeGB: vol.sizeGB ?? undefined,
      freeSpaceGB: vol.freeSpaceGB ?? undefined,
      usagePercent: vol.usagePercent ?? undefined,
      online: vol.online,
      telemetryAtMs: tel.collectedAtMs ?? undefined,
    },
  }
}

/** 用遥测现搭一块「汇总盘」：分区就是这台主机上报的逻辑卷。老上报格式（无物理盘明细）才用。 */
function syntheticDisk(tel: TelemetryHost, vols: TelemetryVolume[]): RawDisk {
  return {
    serial: '',
    diskId: SYNTHETIC_DISK_LABEL,
    model: '',
    capacity: '',
    health: '',
    hasSmart: false,
    manual: false,
    telemetryOnly: true,
    logicalDisks: vols.map((vol) => syntheticLogicalDisk(vol, tel.collectedAtMs)),
    volumes: vols.map((vol) => syntheticVolumeId(tel, vol)),
  }
}

/** 物理盘在遥测里的键：SN 优先（mapping 也按 SN 指），回退设备 ID。 */
function physicalDiskKey(phys: TelemetryPhysicalDisk): string {
  return lower(phys.serial) || lower(phys.deviceId)
}

/** 遥测卷归到哪块盘：网络盘一律不归盘，其余按 mapping 指的序列号。 */
function volumeDiskKey(vol: TelemetryVolume): string {
  return vol.network ? '' : lower(vol.diskSerial)
}

interface VolumeGroups {
  /** 按物理盘键分组 */
  byDisk: Map<string, TelemetryVolume[]>
  /** 没有盘归属、也不是网络盘的（openlist 路径式卷、老格式没有 mapping 的卷） */
  loose: TelemetryVolume[]
  /** 网络盘（本地挂载）：没有物理盘 */
  nets: TelemetryVolume[]
}

function groupVolumes(tel: TelemetryHost): VolumeGroups {
  const byDisk = new Map<string, TelemetryVolume[]>()
  const loose: TelemetryVolume[] = []
  const nets: TelemetryVolume[] = []
  for (const vol of tel.volumes) {
    if (vol.network) {
      nets.push(vol)
      continue
    }
    const key = volumeDiskKey(vol)
    if (!key) {
      loose.push(vol)
      continue
    }
    const list = byDisk.get(key)
    if (list) list.push(vol)
    else byDisk.set(key, [vol])
  }
  return { byDisk, loose, nets }
}

/**
 * 按遥测上报的物理盘现搭一块盘：SN / 型号 / 接口来自 `physical_disks`，
 * 分区只放映射到它的卷。盘是真的，只是没有 SMART / 温度。
 */
function syntheticDiskOf(
  tel: TelemetryHost,
  phys: TelemetryPhysicalDisk,
  vols: TelemetryVolume[],
): RawDisk {
  const serial = plain(phys.serial) || plain(phys.deviceId) || SYNTHETIC_DISK_LABEL
  return {
    serial,
    diskId: serial,
    deviceId: plain(phys.deviceId),
    model: plain(phys.model),
    capacity: typeof phys.sizeGB === 'number' && phys.sizeGB > 0 ? `${Math.round(phys.sizeGB)} GB` : '',
    health: '',
    hasSmart: false,
    manual: false,
    telemetryOnly: true,
    mediaType: plain(phys.mediaType),
    interfaceType: plain(phys.interfaceType),
    logicalDisks: vols.map((vol) => syntheticLogicalDisk(vol, tel.collectedAtMs)),
    volumes: vols.map((vol) => syntheticVolumeId(tel, vol)),
  }
}

/** 网络盘卷记录：只有容量，标记 network，渲染层据此单列、并且不计入整页合计。 */
function networkVolumeRecord(tel: TelemetryHost, vol: TelemetryVolume): RawVolume {
  return { ...syntheticVolumeRecord(tel, vol), network: true }
}

/** 在文档的某块盘里按盘符找逻辑分区。 */
function findLogical(disk: RawDisk, vol: TelemetryVolume): RawLogicalDisk | undefined {
  const key = vol.driveKey
  if (!key) return undefined
  return (disk.logicalDisks || []).find((l) => driveKeyOf(l.deviceId) === key)
}

/** 文档里按 SN / 盘 ID / 设备 ID / 别名找盘（遥测 mapping 只认 SN，这里把口径放宽）。 */
function findDocDisk(hosts: RawHost[], key: string): RawDisk | null {
  const k = lower(key)
  if (!k) return null
  for (const host of hosts) {
    for (const disk of host.disks || []) {
      const ids = [disk.serial, disk.diskId, disk.deviceId, ...(disk.aliasIds || [])]
        .map(lower)
        .filter(Boolean)
      if (ids.includes(k)) return disk
    }
  }
  return null
}

/**
 * 应用遥测覆盖。不修改入参（深拷贝 hosts / volumes 里需要改的条目），返回新文档与统计。
 * 文档里缺主机 / 缺卷时按遥测现搭骨架补上（见文件头「骨架兜底」）。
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
    synthesizedHosts: 0,
    synthesizedVolumes: 0,
    synthesizedDisks: 0,
    synthesizedNets: 0,
    newestAtMs: null,
  }
  if (!telemetryHosts?.length) return { doc: doc || {}, stats }

  const base: HostDisksDoc = doc && typeof doc === 'object' && !Array.isArray(doc) ? doc : {}
  const docAtMs = parseTimeMs(base.generatedAt)
  // 深拷贝需要改的部分：主机 → 磁盘 → 逻辑盘；以及 volumes 里的 telemetry
  const nextHosts: RawHost[] = (base.hosts || []).map((h) => ({
    ...h,
    disks: (h.disks || []).map((d) => ({ ...d, logicalDisks: (d.logicalDisks || []).map((l) => ({ ...l })) })),
  }))
  const nextVolumes: RawVolume[] = (base.volumes || []).map((v) =>
    v?.telemetry ? { ...v, telemetry: { ...v.telemetry } } : { ...v },
  )
  let dirty = false

  // 改的是副本，按 uuid 建索引（同一 uuid 可能被拆成两条，全部命中；别把同一条记两遍）
  const targetByUuid = new Map<string, RawHost[]>()
  for (const h of nextHosts) {
    for (const key of [lower(h.hostId), lower(h.deviceUuid)]) {
      if (!key) continue
      const list = targetByUuid.get(key) || []
      if (!list.includes(h)) list.push(h)
      targetByUuid.set(key, list)
    }
  }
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
  const findVolumeRecord = (id: string): RawVolume | null => {
    const key = lower(id)
    if (!key) return null
    return nextVolumes.find((v) => lower(v?.volumeId) === key) || null
  }

  for (const tel of telemetryHosts) {
    const targets = targetByUuid.get(tel.uuidKey)
    if (!targets?.length) {
      stats.unmatchedHosts += 1
      // 骨架兜底：uuid 对不上任何文档主机 → 这一台整台按遥测现搭。
      // 不按主机名并进同名主机（那是在猜，猜错就是串机）。
      if (!tel.volumes.length && !tel.disks.length) continue
      const groups = groupVolumes(tel)
      const disks: RawDisk[] = []
      const onDisk: TelemetryVolume[] = []
      const seenDisks = new Set<string>()
      for (const phys of tel.disks) {
        const key = physicalDiskKey(phys)
        if (!key || seenDisks.has(key)) continue
        seenDisks.add(key)
        const vols = groups.byDisk.get(key) || []
        disks.push(syntheticDiskOf(tel, phys, vols))
        onDisk.push(...vols)
      }
      // mapping 指到一块 physical_disks 里没列的盘：按序列号现搭，至少别把卷丢掉
      for (const [key, vols] of groups.byDisk) {
        if (seenDisks.has(key)) continue
        seenDisks.add(key)
        const serial = plain(vols[0]?.diskSerial) || key
        disks.push(
          syntheticDiskOf(
            tel,
            { deviceId: '', serial, model: '', sizeGB: null, interfaceType: '', mediaType: '', partitions: null, online: true },
            vols,
          ),
        )
        onDisk.push(...vols)
      }
      const rest: TelemetryVolume[] = []
      if (!disks.length && groups.loose.length) {
        // 老上报格式：没有 physical_disks 也没有 mapping，盘的分界确实不知道，只能一块汇总盘
        disks.push(syntheticDisk(tel, groups.loose))
        onDisk.push(...groups.loose)
      } else {
        rest.push(...groups.loose)
      }
      const netRecs = groups.nets.map((vol) => networkVolumeRecord(tel, vol))
      const restRecs = rest.map((vol) => syntheticVolumeRecord(tel, vol))
      nextHosts.push({
        hostId: tel.uuidKey,
        deviceUuid: tel.uuid,
        hostname: tel.hostname,
        deviceName: tel.deviceName,
        local: false,
        telemetryOnly: true,
        disks,
        unassigned: restRecs.map((rec) => plain(rec.volumeId)),
        nets: netRecs.map((rec) => plain(rec.volumeId)),
      })
      nextVolumes.push(...onDisk.map((vol) => syntheticVolumeRecord(tel, vol)), ...restRecs, ...netRecs)
      stats.synthesizedHosts += 1
      stats.synthesizedDisks += disks.length
      stats.synthesizedVolumes += onDisk.length + restRecs.length + netRecs.length
      stats.synthesizedNets += netRecs.length
      dirty = true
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

    // 卷记录：按「主机名唯一 + 盘符」对齐（现补出来的记录已自带遥测数字，不再参与）
    for (const rec of nextVolumes) {
      if (rec.telemetryOnly) continue
      const src = lower(rec.sourceHost)
      if (!src || nameToHost.get(src) !== tel) continue
      const key = driveKeyOf(rec.drive) || driveKeyOf(rec?.telemetry?.deviceId)
      const tv = key ? vols.get(key) : undefined
      if (!tv) continue
      if (overlayVolumeRecord(rec, tv, tel.collectedAtMs)) touched += 1
    }

    // 骨架兜底 2/3：遥测里有、文档里这台主机没登记的盘符
    const known = new Set<string>()
    const noteDrive = (key: string | null) => {
      if (key) known.add(key)
    }
    for (const host of targets) {
      const names = new Set([lower(host.hostname), lower(host.deviceName)])
      for (const disk of host.disks || []) {
        for (const logical of disk.logicalDisks || []) noteDrive(driveKeyOf(logical.deviceId))
        for (const item of disk.volumes || []) {
          const id = plain(typeof item === 'string' ? item : item?.volumeId)
          const rec = findVolumeRecord(id)
          noteDrive(driveKeyOf(rec?.drive))
          noteDrive(driveKeyOf(rec?.telemetry?.deviceId))
        }
      }
      for (const id of host.unassigned || []) {
        const rec = findVolumeRecord(plain(id))
        noteDrive(driveKeyOf(rec?.drive))
        noteDrive(driveKeyOf(rec?.telemetry?.deviceId))
      }
      for (const id of host.nets || []) {
        const rec = findVolumeRecord(plain(id))
        noteDrive(driveKeyOf(rec?.drive))
      }
      if (!names.size) continue
      for (const rec of nextVolumes) {
        if (!names.has(lower(rec.sourceHost))) continue
        noteDrive(driveKeyOf(rec.drive))
        noteDrive(driveKeyOf(rec?.telemetry?.deviceId))
      }
    }
    // 没有盘符的卷不参与：文档本来就不按盘符登记它们，硬塞只会造重复
    const leftovers = [...vols.values()].filter((v) => v.driveKey != null && !known.has(v.driveKey))
    if (leftovers.length) {
      const primary = targets[0]
      const diskRecs: RawVolume[] = []
      const netRecs: RawVolume[] = []
      const rest: Array<{ vol: TelemetryVolume; rec: RawVolume }> = []
      for (const vol of leftovers) {
        if (vol.network) {
          netRecs.push(networkVolumeRecord(tel, vol))
          continue
        }
        // mapping 指到文档里已有的某块盘 → 补到那块盘上，而不是笼统丢进「未归属」
        const disk = vol.diskSerial ? findDocDisk(targets, vol.diskSerial) : null
        if (!disk) {
          rest.push({ vol, rec: syntheticVolumeRecord(tel, vol) })
          continue
        }
        const rec = syntheticVolumeRecord(tel, vol)
        if (!findLogical(disk, vol)) {
          disk.logicalDisks = [...(disk.logicalDisks || []), syntheticLogicalDisk(vol, tel.collectedAtMs)]
        }
        const listed = new Set((disk.volumes || []).map((x) => lower(typeof x === 'string' ? x : x?.volumeId)))
        if (!listed.has(lower(plain(rec.volumeId)))) disk.volumes = [...(disk.volumes || []), plain(rec.volumeId)]
        diskRecs.push(rec)
      }
      const restRecs: RawVolume[] = []
      if (rest.length) {
        if (!(primary.disks || []).length) {
          // 文档只登记了主机名、没有任何磁盘：现搭一块汇总盘，否则这些卷只能挂在「未归属」里
          primary.disks = [syntheticDisk(tel, rest.map((item) => item.vol))]
          diskRecs.push(...rest.map((item) => item.rec))
          stats.synthesizedDisks += 1
        } else {
          const existing = new Set((primary.unassigned || []).map((id) => lower(id)))
          const extra = rest.map((item) => plain(item.rec.volumeId)).filter((id) => id && !existing.has(lower(id)))
          if (extra.length) primary.unassigned = [...(primary.unassigned || []), ...extra]
          restRecs.push(...rest.map((item) => item.rec))
        }
      }
      nextVolumes.push(...diskRecs, ...restRecs, ...netRecs)
      if (netRecs.length) {
        const existingNets = new Set((primary.nets || []).map((id) => lower(id)))
        const extraNets = netRecs
          .map((rec) => plain(rec.volumeId))
          .filter((id) => id && !existingNets.has(lower(id)))
        if (extraNets.length) primary.nets = [...(primary.nets || []), ...extraNets]
      }
      stats.synthesizedVolumes += diskRecs.length + restRecs.length + netRecs.length
      stats.synthesizedNets += netRecs.length
      dirty = true
    }

    stats.hosts += 1
    stats.entries += touched
    if (stats.newestAtMs == null || tel.collectedAtMs > stats.newestAtMs) stats.newestAtMs = tel.collectedAtMs
  }

  if (!dirty && !stats.hosts) return { doc: base, stats }
  return { doc: { ...base, hosts: nextHosts, volumes: nextVolumes }, stats }
}
