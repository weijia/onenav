# 让 Agent 产出可导入的 JSON（`onenav-import/v1`）

生活记录的「导入 / 照片识别」只认一种信封，所有类型（记账、冰箱、点菜、日程）都在同一个数组里，
**用户不需要选目标**：Agent 只描述事实和 `kind`，落库位置由应用按 `kind` 自动路由。

本文件是给人和 Agent 看的说明；页面里「复制给 Agent 的提示词」按钮复制的内容由
`src/components/apps/life-log/import-prompt.ts` 提供，两边口径必须一致。改格式时先改代码，
再同步这里。

## 信封

```json
{
  "version": "onenav-import/v1",
  "source": "agent",
  "records": [ /* 1..200 条 */ ],
  "attachments": [
    { "ref": "e1", "dataUrl": "data:image/jpeg;base64,...", "caption": "小票正面" }
  ]
}
```

- `version` 必须一字不差写成 `onenav-import/v1`。
- `records` 上限 200 条，超过整包拒绝。
- `attachments` 可选；照片按 `ref`（等于某条记录的 `eventId`）归属，孤儿照片只提示不落盘。

## 六个 `kind`

| kind | 含义 | 落到哪 |
| --- | --- | --- |
| `expense` | 一笔收/支 | 生活账本 `bk:tx:<id>`（记账） |
| `meal` | 一顿饭 | 生活账本 `bk:dish:<id>`（点菜助手） |
| `price` | 报价 / 比价 | 生活账本 `bk:price:<id>`（电子冰箱的价格视图） |
| `shopping` | 采购单 | 生活账本 `bk:order:<id>`（记账的采购单） |
| `pantry` | 食材入库 | 生活账本单文档 `bk:fridge-state` 的 `items`（冰箱） |
| `event` | 日程 / 事件 | 日历库 `onenav-calendar` 的 `cal:<date>:<id>` |

`category` 只在这些值里取：`dairy` / `vegetable` / `fruit` / `meat` / `frozen` / `cooked` /
`egg` / `drink` / `sauce` / `other`。取值会翻译成中文展示，不要自己造分类。

## 各类型最小字段

```json
{ "eventId": "e1", "kind": "expense",  "date": "2026-12-28", "amount": 38.5, "category": "餐饮", "product": "午饭", "direction": "expense" }
{ "eventId": "e2", "kind": "meal",     "date": "2026-12-28", "restaurant": "老张面馆", "items": [{ "name": "牛肉面", "qty": 1, "price": 28 }], "total": 58 }
{ "eventId": "e1", "kind": "price",    "date": "2026-12-28", "priceKind": "item", "product": "鲜牛奶", "unit": "盒", "unitPrice": 12.9 }
{ "eventId": "e1", "kind": "shopping", "date": "2026-12-28", "platform": "盒马", "amount": 87.6,
  "items": [{ "name": "鲜牛奶", "qty": 2, "unit": "盒", "price": 12.9 }] }
{ "eventId": "e1", "kind": "pantry",   "date": "2026-12-28",
  "items": [{ "name": "鲜牛奶", "qty": 2, "unit": "盒", "category": "dairy" }] }
{ "eventId": "e4", "kind": "event",    "date": "2026-12-28", "title": "体检", "startTime": "09:00", "allDay": false }
```

- `date` 统一 `YYYY-MM-DD`，时间 `HH:MM`（24 小时制）。中文日期（`2026年12月28日`）也能解析，但别依赖。
- `meal` 的 `total` 省略时按 `items` 累加。
- `price` 的 `priceKind` 取 `item`（单品价）/ `combo`（套餐价）/ `voucher`（代金券）。

## 两条硬规则

1. **只写能确认的事实**。看不清的金额、日期、名称就留空或省略，不要猜、不要补。编出来的数字会
   被同步到所有设备，比缺字段危险得多。
2. **一张票据的多条投影共用一个 `eventId`**。同一张小票通常同时产出 `shopping`、`pantry`、
   `price` 三条，它们必须是同一个 `eventId`；拆开就会变成互不相关的三条记录。

## 幂等

同一条记录重复导入不会产生副本：

- 有 `eventId` → 文档 id 为 `imp-c-<eventId>`；
- 没有 `eventId` → 文档 id 为 `imp-<内容哈希>`。

所以同一份 JSON 导入两次是安全的；想更新内容请改内容（哈希会变）或复用 `eventId` 走覆盖。

## 照片约定

- 单边压到 1600px、质量从 0.82 往下降到 400KB 以内，存到数据组的 `/photos/YYYY/MM/<hash16>.<ext>`。
- 照片**不进** PouchDB 文档正文：`maxFileSize` 是 500KB，base64 塞进去会直接超限。文档里只留
  `photos: [{ path, mime, w?, h?, bytes? }]` 这类引用。
- Agent 侧不要自己 base64 化图片再塞进 `records`；把图片放 `attachments`，由前端压缩落盘。

## 旧格式兼容

- 无 `version` 的纯数组 / 单对象：按字段猜 `kind`（有 `unitPrice` 无 `amount` → `price`；
  有 `items` 且有 `total`/`restaurant` → `meal`；有 `amount` → `expense`），猜不出的进 `unknownKinds`。
- `fridge-import/v1`：整体转成一条 `pantry`。
