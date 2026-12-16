# task-018 测试报告：onenav 赛博鱼缸

- uuid：2563db46-c7ca-4aca-87ac-49651fe765c4
- 目标仓库：`C:\codes\nodejs\onenav`（分支 `main`，基线 `1acbc5d`）
- 执行时间：2026-12-17 00:20–00:40（Asia/Shanghai，本机 RICHARD）
- 结论：**自动化三件套 + lint 全绿；真机项待人工点验**

## 自动化

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 类型 | `npx tsc -b` | exit 0，无报错 |
| 单测 | `npm test` | **30 文件 / 315 例全绿**（新增 3 文件 21 例） |
| Lint | `npm run lint` | exit 0 |
| 构建 | `npm run build` | 通过，PWA precache 59 项 |

新增用例：

- `src/lib/aquarium/sim.test.ts`（10 例）：初始规模与安全区、喂食落 6 颗 + 涟漪、饲料下沉与超时消失、鱼追食并吃掉、跑 60 秒不越界、旋转不跳变（模拟层不吃像素尺寸）、饱腹衰减与饿鱼计数、粒子按档位缩放、掉帧降档与恢复、偶发一帧慢不降档。
- `src/lib/aquarium/burn-in.test.ts`（5 例）：位移恒在 ±1–4px、位移间隔 30–90 秒、呼吸幅度 ±3%（3.75s 最高 / 11.25s 最低）、10 分钟进屏保且触碰恢复、reduced-motion 下不位移不呼吸。
- `src/lib/aquarium/wake-lock.test.ts`（6 例）：不支持、成功且幂等、被拒（NotAllowedError）、非安全上下文、release 与状态订阅、切后台回来重新申请。

## 产物

- 独立入口：`apps/aquarium/index.html`（生成到 `dist/apps/aquarium/index.html`，777 B）
- 应用 chunk：`dist/assets/app-aquarium-Dyg3UEFy.js` **14.9 KB 未压缩**（目标 < 30 KB gzip，达标）
- 主 bundle 未引入鱼缸代码（仍只含 manifest 里的一行元数据）

## 待人工验证（本机无浏览器自动化环境）

1. 390×844 竖屏点击喂鱼 → 旋成 844×390，鱼位置不跳变（逻辑坐标是归一化，预期成立）。
2. 连点节流 120ms、HUD「累计喂食 N 次」累加、刷新后计数保留（localStorage `onenav:aquarium:v1`）。
3. Android Chrome（https / PWA 安装版）→ 真全屏 + 常亮角标「常亮已开启」。
4. iPhone Safari → 只能进「沉浸模式」，常亮角标为「常亮不支持 / 需 HTTPS」之类的如实提示。
5. 防烧屏：静置 10 分钟进屏保（画面变暗、鱼变慢、HUD 淡出），触碰立即恢复。
6. 回归：首页「应用」区出现「赛博鱼缸」卡片，可进入、可返回，设置里可隐藏 / 恢复。
