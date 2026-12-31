import { describe, expect, it } from 'vitest'

import { applyImport } from './io'
import type { GolfData } from './types'

function mkBase(): GolfData {
  return {
    courseId: 'c_test',
    courseName: '测试球场',
    center: [114.12, 22.49],
    zoom: 17,
    holes: [],
    facilities: [],
    lines: [],
    courseLibrary: [],
    areas: [
      {
        id: 'a1',
        type: 'bunker',
        kind: 'polygon',
        name: '沙坑-试画E',
        path: [
          [114.119, 22.493],
          [114.1191, 22.4931],
          [114.1192, 22.4932],
        ],
      },
    ],
  } as unknown as GolfData
}

describe('applyImport 合并语义', () => {
  it('只带 id + path 的补丁不会丢掉 type/name（否则渲染时整页白屏）', () => {
    const out = applyImport(
      mkBase(),
      {
        areas: [
          {
            id: 'a1',
            path: [
              [114.1195, 22.4935],
              [114.1196, 22.4936],
              [114.1197, 22.4937],
            ],
          },
        ],
      } as unknown as Partial<GolfData>,
      'merge',
    )

    const a = out.areas.find((x) => x.id === 'a1')
    expect(a).toBeTruthy()
    expect(a?.type).toBe('bunker')
    expect(a?.name).toBe('沙坑-试画E')
    expect(a?.kind).toBe('polygon')
    expect(a?.path).toEqual([
      [114.1195, 22.4935],
      [114.1196, 22.4936],
      [114.1197, 22.4937],
    ])
  })

  it('新 id 追加、老 id 不重复', () => {
    const out = applyImport(
      mkBase(),
      { areas: [{ id: 'a2', type: 'green', kind: 'polygon', name: '果岭', path: [[114.11, 22.49], [114.1101, 22.4901], [114.1102, 22.4902]] }] } as unknown as Partial<GolfData>,
      'merge',
    )
    expect(out.areas.map((x) => x.id).sort()).toEqual(['a1', 'a2'])
  })
})
