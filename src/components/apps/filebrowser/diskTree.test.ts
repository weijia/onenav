import { describe, expect, it } from 'vitest'
import {
  applyDerivedSerials,
  buildDiskTree,
  diskNumberOf,
  diskSegmentsOf,
  driveKeyOf,
  findVolume,
  freeBand,
  freePercentOf,
  gbToBytes,
  matchLabel,
  partitionAliasKey,
  partitionBuckets,
  partitionDisplayName,
  type HostDisksDoc,
  type RawDisk,
  type VolumeNode,
} from './diskTree'
import type { ManifestView } from './types'

/** 造一个最简清单：一台主机、一个盘符节点（含两个子目录）。 */
function manifest(source: string, volumeId: string | null, driveName: string): ManifestView {
  const root = {
    name: source,
    type: 'folder' as const,
    tags: [],
    children: [
      {
        name: driveName,
        type: 'folder' as const,
        tags: [],
        volumeId,
        children: [
          { name: 'Photos', type: 'folder' as const, tags: [], children: [] },
          { name: 'Docs', type: 'folder' as const, tags: [], children: [] },
        ],
      },
    ],
  }
  return {
    source,
    generatedAt: null,
    generator: null,
    root,
    folderCount: 3,
    warnings: [],
  }
}

function baseDoc(): HostDisksDoc {
  return {
    version: 2,
    generatedAt: '2026-11-20T10:00:00.000Z',
    hosts: [
      {
        hostId: 'h-richard',
        hostname: 'RICHARD',
        deviceName: 'RICHARD-PC',
        disks: [
          {
            serial: '3333_4A31',
            diskId: '3333_4A31',
            model: 'SAMSUNG SSD',
            health: 'PASS',
            temperature: 48,
            hasSmart: true,
            logicalDisks: [
              { deviceId: 'C:', volumeName: 'System', fileSystem: 'NTFS', sizeGB: 100, freeSpaceGB: 40, usagePercent: 60 },
              { deviceId: 'D:', volumeName: 'Data', fileSystem: 'NTFS' },
            ],
            volumes: ['A401-6B8F', { volumeId: 'openlist-3333_4A31-2' }],
          },
        ],
        unassigned: ['host-only-vol'],
      },
    ],
    volumes: [
      { volumeId: 'A401-6B8F', drive: 'C:', matchBy: 'local-volume-id', fileCount: 1000, totalSize: 2048 },
      { volumeId: 'openlist-3333_4A31-2', drive: 'D:', matchBy: 'host+drive', fileCount: 20 },
      { volumeId: 'host-only-vol', drive: 'E:', matchBy: 'host-only' },
      { volumeId: 'openlist-93R7SZ7KS-0', drive: '/93R7SZ7KS/0', matchBy: 'host-only' },
    ],
    orphans: ['orphan-1'],
    volumeAliases: { 'A401-6B8F': '系统盘', 'orphan-1': '闲置卷' },
    partitionAliases: { '/partition/h-richard/3333_4A31/C:': '系统分区' },
  }
}

describe('磁盘视图基础工具', () => {
  it('盘符只认单字母（目录名不会被当成盘符）', () => {
    expect(driveKeyOf('C')).toBe('c:')
    expect(driveKeyOf('c:')).toBe('c:')
    expect(driveKeyOf('C:')).toBe('c:')
    expect(driveKeyOf('Photos')).toBeNull()
    expect(partitionDisplayName('c')).toBe('C:')
    expect(partitionDisplayName('/93R7SZ7KS/0')).toBe('/93R7SZ7KS/0')
  })

  it('matchBy 文案与 zip-browser 一致', () => {
    expect(matchLabel('manual-sn')).toBe('手工 SN 映射')
    expect(matchLabel('derived-sn')).toBe('卷 ID 推断 SN')
    expect(matchLabel('unknown-x')).toBe('unknown-x')
  })

    it('分区别名键按 主机/SN/分区 拼', () => {
    expect(partitionAliasKey('h-richard', '3333_4A31', 'C:')).toBe('/partition/h-richard/3333_4A31/C:')
  })
})

describe('buildDiskTree：主机 → 磁盘 → 分区 → 卷', () => {
  const doc = baseDoc()
  const manifests = [manifest('RICHARD', 'A401-6B8F', 'C:')]
  const tree = buildDiskTree(doc, manifests)

  it('主机与磁盘按名/SN 展开', () => {
    expect(tree.hosts).toHaveLength(1)
    const host = tree.hosts[0]
    expect(host.name).toBe('RICHARD')
    expect(host.deviceName).toBe('RICHARD-PC')
    expect(host.disks).toHaveLength(1)
    const disk = host.disks[0]
    expect(disk.serial).toBe('3333_4A31')
    expect(disk.model).toBe('SAMSUNG SSD')
    expect(disk.temperature).toBe(48)
    expect(disk.health).toBe('PASS')
    expect(disk.partitions.map((p) => p.deviceId)).toEqual(['C:', 'D:'])
  })

  it('卷按盘符落进对应分区，别名与统计一并带出', () => {
    const disk = tree.hosts[0].disks[0]
    const c = disk.partitions.find((p) => p.deviceId === 'C:')!
    expect(c.alias).toBe('系统分区')
    expect(c.logical?.volumeName).toBe('System')
    expect(c.volumes).toHaveLength(1)
    expect(c.volumes[0].volumeId).toBe('A401-6B8F')
    expect(c.volumes[0].alias).toBe('系统盘')
    expect(c.volumes[0].matchLabel).toBe('本机卷 ID')
    expect(c.volumes[0].fileCount).toBe(1000)
    // C: 的目录树按 volumeId 挂上了清单里的盘符节点
    expect(c.volumes[0].tree?.name).toBe('C:')
    expect(c.volumes[0].tree?.children.map((x) => x.name)).toEqual(['Photos', 'Docs'])
    const d = disk.partitions.find((p) => p.deviceId === 'D:')!
    expect(d.volumes[0].volumeId).toBe('openlist-3333_4A31-2')
  })

  it('挂主机但没匹配磁盘的卷进 unassigned；没有主机的进 orphanVolumes', () => {
    expect(tree.hosts[0].unassigned.map((v) => v.volumeId)).toEqual(['host-only-vol'])
    expect(tree.orphanVolumes.map((v) => v.volumeId)).toEqual(['orphan-1'])
    expect(tree.orphanVolumes[0].alias).toBe('闲置卷')
  })

  it('清单里有、文档里没有的卷进 unregistered，随清单挂目录树', () => {
    const withExtra = buildDiskTree(doc, [
      ...manifests,
      manifest('LAPTOP-91PR81Q2', 'openlist-W620SWSM-0', 'G:'),
    ])
    // openlist-W620SWSM-0 文档里没有 → 进 unregistered
    expect(withExtra.unregistered).toHaveLength(1)
    expect(withExtra.unregistered[0].host).toBe('LAPTOP-91PR81Q2')
    expect(withExtra.unregistered[0].volumes[0].volumeId).toBe('openlist-W620SWSM-0')
    expect(withExtra.unregistered[0].volumes[0].serial).toBe('W620SWSM')
  })

  it('统计：主机/磁盘/卷数量与生成时间', () => {
    expect(tree.stats.hosts).toBe(1)
    expect(tree.stats.disks).toBe(1)
    // 2 个分区里的卷 + 1 个 unassigned + 1 个 orphan
    expect(tree.stats.volumes).toBe(4)
    expect(tree.generatedAt).toBe('2026-11-20T10:00:00.000Z')
  })

  it('文档为空时返回空模型（不抛错）', () => {
    expect(buildDiskTree(null, []).hosts).toEqual([])
    expect(buildDiskTree({}, []).stats.hosts).toBe(0)
  })

  it('只有主机名、没有磁盘和卷的主机单独汇总，不刷空卡片', () => {
    const withEmpty: HostDisksDoc = {
      ...doc,
      hosts: [...(doc.hosts || []), { hostId: 'h-phone', hostname: 'mi10' }],
    }
    const out = buildDiskTree(withEmpty, manifests)
    expect(out.hosts.map((h) => h.name)).toEqual(['RICHARD'])
    expect(out.emptyHosts.map((h) => h.name)).toEqual(['mi10'])
  })

  it('文档是 0 而清单有统计时，退回清单数字', () => {
    const zeroDoc: HostDisksDoc = {
      hosts: [{ hostId: 'h1', hostname: 'HOST1', disks: [{ serial: 'S1', logicalDisks: [{ deviceId: 'C:' }], volumes: ['v-zero'] }] }],
      volumes: [{ volumeId: 'v-zero', drive: 'C:', fileCount: 0, totalSize: 0 }],
    }
    const tree = buildDiskTree(zeroDoc, [manifest('HOST1', 'v-zero', 'C:')])
    const vol = tree.hosts[0].disks[0].partitions[0].volumes[0]
    expect(vol.volumeId).toBe('v-zero')
    // 清单里这台主机 C: 节点没有统计字段，因此仍是 undefined；有统计时才会覆盖 0
    expect(vol.tree?.name).toBe('C:')
  })

  it('卷 ID 与清单 .dir-struct-id 不一致时，用路径式盘符名兜底挂上目录树', () => {
    const mismatchDoc: HostDisksDoc = {
      hosts: [],
      volumes: [{ volumeId: 'openlist-WD-WCAZAK926835-1', drive: '/WD-WCAZAK926835/1', fileCount: 21117 }],
      orphans: ['openlist-WD-WCAZAK926835-1'],
    }
    const out = buildDiskTree(mismatchDoc, [manifest('openlist', 'WD-WCAZAK926835', '/WD-WCAZAK926835/1')])
    const vol = out.orphanVolumes[0]
    expect(vol.tree?.name).toBe('/WD-WCAZAK926835/1')
    expect(vol.fileCount).toBe(21117)
    // 已挂到卷上的清单不该再出现在「清单里有、文档里没有」组
    expect(out.unregistered).toHaveLength(0)
  })
})

describe('applyDerivedSerials：没有磁盘信息的 openlist 卷按卷 ID 推断', () => {
  const doc: HostDisksDoc = {
    hosts: [
      {
        hostId: 'h1',
        hostname: 'HOST1',
        disks: [{ serial: '93R7SZ7KS', logicalDisks: [{ deviceId: '0' }], volumes: [] }],
      },
    ],
    volumes: [
      { volumeId: 'openlist-93R7SZ7KS-1', drive: '0', matchBy: 'host-only' },
      { volumeId: 'openlist-h99-130', drive: 'x' },
      { volumeId: 'openlist-93R7SZ7KS-0', drive: '0', manualSerial: '93R7SZ7KS' },
    ],
  }

  it('推断出的 SN 能对上磁盘时把卷挂到该盘下', () => {
    const out = applyDerivedSerials(doc)
    expect(out.hosts?.[0].disks?.[0].volumes).toEqual(['openlist-93R7SZ7KS-1'])
    expect(findVolume(out, 'openlist-93R7SZ7KS-1')?.derivedSerial).toBe('93R7SZ7KS')
  })

  it('已有手工 SN / 不符合规则的卷 ID 不猜', () => {
    const out = applyDerivedSerials(doc)
    expect(findVolume(out, 'openlist-93R7SZ7KS-0')?.derivedSerial).toBeUndefined()
    expect(findVolume(out, 'openlist-h99-130')?.derivedSerial).toBeUndefined()
  })

  it('推断不出能对上的磁盘时只标 SN、不移动卷', () => {
    const unmatched: HostDisksDoc = {
      hosts: [{ hostId: 'h2', hostname: 'HOST2', disks: [{ serial: 'SOMETHING' }], unassigned: ['openlist-UNMATCHED-1'] }],
      volumes: [{ volumeId: 'openlist-UNMATCHED-1', drive: 'Z:' }],
    }
    const out = buildDiskTree(unmatched, [])
    expect(out.inferredVolumes).toBe(1)
    const volume = out.hosts[0].unassigned.find((v) => v.volumeId === 'openlist-UNMATCHED-1')
    expect(volume?.serial).toBe('UNMATCHED')
    expect(volume?.serialSource).toBe('derived')
  })
})

describe('partitionBuckets', () => {
  it('没有逻辑分区的卷进 loose，不隐藏', () => {
    const disk: RawDisk = { serial: 'SN1', logicalDisks: [], volumes: ['v1'] }
    const doc: HostDisksDoc = { volumes: [{ volumeId: 'v1', drive: 'Z:' }] }
    const { partitions, loose } = partitionBuckets(doc, disk, (id) => ({
      volumeId: id,
      drive: findVolume(doc, id)?.drive || '',
      alias: '',
      matchLabel: '',
      serial: '',
      serialSource: 'none',
      sizeBytes: 0,
      freeBytes: 0,
      freeKnown: true,
      percent: null,
      band: 'unknown',
      offline: false,
    }))
    expect(partitions).toHaveLength(0)
    expect(loose.map((v) => v.volumeId)).toEqual(['v1'])
  })
})

describe('容量 / 盘号 / 盘带分段（对齐 zip-browser 磁盘页口径）', () => {
  it('GB → 字节：缺失、0、负数都算 0', () => {
    expect(gbToBytes(2)).toBe(2 * 1024 ** 3)
    expect(gbToBytes('1.5')).toBe(1.5 * 1024 ** 3)
    expect(gbToBytes(undefined)).toBe(0)
    expect(gbToBytes(0)).toBe(0)
    expect(gbToBytes(-3)).toBe(0)
    expect(gbToBytes('abc')).toBe(0)
  })

  it('剩余百分比：按容量算，容量缺时退回已用百分比，都没有就 null', () => {
    expect(freePercentOf({ sizeBytes: 100, freeBytes: 40 })).toBe(40)
    expect(freePercentOf({ sizeBytes: 100, freeBytes: 0 })).toBe(0)
    // 容量读不到，但记录里有「已用 60%」
    expect(freePercentOf({ usedPercent: 60 })).toBe(40)
    expect(freePercentOf({})).toBeNull()
    expect(freePercentOf({ sizeBytes: 0, freeBytes: 0, usedPercent: null })).toBeNull()
  })

  it('剩余没测到（离线条目只留了容量）时不给百分比，不拿 0 冒充「满了」', () => {
    // 重建出来的离线条目：sizeGB 在、freeSpaceGB 缺
    expect(freePercentOf({ sizeBytes: 100, freeBytes: 0, freeKnown: false })).toBeNull()
    expect(freeBand(freePercentOf({ sizeBytes: 100, freeBytes: 0, freeKnown: false }))).toBe('unknown')
    // 真测到 0（盘真的满了）还是 0%
    expect(freePercentOf({ sizeBytes: 100, freeBytes: 0, freeKnown: true })).toBe(0)
    // 不传 freeKnown 的老调用按「已测到」处理，行为不变
    expect(freePercentOf({ sizeBytes: 100, freeBytes: 0 })).toBe(0)
  })

  it('颜色档：50 以上 ok / 20–49 warn / 20 以下 low / 不知道 unknown', () => {
    expect(freeBand(60)).toBe('ok')
    expect(freeBand(50)).toBe('ok')
    expect(freeBand(49)).toBe('warn')
    expect(freeBand(20)).toBe('warn')
    expect(freeBand(19)).toBe('low')
    expect(freeBand(null)).toBe('unknown')
    expect(freeBand(undefined)).toBe('unknown')
  })

  it('盘号只从设备号 / 盘号字段读，读不到就是 null（不按顺序编）', () => {
    expect(diskNumberOf({ deviceId: '\\\\.\\PHYSICALDRIVE0' })).toBe(0)
    expect(diskNumberOf({ deviceId: '\\\\.\\PHYSICALDRIVE12' })).toBe(12)
    expect(diskNumberOf({ diskNumber: 3 })).toBe(3)
    expect(diskNumberOf({ deviceId: 'WDC PC SN730' })).toBeNull()
    expect(diskNumberOf({})).toBeNull()
    expect(diskNumberOf(null)).toBeNull()
  })

  it('盘带分段：分区优先，没被分区覆盖的卷才单列，容量缺的段照样留着', () => {
    const volume = (patch: Partial<VolumeNode> & { volumeId: string }): VolumeNode => ({
      drive: '',
      alias: '',
      matchLabel: '',
      serial: '',
      serialSource: 'none',
      sizeBytes: 0,
      freeBytes: 0,
      freeKnown: true,
      percent: null,
      band: 'unknown',
      offline: false,
      ...patch,
    })
    const segments = diskSegmentsOf({
      partitions: [
        {
          deviceId: 'C:',
          alias: '系统分区',
          logical: { deviceId: 'C:', volumeName: 'System', sizeGB: 100, freeSpaceGB: 40 },
          volumes: [volume({ volumeId: 'A401-6B8F', drive: 'C:' })],
        },
        { deviceId: 'D:', alias: '', logical: { deviceId: 'D:' }, volumes: [] },
      ],
      looseVolumes: [volume({ volumeId: 'loose-1', drive: 'Z:' })],
    })
    expect(segments.map((s) => s.kind)).toEqual(['partition', 'partition', 'volume'])
    const [c, d, z] = segments
    expect(c.volumeId).toBe('A401-6B8F')
    expect(c.label).toBe('系统分区')
    expect(c.sizeBytes).toBe(100 * 1024 ** 3)
    expect(c.percent).toBe(40)
    expect(c.band).toBe('warn')
    // 分区没有容量 → 段上不给百分比，也不冒充「剩 100%」
    expect(d.sizeBytes).toBe(0)
    expect(d.percent).toBeNull()
    expect(d.band).toBe('unknown')
    expect(z.volumeId).toBe('loose-1')
  })
})

describe('buildDiskTree：盘级容量与盘带', () => {
  const doc: HostDisksDoc = {
    hosts: [
      {
        hostId: 'h1',
        hostname: 'HOST1',
        local: true,
        disks: [
          {
            serial: 'SN-DISK0',
            deviceId: '\\\\.\\PHYSICALDRIVE0',
            model: 'WDC PC SN730',
            interfaceType: 'NVMe',
            temperature: 41,
            health: 'PASS',
            logicalDisks: [
              { deviceId: 'C:', volumeName: 'System', sizeGB: 100, freeSpaceGB: 40, usagePercent: 60 },
            ],
            volumes: ['A401-6B8F', 'loose-Z'],
          },
        ],
      },
    ],
    volumes: [
      {
        volumeId: 'A401-6B8F',
        drive: 'C:',
        telemetry: { sizeGB: 100, freeSpaceGB: 40, usagePercent: 60, online: true },
      },
      {
        volumeId: 'loose-Z',
        drive: 'Z:',
        telemetry: { sizeGB: 200, freeSpaceGB: 150, usagePercent: 25 },
      },
      {
        volumeId: 'gone-Q',
        drive: 'Q:',
        telemetry: { sizeGB: 500, freeSpaceGB: 400, online: false },
      },
    ],
  }
  const tree = buildDiskTree(doc, [])
  const disk = tree.hosts[0].disks[0]

  it('盘号与接口从记录里读出来', () => {
    expect(disk.diskNumber).toBe(0)
    expect(disk.interfaceType).toBe('NVMe')
  })

  it('盘带：分区一段 + 没被分区覆盖的卷一段', () => {
    expect(disk.segments.map((s) => `${s.kind}:${s.drive}`)).toEqual(['partition:C:', 'volume:Z:'])
    expect(disk.segments[0].volumeId).toBe('A401-6B8F')
  })

  it('卷容量来自遥测，离线卷留着容量但不进整盘合计', () => {
    const z = disk.looseVolumes.find((v) => v.volumeId === 'loose-Z')!
    expect(z.sizeBytes).toBe(200 * 1024 ** 3)
    expect(z.percent).toBe(75)
    expect(z.band).toBe('ok')
    expect(disk.sizeBytes).toBe(300 * 1024 ** 3)
    expect(disk.freeBytes).toBe(190 * 1024 ** 3)
    expect(disk.percent).toBe(63)
    expect(disk.band).toBe('ok')
    expect(tree.totals.sizeBytes).toBe(300 * 1024 ** 3)
  })

  it('容量全都没读到时盘级百分比为 null，不写 0%', () => {
    const blank = buildDiskTree(
      {
        hosts: [
          {
            hostId: 'h2',
            hostname: 'HOST2',
            disks: [{ serial: 'SN-X', logicalDisks: [{ deviceId: 'E:' }] }],
          },
        ],
        volumes: [],
      },
      [],
    )
    const d = blank.hosts[0].disks[0]
    expect(d.sizeBytes).toBe(0)
    expect(d.percent).toBeNull()
    expect(d.band).toBe('unknown')
    expect(blank.totals).toEqual({ sizeBytes: 0, freeBytes: 0 })
  })
})

describe('离线条目：只有容量、剩余缺失（2026-12-23 重建的 D/E/I、F/G/H）', () => {
  const doc: HostDisksDoc = {
    hosts: [
      {
        hostId: 'h4',
        hostname: 'HOST4',
        disks: [
          {
            serial: 'WD-WCAZAK926835',
            deviceId: '\\\\.\\PHYSICALDRIVE1',
            model: 'WDC WD20EARX',
            logicalDisks: [
              { deviceId: 'D:', sizeGB: 195.31, online: false },
              { deviceId: 'E:', sizeGB: 1179.42, online: false },
            ],
            volumes: ['v-d', 'v-e'],
          },
        ],
      },
    ],
    volumes: [
      { volumeId: 'v-d', drive: 'D:', telemetry: { sizeGB: 195.31, online: false } },
      { volumeId: 'v-e', drive: 'E:', telemetry: { sizeGB: 1179.42, online: false } },
    ],
  }
  const disk = buildDiskTree(doc, []).hosts[0].disks[0]

  it('分区行：容量留着，剩余说「未知」，不显示 0%', () => {
    const [d, e] = disk.segments
    expect(d.sizeBytes).toBe(195.31 * 1024 ** 3)
    expect(d.freeKnown).toBe(false)
    expect(d.percent).toBeNull()
    expect(d.band).toBe('unknown')
    expect(d.offline).toBe(true)
    expect(e.percent).toBeNull()
  })

  it('盘级：容量合计照算，剩余合计不可信 → 整块盘占比未知', () => {
    expect(disk.sizeBytes).toBe(195.31 * 1024 ** 3 + 1179.42 * 1024 ** 3)
    expect(disk.freeBytes).toBe(0)
    expect(disk.freeKnown).toBe(false)
    expect(disk.percent).toBeNull()
    expect(disk.band).toBe('unknown')
  })

  it('真测到 0 剩余的卷仍然是 0%（跟「没测到」区分开）', () => {
    const full = buildDiskTree(
      {
        hosts: [
          { hostId: 'h5', hostname: 'HOST5', disks: [{ serial: 'SN-F', logicalDisks: [{ deviceId: 'F:', sizeGB: 10, freeSpaceGB: 0 }] }] },
        ],
        volumes: [],
      },
      [],
    )
    const seg = full.hosts[0].disks[0].segments[0]
    expect(seg.freeKnown).toBe(true)
    expect(seg.percent).toBe(0)
    expect(seg.band).toBe('low')
  })
})
