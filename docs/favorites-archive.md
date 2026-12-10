# 收藏源归档与历史月份清理

OneNav 的收藏书签在远端是「一条书签一个文件」：`app_data/favorites/<YYYY>/<YYYY-MM>/bm_<id>.json`。
这套结构会随着月份累积，目录越来越长。本文说明归档（archive）与清理（cleanup）各做什么、
清理在什么条件下才动手、出问题怎么回滚，以及老客户端为什么不受影响。

## 1. 目录结构

```
app_data/favorites/
└── 2026/
    ├── 2026-11/                     ← 月份目录（加载器只扫这一层的直接文件）
    │   ├── archive-2026-11.json     ← 归档快照：该月全部书签的 JSON 数组
    │   ├── archive/                 ← 清理后：该月的 bm_*.json 被移到这里
    │   │   ├── bm_ab12.json
    │   │   └── bm_cd34.json
    │   └── bm_ef56.json             ← 还没清理的（或当月新增的）
    └── 2026-12/                     ← 当月：永远是活跃数据，不清理
        ├── bm_gh78.json
        └── ...
```

关键点：**`archive/` 位于月份目录内部**，即 `app_data/favorites/<YYYY>/<YYYY-MM>/archive/`，
不是收藏根下的全局目录，也不是相对工程目录。相对月份目录的路径就是 `archive/<name>`。

## 2. 归档 vs 清理

| | 归档（archive） | 清理（cleanup） |
| --- | --- | --- |
| 触发 | 每月 1 日（UTC）自动；设置页「运行归档」 | 归档成功后按配置串一次；设置页「立即清理」 |
| 行为 | 把该月 `bm_*.json` 合并写成 `archive-YYYY-MM.json`，**不动原文件** | 把该月 `bm_*.json` 移入 `archive/`（或按档位删除） |
| 幂等 | 快照存在即跳过该月 | 目标已存在即跳过该文件 |
| 作用范围 | 上个月及更早 | 早于「当前月往回 `keepMonths` 个月」的月份 |

两者职责分离：`archiveFavoritesGeneric` 只写快照，清理由调用方在归档成功后串接。

## 3. 清理的四步校验

任一条件不满足 → **该月整体跳过**，原因写进结果并在日志/设置页展示，绝不做部分清理。

1. **快照存在且可解析**：`archive-YYYY-MM.json` 必须是 JSON 数组（存在即视为该月完整数据）。
2. **该月 `bm_*.json` 全部可解析**：只要有一个文件解析失败，整月跳过。
3. **快照覆盖该月全部条目**：快照条目数 ≥ `bm_*.json` 合并后的条目数，且 `bm_*.json` 里
   **每个 URL 都出现在快照中**（否则移走之后加载只读快照，这些书签就再也读不回来了）。
4. **每个 URL 都能在本机书签库找回**：快照里的 URL 必须都能在 PouchDB 的 `bookmark:` 文档中
   找到；已标记 `deleted` 的文档也算找到（`upsertBookmarkEntriesFromExternal` 是
   `updatedAt` 新者胜，所以这里只能按 URL 存在性判定，不能比内容）。

另外：当月永不处理；`keepMonths = 1` 时上月也不动（留一个月观察窗）。

清理完成后还会复核一次：该月目录下不能再有 `bm_*.json`，且快照的 URL 集合与清理前一致。
不一致就记 error 并停止后续月份（不回滚已经移走的文件）。

## 4. 档位

| 档位 | 行为 | 风险 |
| --- | --- | --- |
| `off` | 只归档，不移动也不删除 | 无 |
| `move`（默认） | 移入该月 `archive/` 子目录 | 低，可回滚 |
| `delete` | 直接删除 `bm_*.json` | **高，不可恢复**（RemoteStorage 没有回收站） |

配置项：`AppConfig.favoritesCleanup`，旧配置缺省视为 `'move'`（不删除任何数据）。
本期只在 RemoteStorage 收藏源上启用；WebDAV 侧留到下一个任务（需要补 `MOVE` / `DELETE`）。

## 5. 回滚

`move` 档位下，把 `archive/` 里的文件挪回上一级即可：

```
app_data/favorites/2026/2026-11/archive/bm_ab12.json
→ app_data/favorites/2026/2026-11/bm_ab12.json
```

加载器对历史月优先读快照，快照缺失时才回退扫描 `bm_*.json`，所以回滚后两条路径都能读到数据。
`delete` 档位无法回滚。

## 6. 老客户端兼容

- 加载器扫的是月份目录的**直接子文件**（`!isDir && /^bm_.*\.json$/`），`archive/` 作为子目录天然被忽略
  → 加载逻辑不需要任何改动。
- 旧客户端仍能在月份目录里看到 `archive-YYYY-MM.json`，归档语义不变。
- 只认 `bm_*.json`、不认快照的客户端在清理后会看不到该月书签 —— 这是 `move` 档位唯一的兼容性代价，
  也是默认保留一个月缓冲期、并提供 `off` 档位的原因。

## 7. 实现注意（RemoteStorage 侧）

- **`readdir` 只返回名字数组**：`zen-fs-remotestoragejs` 的 `readdir(): Promise<string[]>` 不带
  目录/文件类型（内部 `isDir` 在解析时被剥掉斜杠后丢失）。onenav 的 `toEntries` 只能按
  「收藏根 / 年份 / 月份」三级结构反推 `isDir`，所以月份目录下的 `archive` 会被猜成文件。
  判断「`archive` 是否已存在」不要依赖 `listDir` 的 `isDir`，用 `exists('<月>/archive')` 或
  直接 `mkdir({ recursive: true })`；要准确类型可用 `stat()`。
- **`rename` 不是原子 MOVE**：底层是 `readFile → writeFile → unlink`。因此移动必须
  「先建目标目录 → 写目标 → 删源」；中途失败最多留下一个副本（源仍在），重跑时目标已存在即跳过，
  不会丢数据。
- 多端并发：另一端正在往某月写 `bm_*.json` 时，清理仍以「快照是否覆盖全部条目」为准，
  覆盖不到就整月跳过，下一轮再处理。