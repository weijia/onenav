// 设备监控的数据获取层：实现已抽到 `@/lib/ufs-nodes`（文件浏览器的磁盘视图也要读同一批遥测），
// 这里只做转出，保持既有 import 路径与错误类型不变。

export {
  fetchUfsNodesRaw,
  RsNotConnectedError,
  RsAuthError,
  UFS_AUTH_MSG,
} from '@/lib/ufs-nodes'
