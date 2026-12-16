/**
 * Wake Lock 封装的验收：不支持 / 成功 / 被拒 / 非安全上下文 / release。
 */
import { describe, it, expect } from 'vitest'
import { createWakeLock, wakeLockLabel, type WakeLockLike, type WakeLockNavigator } from './wake-lock'

function makeNav(options: { supported?: boolean; rejectWith?: string } = {}): WakeLockNavigator & { requests: number } {
  let requests = 0
  const nav: WakeLockNavigator & { requests: number } = {
    requests: 0,
    wakeLock: options.supported === false
      ? undefined
      : {
          async request(): Promise<WakeLockLike> {
            requests += 1
            nav.requests = requests
            if (options.rejectWith) {
              const err = new Error('nope')
              err.name = options.rejectWith
              throw err
            }
            const handle: WakeLockLike = {
              released: false,
              async release() {
                handle.released = true
              },
            }
            return handle
          },
        },
  }
  return nav
}

describe('aquarium/wake-lock', () => {
  it('浏览器不支持时给出 unsupported，不抛错', async () => {
    const lock = createWakeLock(makeNav({ supported: false }))
    expect(await lock.acquire()).toBe('unsupported')
    expect(wakeLockLabel('unsupported')).toBe('常亮不支持')
  })

  it('成功申请后状态为 granted，重复 acquire 不会重复请求', async () => {
    const nav = makeNav()
    const lock = createWakeLock(nav)
    expect(await lock.acquire()).toBe('granted')
    expect(await lock.acquire()).toBe('granted')
    expect(nav.requests).toBe(1)
  })

  it('被系统拒（NotAllowedError）给 denied，非安全上下文给 insecure', async () => {
    const denied = createWakeLock(makeNav({ rejectWith: 'NotAllowedError' }))
    expect(await denied.acquire()).toBe('denied')
    const insecure = createWakeLock(makeNav(), { isSecureContext: false })
    expect(await insecure.acquire()).toBe('insecure')
    expect(wakeLockLabel('insecure')).toBe('常亮需 HTTPS')
  })

  it('release 之后回到 idle，状态变化会通知订阅者', async () => {
    const lock = createWakeLock(makeNav())
    const seen: string[] = []
    const off = lock.onChange((status) => seen.push(status))
    await lock.acquire()
    await lock.release()
    expect(seen).toEqual(['granted', 'idle'])
    expect(lock.status()).toBe('idle')
    off()
  })

  it('切后台回来重新 acquire 会重新请求（旧的已 released）', async () => {
    const nav = makeNav()
    const lock = createWakeLock(nav)
    const handle = await lock.acquire()
    expect(handle).toBe('granted')
    await lock.release()
    expect(await lock.acquire()).toBe('granted')
    expect(nav.requests).toBe(2)
  })

  it('未开启时标签文案明确', () => {
    const lock = createWakeLock(makeNav())
    expect(lock.status()).toBe('idle')
    expect(wakeLockLabel('idle')).toBe('常亮未开启')
  })
})
