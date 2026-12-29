# 发布总览（所有版本均保留）

每个版本的 Windows 绿色便携包都保留在 `release/` 目录，不做覆盖或删除。

| 版本 | 发布日期 | 安装包 | 大小（字节） | SHA-256 | 主题 |
|---|---|---|---|---|---|
| v2.5.2 | 2026-12-29 | `DBFlow-Portable-2.5.2.zip` | 35741094 | `d160e81343e90de0097118162fa4da2bb38d9d947fbe2c89870e8f49d6ded1d5` | 单次 CDP 往返合并轮询（pollTick/pollPage）· 长空闲退避 3000ms（[说明](releases/v2.5.2.md)） |
| v2.5.1 | 2026-12-29 | `DBFlow-Portable-2.5.1.zip` | 35739852 | `af196e2de43153f02649b5bf3f6d37867ee9b06f71ab936678a60e3fe879e123` | 跨会话授权放行死循环根治（patrolShouldReturn）· 创作页适配自检 skipped 降噪 · CI 版本断言加固（[说明](releases/v2.5.1.md)） |
| v2.5.0 | 2026-12-29 | `DBFlow-Portable-2.5.0.zip` | 35739021 | `308e17b3834102bd6dd1fc069c7dedb8a9ade49605a85ad63bf548c7e2dca79b` | 守护空闲 CPU 优化：账号快照与审计尾部 stat 指纹缓存（94.32→2.00ms / 22.20→0.13ms）· UAC 忙碌/空闲分级退避（[说明](releases/v2.5.0.md)） |
| v2.4.0 | 2026-12-29 | `DBFlow-Portable-2.4.0.zip` | 35738396 | `cb9a32ec4f3ae2b1d0bd33e246f15fe972afb7d0e115913d5c895cde63345d05` | 官方任务模板库校验清单：精选 JSON + 12 项清单 · 安全步骤白名单 · 拒绝远程代码步骤 · 模板预览与默认停用（[说明](releases/v2.4.0.md) · [校验清单](TEMPLATE-CHECKLIST.md)） |
| v2.3.0 | 2026-12-29 | `DBFlow-Portable-2.3.0.zip` | 35732615 | `6f05344a820b77299d303c35e5b87cd261dc6070051f077756f0530e9ceb3c7a` | 完整双语与无障碍复审：交互文案 100% 中英对应 + 语言热同步 · AA 对比度 · ARIA 自动命名 · 键盘焦点 · 可叠加读屏播报 toast（[说明](releases/v2.3.0.md)） |
| v2.2.0 | 2026-12-27 | `DBFlow-Portable-2.2.0.zip` | 35729765 | `c128e2a4ad347410958b4f8c74d53d77a9a4642713cf3995cf157bee993e0c1e` | 主题增强：自定义强调色（自动对比前景）· 本地壁纸压缩存 IndexedDB（元信息落库）· 面板/页面主题分离 · 视频壁纸隐藏暂停（[说明](releases/v2.2.0.md)） |
| v2.1.0 | 2026-12-27 | `DBFlow-Portable-2.1.0.zip` | 35722332 | `dd1b15225b7eb4bfebde597a781da069efc2bf2b29a6b9b2c27c9e1380433650` | 本地 API v2（统一错误码/限流/OpenAPI/SSE/只读回环 Webhook）· Ed25519 发布物签名与离线验签（[说明](releases/v2.1.0.md) · [验签指南](RELEASE-SIGNING.md)） |
| v2.0.0 | 2026-12-27 | `DBFlow-Portable-2.0.0.zip` | 35711184 | `35e1fd5ea4bf1e10c03da88c512d375926c0d05c078d3c04b3d2d6e906ee192b` | v2.0 起手：隐私与权限中心 · 本机数据清单 · 一键导出 ZIP · 分类清除（受保护运行态） · 令牌轮换与页面同步 · 审计轮转 5MB×3（[说明](releases/v2.0.0.md)） |
| v1.10.18 | 2026-12-25 | `DBFlow-Portable-1.10.18.zip` | 35,703,077 | `fca18161aa3d53518abd663954f48774aecfea4bc10863ef894df0b1818a493d` | 自动放行真空根治：结束滞回 + 自动还原观察窗救援 + 长卡片识别 + 漏检去静默 + 跨会话巡检提速（[说明](releases/v1.10.18.md)） |
| v1.10.17 | 2026-12-25 | `DBFlow-Portable-1.10.17.zip` | 35,701,752 | `f8dec4ac788323bc5cca050b5b5c3528e91f8b255240d4f4c43aa967d495763c` | v1.10 阶段收口：待确认会话无 `<a href>` 按 data-conversation-id 兜底 · 外层启动器回退内层时写日志与审计（[说明](releases/v1.10.17.md)） |
| v1.10.16 | 2026-12-25 | `DBFlow-Portable-1.10.16.zip` | 35,701,183 | `53b5de672f3db79a08b1063d1cdae77c72bc100e867aeb64bd4b3b4df36a8d59` | 账号身份可读化 · 默认按豆包用户 ID 命名并幂等迁移「账号 1/2」 · 面板显示用户 ID（[说明](releases/v1.10.16.md)） |
| v1.10.15 | 2026-12-24 | `DBFlow-Portable-1.10.15.zip` | 35,698,554 | `8bf58336e5124f7ebc21432241678522b018e6262d9a7aaaa2bc76bd2d116c9e` | 守护长期内存采样与 24h 观察能力 + GitHub Actions CI 工作流（[说明](releases/v1.10.15.md)） |
| v1.10.14 | 2026-12-24 | `DBFlow-Portable-1.10.14.zip` | 35,696,349 | `9ef92d87ed9ca0b2ce2b5f579b336e2ca8c4aee7ab1be18d57e7e1500d2f85a8` | 豆包重启/升级冷启动适配自检静默等待 · 不再误弹桌面通知（[说明](releases/v1.10.14.md)） |
| v1.10.13 | 2026-12-24 | `DBFlow-Portable-1.10.13.zip` | 35,695,956 | `42fe19a06a67bfa5aa8da79e3b3ec6dcc74dae685bacc0dee37d5e2f1313d61c` | inject 源码拆分与构建 · src/renderer/*.js 无依赖拼接 · buildInjectScript 输出逐字节不变（[说明](releases/v1.10.13.md)） |
| v1.10.12 | 2026-12-24 | `DBFlow-Portable-1.10.12.zip` | 35,695,790 | `fbc5784fe721076603cfc90cdeea6804ea034bb79c8f032c2190ecabda640132` | 守护单实例锁 · 开机不再双守护 · 看门狗恢复走 serve · 启动器冷启动等待 60 秒 · 日志单写（[说明](releases/v1.10.12.md)） |
| v1.10.11 | 2026-12-22 | `DBFlow-Portable-1.10.11.zip` | 35,693,337 | `beeb84f7a8ef95c211cb7a03c5eb9e0650666252173df2b731edb196c4a79efe` | 豆包升级自动适配自检 + 掉线重连复检版本 · 空对话不误判消息节点（[说明](releases/v1.10.11.md)） |
| v1.10.10 | 2026-12-22 | `DBFlow-Portable-1.10.10.zip` | 35,691,230 | `4431b11eb063b6b3aa7c617187a6ced3cc67d4fe7c65b0fb8c5be3b3286e68d1` | 启动路径优先官方外层启动器 + 适配自检空白页/未响应页降噪（[说明](releases/v1.10.10.md)） |
| v1.10.9 | 2026-12-22 | `DBFlow-Portable-1.10.9.zip` | 35,690,323 | `44022c4659a3ef4f3e8a76b6127a17b2b6e24b589f8db42519e027916ad14678` | 豆包升级自适应自检 `dbflow adapt` + 版本指纹审计 + 升级应对手册（[说明](releases/v1.10.9.md)） |
| v1.10.8 | 2026-12-22 | `DBFlow-Portable-1.10.8.zip` | 35,683,697 | `bf5f983ffb45af217967fbf91ec8848e69a398ff79e56b991688fe10a1681ecd` | 自动追问收口放宽 + 进度卡片穿透 + 新版豆包 147 适配核验（[说明](releases/v1.10.8.md)） |
| v1.10.7 | 2026-12-22 | `DBFlow-Portable-1.10.7.zip` | 35,682,601 | `30aaf6fbe8ef31b9a74080c971329cde0c68fa7c5eb9c9e4f641149f529a298c` | 绝不关闭运行中的豆包 + 桌面豆包直启豆Flow（start 降级 serve · Launch-Doubao.vbs 可逆接入 · 保护豆包任务）（[说明](releases/v1.10.7.md)） |
| v1.10.6 | 2026-12-22 | `DBFlow-Portable-1.10.6.zip` | 35,681,938 | `8f9479d83d4da7a7bdc1c6eb675fefd1d6dd7dbcff3cc295caa937d29e47f098` | 启动项 VBS 语法修复（Option Explicit 声明顺序 · cscript 编译校验 · 用户会话级循环看护真正生效）（[说明](releases/v1.10.6.md)） |
| v1.10.5 | 2026-12-22 | `DBFlow-Portable-1.10.5.zip` | 35,681,924 | `d7836124075a6ac29c966b5a89edc38222679ef18dc24f7ce2152ce0791f8a52` | 本地服务与调试端口解耦（serve 常驻本地 API · 自动恢复不关豆包 · 用户会话级循环看护 · 可逆调试端口）（[说明](releases/v1.10.5.md)） |
| v1.10.4 | 2026-12-22 | `DBFlow-Portable-1.10.4.zip` | 35,679,232 | `8700e622606073fdaca76a3c1b9c06bf92464f4621e564ef41195554b0ee9e67` | 双向启动与伴随常驻（豆包启动即拉起豆Flow · 用户级自启 · 停止不误拉 · 只读进程快照）（[说明](releases/v1.10.4.md)） |
| v1.10.3 | 2026-12-22 | `DBFlow-Portable-1.10.3.zip` | 35,672,323 | `28babef49216ba10ef1828b0d0564b6418c919580ed66f027621722ee27b72bf` | 守护进程掉线根治（独立进程常驻监督 + 内置运行时独立进程名 + 拉起子进程环境清洗 + 看门狗协同与节流）（[说明](releases/v1.10.3.md)） |
| v1.10.2 | 2026-12-22 | `DBFlow-Portable-1.10.2.zip` | 35,665,909 | `20fc617dc693fb7a320f8817c27e45dee6bac44e7101fdf52d2cf6d7fca99350` | 守护进程不掉线加固（EPIPE 不再连环崩溃 + 看门狗冷却永不放弃 + 接口卡死 45 秒重启 + 看门狗保活 + 重启交接不空档）（[说明](releases/v1.10.2.md)） |
| v1.10.1 | 2026-12-21 | `DBFlow-Portable-1.10.1.zip` | 35,664,391 | `aafb554600862defd889abe51f1ddcb6cdaab5e5a98c7f8ce3004c6ebd58c15e` | 长任务小时级计时修复（已处理 X 小时 Y 分 Z 秒不再误判停更重载）+ 守护进程看门狗（意外消失自动重启 · 10 分钟最多 4 次）+ 崩溃留痕（[说明](releases/v1.10.1.md)） |
| v1.10.0 | 2026-12-21 | `DBFlow-Portable-1.10.0.zip` | 35,659,124 | `dc99e89fc7184e715497129fa5298fdcbf98960aa3a6ad35732c9266383ea5a6` | 可靠自愈与工程化：停更自愈防误触发（liveTicking/currentBusy 守卫）+ 事件驱动页面增强 + 自适应轮询（基准空闲 tick −62%、Node CPU −75%）+ 悬浮球可拖动与位置记忆 + 优雅退出日志 + 版本单一来源与一条命令发版（[说明](releases/v1.10.0.md)） |
| v1.9.10 | 2026-12-21 | `DBFlow-Portable-1.9.10.zip` | 35,654,886 | `cf7af3318cf6e5ef7237efe35f80c48fa4e8e5685aa698458803d710bf03488e` | 真机实测驱动优化：模型条目标签内联编辑 + 标签筛选入口提示 + 降级说明精确化与结果面板精简 + 短语渲染 API 内置变量兜底 + GET /api/config 只读（[说明](releases/v1.9.10.md)） |
| v1.9.9 | 2026-12-21 | `DBFlow-Portable-1.9.9.zip` | 35,653,791 | `ad722e4f914c01344520a9eab625a43475c8b5c9853de6db4e456c1f4f5d9a9b` | 模型标签（多标签分类/筛选）+ 主备降级（备用顺序/页面扫描降级检查，不调官方 API、不伪造探测）（[说明](releases/v1.9.9.md)） |
| v1.9.8 | 2026-12-21 | `DBFlow-Portable-1.9.8.zip` | 35,649,974 | `0b846d9a6033ad292eec180b20a3c7335089e110ca90f20937f246a928a2f46a` | 输入辅助增强：快捷短语分组/搜索/变量插值（date/time/weekday/account/lastResult）/JSON 导入导出 + 暂存队列排序/搜索/清空（[说明](releases/v1.9.8.md)） |
| v1.9.7 | 2026-12-21 | `DBFlow-Portable-1.9.7.zip` | 35,644,849 | `68192cc636fb53aa7ba1faf802b2ca6b8257beb098a2cd79e5ca41fc6786204c` | 通知中心与免打扰时段（桌面通知优先 · 不可用自动降级悬浮球角标与面板 · 五类事件开关 · 免打扰仅记面板、紧急通知穿透 · 自动化 notify 步骤说明）（[说明](releases/v1.9.7.md)） |
| v1.9.6 | 2026-12-21 | `DBFlow-Portable-1.9.6.zip` | 35,637,730 | `12044abafd35a26949eabc826a0102025f6657961c166c3721dea8839656d6cb` | 运行态检测加固（侧边栏 loading 指示器 + 已处理计时递增兜底，修复任务执行显示待命 / 待命↔任务×1 跳动）+ 自动追问「继续执行」分诊（完成型/问句型不再发）+ 暂停期漏检告警降噪（[说明](releases/v1.9.6.md)） |
| v1.9.5 | 2026-12-21 | `DBFlow-Portable-1.9.5.zip` | 35,635,461 | `425dcf2c5ac4d053b990b1c9fcba1050e2f4c809db2ffe7a45325ea655e93a8d` | 账号登录态健康检查（登录失效弹窗/登录页/401 迹象探测 + 边沿事件与恢复审计）+ 切换前自动快照 + 账号导出格式版本化（[说明](releases/v1.9.5.md)） |
| v1.9.4 | 2026-12-21 | `DBFlow-Portable-1.9.4.zip` | 35,630,169 | `c65d42567d86f8b6b44bfc86a300888ec5cf1eedee5570f4d337c9ed00913f84` | 多会话待确认队列（默认关、等待/限频/同会话冷却/忙碌不打断）+ 会话搜索、标签、收藏、Markdown 导出 + 页面停更自愈（审批面板不挂载时重载会话） |
| v1.9.3 | 2026-12-21 | `DBFlow-Portable-1.9.3.zip` | 35,583,714 | `c11f420780f980431731b37842f5228caeb79520f634b29dc574b8d54435d187` | 对外命名 DBFlow / 豆Flow / dbflow：启动器与脚本改名、健康字段、环境变量 DBFLOW_*、数据目录 %APPDATA%\DBFlow + 旧目录只读迁移 |
| v1.9.2 | 2026-12-21 | `DBFlow-Portable-1.9.2.zip` | 35,637,760 | `6e1a4b15076cb686a079cb222203515cdc962c99b7b9e4a4c64e60c018b7ead6` | 自动化 2.0：waitFor / condition / webhook / 重试 / 超时 / 变量 / 事件触发 / 错过补偿 / 模板库 / 导入预览 / dry-run |
| v1.9.1 | 2026-12-21 | `DBFlow-Portable-1.9.1.zip` | 35,628,365 | `182e9a16ab3b3617b04da72f96dc0b023247dd25066a3da61ae63ef8d9968b85` | 按计划表落实可靠性加固：R1 首页豆包健康卡 + R2 自愈链路自检（mock 演练）+ R3 异常聚合告警条 + U3 审计中文可解释 |
| v1.9.0 | 2026-12-21 | `DBFlow-Portable-1.9.0.zip` | 35,469,893 | `559ba9b9326d98c29666592e22bc5388a9e3eecc446c9e64e7af37c477979782` | 任务计数布尔→数量（多任务不漏数）+ 空闲关机防误判（二次确认）+ 明显开关与关机提醒 |
| v1.8.8 | 2026-12-21 | `DBFlow-Portable-1.8.8.zip` | 35,467,291 | `3ce42ed531be8302c0c28837abd5212a4f8fccfe56f5b72ce9d42749fbb7164f` | 修复豆包消失后不自愈（守护死锁：guard.tick 被 CDP 抛错跳过），listTargets 加超时防 tickBusy 锁死 |
| v1.8.7 | 2026-12-21 | `DBFlow-Portable-1.8.7.zip` | 35,466,904 | `32d5f93fdebecfee19769c2984a49cc340c9d800d2f7ad56c413787fafd6cae8` | 修复后台进程关机 exit 5 拒绝访问（/t 0→/t 8），修正自检重试死代码，正式安装升级到含豆包自动拉起守护的修复版 |
| v1.8.6 | 2026-12-20 | `DBFlow-Portable-1.8.6.zip` | 35,466,581 | `d88a74bd977a16e4697f628fb4de9462599481e269378c881f38b4bb0cd2cc0c` | 修复 10 分钟空闲关机不生效：/f 强制参数 + 退出码可观测 + 未生效自检重试 |
| v1.8.5 | 2026-12-20 | `DBFlow-Portable-1.8.5.zip` | 35,463,579 | `c40f7cccf66f9d2b327b26999e5cdc4281fc47fa225f1f13daacc0f4a5e7cc8a` | 彻底解决授权没自动放行：跨会话待确认巡检 + 通用结构化兜底 + 漏检可观测 |
| v1.8.4 | 2026-12-20 | `DBFlow-Portable-1.8.4.zip` | 35,459,846 | `33366f93665475b2390afa7af8aa59a4c5dcf2e6996c77cba6e3f0b348d4bc8e` | 超长授权卡片自动放行修复 + 需真人现场操作硬件时不追问（避免死循环） |
| v1.8.3 | 2026-12-20 | `DBFlow-Portable-1.8.3.zip` | 35,457,029 | `2ec7d8f8b9ceb5ddb368a3896bf51daa78ce57812bfa025e6e557e27ed1b026c` | 任务停下自动追问「继续执行」（完成一小节就回复 / 手机端误碰停止），可配置短语与护栏 |
| v1.8.2 | 2026-12-20 | `DBFlow-Portable-1.8.2.zip` | 35,452,520 | `af5930f34c2d941d0dd720a0b61e6496c6cfc797d71de8f0c0d22cf0f9633a55` | 移除紧急暂停（统一由增强总开关 + 任务/项目运行自动开启控制），自动清理旧配置 |
| v1.8.1 | 2026-12-20 | `DBFlow-Portable-1.8.1.zip` | 35,453,872 | `206bba160aa9c5869806d7bc9574c102fe5c2402c7d69c68f97db93a6f612a6f` | 修复 UAC 弹窗导致自动授权整体停摆（UAC 只提醒，不阻断放行 / 续接）+ 无 UAC 时检测误报 |
| v1.8.0 | 2026-12-20 | `DBFlow-Portable-1.8.0.zip` | 35,453,762 | `756ee870cdc6063ac38f5ffc771a63e3ff52afaf870441965512b70eb5f5b26f` | 看得见的控制台（五组导航 / 首页状态台 / 审计中心 / 黑名单 / UAC 提醒 / 紧急暂停 / 校准中心 / 更新暂存） |
| v1.7.5 | 2026-12-20 | `DBFlow-Portable-1.7.5.zip` | 35,429,809 | `33405397052313ec38ee1e2ad98503f9e1d0d9036e3f5e6502e1cd898e8b9e09` | 安全与健壮性修复（XSS / spawn error / 定时校验 / CORS / LICENSE 入包） |
| v1.7.4 | 2026-12-19 | `DBFlow-Portable-1.7.4.zip` | 35,425,260 | `3dd029cf5bfd8ac4a93fb7e98611581ac8e2cc7a99d230acc931f870891733e8` | 修复豆包守护误判（调试端口优先检测，tasklist 不可用不再误报） |
| v1.7.3 | 2026-12-19 | `DBFlow-Portable-1.7.3.zip` | 35,424,519 | `43b62cdeebad4d68902f1a918d41cbf4feb3d43d1cb8ca84bd2e8b04e5bddc25` | 修复停止脚本 + 退出零残留清理（页面注入全移除、目录可直接删除） |
| v1.7.2 | 2026-12-19 | `DBFlow-Portable-1.7.2.zip` | 35,423,801 | `5afc277cbd68fc88bf3f2d1e117f3faff58b1cf0368312e68c98731613802d7e` | 后台（非前台/被遮挡/最小化）自动授权 + 任务中断自动续接 |
| v1.7.1 | 2026-12-19 | `DBFlow-Portable-1.7.1.zip` | 35,423,009 | `f36ddbcbef5d40dd0844d5e622cd92c052464922fa07c7747322dd38142942e4` | 「新对话」按钮修复 + 热升级 + 关机增强版 + 豆包状态守护 |
| v1.7.0 | 2026-12-19 | `DBFlow-Portable-1.7.0.zip` | 35,413,835 | `83a5dce96c75cf7c191aa2f476a1c6e150f45e52646cc318f7be7ea9fde33117` | 真实豆包 DOM 校准 + 本地模式不可用排查与诊断 + 文档清理 |
| v1.6.2 | 2026-12-19 | `DBFlow-Portable-1.6.2.zip` | 35,342,842 | `a6179576aeb4744eb03cb785f7f36f2a9188483f8a6827af63ec96adbe6c12f2` | 移除管理员模式（系统 UAC 弹窗），其余功能全部保留 |
| v1.6.1 | 2026-12-18 | `DBFlow-Portable-1.6.1.zip` | 35,347,338 | `6c1ca75e9bf0cceb7f32a660a7f08c2f1f6bcf3fe0c22c64ba20e793dc1944df` | 修复管理员模式点「是」后无反应（自动重启旧权限守护进程与豆包） |
| v1.6.0 | 2026-12-18 | `DBFlow-Portable-1.6.0.zip` | 35,345,772 | `02eddb72579268a92b8135aaeb2658d37827dd6ce8ca919b198d16888d3d9662` | 桌面端「终端」确认卡片自动放行（Ctrl+Enter） |
| v1.5.0 | 2026-12-18 | `DBFlow-Portable-1.5.0.zip` | 35,343,269 | `da1efa8ad3e20a95a18cda214d613091b30bc54f5dca05fd36afe74a3bbe591f` | 管理员模式根治 PowerShell 的 UAC 弹窗 |
| v1.4.0 | 2026-12-18 | `DBFlow-Portable-1.4.0.zip` | 35,340,155 | `e7731bf677bcc22bcb21ed1b834ee2ce2c7e01f734cb2d153d3cd0315e2c14ba` | 修复授权弹窗未自动放行 |
| v1.3.0 | 2026-12-18 | `DBFlow-Portable-1.3.0.zip` | 35,338,122 | `8fd8ff050289dc59b5179bbf642ed318f56a69bbfdee00a13d8f8cb9a55fb9f5` | 增强按任务自动开启 |
| v1.2.0 | 2026-12-18 | `DBFlow-Portable-1.2.0.zip` | 35,335,570 | `e985e542e807b4c8b1c07484c8c7b100cf486ef7667e4e2cd127fed3f1976897` | 面板缩放 + 在线检查更新 + 自动关机 |
| v1.1.0 | 2026-12-18 | `DBFlow-Portable-1.1.0.zip` | 35,330,294 | `1ab4ab4af151d40f4918895fde646591674185ebd81f755e2e7b04885bf372f5` | 全自动放行 + 登录方式 |
| v1.0.0 | 2026-12-18 | `DBFlow-Portable-1.0.0.zip` | 35,326,912 | `589137ca0b09f7f9d40573e85f1165875fb9bcd781c18a7b515385fc3273960c` | 首个绿色便携版 |

## 各版本详细说明

- [v1.9.4](releases/v1.9.4.md)
- [v1.9.3](releases/v1.9.3.md)
- [v1.8.6](releases/v1.8.6.md)
- [v1.8.5](releases/v1.8.5.md)
- [v1.8.4](releases/v1.8.4.md)
- [v1.8.3](releases/v1.8.3.md)
- [v1.8.2](releases/v1.8.2.md)
- [v1.8.1](releases/v1.8.1.md)
- [v1.8.0](releases/v1.8.0.md)
- [v1.7.5](releases/v1.7.5.md)
- [v1.7.4](releases/v1.7.4.md)
- [v1.7.3](releases/v1.7.3.md)
- [v1.7.2](releases/v1.7.2.md)
- [v1.7.1](releases/v1.7.1.md)
- [v1.7.0](releases/v1.7.0.md)
- [v1.6.2](releases/v1.6.2.md)
- [v1.6.1](releases/v1.6.1.md)
- [v1.6.0](releases/v1.6.0.md)
- [v1.5.0](releases/v1.5.0.md)
- [v1.4.0](releases/v1.4.0.md)
- [v1.3.0](releases/v1.3.0.md)
- [v1.2.0](releases/v1.2.0.md)
- [v1.1.0](releases/v1.1.0.md)
- [v1.0.0](releases/v1.0.0.md)

## 线上分发（发布页）

- 发布页：地址与访问凭据保存在本机使用说明（不写入仓库、不在 GitHub 页面展示）
- 当前线上版本：v1.9.3（由本工作区发布，页面与主/备用下载 ZIP 经实测校验一致）
- 下载路径：
  - 主下载：`/downloads/DBFlow-Portable-<版本>.zip`
  - 备用下载：`/backup/DBFlow-Portable-<版本>.zip`
- 发布页站点保留最近三个版本（v1.9.1 / v1.9.2 / v1.9.3）的 `downloads/` 与 `backup/` 直链；全部历史版本 ZIP 与校验值保留在本仓库 `release/` 和各版本 GitHub Release 附件中，不删除。

## 校验方法

```bash
# Linux / macOS
cd release && sha256sum -c SHA256SUMS
# Windows PowerShell
Get-FileHash .\release\DBFlow-Portable-1.9.3.zip -Algorithm SHA256
```
