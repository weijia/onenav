/**
 * 事件表单的字段级校验（纯函数，便于单测）。
 *
 * 校验规则本身在 CalendarApp 里一直存在，问题是提示被渲染在弹窗遮罩下面，
 * 用户体感是「点了保存没反应」。这里把规则抽出来，让弹窗能就地把错误挂在
 * 出错字段下面，并且和导入侧的口径保持一致（title 必填、上限 200 字）。
 *
 * 注意：与 `components/apps/calendar/format.ts` 的导入路径不同——导入侧是
 * 「能救就救」（超长静默截断到 200），手工表单是「说清楚」（超长直接拦下）。
 */
import { normalizeDateKey } from '@/lib/calendar-date'

/** 与导入侧 `titleRaw.slice(0, 200)` 保持一致的上限 */
export const MAX_TITLE_LENGTH = 200

export interface EventDraftInput {
  date: string
  title: string
}

export interface DraftErrors {
  date?: string
  title?: string
}

export function validateEventDraft(draft: EventDraftInput): DraftErrors {
  const errors: DraftErrors = {}
  if (!normalizeDateKey(draft.date)) errors.date = '请填写有效日期（YYYY-MM-DD）'

  const title = draft.title.trim()
  if (!title) {
    errors.title = '请填写标题'
  } else if (title.length > MAX_TITLE_LENGTH) {
    errors.title = `标题最多 ${MAX_TITLE_LENGTH} 字，当前 ${title.length} 字`
  }
  return errors
}

export function hasDraftErrors(errors: DraftErrors): boolean {
  return Boolean(errors.date || errors.title)
}