import { describe, expect, it } from 'vitest'
import { applyTelemetryOverlay } from './telemetryOverlay'
import { parseTelemetryHost, parseTelemetryHosts, parseTimeMs } from './telemetry'
import type { HostDisksDoc } from './diskTree'
/** 一份真实结构的主机明细遥测（字段名照 ufs-nodes 上报的原文，大小写不归一）。 */
function hostRaw(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    host_info: {
      device_uuid: 'AAAABBBB-1111-2222-3333-444455556666',
      device_name: 'LAPTOP',
      hostname: 'LAPTOP',
    },
    collection_time: '2026/12/20 11:46:55',
    logical_disks: [
      {
        DeviceID: 'C:',
        VolumeName: 'Windows',
        FileSystem: 'NTFS',
        SizeGB: 475.23,
        FreeSpaceGB: 52.69,
        UsedSpaceGB: 422.54,
        UsagePercent: 88.91,
        DriveType: 'Fixed',
      },
      { DeviceID: 'D:', VolumeName: 'Data', SizeGB: 100, FreeSpaceGB: 10, UsagePercent: 90 },
    ],
    ...overrides,
  }
}

/** 文档：同一台机器（hostId 是 lower(uuid)），C: 还剩 8.8 GB 的旧快照。 */
function baseDoc(overrides: Partial<HostDisksDoc> = {}): HostDisksDoc {
  return {
    version: 2,
    generatedAt: '2026-11-23T08:59:00.000Z',
    hosts: [
      {
        hostId: 'aaaabbbb-1111-2222-3333-444455556666',
        hostname: 'LAPTOP',
        disks: [
          {
            serial: 'SN-1',
            diskId: 'SN-1',
            model: 'SAMSUNG',
            logicalDisks: [
              { deviceId: 'C:', volumeName: 'Windows', fileSystem: 'NTFS', sizeGB: 475.23, freeSpaceGB: 8.8, usagePercent: 98.15 },
              { deviceId: 'D:', volumeName: 'Data', fileSystem: 'NTFS', sizeGB: 100, freeSpaceGB: 50, usagePercent: 50 },
            ],
          },
        ],
        unassigned: [],
      },
    ],
    volumes: [
      {
        volumeId: 'C:',
        drive: 'C:',
        sourceHost: 'LAPTOP',
        telemetry: { deviceId: 'C:', sizeGB: 475.23, freeSpaceGB: 8.8, usagePercent: 98.15 },
      },
      {
        volumeId: 'openlist-1',
        drive: 'openlist-1',
        sourceHost: 'LAPTOP',
        telemetry: { deviceId: 'openlist-1', sizeGB: 2000, freeSpaceGB: 1000 },
      },
    ],
    ...overrides,
  }
}

describe('parseTimeMs', () => {
  it('认得遥测里的本地时间字符串', () => {
    expect(parseTimeMs('2026/12/20 11:46:55')).toBe(new Date(2026, 11, 20, 11, 46, 55).getTime())
    expect(parseTimeMs('2026-12-20 11:46')).toBe(new Date(2026, 11, 20, 11, 46, 0).getTime())
  })

  it('认得 ISO、秒级与毫秒级时间戳', () => {
    expect(parseTimeMs('2026-11-23T08:59:00.000Z')).toBe(Date.parse('2026-11-23T08:59:00.000Z'))
    expect(parseTimeMs(1766000000)).toBe(1766000000000)
    expect(parseTimeMs(1766000000000)).toBe(1766000000000)
    expect(parseTimeMs('1766000000')).toBe(1766000000000)
  })

  it('解析不出来返回 null，不拿“现在”冒充', () => {
    expect(parseTimeMs('')).toBeNull()
    expect(parseTimeMs(null)).toBeNull()
    expect(parseTimeMs('昨天')).toBeNull()
  })
})

describe('parseTelemetryHost', () => {
  it('按原文大小写取出卷容量', () => {
    const host = parseTelemetryHost(hostRaw())
    expect(host?.uuidKey).toBe('aaaabbbb-1111-2222-3333-444455556666')
    expect(host?.volumes.map((v) => [v.deviceId, v.driveKey])).toEqual([
      ['C:', 'c:'],
      ['D:', 'd:'],
    ])
    expect(host?.volumes[0]).toMatchObject({ sizeGB: 475.23, freeSpaceGB: 52.69, usagePercent: 88.91, online: true })
    expect(host?.collectedAtMs).toBe(new Date(2026, 11, 20, 11, 46, 55).getTime())
  })

  it('没有 host_info.device_uuid 的对象不当主机明细（SMART / 心跳 / 节点控制对象）', () => {
    expect(parseTelemetryHost({ type: 'disk', collection_time: '2026/12/20 11:46:55' })).toBeNull()
    expect(parseTelemetryHost({ uuid: 'x', collection_time: '2026/12/20 11:46:55' })).toBeNull()
    expect(parseTelemetryHost(null)).toBeNull()
  })

  it('同一 uuid 多份时留采集时间更新的那份', () => {
    const older = hostRaw({ collection_time: '2026/12/01 08:00:00', logical_disks: [{ DeviceID: 'C:', SizeGB: 100, FreeSpaceGB: 1 }] })
    const newer = hostRaw()
    const hosts = parseTelemetryHosts([older, newer])
    expect(hosts).toHaveLength(1)
    expect(hosts[0].volumes[0].freeSpaceGB).toBe(52.69)
  })
})

describe('applyTelemetryOverlay', () => {
  it('遥测比文档新：覆盖逻辑盘与卷记录的容量，并打采集时间标记', () => {
    const { doc, stats } = applyTelemetryOverlay(baseDoc(), parseTelemetryHosts([hostRaw()]))
    const logical = doc.hosts![0].disks![0].logicalDisks![0]
    expect(logical.freeSpaceGB).toBe(52.69)
    expect(logical.usagePercent).toBe(88.91)
    expect(logical.telemetryAtMs).toBe(new Date(2026, 11, 20, 11, 46, 55).getTime())
    const rec = doc.volumes![0].telemetry!
    expect(rec.freeSpaceGB).toBe(52.69)
    expect(rec.telemetryAtMs).toBe(new Date(2026, 11, 20, 11, 46, 55).getTime())
    expect(stats.hosts).toBe(1)
    // C: / D: 两条逻辑盘 + C: 这条卷记录
    expect(stats.entries).toBe(3)
  })

  it('遥测比文档旧：一个字都不改', () => {
    const raw = hostRaw({ collection_time: '2026/11/01 08:00:00' })
    const doc = baseDoc()
    const { doc: next, stats } = applyTelemetryOverlay(doc, parseTelemetryHosts([raw]))
    expect(next).toBe(doc)
    expect(doc.hosts![0].disks![0].logicalDisks![0].freeSpaceGB).toBe(8.8)
    expect(stats.skippedOlder).toBe(1)
    expect(stats.hosts).toBe(0)
  })

  it('遥测没有采集时间：无法比新旧，保留文档', () => {
    const raw = hostRaw({ collection_time: undefined, last_updated: undefined })
    const doc = baseDoc()
    const { doc: next, stats } = applyTelemetryOverlay(doc, parseTelemetryHosts([raw]))
    expect(next).toBe(doc)
    expect(stats.skippedNoTime).toBe(1)
  })

  it('文档没有 generatedAt：用有时间戳的遥测', () => {
    const doc0 = baseDoc()
    delete doc0.generatedAt
    const { doc } = applyTelemetryOverlay(doc0, parseTelemetryHosts([hostRaw()]))
    expect(doc.hosts![0].disks![0].logicalDisks![0].freeSpaceGB).toBe(52.69)
  })

  it('遥测缺字段时保留文档原值，不写 0', () => {
    const raw = hostRaw({ logical_disks: [{ DeviceID: 'C:', FreeSpaceGB: 52.69 }] })
    const { doc } = applyTelemetryOverlay(baseDoc(), parseTelemetryHosts([raw]))
    const logical = doc.hosts![0].disks![0].logicalDisks![0]
    expect(logical.freeSpaceGB).toBe(52.69)
    expect(logical.sizeGB).toBe(475.23)
    expect(logical.usagePercent).toBe(98.15)
  })

  it('对不上的主机（uuid 不同）不动，也不按主机名猜', () => {
    const raw = hostRaw({
      host_info: { device_uuid: 'OTHER-UUID', hostname: 'LAPTOP', device_name: 'LAPTOP' },
    })
    const doc = baseDoc()
    const { doc: next, stats } = applyTelemetryOverlay(doc, parseTelemetryHosts([raw]))
    expect(next).toBe(doc)
    expect(stats.unmatchedHosts).toBe(1)
  })

  it('没有盘符的卷（openlist-*）不动', () => {
    const raw = hostRaw({
      logical_disks: [{ DeviceID: 'openlist-1', SizeGB: 9999, FreeSpaceGB: 9, UsagePercent: 99 }],
    })
    const { doc } = applyTelemetryOverlay(baseDoc(), parseTelemetryHosts([raw]))
    expect(doc.volumes![1].telemetry!.sizeGB).toBe(2000)
    expect(doc.volumes![1].telemetry!.freeSpaceGB).toBe(1000)
  })

  it('不修改入参（页面里的缓存与 memo 保持原样）', () => {
    const doc = baseDoc()
    applyTelemetryOverlay(doc, parseTelemetryHosts([hostRaw()]))
    expect(doc.hosts![0].disks![0].logicalDisks![0].freeSpaceGB).toBe(8.8)
    expect(doc.volumes![0].telemetry!.freeSpaceGB).toBe(8.8)
  })

  it('遥测把卷标成离线：文档的 online 跟着变成 false（容量照旧覆盖）', () => {
    const raw = hostRaw({
      logical_disks: [{ DeviceID: 'C:', SizeGB: 475.23, FreeSpaceGB: 52.69, UsagePercent: 88.91, Online: false }],
    })
    const { doc } = applyTelemetryOverlay(baseDoc(), parseTelemetryHosts([raw]))
    const logical = doc.hosts![0].disks![0].logicalDisks![0]
    expect(logical.online).toBe(false)
    expect(logical.freeSpaceGB).toBe(52.69)
  })

  it('文档为空 / 遥测为空都安全', () => {
    expect(applyTelemetryOverlay(null, []).doc).toEqual({})
    expect(applyTelemetryOverlay(baseDoc(), []).doc.generatedAt).toBe('2026-11-23T08:59:00.000Z')
  })
})
