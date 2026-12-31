import { useState } from 'react'
import { Check, Flag, Plus, Trash2, X } from 'lucide-react'
import { courseStats, type GolfData } from './types'

/**
 * 「选择球场」面板
 *
 * 现状问题：页面只会打开一份球场数据，标注多了以后没法在球场之间来回看，也不知道
 * 该去哪看。这里给一个球场库：当前球场 + 已保存球场列表 + 新建球场。
 *
 * 数据口径见 types.ts「多球场」一节：当前球场就是 GolfData 顶层字段，其余存 courseLibrary。
 */
export interface CoursePanelProps {
  data: GolfData
  /** 当前地图视野中心（新建球场 / 记住位置用） */
  viewCenter: [number, number]
  onClose: () => void
  onSwitchCourse: (id: string) => void
  onCreateCourse: (name: string) => void
  onDeleteCourse: (id: string) => void
  onRenameCourse: (name: string) => void
  /** 把当前球场中心改成当前视野中心 */
  onUseViewCenter: () => void
}

function fmtCoord(c: [number, number]) {
  return `${c[0].toFixed(4)}, ${c[1].toFixed(4)}`
}

function fmtTime(ts: number) {
  if (!ts) return '未知时间'
  const d = new Date(ts)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

export default function CoursePanel(props: CoursePanelProps) {
  const { data, viewCenter, onClose, onSwitchCourse, onCreateCourse, onDeleteCourse, onRenameCourse, onUseViewCenter } = props

  const [renameOpen, setRenameOpen] = useState(false)
  const [nameDraft, setNameDraft] = useState(data.courseName)
  const [newName, setNewName] = useState('')
  const [pendingDelete, setPendingDelete] = useState<string | null>(null)

  const library = [...(data.courseLibrary ?? [])].sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0))
  const cur = courseStats(data)

  const submitRename = () => {
    const n = nameDraft.trim()
    if (!n) return
    onRenameCourse(n)
    setRenameOpen(false)
  }

  const submitCreate = () => {
    const n = newName.trim()
    if (!n) return
    onCreateCourse(n)
    setNewName('')
  }

  return (
    <div className="absolute inset-0 z-[1500] flex items-start md:items-center justify-center bg-black/60 p-4 overflow-y-auto">
      <div className="w-full max-w-md rounded-xl bg-slate-900 border border-white/15 p-4 my-6">
        {/* 标题 */}
        <div className="flex items-start justify-between mb-3">
          <div>
            <h3 className="text-white text-sm font-medium">选择球场</h3>
            <p className="text-[11px] text-white/40 mt-0.5">切换球场会把地图飞到该球场的中心，标注互不影响</p>
          </div>
          <button onClick={onClose} className="text-white/40 hover:text-white shrink-0 ml-2">
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 当前球场 */}
        <div className="rounded-lg bg-white/5 border border-white/10 p-3 mb-3">
          <div className="flex items-center gap-1.5 mb-1">
            <Flag className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span className="text-[11px] text-emerald-400">当前球场</span>
          </div>
          {renameOpen ? (
            <div className="flex gap-1.5 mt-1">
              <input
                value={nameDraft}
                onChange={(e) => setNameDraft(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && submitRename()}
                autoFocus
                placeholder="球场名称"
                className="flex-1 min-w-0 px-2 py-1.5 rounded bg-black/30 border border-white/15 text-white text-sm outline-none focus:border-white/40"
              />
              <button
                onClick={submitRename}
                className="px-2.5 py-1.5 rounded bg-blue-500/85 text-white text-xs flex items-center gap-1"
              >
                <Check className="w-3.5 h-3.5" /> 保存
              </button>
            </div>
          ) : (
            <div className="flex items-start gap-2">
              <div className="flex-1 min-w-0">
                <div className="text-white text-sm font-medium truncate">{data.courseName || '未命名球场'}</div>
                <div className="text-[11px] text-white/40 mt-1">
                  {cur.holes} 洞 · {cur.facilities} 标记 · {cur.areas} 区域 · {cur.lines} 码数线
                </div>
                <div className="text-[11px] text-white/30 mt-0.5">中心 {fmtCoord(data.center)}</div>
              </div>
              <button
                onClick={() => {
                  setNameDraft(data.courseName)
                  setRenameOpen(true)
                }}
                className="shrink-0 px-2 py-1 rounded text-[11px] bg-white/10 text-white/70 hover:bg-white/15"
              >
                重命名
              </button>
            </div>
          )}
          <button
            onClick={onUseViewCenter}
            className="mt-2 w-full px-2 py-1.5 rounded text-[11px] bg-white/5 text-white/60 border border-white/10 hover:bg-white/10 text-left"
            title="把当前球场记住的打开位置改成现在的视野中心"
          >
            把「{fmtCoord(viewCenter)}」记为当前球场的打开位置
          </button>
        </div>

        {/* 球场库 */}
        <div className="mb-3">
          <div className="text-[11px] text-white/50 mb-1.5">已保存球场（{library.length}）</div>
          {library.length === 0 ? (
            <p className="text-[11px] text-white/30 px-1 py-2">还没有其它球场。先「新建球场」，标注完再切回来。</p>
          ) : (
            <div className="max-h-56 overflow-y-auto space-y-1.5">
              {library.map((c) => {
                const s = courseStats(c)
                return (
                  <div key={c.id} className="rounded-lg bg-white/5 border border-white/10 p-2.5">
                    <div className="flex items-start gap-2">
                      <button
                        onClick={() => onSwitchCourse(c.id)}
                        className="flex-1 min-w-0 text-left"
                        title="切换到这个球场"
                      >
                        <div className="text-white text-sm truncate">{c.name}</div>
                        <div className="text-[11px] text-white/40 mt-0.5">
                          {s.holes} 洞 · {s.facilities} 标记 · {s.areas} 区域 · {s.lines} 码数线
                        </div>
                        <div className="text-[11px] text-white/30 mt-0.5">
                          {fmtCoord(c.center)} · 存于 {fmtTime(c.savedAt)}
                        </div>
                      </button>
                      <div className="shrink-0 flex flex-col items-end gap-1">
                        <button
                          onClick={() => onSwitchCourse(c.id)}
                          className="px-2 py-1 rounded text-[11px] bg-emerald-500/85 text-white"
                        >
                          打开
                        </button>
                        {pendingDelete === c.id ? (
                          <button
                            onClick={() => {
                              onDeleteCourse(c.id)
                              setPendingDelete(null)
                            }}
                            className="px-2 py-1 rounded text-[11px] bg-red-500/85 text-white"
                          >
                            确认删除
                          </button>
                        ) : (
                          <button
                            onClick={() => setPendingDelete(c.id)}
                            className="px-1.5 py-1 rounded text-[11px] bg-white/5 text-white/40 hover:text-red-300 border border-white/10"
                            title="从球场库删除（不可恢复）"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>

        {/* 新建球场 */}
        <div className="rounded-lg bg-white/5 border border-white/10 p-3">
          <div className="text-[11px] text-white/50 mb-1.5">新建球场</div>
          <div className="flex gap-1.5">
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && submitCreate()}
              placeholder="球场名称，如「粉岭 伊甸场」"
              className="flex-1 min-w-0 px-2 py-1.5 rounded bg-black/30 border border-white/15 text-white text-sm outline-none focus:border-white/40 placeholder:text-white/25"
            />
            <button
              onClick={submitCreate}
              disabled={!newName.trim()}
              className="shrink-0 px-2.5 py-1.5 rounded bg-blue-500/85 text-white text-xs flex items-center gap-1 disabled:opacity-40"
            >
              <Plus className="w-3.5 h-3.5" /> 新建
            </button>
          </div>
          <p className="text-[11px] text-white/30 mt-1.5">
            新球场是 18 洞空壳，中心用当前视野中心 {fmtCoord(viewCenter)}；当前球场会自动存进上面列表。
          </p>
        </div>
      </div>
    </div>
  )
}
