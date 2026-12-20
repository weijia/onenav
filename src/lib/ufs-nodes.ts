// ufs-nodes 读取层（共享）：从 onenav 同账号 RemoteStorage 读 `ufs-nodes/` 下全部 JSON 原始内容。
//
// 原来只服务于设备监控（hostmonitor/fetch.ts），文件浏览器的磁盘视图也要读同一批遥测
// （`{uuid}_disks.json` 里的卷容量/剩余比数据组文档新），所以抽到这里，两边共用一份实现。
//
// 复用 onenav 现有 OAuth 连接；不新增配置、不新开授权流程。

import { RemoteStorageFileSystem } from '@/lib/remotestorage-fs'
import {
  claimAccess,
  getStorageCredentials,
  getSavedStorageCredentials,
  isRemoteStorageAuthError,
} from '@/lib/remotestorage-connection'

/** 未连接 RemoteStorage（无凭据） */
export class RsNotConnectedError extends Error {
  code = 'NOT_CONNECTED'
  constructor(message = '未连接 RemoteStorage') {
    super(message)
    this.name = 'RsNotConnectedError'
  }
}

/** 鉴权失败（401/403），需要重新连接 */
export class RsAuthError extends Error {
  code = 'AUTH'
  constructor(message = 'RemoteStorage 鉴权失败') {
    super(message)
    this.name = 'RsAuthError'
  }
}

// zen-fs 路径约定：无前导斜杠（与 app_data/favorites 一致）。
const UFS_DIR = 'ufs-nodes'

/** ufs-nodes 读权限不足时的错误说明：已连接，但当前令牌缺作用域，需断开重连换取新令牌 */
export const UFS_AUTH_MSG =
  'RemoteStorage 已连接，但当前令牌缺少 ufs-nodes 目录的读权限（服务端 401）。' +
  '请在主页断开 RemoteStorage 并重新连接一次以授予该权限。'

/**
 * 列出并读取 ufs-nodes/ 下全部 .json 文件，返回原始 JSON 数组。
 * 单文件解析/读取失败会被跳过，不导致整页崩溃。
 *
 * 关于 claim('ufs-nodes','r')：best-effort。token 已 mint 的情况下不会 retroactively 生效，
 * 仅保证下次重新授权时带上该 scope；若当前 token 无权限，读取会 403 并转成 RsAuthError。
 */
export async function fetchUfsNodesRaw(): Promise<unknown[]> {
  // best-effort：登记 ufs-nodes 只读权限（供后续重新授权时带上 scope）
  try {
    claimAccess('ufs-nodes', 'r')
  } catch {
    // 忽略：claim 失败不应阻断读取
  }

  const credentials = getStorageCredentials() || getSavedStorageCredentials()
  if (!credentials) {
    throw new RsNotConnectedError()
  }

  const fs = new RemoteStorageFileSystem({ href: credentials.href, token: credentials.token })

  // 清掉目录列表缓存，确保本次能枚举到最新远端的 ufs-nodes 结构。
  // 背景：zen-fs-cache 写文件只失效直接父目录、不失效祖先链；本页只读不写，
  // 若不主动清，远端新增/删除的节点文件最多要等 2 分钟目录缓存 TTL 才可见。
  // invalidateDirListing 内部已自吞异常，这里再兜一层防止任何意外阻断读取。
  try {
    await fs.invalidateDirListing()
  } catch (e) {
    console.warn('[ufs-nodes] 清除 ufs-nodes 目录缓存失败（已忽略）:', e)
  }

  // readdir 对结尾斜杠的要求因服务器而异：先试无斜杠，再试有斜杠。
  let names: string[] = []
  for (const dir of [UFS_DIR, `${UFS_DIR}/`]) {
    try {
      const list = await fs.readdir(dir)
      if (list.length > 0) {
        names = list
        break
      }
    } catch (e) {
      if (isRemoteStorageAuthError(e)) throw new RsAuthError(UFS_AUTH_MSG)
      // 否则忽略，尝试带斜杠
    }
  }

  const jsonNames = names
    .map((n) => n.replace(/^\.\//, '')) // zen-fs 可能返回带 ./ 前缀的条目
    .filter((n) => n.endsWith('.json'))

  const raws: unknown[] = []
  for (const n of jsonNames) {
    const path = `${UFS_DIR}/${n}`
    try {
      const text = await fs.readFile(path, 'utf8')
      try {
        raws.push(JSON.parse(text))
      } catch {
        // 单文件 JSON 解析失败：跳过该文件
      }
    } catch (e) {
      if (isRemoteStorageAuthError(e)) throw new RsAuthError(UFS_AUTH_MSG)
      // 单文件读取失败：跳过
    }
  }
  return raws
}
