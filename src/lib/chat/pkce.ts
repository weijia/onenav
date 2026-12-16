/**
 * PKCE / 随机串工具：只用 Web Crypto，不引依赖。
 *
 * 规范要点（RFC 7636）：verifier 43–128 字符、字符集 `[A-Za-z0-9-._~]`；
 * challenge = base64url(sha256(verifier))，方法固定 S256。
 */

export interface PkcePair {
  verifier: string
  challenge: string
  state: string
}

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  const base64 = btoa(binary)
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length)
  crypto.getRandomValues(bytes)
  return bytes
}

/** 32 字节随机 → 43 字符 base64url，落在 43–128 区间内 */
export function createVerifier(): string {
  return base64UrlEncode(randomBytes(32))
}

export async function sha256Base64Url(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input))
  return base64UrlEncode(new Uint8Array(digest))
}

export async function createPkcePair(): Promise<PkcePair> {
  const verifier = createVerifier()
  return {
    verifier,
    challenge: await sha256Base64Url(verifier),
    state: base64UrlEncode(randomBytes(16)),
  }
}

export function isValidVerifier(verifier: string): boolean {
  return /^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)
}

/** 访客/客户端持久 id：浏览器不支持 randomUUID 时退回拼装 */
export function randomUuid(): string {
  const existing = (crypto as Crypto & { randomUUID?: () => string }).randomUUID
  if (typeof existing === 'function') return existing.call(crypto)
  const bytes = randomBytes(16)
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
