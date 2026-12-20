// 磁盘视图的遥测层：从 RemoteStorage 的 `ufs-nodes/{device_uuid}_disks.json` 读「每台主机、
// 每个逻辑卷」的容量 / 剩余 / 占用百分比，作为数据组文档（host-disks.v2.json）的更新来源。
//
// 为什么需要它：文档只在 zip-browser「主机磁盘 → 写回」时才重写，是写回那一刻的快照；
// 遥测则是每台机自己持续上报的。两边都带时间（文档 generatedAt / 遥测 collection_time），
// 所以磁盘视图按「谁的这一份更新」取数，不设过期阈值。
//
// 只读、不写回；读不到（未连 RS / 令牌缺 ufs-nodes 权限 / 网络失败）由调用方降级为「只用文档」。

import { fetchUfsNodesRaw, RsAuthError, RsNotConnectedError } from '@/lib/ufs-nodes'
import { driveKeyOf } from './diskTree'

export interface TelemetryVolume {
  /** 原样的盘符 / 设备 ID（`C:`、`/93R7SZ7KS/0` …） */
  deviceId: string
  /** 严格盘符归一后的键（`c:`）；不是盘符时为 null */
  driveKey: string | null
  volumeName: string
  sizeGB: number | null
  freeSpaceGB: number | null
  usagePercent: number | null
  online: boolean
}

export interface TelemetryHost {
  uuid: string
  /** 小写 uuid：与文档 hosts[].hostId（zip-browser 写的是 lower(uuid)）对齐用 */
  uuidKey: string
  hostname: string
  deviceName: string
  /** 采集时间（毫秒）；解析不出来时为 null */
  collectedAtMs: number | null
  /** 采集时间原文（展示用） */
  collectedAtText: string
  volumes: TelemetryVolume[]
}

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim())

function asNumber(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v)
  return null
}

/**
 * 时间解析：遥测里既可能是 `2026/12/20 11:46:55`（本地时间字符串），
 * 也可能是 ISO 字符串或秒/毫秒时间戳。解析不出来返回 null，绝不猜一个「现在」。
 */
export function parseTimeMs(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value < 1e12 ? value * 1000 : value
  }
  const s = text(value)
  if (!s) return null
  if (/^\d+(\.\d+)?$/.test(s)) {
    const n = Number(s)
    if (!Number.isFinite(n)) return null
    return n < 1e12 ? n * 1000 : n
  }
  const local = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(s)
  if (local) {
    const [, y, mo, d, h, mi, se] = local
    const ms = new Date(
      Number(y),
      Number(mo) - 1,
      Number(d),
      Number(h || 0),
      Number(mi || 0),
      Number(se || 0),
    ).getTime()
    return Number.isFinite(ms) ? ms : null
  }
  const parsed = Date.parse(s)
  return Number.isFinite(parsed) ? parsed : null
}

/**
 * 解析一份 `{uuid}_disks.json`。没有 `host_info.device_uuid` 的（SMART / 心跳 / 节点控制对象）
 * 一律返回 null——磁盘视图只按主机明细取数。
 */
export function parseTelemetryHost(raw: unknown): TelemetryHost | null {
  const o = (raw ?? null) as Record<string, unknown> | null
  if (!o || typeof o !== 'object' || Array.isArray(o)) return null
  if (text(o['type']) === 'disk') return null
  const info = o['host_info'] as Record<string, unknown> | undefined
  if (!info || typeof info !== 'object') return null
  const uuid = text(info['device_uuid'])
  if (!uuid) return null

  const collectedAtText = text(o['collection_time']) || text(o['last_updated'])
  const list = Array.isArray(o['logical_disks']) ? (o['logical_disks'] as Record<string, unknown>[]) : []
  const volumes: TelemetryVolume[] = []
  for (const l of list) {
    if (!l || typeof l !== 'object') continue
    const deviceId = text(l['DeviceID'])
    if (!deviceId) continue
    volumes.push({
      deviceId,
      driveKey: driveKeyOf(deviceId),
      volumeName: text(l['VolumeName']),
      sizeGB: asNumber(l['SizeGB']),
      freeSpaceGB: asNumber(l['FreeSpaceGB']),
      usagePercent: asNumber(l['UsagePercent']),
      online: l['Online'] !== false,
    })
  }

  return {
    uuid,
    uuidKey: uuid.toLowerCase(),
    hostname: text(info['hostname']),
    deviceName: text(info['device_name']),
    collectedAtMs: parseTimeMs(collectedAtText),
    collectedAtText,
    volumes,
  }
}

/** 批量解析；同一 uuid 出现多份时留采集时间更新的那份。 */
export function parseTelemetryHosts(raws: unknown[]): TelemetryHost[] {
  const byUuid = new Map<string, TelemetryHost>()
  for (const raw of raws || []) {
    const host = parseTelemetryHost(raw)
    if (!host) continue
    const prev = byUuid.get(host.uuidKey)
    if (!prev || (host.collectedAtMs ?? 0) >= (prev.collectedAtMs ?? 0)) byUuid.set(host.uuidKey, host)
  }
  return [...byUuid.values()]
}

export interface TelemetryLoadResult {
  hosts: TelemetryHost[]
  /** 本次读到的原文（给 IndexedDB 缓存用；失败时为空数组） */
  raws: unknown[]
  /** 读取失败的原因（未连接 / 缺权限 / 网络）：调用方据此降级，不抛错 */
  error: string
}

/** 拉一次遥测；各类失败都收成 error 文本，不抛错（页面据此回退到只用文档）。 */
export async function fetchTelemetryHosts(): Promise<TelemetryLoadResult> {
  try {
    const raws = await fetchUfsNodesRaw()
    return { hosts: parseTelemetryHosts(raws), raws, error: '' }
  } catch (e) {
    if (e instanceof RsNotConnectedError) return { hosts: [], raws: [], error: '未连接 RemoteStorage' }
    if (e instanceof RsAuthError) return { hosts: [], raws: [], error: e.message }
    return { hosts: [], raws: [], error: e instanceof Error ? e.message : String(e) }
  }
}
