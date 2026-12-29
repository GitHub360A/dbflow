# 更新日志（CHANGELOG）

豆Flow（DBFlow）所有正式版本按时间倒序记录；每个版本的绿色版安装包均保留在 `release/` 目录，校验值见 [`release/SHA256SUMS`](release/SHA256SUMS) 与 [`docs/RELEASES.md`](docs/RELEASES.md)。

## v2.5.2 · 2026-12-29 · DBFlow / 豆Flow / dbflow

- **单次 CDP 往返合并轮询**：页面侧新增 `pollTick(opts)`、守护侧新增 `pollPage()`，每页每轮从 4~6 次 `Runtime.evaluate` 合并为 1 次；旧页面自动回退逐项调用，授权放行/巡检/续接/追问语义不变。
- **长空闲退避**：`pollIdleMaxMs` 默认 2000→3000ms，忙碌仍 400ms、刚转空闲仍 1600ms×4 轮；连续空闲减少 33% 轮询轮次。
- **测试**：新增 `test/test-v252.js` 4 组行为级测试；分版本 35 组、全量 mock E2E 230 项、零旧称与 `version.js check --release` 全过。
- **包**：`DBFlow-Portable-2.5.2.zip`（35741094 字节，SHA-256 `d160e81343e90de0097118162fa4da2bb38d9d947fbe2c89870e8f49d6ded1d5`），附 `.sig` 签名。

## v2.5.1 · 2026-12-29 · DBFlow / 豆Flow / dbflow

- **跨会话授权放行死循环根治**：新增 `patrolShouldReturn()` 与 `conn.patrolHref`，跨会话巡检打开待确认会话后仅在「待确认标记消失 / 用户离开 / 超过 60s 兜底」时才切回，彻底消除「打开→1.5s 切回」导致授权卡片来不及点击的死循环；真机现场 15:19/15:25 连续自动放行验证。
- **创作页适配自检降噪**：`isNonChatPage()` 跳过 `/chat/creation` 创作页，无对话页时静默记 `doubao-adapt skipped`，不伪造 ok、不误报 missing、不弹桌面通知；`test-v240.js` 版本断言改读 `package.json`，修复升版后 CI 误红。
- **测试**：新增 `test/test-v251.js` 20 项断言、更新 `test-v11018.js` 接线断言、放宽 E2E `[15]` 异步等待防抖；分版本 34 组、全量 mock E2E 230 项、零旧称与 `version.js check --release` 全过。
- **包**：`DBFlow-Portable-2.5.1.zip`（35739852 字节，SHA-256 `af196e2de43153f02649b5bf3f6d37867ee9b06f71ab936678a60e3fe879e123`），附 `.sig` 签名。

## v2.5.0 · 2026-12-29 · DBFlow / 豆Flow / dbflow

- **守护空闲 CPU 优化**：面板每 5 秒 `GET /api/state` 不再重复解析 2.64MB 账号快照与 512KB 审计尾部——`ApiServer.loadAccounts()` 与 `_auditTail()` 改按 `size + mtimeMs` stat 指纹缓存（本地微基准 94.32→2.00ms、22.20→0.13ms），写路径清缓存、返回浅拷贝隔离、盘上变化自动失效；`Daemon` UAC 检测按忙碌/空闲分级退避（5s / 10s，手动 `/api/uac` 强制检测不受影响）。
- **测试**：新增 `test/test-v250.js` 18 项断言；分版本 33 组、全量 mock E2E 230 项、零旧称与 `version.js check --release` 全过。
- **包**：`DBFlow-Portable-2.5.0.zip`（35739021 字节，SHA-256 `308e17b3834102bd6dd1fc069c7dedb8a9ade49605a85ad63bf548c7e2dca79b`），附 `.sig` 签名。

## v2.4.0 · 2026-12-29 · DBFlow / 豆Flow / dbflow

- **官方任务模板库校验清单**：`src/template-registry.js` 单一来源 + `docs/templates/official-templates.json`（`dbflow.template-catalog/v1`，10 个模板补齐中英元数据，规范 SHA-256 `284c8dbecc26db5ece35911c12edee2f5c4f2793d6e21f03e51d5ae7a2f2fea0`）；12 项机读/离线可验清单（[docs/TEMPLATE-CHECKLIST.md](docs/TEMPLATE-CHECKLIST.md)），声明式 10 类安全步骤白名单，禁用 `power`/`switchAccount`/`webhook` 与任意远程代码执行类步骤、23 个可执行字段、19 类危险代码片段、变量与规模上限；`normalizeTask` 往返一致与默认停用二次校验。
- **面板与 API**：模板库展示清单摘要/「已校验」标记/双语名与描述，新增「预览」展示归一化步骤后再「使用」；`POST /api/automations` 新增只读 `template-preview` / `template-check`；`scripts/check-templates.js` 接入 CI 与发版构建。
- **测试**：新增 `test/test-v240.js` 12 项行为级与 E2E `[32]` 组 4 项；分版本 32 组 226 项、全量 mock E2E 230 项、零旧称 5 项全过。
- **包**：`DBFlow-Portable-2.4.0.zip`（35738396 字节，SHA-256 `cb9a32ec4f3ae2b1d0bd33e246f15fe972afb7d0e115913d5c895cde63345d05`），附 `.sig` 签名。

## v2.3.0 · 2026-12-29 · DBFlow / 豆Flow / dbflow

- **完整双语与无障碍复审**：交互提示/确认与输入框/页面增强按钮/悬浮球状态/离线加载态/关机倒计时/主题壁纸预设全部中英对应；`loadRemote()` 检测 `config.lang` 变化自动重绘，外部改语言即时生效。
- **无障碍**：深浅主题 `--dd-dim` 达 WCAG AA（≥4.5:1）、开关滑块 ≥3:1、徽标前景随自定义强调色；`a11yAnnotate()` 自动为开关/芯片/图标按钮/输入补 ARIA 名称与状态；宿主/标签栏/标签/面板/对话框完整语义；Esc 分层关闭并归还焦点；toast 改右上可叠加 + `aria-live=polite`；全控件 `:focus-visible` 与 `prefers-reduced-motion`。
- **测试**：新增 `test/test-v230.js` 9 项行为级与 E2E `[31]` 组 4 项；分版本 31 组 214 项、全量 mock E2E 226 项、零旧称 5 项全过。
- **包**：`DBFlow-Portable-2.3.0.zip`（35732615 字节，SHA-256 `6f05344a820b77299d303c35e5b87cd261dc6070051f077756f0530e9ceb3c7a`），附 `.sig` 签名。

## v2.2.0 · 2026-12-27 · DBFlow / 豆Flow / dbflow

- **主题增强**：新增自定义强调色（`normalizeAccent`/`accentPalette`，支持 `#RGB`/`#RRGGBB`，自动计算亮端渐变与对比前景色；非法值 400；面板 CSS 变量与页面 `::selection` 同步，不覆盖豆包原生控件）、本地壁纸文件（图片 canvas 压缩最长边 1920px/JPEG 后存页面 IndexedDB `dbflow-media`，视频原样存入建议 ≤24MB；`db.json` 仅存元信息并由 `normalizeWallpaper` 白名单校验，不上传、不写入隐私导出）、面板与页面主题分离（主题页可直接切换面板外观，页面主题不改写面板）、视频壁纸（URL/本地）在 `visibilitychange` 隐藏时暂停、可见恢复；移除或切换壁纸时清理样式/对象 URL/IndexedDB。
- **测试**：新增 `test/test-v220.js` 6 项行为级测试与 E2E `[30]` 组 5 项（真实守护 + Edge）；分版本 30 组 205 项、全量 mock E2E 222 项、`version.js check --release` 13 项、零旧称 5 项全过。
- **包**：`DBFlow-Portable-2.2.0.zip`（35,729,765 字节，SHA-256 `c128e2a4ad347410958b4f8c74d53d77a9a4642713cf3995cf157bee993e0c1e`），附 `DBFlow-Portable-2.2.0.zip.sig`（Ed25519，公钥指纹 `f79303c442778781`）。

## v2.1.0 · 2026-12-27 · DBFlow / 豆Flow / dbflow

- **本地 API v2 契约**：新增 `src/api-v2.js` 与服务端接线——统一错误码（兼容旧 `error` 文案，附 `code`/`X-DBFlow-Request-Id`）、写接口滑动窗口限流（默认 60s/240 次，超限 429 + `Retry-After`）、`GET /api/v2/openapi.json`（OpenAPI 3.0.3，33 条路径）、`GET /api/v2/stream`（SSE：`hello`/`snapshot`/心跳，令牌走请求头），以及默认关闭的**只读回环 Webhook**（仅 `http://127.0.0.1|localhost|[::1]`，载荷脱敏、超时 1.5s、失败静默）。
- **发布物 Ed25519 签名校验**：新增 `src/release-verify.js`、`scripts/sign-release.js`、`scripts/verify-release.js` 与 `docs/RELEASE-SIGNING.md`；私钥只存本机 `%APPDATA%\DBFlow\release-signing-key.pem`（0600，绝不入库），公钥与历史公钥入库、Release 同步附带 `.sig`、CI 自动验签，下载者可离线执行 `node scripts/verify-release.js` 校验 SHA256SUMS 与签名。
- **测试**：新增 `test/test-v210.js` 7 项与 E2E `[29]` 组；分版本 29 组 199 项、全量 mock E2E 217 项、`version.js check --release` 13 项全过；`test-v200.js` 版本断言改为读取 `package.json` 以兼容 2.x。
- **包与签名**：`DBFlow-Portable-2.1.0.zip`（35,722,332 字节，SHA-256 `dd1b15225b7eb4bfebde597a781da069efc2bf2b29a6b9b2c27c9e1380433650`），附 `DBFlow-Portable-2.1.0.zip.sig`（Ed25519，公钥指纹 `f79303c442778781`）。

## v2.0.0 · 2026-12-27 · DBFlow / 豆Flow / dbflow

- **v2.0 起手：隐私与权限中心**：新增 `src/privacy.js`（纯本机、零第三方依赖），面板「系统 → 隐私」与六个 `/api/privacy/*` 接口：本机数据清单（7 类元信息、零敏感正文）、一键导出 ZIP（含逐项清单与 SHA-256，默认不含令牌明文）、分类清除（`CLEAR` 二次确认，保护单实例锁/心跳/令牌）、令牌轮换与 CDP 页面 `setToken` 同步（旧令牌立即失效、响应与审计零明文）、审计轮转 5MB×3（保留 `.1/.2/.3`）。
- **安全边界**：下载接口白名单防路径穿越；清除绝不停止守护或关闭豆包；旧 1.x 版本正则测试放宽为语义化比较以兼容 2.x。
- **测试**：新增 `test/test-v200.js` 7 项行为级测试与 E2E `[28]` 组；分版本 28 组全过、全量 mock E2E 全过。
- **包**：`DBFlow-Portable-2.0.0.zip`（35711184 字节，SHA-256 `35e1fd5ea4bf1e10c03da88c512d375926c0d05c078d3c04b3d2d6e906ee192b`）。

## v1.10.18 · 2026-12-25 · DBFlow / 豆Flow / dbflow

- **自动放行真空根治**：`autoEnhanceTick()` 结束判定加 3 轮滞回（约 1.2~1.5s），修复真机长任务工具等待段 2 秒级运行信号抖动立刻关断 `master` 导致后续授权卡片被静默漏放；返回前实时刷新 `master`/`autoArmed`/`autoPaused`，审计与队列策略不再滞后一轮。
- **自动还原观察窗救援与漏检留证**：自动还原后进入 15 秒 `autoPaused` 观察窗，窗内出现授权卡片立即恢复全开并放行（审计 `rescued:true`，统计 `autoRescues`）；用户手动关闭总开关绝不救回。漏检检测不再因 `master=false` 静默，只排除用户主动关闭，并附 `master`/`autoPaused`/按钮清单。
- **长脚本卡片与巡检提速**：`genericAuthCandidate()` / `authSignalSnapshot()` 上限 `3000 字符 / 8 按钮 → 20000 字符 / 12 按钮`，`dialogContext()` 问句窗口 `1200 → 3000`，安全约束不变；跨会话巡检 `12s → 4s`、切回 `3s → 1.5s`，展开/文本兜底加节流。
- **测试**：新增 `test/test-v11018.js` 7 项行为级测试（vm 加载真实 `pageSide`）；分版本 27 组 184 项、全量 mock E2E 206 项全部通过。
- **包**：`DBFlow-Portable-1.10.18.zip`（35,703,077 字节，SHA-256 `fca18161aa3d53518abd663954f48774aecfea4bc10863ef894df0b1818a493d`）。

## v1.10.17 · 2026-12-25 · DBFlow / 豆Flow / dbflow

- **待确认会话无 `<a href>` 兜底**：`scanPendingChatsDom()` 在会话行没有 `<a href="/chat/...">` 时向上查找 `data-conversation-id` / `data-chat-id` 合成合法站内路径；`openPendingChat()` 相应点击会话容器，保留路径白名单与可见性校验，覆盖豆包列表 DOM 变体。
- **外层启动器回退可观测**：`src/guard.js` 拆出 `outerLauncherPath()`，外层官方 launcher 缺失退回内层时写明确日志并在成功/失败审计记 `fallbackToInner`，便于白屏 / StorageService 循环排障。
- **测试**：新增 `test/test-v11017.js` 5 项与 E2E `[27]` 组 2 项；分版本 26 组 177 项、全量 mock E2E 206 项全部通过。
- **包**：`DBFlow-Portable-1.10.17.zip`（35,701,752 字节，SHA-256 `f8dec4ac788323bc5cca050b5b5c3528e91f8b255240d4f4c43aa967d495763c`）。

## v1.10.16 · 2026-12-25 · DBFlow / 豆Flow / dbflow

- **账号身份可读化**：新增 `src/account-identity.js`（纯本机只读），从登录态快照提取稳定豆包用户 ID（`flow_tea_user_id` 优先，其次 `uid`/`user_id`/`userId`/`doubao_uid`，再回退 cookie `__tea__ug__uid`/`uid_tt`）；`captureAccount()` 未填备注时默认命名由「账号 1 / 账号 2」改为「豆包 <用户 ID>」，同 ID 多份快照按备份时间区分，用户手填备注与自定义名绝不覆盖，拿不到 ID 时保留旧兜底。
- **历史默认名幂等迁移**：`ApiServer.listAccounts()` 一次性把历史「账号 N」补全为可辨识名称并回填 `uid`，不改 cookies/storage、不上传、不伪造；面板账号页输入提示、列表用户 ID 展示与首页「账号健康」卡当前用户 ID 同步优化，`probeLoginState()` 优先读取 `flow_tea_user_id`。
- **测试**：新增 `test/test-v11016.js` 5 项；`test-v11015.js` 去掉硬编码期望版本；分版本 25 组 172 项、全量 mock E2E 204 项、版本一致性校验与零旧称测试全部通过。
- **包**：`DBFlow-Portable-1.10.16.zip`（35,701,183 字节，SHA-256 `53b5de672f3db79a08b1063d1cdae77c72bc100e867aeb64bd4b3b4df36a8d59`）。

## v1.10.15 · 2026-12-24 · DBFlow / 豆Flow / dbflow

- **守护长期内存采样**：新增 `src/memory-log.js`，守护首次 tick 写基线、此后每 30 分钟写一条 `{ts,pid,version,rssMB,heapUsedMB,heapTotalMB}` 到本机 `logs/memory.jsonl`，保留最近 72 条（36 小时）、跳过损坏行、失败静默；提供 `summarize()` 计算首末 RSS 与漂移，用于验收「连续运行 24h 内存无持续增长」。
- **GitHub Actions CI 工作流落地**：新增 `.github/workflows/ci.yml`（Windows runner / Node 22 / Edge 路径探测），执行版本与构建同步、全部分版本测试与全量 mock E2E；不构建发布包、不上传产物、不接触真机。因 GitHub 令牌 401 失效，暂本地提交待重认证后推送。
- **测试**：新增 `test/test-v11015.js` 4 项；分版本 24 组 168 项、全量 mock E2E 204 项、版本一致性 13 项全部通过。
- **包**：`DBFlow-Portable-1.10.15.zip`（35,698,554 字节，SHA-256 `8bf58336e5124f7ebc21432241678522b018e6262d9a7aaaa2bc76bd2d116c9e`）。

## v1.10.14 · 2026-12-24 · DBFlow / 豆Flow / dbflow

- **豆包重启/升级冷启动适配自检不误报**：豆包重启或升级后对话页需要时间渲染，v1.10.11 起的自动适配自检在 6 秒首检 + 20 秒重试期间若页面仍空白就会记 `doubao-adapt missing` 并弹桌面通知（2026-12-24 13:58–13:59 豆包重启实测触发该误报，尽管随后渲染完成、面板注入正常且 `dbflow adapt`=ok）。
- `Daemon.handleAdaptReport` 新增冷启动识别：所有已评分对话页均为空白/未渲染完成（`blank >= pages && okPages === 0`）时最多静默等待 3 轮（`adaptPendingMax` 默认 3，20 秒 × 3 = 60 秒），期间只写只读报告，不记失败审计、不弹桌面通知；页面渲染通过后静默记 `doubao-adapt ok`；超过上限仍空白，或页面已渲染但核心选择器确实缺失，仍按原逻辑写审计并发 `adapt` 通知（6 小时节流、附可执行建议）。
- **测试**：新增 `test/test-v11014.js` 4 项；分版本 23 组 164 项、全量 mock E2E 204 项、版本一致性校验全部通过。
- **包**：`DBFlow-Portable-1.10.14.zip`（35,696,349 字节，SHA-256 `9ef92d87ed9ca0b2ce2b5f579b336e2ca8c4aee7ab1be18d57e7e1500d2f85a8`）。

## v1.10.13 · 2026-12-24 · DBFlow / 豆Flow / dbflow

- **inject 源码拆分**：新增 `src/renderer/` 10 个无依赖分片（`00-core` / `01-dom` / `02-auth` / `03-auto` / `04-resume` / `05-enhance` / `06-panel` / `07-render` / `08-events` / `09-api`），全部位于 `pageSide(cfg)` 函数体内、共享同一函数作用域，不引用任何 Node 侧标识符；新增 `src/inject.template.js` 外壳（`'use strict'`、文档注释、外层 `VERSION`、占位行 `/* @@RENDERER@@ */`、`buildInjectScript`、`module.exports`），`src/inject.js` 变为由模板 + 分片拼接生成的产物（仍提交入库、运行时唯一入口）。
- **构建脚本**：新增 `scripts/build-inject.js`（npm 脚本 `build:inject` / `build:inject:check`），按文件名排序拼接分片并整行替换占位行生成 `src/inject.js`；`--check` 校验产物同步（不同步退出码 1）、`--list` 列出分片行数与字节数；拆分前后 `pageSide.toString()` 与 `buildInjectScript(cfg)` 输出逐字节一致（除版本字面量）。
- **版本单一来源适配**：`scripts/version.js` 改为校验/改写模板外层 `VERSION` 与 `src/renderer/00-core.js` 内层 `VERSION`，并新增「`src/inject.js` 与分片构建同步」校验项（6 → 7 项）；`sync` 改完分片后自动重新拼接产物。打包脚本 `scripts/build-win-portable.sh` 不再把 `inject.template.js` 带入发布包。
- **测试健壮性**：全量 mock E2E「每日定时」用例固定使用计算 `HH:MM` 的同一时刻调用 `checkPowerScenarios`，消除恰好跨分钟边界时偶发不匹配（非产品缺陷）。
- **测试**：新增 `test/test-v11013.js` 4 项（分片与模板结构 / 产物与 `buildInjectScript` 输出 / 篡改检出与恢复 / 版本脚本与 npm 脚本接线）；分版本 22 组 160 项、全量 mock E2E 204 项（`.localtest/e2e-v11013-try2.log`）、`check --release` 通过。
- **包**：`DBFlow-Portable-1.10.13.zip`（35,695,956 字节，SHA-256 `42fe19a06a67bfa5aa8da79e3b3ec6dcc74dae685bacc0dee37d5e2f1313d61c`）。

## v1.10.12 · 2026-12-24 · DBFlow / 豆Flow / dbflow

- **守护单实例锁**：新增 `src/instance.js`，`logs/daemon.lock` 排他创建互斥；`cmdServe` 先拿锁再做健康探测，`runDaemon` / `cmdStart` 同样拿锁（同进程幂等）。锁内 PID 存活则拒绝启动并提示「本地服务已在运行」；PID 已死或过期损坏锁自动清理接管；不可写目录降级无锁启动；退出只释放归属自己的锁。修复开机多路拉起在冷启动窗口双双放行、第二个守护回退 47833 形成双守护的问题。
- **看门狗自动恢复改走 `serve`**：不再用 `start`，避免豆包未运行时看门狗触发带调试端口拉起豆包，符合「自动恢复绝不启动/关闭豆包」铁律。
- **启动器冷启动等待加长 + 日志单写**：`companionReadyWaitTicks = 120`（120 × 500ms = 60 秒，原 20 秒；开机冷启动实测可达 41 秒），等待超时只记日志不重复拉起；`launchDaemonDetached` 不再同时传 `DBFLOW_LOG_FILE`，消除每行日志重复写两遍。
- **测试**：新增 `test/test-v11012.js` 3 项（锁单元行为 / 接线静态校验 / 双 `serve` 真进程集成：第二个拒绝退出且无第二端口，`/api/shutdown` 后锁清理）；分版本 21 组 156 项、全量 mock E2E 204 项（`.localtest/e2e-v11012-try1.log`）、`check --release` 12 项通过。
- **包**：`DBFlow-Portable-1.10.12.zip`（35,695,790 字节，SHA-256 `fbc5784fe721076603cfc90cdeea6804ea034bb79c8f032c2190ecabda640132`）。

## v1.10.11 · 2026-12-22 · DBFlow / 豆Flow / dbflow

- **豆包升级自动适配自检**：首次连接或豆包版本变化（含升级后重启重连）后，守护延迟 6 秒在后台只读运行 `adapt.probeAll`，通过则静默写 `doubao-adapt` 审计与 `[适配] 自动自检通过`；未通过先 20 秒后重试一次，仍未通过才写报告、审计并发出通知中心「豆包升级适配异常」（新增 `notify.events.adapt` 事件类别、审计类型标签与设置页开关）。CLI 启动的守护默认开启，`DD_ADAPT_AUTO=0` 可关闭。
- **修复守护常驻期间抓不到新版本**：CDP 掉线（豆包重启/升级）时重置 `readyAnnounced`，豆包回来重新走 `[就绪]` 并调用 `checkDoubaoVersion()`，不再出现「守护一直在跑但豆包升级了版本指纹不更新」。
- **空对话不误报消息节点失效**：`dbflow adapt` 探针新增 `transcriptLen`，新开/空对话（无对话容器或正文为空）时跳过消息节点组并判 `ok`（CLI 显示「当前为空对话（消息节点未校验）」）；只有有正文却 0 个消息节点才判 `missing`，避免桌面快捷方式刚启动就误报。
- **进展指纹剔除自己注入的分叉按钮**：`pageProgressSig` 先去掉「⑂ 从此分叉」文字再归一计时，按钮异步注入/消失不再让进展指纹抖动。
- **测试**：新增 `test/test-v11011.js` 7 项；`test-v197.js` 同步 6 类事件；分版本 20 组 153 项、全量端到端 204 项（`.localtest/e2e-v11011-try4.log`）、`check --release` 12 项通过。
- **包**：`DBFlow-Portable-1.10.11.zip`（35,693,337 字节，SHA-256 `beeb84f7a8ef95c211cb7a03c5eb9e0650666252173df2b731edb196c4a79efe`）。

## v1.10.10 · 2026-12-22 · DBFlow / 豆Flow / dbflow

- **启动路径统一走官方外层启动器**：真机实测发现直接启动 `D:\Program Files\Doubao\app\Doubao.exe` 会绕过官方 launcher，工具会话内出现页面空白与 StorageService 反复拉起；与用户原先验证正常的桌面快捷方式（外层 `Doubao.exe` + `--remote-debugging-port=9222`）保持一致——`src/guard.js` 新增 `preferLauncherPath`，守护自动拉起与 `Launch-Doubao.vbs` 均优先外层启动器，外层缺失才退回内层，审计与日志记录原始路径。
- **适配自检降噪（空白页/未响应页）**：`dbflow adapt` 探测补齐 `readyState/htmlLen/bodyLen`，空白或未渲染完成判为 `blank`，未响应页单列 `unresponsive`，只给「稍后重试或从桌面豆包快捷方式重开豆包」建议，不再误导用户去改 `src/inject.js`。
- **测试**：新增 `test/test-v11010.js` 3 项；分版本 19 组 146 项、全量端到端 204 项、`check --release` 12 项。
- **包**：`DBFlow-Portable-1.10.10.zip`（35,691,230 字节，SHA-256 `4431b11eb063b6b3aa7c617187a6ced3cc67d4fe7c65b0fb8c5be3b3286e68d1`）。


- **豆包版本升级应对机制**：新增只读适配自检模块 `src/adapt.js` 与 `dbflow adapt` 命令（一键入口 `Check-Doubao-Adapt.cmd`），探测 CDP 版本、面板注入与 7 组 DOM 选择器，分级输出核心命中与可执行建议并落盘 `logs/adapt-report.json`；后台页跳过评分，发送/停止/待确认/进行中指示按状态观测不误报。守护注入成功时自动记录 `Browser` 版本指纹，版本变化写 `audit/doubao-version.jsonl` 与 `[适配]` 日志。
- **升级手册**：新增 `docs/DOUBAO-UPGRADE-PLAYBOOK.md`（升级后三步 SOP、选择器失效映射、真机升级与红线），纳入发布包；已在豆包 147.0.7727.149（Chromium 147）真机只读核验 `dbflow adapt` = `ok`。
- **测试**：新增 `test/test-v1109.js` 7 项；分版本 18 组 143 项、全量端到端 204 项、`check --release` 12 项。
- **包**：`DBFlow-Portable-1.10.9.zip`（35,690,323 字节，SHA-256 `44022c4659a3ef4f3e8a76b6127a17b2b6e24b589f8db42519e027916ad14678`）。


- **自动追问收口放宽（修「该继续却不发」）**：`isManualHardwareReply` 改为「明确物理/设备动作 + 阻塞语境」双条件，新增否定语境（「不是断电或蓝屏」）与引号/文件名豁免，移除 `真人 / 断电 / 锁屏 / 等你 / 完成后再` 等孤立词一票否决；误判锁定后在新回复不再命中时自动解除，不再锁死整轮任务。
- **任务进度卡片穿透**：新版豆包在消息流顶部展示「已处理 11 分 53 秒 核对部署相关状态」进度卡片；自动追问分诊穿透进度卡取最近一条实质助手回复（遇到用户消息停止），并按真实正文长度与结尾 160 字语境分诊，长回复中间的收尾句不再误杀「接下来我继续」。明确反问仍优先跳过，次数/去重/冷却/弹窗/用户输入护栏全部保留。
- **新版豆包适配核验**：豆包 147.0.7727.149（Chromium 147）真机只读 CDP 探针确认输入框、发送按钮、侧边栏 loading、会话链接与面板 API 全部命中，`window.__DBFLOW__` v1.10.8 注入正常。
- **测试**：新增 `test/test-v1108.js` 5 项（5 条真实误判样本、真实现场阻塞与自定义词、进度卡穿透、结尾语境、护栏）；分版本 17 组 136 项、全量端到端 204 项、`check --release` 12 项。
- **包**：`DBFlow-Portable-1.10.8.zip`（35,683,697 字节，SHA-256 `bf5f983ffb45af217967fbf91ec8848e69a398ff79e56b991688fe10a1681ecd`）。

## v1.10.7 · 2026-12-22 · DBFlow / 豆Flow / dbflow

- **绝不关闭运行中的豆包**：`cmdStart`（`Start-DBFlow.cmd` / `dbflow start`）在「豆包正在运行但没有调试端口」时不再关闭旧实例重开，改为只常驻本地服务（serve），保护正在进行的豆包任务与宿主客户端；只有豆包完全没运行时才带 `--remote-debugging-port=9222` 拉起，保留「启动豆Flow 拉起豆包」方向。
- **桌面豆包直启豆Flow**：新增随包 `Launch-Doubao.vbs`，`Set-Doubao-Debug-Shortcut.vbs` 可可逆地把桌面「豆包」快捷方式接入该启动器（备份原 TargetPath / Arguments / WorkingDirectory 到 `logs/doubao-shortcut-orig.txt`，停用一键还原）。点击桌面豆包即先拉起豆Flow 本地服务（`--companion` / serve），再带调试端口启动豆包；若豆包已在运行只激活已有窗口，不杀任何进程，也不依赖后台看护是否存活。
- **测试**：新增 `test/test-v1107.js` 4 项（版本单一来源、start 不关豆包、启动器引擎编译、隔离桌面 enable/disable 还原演练）；分版本 16 组 131 项、全量端到端 204 项、`check --release` 12 项。
- **包**：`DBFlow-Portable-1.10.7.zip`（35,682,601 字节，SHA-256 `30aaf6fbe8ef31b9a74080c971329cde0c68fa7c5eb9c9e4f641149f529a298c`）。

## v1.10.6 · 2026-12-22 · DBFlow / 豆Flow / dbflow

- **启动项 VBS 语法修复（根治 18:36 复发）**：`Enable-DBFlow-Companion.cmd` 生成的用户级启动项 VBS 把 `Option Explicit` 写在了 `Const APPDIR = "..."` 之后，VBScript 报 `800A0400 缺少语句`，循环看护从未真正运行；18:36 伴随/守护/看门狗心跳同停后无人补拉，面板再次出现「本地服务未连接：Failed to fetch」。现改为 Enable 第 1 行输出 `Option Explicit`、第 2 行输出 `Const APPDIR`，随包模板 `DBFlow-Companion.vbs` 删除重复声明。
- **VBScript 引擎编译校验**：新增 `test/test-v1106.js` 3 项，按 Enable 的生成顺序拼出完整 VBS 并调用 `cscript` 真实编译，杜绝同类语法回归；`test-v1105.js` 版本断言改为随单一来源联动。
- **测试**：新增 3 项；分版本 15 组 127 项、全量端到端 204 项、`check --release` 12 项。
- **包**：`DBFlow-Portable-1.10.6.zip`（35,681,938 字节，SHA-256 `8f9479d83d4da7a7bdc1c6eb675fefd1d6dd7dbcff3cc295caa937d29e47f098`）。

## v1.10.5 · 2026-12-22 · DBFlow / 豆Flow / dbflow

- **本地服务与调试端口解耦**：新增 `dbflow serve` 入口，只常驻本地 API 与守护循环，不检查/关闭/重开豆包；守护在 CDP 不可达时降频重试（`[等待] 无法访问调试端口`），豆包带端口后由 `tick()` 自动注入面板。「本地服务未连接：Failed to fetch」不再由豆包启动方式决定。
- **自动恢复绝不关闭豆包**：常驻监督、伴随、看门狗共用的 `launchDaemonDetached` 由 `start` 改为 `serve`。此前「豆包在跑但没调试端口」时 `start` 会执行「自动关闭旧实例再带端口重开」，可能把用户正在使用的豆包与宿主客户端一起关掉；现在只有用户主动双击 `Start-DBFlow.cmd` 才保留这一显式行为。
- **用户会话级循环看护**：`DBFlow-Companion.vbs` 模板由 Enable 脚本生成启动项，双击立即启动并保留窗口显示心跳核验；VBS 每 8 秒检查 `logs/companion.json`，超过 25 秒未刷新即补拉 `--companion`，封住「会话派生进程树被整体回收」的缺口。`Disable-DBFlow-Companion.cmd` 写 `companion-guard.stop` 让看护干净退出。
- **调试端口可逆设置**：`Set-Doubao-Debug-Shortcut.cmd/.vbs` 幂等给桌面豆包快捷方式追加 `--remote-debugging-port=9222`，原参数备份到 `logs/doubao-shortcut-args.txt`，启用联动开启、停用联动还原；普通权限、无 UAC、不改豆包安装包。
- **背景**：16:10 守护/看门狗/监督/伴随整棵会话派生进程树一起消失，16:13 双击 Enable 只写了「下次登录才运行」的一次性 VBS 且窗口一闪而过，用户重启豆包后 9222 也不通，服务离线无人拉回，页面持续提示本地服务未连接。
- **测试**：新增 `test/test-v1105.js` 6 项；分版本 14 组 124 项、全量端到端 204 项、`check --release` 12 项。
- **包**：`DBFlow-Portable-1.10.5.zip`（35,681,924 字节，SHA-256 `d7836124075a6ac29c966b5a89edc38222679ef18dc24f7ce2152ce0791f8a52`）。

## v1.10.4 · 2026-12-22 · DBFlow / 豆Flow / dbflow

- **双向启动与伴随常驻**：新增 `DBFlowLauncher.exe --companion`，独立互斥 `DBFlowCompanion` 与 `logs/companion.json` 心跳，用 Toolhelp32 只读进程快照探测豆包主进程；豆包在、本地接口不健康、常驻监督也不在时，连续 2 次判定后以 20 秒节流调用 `launchDaemonDetached` 拉起守护并写「[伴随] 豆Flow 已自动恢复」，监督在线时让位。只读枚举，不注入进程、不装驱动、不提权。
- **用户级自启**：新增 `Enable-DBFlow-Companion.cmd` / `Disable-DBFlow-Companion.cmd`，在「启动」文件夹写入/移除静默 VBS（普通权限，无 UAC、无弹窗），随登录拉起伴随；`--stop-companion` 通知伴随退出。桌面不再需要豆Flow 快捷方式，启动豆包即可运行豆Flow；`Start-DBFlow.cmd` 拉起豆包的既有入口不变。
- **停止不误拉**：`--stop-lifecycle` 先写 `logs/companion.pause` 暂停伴随，再通知监督退出并停止守护；`runStart` 成功后删除暂停标记并 `spawnCompanionDetached` 补拉伴随，主动启动一次即恢复随豆包启动的能力。
- **背景**：14:18 起 CDP 与本地接口相继失联，14:28–14:34 监督 5 次「拉起→恢复→再失联」，14:35 后守护/看门狗/监督整棵会话派生进程树一起消失且无任何用户级自启机制把服务拉回来，导致「本地服务未连接：Failed to fetch」隔一段复发；v1.10.3 解决了同树自愈，本版补上用户会话级启动源。
- **测试**：新增 `test/test-v1104.js` 6 项；分版本回归与全量端到端测试见测试清单。
- **包**：`DBFlow-Portable-1.10.4.zip`（35,679,232 字节，SHA-256 `8700e622606073fdaca76a3c1b9c06bf92464f4621e564ef41195554b0ee9e67`）。

## v1.10.3 · 2026-12-22 · DBFlow / 豆Flow / dbflow

- **守护进程掉线根治（常驻监督 + 独立进程名 + 环境清洗）**：① `DBFlowLauncher.exe` 启动守护后常驻监督 `runSupervise`（独立互斥 `DBFlowSupervisor` 与 `logs/supervisor.json` PID 心跳，每 4 秒探测 `/api/health`，连续 2 次不通由 `launchDaemonDetached` 用干净环境重新拉起并等待确认恢复，永不放弃；`--stop-lifecycle` 先写停止标记并等监督退出再停守护）；② 内置运行时改名为 `scripts/runtime/node/dbflow-runtime.exe`（旧包回退 `node.exe`），守护/看门狗经 `process.execPath` 自动跟随，批量结束 `node.exe` 不再误杀；③ 新增 `src/child-env.js` 的 `cleanChildEnv()` 剔除 `NODE_OPTIONS` / `ELECTRON_RUN_AS_NODE` / `NODE_INSPECT*` / `NODE_REPL_*`，`cli.js` / `watchdog.js` / Go `cleanEnv()` 统一清洗；`watchdog.js` 在监督在线时最多让 3 轮（僵死则自己兜底），restart 失败分支按周期节流。
- **背景**：08:39 守护 26892 与看门狗 9576 在同一波被外部清掉，看门狗 3 次拉起均静默失败、随后自身也消失，此后 4 小时无人恢复（无崩溃审计、无停止日志）；v1.10.1 看门狗与 v1.10.2 保活同属一个 node 进程树，共享失效域。
- **测试**：新增 `test/test-v1103.js` 6 项全部通过；分版本 12 组 112 项、全量端到端 204 项全部通过；隔离演练验证常驻监督自动拉起与正常停止通知。
- **包**：`DBFlow-Portable-1.10.3.zip`，35,672,323 字节，SHA-256 `28babef49216ba10ef1828b0d0564b6418c919580ed66f027621722ee27b72bf`。

## v1.10.2 · 2026-12-22 · DBFlow / 豆Flow / dbflow

- **守护进程不掉线加固**：① stdout/stderr 写管道关闭（EPIPE）不再导致连环崩溃——`cli.js` 给两个流挂 `error` 监听吞掉 EPIPE，日志旁路失败不抛出；② 崩溃/未处理拒绝日志改为直接 `fs.appendFileSync` 追加 `launcher.log` 并加一次性守卫（不再用可能已断开的 stdout 写日志），仍记 `daemon-crash` 审计后退出交看门狗恢复；③ 看门狗 10 分钟内重启达上限后不再永久放弃，改为进入 60 秒冷却继续自动恢复；④ 看门狗新增「守护 PID 存活但 `/api/health` 连续 45 秒无响应」的接口卡死判定并重启；⑤ 守护进程每 20 秒检查 `logs/watchdog.json` 的看门狗 PID，缺失/被杀时自动补拉；⑥ 看门狗锁竞争等待最多 12 秒交接、写 `daemonPid` 心跳，拉起新守护成功后继续看守不交棒，消除无人看守空档。
- **测试**：`test/test-v110.js` 增至 9 项全部通过（新增 [I] 守护不掉线加固）；分版本 11 组 106 项、全量端到端 204 项全部通过。
- **包**：`DBFlow-Portable-1.10.2.zip`，35,665,909 字节，SHA-256 `20fc617dc693fb7a320f8817c27e45dee6bac44e7101fdf52d2cf6d7fca99350`。

## v1.10.1 · 2026-12-21 · DBFlow / 豆Flow / dbflow

- **修复：长任务超过 1 小时不再被误判停更重载**：新增 `parseElapsedSec()` 统一解析「已处理 X 小时 Y 分 Z 秒 / Y 分 Z 秒 / Z 秒」（支持 小时 / 时 / 分钟 / 分 / 秒 单位），`liveElapsedTicking()` 改用它——真机任务累计处理时间过 1 小时后文案带「小时」，v1.10.0 只认「X 分 Y 秒」导致 `liveTicking=false`、240 秒后误触发 `page-resync` 重载正在跑任务的页面；进展指纹 `pageProgressSig()` 改为把「已处理 / 共用时 / 用时」后的整段计时（含小时）统一归一为 `#`。
- **守护进程异常留痕**：`cli.js` 启动守护后注册 `uncaughtException`（把 `[崩溃]` 栈写入 `launcher.log`、记 `daemon-crash` 审计后退出）与 `unhandledRejection`（写 `[异常]` 栈），便于事后定位「本地服务未连接」。
- **守护进程看门狗**：新增 `src/watchdog.js`（`cli.js` 在守护就绪后以 detached 进程拉起，每 4 秒检查 `daemon.json` PID 与 `/api/health`）；连续两次确认进程不在且健康不通即判定意外消失并自动 `node bin/dbflow.js start` 重新拉起，写 `[看门狗]` 日志；正常停止（`daemon.json` 删除）或被新守护接管时自动退出；10 分钟内最多 4 次，避免持续崩溃无限循环。解决「本地服务未连接」只能手动重启的问题。 看门狗以 `stdio: ignore` 拉起新守护，新守护按 `DBFLOW_LOG_FILE` 旁路追加 `launcher.log`（`installLogTee`），重启后日志不断档。
- **测试**：`test/test-v110.js` 增至 8 项全部通过（新增 [G] 小时级计时解析与指纹归一、[H] 看门狗决策与崩溃留痕）；全量端到端 **204 项全部通过**（第 25 组新增「1 小时 2 分 3 秒 → 4 秒」计时递增识别与指纹稳定性）；分版本回归 11 组 105 项全部通过。
- **包**：`DBFlow-Portable-1.10.1.zip`，35,664,391 字节，SHA-256 `aafb554600862defd889abe51f1ddcb6cdaab5e5a98c7f8ce3004c6ebd58c15e`。

## v1.10.0 · 2026-12-21 · DBFlow / 豆Flow / dbflow

- **停更自愈防误触发**：页面侧 `autoEnhanceTick` 新增 `liveTicking`（「已处理 X 分 Y 秒」计时递增中）与 `currentBusy`（当前会话自身是否在运行）；守护侧 `shouldResyncPage` 增守卫——计时器还在走（长任务静默段）绝不重载，运行的是别的会话（当前页空闲）也不重载，字段缺失按旧行为；真正停更仍照旧重载恢复。
- **事件驱动页面增强**：注入脚本的 1200ms 固定副作用轮询改为 `MutationObserver`（body 子树，忽略宿主内变更）去抖 220ms + `visibilitychange` 触发 + 2000ms 低频兜底心跳，`teardown` 一并清理。
- **自适应轮询**：守护主循环按状态取间隔——忙碌 400ms（页面任务运行 / 待确认 / 自动化执行）、空闲 1600ms、连续空闲 ≥4 轮退避 2000ms；显式 `cycleMs` 的测试/调试保持固定。基准（模拟页空闲 15s）：tick 84 次/分 → 32 次/分（−62%），Node 进程 CPU 188ms → 47ms（−75%）。
- **优雅退出日志**：`stopGraceful` 写入「[退出] 收到停止请求，正在退出守护进程（豆包客户端保持运行）」，可与外部结束区分。
- **版本单一来源**：新增 `scripts/version.js`（`check [--release] | sync | set`，校验 package / inject×2 / main.go / server.js / cli.js 与发布物 zip·SHA256SUMS·站点本机文件）；新增 `scripts/release-build.sh`（校验 → 打包 → zip 完整性与包内版本核对 → SHA-256 → 追加 `release/SHA256SUMS`）；`package.json` 增 `version:check` / `version:sync` / `release:build`。
- **悬浮球可拖动**：按住悬浮球移动 ≥5px 即拖动（Pointer Events，鼠标 / 触屏通用），松手后位置写入 `localStorage`（`dbflow_fab_pos_v1`）下次打开保持，拖动松手不误触发展开；打开的面板越界时自动改 `fixed` 定位避让并夹紧在视口内（留 8px 边距），拖动中实时跟随、窗口缩放重新夹紧；面板「系统 → 设置 → 悬浮球位置 → 还原位置」清除记忆回右下角 18px；新增页面 API `getFabPos()` / `resetFabPos()`，`teardown` 解绑指针监听。
- **测试**：新增 `test/test-v110.js` 6 项全部通过；全量端到端 **203 项全部通过**（新增第 25 组 4 项、第 26 组悬浮球拖动 4 项 + 优雅退出日志断言）；分版本回归 103 项全部通过；E2E 清理在 Windows 下改用 `taskkill /T /F` 结束整棵测试浏览器进程树，避免残留子进程占住调试端口。
- **包**：`DBFlow-Portable-1.10.0.zip`，35,659,124 字节，SHA-256 `dc99e89fc7184e715497129fa5298fdcbf98960aa3a6ad35732c9266383ea5a6`。

## v1.9.10 · 2026-12-21 · DBFlow / 豆Flow / dbflow

- **模型标签增强**：模型条目新增「标签」内联编辑（逗号分隔、最多 6 个，保存即持久化），页面扫描来的模型可直接打标签并参与筛选；全部无标签时筛选区显示入口提示，不再整块隐藏。
- **降级说明精确化**：主用不可用且未设置备用顺序时说明改为「未设置备用顺序，暂用页面可用的「X」」，仅落到显式备用序号才表述为按备用顺序降级；降级结果面板只展开主用 / 备用 / 最终选中，其余模型折叠计数。
- **短语变量渲染 API 兜底**：`POST /api/phrases/render` 未传 `vars` 时自动注入内置变量（date/time/weekday/account/lastResult），与面板「插入」行为一致，调用方传入的 vars 优先、未知变量保留。
- **本地 API**：新增 `GET /api/config` 只读返回当前配置（POST 仍更新）。
- **测试**：`test/test-v199.js` 扩至 18 项全部通过；全量端到端 **195 项全部通过**（新增第 24 组 24g 模型条目标签内联编辑）；分版本回归 92 项全部通过。

## v1.9.9 · 2026-12-21 · DBFlow / 豆Flow / dbflow

- **模型标签**：每条模型最多 6 个标签（逗号 / 中文逗号 / 空格分隔，去重、限长 12 字），面板按标签显示 chips（含计数）点选筛选，条目展示标签 / 主用 / 备用序号 / 停用；旧存档自动补齐 `tags`。
- **主备降级**：模型可设备用顺序 `backupOrder`（1–99），`设备用` 按钮自动取当前最大+1、重复序号交换保证唯一并取消主用；`降级检查` 仅依据页面扫描到的模型名把清单排成「主用 → 备用升序 → 其余」决策链，主用不可用按序给降级建议，读不到 / 匹配不到如实提示，不调官方 API、不伪造探测。
- **本地 API**：`POST /api/models` 的 `add|update` 支持 `tags` / `backupOrder`，新增 `backup`（设备用序号）与 `decide`（返回 `chain/primaryAvailable/chosen/degraded/reason`）。
- **测试**：新增 `test/test-v199.js` 16 项全部通过；全量端到端 **194 项全部通过**（新增第 24 组 6 项）；分版本回归 90 项全部通过。

## v1.9.8 · 2026-12-21 · DBFlow / 豆Flow / dbflow

- **快捷短语分组 / 搜索**：每条短语带 `group`（默认「默认分组」，旧数据自动补齐）；面板「增强」按分组显示 chips，点选筛选；支持按标题 / 正文 / 分组搜索，多词 AND（最多 8 词）。
- **变量插值**：短语正文支持 `{{date}}` / `{{time}}` / `{{weekday}}` / `{{account}}` / `{{lastResult}}`，从面板「插入」或输入框旁「快捷语」菜单插入时按当前日期 / 时间 / 星期与已启用账号替换，未知变量原样保留。
- **短语导入导出**：`导出 JSON` 生成 `dbflow-phrases/v1` 文件（含 `version` / `exportedAt` / `count` / `items`，不含内部 id）；`导入 JSON` 兼容该格式与短语裸数组，自动 trim、去重（同分组 + 标题 + 正文），单批上限 500 条、文件上限 2MB。
- **暂存队列排序 / 搜索 / 清空**：新增最新优先（默认）/ 最早优先 / 按会话三种排序，下拉切换即时生效；支持按正文 / 会话路径搜索（多词 AND）；新增一键清空。
- **本地 API**：`POST /api/phrases` 的 `add|update` 支持 `group`，新增 `delete-group` / `import` / `replace`；新增 `POST /api/phrases/render`（变量插值）与 `POST /api/phrases/export`（导出载荷）。
- **测试**：新增 `test/test-v198.js` 11 项全部通过；全量端到端 **188 项全部通过**（新增第 23 组 8 项）；分版本回归 79 项全部通过。
- **包**：`DBFlow-Portable-1.9.8.zip`，35,649,974 字节，SHA-256 `0b846d9a6033ad292eec180b20a3c7335089e110ca90f20937f246a928a2f46a`。

## v1.9.7 · 2026-12-21 · DBFlow / 豆Flow / dbflow

- **统一通知中心**：守护进程新增 `emitNotice`（通知总开关 / 桌面通知开关 / 免打扰时段 / 五类事件开关 / 按 key 节流 / 内存保留最近 50 条、面板展示最近 30 条 / 单条与全部已读 / 清空）；优先调用页面 `Notification`（标题「豆Flow」，8 秒后自动关闭），页面通知不可用或被拒时自动降级为悬浮球未读角标 + 面板通知列表（`desktop=false`，不阻塞不丢通知）；免打扰时段（`quietStart` / `quietEnd`，默认 22:00–08:00，支持跨零点，起止相同视为不生效）内普通通知仅记入面板（`quiet`），UAC 待确认 / 登录失效等紧急通知（`urgent`）仍穿透弹出。
- **事件触发点**：授权漏检与授权弹窗自动点击未生效（`missed`，60 秒节流）、豆包登录态失效（`login`，紧急）、检测到 UAC 管理员弹窗（`uac`，紧急）、自动关机/重启命令未成功与未生效自检（`power`，30 秒节流）、自动化任务失败（`automation`，30 秒节流）与自动化 `notify` 步骤。
- **自动化 notify 步骤**：改走统一通知中心，运行日志按实际结果写明中文说明（通知总开关关闭未发送 / 自动化通知事件关闭未发送 / 免打扰时段仅记入面板 / 桌面通知不可用已记入面板 / 通知内容为空 / 守护进程未连接）。
- **本地 API**：`GET /api/state` 新增 `notify`（当前通知配置）与 `notifications`（未读数 / 最近通知 / 免打扰时段是否生效 / 免打扰开关）；新增 `POST /api/notify`（`action=config|update` 更新配置，`action=test` 发测试通知，`action=read` 标记已读，`action=clear` 清空，`action=status` 只读查询）；`quietStart` / `quietEnd` 严格 HH:MM 校验，非法值与未知操作返回 400 且不改动已保存配置。
- **界面**：首页新增「通知中心」卡片（未读数、状态说明、最近 2 条、全部已读、通知设置）；设置页新增「通知与免打扰时段」（通知总开关、桌面通知、免打扰时段开关、开始/结束时间输入与保存、五类事件开关、测试通知输入与发送、全部已读 / 清空、未读与免打扰状态行、最近通知列表每条可标已读）；悬浮球有未读通知时显示数量角标（超过 99 显示 `99+`）；顶部提示条在有未读通知且无更高优先级提醒时显示「有 N 条未读通知 · 全部已读」。
- **测试**：新增 `test/test-v197.js` 13 项全部通过；全量端到端 **180 项全部通过**（新增第 22 组 15 项）；分版本回归 68 项全部通过。
- **包**：`DBFlow-Portable-1.9.7.zip`，35,644,849 字节，SHA-256 `68192cc636fb53aa7ba1faf802b2ca6b8257beb098a2cd79e5ca41fc6786204c`。

## v1.9.6 · 2026-12-21 · DBFlow / 豆Flow / dbflow

- **运行态检测加固**：真机长任务 / 工具执行等待段停止按钮（`chat_input_local_break_button`）会被豆包隐藏，导致顶部胶囊在「待命」与「任务×1」之间跳动、误报待命；`pageRunSignal()` 新增侧边栏旋转指示器 `[data-testid="conversation-list-v2-status-loading"]` 与「已处理 X 分 Y 秒」计时每秒递增兜底（停住/消失 6 秒后失效）；`countRunningTasks()` 新增 `loading` 字段并以 `current=max(页面信号, loading 会话数)`、`count=current+pending` 上报，守护进程 `runtime.pageRunningCount` 同步准确。
- **自动追问「继续执行」分诊**（仍自动发送，无确认步骤）：守护进程新增纯函数 `classifyResumeReply`，只对明确停止/中断（`stopped`）、明确续写（`partial`）、明显半截（`cut`：逗号/冒号/顿号/省略号/左括号结尾或代码块/括号未闭合）及任务刚停且 ≤200 字的弱提示词回复发「继续执行」；已答完（`done`）、反问/等用户选择（`ask-user`，含以问号结尾）、收尾客套（`closure`）与普通完整答复一律跳过并只记一条跳过日志；读取回复文本时剔除注入的分叉按钮文案「⑂ 从此分叉」。
- **漏检告警降噪**：总开关关闭 / 任务结束自动还原的暂停期间不再写 `auto-allow-missed` 审计与「授权漏检」日志。
- **测试**：新增 `test/test-v196.js` 7 项全部通过；全量端到端 **165 项全部通过**（新增第 21 组 5 项）；分版本回归 55 项全部通过。
- **包**：`DBFlow-Portable-1.9.6.zip`，35,637,730 字节，SHA-256 `12044abafd35a26949eabc826a0102025f6657961c166c3721dea8839656d6cb`。

## v1.9.5 · 2026-12-21 · DBFlow / 豆Flow / dbflow

- **账号登录态健康检查**：注入页新增 `probeLoginState()`（登录失效弹窗 → `expired/login-lost-dialog`；有聊天输入框 → `ok/composer-visible`，近 3 分钟有 401 时标 `composer-visible-401`；无输入框时按登录页路径 `login-page-url`、登录表单文案 `login-page-form`、401 迹象 `http-401` 判失效，其余 `unknown`；`uid` 从 `localStorage` 读取）与 fetch/XHR 401 观察器（只记最近 6 条 `{at, url}`，不改请求）；守护进程约每 10 秒检查一次（`classifyLoginProbe` + `checkLoginHealth` / `applyLoginHealth`），边沿处理：首次失效写 `login-expired` 审计、触发 `login-expired` 事件与日志，持续不重复，`unknown` 不解除也不误报，恢复写 `login-restored` 审计与日志；`/api/state` 新增 `accountHealth`（状态/原因/证据/uid/时间戳），`/api/accounts` 新增 `health` 立即检查动作。
- **切换账号前自动快照**：`switchAccount` 恢复目标账号前自动保存当前页面（cookies/storage/uid/url），无页面、切当前账号、登录态失效时跳过；当前账号与激活账号 uid 一致或为快照槽位时更新激活账号，否则另存/覆盖「切号前自动快照」槽位并设为激活；写 `account-auto-snapshot` 审计与日志，失败不阻断切换；账号条目新增 `autoSnapshotAt` / `updatedAt`。
- **账号导出格式版本化**：导出明文载荷新增 `version: 1`、`exportedAt`、`count`（`format` 仍为 `dbflow-accounts/v1`，外层加密信封不变）；导入兼容无 `version` 的旧版 v1 文件，未知 `format` / `version` 明确拒绝。
- **界面与审计**：首页状态台新增第 6 张卡「账号健康」；账号页新增登录态健康卡与「立即检查」按钮，账号条目显示 uid 与切号前自动快照时间；审计类型新增「登录已恢复」「切号前自动快照」，审计中心新增「登录失效」筛选项（共 15 项）；审计汇总新增 `loginRestored`。
- **测试**：新增 `test/test-v195.js` 6 项全部通过；全量端到端 **160 项全部通过**（新增第 20 组 7 项）；`test-v194` / `test-v193` / `test-v192` / `test-v191` / `test-v19` 无回归。
- **包**：`DBFlow-Portable-1.9.5.zip`，35,635,461 字节，SHA-256 `425dcf2c5ac4d053b990b1c9fcba1050e2f4c809db2ffe7a45325ea655e93a8d`。

## v1.9.4 · 2026-12-21 · DBFlow / 豆Flow / dbflow

- **多会话待确认队列（默认关闭）**：`/api/state` 新增 `pendingQueue`（待确认会话、href、等待秒数、当前会话、忙碌状态）；首页新增「待确认队列」卡片（列表、等待秒数、当前会话标记、每条「前往」、队列设置入口）；增强页新增队列配置（开关、等待秒数默认 20 可设 5~600、最小切换间隔默认 30 可设 10~3600、今日切换次数）；守护进程策略：等待满才纳入候选、等待最久的优先、限频、同会话 300 秒冷却、页面忙碌（生成中/自动化运行中）绝不打断并记 `queue-switch-deferred`，成功切换记 `queue-switch` 审计与日志；审计中心新增「待确认队列切换」筛选项（共 14 项）。
- **会话搜索与导出**：会话页新增搜索框（空格分词最多 8 个需同时命中，匹配标题/标签/账号/消息正文，显示命中数与上下文片段）、标签与收藏（★）chips 筛选、标签编辑（归一化去重、单个 ≤20 字符、最多 12 个）、收藏、单条 Markdown 导出与按当前筛选批量导出；`/api/sessions` 新增 `search` / `update` / `export`，`/api/state` 新增 `sessionTags`；旧会话数据自动补齐 `tags` / `favorite` 不丢历史。
- **页面停更自愈**：针对真机发现的「消息流停更后审批面板不挂载、桌面端没有任何允许按钮」问题，注入页按增强节拍上报消息区进展指纹（剔除计时器文本）；守护进程在运行中 + 无候选按钮 + 指纹连续 `resyncStuckSec`（默认 240 秒，可设 0 关闭或 60~3600）不变 + 冷却 `resyncCooldownSec`（默认 600 秒，60~7200）外时重载页面重建会话，写 `page-resync` 审计与「页面自愈」日志，恢复后照常自动放行。
- **加固**：`/api/enhance` 数值字段只接受真实有限数字，`null`/空串/布尔值不再被当成 0 夹紧覆盖已保存配置。
- **测试**：新增 `test/test-v194.js` 13 项全部通过；全量端到端 **153 项全部通过**（新增 9 项）；`test-v193` / `test-v192` / `test-v191` / `test-v19` 无回归。
- **包**：`DBFlow-Portable-1.9.4.zip`，35,630,169 字节，SHA-256 `c65d42567d86f8b6b44bfc86a300888ec5cf1eedee5570f4d337c9ed00913f84`。

## v1.9.3 · 2026-12-21 · DBFlow / 豆Flow / dbflow

- **对外命名**：产品名 **DBFlow**，中文名 **豆Flow**，命令行 / 包名 / 脚本别名 **dbflow**；不再混用其他旧称、代号或缩写。README / 文档标题使用 `DBFlow`，中文介绍首句写「豆Flow（DBFlow）」，历史文档与站点中的旧称字样一并清理；历史安装包全部归档保留（不删除），文件名为 `DBFlow-Portable-<版本>.zip`。
- **包与入口**：`package.json` 名称改为 `dbflow`、`bin.dbflow → bin/dbflow.js`；CLI 帮助首行「豆Flow（DBFlow）v1.9.3 …」，命令为 `dbflow start|stop|attach|status|set|doctor`；环境变量为 `DBFLOW_*`（`DBFLOW_HOME` / `DBFLOW_CDP_PORT` / `DBFLOW_API_PORT` / `DBFLOW_API_HOST` / `DBFLOW_CDP_HOST` / `DBFLOW_API_BASE` / `DBFLOW_TARGET` / `DBFLOW_LAUNCHER`），不再保留旧前缀。
- **健康检查**：`/api/health` 返回 `{ ok, app: 'dbflow', product: 'DBFlow', name: '豆Flow', version }`；守护与启动器只认 `app === 'dbflow'`。
- **启动器与脚本**：Go 原生启动器改名 `DBFlowLauncher.exe`（本版用 Go 1.23.4 重新编译，版本号 1.9.3，数据目录 `%APPDATA%\DBFlow`、健康探测 `dbflow`、脚本路径 `scripts/bin/dbflow.js`）；便携包入口 `Start-DBFlow.cmd` / `Stop-DBFlow.cmd`、标记 `DBFlow.portable`；产物 `DBFlow-Portable-1.9.3.zip`。
- **数据目录与迁移**：默认数据目录改为 `%APPDATA%\DBFlow`（macOS `~/Library/Application Support/DBFlow`，Linux `~/.dbflow`）。首次以新目录启动且新目录尚无 `db.json` 时，自动从历史数据目录只读复制一份（`db.json` / `accounts` / `audit` / `exports` / `token.txt`，排除 `logs`、`updates`、`daemon.json`），旧目录原样保留不删；守护进程日志输出 `[数据] 已从旧版数据目录自动迁移到 …（旧目录保留，未删除）`。
- **页面运行时**：注入全局改为 `window.__DBFLOW__`，面板宿主与样式/增强条/短语菜单 id 为 `dbflow-*`，localStorage 键为 `dbflow_*`，审计与账号导出文件名/格式为 `dbflow-*`；About 卡片显示「豆Flow」与版本号，移除代号字样。
- **测试**：新增 `test/test-v193.js`（5 项：包名/入口/描述、三处版本一致与脚本产物命名、健康字段与 CLI 帮助、旧数据目录只读迁移、可发布内容零旧称）全部通过；全量端到端 144 项全部通过；`test-v19` / `test-v191` / `test-v192` / `test-guard-selfheal` 无回归。
- **包**：`DBFlow-Portable-1.9.3.zip`，35,583,714 字节，SHA-256 `c11f420780f980431731b37842f5228caeb79520f634b29dc574b8d54435d187`。

## v1.9.2 — 2026-12-21 · 自动化 2.0（引擎升级 + 模板库 + 导入预览 + 事件触发）

- **背景**：回到 `docs/ROADMAP.md` 的 v1.9 主线——自动化 2.0 引擎升级。旧引擎只有固定顺序步骤、无等待条件/分支/重试/变量；导入直接落库无预览；没有模板库；触发事件只有 4 个。
- **新增步骤**：
  - `waitFor`：等待文本/选择器「出现（appear）或消失（disappear）」，带 `timeoutMs`（100~300000，默认 30000）与 `intervalMs`（100~10000，默认 500）；超时明确报「等待超时（文本/选择器 …）」。
  - `condition`：按页面文本/选择器命中执行 `then` / `else` 嵌套步骤（递归校验与白名单归一化，嵌套深度上限 4）。
  - `webhook`：仅 `https`（仅本机调试允许 `http://127.0.0.1`）；GET/POST；超时默认 10s（上限 30s）；响应读取上限 4KB；限流：每分钟最多 30 次、最小间隔 200ms；`redirect:'error'` 防跳转泄漏。
  - `notify` 升级为真实页面 `Notification`（页面不可用时降级记录，不伪造成功）。
- **任务级能力**：`timeoutMs` 总超时（0~1800000，0=不限）；`retry {count:0~5, delayMs:0~60000}` 失败整任务重试并留日志（↻ 重试第 N 次）；`onError: stop|continue` 与步骤级 `continueOnError` 容错继续（结果标 ⚠）。
- **变量插值**：`{{date}}` `{{time}}` `{{datetime}}` `{{weekday}}` `{{task}}` `{{account}}` `{{lastResult}}`；未知变量原样保留，不扩大注入面。
- **触发增强**：事件新增 `uac-pending` / `uac-cleared` / `doubao-offline` / `doubao-online` / `login-expired` / `idle`（uidle：连续空闲≥60 秒触发一次；登录失效：页面弹窗出现登录失效/重新登录提示时审计 + 触发，仅状态翻转发一次）；定时支持 `tzOffsetMin` 时区偏移（-720~840）与 `missPolicy: skip|run-once` 错过补偿（计划时间过去超过 2 分钟视为错过：skip 跳过并留日志 / run-once 补跑一次）。
- **模板库 / 导入预览 / dry-run**：内置 10 个模板（每日简报、每日会话备份、手动账号快照、切换后快照、夜间/早晨主题、每小时活动提醒、每日免打扰、页面就绪检测、每周会话归档），API `templates` / `template-save`（默认停用）；`import-preview` 只校验比对不落盘，区分「可新增 / 无效 / ID 重复」；前端导入前弹确认预览；任务「预览」按钮（`dryrun`）只渲染变量与步骤计划、不触碰页面。
- **安全加固**：任务/步骤归一化改为字段白名单（未知字段如 `onerror/onclick` 一律剔除）；嵌套步骤递归校验；导入格式升级 `dbflow-automation/v2` 并向下兼容 v1 任务 JSON。
- **界面**：自动化页新增「模板库」「预览」按钮与模板列表；页脚说明补全新事件/步骤/变量；审计类型新增「登录失效」并纳入首页 30 分钟异常聚合告警。
- **测试**：新增 `test/test-v192.js`（11 项：校验/白名单/变量/时区/错过/模板校验/执行分支/重试/onError/总超时/事件/错过补偿/预览/模板保存）全过；全量端到端 144 项全过（新增自动化 2.0 真机 mock 页面链路测试）；`test-v191/test-v19/test-guard-selfheal` 无回归。
- **包**：`DBFlow-Portable-1.9.2.zip`，35,637,760 字节，SHA-256 `6e1a4b15076cb686a079cb222203515cdc962c99b7b9e4a4c64e60c018b7ead6`。

## v1.9.1 — 2026-12-21 · 按计划表落实可靠性加固（R1/R2/R3/U3）

- **背景**：按 `docs/ROADMAP.md` 与 `docs/releases/v1.9-prep.md` 的既定优先级，把 v1.8.8「豆包消失」/ 关机 exit 5 / 启动闪退三起事故暴露的可靠性缺口系统性补上。v1.9.0 交付的是用户临时插队的任务计数与关机误判修复；本次回归计划表主线。
- **R1 · 首页豆包健康卡**：首页状态台从 4 张卡扩为 5 张，新增「豆包健康」卡——运行中/未运行/未知 + 最近检测时间 + 累计自愈次数 + 上次拉起结果（成功/失败）+ 自动拉起开关状态 + 最近错误。数据直接读 `/api/state` 的 `doubao` 字段（`guard.status()`），与电脑页一致；让「豆包又没了」在首屏一眼可见。
- **R2 · 自愈链路健康自检**：新增只读自检（首页「自愈自检」按钮 → `/api/doubao {action:'selftest'}`）。用注入的 mock 构造临时守护实例，模拟 CDP 断开（`checkFn` 返回 false），验证守护在「豆包不可达」路径上仍走到拉起逻辑——正是 v1.8.8 死锁回归的点。拉起用 mock `launchFn` 只记录不真启动，**绝不真杀豆包、不影响运行任务**；结果写 `guard-selftest` 审计（成功/失败可追溯）。
- **R3 · 异常聚合告警条**：`/api/state` 新增 `audit.issues/issueCounts/windowMin`，聚合最近 30 分钟的放行失败、授权漏检、续接/追问失败、关机未生效、豆包拉起失败、自检失败等异常。首页顶部黄底告警条显示「最近 30 分钟有 N 项异常」及分类计数，点「查看审计」直达审计页并自动筛选首个异常类型。
- **U3 · 审计中文可解释**：审计项把 `rule=/label=/method=` 等英文 key 改为中文可读标签——命中规则 / 按钮「…」/ 点击方式（dom→页面直点、mouse→鼠标点击、key→键盘回车）/ 后台页面 / 原因 / 错误 / 已尝试 N 种方式 / 候选按钮 / 页面信号 / 耗时；审计筛选新增「豆包自愈」「自愈自检」两项。回答「为什么放行/为什么没点」不用再翻日志。
- **验证**：新增 `test/test-v191.js`（6 项针对性检查，含 mock 断连仍拉起的行为验证）全过；全量 mock 端到端测试 143 项全过（新增自愈自检 API 链路项）；更新首页 4→5 卡、审计中文标签、v1.9 二次确认相关断言。
- **包**：`DBFlow-Portable-1.9.1.zip`，35,628,365 字节，SHA-256 `182e9a16ab3b3617b04da72f96dc0b023247dd25066a3da61ae63ef8d9968b85`。

## v1.9.0 — 2026-12-21 · 任务计数修正 + 空闲关机防误判 + 明显开关与提醒

- **背景（同一条因果链）**：用户反馈「开了两个任务只显示一个」+「有任务时电脑仍被 5 分钟空闲关机关掉」。根因是页面任务检测 `detectRunning()` 只返回布尔：① 多任务只算 1 个；② 切会话/渲染卡顿/授权弹窗瞬间漏判时，`pageRunning=false` 被误判为"空闲"，连续 5 分钟后触发真关机（审计 `auto-shutdown-scheduled reason=idle` 已确认 08:53 那次真机执行成功）。
- **任务计数：布尔 → 数量**：
  - 页面侧抽出 `pageRunSignal()`（当前会话运行 0/1），新增 `countRunningTasks()` = 当前会话运行信号 + 侧边栏"待确认"徽标数（其它会话挂起等待授权的任务）；`autoEnhanceTick()` 返回 `count/pending`。
  - 守护进程改为维护 `pageRunningCount`、`pendingConfirmCount`（所有页面累加），`active` 判定纳入任务数量与待确认；`server.js` state 新增 `pageRunningCount/pendingConfirmCount/totalTasks`，面板 `taskCount()` 用真实数量（对旧守护进程保留布尔兼容）。
- **空闲关机防误判**：
  - `checkPowerScenarios()` 的 `active` = 引擎任务数 + 页面任务数 + 待确认数 + 页面布尔，任一 > 0 都算忙；一旦变忙立即清零空闲计时。
  - 新增"关机前二次确认"：空闲满 N 分钟后需连续 `idleConfirmTicks`（默认 6 个 tick，约 30 秒）都判定空闲才真正安排关机，中途任一 tick 检测到任务即清零——覆盖漏判场景。新增审计 `auto-shutdown-idle-confirmed`。
- **明显开关与关机提醒**：
  - 「电脑」页场景 3 从纯数字框改为**醒目开关**（`pc-idle-enable`，开=恢复上次分钟数或默认 5，关=0）+ 分钟精调；开启时黄底卡片 + "已开启"标签常驻，首页同步显示空闲关机状态条。
  - 顶部提示条新增**⏻ 关机倒计时醒目横幅**（闪烁电源图标 + 剩余秒数 + 触发场景 + 「立即取消」按钮），优先级仅次离线；倒计时不再"不知不觉"。
- **验证**：新增 `test/test-v19.js`（7 项针对性检查）全过；`test/test-guard-selfheal.js`（5 项）无回归；全部源文件语法检查通过。

## v1.8.8 — 2026-12-21 · 修复「豆包消失后不自愈」的守护死锁

- **根因**：`daemon.tick()` 把 `guard.tick()`（豆包关闭自动拉起）放在主 `try` 块末尾、紧跟在 `await listTargets()` 之后。豆包一旦退出/调试端口不可达，`listTargets()` 抛错直接跳到外层 `catch`，`guard.tick()` 永远执行不到——于是「豆包活着时才检测，豆包死了反而检测不到」，自动拉起形同虚设。这正是用户反馈「豆包起来了又消失、再也不启动」的根因。
- **修复**：
  - `daemon.tick()` 将 `guard.tick()` 移到主 `try` 之前独立执行，确保 CDP 不可达时豆包自愈照常运行；`tick` 末尾的重复调用移除。
  - `cdp.listTargets()` 的 `fetch` 增加 `AbortSignal.timeout(1500)`，避免调试端口半开/无响应时永久挂起把 `tickBusy` 锁死、导致整个守护循环（含自愈）停摆。
- **验证**：新增 `test/test-guard-selfheal.js`（不依赖浏览器），5 项断言全过：源码结构（guard 在 listTargets 之前 / fetch 带超时）+ 行为（CDP 抛错时 guard 仍执行、豆包关闭触发拉起、tickBusy 复位）。真机重启后确认豆包 12 进程稳定运行、2 页注入、`launchCount=0`。
- **说明**：本次另排查出豆包客户端自身存在 GPU 进程反复 `exit_code=5` 崩溃、自动升级后退出等行为，属豆包安装包内部问题，本工具不改豆包安装包；guard 死锁修复后，无论何种原因退出都能自动重新拉起。

## v1.8.7 — 2026-12-21 · 修复「后台进程关机被拒（exit 5）」+ 正式安装升级到守护版

- **根因**：v1.8.6 让关机结果可观测后，真机在 5 分钟空闲关机时审计出现 `auto-shutdown-failed code=5`（拒绝访问），机器未关。定位到 Windows 上从后台守护进程调用 `shutdown.exe /s /f /t 0`（立即关机）会被系统以退出码 5 拒绝；同样的命令带短延时（`/t 8`、`/t 600`）则正常返回 0。与 `/f` 无关（`/s /f /t 600` 干净重测返回 0）。
- **修复**：`buildPowerCommand()` 中 Windows 关机/重启由 `/t 0` 改为 `/t 8`——让 shutdown.exe 正常注册关机，同时保留 8 秒取消窗口（`shutdown /a`）。
- **自检重试死代码修正**：`checkPowerResult()` 原重试条件 `!st.lastFireForce` 在 `forceShutdown` 默认开启时恒为 false，从未真正重试。改为按「本轮是否已重试过」判断，确保关机未生效时补一次强制动作。
- **可观测增强**：exit 5 时日志追加明确指引（确认升级到含 `/t 8` 的版本、检查安全软件/组策略），不再只有一句笼统失败。
- **部署修复**：本机此前开机运行的仍是 D 盘 v1.6.2 旧版（无豆包自动拉起守护），07:53 豆包掉线后 launcher 因「daemon 活着」跳过拉起，豆包再没启动。将正式安装升级到 v1.8.7（含 guard：每 5 秒检测豆包、掉线自动拉起），并保留 v1.6.2 备份于 `.localtest/d-backup-v162`。
- **保持不变**：只 CDP 注入与页面真实交互；不提权、不自动点 UAC；UAC 只提醒不阻断放行；跨会话巡检、现场硬件待办不追问、紧急暂停不回归。
- **验证**：可撤销探测确认 `shutdown /s /f /t 7200` 返回 0 可注册关机、`/a` 取消成功无残留；升级后 v1.8.7 / 豆包 5 进程 / CDP 9222 / 双页面注入 / guard `autoRestart=true,running=true` 全部就绪；未主动触发真实关机以免打断当前会话（昨晚用户确认的 5 分钟空闲关机已真机关机成功，会话因此中断）。
- 产物：`release/DBFlow-Portable-1.8.7.zip`，35,466,904 字节，SHA-256 `32d5f93fdebecfee19769c2984a49cc340c9d800d2f7ad56c413787fafd6cae8`。

## v1.8.6 — 2026-12-20 · 修复「10 分钟空闲关机不生效」

- **根因**：真机日志两次出现「已执行系统关机（shutdown）」，但机器连续开机 1 天 12 小时、`shutdown /a` 报 1116（无挂起关机）。`src/power.js` 的 `fireShutdown()` 用 `stdio:'ignore'` 吞掉 `shutdown.exe` 退出码与错误输出、只监听 spawn 的 `error` 并**无条件**打印成功；且关机命令不带 `/f`，Windows 上应用设置「阻止关机」原因时桌面会停在确认界面，`shutdown.exe` 退出码为 0 但机器永不关机。守护进程也没有事后校验，于是每 10 分钟静默重复一次无效动作。
- **强制参数**：`buildPowerCommand()` 支持 `opts.force`，Windows 关机/重启带 `/f` 强制关闭阻止关机的应用；新增 `power.forceShutdown`（默认开启）与「电脑」页开关，可经 `/api/power` 持久化，不影响睡眠/休眠/锁屏与其他平台。
- **结果可观测**：`fireShutdown()` 捕获 stdout/stderr 与 `close` 退出码，非 0 时写 `lastError`/`lastFireCode`/`lastFireError`、打日志并回调守护进程写 `auto-shutdown-failed` 审计；只有退出码 0 才打印「已执行系统…（shutdown /f，退出码 0）」。`/api/state` 暴露结果字段，「电脑」页在动作未生效时显示明确告警。
- **自检 + 一次强制重试**：守护进程 `checkPowerResult()` 在上次动作发起 90 秒后若仍在运行，即判定关机未生效：写 `auto-shutdown-failed` 审计与 `[电脑] 关机未生效` 日志、以 `/f` 自动重试一次并写 `auto-shutdown-retry`；强制后仍不生效则提示检查应用/系统策略并停止重试，避免无限循环。审计中心新增「关机未生效」筛选项（11 个），首页状态台计入今日关机失败次数。
- **保持不变**：只 CDP 注入与页面真实交互；不提权、不自动点击 UAC；UAC 仍只提醒不阻断自动授权、只暂停自动电源动作；豆包守护自动拉起、跨会话巡检、现场硬件待办不追问、紧急暂停不回归。
- **测试**：新增 [17k] 组 6 项（假 spawn，绝不真关机），**142 项端到端测试全部通过**。
- **真机验证**：升级后只读核对 1.8.6 / `forceShutdown` / 结果字段 / 双页面注入 / 审计 11 个筛选项；可撤销探测确认 `/s /f /t 0` 形态命令可被系统接受（`/s /f /t 7200` 后立即 `/a` 取消）；停止零残留、3 账号保留、重启保持运行。未主动触发真实关机以免打断当前会话与任务。
- 产物：`release/DBFlow-Portable-1.8.6.zip`，35,466,581 字节，SHA-256 `d88a74bd977a16e4697f628fb4de9462599481e269378c881f38b4bb0cd2cc0c`。

## v1.8.5 — 2026-12-20 · 彻底解决「授权没有自动放行」

- **根治跨会话漏放行**：真机定位到豆包桌面端只渲染当前打开的会话，侧边栏标了「待确认」的会话（`conversation-list-v2-status-pending-confirmation`）里的授权卡片根本不在 DOM 中；旧版只扫当前页面按钮，这类授权永远不会自动放行且失败静默。新增 `findPendingConfirmChats()` + 守护进程 12 秒巡检：自动展开侧边栏、真实点击打开待确认会话、写 `chat-patrol` 审计，下一轮放行卡片，处理完切回原会话。增强页可开关（默认开启），受免打扰总开关统一控制。
- **通用结构化兜底识别**：`genericAuthCandidate()` 不再依赖按钮文案白名单、弹窗 role / fixed 定位 / 类名 / 文本长度上限，只认「授权等待信号 + 成对按钮（拒绝 + 非拒绝）的紧凑卡片」；换文案、换 DOM、超长正文都能覆盖，黑名单仍检查全文。
- **漏检可观测**：`authSignalSnapshot()` 在「有授权信号与拒绝按钮、但识别不出允许按钮」时写 `auto-allow-missed` 审计（附信号与按钮快照）并打 `[授权漏检]` 日志；判定限定卡片容器内信号、非黑名单、总开关开启，60 秒节流。审计中心新增「授权漏检」「跨会话巡检」筛选项（10 个），首页显示今日漏检/巡检次数。
- **保持不变**：只 CDP 注入与页面真实交互，不改安装包；UAC 只提醒不阻断；豆包守护自动拉起不受影响；紧急暂停不回归；点击后确认卡片消失才记 `auto-allow`，不伪造成功。
- **测试**：新增 [17j] 组 7 项（待确认徽标、巡检打开、非白名单按钮通用兜底、徽标消失、漏检留证、增强页开关、总开关停用）；**136 项端到端测试全部通过**。
- **真机验证（升级后自动发生）**：`[跨会话巡检] 发现待确认会话「斐讯盒子T1备份与刷固件」，已打开以放行授权` → 自动放行该会话卡住的终端授权卡 → `[跨会话巡检] 授权处理完毕，已切回原会话`；审计写入 `chat-patrol` 与 `auto-allow`。核验 /api/health 1.8.5、双页面注入、待确认徽标消失、当前会话切回、审计 10 个筛选项、`autoAllowMissed=0`；停止零残留、3 账号保留、重启保持运行。
- 产物：`release/DBFlow-Portable-1.8.5.zip`，35,463,579 字节，SHA-256 `c40f7cccf66f9d2b327b26999e5cdc4281fc47fa225f1f13daacc0f4a5e7cc8a`。

## v1.8.4 — 2026-12-20 · 超长授权卡片放行修复 + 现场硬件待办不追问

- **修复「长文本授权卡片不自动放行」**：本机实测定位到豆包把整篇 Markdown 文档（4576 字符）塞进确认卡时，`dialogContext()` 的 4000 字符上限让整张卡片被跳过，「允许一次 Ctrl+Enter」找不到所属弹窗 → 不放行也不认为任务在跑。上限放宽到 20000，改由「授权问句在卡片头部 + 容器内按钮数 1–8 + 强授权语义」结构化约束保证不误判；短卡片逻辑不变，黑名单仍检查全文。
- **修掉连续弹窗的并发边界**：`allowCandidateStillThere()` / `clickAllowCandidateDom()` 接受守护进程传入的候选签名，按签名重新定位按钮；连续出现两张授权卡片时不再被 DOM 兜底误点、不漏记审计。
- **需真人现场操作硬件时不追问**（避免死循环）：回复要求人工断电/上电、拔插电源、解锁屏锁、开 WiFi、连上离线设备、到现场/真人干预等，或命中「等你 / 再告诉我」，立即锁定本轮任务追问并写 `auto-resume-skipped` 审计；仅当用户发新消息或新一轮任务运行信号出现才解除，不会永久停用。检测前置于静止/次数护栏。
- **可补充措辞**：`resume.skipWords`（增强页「现场待办关键词」，逗号分隔）与开关同走 `POST /api/enhance`；审计中心新增「现场待办」筛选项（8 个）、首页状态卡显示今日跳过次数。
- **保持不变**：UAC 只提醒不阻断；紧急暂停不回归；豆包守护自动拉起不受影响；自动放行/续接/追问仍由「免打扰总开关 + 任务运行时自动开启」统一控制。
- **测试**：新增 [1q]/[1r] 超长授权卡片回归与 [17i] 现场待办 6 项；**129 项端到端测试全部通过**。
- **真机验证**：全新解压启动 `/api/health` 返回 1.8.4，真实豆包双页面注入成功；真机页面内同步造 5136 字符授权卡片做只读探测，`findAllowCandidate()` / `probeAuthDialog()` 均正确识别（v1.8.3 返回 null），未产生真实放行或审计；增强页现场关键词输入框与说明可见、审计筛选项 8 个含「现场待办」；停止后 API 关闭、`daemon.json` 删除、账号数据保留，重启保持运行。
- 产物：`release/DBFlow-Portable-1.8.4.zip`，35,459,846 字节，SHA-256 `33366f93665475b2390afa7af8aa59a4c5dcf2e6996c77cba6e3f0b348d4bc8e`。

## v1.8.3 — 2026-12-20 · 任务停下自动追问「继续执行」

- **新增「任务停下自动追问继续」**（增强 → 其他增强，默认开启，可手动关闭）：豆包完成一小节就回复用户、或手机端误碰停止生成留下半截回复时，回复静止后自动发一句「继续执行」让任务接着跑；只走页面真实输入框/发送按钮，不改豆包安装包。
- **识别三类未完成信号**：停止/中断语义（已停止 / 用户中止 / interrupted）、待续语义（接下来 / 下一步 / 第一部分 / 是否继续）、任务运行态刚回落且回复不是收尾语；普通问答不追问。
- **可配置**：增强页可改短语（默认「继续执行」）、静止秒数（默认 8，2–60）、单轮上限（默认 3，1–10）；与开关同走 `POST /api/enhance`，`GET /api/state` 新增 `resume` 配置节。
- **护栏**：仅最近 3 分钟的任务窗口内、回复静止、同一条回复只追问一次、单轮次数上限、发送冷却；用户正在输入 / 有授权弹窗 / 正在生成 / 有「继续生成」按钮时一律不动。自动行为仍由「增强 → 免打扰模式总开关 + 任务/项目运行时自动开启」统一控制，手动关闭总开关即停用。
- **不伪造成功**：发起后下一轮确认页面真的出现该 user 消息，才写 `auto-resume` 审计与今日用量；未确认写 `auto-resume-failed` 并延长冷却。审计中心新增「追问继续」筛选项（共 7 项），首页状态卡显示追问次数。
- **保持不变**：UAC 仍只提醒不阻断页面自动行为；紧急暂停不再回归；豆包守护自动拉起不受影响。
- **测试**：新增第 17h 组 6 项（含同一条回复不重复追问、手动关闭总开关后停用、增强页配置保存）；修复端到端测试 `tickBusy` 快照导致后续 tick 偶发停摆；**120 项全部通过**。
- **真机验证**：全新解压启动 `/api/health` 返回 1.8.3，真实豆包双页面注入成功；增强页可见追问开关与设置、审计筛选项 7 个；停止后 API 关闭、`daemon.json` 删除、账号数据保留，重启保持运行。
- 产物：`release/DBFlow-Portable-1.8.3.zip`，35,457,029 字节，SHA-256 `2ec7d8f8b9ceb5ddb368a3896bf51daa78ce57812bfa025e6e557e27ed1b026c`。

## v1.8.2 — 2026-12-20 · 移除紧急暂停，统一由增强总开关与运行自动开启控制

- **移除「紧急暂停」功能**：v1.8 新增的头部 `⏸` 按钮、首页红色「紧急暂停」按钮、`POST /api/emergency-pause`、`config.emergencyPaused`、`runtime.paused` 与相关提示条 / 胶囊 / 悬浮球暂停态 / 审计筛选项全部删除；自动放行、自动续接、自动化调度与自动电源回归由「增强 → 免打扰模式总开关 + 任务/项目运行时自动开启」统一控制（默认待命、运行中自动全开、结束还原、可随时手动开关），与 WorkDaddy 做法一致。历史审计中的 `panic-pause / panic-resume` 条目仍按原类型名展示。
- **旧配置清理**：读取 `db.json` 时自动删除残留的 `config.emergencyPaused`。
- **保留不变**：豆包守护自动拉起不受影响（豆包自动升级被关闭后仍自动拉起并继续任务）；UAC 仍只提醒、不点击、不提权，并只暂停 / 取消自动电源动作，不阻断页面自动授权与续接。
- **测试**：第 17 组急停用例替换为「移除校验」（无 `paused` / 接口 4xx / 无 `emg-toggle` 按钮）；审计筛选项数量 7 → 6、344px 头部溢出判据改为对照按钮区左边界；**114 项全部通过**。
- **真机验证**：全新解压启动 `/api/health` 返回 1.8.2，两个真实豆包页面注入成功；头部只剩 `✕`、首页无「紧急暂停」、增强页保留总开关与「任务/项目运行时自动开启」、审计筛选项 6 个；旧 `emergencyPaused` 键已清理；停止后 API 关闭、`daemon.json` 删除、账号数据保留。
- 产物：`release/DBFlow-Portable-1.8.2.zip`，35,452,520 字节，SHA-256 `af5930f34c2d941d0dd720a0b61e6496c6cfc797d71de8f0c0d22cf0f9633a55`。

## v1.8.1 — 2026-12-20 · 修复 UAC 弹窗导致自动授权整体停摆（UAC 只提醒，不阻断放行/续接）

- **修复：UAC 待确认期间不再跳过页面自动放行与自动续接**。真实 Windows UAC 弹窗可能来自与豆包无关的其它任务；v1.8.0 在 UAC 期间把自动放行/续接一并暂停，多个任务、项目同时等待页面授权时全部停摆。豆包自身不会替用户关机，用暂停自动授权换「防关机」的收益不成立，现改为：UAC 待确认期间照常自动授权、自动续接，仅保留提示（头部胶囊 / 顶部提示条 / 首页人工待确认 / 悬浮球徽标）与自动电源保护（取消已安排的关机倒计时、暂停新的自动电源动作）。面板文案同步改为「不影响自动授权，已暂停关机倒计时」。
- **修复：没有 UAC 时 UAC 检测误报不可用**。`tasklist /FI "IMAGENAME eq consent.exe" /NH /FO CSV` 无匹配时输出本地化提示（「信息: 没有运行的任务匹配指定标准。」）并以非 0 退出，v1.8.0 把它当作命令失败，每 5 秒回退一次 PowerShell，机器繁忙时 PowerShell 也失败并在 `uac.lastError` 显示「UAC 检测不可用」。现改为只要 tasklist 有输出且不含 `consent.exe` 即判定未弹出；tasklist 完全无输出时才回退 PowerShell。
- **测试**：第 17 组 UAC 用例断言反转并补充状态保持校验（UAC 待确认期间页面授权弹窗仍自动放行、UAC 状态保持 pending），**115 项全部通过**。
- **真机验证**：v1.8.1 解压启动 `/api/health` 返回 1.8.1，两个真实豆包页面注入成功；无 UAC 时 `uac.pending=false` 且 `lastError=""`（不再误报）。UAC 待确认期间自动放行的行为由本地 mock 测试覆盖（真实 UAC 窗口在 1.8.1 启动前已由用户手动关闭）。
- 产物：`release/DBFlow-Portable-1.8.1.zip`，35,453,872 字节，SHA-256 `206bba160aa9c5869806d7bc9574c102fe5c2402c7d69c68f97db93a6f612a6f`。

## v1.8.0 — 2026-12-20 · 看得见的控制台（五组导航 / 首页状态台 / 审计中心 / 黑名单 / UAC 提醒 / 紧急暂停 / 校准中心 / 更新暂存）

- **五组导航 + 首页状态台**：九标签收敛为「首页 / 运行 / 资产 / 自动化 / 系统」+ 叶子子标签，默认打开首页；4 张状态卡（自动授权 / 人工待确认 / 今日防护 / 自动化）、头部状态胶囊（守护 / 豆包 / UAC / 暂停）、顶部提示条与悬浮球状态徽标；344px 无横向滚动；设置内保留「经典九标签」开关与浅/深/跟随系统、字号、密度偏好；`Esc` 关闭面板。
- **审计中心**：`GET /api/audit?limit&type` 读取审计尾部（默认 100 条、上限 500 条）＋ 面板时间线、类型筛选、刷新、导出当前列表；首页最近 5 条事件与今日计数（`state.audit.today`）。
- **放行黑名单**：关键词持久化（`dbflow_block_v1`），命中弹窗不进入自动放行候选也不被探测；面板增删 + API `getBlock/setBlock/addBlock/removeBlock/isBlocked`。
- **Windows UAC 人工介入提醒**：后台检测 `consent.exe`（tasklist 25 秒超时 → PowerShell 回退），只提醒不点击不提权；`uac-pending / uac-cleared` 审计、顶部提示条 / 胶囊 / 首页 / 徽标提示；UAC 期间取消关机倒计时、暂停新的自动电源动作并跳过页面自动放行与自动续接；检测不阻塞主循环、从结束时间节流；检测暂不可用时保留上次待确认状态并标记 `uac.lastError`。
- **紧急暂停**：头部一键暂停 / 恢复（`POST /api/emergency-pause`），停用自动授权、自动续接与自动化触发，取消电源倒计时并持久化（重启保持暂停），审计 `panic-pause / panic-resume`。
- **DOM 校准中心**：12 项选择器登记表逐项显示命中 / 按需未出现 / 未命中与样本，`GET /api/calibrate` 汇总已注入页面，支持重新校准与复制诊断包。
- **更新下载校验与暂存升级**：关于页新增下载并校验、解压到暂存区（`POST /api/update`）；清单仅允许 https（本机 http 调试）、包 ≤300MB、SHA-256 与大小校验、`updates/last-update.json`、ZIP 条目名校验后解压到 `updates/staged-<版本>`；审计 `update-verified / update-staged`，不静默安装。
- **测试**：新增第 17 组「v1.8 控制台」14 项 + 外观 / 经典九标签 / Esc 回归，**98 → 115 项**全部通过；真机验证启停、双页面注入、五组导航、首页 4 卡、审计中心、校准、紧急暂停、真实 UAC 检测与零残留。
- 产物：`release/DBFlow-Portable-1.8.0.zip`，35,453,762 字节，SHA-256 `756ee870cdc6063ac38f5ffc771a63e3ff52afaf870441965512b70eb5f5b26f`。

## v1.7.5 — 2026-12-20 · 安全与健壮性修复（XSS / 子进程错误 / 定时校验 / CORS / LICENSE 入包）

- **修复自动化任务存储型 XSS**：`src/inject.js` 渲染任务副标题时对 `triggerSummary()` 结果做 `esc()` 转义；`src/automation.js` `validateTask()` 校验 `event` 为已知事件名、`weekly.days` 为 0~6 整数数组、`monthly.day` 为 1~31 整数、`id` 仅允许字母/数字/_/- 且 ≤64 字符，`normalizeTask()` 只保留白名单 trigger 字段；旧数据绕过校验直接入库也会被转义为纯文本。
- **补齐子进程 error 监听**：`src/cli.js` 拉起豆包、`src/guard.js` 自动拉起豆包、`src/power.js` 电源动作均监听 spawn `error`；守护进程自动拉起失败回传 `lastError` 与审计，电源动作失败记录 `lastError`，不再因未捕获异常崩溃。
- **Windows 睡眠改走 PowerShell**：`SetSuspendState('Suspend', $false, $false)` 取代 `rundll32 powrprof`，避免开启休眠的机器把「睡眠」执行成休眠。
- **start 检测加固**：新增 `isProcessRunningAsync()`（异步 `tasklist` 2.5s 超时回退 PowerShell），无法确认时也尝试温和关闭旧实例；拉起失败（退出码 12）立即提示。
- **API 安全加固**：令牌比较改为 `timingSafeEqual`；CORS 仅对本地/豆包页面来源回显；检查更新过滤非 https `downloadUrl` 并限制大小；「前往下载」只允许 https。
- **发现任务与 ZIP 加固**：发现请求带 8 秒超时与 1MB 上限、仓库地址仅允许 https（本机调试允许 http）；ZIP 拒绝 `../`、绝对路径、盘符与反斜杠条目名。
- **一次性定时校验**：`scheduleAt` 必须晚于当前时间，过去时间返回 400 且不覆盖已有设置。
- **LICENSE 入包**：便携 ZIP 根目录打入 MIT `LICENSE`。
- **测试**：新增 8 项（第 16 组安全回归 6 项 + 非 https 下载过滤 + 一次性定时校验），**90 → 98 项**全部通过。
- 产物：`release/DBFlow-Portable-1.7.5.zip`，35,429,809 字节，SHA-256 `33405397052313ec38ee1e2ad98503f9e1d0d9036e3f5e6502e1cd898e8b9e09`。

## v1.7.4 — 2026-12-19 · 修复豆包守护误判（调试端口优先检测）

- **修复豆包状态守护在隐藏窗口 / 受限环境误判「豆包已关闭」**：此前默认检测只依赖 `tasklist`，在隐藏窗口启动的守护进程里 `tasklist` 可能超时（ETIMEDOUT）或权限失败，导致豆包实际在线却报告 `running:false` 并持续累计 `downCount`。现在默认检测先探测 `http://127.0.0.1:<端口>/json/version`，可达即判定豆包运行中（不依赖子进程）；仅在端口不可达时才回退进程名检测，且 Windows 回退改为异步 `tasklist`（2.5 秒超时）避免阻塞事件循环。检测到运行中时同步清零 `lastError`。
- **测试**：新增「豆包守护：默认检测优先探测调试端口（tasklist 不可用也不误判）」用例，端到端 **89 → 90 项**全部通过；真机（真实豆包 + 调试端口 9222）验证默认检测 `running:true`、`lastError` 为空。
- 产物：`release/DBFlow-Portable-1.7.4.zip`，35,425,260 字节，SHA-256 `3dd029cf5bfd8ac4a93fb7e98611581ac8e2cc7a99d230acc931f870891733e8`。

## v1.7.3 — 2026-12-19 · 修复停止脚本 + 退出零残留清理

- **修复 `Stop-DBFlow.cmd` 停止失败**：批处理 `--app-dir "%~dp0"` 末尾反斜杠转义引号，导致启动器参数解析失败并提示无法停止；改为 `--stop-lifecycle`（启动器默认使用自身所在目录），`main.go` 增加路径异常时回退到启动器目录的容错。
- **退出零残留清理**：`daemon.stopGraceful()` 退出前对所有已注入页面执行 `teardown()`（移除面板宿主、输入框增强条、快捷语菜单、分叉按钮、页面/主题样式、壁纸，清空定时器与监听器并删除 `window.__DBFLOW__`），随后关闭 CDP 与本地 API 端口、恢复休眠抑制、取消挂起关机倒计时并删除 `daemon.json`；`/api/shutdown` 与 `SIGINT`/`SIGTERM` 统一走优雅清理，带 1.2 秒兜底超时。
- **测试**：新增第 17 组「优雅退出清理」，端到端 **88 → 89 项**全部通过；发布包实测全新解压 → 启动 → `Stop-DBFlow.cmd` 停止 → API 关闭、页面注入清空、`daemon.json` 删除 → 解压目录可直接删除。测试结束时同步清理临时数据目录。
- 产物：`release/DBFlow-Portable-1.7.3.zip`，35,424,519 字节，SHA-256 `43b62cdeebad4d68902f1a918d41cbf4feb3d43d1cb8ca84bd2e8b04e5bddc25`。

## v1.7.2 — 2026-12-19 · 豆包在后台（非前台/被遮挡/最小化）也能自动授权 + 任务中断自动续接

- **后台自动授权增强**：页面侧候选对象附带 `background` 标记（`document.visibilityState === "hidden"`）；守护进程在页面处于后台时**优先 DOM 直点**（`clickAllowCandidateDom()`，不依赖坐标鼠标事件与窗口焦点），随后仍保留 CDP 真实鼠标、Ctrl+Enter 三级兜底；页面在前台保持「鼠标 → DOM → Ctrl+Enter」顺序。审计 `auto-allow` 记录 `method` 与 `background`。
- **后台自动续接增强**：新增 `clickContinueCandidateDom()` / `continueCandidateStillThere()`；后台页面优先 DOM 直点，前台仍先鼠标点击；点击后确认候选消失才记为成功（`auto-continue` + `method`/`background`），未生效记录 `auto-continue-failed` 并延长冷却。豆包被其它窗口遮挡、最小化或切到后台时，「继续生成」也能自动续接。
- **测试**：新增第 15 组 2 项回归（后台页面授权弹窗自动放行、后台页面任务中断自动续接，均断言审计 `background=true` 且 `method=dom`）；修复测试等待重载/注入的竞态；端到端 **86 → 88 项**全部通过。
- 版本号三处同步：`package.json`、`src/inject.js`、`scripts/windows-native/main.go`；产物 `release/DBFlow-Portable-1.7.2.zip`，SHA-256 `5afc277cbd68fc88bf3f2d1e117f3faff58b1cf0368312e68c98731613802d7e`。

## v1.7.1 — 2026-12-19 · 「新对话」按钮修复 + 热升级 + 关机增强版 + 豆包状态守护

- **修复「新对话」按钮匹配**：真实豆包按钮为 `[data-testid="create_conversation_button"] [role="button"]`，innerText 带快捷键后缀（`新对话 Ctrl Shift K`）；`startNewChatWith()` 改为优先点击该专用入口，并用去快捷键规则兜底匹配「新对话 / 新建对话 / 开启新对话 / 新建会话 / New chat」；同步真实 DOM 模拟页。
- **修复热替换守护进程后页面停留旧版**：注入前比对版本——同版本返回 `already-injected`；版本不一致且有 `teardown()` 时清理定时器 / 监听器 / 输入框增强条 / 面板宿主后就地重装（免刷新）；旧版（≤v1.7.0）没有 `teardown()` 时返回 `need-reload`，守护进程自动刷新页面后重新注入；注入后同时校验版本号与 `ping`。
- **关机增强版**：电脑页新增到点动作（关机 / 重启 / 睡眠 / 休眠 / 锁屏）与多场景调度——自动化任务结束、豆包页面任务/项目运行结束、无任务空闲 N 分钟、一次性定时、每日定时；定时到点仍有任务时可等结束后执行（waitForIdle），新任务/页面任务开始自动取消倒计时；状态与审计记录 action/reason。
- **豆包状态守护**：新增 `src/guard.js` 定期检查豆包进程，连续 2 次关闭且开关开启时用 `--remote-debugging-port=<port>` 自动重新拉起（普通权限、带冷却与检测间隔、失败记录审计）；电脑页新增开关、当前状态与「立即检查豆包状态」按钮；新增 `POST /api/doubao` 与 `state.doubao`。
- **多任务说明**：多窗口 / 多页面各会话目标独立自动放行；同一窗口内后台会话的授权卡片不渲染在 DOM（仅侧边栏「待确认」徽标），当前版本只自动放行当前激活会话，不擅自切换会话。README 已写明。
- **测试**：新增 19 项回归（3 项新对话/热升级 + 11 项关机增强版 + 5 项豆包状态守护与 API），端到端 **67 → 86 项**全部通过。
- 版本号三处同步：`package.json`、`src/inject.js`、`scripts/windows-native/main.go`；产物 `release/DBFlow-Portable-1.7.1.zip`，SHA-256 `f36ddbcbef5d40dd0844d5e622cd92c052464922fa07c7747322dd38142942e4`。

## v1.7.0 — 2026-12-19 · 真实豆包 DOM 校准 + 「本地模式不可用」排查与诊断 + 文档清理

- **真实豆包（v2.40.20 / Chromium 147）DOM 校准**：输入框优先 `[data-testid="chat_input_input"]` 内 ProseMirror；发送按钮 `[data-testid="chat_input_send_button"]`（空输入 0×0 disabled，输入后异步 36×36，`sendMessage` 轮询等待再点）；运行信号新增 `[data-testid="chat_input_local_break_button"]`；会话列表改用 `conversation-list-v2-item` + `data-conversation-id` 并清洗标题；模型选择器适配 Radix 下拉（`pointerdown` 展开、`role=menuitem`、名字取 `div.w-max.whitespace-nowrap`、排除「推理强度」子菜单与价格徽标），`scanModels` 临时展开后关闭，`switchModel` 异步匹配与 already 识别。
- **防误点**：`dialogContext()` 排除 `role=menu/listbox/menubar` 内按钮，授权模式下拉里的「全部允许」不会被误当授权弹窗自动点击。
- **「本地模式不可用」定位**：注入运行中切换模式真机实测正常且不写豆包原生存储；豆包前端日志显示 `actionbar_brief_list_error`（710010202，待确认会话）触发豆包自己 `actionbar_menu_item_empty_clear` 清空本地模式配置。新增只读诊断 `diagnose().localMode`；运行信号识别 + 终端卡片自动放行（真机 19:04 实测）减少待确认滞留；新增本地模式回归测试。
- **测试**：新增 `test/mock-real-doubao.html` 与第 13 组真实 DOM 校准回归，端到端 **55 → 67 项**全部通过；README 记录真机实测结果并如实标注「未实测」项。
- **文档**：清理 README 残留的管理员模式 / `Admin.cmd` 段落，修正启动提示为默认待命；新增 `docs/WORKDADDY-COMPARISON.md` 逐项对照表（含 4 项不适用与等价替代）。

## v1.6.2 — 2026-12-19 · 移除管理员模式（系统 UAC 弹窗），其余功能全部保留

- **移除管理员模式**：去掉 `Start-DBFlow-Admin.cmd`、`--admin` 提权参数、UAC 提权重启逻辑、`DBFLOW_ELEVATED` / `DBFLOW_FORCE_RESTART` 环境变量，以及面板「电脑」页的管理员模式状态卡。程序不再、也无法自动点击 Windows 系统 UAC 弹窗——这属于 Windows 安全桌面，任何程序都无法代点。
- **功能一个不少**：9 大面板标签（增强 / 账号 / 主题 / 会话 / 模型 / 自动化 / 电脑 / 关于 / 设置）与全部增强功能完整保留——授权免打扰（三级点击兜底 + 内联卡片 + Ctrl+Enter）、异常中断自动续接、账号备份/切换/无痕登录、主题、会话分叉/接续、模型管理、自动化任务、阻止休眠、**任务完成后自动关机**、检查更新、中英双语。
- **功能对标 WorkDaddy**：WorkDaddy 的功能除 4 项 WorkBuddy 平台专属数据（签到 / 成长计划 / Token积分排行 / 限流解封倒计时——豆包无对应接口，无法凭空实现）外全部覆盖，并额外具备 5 项 WorkDaddy 没有的加强（自动关机、终端授权卡片放行、DOM 直点兜底、Ctrl+Enter、更新失败明确告警）。
- 端到端测试 55 项（移除 2 项管理员模式测试，其余全部保留并通过）。

## v1.6.1 — 2026-12-18 · 修复管理员模式点「是」后无反应 / 不启动

- **修复管理员模式无反应**：之前用普通模式启动过豆Flow 后，后台守护进程仍在运行且不是管理员权限；管理员启动器检测到守护进程“已在运行”就直接跳过，导致点了 UAC「是」后窗口全消失、豆包不启动 → 现检测到旧守护进程非管理员时自动停止并重启为管理员模式。
- **修复权限继承**：重启时同时关闭旧权限的豆包客户端并以管理员权限重新拉起，保证其调用的 PowerShell 继承管理员令牌、不再弹 UAC。
- **隐藏黑色控制台窗口**：`Start-DBFlow-Admin.cmd` 改用 `start` 异步拉起启动器后立即退出，不再残留 cmd 黑框。
- **取消提示更明确**：在 UAC 弹窗里点「否」/关闭时，弹窗会说明原因并提示重新启动点「是」。
- 健康接口 `/api/health` 增加 `elevated` 字段，供启动器判断已有守护进程的权限级别。

## v1.6.0 — 2026-12-18 · 桌面端「终端」确认卡片自动放行（允许一次 Ctrl+Enter）

- **修复按钮识别**：真实豆包桌面版的授权按钮文案是「允许一次 Ctrl+Enter」（带快捷键后缀），旧匹配只认「允许一次」且长度上限很短，导致整块识别不到 → 现自动剥离 `Ctrl+Enter / Esc / Enter` 等快捷键后缀后再匹配。
- **修复容器判定**：豆包桌面版把「终端」确认卡片内嵌在对话流里（无 dialog role、非 fixed 弹层、CSS Modules 哈希类名），旧逻辑找不到弹窗容器而返回空 → 新增「内联确认卡片（问句 + 少量按钮）」上下文识别（防止把整页容器里的普通按钮误判为弹窗按钮）。
- **三级点击兜底**：① CDP 真实鼠标点击 → ② 直接对按钮派发 DOM 点击（绕过遮挡层/坐标偏移，解决「鼠标点也点不动」）→ ③ Ctrl+Enter 快捷键；每步后确认弹窗是否真的消失，未消失才尝试下一步。
- **点不动告警**：三种方式都点不动时不再误记成功，写入 `auto-allow-failed` 审计并提示「需手机端确认授权」（若属豆包侧要求手机确认的安全策略，桌面端无法程序绕过）。
- 端到端测试扩展到 **57 项**（新增：内联终端卡片、被遮挡 DOM 直点、仅快捷键、完全点不动告警）。

## v1.5.0 — 2026-12-18 · 管理员模式根治 PowerShell 的 UAC 弹窗

- **说明**：豆包调用 PowerShell 时弹出的 Windows UAC 确认框运行在「安全桌面」，系统刻意不允许任何程序自动点——这是 Windows 的安全边界，不是外挂能绕过的。
- **根治方案**：新增管理员启动入口 `Start-DBFlow-Admin.cmd`。双击后只弹一次 UAC；同意后启动器、守护进程、豆包全都以管理员权限运行，豆包调起的 PowerShell 继承管理员令牌，**不会再弹 UAC**（从源头消除，不是绕过）。
- **启动器**：Go 启动器新增 `isElevated()` 与 `ShellExecute("runas")` 提权重启；提权后经环境变量 `DBFLOW_ELEVATED=1` 告知守护进程/面板。
- **面板**：电脑页新增「管理员模式（消除 PowerShell UAC 弹窗）」状态卡，显示当前是「管理员 / 普通权限」及原因说明；普通模式提示改用管理员启动入口。
- 端到端测试扩展到 **53 项**。
- 注：Windows 安全桌面上的 UAC 弹窗无法、也不应由任何程序自动点击；当「只能手机授权」的弹窗出现时另属授权流程问题，见后续反馈适配。

## v1.4.0 — 2026-12-18 · 修复授权弹窗未自动放行

- **核心修复**：豆包请求工具授权时会先暂停生成流（「停止生成」按钮消失），旧逻辑据此误判为「没有任务运行」→ 不放行 → 弹窗一直卡住。现在把「检测到真正的授权弹窗」也作为放行触发信号，无需依赖停止按钮。
- **防误伤**：新增强授权语义判定（访问/权限/允许/写入/剪贴板/摄像头等），「选择登录方式/是否确定」等普通确认框不会被误自动点。
- **手动意图保留**：手动关闭总开关后，本会话内授权弹窗不会再把它偷偷打开；重新手动开启即恢复自动。
- **识别扩充**：更多运行/停止/允许按钮文案与容器中英文关键词；新增 `diagnose()` 诊断接口便于真实环境校准。
- 端到端测试扩展到 **51 项**。

## v1.3.0 — 2026-12-18 · 增强按任务自动开启

- **增强按任务/项目自动开启**：默认「待命」不自动放行授权弹窗；检测到有任务或项目在运行时，自动全开总开关与 5 条规则（自动点「允许」）；运行结束自动还原为运行前的设置。
- **运行检测**：页面出现「停止生成 / 停止回答 / 停止响应 / 停止任务 / 停止运行 / 终止 / Stop」等按钮或 `aria-busy="true"` / `data-running` / `data-streaming` 标记；同时联动外挂自身的自动化任务引擎（实时传入运行数）。
- **手动开启**：随时可手动开启，手动开启后一直保持，任务结束不会被自动关闭；面板新增「任务/项目运行时自动开启」独立开关。
- 面板增强页新增四态状态横幅（运行中自动开启 / 手动开启 / 待命 / 已关闭）。
- 端到端测试扩展到 **48 项**。

## v1.2.0 — 2026-12-18 · 面板可缩放 + 在线检查更新 + 自动关机

- **面板可拖拽调整大小**：支持左上角手柄、左边缘与上边缘拖拽，尺寸持久化到 localStorage。
- **检查更新真正可用**：关于页联网读取发布页 `version.json`（8 秒超时），显示「发现新版本 / 已是最新 / 检查失败」，发现新版本提供「前往下载」入口。
- **任务完成后自动关机**：电脑页新增开关与延迟（0 / 30 / 60 / 300 秒），全部自动化任务结束后倒计时关机；倒计时期间新任务启动会自动取消；测试可用 `DD_POWER_DRY_RUN=1` 演练。
- 端到端测试扩展到 **43 项**。

## v1.1.0 — 2026-12-18 · 全自动放行 + 登录方式

- **免打扰全自动**：总开关与 5 条规则默认全开，授权弹窗自动点「允许」；老配置自动迁移（v1.3.0 起改为「运行中自动开启」）。
- **登录方式选择**：账号页新增「登录新账号」，对齐 WorkDaddy 的「假退出（推荐）/ 无痕登录」两种模式。
- 识别升级：支持「确定 / 始终允许 / Allow」等文案，支持穿透 Shadow DOM 弹窗。
- 端到端测试扩展到 **35 项**。

## v1.0.0 — 2026-12-18 · 首个绿色便携版

- Windows 绿色便携包：原生 Go GUI 启动器 + 内置 Node 22，解压双击即用，不安装服务、不写注册表。
- 一键启动：只启动豆Flow 即可自动探测并带调试端口拉起豆包；豆包已在运行但无调试端口时自动重启。
- 九标签面板：增强 / 账号 / 主题 / 会话 / 模型 / 自动化 / 电脑 / 设置 / 关于。
- 账号登录态快照、切换、AES-256-GCM + scrypt 加密导入导出。
- 自动化任务引擎（手动/间隔/每日/每周/每月/事件触发）、会话同步/接续/分叉、模型管理、主题与壁纸、阻止休眠、审计日志。
- 端到端测试 **30 项**（本机）+ **8 项**（容器化双机）。

---

格式约定：新版本发布时在顶部追加 `## vX.Y.Z — YYYY-MM-DD · 一句话主题`，并同步更新 `docs/RELEASES.md`、`docs/releases/vX.Y.Z.md`、`release/SHA256SUMS` 与 `version.json`。
