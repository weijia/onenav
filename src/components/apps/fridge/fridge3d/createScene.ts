/**
 * 电子冰箱的 three.js 场景：真 3D 机体 + 双门开合 + 拖动 360° 旋转。
 *
 * 结构说明
 * - orbit：绕机体中心竖轴旋转（yaw 无限转）与小角度俯仰（pitch），整机绕中心转，底座不跑位；
 * - body：五块箱体板拼出的「空腔」冰箱（背板/左右侧板/顶板/底板 + 内胆），门是独立铰链组，
 *   所以开门能真的看到货架与食物卡片，而不是贴一张平面图；
 * - 食物用 Sprite（CanvasTexture 画品类 emoji + 名称），永远面向相机，转任意角度都能读；
 * - 交互：拖动旋转（带惯性）、滚轮/双指缩放、点食物选中、点门开门、双击复位视角。
 *
 * 只导出 createFridgeScene 一个入口，React 侧只管挂载/销毁与派发 props，不碰 three 细节。
 */
import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import { getSkin, type FridgeSkin } from './skins'

export interface FridgeSceneItem {
  id: string
  name: string
  emoji: string
  zone: 'cold' | 'crisper' | 'freezer'
  selected: boolean
}

export interface FridgeSceneHandle {
  setItems: (items: FridgeSceneItem[]) => void
  setOpen: (open: boolean) => void
  /** 换皮肤：只改材质颜色，几何与交互都不重建 */
  setSkin: (skinId: string) => void
  dispose: () => void
}

interface CreateOptions {
  open: boolean
  /** 初始皮肤 id，缺省用 skins.ts 里的第一套 */
  skinId?: string
  onToggle: () => void
  onSelect: (id: string) => void
}

/**
 * 整机尺寸（单位：米）。卡通造型刻意压矮、加宽、加大圆角，
 * 不去追真实冰箱的瘦高比例——矮胖才有玩具感。
 */
const BODY = { w: 1.34, h: 1.86, d: 0.86, wall: 0.1, radius: 0.05 }
const PLINTH_H = 0.09 // 底座高度：机身整体抬起来，脚下一圈深色底座
const INNER = {
  w: BODY.w - BODY.wall * 2,
  h: BODY.h - BODY.wall * 2,
  d: BODY.d - BODY.wall,
}
const DOOR_GAP = 1.32 // 冷冻室（上）/ 冷藏室（下）的分界高度
const DOOR_THICK = 0.13

/** 三个间室在场景里的落位：y 是货架面高，rows 决定能摆几层卡片 */
const ZONE_LAYOUT: Record<FridgeSceneItem['zone'], { shelf: number; max: number }> = {
  freezer: { shelf: 1.40, max: 8 },
  cold: { shelf: 0.96, max: 8 },
  crisper: { shelf: 0.40, max: 4 },
}

const COLUMN_X = [-0.36, -0.12, 0.12, 0.36]

function rounded(w: number, h: number, d: number, radius = 0.012) {
  return new RoundedBoxGeometry(w, h, d, 3, Math.min(radius, Math.min(w, h, d) / 2.2))
}

/**
 * 卡通明暗带：Toon 材质按梯度贴图把光照切成三段（暗/中/亮），
 * 而不是 PBR 那种连续高光，这样才有动画片的平涂感。
 */
function toonGradient(): THREE.DataTexture {
  const data = new Uint8Array([112, 182, 255])
  const tex = new THREE.DataTexture(data, 3, 1, THREE.RedFormat)
  tex.minFilter = THREE.NearestFilter
  tex.magFilter = THREE.NearestFilter
  tex.generateMipmaps = false
  tex.needsUpdate = true
  return tex
}

/**
 * 反向外壳描边：复制一份几何微微放大、只渲染背面，
 * 从外面看就是物体轮廓外多了一圈深色边走线，是卡通渲染最省钱的描边办法。
 *
 * 缩放按轴给：凸起方向（门板厚度、把手粗细）故意保持 1，
 * 免得外壳往机身里/门外长出一截，在门缝处露出黑块。
 */
function addOutline(mesh: THREE.Mesh, material: THREE.Material, scale: [number, number, number]) {
  const shell = new THREE.Mesh(mesh.geometry, material)
  shell.scale.set(scale[0], scale[1], scale[2])
  shell.castShadow = false
  shell.receiveShadow = false
  mesh.add(shell)
  return shell
}

function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

/** 把一张食物卡片画成贴图：胶囊底 + 品类 emoji + 名称（最多两行） */
function itemTexture(item: FridgeSceneItem): THREE.CanvasTexture {
  const size = 256
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')!
  ctx.clearRect(0, 0, size, size)

  roundRectPath(ctx, 14, 14, size - 28, size - 28, 44)
  const grad = ctx.createLinearGradient(0, 0, 0, size)
  grad.addColorStop(0, item.selected ? 'rgba(190,242,255,0.98)' : 'rgba(255,255,255,0.95)')
  grad.addColorStop(1, item.selected ? 'rgba(120,205,235,0.95)' : 'rgba(226,240,248,0.92)')
  ctx.fillStyle = grad
  ctx.fill()
  ctx.lineWidth = item.selected ? 8 : 4
  ctx.strokeStyle = item.selected ? 'rgba(56,189,248,0.95)' : 'rgba(120,166,196,0.55)'
  ctx.stroke()

  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.font = '92px "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", sans-serif'
  ctx.fillText(item.emoji, size / 2, 104)

  ctx.fillStyle = '#0f2b3a'
  const label = item.name.length > 8 ? `${item.name.slice(0, 8)}…` : item.name
  // 名字长一点就缩字号，尽量别溢出卡片
  const fontSize = label.length > 6 ? 26 : label.length > 4 ? 30 : 34
  ctx.font = `600 ${fontSize}px system-ui, "Microsoft YaHei", sans-serif`
  ctx.fillText(label, size / 2, 196, size - 56)

  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 4
  return tex
}

/** 地面上的柔和投影，避免机体「飘」在深色背景上 */
function contactShadowTexture(): THREE.CanvasTexture {
  const size = 256
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')!
  const grad = ctx.createRadialGradient(size / 2, size / 2, 10, size / 2, size / 2, size / 2)
  grad.addColorStop(0, 'rgba(0,0,0,0.55)')
  grad.addColorStop(0.55, 'rgba(0,0,0,0.22)')
  grad.addColorStop(1, 'rgba(0,0,0,0)')
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, size, size)
  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

export function createFridgeScene(host: HTMLElement, opts: CreateOptions): FridgeSceneHandle {
  const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false

  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(36, 1, 0.4, 24)
  const baseDistance = 3.9
  const cameraDir = new THREE.Vector3(0.52, 0.34, 1).normalize()
  let distance = baseDistance
  const targetPoint = new THREE.Vector3(0, (BODY.h + PLINTH_H) * 0.5, 0)
  const focus = new THREE.Vector3()

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' })
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1))
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = THREE.PCFSoftShadowMap
  // 卡通材质要的是平涂色块，ACES 会把糖果色压灰，这里直接关掉色调映射
  renderer.toneMapping = THREE.NoToneMapping
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.domElement.style.display = 'block'
  renderer.domElement.style.width = '100%'
  renderer.domElement.style.height = '100%'
  renderer.domElement.style.touchAction = 'none'
  renderer.domElement.style.cursor = 'grab'
  host.appendChild(renderer.domElement)

  // —— 灯光：卡通风格不用环境反射，一盏主光 + 一盏轮廓光 + 顶部补光就够 ——
  scene.add(new THREE.HemisphereLight(0xffffff, 0x2a2f3a, 0.58))

  const keyLight = new THREE.DirectionalLight(0xffffff, 0.84)
  keyLight.position.set(2.6, 4.2, 3.2)
  keyLight.castShadow = true
  keyLight.shadow.mapSize.set(1024, 1024)
  keyLight.shadow.camera.near = 0.5
  keyLight.shadow.camera.far = 12
  keyLight.shadow.camera.left = -2.4
  keyLight.shadow.camera.right = 2.4
  keyLight.shadow.camera.top = 3.4
  keyLight.shadow.camera.bottom = -1
  keyLight.shadow.bias = -0.0012
  keyLight.shadow.normalBias = 0.02
  scene.add(keyLight)

  const rimLight = new THREE.DirectionalLight(0xffd9b0, 0.5)
  rimLight.position.set(-3.2, 2.4, -2.4)
  scene.add(rimLight)

  // 正面补光：暗色背景里机身不至于糊成一团
  const fillLight = new THREE.DirectionalLight(0xffffff, 0.34)
  fillLight.position.set(-0.6, 1.2, 4.2)
  scene.add(fillLight)

  const floorShadow = new THREE.Mesh(
    new THREE.PlaneGeometry(3.4, 2.6),
    new THREE.MeshBasicMaterial({ map: contactShadowTexture(), transparent: true, depthWrite: false, opacity: 0.9 }),
  )
  floorShadow.rotation.x = -Math.PI / 2
  floorShadow.position.y = 0.002
  scene.add(floorShadow)

  // —— 机体 ——
  const orbit = new THREE.Group()
  orbit.position.y = (BODY.h + PLINTH_H) / 2
  scene.add(orbit)
  const body = new THREE.Group()
  // 机身整体抬到小底座上，脚下留出深色踢脚，矮胖感更明显
  body.position.y = -BODY.h / 2 + PLINTH_H / 2
  orbit.add(body)

  // —— 卡通材质：全部走 Toon（三段明暗）+ 统一描边色，换皮肤只改 color ——
  let skin: FridgeSkin = getSkin(opts.skinId)
  const gradientMap = toonGradient()
  const toonMat = (color: number) => new THREE.MeshToonMaterial({ color, gradientMap })

  const bodyMat = toonMat(skin.body)
  const doorMat = toonMat(skin.body)
  const accentMat = toonMat(skin.doorAccent)
  const handleMat = toonMat(skin.handle)
  const trimMat = toonMat(skin.trim)
  const linerMat = new THREE.MeshToonMaterial({
    color: skin.liner,
    gradientMap,
    side: THREE.DoubleSide,
    // 内胆平面紧贴箱体内壁，靠深度偏移压掉 z-fighting（旋转时不会闪）
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  })
  const doorLinerMat = toonMat(skin.liner)
  const outlineMat = new THREE.MeshBasicMaterial({ color: skin.outline, side: THREE.BackSide })
  const ledMat = new THREE.MeshBasicMaterial({ color: 0xfff4c9 })

  const panel = (w: number, h: number, d: number, x: number, y: number, z: number) => {
    const mesh = new THREE.Mesh(rounded(w, h, d, 0.045), bodyMat)
    mesh.position.set(x, y, z)
    mesh.castShadow = true
    mesh.receiveShadow = true
    // 箱体板是拼接的、彼此齐平，套外壳描边会在接缝处露出黑色碎片，所以这里不描边，
    // 轮廓感交给门板与把手的描边 + 卡通明暗带。
    body.add(mesh)
    return mesh
  }

  // 五块箱体板：留出前脸空腔
  panel(BODY.w, BODY.h, BODY.wall, 0, BODY.h / 2, -BODY.d / 2 + BODY.wall / 2) // 背板
  panel(BODY.wall, BODY.h, BODY.d, -BODY.w / 2 + BODY.wall / 2, BODY.h / 2, 0) // 左
  panel(BODY.wall, BODY.h, BODY.d, BODY.w / 2 - BODY.wall / 2, BODY.h / 2, 0) // 右
  panel(BODY.w, BODY.wall, BODY.d, 0, BODY.h - BODY.wall / 2, 0) // 顶
  panel(BODY.w, BODY.wall, BODY.d, 0, BODY.wall / 2, 0) // 底

  // 踢脚底座：比机身窄一圈、颜色压深，看起来像圆滚滚的机身站在小凳子上
  const plinth = new THREE.Mesh(rounded(BODY.w + 0.08, PLINTH_H, BODY.d + 0.08, 0.04), trimMat)
  plinth.position.set(0, -PLINTH_H / 2, 0)
  plinth.castShadow = true
  plinth.receiveShadow = true
  body.add(plinth)

  // 分界隔板（冷冻室 / 冷藏室之间）
  const divider = new THREE.Mesh(rounded(BODY.w - BODY.wall * 2, 0.05, BODY.d - BODY.wall, 0.024), doorLinerMat)
  divider.position.set(0, DOOR_GAP, BODY.wall / 2)
  divider.castShadow = true
  body.add(divider)

  // 内胆：背板/左右/顶底各一片，浅色，让腔内看起来是「亮着的」
  const liner = new THREE.Group()
  body.add(liner)
  // 内胆平面统一从箱板内表面往里再退 LINER_GAP，否则和箱板共面 → 旋转时 z-fighting 闪烁
  const LINER_GAP = 0.01
  const innerZBack = -BODY.d / 2 + BODY.wall + LINER_GAP
  const addLiner = (geo: THREE.BufferGeometry, pos: [number, number, number], rot?: [number, number, number]) => {
    const mesh = new THREE.Mesh(geo, linerMat)
    mesh.position.set(...pos)
    if (rot) mesh.rotation.set(...rot)
    // 内胆是贴着灯光的平面，收阴影会出现摩尔纹，这里不参与阴影
    mesh.receiveShadow = false
    liner.add(mesh)
  }
  addLiner(new THREE.PlaneGeometry(INNER.w, INNER.h), [0, BODY.h / 2, innerZBack], [0, Math.PI, 0])
  addLiner(new THREE.PlaneGeometry(INNER.d, INNER.h), [-INNER.w / 2 + LINER_GAP, BODY.h / 2, -BODY.d / 2 + BODY.wall + INNER.d / 2], [0, Math.PI / 2, 0])
  addLiner(new THREE.PlaneGeometry(INNER.d, INNER.h), [INNER.w / 2 - LINER_GAP, BODY.h / 2, -BODY.d / 2 + BODY.wall + INNER.d / 2], [0, -Math.PI / 2, 0])
  addLiner(new THREE.PlaneGeometry(INNER.w, INNER.d), [0, BODY.h - BODY.wall - LINER_GAP, -BODY.d / 2 + BODY.wall + INNER.d / 2], [Math.PI / 2, 0, 0])
  addLiner(new THREE.PlaneGeometry(INNER.w, INNER.d), [0, BODY.wall + LINER_GAP, -BODY.d / 2 + BODY.wall + INNER.d / 2], [-Math.PI / 2, 0, 0])

  // 顶部 LED 灯带，腔内有光源的感觉（点光真开阴影太贵，这里用自发光条 + 一盏弱光）
  const led = new THREE.Mesh(new THREE.BoxGeometry(INNER.w * 0.86, 0.012, 0.05), ledMat)
  led.position.set(0, BODY.h - BODY.wall - 0.03, BODY.d / 2 - 0.12)
  body.add(led)
  const innerLight = new THREE.PointLight(0xbfe9ff, 2.6, 2.6, 2)
  innerLight.position.set(0, BODY.h - 0.25, 0.05)
  body.add(innerLight)

  // 货架 / 果蔬抽屉
  // 货架玻璃：卡通版不做真折射（transmission 太贵），用半透明平涂代替
  const glassMat = new THREE.MeshStandardMaterial({
    color: skin.glass,
    roughness: 1,
    metalness: 0,
    transparent: true,
    opacity: 0.4,
    side: THREE.DoubleSide,
  })
  const addShelf = (y: number) => {
    const shelf = new THREE.Mesh(new THREE.BoxGeometry(INNER.w - 0.02, 0.014, INNER.d - 0.06), glassMat)
    shelf.position.set(0, y, -BODY.d / 2 + BODY.wall + (INNER.d - 0.06) / 2 + 0.03)
    shelf.receiveShadow = true
    body.add(shelf)
    const trim = new THREE.Mesh(new THREE.BoxGeometry(INNER.w - 0.02, 0.02, 0.02), trimMat)
    trim.position.set(0, y - 0.016, BODY.d / 2 - 0.14)
    body.add(trim)
  }
  addShelf(ZONE_LAYOUT.cold.shelf)
  addShelf(ZONE_LAYOUT.freezer.shelf)

  const drawerMat = new THREE.MeshStandardMaterial({
    color: skin.glass,
    roughness: 1,
    metalness: 0,
    transparent: true,
    opacity: 0.55,
  })
  const drawer = new THREE.Mesh(rounded(INNER.w - 0.06, 0.3, INNER.d - 0.12, 0.03), drawerMat)
  drawer.position.set(0, ZONE_LAYOUT.crisper.shelf + 0.06, -BODY.d / 2 + BODY.wall + (INNER.d - 0.12) / 2 + 0.05)
  body.add(drawer)

  // —— 门（两个铰链组，铰链在左侧）——
  interface DoorParts {
    pivot: THREE.Group
    meshes: THREE.Mesh[]
  }
  const doors: DoorParts[] = []

  const makeDoor = (bottom: number, top: number, label: string, material: THREE.Material, dial = false): DoorParts => {
    const height = top - bottom
    const pivot = new THREE.Group()
    // 门比箱体略宽一点点，盖住前脸接缝，铰链仍留 2mm 缝
    const width = BODY.w + 0.03
    pivot.position.set(-BODY.w / 2 - 0.012, (bottom + top) / 2, BODY.d / 2 + DOOR_THICK / 2)
    body.add(pivot)

    // 超厚圆角门板：厚 13cm、圆角 1/2 厚度，是卡通感的主要来源
    const slab = new THREE.Mesh(rounded(width, height, DOOR_THICK, DOOR_THICK * 0.46), material)
    slab.position.set(width / 2, 0, 0)
    slab.castShadow = true
    slab.receiveShadow = true
    slab.name = label
    addOutline(slab, outlineMat, [1.008, 1.006, 1])
    pivot.add(slab)

    // 门内衬（开门后看到的浅色内壁）：退到门背面以内 8mm，避免和门板共面闪烁
    const inner = new THREE.Mesh(new THREE.PlaneGeometry(width - 0.08, height - 0.08), doorLinerMat)
    inner.position.set(width / 2, 0, -DOOR_THICK / 2 + 0.008)
    inner.rotation.y = Math.PI
    pivot.add(inner)

    // 横向胶囊把手：贴在上沿附近，卡通冰箱的标志性造型
    const handleY = height / 2 - Math.min(0.22, height * 0.24)
    const handle = new THREE.Mesh(rounded(0.46, 0.11, 0.11, 0.055), handleMat)
    handle.position.set(0.3, handleY, DOOR_THICK / 2 + 0.048)
    handle.castShadow = true
    addOutline(handle, outlineMat, [1.06, 1.12, 1.12])
    pivot.add(handle)

    // 两个小支脚把把手架在门上，看起来是"装上去的"
    for (const dx of [-0.1, 0.1]) {
      const foot = new THREE.Mesh(rounded(0.06, 0.06, DOOR_THICK / 2, 0.02), trimMat)
      foot.position.set(0.3 + dx, handleY, DOOR_THICK / 4 + 0.012)
      pivot.add(foot)
    }

    // 冷冻门右上角一个小圆纽，像老式冰箱的温控旋钮，造型上更"玩具"
    if (dial) {
      const knob = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.065, 0.035, 32), handleMat)
      knob.rotation.x = Math.PI / 2
      knob.position.set(width - 0.26, handleY, DOOR_THICK / 2 + 0.017)
      knob.castShadow = true
      pivot.add(knob)
      const dot = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.024, 0.042, 24), doorLinerMat)
      dot.rotation.x = Math.PI / 2
      dot.position.copy(knob.position)
      pivot.add(dot)
    }

    doors.push({ pivot, meshes: [slab] })
    return { pivot, meshes: [slab] }
  }

  makeDoor(0.012, DOOR_GAP - 0.012, 'main-door', doorMat)
  makeDoor(DOOR_GAP + 0.012, BODY.h - 0.012, 'freezer-door', accentMat, true)

  const itemGroup = new THREE.Group()
  body.add(itemGroup)
  const sprites = new Map<string, THREE.Sprite>()
  const itemMaterials: THREE.Material[] = []
  const itemTextures: THREE.CanvasTexture[] = []

  function rebuildItems(items: FridgeSceneItem[]) {
    for (const sprite of sprites.values()) {
      itemGroup.remove(sprite)
      const mat = sprite.material as THREE.SpriteMaterial
      mat.map?.dispose()
      mat.dispose()
    }
    sprites.clear()
    itemMaterials.length = 0
    itemTextures.length = 0

    const grouped: Record<string, FridgeSceneItem[]> = { cold: [], crisper: [], freezer: [] }
    for (const item of items) grouped[item.zone].push(item)

    for (const [zone, list] of Object.entries(grouped) as [FridgeSceneItem['zone'], FridgeSceneItem[]][]) {
      const layout = ZONE_LAYOUT[zone]
      list.slice(0, layout.max).forEach((item, index) => {
        const column = index % COLUMN_X.length
        const row = Math.floor(index / COLUMN_X.length)
        const scale = row === 0 ? 0.2 : 0.18
        const texture = itemTexture(item)
        itemTextures.push(texture)
        const material = new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false })
        itemMaterials.push(material)
        const sprite = new THREE.Sprite(material)
        sprite.position.set(
          COLUMN_X[column] + (row === 0 ? 0 : -0.08),
          layout.shelf + scale / 2 + (row === 0 ? 0.02 : 0.23),
          (row === 0 ? 0.08 : -0.02) + (zone === 'crisper' ? 0.02 : 0),
        )
        sprite.scale.setScalar(scale * (item.selected ? 1.14 : 1))
        sprite.userData.id = item.id
        sprite.userData.baseScale = scale
        sprite.userData.selected = item.selected
        itemGroup.add(sprite)
        sprites.set(item.id, sprite)
      })
    }
  }

  // —— 交互状态 ——
  let openAmount = opts.open ? 1 : 0
  let openTarget = opts.open ? 1 : 0
  let dragging = false
  let pointerId: number | null = null
  let lastX = 0
  let lastY = 0
  let moved = 0
  let spinVelocity = 0
  let lastInteraction = performance.now()
  let hoverId: string | null = null

  const raycaster = new THREE.Raycaster()
  const ndc = new THREE.Vector2()

  function pick(clientX: number, clientY: number) {
    const rect = renderer.domElement.getBoundingClientRect()
    ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1
    ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1
    raycaster.setFromCamera(ndc, camera)
    const spriteHits = raycaster.intersectObjects([...sprites.values()], false)
    if (spriteHits.length) return { kind: 'item' as const, id: String(spriteHits[0].object.userData.id) }
    const doorHits = raycaster.intersectObjects(doors.flatMap((d) => d.meshes), false)
    if (doorHits.length) return { kind: 'door' as const }
    return null
  }

  function applyZoom(delta: number) {
    distance = THREE.MathUtils.clamp(distance + delta, baseDistance * 0.62, baseDistance * 1.45)
  }

  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return
    dragging = true
    pointerId = event.pointerId
    lastX = event.clientX
    lastY = event.clientY
    moved = 0
    spinVelocity = 0
    lastInteraction = performance.now()
    renderer.domElement.setPointerCapture(event.pointerId)
    renderer.domElement.style.cursor = 'grabbing'
  }

  const onPointerMove = (event: PointerEvent) => {
    if (!dragging) {
      const hit = pick(event.clientX, event.clientY)
      const nextHover = hit?.kind === 'item' ? hit.id : null
      if (nextHover !== hoverId) {
        hoverId = nextHover
        renderer.domElement.style.cursor = nextHover ? 'pointer' : 'grab'
      }
      return
    }
    const dx = event.clientX - lastX
    const dy = event.clientY - lastY
    lastX = event.clientX
    lastY = event.clientY
    moved += Math.abs(dx) + Math.abs(dy)

    orbit.rotation.y += dx * 0.0085
    orbit.rotation.x = THREE.MathUtils.clamp(orbit.rotation.x + dy * 0.0055, -0.24, 0.36)
    spinVelocity = dx * 0.0085 * 60
    lastInteraction = performance.now()
  }

  const endDrag = () => {
    if (!dragging) return
    dragging = false
    pointerId = null
    renderer.domElement.style.cursor = hoverId ? 'pointer' : 'grab'
    lastInteraction = performance.now()
  }

  const onPointerUp = (event: PointerEvent) => {
    const wasDragging = dragging
    if (pointerId !== null && event.pointerId !== pointerId) return
    if (renderer.domElement.hasPointerCapture(event.pointerId)) {
      renderer.domElement.releasePointerCapture(event.pointerId)
    }
    endDrag()
    if (!wasDragging || moved > 8) return
    // 位移很小 → 当成点击
    const hit = pick(event.clientX, event.clientY)
    if (!hit) return
    if (hit.kind === 'item') opts.onSelect(hit.id)
    else opts.onToggle()
  }

  const onWheel = (event: WheelEvent) => {
    event.preventDefault()
    applyZoom(event.deltaY * 0.0022)
    lastInteraction = performance.now()
  }

  const onDoubleClick = () => {
    orbit.rotation.y = 0
    orbit.rotation.x = 0.06
    distance = baseDistance
    spinVelocity = 0
    lastInteraction = performance.now()
  }

  const canvasEl = renderer.domElement
  canvasEl.addEventListener('pointerdown', onPointerDown)
  canvasEl.addEventListener('pointermove', onPointerMove)
  canvasEl.addEventListener('pointerup', onPointerUp)
  canvasEl.addEventListener('pointercancel', endDrag)
  canvasEl.addEventListener('wheel', onWheel, { passive: false })
  canvasEl.addEventListener('dblclick', onDoubleClick)

  const resize = () => {
    const width = Math.max(1, host.clientWidth)
    const height = Math.max(1, host.clientHeight)
    camera.aspect = width / height
    camera.updateProjectionMatrix()
    renderer.setSize(width, height, false)
  }
  const observer = new ResizeObserver(resize)
  observer.observe(host)
  resize()

  orbit.rotation.y = -0.42
  orbit.rotation.x = 0.06
  let raf = 0
  let lastFrame = performance.now()

  function frame(now: number) {
    raf = requestAnimationFrame(frame)
    const dt = Math.min(0.05, (now - lastFrame) / 1000)
    lastFrame = now

    // 门开合缓动（每帧直接写角度，确保初始 open=true 时也是开着的）
    if (Math.abs(openTarget - openAmount) > 0.0005) {
      openAmount += (openTarget - openAmount) * Math.min(1, dt * 7)
    }
    for (const door of doors) door.pivot.rotation.y = -openAmount * 1.95

    // 松手后的惯性 & 空闲自转
    if (!dragging) {
      if (Math.abs(spinVelocity) > 0.02) {
        orbit.rotation.y += spinVelocity * dt
        spinVelocity *= Math.exp(-4.2 * dt)
      } else if (!reduceMotion && now - lastInteraction > 6000) {
        orbit.rotation.y += dt * 0.16
      }
    }

    // 相机：开门时后退并把视线往门那边挪一点，两扇门才都在画面里
    const offset = cameraDir.clone().multiplyScalar(distance * (1 + 0.3 * openAmount))
    camera.position.copy(focus.copy(targetPoint).setX(-0.42 * openAmount)).add(offset)
    camera.lookAt(focus)

    // 选中的卡片轻微跳动
    for (const [id, sprite] of sprites) {
      const base = Number(sprite.userData.baseScale ?? 0.3)
      const wanted = base * (sprite.userData.selected ? 1.14 : id === hoverId ? 1.08 : 1)
      const next = THREE.MathUtils.lerp(sprite.scale.x, wanted, Math.min(1, dt * 10))
      sprite.scale.setScalar(next)
    }

    renderer.render(scene, camera)
  }
  raf = requestAnimationFrame(frame)

  const onVisibility = () => {
    if (document.hidden) {
      cancelAnimationFrame(raf)
      raf = 0
    } else if (!raf) {
      lastFrame = performance.now()
      raf = requestAnimationFrame(frame)
    }
  }
  document.addEventListener('visibilitychange', onVisibility)

  /** 换皮肤：只改已有材质的颜色，不重建几何、不打断动画 */
  function applySkin(next: FridgeSkin) {
    skin = next
    bodyMat.color.setHex(next.body)
    doorMat.color.setHex(next.body)
    accentMat.color.setHex(next.doorAccent)
    handleMat.color.setHex(next.handle)
    trimMat.color.setHex(next.trim)
    linerMat.color.setHex(next.liner)
    doorLinerMat.color.setHex(next.liner)
    glassMat.color.setHex(next.glass)
    drawerMat.color.setHex(next.glass)
    outlineMat.color.setHex(next.outline)
  }

  return {
    setItems(items) {
      rebuildItems(items)
    },
    setOpen(open) {
      openTarget = open ? 1 : 0
    },
    setSkin(skinId: string) {
      applySkin(getSkin(skinId))
    },
    dispose() {
      cancelAnimationFrame(raf)
      document.removeEventListener('visibilitychange', onVisibility)
      observer.disconnect()
      canvasEl.removeEventListener('pointerdown', onPointerDown)
      canvasEl.removeEventListener('pointermove', onPointerMove)
      canvasEl.removeEventListener('pointerup', onPointerUp)
      canvasEl.removeEventListener('pointercancel', endDrag)
      canvasEl.removeEventListener('wheel', onWheel)
      canvasEl.removeEventListener('dblclick', onDoubleClick)
      for (const tex of itemTextures) tex.dispose()
      for (const mat of itemMaterials) mat.dispose()
      scene.traverse((obj) => {
        const mesh = obj as THREE.Mesh
        if (mesh.geometry) mesh.geometry.dispose()
        const material = mesh.material as THREE.Material | THREE.Material[] | undefined
        if (Array.isArray(material)) material.forEach((m) => m.dispose())
        else material?.dispose()
      })
      gradientMap.dispose()
      renderer.dispose()
      canvasEl.remove()
    },
  }
}
