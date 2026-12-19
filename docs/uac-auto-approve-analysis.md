# 豆包Daddy 与管理员权限（UAC）自动授权能力分析报告

- 适用版本：v1.7.5（当前 `main`）
- 分析日期：2026-12-20
- 分析对象：`src/inject.js`（页面授权识别）、`src/daemon.js`（点击链路）、`src/discover.js` / `src/power.js`（PowerShell 与系统命令）、`scripts/windows-native/main.go`（启动器）
- 范围内未触发真实 UAC 弹窗进行实测（避免在本机打断操作）；以下结论来自源码事实 + Windows UAC 安全模型，文末给出可控复现步骤。

## 一、结论摘要

1. **不能。** 豆包Daddy 的「自动授权 / 弹窗自动点允许」只作用于**豆包客户端页面内部（DOM）**的授权卡片，例如页面里的「允许一次」「始终允许」「终端」确认卡；它**无法点击 Windows 的 UAC 管理员提权弹窗**（"你要允许此应用对你的设备进行更改吗？"），也无法输入管理员账号密码。
2. 这是由 Windows 的安全边界决定的，不是功能没做：UAC 确认界面运行在独立的**安全桌面（Secure Desktop）**上，位于普通进程（包括豆包、豆包Daddy、CDP 注入）够不到的另一套桌面/完整性级别；同时本项目硬约束为**纯普通权限、无管理员模式、无 `runas`/UAC**，启动器也只用了 `MessageBoxW`，没有任何 Win32 窗口自动化或键鼠注入代码。
3. **不是所有 PowerShell 调用都需要管理员。** 只有执行了需要提权的具体操作（安装到 `Program Files` / HKLM 注册表 / 系统服务 / 计划任务 / 防火墙规则 / 驱动等）时才由系统弹 UAC。用户目录内的读写、`--scope user` 安装、查询类命令通常不需要管理员，也不会弹窗。
4. 当豆包执行提权操作时：豆包页面内的授权卡片仍会被豆包Daddy自动点「允许」；但 PowerShell 随后触发的 UAC 窗口只能由**你本人手动点「是」/输入管理员密码**。期间任务会停住等待，豆包Daddy不会绕过它，也不会把任务误判成成功。
5. 豆包Daddy **自己**调用的 PowerShell（进程检测、睡眠、休眠抑制）全部以普通权限执行，不需要管理员，正常情况下不会弹 UAC。
6. **风险提示**：面板里「系统级工具放行（系统设置 / 管理员 / 注册表类弹窗自动允许）」仅指自动点击**豆包页面里**带这些字样的授权卡片，**不等于授予 Windows 管理员权限**。该文案容易被误解，建议后续版本改得更明确；同时不要把「豆包以管理员身份运行」和「弹窗自动点允许」组合使用（等于让模型/网页内容可以零阻力执行管理员命令）。

## 二、豆包Daddy 的自动授权到底做了什么

### 2.1 识别与点击链路

1. **注入**：守护进程通过调试端口（CDP）连接豆包页面，注入 `src/inject.js` 的脚本，暴露 `window.__DOUBAO_DADDY__`。
2. **扫描页面 DOM**：`inject.js`（约 745–905 行）遍历页面（含开放的 Shadow DOM）中的 `button / [role=button]` 等可点击节点，用 `ALLOW_LABELS`（允许一次、始终允许、确定、继续、运行……）给按钮打分，并用 `dialogContext()` 判断按钮属于：
   - 标准弹层（`role=dialog`、`aria-modal`、`:modal`、fixed 定位、带 dialog/modal/permission 类名）；或
   - 豆包桌面端内嵌在对话流里的「终端」确认卡（问句 + 紧凑卡片，最多 8 个按钮）。
3. **规则匹配**：`KEYWORDS` 按开关把卡片文本归类到 `outsideWrite / commands / bulkDelete / systemTools / autoApprove`，命中规则才视为待放行弹窗。其中 `systemTools` 的关键词是 `系统设置、系统工具、管理员、注册表、服务、计划任务、wsl、sudo、权限`。
4. **执行点击**（`daemon.js` 约 190–300 行）：CDP 真实鼠标事件 → 失效则 `clickAllowCandidateDom()` 直接派发 DOM 点击 → 再兜底 `Ctrl+Enter` 快捷键；页面在后台/被遮挡时优先走 DOM 直点。点击后校验弹窗是否仍存在，并写审计日志（`auto-allow` / `auto-allow-failed` / `auto-continue`）。

### 2.2 作用域边界

| 界面 | 是否属于页面 DOM | 豆包Daddy 能否自动点 |
| --- | --- | --- |
| 豆包对话流里的「终端」授权卡片、「允许一次 / 始终允许」 | 是（豆包渲染进程 DOM，含 Shadow DOM） | 能 |
| 豆包内置页面的自定义确认弹层 | 是 | 能（命中规则时） |
| 浏览器/Electron 原生系统对话框（如系统级文件选择器、证书选择、UAC） | 否（操作系统窗口） | 不能 |
| Windows UAC 提权确认（`consent.exe`，安全桌面） | 否（独立安全桌面） | **不能** |
| Windows 安装程序自己的界面（未被提权时普通窗口，提权时安全桌面） | 否 | 不能 |

源码证据：Node 侧零第三方依赖（`package.json` 无 `dependencies`），仅使用 Node 内置模块；全仓库没有 `SendInput`、`keybd_event`、`SetWindowsHookEx`、UI Automation、`ShellExecute runas` 等调用；Go 启动器仅通过 `user32.MessageBoxW` 弹出错误提示，不驻留、不操作其它窗口。CDP 的 `Input.dispatchMouseEvent` 只投递给 Chromium 页面视图，不是操作系统级键鼠输入。

## 三、为什么 Windows UAC 弹窗无法被自动点

当某个进程请求提权时（清单 `requireAdministrator`、`Start-Process -Verb RunAs`、MSI 安装包需要写系统目录等）：

1. 由系统的 AppInfo（Application Information）服务在**安全桌面**上启动 `consent.exe`，显示「是/否」或管理员凭据输入界面。
2. 安全桌面与普通用户桌面是两套独立桌面/输入队列；普通进程（中完整性级别）：
   - `SendInput` / 模拟键鼠被 UIPI 与桌面隔离阻止，无法投递到 UAC 窗口；
   - 无法注入、无法枚举/操作安全桌面上的窗口，无法通过 UI Automation 访问；
   - 截图/录屏也拿不到安全桌面内容（开启「在安全桌面上显示 UAC」的默认设置下屏幕变暗）。
3. 能绕过 UAC 的路径只剩降低系统安全（关闭 UAC、使用内置 Administrator、预置免提示计划任务、UIAccess 签名程序等），都属于高权限/高风险操作，本项目既不建议也无权自动执行；且本产品自身被明确约束为普通权限、不得包含管理员模式或提权逻辑。

因此「豆包Daddy 自动授意管理员弹窗」在现有安全模型下**不可能实现**；任何宣称能做到的工具，通常是以管理员身份运行、注入/伪造输入（对安全桌面依然无效），或诱导用户关闭 UAC。

## 四、豆包调用 PowerShell 时何时会要管理员

| 场景 | 示例 | 是否弹 UAC |
| --- | --- | --- |
| 用户目录内操作 | `Get-ChildItem`、读写 `%USERPROFILE%`、`HKCU`、启动普通程序 | 否 |
| 用户级安装 | `winget install --scope user`、便携软件解压运行、Scoop 用户目录 | 否 |
| 写系统位置 | 复制文件到 `C:\Program Files`、`C:\Windows` | 是 |
| 机器级安装 | 默认 `winget install`（部分包）/ MSI 机器范围 / 驱动安装 | 是 |
| 系统配置 | 修改 `HKLM`、创建/启动/停止服务 `sc.exe`、`netsh advfirewall`、`Set-ExecutionPolicy -Scope LocalMachine`、改系统计划任务 | 是 |
| 账户/安全 | `net user`、`net localgroup administrators`、`takeown`/`icacls` 系统目录 | 是 |
| 主动提权 | `Start-Process ... -Verb RunAs` | 是 |

补充：

- 豆包客户端本身（Electron）默认以普通权限运行，其子进程 PowerShell 继承普通令牌。**是否提权取决于具体命令，而不是「调用了 PowerShell」**。
- 若当前登录账号是**标准用户**（不在管理员组），UAC 会要求输入管理员账号密码/PIN，而不是点「是」；豆包Daddy 不保存、不代填任何管理员凭据。
- 如果豆包自己已经由用户手动「以管理员身份运行」，子 PowerShell 继承高完整性令牌，多数管理员操作不再弹窗；但这条路风险很高（见第六节）。

## 五、真实发生时各环节的行为

1. 你让豆包执行需要管理员的命令 → 豆包在页面内弹出授权卡片（如「需要管理员权限，是否允许执行？」按钮「允许一次 Ctrl+Enter / 拒绝」）。
2. 若开启了对应规则或兜底 `autoApprove`，豆包Daddy 扫描到卡片并自动点击「允许」，审计记录一条 `auto-allow`。这一步只是**对豆包 Agent 的同意**，不是 Windows 授权。
3. 豆包执行 PowerShell → Windows 弹出 UAC，进入安全桌面，屏幕变暗（默认设置）。
4. 此时：
   - 豆包页面停在等待命令返回；豆包Daddy 的计划任务/点按逻辑不会对 UAC 生效，也不会重试点击；
   - 守护进程仍存活，本地 API、面板开关等不受影响，只是无事可做；
   - 若此前开启了「任务结束/页面任务结束自动关机」等场景：页面任务尚未结束，通常不会误触发；但**长时间卡在 UAC/休眠前，倒计时类一次性定时仍可能按原计划执行**——遇到提权操作时建议先手动暂停/取消自动关机。
5. 你手动点「是」并完成管理员确认（或输入凭据）→ 命令执行 → 豆包任务继续，后续页面授权依旧自动处理。
6. 你点「否」或取消 → 命令以「操作已被用户取消」(0x800704C7 / ERROR_CANCELLED) 失败，豆包会把失败反馈给任务；任务可能继续换方案或报错，不会出现假成功。

## 六、可选方案对比

| 方案 | 能否免去手动点 UAC | 需要什么 | 风险 / 约束 | 建议 |
| --- | --- | --- | --- | --- |
| A. 保持普通权限，UAC 出现时人工确认 | 否（但页面内授权仍自动） | 无 | 无额外风险，符合绿色便携、无管理员约束 | **推荐（默认）** |
| B. 从源头避免提权：用户级安装/绿色软件 | 否（从根本上不触发） | 命令加 `--scope user`、选便携版、写用户目录/HKCU | 无 | **推荐（自动化任务优先）** |
| C. 预置“以最高权限运行”的计划任务，豆包命令只负责触发 | 对预先定义的那一个任务是 | 需用户一次性在任务计划程序里创建（管理员操作） | 任何能触发该任务的进程都等于获得管理员执行能力，面太大；配置复杂 | 仅限明确、固定的单一任务，谨慎使用 |
| D. 手动把豆包设为「以管理员身份运行」 | 大部分（继承高权限） | 用户修改快捷方式/兼容性设置，每次启动点 UAC | **高风险**：豆包+页面自动放行同时处于高权限，模型幻觉/提示注入/恶意任务可直接执行管理员命令；且与豆包Daddy「普通权限拉起豆包」的常规启动方式冲突（`spawn` 不能免 UAC 提权，通常需要先手动用管理员启动豆包，再 attach） | 不推荐，尤其不要与 `autoApprove` 同开 |
| E. 关闭 UAC / 使用内置 Administrator | 是 | 管理员改系统设置并重启 | 严重削弱系统安全，所有程序静默提权；违背本项目设计原则 | 强烈不推荐 |
| F. 模拟点击 UAC / UIAccess 接管安全桌面 | 否 | 需管理员、签名并安装 UIAccess 程序到系统目录 | 无法可靠跨越安全桌面；违反无管理员/无 UAC 约束 | 不可行 |

## 七、豆包Daddy 自身调用 PowerShell / 系统命令会不会弹 UAC

- `src/discover.js`：用 `tasklist` 与 `powershell -NoProfile -Command ...` 查询/关闭豆包进程；`powershell`/`tasklist` 为 `asInvoker`，不需要管理员，不会弹 UAC。若 PowerShell 被组策略/执行策略限制，失败会回退其它检测方式，不会提权。
- `src/power.js`：
  - 睡眠：`powershell.exe -NoProfile -NonInteractive -Command "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState('Suspend', $false, $false)"` —— 普通权限可执行，不弹 UAC（v1.7.5 已从 rundll32 调整，仍建议真机实测一次睡眠动作）；
  - 锁屏：`rundll32.exe user32.dll,LockWorkStation` —— 普通权限，不弹 UAC；
  - 关机/重启：`shutdown.exe /s|/r` —— 默认用户组拥有「关闭系统」权限，不弹 UAC（域策略收回该权限时才会失败，不会弹提权框）；
  - 休眠抑制：PowerShell 调 `SetThreadExecutionState` —— 普通权限，不弹 UAC。
- `bin` / 启动器：Go 启动器只负责启动/停止守护进程与错误弹窗；不请求管理员清单，不调用 `runas`。

## 八、风险与改进建议

1. **UI 文案歧义（建议修复）**：`systemTools` 描述「系统设置 / 管理员 / 注册表类弹窗自动允许」容易被理解为可自动通过 Windows 管理员提示。建议改为「豆包页面内系统/管理员类授权卡片自动允许（不处理 Windows UAC 提权弹窗）」，并在面板/ README 增加一条说明。
2. **权限最小化**：`autoApprove` 兜底会放行页面上任何命中的「允许」按钮，连 `bulkDelete`、`systemTools` 类卡片也一视同仁。日常建议只开必要规则；如果经常跑会调用管理员的命令，更应慎用 `autoApprove`。
3. **卡在 UAC 时的体验（可选迭代）**：可在守护进程里检测 `consent.exe` 是否存在（普通权限可探测进程列表），向日志/页面右上角 toast 提示「检测到 Windows 管理员授权弹窗，请手动确认」；同时暂停自动关机倒计时，等你处理完再恢复。此项当前版本**未实现**。
4. **文档同步**：README/发布页「自动授权」说明中注明「仅豆包页面内授权，不包含 Windows UAC/管理员凭据」。
5. **不要**把豆包手动设为管理员运行后再开全量自动放行；如确需测试管理员安装，建议改在测试机、使用用户级安装，或单次手动确认 UAC。

## 九、如何安全复现验证（可选，不自动执行）

在测试机、豆包已由豆包Daddy守护的情况下：

1. 让豆包执行一个无害的提权动作，例如：`powershell -NoProfile -Command "Start-Process notepad.exe -Verb RunAs"`。
2. 观察点：
   - 豆包页面出现授权卡片，随后在审计 `no-disturb.jsonl` 中出现 `auto-allow`（说明页面内授权已自动同意）；
   - Windows 出现 UAC 安全提示（屏幕变暗）；豆包Daddy面板/日志无「已点击」记录，页面一直等待；
   - 手动点「否」：命令取消失败（ERROR_CANCELLED），任务得到失败结果；
   - 手动点「是」：记事本以管理员启动，豆包任务继续。
3. 若需要验证这一点，建议在方便被打断的时段进行；本报告尚未在你的真机上实际触发过 UAC 弹窗。

## 十、一句话总结

豆包Daddy 能自动点头的是「豆包页面里的允许按钮」，不是「Windows 的管理员授权弹窗」；后者受安全桌面隔离，普通权限程序技术上无法代点，也符合本项目不做管理员/UAC 的定位。实际使用中遇到 UAC，需要你手动确认一次；要减少弹窗，优先采用用户级安装/绿色软件，并保持豆包普通权限运行。
