/**
 * Agent 提示词面板：把格式规范交给其他 AI Agent，让它输出可直接粘贴导入的日历 JSON。
 * 提示词与校验规则共用 format.ts 的单一来源，改格式时不会漏改提示词。
 */
import { useState } from 'react'
import { Check, Copy, Sparkles } from 'lucide-react'
import { CALENDAR_AI_PROMPT, SAMPLE_IMPORT_TEXT } from './format'

export default function PromptPanel() {
  const [copied, setCopied] = useState<'prompt' | 'sample' | null>(null)

  const copy = async (text: string, kind: 'prompt' | 'sample') => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(kind)
      setTimeout(() => setCopied(null), 2000)
    } catch {
      // 非安全上下文等场景：选中文本让用户手动复制
      const ta = document.getElementById('calendar-ai-prompt') as HTMLTextAreaElement | null
      ta?.select()
    }
  }

  return (
    <section className="rounded-xl bg-white/5 border border-white/10 p-4 space-y-3">
      <h3 className="flex items-center gap-2 text-sm font-medium">
        <Sparkles className="w-4 h-4 text-sky-300" /> 给其他 Agent 的提示词
      </h3>
      <p className="text-xs text-white/60">
        复制下面的提示词发给任意 AI Agent，再附上会议通知、聊天记录或行程清单；把它输出的 JSON 复制回「粘贴导入」即可预览入库。
        提示词与应用的解析规则同源，不确定的日期/时间一律不编造，重复日程会按日期逐条展开。
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          onClick={() => void copy(CALENDAR_AI_PROMPT, 'prompt')}
          className="flex items-center gap-1.5 rounded bg-sky-600 px-3 py-1.5 text-sm text-white hover:bg-sky-500"
        >
          {copied === 'prompt' ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
          {copied === 'prompt' ? '已复制' : '复制提示词'}
        </button>
        <button
          onClick={() => void copy(SAMPLE_IMPORT_TEXT, 'sample')}
          className="flex items-center gap-1.5 rounded bg-white/10 px-3 py-1.5 text-sm text-white/80 hover:bg-white/20"
        >
          {copied === 'sample' ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
          {copied === 'sample' ? '已复制' : '复制示例数据'}
        </button>
      </div>
      <textarea
        id="calendar-ai-prompt"
        readOnly
        value={CALENDAR_AI_PROMPT}
        aria-label="日历导入 Agent 提示词全文"
        className="h-64 w-full resize-y rounded-lg bg-black/20 border border-white/10 px-3 py-2 text-xs font-mono text-white/70 outline-none"
      />
    </section>
  )
}
