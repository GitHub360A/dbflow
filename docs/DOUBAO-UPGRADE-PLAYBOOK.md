# DBFlow · 豆包版本升级应对手册

> 适用：豆包桌面端每次自动/手动升级后的适配核验与快速修复。
> 原则：**只读探测、绝不关闭豆包、不提权、不存管理员密码、数据只落本机**。

## 1. 自动机制（v1.10.9 起 · v1.10.11 增强）

- 守护连接 CDP 后只读读取 `http://127.0.0.1:9222/json/version` 的 `Browser` 字段（如 `Chrome/147.0.7727.149`），版本首次出现或变化时写入 `audit/doubao-version.jsonl` 并在 `logs/launcher.log` 打 `[适配]` 提示（同一版本 10 分钟内节流）。
- **v1.10.11 起掉线重连必复检**：CDP 不可达（豆包重启/升级）时守护重置就绪标记，豆包回来重新走 `[就绪]` 并调用版本检测，不再出现「守护常驻期间豆包升级了却抓不到新版本」。
- **v1.10.11 起升级自动适配自检**：首次连接或版本变化后延迟 6 秒在后台调用 `probeAll` 只读探测，结果写 `logs/adapt-report.json` 与 `doubao-adapt` 审计：
  - 通过 → 日志 `[适配] 自动自检通过：<版本>（对话页 N/N 命中）`，静默不打扰；
  - 未通过 → 20 秒后自动重试一次（页面可能仍在初始化）；仍不通过 → 日志指引本手册，并发出通知中心的「豆包升级适配异常」通知（含版本、等级与第一条建议），可在设置页单独关闭该通知类别（`notify.events.adapt`）。
  - 自动自检默认开启，可用环境变量 `DD_ADAPT_AUTO=0` 关闭。
- 手动/按需运行 `dbflow adapt`（或双击安装目录的 `Check-Doubao-Adapt.cmd`），生成 `logs/adapt-report.json`；版本或适配等级变化时追加 `audit/doubao-version.jsonl`。
- 探测全程 `Runtime.evaluate` 只读：不改 DOM、不发消息、不点按钮、不启动/关闭进程；失败不影响面板与豆包任务。

## 2. 升级后三步 SOP

1. **确认调试端口仍在**：从桌面「豆包」快捷方式打开/激活豆包。该快捷方式由可逆的 `Launch-Doubao.vbs` 接管，会先拉起豆Flow 本地服务（`--companion` / `serve`），再带 `--remote-debugging-port=9222` 打开豆包；已运行的豆包只激活，绝不关闭。**启动豆包优先用官方外层启动器 `D:\Program Files\Doubao\Doubao.exe`（转发调试参数），只有外层不存在时才退回 `app\Doubao.exe`**（v1.10.10 起守护自动拉起与桌面启动器统一）。
2. **看自动结果 / 手动兜底**：升级重连后守护会自动跑自检：`launcher.log` 查 `[适配] 自动自检通过/未通过`，面板通知中心看有无「豆包升级适配异常」（审计中心类型「豆包升级适配」）。需要逐项细节时在终端运行
   ```
   "D:\Program Files\DBFlow\dbflow.exe" adapt
   ```
   或双击 `D:\Program Files\DBFlow\Check-Doubao-Adapt.cmd`。输出包含 CDP 版本、页面数、面板注入版本、7 组 DOM 选择器命中数与可执行建议。
3. **按等级处置**：
   - `ok`：无需改动，记录版本即可。
   - `missing`（核心未命中）：输入框、消息节点、会话链接或面板注入失效 → 按表 3 定位 `src/inject.js` 分支，修完跑全量回归再打包发版。
   - **`missing` 但提示「空白/尚未渲染完成」或「没有响应 CDP 探测」**：页面刚启动、仍在加载或渲染异常，**不是选择器失效**，不要改 `inject.js`；稍等重试，持续则从桌面豆包快捷方式重开豆包（v1.10.10 起自检会对空白页/未响应页单独降噪并给出对应建议）。
   - 发送/停止/待确认/进行中指示属于按状态出现的观测项，缺失不影响等级。
   - **新开/空对话**（页面还没有任何消息，如刚点桌面豆包快捷方式启动）：消息节点本来就为 0，v1.10.11 起探针按 `transcriptLen<=0` 识别为空对话并跳过该项（CLI 会显示「当前为空对话（消息节点未校验）」），判 `ok` 不误报；想完整校验消息节点时，先在豆包里打开一个有消息的对话再运行自检。

## 3. 选择器与失效映射

| 自检项 | 对应实现 | 失效影响 | 排查要点 |
| --- | --- | --- | --- |
| 输入框（composer） | `src/inject.js` `COMPOSER_SELECTORS` / `findComposer` | 自动追问「继续执行」与自动放行无法输入 | 新版可能换 `data-testid` 或改为嵌套 ProseMirror；先查真机 `[contenteditable="true"]` 可见节点 |
| 发送/停止按钮 | `src/inject.js` 发送与运行信号分支 | 消息发不出或无法判断任务是否结束 | 核对 `chat_input_send_button`、`chat_input_local_break_button` 与 `aria-label` |
| 消息节点 | `src/inject.js` `lastTranscriptMessage` / `isProgressCard` | 分诊拿不到实质回复、把进度卡片当结论 | 新版任务进度卡片会盖住上一条助手回复，需穿透进度卡取最近实质回复 |
| 会话链接 | `src/inject.js` `scanPendingChatsDom` / `openPendingChat` | 待确认会话巡检失效 | 真机会话项含 `<a href>`，但消息是虚拟列表，勿按消息滚动推断 |
| 待确认标记 / 进行中指示 | `src/inject.js` `PENDING_BADGE_SEL`、运行信号 | 弹窗自动放行与自动追问时机失准 | 核对 `conversation-list-v2-status-*` 与侧边栏 loading |
| 注入 API | `window.__DBFLOW__` | 面板未装上或版本不一致 | 确认守护在线、无旧版脚本残留；`need-reload` 会自动刷新一次再注入 |

## 4. 修复与发版流程

1. 只读探针定位新结构（禁止关闭/重启豆包）。
2. 小步改 `src/inject.js` / `src/daemon.js` / `src/adapt.js`，补 `test/test-v1109.js` 与对应版本用例；跑分版本回归 + 全量 mock E2E + `node scripts/version.js check --release`。
3. 打包并追加 `release/SHA256SUMS`，同步 `CHANGELOG.md`、`docs/RELEASES.md`、`docs/releases/v<版本>.md`、`docs/ROADMAP.md`、`README.md` 与本机 `dbflow-site/`。
4. 真机升级：先把 `D:\Program Files\DBFlow` 备份到 `E:\workbuddy\Doubaodaddy\install-backups\DBFlow-backup-<旧版本>`；只停止豆Flow 自身生命周期后覆盖解压，再用 `--companion`（`serve`）恢复，**绝不调用会关闭豆包的路径**，最后跑 `dbflow adapt` 复核。

## 5. 红线与常见误区

- 守护离线时恢复服务只能用 `dbflow serve` / `DBFlowLauncher.exe --companion` / `Start-DBFlow.cmd`（v1.10.7 起已不关豆包）；不要用任何会 `taskkill Doubao.exe` 的脚本止血。
- 若 WorkBuddy 被关闭，那来自豆包联动 WorkFlow 的启动脚本，不属于 DBFlow；不要为了「顺手修」去改 WorkFlow。
- 启动文件夹 `DBFlow-Companion.vbs` 为 `Option Explicit` 第 1 行、`Const APPDIR` 第 2 行的循环看护版；改模板后跑 `node test/test-v1106.js` 做 VBScript 引擎真编译校验。
- 备份只放 `E:\workbuddy\Doubaodaddy\install-backups`，`D:\Program Files` 下只保留 `DBFlow` 最新版目录。
