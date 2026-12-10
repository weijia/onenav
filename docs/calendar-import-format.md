# 在线日历：时间线视图与粘贴导入格式

> OneNav 内置小应用「在线日历」的补充设计。事件仍存独立 PouchDB 库 `onenav-calendar`
> （`cal:<YYYY-MM-DD>:<id>` 文档），经 universal-sync-v2 同步到 appId=`calendar` 的数据组；
> 时间线视图与粘贴导入都不改动存储结构，只增加读取视图与批量写入入口。

## 1. 时间线 View

顶部工具栏在「月视图 / 时间线」之间切换：

- 按日期分组的垂直时间轴，同一天内按全天 → 开始时间 → 创建时间排序（沿用 `compareEvents`）。
- 筛选 chip：全部 / 今天及以后 / 已过去；「由远到近 ↔ 由近到远」切换方向。
- 复用顶部搜索框（空格分隔多关键词 AND），分组之间显示 `formatEventGap` 生成的「相隔 N 天」。
- 今天高亮，过去事件降透明度；点击日期标题跳回月视图并定位当天；卡片上的编辑/删除复用月视图同一套回调。
- 分组/过滤/排序是纯函数 `buildTimelineGroups`（`src/lib/calendar-model.ts`），便于单测与复用。

导入完成后自动切到时间线视图，便于直接核对刚写入的事件（导入日期未必在当前月）。

## 2. 事件数据模型（入库格式）

```ts
interface CalendarEvent {
  id: string
  date: string      // YYYY-MM-DD，本地日期，同时决定文档 id 前缀
  title: string
  body: string
  allDay: boolean
  startTime: string // HH:MM；allDay 时为 ''
  endTime: string   // HH:MM；可不填
  category: string  // work | life | note | other
  color: string     // 分类色板 hex
  createdAt: number
  updatedAt: number
}
```

`id / createdAt / updatedAt` 由 `calendar-store.putEvent` 生成，`color` 按分类色板生成，**导入方不需要也不能指定**。

### 2.1 必填项与表单提示

`title` 与 `date` 必填，两条路径的提示方式不同：

| 路径 | 必填标记 | 校验失败提示 | 超长标题（>200 字） |
| --- | --- | --- | --- |
| 手工表单（新增 / 编辑弹窗） | 标签后红色 `*`，输入框带 `required` / `aria-required` | **字段下方一行红字**，输入框红框，焦点落到出错字段；保存失败也显示在弹窗内 | 拦下并提示当前字数 |
| 粘贴 / 文件导入 | 无（批量场景） | 逐条返回 `缺少标题 title` 等文案 | 静默截断到 200 字 |

规范细节：

- 校验函数 `src/components/apps/calendar/validate.ts` 的 `validateEventDraft({ date, title })` 返回 `{ date?, title? }`，纯函数、可单测。
- 日期按 `normalizeDateKey` 判定：格式非法（`2026/12/10`）与不存在的日期（`2026-02-30`）都算无效。
- 标题先 `trim()` 再判空与判长度，纯空格视为空。
- 手工表单**不再**把校验结果写进页面顶部横幅——那个横幅在弹窗遮罩下层，用户看不见，这也是「点保存像没反应」的真正原因。
- 顶部横幅继续承担成功类提示（「已保存」「已删除」）。

## 3. 可粘贴的导入格式

入口：应用顶部「粘贴导入」→ 文本框直接 Ctrl+V / 「读取剪贴板」/「上传 .json」→ 解析预览 → 确认导入。
解析器 `parseImportText` 按以下顺序尝试，兼容各种 Agent 输出习惯：

| # | 形态 | 说明 |
|---|---|---|
| 1 | 单个对象 / 对象数组 | `[{ "date": "...", "title": "..." }]` |
| 2 | 包装对象 | `{ "events": [...] }`，也认 `items` / `data` / `事件` / `日历事件` |
| 3 | NDJSON | 每行一个 JSON 对象（AI 有时这样输出） |
| 4 | 文本行 | `日期 \| 时间 \| 标题 \| 分类 \| 内容`，`\|` 或 Tab 分隔；时间可写 `09:30-10:30`、`全天` 或留空 |
| 5 | 容错 | 自动去掉 ` ```json ` 代码围栏、截取围栏外零碎说明文字中的首段 JSON |

推荐让 Agent 输出第 2 种（`{ "events": [...] }`）。参考样例：`docs/calendar-import-sample.json`。

## 4. 宽松归一化规则（`normalizeImportedEvent`）

| 项 | 规则 |
|---|---|
| `date` | 必填语义；接受 `YYYY-MM-DD`、`YYYY/M/D`、`YYYY年M月D日`、ISO datetime 的日期部分；**非法日期直接报错**（不静默改用今天）；缺失时用今天并给出提示；也可从 startTime 的 ISO datetime 里取日期 |
| `title` | 必填，缺失报错；最长 200 字 |
| `startTime` / `endTime` | 接受 `HH:MM`、`H:MM`、`HH:MM:SS`、ISO datetime 的时间部分、`上午/下午 9:30`、`09:30-10:30` 范围拆分；无法识别则留空并提示；结束早于开始视为可能跨天，保留并提示 |
| 别名 | 键名大小写不敏感；`title/name/summary/标题`、`date/day/日期`、`startTime/start/开始时间`、`endTime/end/结束时间`、`body/description/content/备注`、`category/type/分类` 等 |
| `allDay` | 布尔或 `true/false/是/否/全天`；为 true 时清空起止时间 |
| `category` | 白名单 `work/life/note/other` 或中文 label，常见同义词（会议/个人/备忘…）映射；未知归为 `note` 并提示 |
| `body` | 原文保留，最长 10000 字 |
| `color` | 忽略导入值，按分类色板重算 |
| 内部字段 | 导入里的 id/createdAt/updatedAt/color/source 一律不写入 |

错误行在预览表中标红并跳过，不阻断其余行；逐条写入时某条失败只记录该条，其余继续。

## 5. 去重

`eventFingerprint = 日期 + 标题 + 起时 + 正文`（全天事件用 `all-day` 标记）。
预览时与「当前库里全部事件」以及「本批前面的行」比对：

- 默认「跳过」：重复行不写入，计入「跳过重复」。
- 「仍然导入」：全部按新事件写入（生成新 id）。

不确定是否重复时宁可跳过，避免一次粘贴把日程刷成多份。

## 6. 给其他 Agent 的提示词

- 独立可直接复制的提示词：`docs/calendar-agent-prompt.md`。
- 应用内「Agent 提示词」面板一键复制同一份规则（`format.ts` 的 `CALENDAR_AI_PROMPT`，会自动注入当天日期），还可一键复制示例数据。
- 典型流程：复制提示词 → 连同资料发给其他 Agent → 复制它输出的 JSON → 应用内粘贴 → 预览 → 确认导入 → 时间线核对。

提示词核心约束：只输出 JSON、绝不编造、相对日期换算成 YYYY-MM-DD、24 小时制 HH:MM、重复日程按日期逐条展开、不输出内部字段。

## 7. 相关代码

| 文件 | 职责 |
|---|---|
| `src/components/apps/calendar/format.ts` | 宽松解析、归一化、去重指纹、示例、Agent 提示词（单一事实源） |
| `src/components/apps/calendar/ImportPanel.tsx` | 粘贴/剪贴板/上传、预览、重复策略、逐条写入 |
| `src/components/apps/calendar/TimelineView.tsx` | 时间线视图渲染（筛选/排序/编辑/删除） |
| `src/components/apps/calendar/PromptPanel.tsx` | 提示词与示例数据一键复制 |
| `src/components/apps/CalendarApp.tsx` | 视图切换、搜索、月视图、选中日详情、草稿编辑与字段级校验 |
| `src/components/apps/calendar/validate.ts` | `validateEventDraft` 纯函数：date 合法性 + title 必填/长度 |
| `src/components/apps/calendar/validate.test.ts` | 表单校验单测（空/纯空格/非法日期/超长） |
| `src/lib/calendar-model.ts` | `buildTimelineGroups` / `clockLabel` / 分类色板 / 排序 |
| `src/lib/calendar-store.ts` | `putEvent` 逐条写入，changes feed 自动触发同步 |
| `src/components/apps/calendar/format.test.ts` | 解析、归一化、指纹、提示词单测 |
| `src/lib/calendar-model.test.ts` | 时间线分组、筛选、排序单测 |
