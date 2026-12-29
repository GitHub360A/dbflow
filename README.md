# DBFlow v2.5.2 · 豆Flow

[![version](https://img.shields.io/badge/version-v2.5.2-2ea44f)](https://github.com/GitHub360A/dbflow/releases) [![platform](https://img.shields.io/badge/platform-Windows%20x64%20%7C%20macOS-1f6feb)](README.md#下载与文档) [![tests](https://img.shields.io/badge/tests-230%20passed-2ea44f)](README.md#测试) [![license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

> 豆Flow（DBFlow）—— 豆包桌面端自动化控制台：CDP 注入，不改官方安装包。  
> 参考 [WorkDaddy](https://github.com/babygoton/WorkDaddy) 的开源实现与功能布局，把「统一控制台面板 + 九大增强」搬到豆包桌面端上。逐项对照见 [`docs/WORKDADDY-COMPARISON.md`](docs/WORKDADDY-COMPARISON.md)。

> **v1.9.3 命名**：本版本起对外名称为 **DBFlow**（中文名 **豆Flow**，命令行 / 包名 / 脚本别名 `dbflow`），不再混用其他旧叫法。启动器（`DBFlowLauncher.exe`）、脚本（`Start-DBFlow.cmd` / `Stop-DBFlow.cmd`）、安装包（`DBFlow-Portable-<版本>.zip`）与数据目录（`%APPDATA%\DBFlow`）同步更新；首次以新数据目录启动且其中尚无 `db.json` 时，会自动从历史数据目录只读复制一份（旧目录保留、不删除）。
> **v2.5.2 守护空闲 CPU 再优化**：`pollTick()` 将每页每轮 4~6 次 CDP 往返合并为 1 次，长空闲退避到 3000ms。[发布说明](docs/releases/v2.5.2.md)。
> **v2.5.1 跨会话授权放行根治**：`patrolShouldReturn()` 杜绝「打开待确认会话→1.5s 切回」死循环；创作页适配自检静默跳过。[发布说明](docs/releases/v2.5.1.md)。
> **v2.5.0 守护空闲 CPU 优化**：账号快照与审计尾部 stat 指纹缓存（`/api/state` 不再重复解析 MB 级 JSON）+ UAC 检测忙碌/空闲分级退避。[发布说明](docs/releases/v2.5.0.md)。
> **v2.4.0 官方任务模板库校验清单**：官方精选 JSON + 12 项离线可验清单（10 类安全步骤白名单、禁用 `power`/`switchAccount`/`webhook` 与远程代码步骤、预览与默认停用）。[校验清单](docs/TEMPLATE-CHECKLIST.md) · [发布说明](docs/releases/v2.4.0.md)。v2.3.0 完整双语与无障碍复审见 [docs/releases/v2.3.0.md](docs/releases/v2.3.0.md)。
> **v2.2.0 主题增强**：自定义强调色（面板与页面选区同步，自动对比前景色）、本地壁纸文件（图片压缩后存页面 IndexedDB，`db.json` 仅存元信息，不上传）、面板与页面主题分离、视频壁纸隐藏/最小化时自动暂停。详见 [docs/releases/v2.2.0.md](docs/releases/v2.2.0.md)。
> **v2.1.0 本地 API v2 与发布物签名**：统一错误码（兼容旧 `error` 文案）、写接口限流、`GET /api/v2/openapi.json`、SSE `/api/v2/stream` 与默认关闭的只读回环 Webhook；发布包附 Ed25519 detached 签名，可用 `node scripts/verify-release.js` 离线验签。详见 [docs/releases/v2.1.0.md](docs/releases/v2.1.0.md) 与 [docs/RELEASE-SIGNING.md](docs/RELEASE-SIGNING.md)。
> **v2.0.0 隐私与权限中心**：面板「系统 → 隐私」展示本机保存内容清单（7 类元信息、零敏感正文），支持一键导出 ZIP（默认不含令牌明文）、分类清除（`CLEAR` 二次确认、保护单实例锁与心跳）、令牌轮换与已注入页面同步、审计轮转 5MB×3。详见 [docs/releases/v2.0.0.md](docs/releases/v2.0.0.md)。
> **v1.10.17 v1.10 阶段收口**：待确认会话列表无 `<a href>` 时按 `data-conversation-id` / `data-chat-id` 兜底识别与打开；外层官方启动器缺失退回内层时写明确日志与 `fallbackToInner` 审计字段。详见 [docs/releases/v1.10.17.md](docs/releases/v1.10.17.md)。
> **v1.10.16 账号身份可读化**：账号备份不再只显示「账号 1 / 账号 2」，默认按本机豆包用户 ID 命名（可手填备注覆盖），历史默认名启动后一次性幂等补全并回填 `uid`，面板醒目显示用户 ID。详见 [docs/releases/v1.10.16.md](docs/releases/v1.10.16.md)。
> **v1.10.15 守护长期内存采样与 CI**：首次 tick 写基线、每 30 分钟写一条 RSS/heap 到本机 `logs/memory.jsonl`（保留 36 小时），支撑 24h 内存稳定性验收；另附 `.github/workflows/ci.yml`（Windows + Node 22 + 全量测试与 mock E2E）。详见 [docs/releases/v1.10.15.md](docs/releases/v1.10.15.md)。
> **v1.10.14 冷启动适配自检不误报**：豆包重启/升级后对话页尚未渲染完时，守护自动自检最多静默等待 3 轮（20 秒 × 3），不记失败审计、不弹桌面通知；渲染通过后静默记 `doubao-adapt ok`，持续空白或真实选择器缺失仍按原逻辑通知。详见 [docs/releases/v1.10.14.md](docs/releases/v1.10.14.md)。
> **v1.10.13 inject 源码拆分与构建**：页面运行时 `pageSide(cfg)` 拆成 `src/renderer/` 10 个无依赖分片（core/dom/auth/auto/resume/enhance/panel/render/events/api），模板 `src/inject.template.js` 只留外壳；`node scripts/build-inject.js` 拼接回 `src/inject.js`（`--check` 校验同步），`buildInjectScript(cfg)` 输出逐字节不变；`version.js` 校验项 6→7。详见 [docs/releases/v1.10.13.md](docs/releases/v1.10.13.md)。
> **v1.10.12 守护单实例锁 · 开机不再双守护**：`logs/daemon.lock` 排他创建互斥，先拿锁再做健康探测（第二个 `serve` 直接拒绝退出，不再回退 47833 端口）；看门狗自动恢复统一走 `serve`；启动器伴随冷启动等待 20→60 秒并消除日志重复写；修复 2026-12-24 开机实测伴随双拉起导致的重复注入/看门狗分裂。详见 [docs/releases/v1.10.12.md](docs/releases/v1.10.12.md)。
> **v1.10.11 豆包升级自动适配自检**：守护在首次连接或豆包版本变化后自动后台只读运行 `dbflow adapt`（通过静默记 `doubao-adapt` 审计，未通过重试一次仍不过才发通知中心「豆包升级适配异常」）；CDP 掉线重连会重新复检版本；新开空对话不再误报消息节点失效。详见 [docs/releases/v1.10.11.md](docs/releases/v1.10.11.md)。
> **v1.10.10 豆包启动路径与适配自检降噪**：守护自动拉起豆包与桌面 `Launch-Doubao.vbs` 统一优先官方外层启动器 `D:\Program Files\Doubao\Doubao.exe`（转发 `--remote-debugging-port=9222`），仅在外层缺失时才退回 `app\Doubao.exe`；`dbflow adapt` 新增空白页/未响应页判定，不再把刚启动未渲染完成误报为「核心选择器失效」。详见 [docs/releases/v1.10.10.md](docs/releases/v1.10.10.md)。
> **v1.10.9 豆包版本升级应对**：守护注入自动记录豆包 CDP 版本指纹到 `audit/doubao-version.jsonl`；升级后运行 `dbflow adapt` 或双击 `Check-Doubao-Adapt.cmd` 只读核验核心 DOM/面板注入并输出 `logs/adapt-report.json` 与处置建议，SOP 见 [docs/DOUBAO-UPGRADE-PLAYBOOK.md](docs/DOUBAO-UPGRADE-PLAYBOOK.md)。
> **v1.10.8 自动追问收口放宽 + 适配新版豆包**：现场硬件阻塞只认「明确物理动作 + 阻塞语境」，新增否定/引用豁免与误判自动解锁；任务进度卡片穿透到上一条实质回复，结尾语境分诊避免长回复误杀。已在豆包 147.0.7727.149（Chromium 147）真机只读核验 DOM 适配。详见 [docs/releases/v1.10.8.md](docs/releases/v1.10.8.md)。
> **v1.10.7 绝不关闭运行中的豆包 + 桌面豆包直启豆Flow**：`Start-DBFlow.cmd` / `dbflow start` 在豆包已在运行但无调试端口时只常驻本地服务（serve），绝不关闭或重开豆包，保护正在进行的任务；桌面「豆包」快捷方式通过可逆的 `Launch-Doubao.vbs` 先拉起豆Flow 本地服务再带 `--remote-debugging-port=9222` 启动豆包，不依赖后台看护进程是否存在。详见 [docs/releases/v1.10.7.md](docs/releases/v1.10.7.md)。
> **v1.10.6 启动项 VBS 语法修复**：修复 `Enable-DBFlow-Companion.cmd` 生成的启动项 VBS 中 `Option Explicit` 出现在 `Const APPDIR` 之后导致的 VBScript 编译错误（800A0400 缺少语句）——该错误让用户会话级循环看护完全没有启动，是「本地服务未连接：Failed to fetch」在 18:36 再次复发的直接原因。现由 Enable 在首行写 `Option Explicit`、模板不再重复声明，并新增 `test/test-v1106.js` 用 VBScript 引擎真实编译校验。详见 [docs/releases/v1.10.6.md](docs/releases/v1.10.6.md)。
> **v1.10.5 本地服务与调试端口解耦**：新增 `dbflow serve`（只常驻本地 API，不检查/关闭/重开豆包，CDP 不可达时守护降频重试、带端口后自动注入）；自动恢复链路（监督/伴随/看门狗）统一改走 `serve`，绝不自动关闭豆包；`Enable-DBFlow-Companion.cmd` 双击立即生效，随包 `DBFlow-Companion.vbs` 是用户会话级循环看护（心跳超过 25 秒未刷新即补拉伴随），并可逆地给桌面豆包快捷方式加 `--remote-debugging-port=9222`。详见 [docs/releases/v1.10.5.md](docs/releases/v1.10.5.md)。
> **v1.10.4 双向启动与伴随常驻**：`DBFlowLauncher.exe --companion` 用只读进程快照探测豆包主进程，豆包在而本地服务与常驻监督都不在时自动拉起守护（连续 2 次判定、20 秒节流、监督在线让位）；`Enable-DBFlow-Companion.cmd` 写入用户级启动文件夹（普通权限、无弹窗），`Disable-DBFlow-Companion.cmd` 可停用；正常停止写 `companion.pause` 暂停伴随，主动启动一次豆Flow 即解除暂停并补拉伴随。启动豆包即运行豆Flow、启动豆Flow 也会拉起豆包，桌面不再需要豆Flow 快捷方式。详见 [docs/releases/v1.10.4.md](docs/releases/v1.10.4.md)。
> **v1.10.3 加固**：守护进程掉线根治——① `DBFlowLauncher.exe` 启动后常驻监督（独立互斥与 `logs/supervisor.json` 心跳、每 4 秒探测 `/api/health`、连续 2 次不通即用干净环境重新拉起守护，永不放弃；`Stop-DBFlow.cmd` 先通知监督退出再停守护）；② 内置运行时改名为 `dbflow-runtime.exe`，`taskkill /IM node.exe` 类批量清理不再误杀守护与看门狗；③ 新增 `src/child-env.js` 清洗 `NODE_OPTIONS` / `ELECTRON_RUN_AS_NODE` 等注入变量，守护与看门狗拉起子进程都经过它，看门狗识别常驻监督在线时让位并加重启节流。详见 [docs/releases/v1.10.3.md](docs/releases/v1.10.3.md)。
> **v1.10.2 加固**：守护进程「不掉线」加固——stdout/stderr 写管道关闭（EPIPE）不再引发连环崩溃（挂 error 监听吞错，崩溃/异常日志改为直接同步追加 `launcher.log` 且只记录一次）；看门狗重启达上限后改为 60 秒冷却继续自动恢复（永不放弃），并新增「守护进程存活但 `/api/health` 连续 45 秒无响应」的接口卡死判定；守护进程每 20 秒检查看门狗锁 PID，看门狗缺失/被误杀立即补拉；看门狗锁竞争等待交接并写 `daemonPid` 心跳，拉起新守护成功后继续看守不交棒，消除无人看守空档。详见 [docs/releases/v1.10.2.md](docs/releases/v1.10.2.md)。
> **v1.10.1 修复**：真机长任务累计处理时间超过 1 小时后，计时文案变为「已处理 X 小时 Y 分 Z 秒」，v1.10.0 的 `liveTicking` 只识别「X 分 Y 秒 / X 秒」导致被误判停更而重载正在运行的页面。本版新增 `parseElapsedSec()` 统一解析含小时的计时写法、进展指纹把含小时整段计时归一剔除；守护进程启动时挂 `uncaughtException` / `unhandledRejection` 日志（崩溃栈写入 `launcher.log` 并记 `daemon-crash` 审计），并新增独立看门狗 `src/watchdog.js`（守护进程意外消失且非正常停止时自动重新拉起并写 `[看门狗]` 日志，正常停止自动退出，10 分钟最多 4 次），不再静默掉线。详见 [docs/releases/v1.10.1.md](docs/releases/v1.10.1.md)。
> **v1.10.0 新增**：可靠自愈与工程化——停更自愈防误触发（真机长任务静默段「已处理 X 分 Y 秒」仍在递增但聊天气泡不变时不再被误判停更重载：新增 liveTicking / currentBusy 守卫；跑的是别的会话时也不重载当前页）、事件驱动页面增强（1200ms 固定轮询改为 MutationObserver 去抖 220ms + visibilitychange + 2000ms 兜底心跳）、自适应轮询（忙碌 400ms / 空闲 1600→2000ms；模拟页空闲 15 秒基准：tick 84→32 次/分、Node 进程 CPU 188→47ms）、优雅退出日志、悬浮球可拖动（按住拖动 ≥5px、位置记忆在 localStorage、松手不误触发展开、面板越界自动避让并夹紧在视口内、设置页「悬浮球位置 → 还原位置」）、版本单一来源（scripts/version.js check [--release] | sync | set）与一条命令发版构建（scripts/release-build.sh）。详见 [docs/releases/v1.10.0.md](docs/releases/v1.10.0.md)。
> **v1.9.10 新增**：真机实测驱动的体验优化——模型条目「标签」内联编辑、无标签时标签筛选入口提示、降级说明区分是否设置备用顺序（未设置时不再误称按备用顺序）与降级结果面板精简、`POST /api/phrases/render` 未传 vars 自动注入内置变量、新增 `GET /api/config` 只读查询。详见 [docs/releases/v1.9.10.md](docs/releases/v1.9.10.md)。

> **v1.9.9 新增**：模型标签与主备降级——模型多标签分类/筛选、备用顺序（`backupOrder`）与「降级检查」（只依据页面扫描到的模型名判断可用性并按需建议降级，不调官方 API、不伪造探测）。详见 [docs/releases/v1.9.9.md](docs/releases/v1.9.9.md)。
> **v1.9.8 新增**：输入辅助增强——快捷短语分组/搜索、变量插值（`{{date}}` `{{time}}` `{{weekday}}` `{{account}}` `{{lastResult}}`）、`dbflow-phrases/v1` JSON 导入导出；暂存队列三种排序/搜索/清空。详见 [docs/releases/v1.9.8.md](docs/releases/v1.9.8.md)。
- **v1.9.7 新增**：通知中心与免打扰时段——页面桌面通知优先，不可用时自动降级为悬浮球未读角标与面板通知列表；通知总开关、桌面通知、五类事件开关与免打扰时段（默认 22:00–08:00，支持跨零点，普通通知仅记面板，UAC / 登录失效等紧急通知穿透）；自动化 notify 步骤接入统一通知中心。详见 [docs/releases/v1.9.7.md](docs/releases/v1.9.7.md)。
> **v1.9.6 新增**：修复任务执行时显示待命 / 待命↔任务×1 跳动的运行态误判（侧边栏 loading 指示器 + 已处理计时递增兜底），自动追问「继续执行」加分诊（完成型 / 问句型不再自动发，仅明确停止、续写或半截才发）。详见 [docs/releases/v1.9.6.md](docs/releases/v1.9.6.md)。
> **v1.9.5 新增**：账号登录态健康检查（登录失效弹窗 / 登录页 / 401 迹象探测，首页「账号健康」状态卡 + 账号页「立即检查」，边沿写 `login-expired` / `login-restored` 审计与事件）；切换账号前自动快照；账号导出载荷版本化（兼容旧版导入）。详见 [docs/releases/v1.9.5.md](docs/releases/v1.9.5.md)。

---

## 这是什么

豆包桌面端是 Chromium 内核，可用 `--remote-debugging-port` 启动。**豆Flow** 不修改豆包安装包一个字节：从外部通过 CDP（Chrome DevTools Protocol）连上豆包页面，在右下角注入一个机器人按钮 + **五组导航控制台面板**（首页 / 运行 / 资产 / 自动化 / 系统，可在设置里切换回经典九标签），并承担：

- **首页状态台**：自动授权、人工待确认（含 Windows UAC）、今日防护计数、自动化 4 张状态卡，头部状态胶囊与顶部提示条；悬浮球分状态样式与徽标，可按住拖动到任意位置（位置记住、面板自动避让不越界，设置页可一键还原）；自动行为统一由「增强 → 免打扰总开关 + 任务/项目运行时自动开启」控制（对齐 WorkDaddy，不设单独的紧急暂停）
- **授权免打扰**：识别授权确认弹窗，按规则自动点「允许」，写审计日志；支持**关键词黑名单**拦截不想自动放行的弹窗；页面在后台（被其它窗口遮挡 / 切到后台标签 / 最小化，`visibilityState=hidden`）时优先 DOM 直点，不依赖前台焦点
- **Windows UAC 人工介入提醒**：后台检测 `consent.exe`，只提醒不点击、不提权；期间提示条 / 胶囊 / 徽标提示，取消关机倒计时并暂停新的自动电源动作，**不阻断页面自动放行与自动续接**（UAC 是系统级弹窗，可能来自其它任务）
- **审计中心**：自动放行、失败、续接、UAC、更新事件可筛选、刷新与导出；**DOM 校准中心**：12 项选择器逐项命中自检，豆包升级改版时快速定位
- **异常中断自动续接**（后台同样生效）、**暂存提示词 / 快捷短语**、**会话分叉**
- **账号登录态备份 / 一键切换 / 加密导入导出**
- **主题接管**（跟随系统 / 浅色 / 深色 / 护眼绿 / 赛博紫 / 毛玻璃 + 壁纸）与面板外观偏好（浅/深/跟随系统、字号、密度、经典九标签）
- **会话同步 / 保存 / 接续**、**模型管理与切换**
- **自动化任务**（手动 / 间隔 / 每日 / 每周 / 每月 / 事件触发，发现导入、JSON/ZIP 导出）
- **电脑页**（阻止休眠 / 任务结束自动恢复 / 关机增强版：关机·重启·睡眠·休眠·锁屏 × 任务结束·页面任务结束·空闲·一次性/每日定时 / 豆包状态检查与自动开启开关）
- **关于 / 设置**（版本、诊断开关、中文/English、检查更新 + 下载校验 + 暂存升级）

```
┌───────────────────────────────┐          ┌──────────────────────────────┐
│        豆包桌面端/客户机        │          │        豆Flow 外挂机        │
│  (Chromium 147 · 页面 DOM)     │  CDP WS  │  daemon.js                   │
│  右下角 [🤖 豆Flow] 面板     │ ◄──────► │   · 注入 inject.js            │
│  授权弹窗 / 输入框 / 会话列表    │  9222    │   · 轮询弹窗 + 真实鼠标点击     │
│                               │          │   · 本地 API 127.0.0.1:47832  │
└───────────────────────────────┘          │   · 自动化引擎 / 休眠控制       │
                                           │   · ~/.dbflow/ 本机数据   │
                                           └──────────────────────────────┘
```

---

## 功能对照（WorkDaddy → 豆Flow）

| 标签 | 豆Flow 能做什么 | 实现方式 / 与 WorkDaddy 的差异 |
|---|---|---|
| **首页 · 审计 · 校准**（v1.8 新增） | 首页 4 张状态卡（自动授权 / 人工待确认 / 今日防护 / 自动化）＋ 头部守护·豆包·UAC 状态胶囊 ＋ 顶部提示条；审计中心按类型筛选、刷新、导出最近事件（`GET /api/audit?limit&type`）；校准中心逐项检查 12 个页面选择器并显示命中 / 按需未出现 / 未命中与样本，可复制诊断包 | 只读总览优先、高频动作一步到达；UAC 只检测 `consent.exe` 提醒并暂停自动电源动作（不阻断页面自动授权 / 续接），不点击不提权；自动动作统一由增强总开关 + 运行自动开启控制（v1.8.2 起移除单独的紧急暂停） |
| **增强** | 免打扰总开关 + 5 条规则（沙箱外写文件 / 常用命令 / 批量删除 / 系统工具 / 兜底 autoApprove）——**默认待命：有任务或项目在运行时自动全开，结束自动还原；也可随时手动开启（手动开启后一直保持）**；识别「确定 / 始终允许 / Allow / 允许一次 Ctrl+Enter」等多种文案（自动剥离快捷键后缀），支持内联确认卡片与 Shadow DOM；三级点击兜底（真实鼠标 → DOM 直点 → Ctrl+Enter 快捷键）；**关键词黑名单**（命中弹窗不自动放行）；异常中断自动续接；会话分支按钮；暂存提示词；快捷短语；切换账号自动复制开关 | 豆包没有公开的 `settings.json sandbox` 配置通道，5 条规则统一走「页面内识别授权弹窗 → CDP 真实鼠标事件点允许」（相当于 WorkDaddy 的 autoApprove 思路）；运行检测：页面出现「停止生成/停止回答/停止任务/Stop」等按钮，或外挂自动化任务在跑 |
| **账号** | 备份当前登录态（cookie + localStorage/sessionStorage）、一键切换（恢复后页面重载）、**登录新账号时选择登录方式（假退出推荐 / 无痕登录，对齐 WorkDaddy）**、改名/备注/删除、AES-256-GCM + scrypt 加密导出/导入、本机今日用量统计 | 豆包无公开积分/签到/成长接口，所以不做积分页；账号 = 登录态快照 |
| **主题** | 接管主题；六种外观（跟随系统 / 浅色 / 深色 / 护眼绿 / 赛博紫 / 毛玻璃）；预设 / 图片 URL / 视频 URL 壁纸；关闭即恢复原生外观 | 通过注入 CSS 变量与背景层实现，不修改安装包 |
| **会话** | 从页面侧边栏同步会话列表；保存当前对话（消息记录）；在新对话中「接续」；助手消息旁「从此分叉」；筛选、删除 | 豆包会话在云端，无法直接改其数据库；迁移用「读取内容 → 新对话引用发送」实现 |
| **模型** | 模型清单管理（添加 / 主用 / 启停 / 复制 / 删除）；「从页面读取模型」；「测试」= 在页面模型选择器里匹配并切换 | 不调用官方模型 API；真实豆包的模型选择器 DOM 若不同需按「校准」调整 |
| **自动化** | 任务 CRUD、启用/停用、立即运行、停止、运行日志；触发（手动 / 间隔 / 每日 / 每周 / 每月 / 事件）；步骤（免打扰、发送消息、切换账号、备份账号、切主题、同步会话、休眠控制、等待、通知）；JSON / ZIP 导出；从 GitHub / Gitee / 公开 HTTP 仓库发现并导入（默认停用、同 ID 不覆盖） | 定时与事件触发需守护进程运行；涉及页面的步骤需客户端在线 |
| **电脑** | 阻止休眠 / 恢复允许休眠；任务全部结束后自动恢复；**关机增强版**：动作可选关机 / 重启 / 睡眠 / 休眠 / 锁屏，场景覆盖自动化任务全部结束、豆包页面任务/项目运行结束、无任务空闲 N 分钟、一次性定时、每日定时（定时到点仍有任务可等结束再执行，新任务/页面任务开始自动取消倒计时，倒计时可取消）；**豆包状态监测**：开启开关后定期检查豆包进程，关闭时自动以调试端口重新拉起（带状态、累计开启次数、立即检查按钮） | 休眠抑制：Windows `SetThreadExecutionState`、macOS `caffeinate`、Linux `systemd-inhibit`；电源动作：Windows `shutdown /s`·`/r`·`/h`·PowerShell `SetSuspendState('Suspend')`·`LockWorkStation`、macOS `osascript`/`pmset`、Linux `systemctl`/`loginctl`；测试用 `DD_POWER_DRY_RUN=1` 演练不真执行 |
| **关于** | 版本、数据目录、审计日志目录、运行环境、本地诊断开关、检查更新 | 检查更新真实联网拉取发布页 `version.json`（8 秒超时，失败回退提示）；发现新版本可「下载并校验」（https、≤300MB、SHA-256 与大小校验）并「解压到暂存区」（拒绝 `../` 等非法 ZIP 条目名，不覆盖运行目录、不静默安装）；审计 `update-verified / update-staged` |
| **设置** | 中文 / English 切换（面板主要标签与按钮）、面板外观（浅色 / 深色 / 跟随系统）、字号（小 / 标准 / 大）、密度（标准 / 紧凑）、经典九标签开关（兼容 v1.7 布局）、本地 API 地址、重新连接 | 外观与偏好保存在页面 `localStorage`，重载/升级后保留 |

> **多任务 / 多会话自动放行**：多个豆包窗口（多个页面 target）各自独立注入与轮询、各自自动放行；同一窗口内豆包只渲染当前激活会话的授权卡片，后台会话只显示「待确认」徽标。因此当前版本自动放行当前激活会话的授权卡片（同一页面多个候选每轮处理一个，逐轮全部放行），后台会话需切换到该会话后才自动放行；守护进程不会擅自切换会话，避免打断正在进行的操作。

> **豆包不在前台也能自动授权 / 自动续接**：当豆包窗口被 WorkBuddy 等其它程序遮挡、切到后台标签或最小化（页面 `document.visibilityState === "hidden"`）时，守护进程对该页面优先使用 **DOM 直点**（直接对「允许」/「继续生成」按钮派发点击事件，不依赖窗口焦点与屏幕坐标命中），随后仍保留 CDP 真实鼠标点击与 `Ctrl+Enter` 兜底；前台页面仍优先真实鼠标点击。审计 `auto-allow` / `auto-continue` 会记录 `background` 与 `method`（后台命中时为 `dom`）。因此多任务在后台运行时，授权弹窗与任务中断后的「继续生成」都能自动处理。

---

## 下载与文档

- **GitHub 仓库**：https://github.com/GitHub360A/dbflow
- **GitHub Releases（全部版本）**：https://github.com/GitHub360A/dbflow/releases
- **在线发布页**：链接与访问凭据仅保存在本机 `USER_PREFERENCES.md`（不随仓库公开、不在 GitHub 页面展示）；仓库内下载请使用上方 GitHub Releases
- **当前版本**：v2.5.2（`release/DBFlow-Portable-2.5.2.zip`，附 `.sig` 签名）
- **全部历史版本**：见 [`docs/RELEASES.md`](docs/RELEASES.md)（v1.0.0 ~ v2.5.2 安装包均保存在 `release/`，并上传到各版本 GitHub Release 附件）
- **WorkDaddy 功能逐项对照**：[`docs/WORKDADDY-COMPARISON.md`](docs/WORKDADDY-COMPARISON.md)（含 4 项 WorkBuddy 专属数据标为不适用及等价替代）
- **更新日志**：[`CHANGELOG.md`](CHANGELOG.md) · 单版本说明见 [`docs/releases/`](docs/releases/)
- **发布到 GitHub**：[`docs/GITHUB_PUBLISH.md`](docs/GITHUB_PUBLISH.md)（历史流程记录）· [`docs/GITHUB_CHANNEL_GUIDE.md`](docs/GITHUB_CHANNEL_GUIDE.md)（本机发布通道操作指南）
- **校验**：`release/SHA256SUMS` 与 Ed25519 签名（[`docs/RELEASE-SIGNING.md`](docs/RELEASE-SIGNING.md)，离线执行 `node scripts/verify-release.js`）
- **开源许可**：[MIT License](LICENSE)

## 环境要求

- **Node.js 22+**（使用内置 `WebSocket` + `fetch`，零第三方依赖）
- **豆包桌面客户端**（Windows / macOS）
- 系统：Windows 10/11 或 macOS（或能跑 Chromium 的 Linux，用于开发/测试）

---

## 快速开始

```bash
# 1) 先安装并登录豆包桌面客户端

# 2) 启动豆Flow（自动探测豆包路径 → 带调试端口拉起 → 启动守护进程与本地 API）
cd dbflow
node bin/dbflow.js start

# 装在其他目录时手动指定
node bin/dbflow.js start --app "D:\你的目录\Doubao.exe"
```

启动后终端会打印：
- `[注入] ✓ 已为页面装上豆Flow面板 → …`
- `[API] 本地接口已就绪 http://127.0.0.1:47832`
- 豆包右下角出现**机器人按钮**，点开即五组导航控制台（首页 / 运行 / 资产 / 自动化 / 系统；设置里可切回经典九标签）

Windows 可直接双击 `scripts/start-windows.bat`；macOS 用 `scripts/start-mac.command`。

> 若豆包已开着但没带调试端口：`start` 不再关闭豆包，改为只常驻本地服务（`serve`）；要启用调试端口与面板注入，请从桌面「豆包」快捷方式（可逆接入 `Launch-Doubao.vbs`）重开豆包，已在运行的任务不会被打断。

### 绿色版（Windows 便携包，对齐 WorkDaddy Portable）

成品在 `release/DBFlow-Portable-2.5.2.zip`（约 35.7 MB；历史版本 ZIP 全部保留），**普通权限解压即用、不装服务、不写注册表、不需要单独装 Node、没有任何管理员模式/UAC 提权**：

```
DBFlow-Portable-2.5.2.zip 解压后：
├── Start-DBFlow.cmd      双击启动（普通权限，调 DBFlowLauncher.exe）
├── Stop-DBFlow.cmd       停止守护进程（豆包保持运行，账号数据不删）
├── DBFlow.portable       便携标记
├── DBFlowLauncher.exe    Go 原生 GUI 启动器（无黑框，单实例，失败弹窗）
├── LICENSE                    MIT 开源许可证
└── scripts/
    ├── bin/ src/ package.json 豆Flow 本体
    └── runtime/node/node.exe  内置 Node.js 22 运行时（+ LICENSE）
```

- **启动流程**：双击 `Start-DBFlow.cmd` → 原生启动器检查内置 Node 与脚本 → 以隐藏窗口运行 `node scripts\bin\dbflow.js start` → 等本地 API 健康后退出（不驻留、无托盘）→ 豆包右下角出现机器人面板；若失败弹出对话框并附带日志尾部。
- **停止 / 删除（零残留）**：双击 `Stop-DBFlow.cmd`，通过本地 API `POST /api/shutdown` 优雅退出：先清理页面注入（面板、输入框增强条、快捷语菜单、分叉按钮、页面/主题样式、壁纸，清空定时器与监听器并删除 `window.__DBFLOW__`），再关闭 CDP 与本地 API 端口、恢复休眠状态、取消挂起关机倒计时并删除 `daemon.json`。停止后无后台进程、无端口占用，**解压目录可直接删除**（运行中因内置 node.exe 被占用无法删除）；重复执行停止安全。账号数据仍保留在 `%APPDATA%\DBFlow\`，如需彻底清除可手动删除该目录。
- **数据目录**：`%APPDATA%\DBFlow\`（与 WorkDaddy 便携版一致，账号/主题/自动化/日志不随换包或删包丢失）。
- **日志**：`%APPDATA%\DBFlow\logs\launcher.log`。
- **自己重新打包**（需 Go 1.21+、Python 3，首次会缓存并校验 Node 运行时）：

```bash
bash scripts/build-win-portable.sh
```

### 启动顺序（与 WorkDaddy 一致：只启动豆Flow即可）

豆Flow 负责「带起豆包」，不需要你先手动打开或退出豆包：

```
你双击 Start-DBFlow.cmd（或运行 start）
   │
   ├─ 豆包没开？──────────────→ 直接用 --remote-debugging-port=9222 拉起豆包
   └─ 豆包已开但没调试端口？→ 自动关闭旧实例（先温和/再强制）→ 带调试端口重启
   │
   └─ 调试端口就绪 → 守护进程 CDP 连入 → 注入右下角面板 → 本地 API 就绪
```

- 单实例问题：豆包是单实例客户端，已开着但没有调试端口时，再开一个也没用。所以豆Flow 会先退出旧进程再带端口重启（等价于 WorkDaddy 的 `quitWorkBuddy` + `relaunchWorkBuddy`）。
- 只有自动关闭失败（如豆包以管理员身份运行）时，启动器才弹窗提示你手动退出后点「重试」。
- 需要保留已开豆包、不自动重启时：命令行加 `--no-restart`（此时若端口没开会直接报错退出）。
- 停止用 `stop`，豆包客户端保持运行；再次 `start` 不会重复拉起。

> 权限说明：豆Flow 只以普通用户权限运行，不提供管理员模式、不提权、不触发 UAC。豆包调用 PowerShell 时若出现 Windows 系统 UAC 确认框，属于 Windows 安全桌面（任何程序都无法代点），本工具不处理该项。

#### 找不到豆包客户端（启动失败 exit status 1）

新版豆包主程序常在 `%LOCALAPPDATA%\Doubao\Application\app\Doubao.exe`（比旧版多一层 `app\`），也有人装在 D 盘。探测逻辑会依次查：运行中进程命令行 → 注册表卸载项 → 开始菜单/桌面快捷方式 → 常见路径（含各盘符）→ 目录浅层搜索。

若仍找不到，手动指定一次即可（绿色版无需命令行）：

1. 在解压目录的 `scripts` 文件夹里，把 `doubao-app.txt.example` 复制为 `doubao-app.txt`；
2. 用记事本打开，`Doubao.exe` 的完整路径贴一行进去，例如：
   ```
   C:\Users\admin\AppData\Local\Doubao\Application\app\Doubao.exe
   ```
3. 保存后重新双击 `Start-DBFlow.cmd`。

不知道路径：任务管理器 → 豆包进程 → 右键「打开文件所在的位置」，把地址栏路径连同 `Doubao.exe` 复制进去。命令行场景也可用 `start --app "<完整路径>"` 或环境变量 `DOUBAO_APP`。

### CLI

```bash
node bin/dbflow.js start              # 自动带起豆包（必要时先关旧实例）+ 守护进程
node bin/dbflow.js stop               # 优雅停止守护进程（豆包保持运行；重复执行安全）
node bin/dbflow.js attach             # 连接已带调试端口运行的豆包
node bin/dbflow.js status             # 看页面里的免打扰状态
node bin/dbflow.js set autoApprove on # 远程开关规则（master / all / 5 条规则）
node bin/dbflow.js doctor             # 环境体检（客户端 / 端口 / 本地 API）
```

远程/跨机场景：设置环境变量 `DBFLOW_CDP_HOST=<主机IP>`（守护进程去连该主机的调试端口）与 `DBFLOW_API_BASE=http://<外挂机IP>:47832`（注入给页面的本地 API 地址）。

### 本地数据与 API

- 数据目录（可用 `DBFLOW_HOME` 覆盖）：
  - Windows：`%APPDATA%\DBFlow\`
  - macOS：`~/Library/Application Support/DBFlow/`
  - Linux：`~/.dbflow/`
  - `db.json` 设置 / 模型 / 会话 / 自动化 / 短语 / 暂存 / 主题
  - `accounts/*.json` 账号登录态快照（0600）
  - `audit/no-disturb.jsonl` 审计日志（自动放行 / 自动续接 / 账号切换 / 会话分叉 / UAC 待确认与解除 / 更新校验与暂存；v1.8.2 起不再产生 panic-pause / panic-resume）
  - `updates/` 更新下载缓存（`last-update.json`）与暂存解压目录（`staged-<版本>/`、`staged.json`）
  - `token.txt` 本地 API 令牌（0600）
  - `daemon.json` 当前守护进程 PID / API 端口（`stop` 与绿色版启动器用它探测）
- 本地 HTTP API：`http://127.0.0.1:47832`，除 `/api/health` 外都要求请求头 `X-DD-Token`（值在 `token.txt`）。
  主要接口：`GET /api/state`、`GET /api/audit?limit&type`、`GET /api/calibrate`；`POST /api/config|enhance|theme|phrases|staged|accounts|accounts/export|accounts/import|sessions|models|automations|power|about|uac|update|events`。

---

## 测试

### 1) 本机端到端（模拟豆包客户端）：230 项

```bash
node test/run-mock-test.js
```

用本机 Chromium 打开 `test/mock-doubao.html`（模拟客户端）与 `test/mock-real-doubao.html`（按真实豆包 v2.40.x 探测结果复刻的 DOM：`data-testid` 输入区、ProseMirror、Radix 下拉、`conversation-list-v2-item`、`chat_input_local_break_button`、内联终端卡片），拉起完整守护进程（CDP 注入 + 本地 API + 自动化引擎），逐项验证：

1. 增强自动开启：默认待命（不开）→ 任务/项目开始运行自动全开 → 弹窗自动放行 → 结束自动还原 → 手动全开可行且任务结束保持 → 手动关总开关 → 单规则识别 → autoApprove 兜底 →「确定」按钮 / Shadow DOM 弹窗识别
2. 面板五组导航与首页状态台（首页 4 张状态卡、头部胶囊、344px 无横滚；资产组子标签）＋ 外观与交互（浅色 Token、经典九标签回退、Esc 关闭）
3. 主题接管：深色 + 极光壁纸 CSS 生效 / 关闭恢复
4. 暂存提示词：入队 → 面板发送 → 队列清空；输入框旁「暂存 / 快捷语」按钮
5. 异常中断自动续接：检测「继续生成」→ 自动点击 → 续接成功
6. 模型：从页面读取 → 精确匹配切换 → 设为主用
7. 会话：同步侧边栏 3 条 → 保存当前对话 → 新对话接续 → 分叉按钮创建分支
8. 账号：备份「工作号 / 私人号」→ 切换后重载还原登录态 → 加密导出（AES-256-GCM）→ 错密码被拒 → 正确密码导入 2 个 →「选择登录方式」对话框（假退出/无痕）+ login API
9. 自动化：保存/运行/日志、JSON+ZIP 导出、同 ID 导入跳过、仓库发现导入、interval 到点自动触发
10. 电脑：阻止休眠 / 恢复；语言切 English；关于页；检查更新（本地更新源检测到新版本并渲染下载入口）；审计日志四类记录
11. 面板缩放：调整到 560x520 并持久化到 localStorage
12. 自动关机：电脑页开关/延迟渲染 → 手动倒计时/取消 → 任务完成后自动进入倒计时 → 关闭开关取消 → 0 秒延迟演练触发（dry-run）
12b. 关机增强版：电脑页动作/场景控件渲染 → 5 种动作命令映射 → 新字段保存 → 空闲超时 / 一次性定时 / 每日定时 / waitForIdle 延后 / 新任务取消 / 页面任务结束边沿 / 多动作演练触发与来源记录
13. **真实豆包 DOM 校准回归**：桌面端授权卡片（内联「终端」卡片无 dialog role、按钮带「允许一次 Ctrl+Enter」、被遮挡时 DOM 直点兜底、仅快捷键时 Ctrl+Enter 兜底、全部点不动时记录 `auto-allow-failed` 并告警）＋ 真实 DOM 选择器回归（重新注入、会话列表 `data-conversation-id` 与干净标题、`data-message-role` 对话读取、`[data-testid=chat_input_input]` ProseMirror 写入/清空、`chat_input_send_button` 异步发送、`chat_input_local_break_button` 运行信号自动全开/还原、Radix 模型下拉展开扫描与切换、授权模式菜单不误判、真实形态内联终端卡片自动允许、注入运行中切换模式保持且不改写豆包原生 localStorage、真实「新对话 Ctrl Shift K」识别发送、同版本热注入幂等、旧版带/不带 `teardown()` 的清理与自动刷新升级）
14. **豆包状态检查与自动开启（6 项）**：开关 API 与状态展示 → 电脑页状态与「立即检查豆包状态」按钮 → 豆包守护连续 2 次关闭才拉起（带 `--remote-debugging-port` 参数 + 审计）→ 检测间隔节流 / 冷却期不重复拉起 / 运行恢复复位 → 开关关闭不拉起 / 找不到路径与启动异常记录失败 → **默认检测优先探测调试端口**（模拟调试端口可达即判定运行中，不依赖 `tasklist`）
15. **后台（非前台）自动授权与自动续接（2 项）**：模拟豆包页切到后台标签（`visibilityState=hidden`）→ 授权弹窗仍被自动放行（审计 `background=true`、`method=dom`）→ 任务中断「继续生成」仍被自动续接（审计 `background=true`、`method=dom`）
16. **安全与健壮性回归（8 项）**：CORS 仅放行本地/豆包来源 + 错误令牌 401 → 自动化导入拒绝恶意 trigger/非法 id → 旧数据恶意 trigger 渲染被转义不执行脚本 → 发现任务拒绝非本机 http 与跳过 >1MB 响应 → ZIP 拒绝路径穿越条目名 → 豆包守护默认启动器 spawn error 被记录不崩溃 → 非 https 下载链接被过滤 → 过去的一次性定时返回 400 且不覆盖已有设置
17. **v1.8 控制台（14 项）**：首页 4 张状态卡与 `/api/state` 一致 → 审计中心列表 / 类型筛选 / 导出 → 黑名单拦截弹窗且可移除恢复 → UAC 检测（`uac-pending` 审计、取消关机倒计时、自动放行不中断且 UAC 状态保持、不安排任务结束关机、首页/胶囊/徽标提示、降级保留状态）→ 紧急暂停移除校验（无按钮 / 无 paused 字段 / 接口 4xx）→ 校准中心 12 项逐项命中与改版标红 → 更新下载校验（非法 SHA / 大小 / SHA 不匹配返回 400）与暂存（ZIP 路径穿越拒绝、合法包解压到 `updates/staged-<版本>`）
18. **优雅退出清理（1 项）**：退出前页面有注入宿主 → 优雅停止后页面无宿主/页面样式/主题/壁纸/快捷语/分叉按钮与 `window.__DBFLOW__`，`daemon.json` 删除、本地 API 端口关闭
19. **v1.9.4 多会话待确认队列 / 会话搜索与导出 / 页面停更自愈（9 项）**：会话打标签 / 收藏 / 多词搜索 / 片段与命中数 / 单条与批量 Markdown 导出 → 会话页搜索与 chips 筛选、收藏与标签编辑 → 两条待确认会话进入队列与 /api/state → 首页队列卡片「前往」跳转 → 自动切换默认关闭不切、忙碌暂缓写审计、解除后按等待秒数自动切且限频 → 同会话冷却不重复切 → 页面停更自愈策略与配置接口渲染
20. **v1.9.5 账号登录态健康检查 + 切换前自动快照（7 项）**：主界面探测 ok/composer-visible → 登录失效弹窗 → /api/accounts health 与 state.accountHealth → login-expired 审计/日志/首页「账号健康」卡/账号页标签与「立即检查」→ 移除弹窗后恢复写 login-restored → 401 迹象与无输入框判定 → 登录表单判定 → 切换账号前自动快照写 account-auto-snapshot 审计与日志
21. **v1.9.6 运行态检测加固 + 自动追问分诊（5 项）**：停止按钮隐藏时按侧边栏 loading 指示器识别运行中并上报守护进程 → 「已处理 X 分 Y 秒」计时递增兜底 → 完整答复不再自动追问（只记跳过日志）→ 反问用户不再追问 → 明显半截仍自动追问且审计 reason=cut
22. **v1.9.7 通知中心与免打扰时段（15 项）**：`/api/state` 默认通知配置与 notifications 状态 → 配置更新持久化、非法 HH:MM 与未知操作 400 且不改动已保存配置 → 页面通知可用时弹桌面并记入面板与日志 → 页面通知不可用时降级面板 → 免打扰时段普通通知不弹桌面、紧急通知穿透 → 事件开关与总开关关闭不记录 → 首页通知中心卡片 / 悬浮球未读角标 / 顶部未读提示条 → 设置页通知与免打扰时段渲染 → 单条已读 → 桌面通知开关切换 → 修改保存免打扰时段 → 界面发送测试通知 → 全部已读后角标与提示条消失 → 清空通知 → 自动化 notify 步骤走统一通知中心
23. **v1.9.8 输入辅助（8 项）**：短语分组持久化与旧数据补齐 → 界面分组 chips + 搜索 + 导入导出 + 变量提示齐全 → 点分组 chip 过滤 → 变量渲染 API（已知替换 / 未知保留）→ 导出 dbflow-phrases/v1 且不含内部 id → 导入去重与分组追加 → 界面暂存排序下拉切换 → 界面暂存搜索回车过滤
24. **v1.9.9 模型标签与主备降级（7 项）**：add 带标签与备用序号持久化 → 设备用序号唯一交换且取消主用 → 降级检查 API 返回决策链与说明 → 界面标签 chips + 设备用 + 降级检查 + 标签输入 + 备用标识齐全 → 界面降级检查结果面板 → 界面点标签 chip 过滤 → 界面模型条目标签内联编辑保存后持久化
25. **v1.10.0 停更自愈防误触发信号 + 事件驱动页面增强（4 项）**：空闲时 `liveTicking=false currentBusy=false` → 侧边栏 loading 属于别的会话时 `running=true` 但 `currentBusy=false`（不重载当前页）→ 当前会话「已处理 X 分 Y 秒」递增时 `liveTicking=true currentBusy=true`（长任务静默段不重载）→ 输入框增强条被移除后经 MutationObserver 去抖迅速恢复（不等 2000ms 兜底心跳）；优雅退出新增「收到停止请求」日志断言
26. **v1.10.0 悬浮球可拖动（4 项）**：拖动到页面中部后球停在目标处并写入 localStorage → 拖动后打开面板完整在视口内且球不跳动 → 拖到左上角面板自动改 `fixed` 定位避让并夹紧在视口内 → 还原位置后清除记忆回到右下角 18px
27. **v1.10.1 小时级计时识别（1 项）**：「已处理 1 小时 2 分 3 秒 → 1 小时 2 分 4 秒」计时递增时 `liveTicking=true / currentBusy=true / running=true`（超 1 小时长任务不再被误判停更重载），仅计时变化时进展指纹不变、内容变化时指纹改变

### 1b) 分版本针对性测试（发布前逐项跑）

```bash
node test/test-v220.js              # v2.2.0 主题增强：强调色归一化/对比前景、本地壁纸元信息与载荷、面板/页面分离、注入构建（6 项行为级）
node test/test-v230.js              # v2.3.0 完整双语与无障碍复审：双语静态审计/AA 对比度/ARIA/键盘焦点/可叠加 toast（9 项行为级）
node test/test-v252.js              # v2.5.2 单次 CDP 往返合并轮询 + 长空闲退避（4 组）
node test/test-v251.js              # v2.5.1 跨会话巡检切回判定 + 创作页适配 skipped 降噪（20 项断言）
node test/test-v250.js              # v2.5.0 守护空闲 CPU 优化：账号/审计 stat 缓存 + UAC 分级退避（18 项断言）
node test/test-v240.js              # v2.4.0 官方任务模板库校验清单：精选 JSON/白名单/远程代码拒绝/变量与默认停用（12 项行为级）
node scripts/check-templates.js --print  # 官方模板库 12 项校验清单与 SHA-256 离线复检
node test/test-v210.js              # v2.1.0 API v2 错误码/限流/OpenAPI/SSE/回环 Webhook + Ed25519 签名验签（7 项行为级）
node test/test-v200.js              # v2.0.0 隐私清单 / 导出 ZIP / 二次确认清除 / 令牌轮换 / 审计 5MB×3（7 项行为级）
node test/test-v11018.js            # v1.10.18 结束滞回 / 观察窗救回放行 / 长卡片识别 / 漏检去静默（7 项行为级）
node test/test-v11017.js            # v1.10.17 无 <a> 会话容器兜底接线 / 外层启动器回退日志与审计（5 项）
node test/test-v11016.js            # v1.10.16 账号身份可读化 / 默认命名 / 幂等迁移 / 面板接线（5 项）
node test/test-v11015.js            # v1.10.15 守护内存采样 / 节流 / 轮转 / 汇总（4 项）
node test/test-v11014.js            # v1.10.14 冷启动适配自检静默等待、长期空白/真实缺失仍通知（4 项）
node test/test-v11013.js            # v1.10.13 inject 源码拆分与构建：分片拼接、buildInjectScript 输出不变、篡改检出、版本脚本接线（4 项）
node test/test-v11012.js            # v1.10.12 守护单实例锁 + 看门狗恢复走 serve + 启动器冷启动等待与日志单写（3 项）
node test/test-v11011.js            # v1.10.11 豆包升级自动适配自检 + 掉线重连复检版本 + 空对话不误判 + 进展指纹剔除分叉按钮（7 项）
node test/test-v11010.js            # v1.10.10 外层启动器优先 + 适配自检空白/未响应页降噪（3 项）
node test/test-v1106.js            # v1.10.6 启动项 VBS 语法与 cscript 编译校验（3 项）
node test/test-v1105.js            # v1.10.5 本地服务解耦：serve 入口 / 自动恢复不强关豆包 / 用户会话级循环看护 / 可逆快捷方式（6 项）
node test/test-v1104.js            # v1.10.4 双向启动：版本一致 / Go 伴随模式 / 只读进程枚举红线 / 用户级自启脚本与打包 / 既有双向链路回归 / 备份目录约定（6 项）
node test/test-v1103.js            # v1.10.3 进程保活：版本一致 / 子进程环境清洗 / cli 与 watchdog 两处 spawn 清洗 / 看门狗与常驻监督协同和节流 / Go 常驻监督与正常停止通知 / 运行时改名与打包一致（6 项）
node test/test-v110.js             # v1.10.0/v1.10.1 版本单一来源 / 停更自愈防误触发 / 自适应轮询 / 事件驱动增强 / 悬浮球拖动 / 小时级计时识别 / 看门狗 / 守护不掉线加固 / 关闭日志（9 项）
node test/drill-upgrade.js         # 暂存升级全链路演练（隔离 HOME/端口：1.10.1 检查更新 → 下载校验 SHA/大小 → 暂存解压 → 从 staged 目录运行 1.10.2 → 数据保留）
node test/test-v199.js             # v1.9.9 模型标签与主备降级（18 项，含 v1.9.10 降级措辞与内置变量）
node test/test-v198.js             # v1.9.8 输入辅助：短语分组/搜索/变量/导入导出 + 暂存排序/搜索（11 项）
node test/test-v197.js             # v1.9.7 通知中心与免打扰时段（13 项）
node test/test-v196.js             # v1.9.6 自动追问分诊（7 项）
node test/test-v195.js             # v1.9.5 账号登录态健康检查 / 切换前自动快照 / 导出格式版本（6 项）
node test/test-v194.js             # v1.9.4 多会话待确认队列 / 会话搜索与导出 / 页面停更自愈（13 项）
node test/test-v193.js             # v1.9.3 命名回归：命名/入口/版本/健康字段/旧数据只读迁移/可发布内容零旧称（5 项）
node test/test-v192.js             # v1.9.2 自动化 2.0 引擎（11 项）
node test/test-v191.js             # v1.9.1 可靠性加固（6 项）
node test/test-v19.js              # v1.9.0 首页/审计/关机提醒（7 项）
node test/test-guard-selfheal.js   # 豆包状态守护自愈（5 项）
```

### 2) 容器化「双机」端到端：8 项

```bash
bash test/run-docker-vm-test.sh
```

沙箱里没有 `/dev/kvm`，跑不了带硬件加速的 Windows 虚拟机，也无法在沙箱里安装需要手机号登录的豆包客户端。所以用 **两个隔离容器模拟两台机器**（Docker 用户网络，独立文件系统与网络命名空间）：

- `dd-client`：只跑 Chromium，打开模拟豆包页面（客户机）
- `dd-daemon`：跑守护进程 + 本地 API + 自动化引擎（外挂机）

验证内容：跨容器 CDP 注入（外挂机 → 客户机调试端口）→ 五组导航面板 → 免打扰自动点允许（真实鼠标事件）→ 主题跨机下发 → 账号快照/切换/重载重注入 → 自动化跨机发消息 → 审计落盘。首次运行需构建 `Dockerfile.test`（Node 22 + Chromium，约 2~3 分钟）。

### 3) 在真实豆包上验证（本机实测记录：2026-12-19，豆包 v2.40.20 / Chromium 147）

```bash
node bin/dbflow.js attach --port 9223   # 或 start 自动带起
node bin/dbflow.js doctor
```

真机实测结果（Windows，真实豆包已登录、带 `--remote-debugging-port=9223`）：

| 场景 | 结果 | 说明 |
|---|---|---|
| 注入两个页面（`doubao://doubao-background` + 对话页），五组导航面板 API 可用 | ✅ 已实测 | 日志 `[注入] ✓`，`window.__DBFLOW__.ping() === 'pong'` |
| 会话列表读取 `listConversations()` | ✅ 已实测 | 读到 12 条，`[data-testid="conversation-list-v2-item"][data-conversation-id]`，标题干净 |
| 对话内容读取 `getTranscript()` | ✅ 已实测 | 当前会话读到 6 条 user/assistant 消息 |
| 输入框写入 / 读取 / 清空（ProseMirror） | ✅ 已实测 | `setComposerText('校准草稿123')` → 读回一致；清空后发送按钮消失 |
| 发送按钮识别 | ✅ 已实测（未真发消息） | 写入草稿后 `[data-testid="chat_input_send_button"]` 由 0×0 disabled 变为 36×36 可点击；未点击发送（避免打扰账号），发送流程由模拟页回归覆盖 |
| 模型扫描 / 切换 / 还原 | ✅ 已实测 | 扫码出 20 个干净模型名（`自动`、`豆包 2.2 Turbo` …），切到 `豆包 2.2 Turbo` 成功，切回 `自动` 成功，菜单自动关闭 |
| 运行信号判断 `detectRunning()` | ✅ 已实测（空闲 false） / ⚠️ 真机运行中 true 未现场捕获 | 空闲会话 false；待确认会话曾观察到 `chat_input_local_break_button`（36×36）；`true → 自动全开 → 结束还原` 链路由模拟页回归与真机 18:47/19:04 自动放行审计佐证 |
| 真实内联终端卡片自动放行 | ✅ 已实测 | 审计日志 19:04:14 真实记录：`auto-allow` 规则 autoApprove、按钮「允许一次 Ctrl+Enter」、method=mouse（终端 adb 命令确认卡片） |
| 本地模式切换（注入运行中） | ✅ 已实测 | 对话 ↔ 工作本地电脑 ↔ 工作云电脑 DOM 合成点击切换成功，等待后保持；注入不改写豆包原生 localStorage |
| v1.8.6 修复空闲关机不生效（真机，2026-12-20） | ✅ 已实测 | 真机日志两次「已执行系统关机」但机器 1 天 12 小时未关机、无报错；定位为 `stdio:'ignore'` 吞掉退出码 + 关机命令不带 `/f` 被应用阻止 + 无事后校验。现带 `/f` 强制、捕获退出码与错误、90 秒自检后自动强制重试一次并写审计/日志/页面告警；`/api/health` 返回 1.8.6、`forceShutdown` 生效、双页面注入、审计 11 个筛选项、停止零残留、3 账号保留、重启保持运行（未主动触发真实关机以免打断会话） |
| v1.8.5 彻底解决授权没自动放行（真机，2026-12-20） | ✅ 已实测 | 升级后自动巡检并打开侧边栏「待确认」的「斐讯盒子T1备份与刷固件」会话、自动放行其中卡住的终端授权卡、随后切回原会话，审计写入 `chat-patrol` 与 `auto-allow`；`/api/health` 返回 1.8.5、双页面注入、待确认徽标消失、审计 10 个筛选项、`autoAllowMissed=0`；停止后 API 关闭、`daemon.json` 删除、账号数据保留，重启保持运行 |
| v1.8.4 超长卡片放行修复 + 现场待办不追问（真机，2026-12-20） | ✅ 已实测 | 全新解压启动 `/api/health` 返回 1.8.4，真实豆包双页面注入成功；真机页面内同步造 5136 字符授权卡片只读探测，候选与弹窗探测均正确识别（v1.8.3 会返回 null）；增强页「现场待办关键词」输入框与说明可见、审计筛选项 8 个含「现场待办」；停止后 API 关闭、`daemon.json` 删除、账号数据保留，重启保持运行 |
| v1.8.3 任务停下自动追问继续（真机，2026-12-20） | ✅ 已实测 | 全新解压启动 `/api/health` 返回 1.8.3，真实豆包双页面注入成功；增强页可见追问开关与「自动追问继续 · 设置」，`/api/state` 返回 `resume` 配置，审计筛选项 7 个；停止后 API 关闭、`daemon.json` 删除、账号数据保留，重启保持运行 |
| v1.8.2 移除紧急暂停（真机，2026-12-20） | ✅ 已实测 | 全新解压启动 `/api/health` 返回 1.8.2，两个真实页面注入成功；面板头部只剩 `✕`、首页快捷操作无「紧急暂停」、增强页保留「任务/项目运行时自动开启」与「免打扰模式」总开关、页面无「紧急暂停」字样；`getState()` 无 `paused`，`/api/state` 的 `runtime` 无 `paused`，`POST /api/emergency-pause` 返回 4xx；审计筛选项 6 个、128 条真实审计正常展示；旧 `db.json` 的 `config.emergencyPaused` 已清理；`Stop-DBFlow.cmd` 停止后 API 关闭、`daemon.json` 删除、账号数据保留 |
| v1.8.1 UAC 修复（真机，2026-12-20） | ✅ 已实测 | 全新解压启动 `/api/health` 返回 1.8.1，两个真实页面注入成功；无 UAC 时 `uac.pending=false`、`lastError=""`（修复无 UAC 时每 5 秒回退命令行检测误报不可用）；`Stop-DBFlow.cmd` 停止后 API 关闭、`daemon.json` 删除、账号数据保留。「UAC 待确认期间照常自动放行 / 续接」由本地 mock 测试覆盖（真机 UAC 窗口在升级前已由用户手动关闭，未在真机复现该场景） |
| v1.8 控制台（真机，2026-12-20） | ✅ 已实测 | 全新解压启动后 `/api/health` 返回 1.8.0，两个真实页面注入成功；`getPanel()` 返回 5 组导航与 4 张首页卡（auto/manual/guard/automation）；真实审计数据（123 条）在审计中心筛选展示；校准中心对话页 11/12 命中（`sendButton` 未命中，当前会话未处于输入态）、后台页 5/12 正常；紧急暂停暂停/恢复与 `panic-pause / panic-resume` 审计落盘；真实悬置的 `consent.exe` 被检测并写入 `uac-pending`，首页提示条 / 头部胶囊 / 悬浮球徽标提示正常；`Stop-DBFlow.cmd` 停止后 API 关闭、`daemon.json` 删除、账号数据保留。UAC 检测在机器高负载/受限环境下偶报「检测暂时不可用」，此时保留上次待确认状态并标记 `uac.lastError`。线上更新源未做真机下载（由本地 mock 更新源端到端覆盖） |
| 完整 10 项端到端（真机） | ⚠️ 部分未实测 | 见上表；授权弹窗拒绝分支、账号切换、主题接管、自动化运行、自动关机等未在真实账号上做破坏性实测，标注「未实测」，均有模拟页端到端覆盖 |

> 未实测项绝不虚报：真实账号上的账号切换/退出、自动关机、检查更新下载等未执行，以上表标注为准。

---

## 校准（真实豆包 v2.40.20 已校准，2026-12-19）

以下选择器/文案均来自真实豆包（Windows 版 2.40.20，Chromium 147）经 CDP `Runtime.evaluate` + `diagnose()` 实测，并已同步进 `src/inject.js` 与 `test/mock-real-doubao.html`、补充第 13 组回归测试：

| 页面元素 | 真实 DOM / 文案 | 代码处理 |
|---|---|---|
| 输入区容器 | `[data-testid="chat_input"]`（内含 `[data-testid="chat_input_input"]`，ProseMirror 为 `div.tiptap.ProseMirror[contenteditable="true"]`） | `findComposer()` 优先该选择器；`setComposerText/clearComposer` 实测可用 |
| 发送按钮 | `[data-testid="chat_input_send_button"]`（`aria-label="发送"`；空输入 0×0 disabled，输入后异步变 36×36 可点） | `findSendButton()` 优先并跳过 disabled；`sendMessage()` 轮询等待 ≤1.2s，超时回退 Enter |
| 运行中信号 | `[data-testid="chat_input_local_break_button"]`（36×36 svg 停止按钮，无文字；空闲不存在） | 纳入 `detectRunning()` 的 marks 选择器 |
| 会话列表 | `[data-testid="conversation-list-v2-item"][data-conversation-id]`，标题区有 `aria-hidden="true"` / `visibility:hidden` 的重复副本 span，条目可能带「待确认」徽标 | `listConversations()` 取 `innerText` 首行并去掉尾部徽标，兜底取可见叶子 span |
| 对话消息 | `[data-testid="send_message"]` / `[data-testid="receive_message"]` 均带 `data-message-role="user|assistant"` | `getTranscript()` 沿用 `[data-message-role]`，真机读到 6 条 |
| 模型选择器 | 触发按钮 `[data-testid="chat_input_action_model"]`（当前简称「自动」）；菜单 `[role="menu"]` 内 `[role="menuitem"][data-slot="dropdown-menu-item"]`，需 `pointerdown` 才展开；名字在 `div.w-max.whitespace-nowrap`，右侧 span 是「限时优惠 0.05x / 1214 更新 0.01x」徽标；末项 `[data-slot="dropdown-menu-sub-trigger"]`（「推理强度 自动」）是二级菜单入口；`data-model-selected="true"` 标当前模型 | `realPointerClick()` + `visibleModelMenuItems()` + `modelMenuItemName()`；`scanModels()` 临时展开读取后关闭（20 个模型）；`switchModel()` 异步匹配切换 / already |
| 授权模式菜单 | 本地电脑模式输入区 `button[aria-label="按需确认"]`（或 始终询问/全部允许），下拉含「全部允许」「始终询问」「按需确认」 | `dialogContext()` 对 `role=menu/listbox/menubar` 内按钮直接返回 null，避免把菜单项误当授权弹窗自动点 |
| 模式按钮 | `[data-testid="chat_input_action_mode"]` 文本为「对话 / 本地电脑 / 云电脑」 | 只读用于 `diagnose().localMode` |
| 豆包原生存储（只读） | `mode_select_value`、`doubao-authorization-mode`、`client_cloud_config` | 外挂只读不改；回归测试断言三个 key 不变、除 `dbflow_*` 外不写 `doubao*` key |
| 授权按钮文案 | 内联终端卡片按钮「允许一次 Ctrl+Enter」「拒绝 esc」（无 dialog role、CSS Modules 哈希类名） | 已有 `stripShortcutHint` + 内联卡片上下文识别；真机 19:04:14 实测自动放行成功（method=mouse） |
| 其他 | 弹窗在 Shadow DOM 内、按钮为纯图标（aria-label=发送/更多/按需确认） | `collectClickables()` 穿透 shadow root；`labelOf()` 取 innerText/aria-label |

### 「本地模式不可用」排查结论（§5.2）

- **注入隔离实测**：注入运行中，通过真实 DOM 合成事件切换「对话 ↔ 工作 本地电脑 ↔ 工作 云电脑」均成功且等待多轮 tick 后保持；`git diff v1.3.0..v1.6.2` 的 `src/inject.js` 变更只有识别/点击逻辑，没有拦截键盘/指针事件、没有改写豆包 localStorage、没有新增全局监听。回归测试第 13h 项固定验证：切换生效并保持、豆包原生三个存储 key 不变。
- **豆包自身日志证据**：`%LOCALAPPDATA%\Doubao\User Data\sdk_storage\log\saman_frontend_*.log` 在 2026-12-19 12:02:58 / 12:02:59 记录 `actionbar_brief_list_error`（ApiError httpStatus=OK code=710010202 message=系统错误，cid=38459560120780034，该会话侧栏为「待确认」），随即 `actionbar_menu_item_empty_clear` 原因「刷新结果缺少模式选单数据，已清空本地模式配置」，之后 `actionbar_persistent_cache_fallback` restoredModeSelectData:true；此前 12:01:47 还有 `actionbar_brief_list_client_loader_error`（Axios 超时 10000ms）与 `actionbar_mode_select_fallback`。即：**豆包的模式选单来自服务端 actionbar_brief_list 接口，该接口报错/超时且当前会话处于待确认时，豆包前端自己清空了本地模式配置**，不是外挂拦截导致。
- **处理**：
  1. 不越界改豆包存储/网络（遵守约束），新增只读诊断 `diagnose().localMode`（`hasModeButton / modeLabel / modeSelectValue / pendingConfirmChats / likelyClearedByDoubao / note`），可在控制台或面板诊断查看当前是否处于待确认/模式按钮缺失状态；
  2. 真机校准后 `detectRunning()` 能识别 `chat_input_local_break_button`、自动放行内联终端卡片（真机已实测 19:04:14 自动点掉终端确认卡），避免待确认卡片长期滞留触发接口异常；
  3. 若仍遇到无法切换：先处理当前会话的待确认卡片（点允许/拒绝）或新建会话后再切换；若 `diagnose().localMode.likelyClearedByDoubao` 为 true 或豆包日志再次出现 `actionbar_brief_list_error`，属豆包服务端/账号会话状态问题，需重开豆包或等接口恢复。

---

## 与 WorkDaddy 的差异与限制（如实说明）

1. **免打扰层面**：WorkDaddy 前 4 个开关直接改写 WorkBuddy `settings.json` 的 sandbox 域；豆包没有该通道，豆Flow 全部走页面层自动点「允许」。
2. **账号体系**：豆包没有 WorkBuddy 的积分 / 签到 / 成长计划 / 活跃天数接口，对应页面换成「登录态快照 + 本机用量统计」；没有「免退出 OAuth 登录新账号」。
3. **会话**：豆包会话是云端数据，无法像 WorkDaddy 那样跨账号同步本地会话数据库；这里做的是页面列表同步 + 内容保存 + 新对话引用接续 + 分支。
4. **模型**：豆包模型由官方页面提供，没有第三方模型与连通性测试 API，这里做的是模型清单 + 页面选择器匹配切换。
5. **自动化内「让 AI 创建任务」**：未接（需要模型生成协议），保留手动表单与仓库发现导入。
6. **真机实测范围**：2026-12-19 已在真实豆包 v2.40.20 上完成 DOM 校准与只读/可还原功能实测（见上「在真实豆包上验证」），并实测到真实内联终端卡片自动放行；真实账号上的账号切换、自动关机、发送真实消息等破坏性/打扰性场景未实测（标注「未实测」），由模拟页端到端覆盖。真实豆包后续版本若改 DOM，请按「校准」表更新选择器。
7. **自动更新**：做到检查更新（真实联网读取发布页 `version.json`，8 秒超时，失败明确告警）、下载并校验（https、≤300MB、SHA-256 与大小）、解压到 `updates/staged-<版本>` 暂存区；**不做**自动替换正在运行的目录或静默安装，切换版本仍需手动解压新包。
8. **绿色版范围**：按 WorkDaddy Portable 的结构做了 **Windows 普通权限** 免安装 ZIP（原生 GUI 启动器 + 内置 Node 22 + Start/Stop）；不提供任何管理员模式 / UAC 提权逻辑；WorkDaddy 的 `Setup.exe` 安装包、macOS DMG、Linux DEB、多个发行版本支持与安装器自动更新未做。

---

## 安全与风险提示

- 自动允许有风险：请只在信任的任务/环境中开启，尤其是 `autoApprove` 兜底。
- 连接 CDP 时**不要**加 `--remote-allow-origins=*`：本项目用 Node 内置 WebSocket，不带 Origin 头。
- 本地 API 仅监听回环（跨机场景可显式设 `DBFLOW_API_HOST=0.0.0.0`，此时请确保网络可信，并依赖 `X-DD-Token` 鉴权）。
- 账号导出文件含可用登录态，已用你输入的密码 + 随机 salt + AES-256-GCM 加密；密码与文件请分开保管。
- 审计与数据只写本机数据目录（Windows 为 `%APPDATA%\DBFlow\`），不联网上传。

---

## 目录结构

```
dbflow/
├── bin/dbflow.js         CLI 入口
├── src/
│   ├── cli.js                  命令解析：start / stop / attach / status / set / doctor
│   ├── discover.js             探测豆包可执行文件路径（Windows / macOS）
│   ├── cdp.js                  零依赖 CDP 客户端（Node 22 内置 WebSocket / fetch）
│   ├── daemon.js               守护进程：注入、免打扰点击、自动续接、UAC 检测提醒、页面 RPC、账号/会话/主题
│   ├── inject.js               页面侧运行时（构建产物）：由 src/renderer/*.js 分片 + src/inject.template.js 拼接生成，勿直接修改
│   ├── inject.template.js      inject 外壳模板（文档注释 / 外层 VERSION / 占位行 / buildInjectScript / 导出）
│   ├── renderer/               页面运行时源码分片（10 个，按文件名排序无依赖拼接为 pageSide 函数体）
│   │   ├── 00-core.js / 01-dom.js / 02-auth.js / 03-auto.js / 04-resume.js
│   │   └── 05-enhance.js / 06-panel.js / 07-render.js / 08-events.js / 09-api.js
│   ├── server.js               本地 HTTP API（127.0.0.1:47832，X-DD-Token）
│   ├── api-v2.js               本地 API v2 纯逻辑（统一错误码 / 限流 / OpenAPI / SSE 帧 / 回环 Webhook）
│   ├── privacy.js              隐私与权限中心（清单 / ZIP 导出 / 分类清除 / 令牌轮换 / 审计轮转）
│   ├── release-verify.js       发布物 SHA256SUMS + Ed25519 验签
│   ├── automation.js           自动化引擎（触发 / 步骤 / 日志 / 发现 / 导入导出）
│   ├── theme.js                主题 CSS 生成（6 外观 + 壁纸 + 强调色调色板 + 本地壁纸元信息归一化）
│   ├── power.js                休眠控制 + 关机增强版动作命令（Win / macOS / Linux）
│   ├── guard.js                豆包状态守护：进程关闭检测 + 自动带调试端口拉起
│   ├── security.js             账号导出加密（AES-256-GCM + scrypt）
│   ├── store.js                本机数据存储（Windows %APPDATA%\DBFlow，macOS Application Support）
│   └── zip.js                  极简 ZIP 打包（任务导出）
├── test/
│   ├── mock-doubao.html        模拟豆包客户端页面（侧边栏 / 对话 / 输入框 / 模型菜单 / 授权弹窗 / 中断续接）
│   ├── mock-real-doubao.html   真实豆包 v2.40.x DOM 结构模拟（data-testid / ProseMirror / Radix 菜单 / break 按钮 / 内联卡片）
│   ├── run-mock-test.js        本机全功能端到端（230 项，含真实 DOM 校准回归、关机增强版、豆包状态守护、后台自动授权/续接、v1.8 控制台/审计/黑名单/UAC/校准/更新、隐私中心、API v2、主题增强、退出清理、自动化 2.0 与安全回归）
│   ├── test-v11011.js          豆包升级自动适配自检 / 掉线重连复检 / 空对话不误判 / 进展指纹剔除分叉按钮
│   ├── test-v11010.js          外层启动器优先 / 适配自检空白页降噪
│   ├── test-v1106.js          启动项 VBS 语法与编译校验
│   ├── test-v1105.js          本地服务解耦 / 用户会话级循环看护
│   ├── test-v1104.js          双向启动 / 伴随常驻 / 用户级自启 / 备份目录约定
│   ├── test-v1103.js          常驻监督 / 内置运行时独立进程名 / 子进程环境清洗 / 看门狗协同与节流
│   ├── test-v110.js            版本单一来源 / 停更自愈防误触发 / 自适应轮询 / 事件驱动增强 / 悬浮球拖动与位置记忆 / 小时级计时识别 / 看门狗与守护不掉线加固回归
│   ├── drill-upgrade.js        暂存升级全链路演练（隔离环境从历史发布包升级到新目录并校验数据保留）
│   ├── test-v199.js            模型标签与主备降级（标签/备用顺序/降级检查）回归
│   ├── test-v198.js            输入辅助（短语分组/搜索/变量/导入导出 + 暂存排序/搜索）回归
│   ├── test-v197.js            通知中心与免打扰时段回归
│   ├── test-v196.js            自动追问「继续执行」分诊回归
│   ├── test-v195.js            账号登录态健康检查 / 切换前自动快照 / 导出格式版本回归
│   ├── test-v194.js            多会话待确认队列 / 会话搜索与导出 / 页面停更自愈回归
│   ├── test-v193.js            命名回归（命名 / 版本 / 健康字段 / 旧数据只读迁移 / 零旧称）
│   ├── test-v192.js            自动化 2.0 引擎回归
│   ├── test-v191.js / test-v19.js / test-guard-selfheal.js   分版本回归
│   ├── docker-daemon.js        容器化双机测试 - 外挂机侧
│   ├── client-proxy.js         客户机容器：调试端口转发
│   ├── client-serve.js         客户机容器：本地模拟页服务
│   └── run-docker-vm-test.sh   容器化双机测试脚本（8 项）
├── Dockerfile.test             测试镜像（Node 22 + Chromium）
├── scripts/
│   ├── Start-DBFlow.cmd   绿色版启动入口（普通权限）
│   ├── Stop-DBFlow.cmd    绿色版停止入口
│   ├── windows-native/main.go  Go 原生启动器（单实例 / 拉起内置 Node / 健康探测 / 失败弹窗）
│   ├── build-win-portable.sh   绿色版构建脚本（下载校验 Node + 编译启动器 + 打包 ZIP）
│   ├── release-build.sh    一条命令发版构建（版本校验 → 打包 → 包内版本核对 → SHA-256 → 追加 SHA256SUMS → Ed25519 签名与验签）
│   ├── sign-release.js     发布包 Ed25519 签名（私钥仅本机 APPDATA，公钥入库）
│   ├── verify-release.js   离线校验发布包 SHA256SUMS + Ed25519 签名
│   ├── version.js          版本单一来源工具（check [--release] / sync / set；校验模板+分片+构建同步）
│   ├── build-inject.js     inject 构建脚本（拼接 src/renderer/*.js → src/inject.js；--check / --list）
│   ├── bench-poll.js       轮询基准（固定 700ms vs 自适应，统计 tick 次数与 Node 进程 CPU）
│   └── start-windows.bat / start-mac.command   开发/源码运行入口
├── release/
│   ├── DBFlow-Portable-2.5.2.zip   当前版本绿色版成品（历史版本 ZIP 均已改名为 `DBFlow-Portable-<版本>.zip` 归档保留，不覆盖不删除）
│   ├── DBFlow-Portable-2.5.2.zip.sig / DBFLOW-RELEASE-PUBKEY.pem   Ed25519 签名与公钥
│   └── SHA256SUMS                  全部版本校验清单
├── docs/
│   ├── RELEASES.md             所有版本一览（大小 / SHA-256 / 日期）
│   ├── RELEASE-SIGNING.md      发布物签名构建与离线验签说明
│   ├── WORKDADDY-COMPARISON.md WorkDaddy 功能逐项对照（对应实现 / 等价替代 / 不适用）
│   ├── releases/vX.Y.Z.md      单版本 Release Notes
│   └── GITHUB_PUBLISH.md       发布到 GitHub 的步骤与检查清单
├── LICENSE                     MIT 开源许可证
├── .gitattributes              文本换行与二进制属性
├── CHANGELOG.md                全版本更新日志
├── USER_PREFERENCES.md         本机协作约定（含发布页链接，已 gitignore 不随仓库公开）
├── package.json
└── README.md
```

---

## 许可证

本项目采用 [MIT License](LICENSE)。豆Flow 是第三方本地效率工具，与字节跳动无关联；豆包客户端及其相关商标、内容的权利归其权利人所有。
