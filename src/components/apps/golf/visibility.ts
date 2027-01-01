/**
 * 「单个目标显示 / 隐藏」的唯一口径。
 *
 * 设施点、区域面、码数线三类都带 hidden，语义完全一致：
 *   **只影响渲染**——几何、通行语义、导出、导航全部保留。
 *
 * 为什么收成一个模块：这个开关会从三个地方点（地图信息卡、侧栏列表的眼睛、
 * 「已隐藏」清单里的恢复按钮）。如果每处各写一遍取反，很容易出现
 * 「一处写 !x.hidden、一处写 true」这类不一致，隐藏了就再也找不回来。
 * 所以「翻一下」「全部恢复」「数一下」三个动作只在这里定义，测试也只测这里。
 */

import type { AreaShape, DistanceLine, FacilityPoint } from './types'

export type HideKind = 'facility' | 'area' | 'line'

/** 可隐藏对象的最小形状（三类都满足） */
export interface Hideable {
  hidden?: boolean
}

/** 是否已隐藏：undefined 一律视为「显示」 */
export function isHidden(item: Hideable | null | undefined): boolean {
  return item?.hidden === true
}

/** 翻一下：返回新对象，不改入参 */
export function toggleHiddenFlag<T extends Hideable>(item: T): T {
  return { ...item, hidden: !isHidden(item) }
}

/** 明确设定状态（不要直接拼 `{ hidden: !x.hidden }`，统一走这里） */
export function withHidden<T extends Hideable>(item: T, hidden: boolean): T {
  return { ...item, hidden }
}

/** 一次性恢复一整类（设施 / 区域 / 线），未隐藏的原样返回，避免多余拷贝 */
export function restoreAll<T extends Hideable>(list: T[] | undefined): T[] {
  return (list ?? []).map((x) => (isHidden(x) ? { ...x, hidden: false } : x))
}

export interface HiddenCounts {
  facility: number
  area: number
  line: number
  total: number
}

/** 统计各类被单独隐藏的数量（用于侧栏「已隐藏（N）」与「全部显示」按钮） */
export function hiddenCounts(d: {
  facilities?: FacilityPoint[]
  areas?: AreaShape[]
  lines?: DistanceLine[]
}): HiddenCounts {
  const facility = (d.facilities ?? []).filter((x) => isHidden(x)).length
  const area = (d.areas ?? []).filter((x) => isHidden(x)).length
  const line = (d.lines ?? []).filter((x) => isHidden(x)).length
  return { facility, area, line, total: facility + area + line }
}
