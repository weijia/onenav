# 电子冰箱导入格式 `fridge-import/v1`

电子冰箱（`/apps/fridge/index.html`）只认这一个格式。手工粘贴、选文件、以及**外部 Agent 拍照/截屏识别订单**产出的 JSON，都过同一个校验器（`src/lib/fridge-import.ts`）。

## 顶层结构

```json
{
  "version": "fridge-import/v1",
  "items": [ /* 直接条目，可省略 */ ],
  "orders": [ /* 订单，可省略；items 与 orders 至少要有一个有内容 */ ]
}
```

- `version` 必填且必须等于 `fridge-import/v1`，其它值直接判为失败。
- `items` 和 `orders` 至少一边有内容；两边都空会报「没有任何条目」。

## items[] 字段

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `name` | ✅ | 名称，≤ 40 字；去重键 = 名称（忽略大小写/空白）+ 间室 |
| `qty` | — | 大于 0 的数字，缺省 1；字符串数字也接受 |
| `unit` | — | 缺省「份」 |
| `category` | — | `vegetable`/`fruit`/`dairy`/`meat`/`frozen`/`cooked`/`egg`/`drink`/`sauce`/`other`；认不出归 `other` 并给 warning |
| `zone` | — | `cold`/`crisper`/`freezer`，可省略：`frozen`→冷冻室，果蔬→抽屉，其余冷藏 |
| `expiresAt` | — | `YYYY-MM-DD`；不填就按品类默认天数算（见下表） |
| `status` | — | `pending`（待放入，缺省）/ `in`（已放入） |
| `source` / `note` | — | 来源说明 / 备注 |

## orders[] 字段

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `source` | — | 商家名，缺省「未知来源」 |
| `orderedAt` | — | `YYYY-MM-DD`，缺省今天 |
| `ref` | — | 订单号；与 `source + orderedAt` 一起做订单去重 |
| `items[]` | ✅ | 非空数组，每行 `{ name, qty?, unit?, category? }` |

导入时订单里的每一行都会派生一条「待放入」条目（`status=pending`、`orderRef` 指向订单），放进冰箱后状态变 `in`。

## 品类默认保质期（冷藏口径，单位天；冷冻室里非冷冻品类至少 60 天）

| category | 天数 |
| --- | --- |
| vegetable 蔬菜 | 7 |
| fruit 水果 | 7 |
| dairy 乳品 | 10 |
| meat 肉类 | 3 |
| frozen 冷冻食品 | 90 |
| cooked 熟食 | 3 |
| egg 蛋类 | 30 |
| drink 饮料 | 30 |
| sauce 调料 | 180 |
| other 其他 | 7 |

## 合并规则

- `skip`：同「名称 + 间室」已存在就跳过，其余新增。
- `overwrite`：同键用导入内容覆盖，但**保留原 id 与放入时间**，且已放入的条目不会被打回待放入。
- 订单按 `source | orderedAt | ref` 去重，重复导入不会产生两份订单。

## 给 Agent 的提示词（与页面「复制给 Agent 的提示词」一致）

```text
你是「电子冰箱」的录入助手。请识别我给的订单截图/小票/外卖记录，输出一个 JSON，不要任何解释文字，格式必须严格如下：

{
  "version": "fridge-import/v1",
  "items": [
    { "name": "鲜牛奶", "qty": 2, "unit": "盒", "category": "dairy", "zone": "cold", "expiresAt": "2026-12-25" }
  ],
  "orders": [
    {
      "source": "盒马",
      "orderedAt": "2026-12-18",
      "items": [ { "name": "鸡蛋", "qty": 30, "unit": "个", "category": "egg" } ]
    }
  ]
}

规则：
1. 只输出 JSON，不加注释、不加 Markdown 代码块标记。
2. version 必须是 "fridge-import/v1"。
3. category 只能取：vegetable/fruit/dairy/meat/frozen/cooked/egg/drink/sauce/other。
4. zone 可省略（默认按品类推断）：cold/crisper/freezer。
5. qty 必须是大于 0 的数字；unit 用「个/盒/袋/斤/份」这类中文量词。
6. expiresAt 只在包装上写了保质期/到期日时给，格式 YYYY-MM-DD；没写就别给，页面会按品类默认天数算。
7. 一条订单整体放 orders[]（source=商家名，orderedAt=下单日期），订单里的每行商品也写进 items[]，导入后先出现在「待放入」。
8. 名称要短（≤40 字），规格可写进 note。
```

## 剪贴板与「复制给 Agent」

页面「导入」面板里有两个相关按钮，行为和「关注股票」保持一致（同一套规范见 `my-skills/data-import`）：

| 场景 | 行为 |
| --- | --- |
| 打开「导入」面板 | 只有浏览器**已授权**读剪贴板时才静默读一次；命中就显示「剪贴板里有 N 条食物：… → 填入并预览」 |
| 没授权 | 不弹权限框，只提示「点『从剪贴板填入』浏览器会问你一次」 |
| 点「从剪贴板填入」 | 真读剪贴板；不是冰箱导入内容就明确说「剪贴板里没有冰箱导入内容」，不写入任何东西 |
| 判定规则 | 复用同一个 `parseFridgeImport`；只认 `{` 开头、版本为 `fridge-import/v1` 且至少一条内容的 JSON（`src/lib/fridge-clipboard.ts`） |
| 「复制给 Agent 的提示词」 | 复制成功给提示；复制失败自动展开只读文本框，可一键全选 |

**剪贴板只用来提示，绝不自动导入**：命中后仍需「填入并预览」→「导入」两步。

## 示例

见同目录 `fridge-import-sample.json`，或在页面「导入」里点「填入示例」。
