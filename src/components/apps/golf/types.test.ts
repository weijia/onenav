import { describe, expect, it } from 'vitest'
import {
  AREA_TYPES,
  AREA_TYPE_KEYS,
  areaAccess,
  areaVisible,
  createDefaultGolfData,
  type AreaType,
} from './types'

/**
 * 区域「通行语义」的用例。
 *
 * 背景：球场地图原先只有 water/bunker/rough/ob/woods/closed/rest 七类，没有果岭面、
 * 也没有「球包车可行区域」；标注时只能用「禁区/施工」顶替果岭、用 cartpath 散点顶替可行区域。
 * 这里锁住新加的四类面 + 两个语义总开关的口径，避免以后改渲染又把语义弄丢。
 */
describe('区域类型注册表', () => {
  it('四类新面类型都已登记：果岭 / 发球台 / 球道 / 球包车可行区', () => {
    for (const k of ['green', 'tee', 'fairway', 'cartway'] as AreaType[]) {
      expect(AREA_TYPE_KEYS).toContain(k)
      expect(AREA_TYPES[k]).toBeTruthy()
      expect(AREA_TYPES[k].label.length).toBeGreaterThan(0)
    }
  })

  it('每个登记类型都显式声明了通行语义（不允许靠缺省值蒙混）', () => {
    for (const k of AREA_TYPE_KEYS) {
      expect(['forbidden', 'drivable', 'neutral']).toContain(AREA_TYPES[k].access)
    }
  })

  it('球包车可行区 = 可通行；果岭/发球台/沙坑/水域 = 禁入', () => {
    expect(areaAccess('cartway')).toBe('drivable')
    expect(areaAccess('green')).toBe('forbidden')
    expect(areaAccess('tee')).toBe('forbidden')
    expect(areaAccess('bunker')).toBe('forbidden')
    expect(areaAccess('water')).toBe('forbidden')
  })

  it('未登记类型按 neutral 处理，不会被误判成禁入而整片消失', () => {
    expect(areaAccess('not-a-type' as AreaType)).toBe('neutral')
  })
})

describe('区域显隐 = 类型勾选 + 通行语义总开关', () => {
  const allOn = { forbid: true, drive: true }

  it('两个总开关都开时，未单独取消勾选的区域全部可见', () => {
    for (const k of AREA_TYPE_KEYS) {
      expect(areaVisible(k, {}, allOn.forbid, allOn.drive)).toBe(true)
    }
  })

  it('关掉禁入区总开关，只有 forbidden 类被隐藏，可通行区照常显示', () => {
    expect(areaVisible('green', {}, false, true)).toBe(false)
    expect(areaVisible('bunker', {}, false, true)).toBe(false)
    expect(areaVisible('cartway', {}, false, true)).toBe(true)
    expect(areaVisible('fairway', {}, false, true)).toBe(true)
  })

  it('关掉可通行区总开关，只有 drivable 类被隐藏，禁入区照常显示', () => {
    expect(areaVisible('cartway', {}, true, false)).toBe(false)
    expect(areaVisible('green', {}, true, false)).toBe(true)
  })

  it('neutral 类不受两个语义开关影响', () => {
    expect(areaVisible('fairway', {}, false, false)).toBe(true)
    expect(areaVisible('rest', {}, false, false)).toBe(true)
  })

  it('类型级单独取消勾选仍然优先于语义开关', () => {
    expect(areaVisible('cartway', { cartway: false }, true, true)).toBe(false)
    expect(areaVisible('green', { green: false }, true, true)).toBe(false)
  })
})

describe('默认数据仍然可用', () => {
  it('默认球场 18 洞且区域/设施结构合法', () => {
    const d = createDefaultGolfData()
    expect(d.holes).toHaveLength(18)
    expect(d.center).toHaveLength(2)
    for (const a of d.areas) {
      expect(AREA_TYPES[a.type]).toBeTruthy()
    }
  })
})
