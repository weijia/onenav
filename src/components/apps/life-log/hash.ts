/**
 * 稳定哈希（64 位 FNV-1a → 16 位十六进制）。
 *
 * 用途：导入幂等 id、照片文件名。比 32 位版本抗碰撞：批量导入上万条记录、
 * 上千张照片也不会因为哈希撞车而被误判成"已存在"。
 * 不是密码学哈希，只求稳定与低碰撞。
 */
export function hash64(input: string): string {
  let h = 0xcbf29ce484222325n
  const prime = 0x100000001b3n
  const mask = 0xffffffffffffffffn
  for (let i = 0; i < input.length; i++) {
    h ^= BigInt(input.charCodeAt(i))
    h = (h * prime) & mask
  }
  return h.toString(16).padStart(16, '0')
}
