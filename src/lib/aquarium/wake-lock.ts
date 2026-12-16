/**
 * Screen Wake Lock 封装。
 *
 * 为什么不是「静音视频保活」那种 hack：视频保活额外耗电、屏保/省电模式又会把它杀掉，
 * 而且用户完全不知情。Wake Lock 被拒就老老实实显示角标——**不假装成功**。
 *
 * `navigator` 可注入，测试里不需要真浏览器。
 */

export type WakeLockStatus = 'idle' | 'granted' | 'unsupported' | 'denied' | 'insecure' | 'error'

export interface WakeLockLike {
  released: boolean
  release(): Promise<void>
}

export interface WakeLockNavigator {
  wakeLock?: { request(type: 'screen'): Promise<WakeLockLike> }
}

export interface WakeLockController {
  /** 申请常亮（幂等：已经持有就直接返回当前状态） */
  acquire(): Promise<WakeLockStatus>
  /** 释放常亮，退出页面或手动关闭时用 */
  release(): Promise<void>
  /** 当前状态 */
  status(): WakeLockStatus
  /** 状态变化回调（角标用） */
  onChange(listener: (status: WakeLockStatus) => void): () => void
}

/**
 * @param nav navigator（或替身）
 * @param options.isSecureContext 非安全上下文（http 局域网）直接判 insecure，不白试
 */
export function createWakeLock(
  nav: WakeLockNavigator,
  options: { isSecureContext?: boolean } = {},
): WakeLockController {
  let current: WakeLockLike | null = null
  let status: WakeLockStatus = 'idle'
  const listeners = new Set<(status: WakeLockStatus) => void>()

  const setStatus = (next: WakeLockStatus): void => {
    if (status === next) return
    status = next
    for (const listener of listeners) listener(next)
  }

  return {
    async acquire(): Promise<WakeLockStatus> {
      if (status === 'granted' && current && !current.released) return status
      if (!nav.wakeLock || typeof nav.wakeLock.request !== 'function') {
        setStatus('unsupported')
        return status
      }
      if (options.isSecureContext === false) {
        setStatus('insecure')
        return status
      }
      try {
        current = await nav.wakeLock.request('screen')
        setStatus('granted')
        // 系统在切后台时会自动释放，句柄上 released 会变 true；此处不主动轮询，
        // 由页面在 visibilitychange 回来时重新 acquire。
      } catch (err) {
        // 省电模式 / 权限策略拒绝：NotAllowedError；其他错误也归 denied 但记录日志由调用方做
        const name = (err as { name?: string } | null)?.name
        setStatus(name === 'NotSupportedError' ? 'unsupported' : name === 'NotAllowedError' ? 'denied' : 'error')
      }
      return status
    },
    async release(): Promise<void> {
      if (current && !current.released) {
        try {
          await current.release()
        } catch {
          /* 已经释放过就算了 */
        }
      }
      current = null
      setStatus('idle')
    },
    status(): WakeLockStatus {
      return status
    },
    onChange(listener: (status: WakeLockStatus) => void): () => void {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

/** 角标文案：三种失败原因要能区分，用户才知道该去改什么 */
export function wakeLockLabel(status: WakeLockStatus): string {
  switch (status) {
    case 'granted':
      return '常亮已开启'
    case 'unsupported':
      return '常亮不支持'
    case 'denied':
      return '常亮被系统拒绝'
    case 'insecure':
      return '常亮需 HTTPS'
    case 'error':
      return '常亮申请失败'
    default:
      return '常亮未开启'
  }
}
