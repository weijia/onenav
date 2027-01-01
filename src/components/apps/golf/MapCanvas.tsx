/**
 * 高尔夫球场地图 —— Leaflet 地图画布
 *
 * 采用【命令式】封装（useRef + useEffect 管理 Leaflet 实例），不引入 react-leaflet，
 * 避免 React 19 的版本兼容风险，也让图层生命周期完全可控。
 *
 * 【坐标边界】这是全组件最容易出错的地方，务必注意：
 *   - 本项目存储/业务坐标一律是 [lng, lat] 且为 GCJ-02；
 *   - Leaflet 的 API 用 [lat, lng]，顺序相反；
 *   - 底图 provider 若使用 WGS-84（如 OSM），渲染前要把 GCJ-02 转成 WGS-84，
 *     反向（点击取点、拖拽落点）时要把 WGS-84 转回 GCJ-02 再交给业务层。
 *   因此下面统一用 toDisplay / fromDisplay + ll() 做边界转换，业务代码不直接碰 Leaflet 坐标。
 */

import { useEffect, useRef } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
// 必须紧跟在 leaflet.css 之后：修正「瓦片停在 opacity:0 → 整幅灰底」，
// 见文件内注释（不要用 fadeAnimation:false，那会连带打掉 flyTo）。
import './leaflet-tweaks.css'
import {
  AREA_LEVEL,
  AREA_TYPES,
  FACILITY_TYPES,
  areaVisible,
  facilityColor,
  facilityTitle,
  getBasemap,
  type GolfData,
  type LayerLevel,
} from './types'
import { computeAutoDrivable } from './drivable'
import { isHidden } from './visibility'
import {
  bandPolygon,
  distanceMeters,
  formatDistance,
  gcj02ToWgs84,
  wgs84ToGcj02,
  type DistanceUnit,
} from './geo'

export type DrawMode = 'none' | 'marker' | 'polygon' | 'circle' | 'band' | 'measure'

export interface SelectedRef {
  kind: 'facility' | 'area' | 'line'
  id: string
}

export interface MapCanvasProps {
  data: GolfData
  basemapId: string
  /** 设施类型 → 显隐 */
  visibleFacilityTypes: Record<string, boolean>
  /** 洞号 → 显隐（key 为洞号字符串） */
  visibleHoles: Record<string, boolean>
  /** 区域类型 → 显隐 */
  visibleAreaTypes: Record<string, boolean>
  /** 取景框（球场边界）显示开关；它只是标定范围参考，不是要素 */
  showBounds?: boolean
  /**
   * 逐层检查：'all'（或未传）= 各层同时显示；0/1/2 = 只让该层正常显示，
   * 其他层淡化到很低的不透明度（保留一点影子做对位参考，不直接隐藏）。
   */
  inspectLevel?: LayerLevel | 'all'
  /** 禁入区总开关（语义维度） */
  showForbidden: boolean
  /** 可通行区总开关（语义维度） */
  showDrivable: boolean
  /**
   * 自动可行区（= 场地边界 − 禁入区）图层开关。
   * 这是「圈禁区、剩下的就是可行区」这条路线的渲染结果，不是手工描出来的面。
   */
  showAutoDrivable?: boolean
  /** 码数线总开关 */
  showLines: boolean
  manageMode: boolean
  unit: DistanceUnit
  /** 当前绘制模式 */
  drawMode: DrawMode
  /** 绘制中的临时顶点（多边形顶点 / 测距端点），存储坐标 */
  tempPoints: [number, number][]
  /** 等宽带（中心线）绘制时用的带宽，单位米；实时预览也用它 */
  bandWidth?: number
  selected: SelectedRef | null
  userLocation: { lng: number; lat: number; accuracy: number } | null
  /** 飞行目标；key 变化即触发一次飞行 */
  flyTo: { lng: number; lat: number; zoom?: number; key: number } | null
  /**
   * 缩放到给定范围（取景框）；key 变化即触发一次 fitBounds。
   * 与 flyTo 分开：这里要的是「正好把整场装进视野」，zoom 得按容器尺寸算，不能写死。
   */
  fitBounds?: { paths: [number, number][][]; key: number } | null
  onMapClick: (lng: number, lat: number) => void
  onSelect: (kind: 'facility' | 'area' | 'line', id: string) => void
  onMoveFacility: (id: string, lng: number, lat: number) => void
  onMoveArea: (id: string, lng: number, lat: number) => void
  onMoveVertex: (areaId: string, index: number, lng: number, lat: number) => void
  onResizeCircle: (areaId: string, radius: number) => void
  /** 地图实例就绪回调（父组件用它读取视野边界做瓦片预缓存等） */
  onReady: (map: L.Map) => void
}

/** 设施图标：水滴形状 + 类型色 + 白色字符（形状与颜色双重区分，不是纯色圆点） */
function markerSvg(color: string, glyph: string): string {
  return `<svg width="28" height="36" viewBox="0 0 28 36" xmlns="http://www.w3.org/2000/svg">
  <path d="M14 1C7.4 1 2 6.4 2 13c0 9 12 21 12 21s12-12 12-21C26 6.4 20.6 1 14 1z"
    fill="${color}" stroke="rgba(255,255,255,0.92)" stroke-width="2"/>
  <text x="14" y="19" text-anchor="middle" font-size="13" font-weight="700"
    fill="#ffffff" font-family="system-ui,-apple-system,sans-serif">${glyph}</text>
</svg>`
}

/** 选中态设施图标：放大一圈 + 青色描边 + 外发光，覆盖在原 marker 之上 */
function selectedMarkerSvg(color: string, glyph: string): string {
  return `<svg width="36" height="46" viewBox="0 0 36 46" xmlns="http://www.w3.org/2000/svg">
  <circle cx="18" cy="18" r="17" fill="#22d3ee" fill-opacity="0.22" stroke="#22d3ee" stroke-width="2"/>
  <path d="M18 2C10.3 2 4 8.3 4 16c0 11 14 26 14 26s14-15 14-26C32 8.3 25.7 2 18 2z"
    fill="${color}" stroke="#22d3ee" stroke-width="3"/>
  <text x="18" y="22" text-anchor="middle" font-size="15" font-weight="700"
    fill="#ffffff" font-family="system-ui,-apple-system,sans-serif">${glyph}</text>
</svg>`
}

/** 顶点/控制点小图标（绘制与编辑用） */
function handleSvg(color: string): string {
  return `<svg width="16" height="16" viewBox="0 0 16 16" xmlns="http://www.w3.org/2000/svg">
  <circle cx="8" cy="8" r="6" fill="#ffffff" stroke="${color}" stroke-width="3"/>
</svg>`
}

export default function MapCanvas(props: MapCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<L.Map | null>(null)
  const baseLayerRef = useRef<L.TileLayer | null>(null)
  const featureGroupRef = useRef<L.LayerGroup | null>(null)
  const tempGroupRef = useRef<L.LayerGroup | null>(null)
  const vertexGroupRef = useRef<L.LayerGroup | null>(null)
  const userGroupRef = useRef<L.LayerGroup | null>(null)
  // 选中高亮单独一层：不参与主图层的 clearLayers 重建，选中变化只重绘这一层。
  const selectionGroupRef = useRef<L.LayerGroup | null>(null)

  // 把最新的回调放进 ref，避免 effect 因回调身份变化而反复重建图层
  const handlersRef = useRef(props)
  handlersRef.current = props

  const provider = getBasemap(props.basemapId)
  const crs = provider.crs

  /** 存储坐标(GCJ-02, [lng,lat]) → 该底图可用坐标 */
  const toDisplay = (lng: number, lat: number): [number, number] =>
    crs === 'wgs84' ? gcj02ToWgs84(lng, lat) : [lng, lat]
  /** 底图坐标 → 存储坐标(GCJ-02) */
  const fromDisplay = (lng: number, lat: number): [number, number] =>
    crs === 'wgs84' ? wgs84ToGcj02(lng, lat) : [lng, lat]
  /** 存储坐标 → Leaflet LatLng（注意经纬度顺序相反） */
  const ll = (lng: number, lat: number): L.LatLng => {
    const [dlng, dlat] = toDisplay(lng, lat)
    return L.latLng(dlat, dlng)
  }

  // ── 1. 创建地图（仅一次）──────────────────────────────
  useEffect(() => {
    if (!containerRef.current) return
    const [lng, lat] = handlersRef.current.data.center
    const center = ll(lng, lat)

    // 关闭 Leaflet 自带的缩放与版权控件：
    // 它们所在的 .leaflet-top/.leaflet-bottom 层级是 1000，会盖住我们自己渲染的浮层按钮（z-600）。
    // 缩放按钮改为在 GolfApp 中用普通按钮实现；版权改为本组件自己渲染在低层级。
    const map = L.map(containerRef.current, {
      center,
      zoom: handlersRef.current.data.zoom,
      zoomControl: false,
      attributionControl: false,
    })
    mapRef.current = map

    // 选中高亮专用 pane：z-index 620 高于 overlayPane(400) 与 markerPane(600)，
    // 低于 tooltipPane(650)/popupPane(700)。主图层因管理模式、筛选、切洞等重建时，
    // 新要素 path 会追加到默认 pane 末尾；若高亮也在默认 pane，就会被这些新 path 盖住——
    // 这正是此前「只有管理模式能看到高亮边界」的根因（管理模式内选中时高亮刚重绘在最上，
    // 切出模式后主图层重画把它盖住，而高亮 effect 依赖不含 manageMode 不会重跑）。
    // 用独立且更高层级的 pane 后，高亮恒定置顶，与添加顺序无关，所有模式都能看到。
    map.createPane('golfSelection')
    const selPane = map.getPane('golfSelection')
    if (selPane) selPane.style.zIndex = '620'

    featureGroupRef.current = L.layerGroup().addTo(map)
    tempGroupRef.current = L.layerGroup().addTo(map)
    vertexGroupRef.current = L.layerGroup().addTo(map)
    userGroupRef.current = L.layerGroup().addTo(map)
    // 选中高亮单独一层：不参与主图层的 clearLayers 重建，选中变化只重绘这一层。
    selectionGroupRef.current = L.layerGroup().addTo(map)

    // 地图点击：统一转成存储坐标(GCJ-02)后交给业务层，由父组件按当前绘制模式解释
    map.on('click', (e: L.LeafletMouseEvent) => {
      const [lng2, lat2] = fromDisplay(e.latlng.lng, e.latlng.lat)
      handlersRef.current.onMapClick(lng2, lat2)
    })

    // 容器尺寸变化（侧边栏展开/收起、横竖屏切换）时重算地图尺寸
    const ro = new ResizeObserver(() => map.invalidateSize())
    ro.observe(containerRef.current)

    handlersRef.current.onReady(map)

    // 关键修复：地图创建后延迟重算尺寸，修正「初始化时容器尺寸未就绪 → 点击落点与显示位置不一致」的问题。
    // 本质：Leaflet 在创建时就按当时容器尺寸算好像素原点(pixelOrigin)，若此时尺寸不对，之后点击换算出的
    // 经纬度会整体偏移。移动端尤甚——首屏布局未稳定、地址栏收起/展开都会让算出的原点错位。
    const raf1 = requestAnimationFrame(() => map.invalidateSize())
    const raf2 = requestAnimationFrame(() => requestAnimationFrame(() => map.invalidateSize()))
    const t = window.setTimeout(() => map.invalidateSize(), 250)

    // 移动端：地址栏显隐/旋转会改变「可视视口」，但 fixed 容器 CSS 尺寸不变，ResizeObserver 不触发，
    // 因此单独监听 visualViewport 兜底重算，避免落点偏移焊死在整段会话里。
    const vv = window.visualViewport ?? null
    const onVv = () => map.invalidateSize()
    vv?.addEventListener('resize', onVv)
    vv?.addEventListener('scroll', onVv)

    return () => {
      cancelAnimationFrame(raf1)
      cancelAnimationFrame(raf2)
      window.clearTimeout(t)
      vv?.removeEventListener('resize', onVv)
      vv?.removeEventListener('scroll', onVv)
      ro.disconnect()
      map.remove()
      mapRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 绘制/测量模式下，把地图光标从默认抓手改为箭头(default)，便于逐点点选落位
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    el.style.cursor = props.drawMode !== 'none' ? 'default' : ''
  }, [props.drawMode])

  /**
   * 绘制/测量模式下必须关掉双击缩放。
   * 逐点落顶点时相邻顶点往往只隔几十像素、点击间隔又很短，浏览器会把它当成
   * dblclick → Leaflet 默认双击缩放当场跳一档，后续顶点整体偏移几十像素
   * （实测偏差 30–40 m）。这里只在该模式下临时禁用，退出绘制立刻恢复。
   */
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    const needsSteadyClicks = props.drawMode !== 'none'
    if (needsSteadyClicks) map.doubleClickZoom.disable()
    else map.doubleClickZoom.enable()
  }, [props.drawMode])

  // ── 2. 底图切换 ──────────────────────────────────────
  /** 上一次实际使用的瓦片坐标系：切底图时据此把视野换算回存储坐标，再按新坐标系重设视图 */
  const prevCrsRef = useRef<'gcj02' | 'wgs84' | null>(null)

  useEffect(() => {
    const map = mapRef.current
    if (!map) return

    const p = getBasemap(handlersRef.current.basemapId)
    const prev = prevCrsRef.current
    const cur = map.getCenter()
    const zoom = map.getZoom()
    // 先把「当前视野」按旧底图的坐标系还原成存储坐标（GCJ-02）
    const [slng, slat] =
      prev === 'wgs84' ? wgs84ToGcj02(cur.lng, cur.lat) : [cur.lng, cur.lat]

    if (baseLayerRef.current) {
      map.removeLayer(baseLayerRef.current)
      baseLayerRef.current = null
    }

    baseLayerRef.current = L.tileLayer(p.url, {
      subdomains: p.subdomains,
      maxZoom: p.maxZoom,
      attribution: p.attribution,
    }).addTo(map)
    prevCrsRef.current = p.crs

    // 地图级 zoom 上限必须跟随 provider：港府影像有真 z20，高德只到 z18。
    // 不跟着改，切到高清图后放大按钮仍停在上一个源的上限，看起来"换了个源还是糊"。
    map.setMaxZoom(p.maxZoom)
    if (map.getZoom() > p.maxZoom) map.setZoom(p.maxZoom, { animate: false })

    // 瓦片失败不做自动重绘：Leaflet 的淡入动画会被中途 redraw 打断，表现为整幅底图停在
    // opacity:0 的灰底上（实测过，比偶发残留一块旧瓦片严重得多）。保留默认行为。

    // 坐标系切换必须重设视图中心：瓦片编号是按坐标系算的，
    // 只换 URL 不换中心会让整幅底图平移约 500–600 m（GCJ 与 WGS 的系统差）。
    if (prev && prev !== p.crs) {
      const [dlng, dlat] = p.crs === 'wgs84' ? gcj02ToWgs84(slng, slat) : [slng, slat]
      map.setView(L.latLng(dlat, dlng), Math.min(zoom, p.maxZoom), { animate: false })
    }
  }, [props.basemapId])

  // ── 3. 渲染设施点 / 区域 / 码数线 ────────────────────
  const visSig = JSON.stringify({
    f: props.visibleFacilityTypes,
    h: props.visibleHoles,
    a: props.visibleAreaTypes,
    l: props.showLines,
    af: props.showForbidden,
    ad: props.showDrivable,
    bd: props.showBounds,
    lv: props.inspectLevel ?? 'all',
  })

  useEffect(() => {
    const group = featureGroupRef.current
    const map = mapRef.current
    if (!group || !map) return
    group.clearLayers()

    const { data, visibleFacilityTypes, visibleHoles, visibleAreaTypes, showForbidden, showDrivable, showLines, manageMode, unit } =
      handlersRef.current

    // 3.1 设施点
    for (const f of data.facilities) {
      // 与侧边栏一致：只有显式取消勾选（=== false）才隐藏，未设置视为可见。
      if (visibleFacilityTypes[f.type] === false) continue
      if (f.hole !== undefined && visibleHoles[String(f.hole)] === false) continue
      // 单个设施自己的显示开关（信息卡/侧栏里的眼睛按钮）
      if (f.hidden) continue
      const color = facilityColor(f)
      const glyph = FACILITY_TYPES[f.type]?.glyph ?? '•'
      const marker = L.marker(ll(f.lng, f.lat), {
        icon: L.divIcon({
          className: 'golf-divicon',
          html: markerSvg(color, glyph),
          iconSize: [28, 36],
          iconAnchor: [14, 36],
        }),
        draggable: manageMode,
        title: facilityTitle(f),
      })
      marker.bindTooltip(facilityTitle(f), { direction: 'top', offset: [0, -34] })
      marker.on('click', (e) => {
        L.DomEvent.stopPropagation(e)
        handlersRef.current.onSelect('facility', f.id)
      })
      // 管理模式拖拽调整位置
      marker.on('dragend', () => {
        const p = marker.getLatLng()
        const [lng2, lat2] = fromDisplay(p.lng, p.lat)
        handlersRef.current.onMoveFacility(f.id, lng2, lat2)
      })
      marker.addTo(group)
    }

    // 3.15 取景框（球场边界）—— 只是「在哪个范围内标定」的参考框，不是要素：
    //      青绿虚线、不填充、不可点选，既不进区域列表也不参与并列统计。
    const bounds = handlersRef.current.data.bounds
    const inspect = handlersRef.current.inspectLevel ?? 'all'
    // 逐层检查时，非当前层只剩淡淡的影子：既不抢眼，又还能当对位参照
    const dimmed = (level: LayerLevel) => inspect !== 'all' && inspect !== level
    if (bounds && bounds.hidden !== true && handlersRef.current.showBounds !== false) {
      const rings = (bounds.paths ?? [])
        .filter((r) => r.length >= 3)
        .map((r) => r.map(([lng2, lat2]) => ll(lng2, lat2)))
      if (rings.length) {
        L.polygon(rings, {
          color: '#0d9488',
          weight: dimmed(0) ? 1 : 2,
          opacity: dimmed(0) ? 0.18 : 0.9,
          dashArray: '12 6',
          fill: false,
          interactive: false,
        }).addTo(group)
      }
    }

    // 3.2 区域（多边形 / 圆形）
    for (const a of data.areas) {
      // 同上：checkbox 用 `!== false` 判勾选，这里必须用同一套语义，
      // 否则默认空对象 {} 会把所有区域当成「未勾选」而整片不渲染。
      // 再叠一层通行语义总开关（禁入区 / 可通行区），与侧栏共用 areaVisible 同一口径。
      if (!areaVisible(a.type, visibleAreaTypes, showForbidden, showDrivable)) continue
      if (a.hole !== undefined && visibleHoles[String(a.hole)] === false) continue
      // 单个区域自己的显示开关（侧栏「区域」列表里的眼睛按钮），与类型/洞号筛选并列
      if (a.hidden) continue
      const meta = AREA_TYPES[a.type]
      if (!meta) continue
      // 逐层检查：本层正常显示，其它层淡淡留在底下当参照
      const fade = dimmed(AREA_LEVEL[a.type] ?? 2)
      const style: L.PathOptions = {
        color: meta.color,
        fillColor: meta.fillColor,
        fillOpacity: fade ? 0.04 : meta.fillOpacity,
        weight: fade ? 1 : 2,
        opacity: fade ? 0.22 : 0.9,
        dashArray: meta.dashArray,
      }
      let layer: L.Path
      if (a.kind === 'circle' && a.center && a.radius) {
        layer = L.circle(ll(a.center[0], a.center[1]), { ...style, radius: a.radius })
      } else if (a.kind === 'band' && a.path && a.path.length >= 2) {
        // 等宽带：中心线 + 宽度 → 面。宽度是确切米数，不靠顶点间距估。
        const ring = bandPolygon(a.path, a.width ?? 3)
        if (ring.length < 3) continue
        layer = L.polygon(
          ring.map(([lng2, lat2]) => ll(lng2, lat2)),
          style,
        )
        // 中心线本身也画一条细虚线：方便看清带的走向、也便于后续改宽度时对位
        L.polyline(
          a.path.map(([lng2, lat2]) => ll(lng2, lat2)),
          { color: meta.color, weight: 1, opacity: 0.55, dashArray: '2 6', interactive: false },
        ).addTo(group)
      } else if (a.kind === 'polygon' && a.path && a.path.length >= 2) {
        layer = L.polygon(
          a.path.map(([lng2, lat2]) => ll(lng2, lat2)),
          style,
        )
      } else {
        continue
      }
      layer.bindTooltip(a.name || meta.label, { sticky: true })
      layer.on('click', (e) => {
        L.DomEvent.stopPropagation(e)
        handlersRef.current.onSelect('area', a.id)
      })
      layer.addTo(group)
    }

    // 3.3 码数线
    if (showLines) {
      for (const line of data.lines) {
        if (line.hole !== undefined && visibleHoles[String(line.hole)] === false) continue
        if (line.hidden) continue
        const meters = distanceMeters(line.from, line.to)
        const text = line.label || formatDistance(meters, unit)
        const poly = L.polyline([ll(line.from[0], line.from[1]), ll(line.to[0], line.to[1])], {
          color: '#f97316',
          weight: 3,
          dashArray: '8 4',
        })
        poly.bindTooltip(
          `<span style="background:rgba(0,0,0,.7);color:#fff;padding:2px 6px;border-radius:6px;font-size:12px">${text}</span>`,
          { permanent: true, direction: 'center', className: 'golf-line-tip' },
        )
        poly.on('click', (e) => {
          L.DomEvent.stopPropagation(e)
          handlersRef.current.onSelect('line', line.id)
        })
        poly.addTo(group)
      }
    }

    // 3.4 自动可行区（= 场地边界 − 禁入区）
    //
    // 「圈禁区、剩下的就是可行区」这条路线的落地面：不做任何手工描车道，
    // 直接把场地边界减去所有 forbidden 面，把结果（外环 + 洞）画成一层青色的面。
    // 洞的位置露出底图，等于「这里车进不去」；剩下的青色就是球包车能开的地方。
    if (handlersRef.current.showAutoDrivable !== false) {
      // 逐层检查时把派生层压淡：它盖住整个球场，会把正被检查的那层「浇」成一色
      const inspecting = inspect !== 'all'
      // hidden 照样参与相减（drivable 默认口径）：单目标隐藏只是不画，可行区不会因此变大
      const { parts } = computeAutoDrivable(data.areas, { bounds: data.bounds })
      for (const poly of parts) {
        const latlngs = poly.map((ring) => ring.map(([lng2, lat2]) => ll(lng2, lat2)))
        if (latlngs.length === 0 || latlngs[0].length < 3) continue
        L.polygon(latlngs, {
          color: '#22d3ee',
          fillColor: '#06b6d4',
          fillOpacity: inspecting ? 0.05 : 0.16,
          weight: 1,
          opacity: inspecting ? 0.3 : 0.7,
          dashArray: '10 6',
          interactive: false, // 只做显示层，点击穿透到下面的禁区/球道
        }).addTo(group)
      }
    }

    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    props.data.facilities,
    props.data.areas,
    props.data.bounds,
    props.data.lines,
    visSig,
    props.manageMode,
    props.unit,
    props.basemapId,
  ])

  // ── 4. 绘制中的临时预览（多边形轮廓 / 测距线）─────────
  const tempSig = JSON.stringify(props.tempPoints)

  useEffect(() => {
    const group = tempGroupRef.current
    if (!group) return
    group.clearLayers()
    const pts = handlersRef.current.tempPoints
    if (pts.length === 0) return
    const mode = handlersRef.current.drawMode
    const latlngs = pts.map(([lng2, lat2]) => ll(lng2, lat2))

    // 顶点小圆点
    latlngs.forEach((p, i) => {
      L.marker(p, {
        icon: L.divIcon({
          className: 'golf-divicon',
          html: handleSvg('#f97316'),
          iconSize: [16, 16],
          iconAnchor: [8, 8],
        }),
        interactive: false,
      }).addTo(group)
      if (i > 0 && mode === 'polygon') {
        // 顶点序号，便于知道画到第几个点
        L.marker(p, {
          icon: L.divIcon({
            className: 'golf-divicon',
            html: `<span style="color:#fff;font-size:11px;font-weight:700">${i + 1}</span>`,
            iconSize: [16, 16],
            iconAnchor: [-6, 10],
          }),
          interactive: false,
        }).addTo(group)
      }
    })

    if (mode === 'polygon' || mode === 'band') {
      // 多边形：连线 + 回到起点的闭合虚线
      if (latlngs.length >= 2) {
        L.polyline(latlngs, { color: '#f97316', weight: 2, dashArray: '5 5' }).addTo(group)
      }
      // 等宽带：一边连线一边实时显示「如果现在完成，会生成多宽的面」
      if (mode === 'band' && latlngs.length >= 2) {
        const ring = bandPolygon(pts, handlersRef.current.bandWidth ?? 3)
        if (ring.length >= 3) {
          L.polygon(
            ring.map(([lng2, lat2]) => ll(lng2, lat2)),
            { color: '#f97316', weight: 1, fillOpacity: 0.25 },
          ).addTo(group)
        }
      }
      if (mode === 'polygon' && latlngs.length >= 3) {
        L.polygon(latlngs, { color: '#f97316', weight: 1, fillOpacity: 0.12 }).addTo(group)
      }
    } else if (mode === 'measure' && latlngs.length >= 2) {
      const meters = distanceMeters(pts[pts.length - 2], pts[pts.length - 1])
      L.polyline(latlngs, { color: '#ef4444', weight: 3 }).addTo(group)
      L.marker(latlngs[latlngs.length - 1], {
        icon: L.divIcon({
          className: 'golf-divicon',
          html: `<span style="background:rgba(0,0,0,.75);color:#fff;padding:2px 6px;border-radius:6px;font-size:12px;white-space:nowrap">${formatDistance(
            meters,
            handlersRef.current.unit,
          )}</span>`,
          iconSize: [80, 20],
          iconAnchor: [-8, 10],
        }),
        interactive: false,
      }).addTo(group)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tempSig, props.drawMode, props.unit, props.basemapId, props.bandWidth])

  // ── 5. 选中区域的顶点编辑手柄（仅管理模式）────────────
  useEffect(() => {
    const group = vertexGroupRef.current
    if (!group) return
    group.clearLayers()
    const { selected, manageMode, data } = handlersRef.current
    if (!selected || selected.kind !== 'area' || !manageMode) return
    const area = data.areas.find((a) => a.id === selected.id)
    if (!area) return
    // 已单独隐藏的区域不画顶点手柄：否则「点隐藏」后西面消失、白点却还挂在那里
    if (isHidden(area)) return
    const meta = AREA_TYPES[area.type]
    const handleColor = meta?.color ?? '#2563eb'

    if ((area.kind === 'polygon' || area.kind === 'band') && area.path) {
      // 多边形：每个顶点一个手柄；等宽带：手柄挂在中心线上（拖动即调整走向）
      area.path.forEach(([lng2, lat2], index) => {
        const h = L.marker(ll(lng2, lat2), {
          icon: L.divIcon({
            className: 'golf-divicon',
            html: handleSvg(handleColor),
            iconSize: [16, 16],
            iconAnchor: [8, 8],
          }),
          draggable: true,
        })
        h.on('dragend', () => {
          const p = h.getLatLng()
          const [nlng, nlat] = fromDisplay(p.lng, p.lat)
          handlersRef.current.onMoveVertex(area.id, index, nlng, nlat)
        })
        h.addTo(group)
      })
    } else if (area.kind === 'circle' && area.center && area.radius) {
      // 圆心手柄：拖动可整体移动圆
      const centerHandle = L.marker(ll(area.center[0], area.center[1]), {
        icon: L.divIcon({
          className: 'golf-divicon',
          html: handleSvg(handleColor),
          iconSize: [16, 16],
          iconAnchor: [8, 8],
        }),
        draggable: true,
      })
      centerHandle.on('dragend', () => {
        const p = centerHandle.getLatLng()
        const [nlng, nlat] = fromDisplay(p.lng, p.lat)
        handlersRef.current.onMoveArea(area.id, nlng, nlat)
      })
      centerHandle.addTo(group)

      // 边缘手柄：拖动改变半径（半径 = 圆心到手柄的实际距离）
      const dLng = area.radius / (111320 * Math.cos((area.center[1] * Math.PI) / 180))
      const edgeHandle = L.marker(ll(area.center[0] + dLng, area.center[1]), {
        icon: L.divIcon({
          className: 'golf-divicon',
          html: handleSvg('#ef4444'),
          iconSize: [16, 16],
          iconAnchor: [8, 8],
        }),
        draggable: true,
      })
      edgeHandle.on('dragend', () => {
        const p = edgeHandle.getLatLng()
        const [elng, elat] = fromDisplay(p.lng, p.lat)
        const r = distanceMeters(area.center as [number, number], [elng, elat])
        handlersRef.current.onResizeCircle(area.id, Math.max(5, r))
      })
      edgeHandle.addTo(group)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.selected?.id, props.selected?.kind, props.manageMode, props.data.areas, props.basemapId])

  // ── 5.5 选中要素高亮（独立图层，不随主图层的 clearLayers 重建）────
  useEffect(() => {
    const group = selectionGroupRef.current
    if (!group) return
    group.clearLayers()

    const { selected, data } = handlersRef.current
    if (!selected) return

    // 亮青色 + 更粗描边 + 半透明填充，与原要素自身配色形成明显区分。
    // 统一放到专用高 pane，保证设施/区域/码数线三类高亮都置顶，不随主图层重建被盖住。
    const highlight: L.PathOptions = {
      pane: 'golfSelection',
      color: '#22d3ee',
      weight: 4,
      fillColor: '#22d3ee',
      fillOpacity: 0.22,
      dashArray: undefined,
      interactive: false,
    }

    if (selected.kind === 'facility') {
      const f = data.facilities.find((x) => x.id === selected.id)
      if (!f) return
      // 已单独隐藏的目标不画高亮：否则主图层已经不画它了，这层青色又把原形状顶上来，
      // 用户看到的就是「点了隐藏却还在，关掉信息卡才消失」。
      if (isHidden(f)) return
      // 选中态不看图层筛选（类型 / 洞号）：点/选中了就必须看得见，否则用户点了列表却什么都没有。
      // 「单独隐藏」是用户对这一个目标的明确指令，优先级高于上面这条，所以先判 hidden。
      L.marker(ll(f.lng, f.lat), {
        pane: 'golfSelection',
        icon: L.divIcon({
          className: 'golf-divicon golf-selection-marker',
          html: selectedMarkerSvg(facilityColor(f), FACILITY_TYPES[f.type]?.glyph ?? '•'),
          iconSize: [36, 46],
          iconAnchor: [18, 46],
        }),
        interactive: false,
      }).addTo(group)
    } else if (selected.kind === 'area') {
      const a = data.areas.find((x) => x.id === selected.id)
      if (!a) return
      if (isHidden(a)) return
      // 同上：选中高亮独立于「区域类型 / 洞号」筛选，保证任何时候选中都有青色描边可见。
      if (a.kind === 'circle' && a.center && a.radius) {
        L.circle(ll(a.center[0], a.center[1]), { ...highlight, radius: a.radius }).addTo(group)
      } else if (a.kind === 'band' && a.path && a.path.length >= 2) {
        const ring = bandPolygon(a.path, a.width ?? 3)
        if (ring.length >= 3) {
          L.polygon(
            ring.map(([lng2, lat2]) => ll(lng2, lat2)),
            highlight,
          ).addTo(group)
        }
      } else if (a.kind === 'polygon' && a.path && a.path.length >= 2) {
        L.polygon(
          a.path.map(([lng2, lat2]) => ll(lng2, lat2)),
          highlight,
        ).addTo(group)
      }
    } else if (selected.kind === 'line') {
      const line = data.lines.find((x) => x.id === selected.id)
      if (!line) return
      if (isHidden(line)) return
      // 同样不按洞号筛：选中即高亮。
      L.polyline([ll(line.from[0], line.from[1]), ll(line.to[0], line.to[1])], {
        pane: 'golfSelection',
        color: highlight.color,
        weight: 7,
        opacity: 0.9,
        interactive: false,
      }).addTo(group)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    props.selected?.id,
    props.selected?.kind,
    props.manageMode,
    props.data.facilities,
    props.data.areas,
    props.data.lines,
    visSig,
    props.basemapId,
  ])

  // ── 6. GPS 用户位置 ──────────────────────────────────
  useEffect(() => {
    const group = userGroupRef.current
    if (!group) return
    group.clearLayers()
    const u = handlersRef.current.userLocation
    if (!u) return
    const [dlng, dlat] = toDisplay(u.lng, u.lat)
    // 精度圈（GPS 信号强弱）
    L.circle(L.latLng(dlat, dlng), {
      radius: u.accuracy,
      color: '#3b82f6',
      fillColor: '#3b82f6',
      fillOpacity: 0.15,
      weight: 1,
    }).addTo(group)
    // 位置点
    L.circleMarker(L.latLng(dlat, dlng), {
      radius: 8,
      color: '#ffffff',
      weight: 3,
      fillColor: '#3b82f6',
      fillOpacity: 1,
    }).addTo(group)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.userLocation, props.basemapId])

  // ── 7. 飞行定位（搜索结果 / 洞切换）───────────────────
  useEffect(() => {
    const map = mapRef.current
    const target = props.flyTo
    if (!map || !target) return
    const [dlng, dlat] = toDisplay(target.lng, target.lat)
    map.flyTo(L.latLng(dlat, dlng), target.zoom ?? Math.max(map.getZoom(), 16), { duration: 0.6 })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.flyTo?.key])

  // ── 7.5 缩放到取景框（「只看整个球场」用）───────────────
  useEffect(() => {
    const map = mapRef.current
    const req = props.fitBounds
    if (!map || !req) return
    const pts: L.LatLng[] = []
    for (const ring of req.paths) {
      for (const [lng, lat] of ring) {
        const [dlng, dlat] = toDisplay(lng, lat)
        pts.push(L.latLng(dlat, dlng))
      }
    }
    if (!pts.length) return
    map.fitBounds(L.latLngBounds(pts), { padding: [24, 24], animate: true, duration: 0.5 })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.fitBounds?.key])

  return (
    <div className="relative w-full h-full">
      <div ref={containerRef} className="w-full h-full" />
      {/*
        版权信息：Leaflet 自带 attribution 控件层级为 1000 会压住浮层按钮，
        所以这里自己渲染，并刻意放在低层级（z-[400]）与底部，不与任何操作按钮争位。
      */}
      <div className="absolute bottom-0 right-1 z-[400] pointer-events-none rounded bg-black/35 px-1.5 py-[1px] text-[10px] leading-4 text-white/60">
        {getBasemap(props.basemapId).attribution}
      </div>
    </div>
  )
}
