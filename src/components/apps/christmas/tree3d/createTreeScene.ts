/**
 * 圣诞树的 three.js 场景：分层锥体树 + 螺旋彩灯 + 飘雪 + 顶上金星 + 问候飘带。
 *
 * 结构约定
 * - `tree` 组（树/彩灯/礼物/星星）绕自身竖轴旋转：拖动改 yaw，松手带惯性，空闲后自动慢转；
 *   **相机不动**，所以「转的是树」而不是「人在绕圈」，树顶金星与树底礼物都不会跑位。
 * - 问候飘带是位于树前的一枚 Sprite（永远面向相机）：树转任意角度，名字都朝观众、都可读。
 * - 飘雪与地面雪池挂在场景根上，不跟着树转——雪是环境，不是树的装饰。
 * - 彩灯/飘雪各自一个自定义 ShaderMaterial：闪烁与下落全在 GPU 上算，主线程每帧只更新一个
 *   `uTime`，手机上也不会因为几千个粒子掉帧。
 *
 * 只导出 createTreeScene 一个入口，React 侧只负责挂载、派发问候语与销毁，不碰 three 细节。
 */
import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'

export interface TreeSceneHandle {
  /** 换问候语：只重画飘带贴图，不重建场景 */
  setGreeting: (text: string) => void
  /** 空闲自动旋转开关 */
  setAutoRotate: (on: boolean) => void
  /** 回到初始视角（树正对镜头、默认距离） */
  resetView: () => void
  dispose: () => void
}

export interface TreeSceneOptions {
  /** 初始问候语（如「张三 圣诞快乐」） */
  greeting: string
  /** 是否空闲自动旋转，缺省开 */
  autoRotate?: boolean
  /** 首次真实交互（拖动/滚轮）回调：背景音乐必须在用户手势里启动 */
  onFirstInteract?: () => void
}

/** 树上彩灯的配色：红、金、冰蓝、粉、薄荷、橙 */
const BULB_COLORS = [0xff4d4d, 0xffd166, 0x7ce7ff, 0xff8ad8, 0x8dff9e, 0xffa14d]

/** 树体尺寸（单位：场景单位，约等于「米」） */
const LAYERS = 6
const BASE_RADIUS = 1.28
const LAYER_HEIGHT = 1.45
const LAYER_STEP = 0.46
const TREE_TOP = (LAYERS - 1) * LAYER_STEP + LAYER_HEIGHT * (1 - 0.06 * (LAYERS - 1))
const VIEW_TARGET_Y = 1.82
const BASE_DISTANCE = 10
const FOV = 38

/** 固定种子：每次打开树的造型、彩灯位置、礼物摆放都一致，截图/分享不会「每次都不一样」 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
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

/** 一张径向渐变贴图：星光晕、地面雪池、粒子都用它（画一次，多处共享） */
function radialTexture(inner: string, middle: string, outer: string, size = 128): THREE.Texture {
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')!
  const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2)
  grad.addColorStop(0, inner)
  grad.addColorStop(0.45, middle)
  grad.addColorStop(1, outer)
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, size, size)
  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

/** 平涂锥体：顶点做轻微径向抖动 + flatShading，得到手作低模树冠的层次感 */
function coneLayer(radius: number, height: number, rand: () => number): THREE.BufferGeometry {
  const geo = new THREE.ConeGeometry(radius, height, 28, 4, true)
  const pos = geo.attributes.position
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i)
    const y = pos.getY(i)
    const z = pos.getZ(i)
    const r = Math.hypot(x, z)
    if (r < 1e-4) continue
    // 越靠锥尖抖动越小，树冠才不会被撕成锯齿
    const taper = 1 - (y + height / 2) / height
    const k = 1 + (rand() - 0.5) * 0.16 * taper
    pos.setX(i, x * k)
    pos.setZ(i, z * k)
  }
  geo.computeVertexNormals()
  return geo
}

function starGeometry(): THREE.BufferGeometry {
  const shape = new THREE.Shape()
  const points = 5
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 === 0 ? 0.5 : 0.21
    const angle = -Math.PI / 2 + (i * Math.PI) / points
    const x = Math.cos(angle) * r
    const y = Math.sin(angle) * r
    if (i === 0) shape.moveTo(x, y)
    else shape.lineTo(x, y)
  }
  shape.closePath()
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.09,
    bevelEnabled: true,
    bevelThickness: 0.03,
    bevelSize: 0.03,
    bevelSegments: 2,
    curveSegments: 2,
  })
  geo.center()
  return geo
}

export function createTreeScene(host: HTMLElement, opts: TreeSceneOptions): TreeSceneHandle {
  const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
  const rand = mulberry32(0x1a2b3c)

  // ———————————————— 基础三件套 ————————————————
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 80)

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' })
  const pixelRatio = Math.min(2, window.devicePixelRatio || 1)
  renderer.setPixelRatio(pixelRatio)
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = THREE.PCFShadowMap
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.32
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.domElement.style.display = 'block'
  renderer.domElement.style.width = '100%'
  renderer.domElement.style.height = '100%'
  renderer.domElement.style.touchAction = 'none'
  renderer.domElement.style.cursor = 'grab'
  host.appendChild(renderer.domElement)
  const canvasEl = renderer.domElement

  // ———————————————— 灯光 ————————————————
  scene.add(new THREE.HemisphereLight(0xcfe2ff, 0x0a1e18, 0.62))

  const keyLight = new THREE.DirectionalLight(0xfff1d0, 1.35)
  keyLight.position.set(4.2, 7.5, 5.2)
  keyLight.castShadow = true
  keyLight.shadow.mapSize.set(1024, 1024)
  keyLight.shadow.camera.near = 1
  keyLight.shadow.camera.far = 20
  keyLight.shadow.camera.left = -4
  keyLight.shadow.camera.right = 4
  keyLight.shadow.camera.top = 6
  keyLight.shadow.camera.bottom = -2
  keyLight.shadow.bias = -0.0015
  keyLight.shadow.normalBias = 0.02
  scene.add(keyLight)

  const coolLight = new THREE.PointLight(0x5fa8ff, 26, 14, 2)
  coolLight.position.set(-3.6, 2.6, -3.2)
  scene.add(coolLight)

  const starLight = new THREE.PointLight(0xffce7a, 22, 9, 2)
  starLight.position.set(0, TREE_TOP + 0.32, 0.35)
  scene.add(starLight)

  // ———————————————— 雪地与地面光池 ————————————————
  const ground = new THREE.Mesh(
    new THREE.CircleGeometry(6.4, 56),
    new THREE.MeshStandardMaterial({ color: 0x1d3548, roughness: 0.92, metalness: 0.04 }),
  )
  ground.rotation.x = -Math.PI / 2
  ground.position.y = -0.002
  ground.receiveShadow = true
  scene.add(ground)

  const glowTex = radialTexture('rgba(255,255,255,1)', 'rgba(160,220,255,0.34)', 'rgba(120,190,255,0)', 128)
  const pool = new THREE.Mesh(
    new THREE.PlaneGeometry(5.4, 5.4),
    new THREE.MeshBasicMaterial({ map: glowTex, transparent: true, opacity: 0.3, depthWrite: false, blending: THREE.AdditiveBlending }),
  )
  pool.rotation.x = -Math.PI / 2
  pool.position.y = 0.004
  scene.add(pool)

  // ———————————————— 树 ————————————————
  const tree = new THREE.Group()
  scene.add(tree)

  const foliageMat = new THREE.MeshStandardMaterial({
    color: 0x0f5a3a,
    roughness: 0.78,
    metalness: 0.04,
    flatShading: true,
    emissive: 0x04170f,
    emissiveIntensity: 1,
  })
  const foliageDeepMat = new THREE.MeshStandardMaterial({
    color: 0x0a3f2b,
    roughness: 0.82,
    metalness: 0.04,
    flatShading: true,
    emissive: 0x02110b,
    emissiveIntensity: 1,
  })

  const trunk = new THREE.Mesh(
    new THREE.CylinderGeometry(0.17, 0.24, 0.62, 12),
    new THREE.MeshStandardMaterial({ color: 0x5b3b26, roughness: 0.9 }),
  )
  trunk.position.y = 0.26
  trunk.castShadow = true
  trunk.receiveShadow = true
  tree.add(trunk)

  for (let i = 0; i < LAYERS; i++) {
    const radius = BASE_RADIUS * (1 - 0.152 * i)
    const height = LAYER_HEIGHT * (1 - 0.06 * i)
    const cone = new THREE.Mesh(coneLayer(radius, height, rand), i % 2 === 0 ? foliageMat : foliageDeepMat)
    cone.position.y = i * LAYER_STEP + height / 2
    cone.castShadow = true
    cone.receiveShadow = true
    tree.add(cone)
  }

  // ———————————————— 螺旋彩灯（GPU 闪烁） ————————————————
  const bulbPositions: number[] = []
  const bulbColors: number[] = []
  const bulbSizes: number[] = []
  const bulbPhases: number[] = []
  const color = new THREE.Color()
  for (let i = 0; i < LAYERS; i++) {
    const radius = BASE_RADIUS * (1 - 0.152 * i)
    const height = LAYER_HEIGHT * (1 - 0.06 * i)
    const baseY = i * LAYER_STEP
    const count = 60 - i * 8
    for (let k = 0; k < count; k++) {
      const u = (k + 0.4) / count
      const y = baseY + u * height * 0.94
      const r = radius * (1 - u) * 0.97 + 0.045
      const angle = i * 1.9 + u * Math.PI * 2 * 1.75
      bulbPositions.push(Math.cos(angle) * r, y, Math.sin(angle) * r)
      color.setHex(BULB_COLORS[Math.floor(rand() * BULB_COLORS.length)])
      bulbColors.push(color.r, color.g, color.b)
      // aSize 是「世界尺寸」量级的点径系数，配合 gl_PointSize 里的 300 系数与 DPR，
      // 在默认视距下大约落在 10–20 CSS px，像灯泡而不是像素噪点
      bulbSizes.push(0.19 + rand() * 0.16)
      bulbPhases.push(rand() * Math.PI * 2)
    }
  }

  const bulbGeo = new THREE.BufferGeometry()
  bulbGeo.setAttribute('position', new THREE.Float32BufferAttribute(bulbPositions, 3))
  bulbGeo.setAttribute('aColor', new THREE.Float32BufferAttribute(bulbColors, 3))
  bulbGeo.setAttribute('aSize', new THREE.Float32BufferAttribute(bulbSizes, 1))
  bulbGeo.setAttribute('aPhase', new THREE.Float32BufferAttribute(bulbPhases, 1))

  const bulbMat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uPixelRatio: { value: pixelRatio } },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      attribute vec3 aColor;
      attribute float aSize;
      attribute float aPhase;
      uniform float uTime;
      uniform float uPixelRatio;
      varying vec3 vColor;
      varying float vGlow;
      void main() {
        vColor = aColor;
        float twinkle = 0.55 + 0.45 * sin(uTime * 2.1 + aPhase);
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = min(aSize * (1.0 + 0.45 * twinkle) * uPixelRatio * (300.0 / max(0.2, -mv.z)), 44.0 * uPixelRatio);
        gl_Position = projectionMatrix * mv;
        vGlow = 0.35 + 0.65 * twinkle;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vColor;
      varying float vGlow;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        float halo = smoothstep(0.5, 0.0, d);
        float core = pow(max(0.0, 1.0 - d * 2.0), 2.0);
        float alpha = (halo * 0.55 + core) * vGlow;
        if (alpha < 0.01) discard;
        gl_FragColor = vec4(vColor * (0.7 + 0.9 * core), alpha);
      }
    `,
  })
  const bulbs = new THREE.Points(bulbGeo, bulbMat)
  tree.add(bulbs)

  // ———————————————— 顶上金星 ————————————————
  const star = new THREE.Mesh(
    starGeometry(),
    new THREE.MeshStandardMaterial({
      color: 0xfff0b0,
      emissive: 0xffb63c,
      emissiveIntensity: 1.5,
      metalness: 0.45,
      roughness: 0.28,
    }),
  )
  star.position.y = TREE_TOP + 0.16
  star.scale.setScalar(0.78)
  tree.add(star)

  const starGlowTex = radialTexture('rgba(255,246,214,1)', 'rgba(255,196,90,0.5)', 'rgba(255,150,40,0)', 192)
  const starGlow = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: starGlowTex,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      opacity: 0.95,
    }),
  )
  starGlow.position.copy(star.position)
  starGlow.scale.setScalar(1.85)
  tree.add(starGlow)

  // ———————————————— 树底礼物 ————————————————
  const giftColors = [0xd63a3a, 0x2f7bd6, 0xe8b23c, 0x2f9e63, 0xb45fd0]
  const ribbonMat = new THREE.MeshStandardMaterial({ color: 0xffe08a, roughness: 0.42, metalness: 0.32 })
  for (let i = 0; i < 6; i++) {
    const size = 0.34 + rand() * 0.22
    const box = new THREE.Mesh(
      new RoundedBoxGeometry(size, size * (0.72 + rand() * 0.3), size, 4, 0.05),
      new THREE.MeshStandardMaterial({ color: giftColors[i % giftColors.length], roughness: 0.55, metalness: 0.12 }),
    )
    const angle = (i / 6) * Math.PI * 2 + rand() * 0.5
    const dist = 1.16 + rand() * 0.4
    box.position.set(Math.cos(angle) * dist, (size * 0.8) / 2, Math.sin(angle) * dist)
    box.rotation.y = rand() * Math.PI
    box.castShadow = true
    box.receiveShadow = true

    const ribbonA = new THREE.Mesh(new THREE.BoxGeometry(size * 0.14, size * 1.02, size * 1.04), ribbonMat)
    const ribbonB = new THREE.Mesh(new THREE.BoxGeometry(size * 1.04, size * 1.02, size * 0.14), ribbonMat)
    box.add(ribbonA, ribbonB)
    tree.add(box)
  }

  // ———————————————— 飘雪（GPU 下落 + 摆动） ————————————————
  const SNOW_COUNT = 1500
  const SNOW_RANGE = 12
  const snowPositions = new Float32Array(SNOW_COUNT * 3)
  const snowSpeed = new Float32Array(SNOW_COUNT)
  const snowPhase = new Float32Array(SNOW_COUNT)
  const snowSize = new Float32Array(SNOW_COUNT)
  for (let i = 0; i < SNOW_COUNT; i++) {
    snowPositions[i * 3] = (rand() - 0.5) * 14
    snowPositions[i * 3 + 1] = rand() * SNOW_RANGE
    snowPositions[i * 3 + 2] = (rand() - 0.5) * 14
    snowSpeed[i] = 0.35 + rand() * 0.85
    snowPhase[i] = rand() * Math.PI * 2
    snowSize[i] = 1.1 + rand() * 2.2
  }
  const snowGeo = new THREE.BufferGeometry()
  snowGeo.setAttribute('position', new THREE.BufferAttribute(snowPositions, 3))
  snowGeo.setAttribute('aSpeed', new THREE.BufferAttribute(snowSpeed, 1))
  snowGeo.setAttribute('aPhase', new THREE.BufferAttribute(snowPhase, 1))
  snowGeo.setAttribute('aSize', new THREE.BufferAttribute(snowSize, 1))

  const snowMat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uPixelRatio: { value: pixelRatio } },
    transparent: true,
    depthWrite: false,
    vertexShader: /* glsl */ `
      attribute float aSpeed;
      attribute float aPhase;
      attribute float aSize;
      uniform float uTime;
      uniform float uPixelRatio;
      varying float vAlpha;
      void main() {
        vec3 p = position;
        p.y = mod(p.y - uTime * aSpeed, 12.0);
        p.x += sin(uTime * 0.32 + aPhase) * 0.6;
        p.z += cos(uTime * 0.27 + aPhase * 1.7) * 0.6;
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        gl_PointSize = min(aSize * uPixelRatio * (18.0 / max(0.4, -mv.z)), 30.0 * uPixelRatio);
        gl_Position = projectionMatrix * mv;
        // 顶部淡入、接近地面淡出，雪才不会「凭空出现」
        vAlpha = smoothstep(0.0, 1.6, p.y) * (1.0 - smoothstep(7.5, 12.0, p.y));
      }
    `,
    fragmentShader: /* glsl */ `
      varying float vAlpha;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        float a = smoothstep(0.5, 0.05, d) * vAlpha * 0.9;
        if (a < 0.02) discard;
        gl_FragColor = vec4(0.88, 0.95, 1.0, a);
      }
    `,
  })
  const snow = new THREE.Points(snowGeo, snowMat)
  scene.add(snow)

  // ———————————————— 问候飘带（Sprite，永远面向相机） ————————————————
  const BANNER_W = 1024
  const BANNER_H = 256
  const bannerCanvas = document.createElement('canvas')
  bannerCanvas.width = BANNER_W
  bannerCanvas.height = BANNER_H
  const bannerCtx = bannerCanvas.getContext('2d')!
  const bannerTex = new THREE.CanvasTexture(bannerCanvas)
  bannerTex.colorSpace = THREE.SRGBColorSpace
  bannerTex.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy())

  function drawBanner(text: string) {
    const ctx = bannerCtx
    const family = '"PingFang SC","Microsoft YaHei","Noto Sans SC",sans-serif'
    ctx.clearRect(0, 0, BANNER_W, BANNER_H)

    // 缎带底：暗绿玻璃 + 双层金边
    const pad = 16
    roundRectPath(ctx, pad, pad, BANNER_W - pad * 2, BANNER_H - pad * 2, 54)
    const bg = ctx.createLinearGradient(0, pad, 0, BANNER_H - pad)
    bg.addColorStop(0, 'rgba(9, 38, 28, 0.86)')
    bg.addColorStop(0.5, 'rgba(14, 58, 40, 0.72)')
    bg.addColorStop(1, 'rgba(7, 28, 24, 0.9)')
    ctx.fillStyle = bg
    ctx.fill()
    ctx.lineWidth = 4
    ctx.strokeStyle = 'rgba(255, 214, 130, 0.92)'
    ctx.stroke()

    roundRectPath(ctx, pad + 13, pad + 13, BANNER_W - (pad + 13) * 2, BANNER_H - (pad + 13) * 2, 42)
    ctx.lineWidth = 1.5
    ctx.strokeStyle = 'rgba(255, 232, 176, 0.42)'
    ctx.stroke()

    // 正文：按可用宽度逐档缩字号，长名字也不会溢出缎带
    let fontSize = 94
    let textWidth = 0
    for (; fontSize >= 38; fontSize -= 4) {
      ctx.font = `700 ${fontSize}px ${family}`
      textWidth = ctx.measureText(text).width
      if (textWidth <= BANNER_W - 200) break
    }

    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    const gold = ctx.createLinearGradient(0, BANNER_H / 2 - fontSize / 2, 0, BANNER_H / 2 + fontSize / 2)
    gold.addColorStop(0, '#fffdf2')
    gold.addColorStop(0.46, '#ffe6a6')
    gold.addColorStop(1, '#ffb84d')
    ctx.shadowColor = 'rgba(255, 186, 82, 0.9)'
    ctx.shadowBlur = 26
    ctx.fillStyle = gold
    ctx.fillText(text, BANNER_W / 2, BANNER_H / 2 + 3)
    ctx.shadowBlur = 0

    // 两头的雪花星点
    ctx.font = `500 42px ${family}`
    ctx.fillStyle = 'rgba(255, 226, 160, 0.9)'
    ctx.fillText('✦', 82, BANNER_H / 2 + 2)
    ctx.fillText('✦', BANNER_W - 82, BANNER_H / 2 + 2)

    bannerTex.needsUpdate = true
  }
  drawBanner(opts.greeting)

  const banner = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: bannerTex, transparent: true, depthWrite: false, depthTest: true }),
  )
  const bannerBaseY = 2.18
  banner.position.set(0, bannerBaseY, 2.0)
  banner.scale.set(2.8, 0.68, 1)
  scene.add(banner)

  // ———————————————— 交互：拖动旋转 / 滚轮缩放 / 双击复位 ————————————————
  let yaw = 0.42
  let spin = 0
  let cameraHeight = 2.9
  let distance = BASE_DISTANCE
  let fit = 1
  let dragging = false
  let lastX = 0
  let lastY = 0
  let lastMoveAt = 0
  let lastInteraction = performance.now()
  let autoRotate = opts.autoRotate ?? true
  let interacted = false

  const notifyInteract = () => {
    if (interacted) return
    interacted = true
    opts.onFirstInteract?.()
  }

  const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v))

  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== undefined && event.button !== 0) return
    dragging = true
    spin = 0
    lastX = event.clientX
    lastY = event.clientY
    lastMoveAt = performance.now()
    lastInteraction = performance.now()
    canvasEl.style.cursor = 'grabbing'
    canvasEl.setPointerCapture?.(event.pointerId)
    notifyInteract()
  }

  const onPointerMove = (event: PointerEvent) => {
    if (!dragging) return
    const now = performance.now()
    const dx = event.clientX - lastX
    const dy = event.clientY - lastY
    lastX = event.clientX
    lastY = event.clientY
    const dt = Math.max(0.008, (now - lastMoveAt) / 1000)
    lastMoveAt = now
    yaw += dx * 0.0072
    cameraHeight = clamp(cameraHeight + dy * 0.009, 1.45, 5.0)
    // 松手后的惯性：把这一段拖动的角速度留一点给后续帧
    spin = clamp((dx * 0.0072) / dt * 0.55, -7, 7)
    lastInteraction = now
  }

  const endDrag = () => {
    if (!dragging) return
    dragging = false
    canvasEl.style.cursor = 'grab'
    lastInteraction = performance.now()
  }

  const onPointerUp = () => endDrag()

  const onWheel = (event: WheelEvent) => {
    event.preventDefault()
    distance = clamp(distance + event.deltaY * 0.0022, 5.6, 12.5)
    lastInteraction = performance.now()
    notifyInteract()
  }

  const onDoubleClick = () => {
    yaw = 0.42
    cameraHeight = 2.9
    distance = BASE_DISTANCE
    spin = 0
    lastInteraction = performance.now()
  }

  canvasEl.addEventListener('pointerdown', onPointerDown)
  canvasEl.addEventListener('pointermove', onPointerMove)
  canvasEl.addEventListener('pointerup', onPointerUp)
  canvasEl.addEventListener('pointercancel', onPointerUp)
  canvasEl.addEventListener('wheel', onWheel, { passive: false })
  canvasEl.addEventListener('dblclick', onDoubleClick)

  // ———————————————— 尺寸与自适应 ————————————————
  const resize = () => {
    const width = Math.max(1, host.clientWidth)
    const height = Math.max(1, host.clientHeight)
    camera.aspect = width / height
    camera.updateProjectionMatrix()
    renderer.setSize(width, height, false)
    // 竖屏（手机）横向视野窄：把相机往后拉，保证整棵树（含礼物与飘带两端）不被裁掉
    const needDistance = 4.0 / (2 * Math.tan(THREE.MathUtils.degToRad(FOV / 2)) * Math.max(0.35, camera.aspect))
    fit = clamp(needDistance / BASE_DISTANCE, 1, 1.7)
  }
  const observer = new ResizeObserver(resize)
  observer.observe(host)
  resize()

  // ———————————————— 渲染循环 ————————————————
  let raf = 0
  let lastFrame = performance.now()
  let elapsed = 0

  function frame(now: number) {
    raf = requestAnimationFrame(frame)
    const dt = Math.min(0.05, (now - lastFrame) / 1000)
    lastFrame = now
    elapsed += dt

    if (!dragging) {
      if (Math.abs(spin) > 0.03) {
        yaw += spin * dt
        spin *= Math.exp(-3.2 * dt)
      } else if (autoRotate && !reduceMotion && now - lastInteraction > 3200) {
        yaw += dt * 0.2
      }
    }
    tree.rotation.y = yaw

    star.rotation.y += dt * 0.7
    starGlow.scale.setScalar(1.82 + Math.sin(elapsed * 1.6) * 0.1)
    starLight.intensity = 20 + Math.sin(elapsed * 1.6) * 5

    banner.position.y = bannerBaseY + Math.sin(elapsed * 1.25) * 0.035

    bulbMat.uniforms.uTime.value = elapsed
    snowMat.uniforms.uTime.value = elapsed

    camera.position.set(0, cameraHeight, distance * fit)
    camera.lookAt(0, VIEW_TARGET_Y, 0)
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

  return {
    setGreeting(text: string) {
      drawBanner(text || '圣诞快乐')
    },
    setAutoRotate(on: boolean) {
      autoRotate = on
    },
    resetView() {
      yaw = 0.42
      cameraHeight = 2.9
      distance = BASE_DISTANCE
      spin = 0
      lastInteraction = performance.now()
    },
    dispose() {
      cancelAnimationFrame(raf)
      document.removeEventListener('visibilitychange', onVisibility)
      observer.disconnect()
      canvasEl.removeEventListener('pointerdown', onPointerDown)
      canvasEl.removeEventListener('pointermove', onPointerMove)
      canvasEl.removeEventListener('pointerup', onPointerUp)
      canvasEl.removeEventListener('pointercancel', onPointerUp)
      canvasEl.removeEventListener('wheel', onWheel)
      canvasEl.removeEventListener('dblclick', onDoubleClick)
      bannerTex.dispose()
      starGlowTex.dispose()
      glowTex.dispose()
      scene.traverse((obj) => {
        const mesh = obj as THREE.Mesh
        if (mesh.geometry) mesh.geometry.dispose()
        const material = mesh.material as THREE.Material | THREE.Material[] | undefined
        if (Array.isArray(material)) material.forEach((m) => m.dispose())
        else material?.dispose()
      })
      renderer.dispose()
      canvasEl.remove()
    },
  }
}
