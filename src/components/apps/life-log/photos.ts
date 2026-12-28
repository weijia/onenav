/**
 * 照片：压缩 → 写数据组的 fs（不进 PouchDB）→ 读回给页面渲染。
 *
 * 为什么不进 PouchDB（设计见 docs/unified-ledger-design.md §4.5）：
 *  - base64 塞进文档会让数据文件暴涨、撞同步引擎的 `maxFileSize`（500KB），
 *    且每次改动都要重写整份文档；
 *  - `universal-sync-v2` 只收集 `data-*` / `merged-*` 命名的文件，`/photos/…`
 *    不会被当成 PouchDB 数据文件，照片的跨设备同步由数据组自己的文件复制负责。
 *
 * 文档里只留 `{ path, mime, w, h, bytes, … }` 这样的引用（`LedgerPhotoRef`）。
 */
import type { AppDataGroup } from 'zen-fs-config'
import type { LedgerPhotoRef } from '@/lib/bookkeeping-store'
import { hash64 } from './hash'

/** 最长边上限（px） */
export const PHOTO_MAX_EDGE = 1600
/** 目标体积上限（约 400KB）：超过就继续降质量 */
export const PHOTO_TARGET_BYTES = 400 * 1024
/** 初始 JPEG 质量 */
export const PHOTO_QUALITY = 0.82

export interface CompressedPhoto {
  /** data:image/jpeg;base64,… */
  dataUrl: string
  mime: string
  width: number
  height: number
  bytes: number
}

function extOf(mime: string): string {
  if (mime === 'image/png') return 'png'
  if (mime === 'image/webp') return 'webp'
  return 'jpg'
}

/** 组内路径：`/photos/YYYY/MM/<hash16>.<ext>`（同日同图天生去重） */
export function photoPathOf(bytes: Uint8Array, mime: string, dateISO: string): string {
  const month = /^\d{4}-\d{2}/.test(dateISO) ? dateISO.slice(0, 7) : new Date().toISOString().slice(0, 7)
  const key = hash64(`${mime}|${bytes.length}|${Array.from(bytes.slice(0, 4096)).join(',')}`)
  return `/photos/${month.replace('-', '/')}/${key}.${extOf(mime)}`
}

/** dataURL → 字节（落盘用） */
export function dataUrlToBytes(dataUrl: string): { bytes: Uint8Array; mime: string } {
  const m = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(dataUrl)
  if (!m) throw new Error('不是 data: 内联资源')
  const mime = m[1] || 'application/octet-stream'
  const body = m[3] ?? ''
  if (m[2]) {
    const bin = atob(body)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    return { bytes, mime }
  }
  return { bytes: new TextEncoder().encode(decodeURIComponent(body)), mime }
}

async function loadBitmap(blob: Blob): Promise<{ width: number; height: number; draw: (canvas: HTMLCanvasElement) => void }> {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(blob)
    return {
      width: bitmap.width,
      height: bitmap.height,
      draw: (canvas) => canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height),
    }
  }
  const url = URL.createObjectURL(blob)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('图片解码失败'))
      el.src = url
    })
    return {
      width: img.naturalWidth,
      height: img.naturalHeight,
      draw: (canvas) => canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height),
    }
  } finally {
    URL.revokeObjectURL(url)
  }
}

/**
 * 压缩到最长边 1600px 的 JPEG，质量从 0.82 起逐步下调直到 < 400KB。
 * 原图不入库；压不下去就返回最后一次的结果（并如实给出 bytes）。
 */
export async function compressImage(file: Blob): Promise<CompressedPhoto> {
  if (typeof document === 'undefined') throw new Error('压缩图片需要浏览器环境')
  const bitmap = await loadBitmap(file)
  const scale = Math.min(1, PHOTO_MAX_EDGE / Math.max(bitmap.width, bitmap.height))
  const width = Math.max(1, Math.round(bitmap.width * scale))
  const height = Math.max(1, Math.round(bitmap.height * scale))

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  bitmap.draw(canvas)

  let quality = PHOTO_QUALITY
  let dataUrl = canvas.toDataURL('image/jpeg', quality)
  let bytes = Math.round(((dataUrl.length - 'data:image/jpeg;base64,'.length) * 3) / 4)
  while (bytes > PHOTO_TARGET_BYTES && quality > 0.4) {
    quality = Math.round((quality - 0.08) * 100) / 100
    dataUrl = canvas.toDataURL('image/jpeg', quality)
    bytes = Math.round(((dataUrl.length - 'data:image/jpeg;base64,'.length) * 3) / 4)
  }

  return { dataUrl, mime: 'image/jpeg', width, height, bytes }
}

/** 把压缩后的照片写进数据组 fs，返回可直接挂到 doc.photos 的引用 */
export async function savePhoto(
  group: AppDataGroup,
  photo: CompressedPhoto,
  meta: { date: string; caption?: string; source?: string; takenAt?: string },
): Promise<LedgerPhotoRef> {
  const { bytes, mime } = dataUrlToBytes(photo.dataUrl)
  const path = photoPathOf(bytes, mime, meta.date)
  const dir = path.slice(0, path.lastIndexOf('/'))
  await group.fs.promises.mkdir(dir, { recursive: true }).catch((e: any) => {
    if (e?.code !== 'EEXIST') throw e
  })
  await group.fs.promises.writeFile(path, bytes)
  const ref: LedgerPhotoRef = { path, mime, w: photo.width, h: photo.height, bytes: bytes.length }
  if (meta.caption) ref.caption = meta.caption
  if (meta.source) ref.source = meta.source
  if (meta.takenAt) ref.takenAt = meta.takenAt
  return ref
}

/** 读回照片 → Blob URL（页面渲染用）；失败返回 null（显示占位，不显示破图） */
export async function loadPhotoUrl(group: AppDataGroup, path: string): Promise<string | null> {
  try {
    const raw = await group.fs.promises.readFile(path)
    const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw as ArrayBuffer)
    const mime = path.endsWith('.png') ? 'image/png' : path.endsWith('.webp') ? 'image/webp' : 'image/jpeg'
    return URL.createObjectURL(new Blob([bytes as unknown as BlobPart], { type: mime }))
  } catch {
    return null
  }
}

/** 删记录时连带删照片（组未连接 / 文件已丢都不报错） */
export async function deletePhotos(group: AppDataGroup | null, photos: LedgerPhotoRef[] | undefined): Promise<void> {
  if (!group || !photos?.length) return
  for (const photo of photos) {
    await group.fs.promises.unlink(photo.path).catch(() => undefined)
  }
}
