/**
 * 「复制给 Agent 的提示词」与示例信封。
 *
 * 两条硬规则（避免 Agent 瞎猜，见 docs/unified-ledger-design.md §4.4）：
 *  1. 能确认的事实才输出，不确定的字段留空而不是编；
 *  2. 一张票据的多条投影用同一个 eventId，不要拆成互不相关的事件。
 *
 * 与 `import-envelope.ts` 的校验器保持一致：kind 只能取那 6 个值。
 */
import { ONENAV_IMPORT_VERSION } from './import-envelope'

export const AGENT_PROMPT = `请把我给你的小票 / 账单 / 截图整理成 JSON，只输出一个 JSON 对象，不要解释。

格式（严格照抄键名，version 必须一字不差）：
{
  "version": "${ONENAV_IMPORT_VERSION}",
  "source": "agent",
  "records": [
    { "eventId": "e1", "kind": "shopping", "date": "YYYY-MM-DD", "platform": "店名", "amount": 金额,
      "items": [{ "name": "商品名", "qty": 2, "unit": "盒", "price": 单价 }] },
    { "eventId": "e1", "kind": "pantry", "date": "YYYY-MM-DD",
      "items": [{ "name": "商品名", "qty": 2, "unit": "盒", "category": "dairy" }] },
    { "eventId": "e1", "kind": "price", "date": "YYYY-MM-DD", "priceKind": "item",
      "product": "商品名", "unit": "盒", "unitPrice": 单价 },
    { "eventId": "e2", "kind": "meal", "date": "YYYY-MM-DD", "restaurant": "店名",
      "items": [{ "name": "菜名", "qty": 1, "price": 单菜价 }], "total": 总额 },
    { "eventId": "e3", "kind": "expense", "date": "YYYY-MM-DD", "amount": 金额, "category": "餐饮", "product": "摘要" },
    { "eventId": "e4", "kind": "event", "date": "YYYY-MM-DD", "title": "日程标题", "startTime": "09:00" }
  ]
}

kind 只能取这 6 个值：expense（收/支）、meal（一顿饭）、price（报价/比价）、shopping（采购单）、pantry（食材入库）、event（日程）。
category 可用 dairy / vegetable / fruit / meat / frozen / cooked / egg / drink / sauce / other。

两条硬规则：
1. 只写你能从材料里确认的事实；看不清的金额、日期、名称就留空或省略，不要猜、不要补。
2. 同一张票据产生的多条记录（采购单 + 食材入库 + 报价）必须用同一个 eventId，不要拆成多个互不相关的事件。

其他：
- date 用 YYYY-MM-DD；时间用 HH:MM（24 小时制）。
- 一张餐厅小票通常产出 meal；如果是公司报销要记账，再加一条 expense 并用同一个 eventId。
- 不要输出 Markdown 代码围栏之外的解释文字。`

/** 页面里「插入示例」用的最小信封（能在没有照片时先跑通一次导入） */
export function sampleOnenavImport(today: string): string {
  return JSON.stringify(
    {
      version: ONENAV_IMPORT_VERSION,
      source: 'manual-sample',
      records: [
        { eventId: 'e1', kind: 'shopping', date: today, platform: '盒马', amount: 87.6 },
        { eventId: 'e1', kind: 'pantry', date: today, items: [{ name: '鲜牛奶', qty: 2, unit: '盒', category: 'dairy' }] },
        { eventId: 'e1', kind: 'price', date: today, priceKind: 'item', product: '鲜牛奶', unit: '盒', unitPrice: 12.9 },
        { eventId: 'e2', kind: 'meal', date: today, restaurant: '老张面馆', items: [{ name: '牛肉面', qty: 1, price: 28 }], total: 58 },
        { eventId: 'e4', kind: 'event', date: today, title: '体检', startTime: '09:00' },
      ],
    },
    null,
    2,
  )
}
