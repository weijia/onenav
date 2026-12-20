/**
 * 冰箱外观皮肤（卡通配色）。
 *
 * 加新皮肤只需要在 FRIDGE_SKINS 里追加一条：场景按字段改材质颜色，页面按 stageFrom/stageTo
 * 换容器渐变背景，切换按钮用它自己的 name/swatch，不需要动 createScene 或 React 组件。
 *
 * 颜色都是 sRGB 十六进制，直接喂给 THREE.Color。
 */
export interface FridgeSkin {
  /** 稳定 id，会被写进 localStorage 与 URL（?skin=xxx），不要随便改 */
  id: string
  /** 切换按钮上的名字，2~4 个字最合适 */
  name: string
  /** 按钮 title / 无障碍提示 */
  hint: string
  /** 箱体与主门（冷藏室）主色 */
  body: number
  /** 冷冻室门（上半扇）主色，做撞色用 */
  doorAccent: number
  /** 把手颜色 */
  handle: number
  /** 门缝、隔板、搁架压条等深色细节 */
  trim: number
  /** 内胆（腔体内壁）颜色 */
  liner: number
  /** 货架玻璃颜色 */
  glass: number
  /** 反向外壳描边颜色 */
  outline: number
  /** 3D 容器渐变背景 */
  stageFrom: string
  stageTo: string
  /** 切换按钮上的小色块 */
  swatch: string
}

export const FRIDGE_SKINS: FridgeSkin[] = [
  {
    id: 'jelly',
    name: '果冻薄荷',
    hint: '奶油白 + 薄荷绿，柔光塑料感',
    body: 0xfdecd2,
    doorAccent: 0x8fe3c8,
    handle: 0x5aa9f7,
    trim: 0x2b3a44,
    liner: 0xeaf7ff,
    glass: 0xd8f0ff,
    outline: 0x24414d,
    stageFrom: 'rgba(56,189,248,0.20)',
    stageTo: 'rgba(2,6,23,0.92)',
    swatch: '#8fe3c8',
  },
  {
    id: 'clay',
    name: '黏土奶油',
    hint: '奶黄 + 橘色，哑光黏土质感',
    body: 0xffdc98,
    doorAccent: 0xf0894a,
    handle: 0xfff7e4,
    trim: 0x6b4a2f,
    liner: 0xfff4da,
    glass: 0xfff0cd,
    outline: 0x5a3c22,
    stageFrom: 'rgba(251,191,116,0.20)',
    stageTo: 'rgba(26,16,8,0.92)',
    swatch: '#f0894a',
  },
  {
    id: 'tomato',
    name: '番茄玩具',
    hint: '番茄红 + 奶油白，低多边形玩具感',
    body: 0xe04a38,
    doorAccent: 0xfff0d6,
    handle: 0xffc93c,
    trim: 0x7a2418,
    liner: 0xfff0d6,
    glass: 0xd7f0ff,
    outline: 0x59160e,
    stageFrom: 'rgba(248,113,113,0.20)',
    stageTo: 'rgba(24,6,4,0.92)',
    swatch: '#e04a38',
  },
]

export const DEFAULT_SKIN_ID = FRIDGE_SKINS[0].id

export function getSkin(id: string | null | undefined): FridgeSkin {
  return FRIDGE_SKINS.find((s) => s.id === id) ?? FRIDGE_SKINS[0]
}
