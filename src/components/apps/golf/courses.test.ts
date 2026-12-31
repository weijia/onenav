import { describe, expect, it } from 'vitest'
import {
  captureCourse,
  courseStats,
  createDefaultGolfData,
  libraryWithCurrent,
  needsNormalize,
  normalizeCourses,
  removeCourseFromLibrary,
  startNewCourse,
  switchToCourse,
  type AreaShape,
  type GolfData,
} from './types'

/**
 * 球场库（选择球场）的用例。
 *
 * 数据口径：当前球场 = GolfData 顶层字段；已保存的其它球场 = courseLibrary。
 * 切换 = 当前进库 + 目标出库覆盖顶层。这里锁住三条容易写错的口径：
 *  1) 库里不出现重复的同一个球场；
 *  2) 切走再切回来，标注一件不少；
 *  3) 新建球场不会把原球场的标注带过去。
 */

function withMark(d: GolfData, name: string): GolfData {
  return {
    ...d,
    courseName: name,
    facilities: [
      { id: 'f1', hole: 1, type: 'green', name: '1 号洞果岭', lng: 114.1, lat: 22.4 },
    ],
    areas: [
      {
        id: 'a1',
        hole: 1,
        type: 'cartway',
        kind: 'polygon',
        name: '球包车可行区',
        path: [
          [114.1, 22.4],
          [114.1005, 22.4],
          [114.1005, 22.4005],
        ],
      },
    ],
  }
}

describe('球场库：当前球场与库的分工', () => {
  it('当前球场不进库；进库时按 id 覆盖，不产生重复条目', () => {
    const d = normalizeCourses(createDefaultGolfData())
    expect(d.courseLibrary).toHaveLength(0)

    const lib1 = libraryWithCurrent(d)
    expect(lib1).toHaveLength(1)
    expect(lib1[0].id).toBe(d.courseId)

    // 同一个球场再进一次库（比如又切换了一次），仍然只有一条
    const lib2 = libraryWithCurrent({ ...d, courseLibrary: lib1 })
    expect(lib2).toHaveLength(1)
    expect(lib2[0].id).toBe(d.courseId)
  })

  it('切换后：目标出库成为当前，原来当前进库，标注不丢', () => {
    const a = withMark(normalizeCourses(createDefaultGolfData()), 'A 场')
    const b = startNewCourse(a, 'B 场', [114.2, 22.5], 17)

    // 新建后：当前 = B（空），库里 = A（带标注）
    expect(b.courseName).toBe('B 场')
    expect(b.facilities).toHaveLength(0)
    expect(b.courseLibrary?.map((c) => c.name)).toEqual(['A 场'])
    expect(b.courseLibrary?.[0].areas).toHaveLength(1)

    // 打开 A：当前 = A（标注回来），库里 = B（空）
    const back = switchToCourse(b, b.courseLibrary![0].id)
    expect(back.courseName).toBe('A 场')
    expect(back.facilities).toHaveLength(1)
    expect(back.areas).toHaveLength(1)
    expect(back.courseLibrary?.map((c) => c.name)).toEqual(['B 场'])
    expect(back.courseLibrary?.[0].facilities).toHaveLength(0)
  })

  it('切换目标的 id 不在库里时原样返回（不把当前球场弄丢）', () => {
    const d = withMark(normalizeCourses(createDefaultGolfData()), 'A 场')
    expect(switchToCourse(d, 'not-exist')).toBe(d)
  })

  it('新建球场：18 洞骨架、无标注、中心用传入的中心、当前球场自动进库', () => {
    const d = withMark(normalizeCourses(createDefaultGolfData()), 'A 场')
    const n = startNewCourse(d, '  粉岭 伊甸场  ', [114.1288, 22.4894], 18)
    expect(n.courseName).toBe('粉岭 伊甸场')
    expect(n.holes).toHaveLength(18)
    expect(n.areas).toHaveLength(0)
    expect(n.facilities).toHaveLength(0)
    expect(n.center).toEqual([114.1288, 22.4894])
    expect(n.zoom).toBe(18)
    expect(n.courseId).toBeTruthy()
    expect(n.courseId).not.toBe(d.courseId)
    expect(n.courseLibrary).toHaveLength(1)
  })

  it('空名称兜底成未命名球场，不会出现空标题', () => {
    const d = normalizeCourses(createDefaultGolfData())
    expect(startNewCourse(d, '   ', [114, 22]).courseName).toBe('未命名球场')
    expect(captureCourse({ ...d, courseName: '' }).name).toBe('未命名球场')
  })

  it('从库里删除一个球场，只删那一条，不动当前球场', () => {
    const a = withMark(normalizeCourses(createDefaultGolfData()), 'A 场')
    const b = startNewCourse(a, 'B 场', [114.2, 22.5])
    const c = startNewCourse(b, 'C 场', [114.3, 22.6])
    expect(c.courseLibrary).toHaveLength(2)
    const victim = c.courseLibrary![0].id
    const after = removeCourseFromLibrary(c, victim)
    expect(after.courseLibrary).toHaveLength(1)
    expect(after.courseLibrary!.some((x) => x.id === victim)).toBe(false)
    expect(after.courseName).toBe('C 场')
  })

  it('统计口径按当前球场的实际要素数算，与库条目同口径', () => {
    const d = withMark(normalizeCourses(createDefaultGolfData()), 'A 场')
    const s = courseStats(d)
    expect(s.facilities).toBe(1)
    expect(s.areas).toBe(1)
    expect(s.holes).toBe(18)
    const snap = captureCourse(d)
    expect(courseStats(snap)).toEqual(s)
  })
})

describe('旧数据迁移', () => {
  it('没有 courseId / courseLibrary 的老文档：补 id、补空库，要素原样保留', () => {
    const legacy = {
      courseName: '香港哥尔夫球会 · 伊甸场（标注试点）',
      center: [114.1288874, 22.4894034] as [number, number],
      zoom: 17,
      holes: [{ number: 1, par: 4 as const, strokeIndex: 1 }],
      facilities: [{ id: 'f1', hole: 1, type: 'green' as const, lng: 114.1, lat: 22.4 }],
      areas: [],
      lines: [],
    }
    const d = normalizeCourses(legacy)
    expect(d.courseId).toBeTruthy()
    expect(d.courseLibrary).toEqual([])
    expect(d.courseName).toBe(legacy.courseName)
    expect(d.facilities).toHaveLength(1)
    expect(d.holes).toHaveLength(1)
  })

  it('已有 courseId 的老文档不会被换新 id（避免库里对不上）', () => {
    const d = normalizeCourses({ ...createDefaultGolfData(), courseId: 'c_fixed' })
    expect(d.courseId).toBe('c_fixed')
  })

  it('旧文档把球场边界画成 type=site 的面：迁到 course 级 bounds，并从 areas 里摘掉', () => {
    const ring: [number, number][] = [
      [114.12, 22.489],
      [114.122, 22.489],
      [114.122, 22.491],
      [114.12, 22.491],
    ]
    const legacy = {
      ...createDefaultGolfData(),
      courseId: 'c_legacy_site',
      areas: [
        { id: 'a_site', type: 'site', kind: 'polygon' as const, path: ring, name: '场地边界AB' },
        { id: 'a_wood', type: 'woods', kind: 'polygon' as const, path: ring },
      ],
      bounds: undefined,
    }
    const d = normalizeCourses(legacy as never)
    expect(d.bounds?.paths).toHaveLength(1)
    expect(d.bounds?.paths[0]).toHaveLength(ring.length)
    // 取景框不再作为要素留在 areas 里（否则又变成与树林并列的一类）
    expect(d.areas.some((a) => (a.type as string) === 'site')).toBe(false)
    expect(d.areas).toHaveLength(1)
    // 库里存的快照也要迁移，否则切换球场后边界又丢了
    expect(d.bounds?.name).toContain('取景框')
  })

  it('needsNormalize 认得出「有 courseId 但仍留着 site 面」的老文档', () => {
    const ring: [number, number][] = [
      [114.12, 22.489],
      [114.122, 22.489],
      [114.122, 22.491],
      [114.12, 22.491],
    ]
    const base = normalizeCourses(createDefaultGolfData())
    // 迁干净后不该反复写库（否则开页就多一次保存 + 一次同步）
    expect(needsNormalize(base)).toBe(false)
    // 只差 site 面这一条：courseId / courseLibrary 都在，也必须判成「需要迁移」
    const withSite = {
      ...base,
      areas: [
        ...base.areas,
        { id: 'a_site', type: 'site' as unknown as AreaShape['type'], kind: 'polygon' as const, path: ring },
      ],
    }
    expect(needsNormalize(withSite)).toBe(true)
    // 库内快照里的 site 同样要触发（切换球场时才会走到那一条）
    const libSite = {
      ...base,
      courseLibrary: [
        {
          id: 'c_x',
          name: 'X 场',
          center: [114.12, 22.49] as [number, number],
          zoom: 17,
          holes: [],
          facilities: [],
          areas: [{ id: 'a_site', type: 'site' as unknown as AreaShape['type'], kind: 'polygon' as const, path: ring }],
          lines: [],
          savedAt: 0,
        },
      ],
    }
    expect(needsNormalize(libSite as never)).toBe(true)
  })
})
