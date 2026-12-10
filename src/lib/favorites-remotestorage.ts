import type { BookmarkEntry, ArchiveResult, FavoritesCleanupResult } from '@/types'
import { RemoteStorageFileSystem } from '@/lib/remotestorage-fs'
import { getSavedStorageCredentials, getStorageCredentials, isRemoteStorageAuthError } from '@/lib/remotestorage-connection'
import {
  listFavoritesMonthsGeneric,
  loadFavoritesBookmarksGeneric,
  archiveFavoritesGeneric,
  cleanupArchivedFavoritesGeneric,
  type FavoritesLoadProgress,
  type FavoritesCleanupOptions,
} from '@/lib/favorites'
import type { FavoritesFs } from '@/lib/favorites'

/**
 * RemoteStorage 收藏源适配器。
 * 复用「原来的 RemoteStorage 连接」（remotestorage-connection 登录态），
 * 书签位于 RemoteStorage 存储空间下的 app_data/favorites（与 WebDAV 版路径一致）。
 */

/** RS 收藏功能是否可用：要求已连接 RemoteStorage 且拿到凭据 */
export function isRemoteStorageFavoritesAvailable(): boolean {
  return getStorageCredentials() !== null || getSavedStorageCredentials() !== null
}

function rsFavoritesFs(): FavoritesFs {
  const credentials = getStorageCredentials() || getSavedStorageCredentials()
  if (!credentials) {
    throw new Error('RemoteStorage 未配置，无法访问收藏源')
  }
  const fs = new RemoteStorageFileSystem({ href: credentials.href, token: credentials.token })
  const toEntries = (path: string, names: string[]) =>
    names.map((n) => {
      const name = n.replace(/^\.\//, '').replace(/\/$/, '')
      const normalizedPath = path.replace(/\/$/, '')
      const isFavoritesRoot = normalizedPath === 'app_data/favorites'
      const isYearDir = /^app_data\/favorites\/\d{4}$/.test(normalizedPath)

      // zen-fs-remotestoragejs 的 readdir 会去掉条目末尾的 "/"，
      // 因此需要按 favorites 的固定目录结构恢复目录类型。
      const isDir =
        n.endsWith('/') ||
        (isFavoritesRoot && /^\d{4}$/.test(name)) ||
        (isYearDir && /^\d{4}-\d{2}$/.test(name))

      return { name, isDir }
    })
  return {
    readFile: (p) => fs.readFile(p, 'utf8'),
    writeFile: (p, c) => fs.writeFile(p, c),
    listDir: async (p) => {
      // 不同 RemoteStorage 服务器对文件夹列举的结尾斜杠要求不同：
      // 先按原样尝试，若为空（404 返回 []）再尝试带结尾斜杠，取非空结果。
      try {
        const a = toEntries(p, await fs.readdir(p))
        if (a.length > 0) return a
      } catch (e) {
        if (isRemoteStorageAuthError(e)) throw e
        // 忽略，尝试带斜杠
      }
      if (!p.endsWith('/')) {
        try {
          const b = toEntries(p, await fs.readdir(`${p}/`))
          if (b.length > 0) return b
        } catch (e) {
          if (isRemoteStorageAuthError(e)) throw e
          // 忽略
        }
      }
      return []
    },
    exists: (p) => fs.exists(p),
    // 清理用能力。注意底层 rename 是 readFile → writeFile → unlink 三段，
    // 不是原子 MOVE，所以调用方必须先 ensureDir 目标目录、再移动。
    moveFile: (from, to) => fs.rename(from, to),
    removeFile: (p) => fs.unlink(p),
    ensureDir: (p) => fs.mkdir(p, { recursive: true }),
  }
}

export async function loadFavoritesBookmarksFromRS(
  onProgress?: (p: FavoritesLoadProgress) => void
): Promise<Record<string, BookmarkEntry>> {
  return loadFavoritesBookmarksGeneric(rsFavoritesFs(), onProgress, 'FavRS')
}

export async function archiveFavoritesOnRS(): Promise<ArchiveResult> {
  return archiveFavoritesGeneric(rsFavoritesFs(), 'FavRS')
}

/**
 * 历史月份清理（RemoteStorage 侧）。
 * knownUrls 由调用方传入（本机 PouchDB 全部书签 URL，含已删除文档），
 * 保证「快照里每个 URL 都还能在本地找回」这条校验用的是真实数据。
 */
export async function cleanupArchivedFavoritesOnRS(
  options: Omit<FavoritesCleanupOptions, 'sourceLabel'> = {}
): Promise<FavoritesCleanupResult> {
  return cleanupArchivedFavoritesGeneric(rsFavoritesFs(), { ...options, sourceLabel: 'FavRS' })
}

// 仅用于保持列表接口一致（供需要时调用，当前主流程直接用泛型函数）
export async function listFavoritesMonthsOnRS() {
  return listFavoritesMonthsGeneric(rsFavoritesFs())
}
