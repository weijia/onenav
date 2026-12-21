import { describe, expect, it } from 'vitest'
import { applyTelemetryOverlay } from './telemetryOverlay'
import { buildDiskTree, gbToBytes } from './diskTree'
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

  it('uuid 对不上：不并进同名主机，但按遥测现搭一台（骨架兜底）', () => {
    const raw = hostRaw({
      host_info: { device_uuid: 'OTHER-UUID', hostname: 'LAPTOP', device_name: 'LAPTOP' },
    })
    const doc = baseDoc()
    const { doc: next, stats } = applyTelemetryOverlay(doc, parseTelemetryHosts([raw]))
    // 文档里那台 LAPTOP 一个字都没被改（容量还是旧快照）
    expect(next.hosts![0]).toEqual(doc.hosts![0])
    expect(doc.hosts![0].disks![0].logicalDisks![0].freeSpaceGB).toBe(8.8)
    expect(next.hosts![0].telemetryOnly).toBeUndefined()
    // 多出来的是另一台，整台只有遥测
    expect(next.hosts).toHaveLength(2)
    const synth = next.hosts![1]
    expect(synth).toMatchObject({ hostId: 'other-uuid', hostname: 'LAPTOP', telemetryOnly: true })
    expect(synth.disks).toHaveLength(1)
    expect(synth.disks![0]).toMatchObject({ telemetryOnly: true, diskId: '遥测汇总' })
    expect(synth.disks![0].logicalDisks!.map((l) => l.deviceId)).toEqual(['C:', 'D:'])
    expect(stats.unmatchedHosts).toBe(1)
    expect(stats.synthesizedHosts).toBe(1)
    expect(stats.synthesizedVolumes).toBe(2)
  })

  it('文档里一台主机都没有：整页按遥测现搭，磁盘视图能出主机 / 盘 / 分区', () => {
    const { doc, stats } = applyTelemetryOverlay(null, parseTelemetryHosts([hostRaw()]))
    expect(doc.hosts).toHaveLength(1)
    expect(doc.volumes).toHaveLength(2)
    expect(stats.synthesizedHosts).toBe(1)

    const tree = buildDiskTree(doc, [])
    expect(tree.hosts).toHaveLength(1)
    expect(tree.hosts[0]).toMatchObject({ name: 'LAPTOP', telemetryOnly: true })
    const disk = tree.hosts[0].disks[0]
    expect(disk).toMatchObject({ serial: '遥测汇总', telemetryOnly: true, hasSmart: false })
    expect(disk.partitions.map((p) => p.deviceId)).toEqual(['C:', 'D:'])
    // 分区挂上了现补的卷记录（容量来自遥测，没有清单目录树）
    expect(disk.partitions[0].volumes).toHaveLength(1)
    expect(disk.partitions[0].volumes[0].telemetryOnly).toBe(true)
    expect(disk.sizeBytes).toBe(gbToBytes(475.23) + gbToBytes(100))
  })

  it('文档只登记了主机名（没有任何磁盘）：现搭一块汇总盘，不落进「无磁盘信息的主机」', () => {
    const doc = baseDoc({
      hosts: [{ hostId: 'aaaabbbb-1111-2222-3333-444455556666', hostname: 'LAPTOP' }],
      volumes: [],
    })
    const { doc: next, stats } = applyTelemetryOverlay(doc, parseTelemetryHosts([hostRaw()]))
    expect(next.hosts![0].disks).toHaveLength(1)
    expect(next.hosts![0].disks![0].telemetryOnly).toBe(true)
    expect(next.hosts![0].telemetryOnly).toBeUndefined()
    expect(stats.synthesizedVolumes).toBe(2)
    const tree = buildDiskTree(next, [])
    expect(tree.hosts).toHaveLength(1)
    expect(tree.emptyHosts).toHaveLength(0)
  })

  it('文档这台主机有盘、遥测多出一个盘符：补成「未归属的卷」，已登记的分区一条不重复', () => {
    const raw = hostRaw({
      logical_disks: [
        { DeviceID: 'C:', SizeGB: 475.23, FreeSpaceGB: 52.69, UsagePercent: 88.91 },
        { DeviceID: 'D:', SizeGB: 100, FreeSpaceGB: 10, UsagePercent: 90 },
        { DeviceID: 'E:', VolumeName: 'Backup', SizeGB: 2000, FreeSpaceGB: 1800, UsagePercent: 10 },
      ],
    })
    const { doc: next, stats } = applyTelemetryOverlay(baseDoc(), parseTelemetryHosts([raw]))
    // 文档的盘与两分区原样，E: 不塞进那块盘
    expect(next.hosts![0].disks).toHaveLength(1)
    expect(next.hosts![0].disks![0].logicalDisks!.map((l) => l.deviceId)).toEqual(['C:', 'D:'])
    expect(next.hosts![0].unassigned).toHaveLength(1)
    expect(stats.synthesizedVolumes).toBe(1)
    const tree = buildDiskTree(next, [])
    const host = tree.hosts[0]
    expect(host.disks).toHaveLength(1)
    expect(host.disks[0].partitions.map((p) => p.deviceId)).toEqual(['C:', 'D:'])
    expect(host.unassigned.map((v) => v.drive)).toEqual(['E:'])
    expect(host.unassigned[0].telemetryOnly).toBe(true)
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

describe('applyTelemetryOverlay · 按真实盘分组', () => {
  const PHYS0 = {
    DeviceID: '\\\\.\\PHYSICALDRIVE0',
    Model: 'WDC PC SN730',
    SerialNumber: '001B_448B_48B6_F5C2.',
    SizeGB: 476.94,
    InterfaceType: 'NVMe',
    MediaType: 'SSD',
    Partitions: 2,
  }
  const PHYS1 = {
    DeviceID: '\\\\.\\PHYSICALDRIVE1',
    Model: 'Samsung PSSD T7',
    SerialNumber: 'S6PENX0T',
    SizeGB: 931.51,
    InterfaceType: 'USB',
    MediaType: 'SSD',
    Partitions: 1,
  }

  it('遥测带 physical_disks：一块盘一张卡，卷按 mapping 归到各自的盘', () => {
    const raw = hostRaw({
      physical_disks: [PHYS0, PHYS1],
      logical_disks: [
        { DeviceID: 'C:', VolumeName: 'Windows', SizeGB: 475.23, FreeSpaceGB: 52.69, UsagePercent: 88.91, DriveType: 3 },
        { DeviceID: 'D:', VolumeName: 'Data', SizeGB: 931.51, FreeSpaceGB: 500, UsagePercent: 46, DriveType: 3 },
      ],
      disk_partition_mappings: [
        { PhysicalDisk: PHYS0.DeviceID, PhysicalDiskSerial: PHYS0.SerialNumber, LogicalDisk: 'C:' },
        { PhysicalDisk: PHYS1.DeviceID, PhysicalDiskSerial: PHYS1.SerialNumber, LogicalDisk: 'D:' },
      ],
    })
    const { doc, stats } = applyTelemetryOverlay(null, parseTelemetryHosts([raw]))
    const disks = doc.hosts![0].disks!
    expect(disks).toHaveLength(2)
    expect(disks.map((d) => d.diskId)).toEqual([PHYS0.SerialNumber, PHYS1.SerialNumber])
    expect(disks[0]).toMatchObject({ model: 'WDC PC SN730', telemetryOnly: true, hasSmart: false })
    expect(disks[0].capacity).toBe('477 GB')
    expect(disks.map((d) => (d.logicalDisks || []).map((l) => l.deviceId))).toEqual([['C:'], ['D:']])
    expect(stats.synthesizedDisks).toBe(2)
    expect(stats.synthesizedNets).toBe(0)

    const tree = buildDiskTree(doc, [])
    expect(tree.hosts[0].disks.map((d) => d.partitions.map((p) => p.deviceId))).toEqual([['C:'], ['D:']])
    expect(tree.hosts[0].disks[0].sizeBytes).toBe(gbToBytes(475.23))
    expect(tree.hosts[0].disks[1].sizeBytes).toBe(gbToBytes(931.51))
  })

  it('网络盘（DriveType=4 / UNC）单列，不并进任何物理盘、也不进「未归属」', () => {
    const raw = hostRaw({
      physical_disks: [PHYS0],
      logical_disks: [
        { DeviceID: 'C:', VolumeName: 'Windows', SizeGB: 475.23, FreeSpaceGB: 52.69, DriveType: 3 },
        { DeviceID: 'O:', VolumeName: 'TeraCloud', SizeGB: 1048576, FreeSpaceGB: 1000, DriveType: 4 },
        { DeviceID: '\\\\Richard\\D', VolumeName: 'share', SizeGB: 2000, FreeSpaceGB: 100 },
      ],
      disk_partition_mappings: [
        { PhysicalDiskSerial: PHYS0.SerialNumber, LogicalDisk: 'C:' },
        // 采集端就算把网络盘也映射进物理盘，也不认
        { PhysicalDiskSerial: PHYS0.SerialNumber, LogicalDisk: 'O:' },
      ],
    })
    const { doc, stats } = applyTelemetryOverlay(null, parseTelemetryHosts([raw]))
    const host = doc.hosts![0]
    expect(host.disks).toHaveLength(1)
    expect(host.disks![0].logicalDisks!.map((l) => l.deviceId)).toEqual(['C:'])
    expect(host.unassigned).toHaveLength(0)
    expect(host.nets).toHaveLength(2)
    expect(stats.synthesizedDisks).toBe(1)
    expect(stats.synthesizedNets).toBe(2)
    // 网络盘的卷记录带 network 标记
    const nets = doc.volumes!.filter((v) => v.network)
    expect(nets).toHaveLength(2)

    const tree = buildDiskTree(doc, [])
    const node = tree.hosts[0]
    expect(node.disks[0].partitions.map((p) => p.deviceId)).toEqual(['C:'])
    // nets 组按卷 ID 排序
    expect(node.nets.map((v) => v.drive)).toEqual(['\\\\Richard\\D', 'O:'])
    expect(node.nets.every((v) => v.network === true)).toBe(true)
    expect(node.unassigned).toHaveLength(0)
    // 整页容量合计只算真盘
    expect(node.disks[0].sizeBytes).toBe(gbToBytes(475.23))
  })

  it('文档里有这块盘、缺这个盘符：补到那块盘上，不落进「未归属」', () => {
    const raw = hostRaw({
      physical_disks: [PHYS0],
      logical_disks: [
        { DeviceID: 'C:', SizeGB: 475.23, FreeSpaceGB: 52.69, UsagePercent: 88.91 },
        { DeviceID: 'D:', SizeGB: 100, FreeSpaceGB: 10, UsagePercent: 90 },
        { DeviceID: 'F:', VolumeName: 'Games', SizeGB: 1000, FreeSpaceGB: 200, UsagePercent: 80 },
      ],
      disk_partition_mappings: [{ PhysicalDiskSerial: 'SN-1', LogicalDisk: 'F:' }],
    })
    const { doc, stats } = applyTelemetryOverlay(baseDoc(), parseTelemetryHosts([raw]))
    const host = doc.hosts![0]
    expect(host.disks).toHaveLength(1)
    expect(host.disks![0].logicalDisks!.map((l) => l.deviceId)).toEqual(['C:', 'D:', 'F:'])
    expect(host.unassigned).toHaveLength(0)
    expect(stats.synthesizedVolumes).toBe(1)

    const tree = buildDiskTree(doc, [])
    const disk = tree.hosts[0].disks[0]
    expect(disk.partitions.map((p) => p.deviceId)).toEqual(['C:', 'D:', 'F:'])
    expect(disk.partitions[2].volumes).toHaveLength(1)
    expect(disk.partitions[2].volumes[0].telemetryOnly).toBe(true)
  })

  it('文档已经把这个网络盘列在 nets 里：不重复补卷记录，但容量照旧覆盖', () => {
    const doc = baseDoc({
      hosts: [
        {
          hostId: 'aaaabbbb-1111-2222-3333-444455556666',
          hostname: 'LAPTOP',
          disks: [
            {
              serial: 'SN-1',
              diskId: 'SN-1',
              logicalDisks: [{ deviceId: 'C:', sizeGB: 475.23, freeSpaceGB: 8.8 }],
            },
          ],
          unassigned: [],
          nets: ['net-o'],
        },
      ],
      volumes: [
        {
          volumeId: 'net-o',
          drive: 'O:',
          sourceHost: 'LAPTOP',
          network: true,
          telemetry: { deviceId: 'O:', sizeGB: 1048576, freeSpaceGB: 10 },
        },
      ],
    })
    const raw = hostRaw({
      logical_disks: [
        { DeviceID: 'C:', SizeGB: 475.23, FreeSpaceGB: 52.69, DriveType: 3 },
        { DeviceID: 'O:', VolumeName: 'TeraCloud', SizeGB: 1048576, FreeSpaceGB: 1000, DriveType: 4 },
      ],
    })
    const { doc: next, stats } = applyTelemetryOverlay(doc, parseTelemetryHosts([raw]))
    expect(next.hosts![0].nets).toEqual(['net-o'])
    expect(next.volumes!.filter((v) => v.network)).toHaveLength(1)
    expect(stats.synthesizedNets).toBe(0)
    expect(stats.synthesizedVolumes).toBe(0)
    expect(next.volumes![0].telemetry!.freeSpaceGB).toBe(1000)

    const tree = buildDiskTree(next, [])
    expect(tree.hosts[0].nets.map((v) => v.drive)).toEqual(['O:'])
  })

  it('老上报格式（无 physical_disks）：仍是一块「遥测汇总」盘，盘的分界不猜', () => {
    const { doc } = applyTelemetryOverlay(null, parseTelemetryHosts([hostRaw()]))
    expect(doc.hosts![0].disks).toHaveLength(1)
    expect(doc.hosts![0].disks![0].diskId).toBe('遥测汇总')
    expect(doc.hosts![0].nets).toEqual([])
  })
})
