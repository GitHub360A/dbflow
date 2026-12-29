# macOS 跨平台可行性预研结论（不承诺实现）

- 版本基线：v2.4.0（2026-12-29）
- 文档性质：ROADMAP 第 4 节「v2.0 平台基线与安全」的收口预研；**只做只读代码盘点与公开资料核验，不改 Windows 主线、不承诺 macOS 实现排期**
- 底线不变：不改客户端安装包 / 不注入进程或驱动、普通权限、数据只落本机、不伪造平台数据与成功、零第三方运行时依赖

---

## 1. 结论（先给判断）

**技术路径可行，但当前不建议立项实现；维持 Windows 便携版单平台交付。**

理由三条，按权重排序：

1. **没有 macOS 真机可验证，无法守住「不伪造成功」底线。** 项目铁律要求任何 DOM/启动/电源/注入改动必须真机复验；本机是 Windows 11（豆包 2.41.16 / Chromium 147.0.7727.149），macOS 豆包的启动参数透传、CDP 端口、页面 DOM、系统权限弹窗、睡眠/关机命令行为都只能依据第三方公开资料推断，不能作为交付验收证据。
2. **真正的工作量不在 CDP，而在「用户会话级常驻 + 免权限便携启动 + 绝不关豆包」三件套。** Windows 侧为这三件事迭代了 v1.10.3~v1.10.7 共 5 个版本（常驻监督、伴随、VBS 循环看护、外层 launcher 优先、绝不 `closeApp`）；macOS 上对应的 `launchd` / LaunchAgent / 进程快照 / 单实例锁 / 便携包需要整套重写并重新做冷启动与升级竞态验证。
3. **macOS 的安全模型提高准入门槛。** Apple 的 Hardened Runtime / Gatekeeper / 辅助功能权限（Accessibility）会影响 `osascript` 控制的关机、锁屏与键鼠动作；未签名未公证的命令行工具在用户机器上需要手工放行，与当前「下载解压即用、零管理员权限」的体验目标不一致。

**go / no-go 判据**（见第 6 节）：只有当「有 macOS 真机 + 实测豆包可带调试端口启动且 DOM 与 Windows 同源 + 用户明确要求」三项同时满足，才值得重新评估立项。

---

## 2. 代码盘点：哪些已经跨平台、哪些是 Windows 专用

### 2.1 可直接复用（跨平台，零改动或极小改动）

| 模块 | 证据 | 说明 |
| --- | --- | --- |
| 本地 API / v2 契约 / 事件流 | `src/server.js`、`src/api-v2.js`、`src/store.js` | 纯 Node 22 + 回环 HTTP；`defaultHome()` 已按 `darwin` 返回 `~/Library/Application Support/DBFlow`（`src/store.js:30`），历史目录迁移同理（`src/store.js:48`） |
| CDP 客户端 | `src/cdp.js:7` | 使用 Node 22 内置 WebSocket，**不携带 Origin 头**——正好满足 Electron/Chromium 142+ 对带 Origin 握手的 403 拒绝策略；不需要 `--remote-allow-origins=*` |
| 注入运行时与页面面板 | `src/inject.template.js` + `src/renderer/*.js`（10 分片）+ `scripts/build-inject.js` | 注入目标是豆包渲染进程的 Web 页面，与宿主 OS 无关；双语（v2.3.0）、无障碍、主题（v2.2.0）、模板库校验清单（v2.4.0）均可继承 |
| 隐私与权限中心 / 令牌轮换 / 审计轮转 | `src/privacy.js`、`src/daemon.js`、`src/store.js` | 纯本机文件操作，路径经 `store.HOME` 抽象 |
| 发布物 Ed25519 签名与验签 | `src/release-verify.js`、`scripts/sign-release.js`、`scripts/verify-release.js` | 纯 Node `crypto`；与 OS 无关 |
| 自动化引擎 / 模板注册表 / 会话与模型资产 | `src/automation.js`、`src/template-registry.js` | 纯 JS 数据逻辑，步骤白名单禁止 `power`/`switchAccount`/`webhook` |

### 2.2 已有 macOS 分支，但未在真机验证

| 模块 | 证据 | 风险 |
| --- | --- | --- |
| 电源动作命令映射 | `src/power.js:63-68`：`shutdown`/`restart` 走 `osascript -e 'tell application "System Events" to shut down|restart'`，`sleep`/`hibernate` 走 `pmset sleepnow`，`lock` 走 `osascript ... keystroke "q" using {control down, command down}` | `osascript` 控制 System Events 需要「辅助功能」授权；`sleepnow` 与 `hibernate` 混用（macOS 无独立 hibernate 命令，需按硬件与 `pmset -a hibernatemode` 判断）；锁屏快捷键未考虑输入法/焦点；`prevent()` 已用 `caffeinate -d -i`（`src/power.js:276`） |
| 客户端路径探测与进程发现 | `src/discover.js:80` 探测 `/Applications/Doubao.app` 与 `~/Applications/Doubao.app` 下 `Contents/MacOS/Doubao`；`pgrep -f Doubao` / `pgrep -x Doubao`；`osascript -e 'tell application "Doubao" to quit'` + `kill -TERM/-KILL` | 依赖应用名为 `Doubao.app`（中文名 `豆包.app` 已覆盖）；`pgrep -f Doubao` 可能误匹配含该词的无关进程；`appPids()` 用 `pgrep -x Doubao` 与前者口径不一致 |
| 启动脚本 | `scripts/start-mac.command`：`exec node bin/dbflow.js start` | 依赖系统 PATH 里的 `node`（未打包内置 Node runtime）；`start` 分支不自带 9222 调试端口的启动参数透传；无伴随常驻与开机自启 |

### 2.3 Windows 专用，需要重新设计（主要工作量）

| 模块 | 证据 | macOS 对应缺口 |
| --- | --- | --- |
| 原生启动器 | `scripts/windows-native/main.go`（`//go:build windows`）：`CreateToolhelp32Snapshot` 进程快照、命名互斥 `acquireNamedMutex`、`SysProcAttr` 分离启动、`MessageBox`、监督/伴随/停止三套互斥与心跳 | 需独立 `darwin` 实现：进程枚举改 `sysctl`/`ps`（或 Go `os/exec` + 解析）、互斥改 `flock`、后台脱离改 `launchd` 或 `setsid`；`supervisor.json` / `companion.json` / `daemon.lock` 语义要重测 |
| 用户会话级循环看护 | `scripts/DBFlow-Companion.vbs` + `scripts/Enable-DBFlow-Companion.cmd` + 启动文件夹 VBS（含 `Option Explicit` 行序坑） | 改为 `~/Library/LaunchAgents/<id>.plist` + `launchctl bootstrap gui/$UID`；冷启动窗口、重复拉起、卸载清理、解除暂停需整套新测试 |
| 桌面快捷方式调试端口可逆注入 | `scripts/Set-Doubao-Debug-Shortcut.vbs/.cmd`、`scripts/Launch-Doubao.vbs` | macOS 无 `.lnk` 参数字段；需引导用户用 `open -na "Doubao" --args --remote-debugging-port=9222` 或提供 `.command` 启动器；「绝不关豆包」约束下不能在已有实例上直接重开 |
| 守护与外层 launcher 优先 | `src/guard.js:48` Windows 专用 `tasklist` 回退；`preferLauncherPath` / `outerLauncherPath` 解析 `Doubao.exe` | macOS 路径为 `.app/Contents/MacOS/Doubao`；`restartDoubao` 若启用会触发 `closeApp`，跨平台必须默认关闭自动重启以守住「绝不自动关豆包」 |
| 打包与 CI | `scripts/build-win-portable.sh`（`GOOS=windows`、Windows 内置 Node 22、`.cmd`/`.vbs`）、`.github/workflows/ci.yml`（`windows-latest`） | 需要 darwin 版内置 Node runtime、`.app`/`.command` 分发形态、代码签名与公证、`macos-latest` CI runner 与 E2E 夹具 |
| UAC / 人工介入提醒 | `src/daemon.js` 的 `consent.exe` 探测（Windows） | macOS 对应 KR / 系统授权对话框无等价可只读探测的稳定接口，需降级为「不探测、只提示」并如实标注 |

---

## 3. macOS 侧 CDP 前置条件（公开资料核验）

1. **客户端与调试端口**：第三方开源项目（OpenCLI `doubao-app` 适配器）记录 macOS 豆包 Bundle ID 为 `com.volcengine.doubao`，可通过
   `/Applications/Doubao.app/Contents/MacOS/Doubao --remote-debugging-port=<port>` 启动并暴露 CDP（该项目预留端口 9225；本项目端口默认 9222，可配置）。
2. **Chromium 136+ 默认数据目录限制**：自 Chrome 136 起，`--remote-debugging-port` 对默认 user-data-dir 不再生效，需指向非默认 `--user-data-dir`（Chrome 144+ 另有每次连接的「Allow remote debugging?」审批流）。**Windows 真机豆包 147 仅加 `--remote-debugging-port=9222` 即生效**，说明厂商客户端对数据目录或调试开关做了自己的处理；macOS 版是否沿用同一行为**未知，必须真机验证**，不能假设。若必须指定独立 `--user-data-dir`，会带来登录态与历史会话隔离，与「接管用户当前豆包账号」的目标冲突。
3. **Origin 握手**：Electron/Chromium 142+ 对带 `Origin` 的 WebSocket 升级返回 403。本项目 `src/cdp.js` 的 Node 内置 WebSocket **不发送 Origin**，此约束已天然满足；切勿加 `--remote-allow-origins=*`。
4. **单实例限制**：Chromium 系客户端已在运行且未带调试端口时，再次带参数启动只会把参数转发给旧实例然后退出，端口不会打开。这意味着「桌面点图标 → 自动带端口」在 macOS 上不能靠参数注入，必须有专用启动器或让用户改启动方式（与 Windows 的 `Launch-Doubao.vbs` 同理）。
5. **权限模型**：`osascript` 控制「系统事件」与按键、剪贴板/辅助功能都需要 macOS 辅助功能授权；未签名工具还会触发 Gatekeeper。项目底线是不提权、不点系统权限弹窗，因此这些动作只能由用户手动授权一次并明确标注，且失败必须如实记录。

---

## 4. 若将来立项，最小改造范围（估算，不作承诺）

| 阶段 | 内容 | 前置条件 |
| --- | --- | --- |
| G1 只读握手 | 确认 macOS 豆包能带端口启动、`/json/version` 可达、`dbflow adapt` 只读探针对话页核心 DOM 命中 | macOS 真机 + 用户手工启动一次 |
| G2 守护常驻 | `serve` + `daemon.lock` + `launchd` LaunchAgent + 单实例/伴随/看门狗语义移植；`autoRestartDoubao` 默认 false | G1 通过 + 冷启动与升级竞态实测 |
| G3 电源与隐私 | `osascript`/`pmset`/`caffeinate` 真机逐项实测、权限失败留审计；隐私中心路径与令牌轮换回归 | G2 通过 |
| G4 打包与 CI | darwin 内置 Node runtime、`.command`/`app` 分发、签名或 Gatekeeper 说明、`macos-latest` CI、E2E 夹具 | G3 通过 + 用户明确要求发布 macOS 版 |

其中 G1 是唯一「投入小、信息量高」的探针，但**本机无 macOS 设备，无法执行**。

---

## 5. 风险与不做清单

- **不做**：安装/修改豆包 `.app` 内容、注入进程或驱动、绕 Gatekeeper/辅助功能授权、写系统级 LaunchDaemon、提供管理员提权脚本。
- **不做**：在未验证的 macOS DOM 上直接复用 Windows 选择器并宣称适配通过；把 `pmset sleepnow` 当作 hibernate 的同义实现。
- **保留**：文档先记录真实盘点与判据，Windows 主线继续按 ROADMAP 迭代，不因为预研结论而冻结或降级 Windows 能力。

---

## 6. 最终判定与复审触发条件

**判定：预研完成，结论为「暂不实现」；ROADMAP v2.0 平台基线与安全阶段以本结论收口。**

复审触发条件（满足全部三项再讨论立项）：

1. 有可供真机验证的 macOS 设备，且用户明确要求 macOS 版；
2. 实测 macOS 豆包可在**不隔离登录态**的前提下开启 CDP（`/json/version` 与对话页 DOM 命中）；
3. 用户接受 LaunchAgent 常驻与辅助功能授权的人工一次性配置，且接受未签名分发需手工放行（或提供签名材料）。

在此之前，对外说明统一为：**当前仅支持 Windows 便携版；macOS 已完成可行性预研，未承诺实现。**
