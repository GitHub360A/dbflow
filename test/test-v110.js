// v1.10 针对性测试：版本单一来源 · 停更自愈防误触发（liveTicking/currentBusy）· 自适应轮询 · 事件驱动页面增强 · 关闭日志 · 悬浮球可拖动 · 小时级计时识别（v1.10.1）
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const versionTool = require('../scripts/version.js');
const { shouldResyncPage, adaptiveCycleMs, Daemon } = require('../src/daemon');
const { buildInjectScript } = require('../src/inject');

let pass = 0;
function ok(name) { pass++; console.log('  ✓ ' + name); }

(async function () {
  console.log('\n[A] 版本单一来源（package.json 为唯一源）');
  const rows = versionTool.checkCode();
  const bad = rows.filter(function (r) { return !r.ok; });
  assert.strictEqual(bad.length, 0, '源码版本应一致: ' + JSON.stringify(bad));
  assert.strictEqual(rows.length, 7, '应校验 7 处（package / inject 模板外层 / inject 分片内层 / 构建同步 / main.go / server.js / cli.js）');
  assert(rows.every(function (r) { return r.detail === pkg.version || /取自 package\.json/.test(r.name) || /构建同步/.test(r.name); }), '详情应显示当前版本: ' + JSON.stringify(rows));
  const cli = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'version.js'), 'check'], { encoding: 'utf8' });
  assert(cli.status === 0 && /版本校验通过：7 项/.test(cli.stdout), 'CLI check 应通过: ' + cli.stdout + cli.stderr);
  const injectSrc = fs.readFileSync(path.join(ROOT, 'src', 'inject.js'), 'utf8');
  assert(injectSrc.includes("const VERSION = '" + pkg.version + "';") && injectSrc.includes("var VERSION = '" + pkg.version + "';"), 'inject 外层/内层版本应与 package.json 一致');
  ok('version.js check：7 处源码版本一致（package / inject 模板+分片 / 构建同步 / main.go / server.js / cli.js）且 CLI 退出码 0');

  console.log('\n[B] 停更自愈防误触发：长任务静默段 / 别的会话在跑不再重载当前页');
  const base = { running: true, hasCandidate: false, sig: '100:1', lastSig: '100:1', unchangedMs: 300000, stuckSec: 240, now: 1000000, lastResyncAt: 0, cooldownSec: 600 };
  assert.strictEqual(shouldResyncPage(base), true, '真停更（无计时递增、当前会话在跑）仍应自愈');
  assert.strictEqual(shouldResyncPage(Object.assign({}, base, { liveTicking: false, currentBusy: true })), true, 'liveTicking=false 且 currentBusy=true 不阻断自愈');
  assert.strictEqual(shouldResyncPage(Object.assign({}, base, { liveTicking: true })), false, '计时器递增中（任务真在跑）绝不重载');
  assert.strictEqual(shouldResyncPage(Object.assign({}, base, { liveTicking: true, currentBusy: true })), false, 'liveTicking=true 优先阻断');
  assert.strictEqual(shouldResyncPage(Object.assign({}, base, { currentBusy: false })), false, '运行的是别的会话、当前页自身空闲时不重载');
  assert.strictEqual(shouldResyncPage(Object.assign({}, base, { currentBusy: undefined, liveTicking: undefined })), true, '缺字段（旧页面注入）按旧行为不阻断');
  ok('shouldResyncPage：liveTicking=true 不重载；currentBusy=false 不重载；旧字段缺失按旧行为；真停更仍自愈');

  console.log('\n[C] 自适应轮询周期（纯函数）');
  assert.strictEqual(adaptiveCycleMs({ busy: true }), 400, '忙碌默认 400ms');
  assert.strictEqual(adaptiveCycleMs({ busy: false, idleTicks: 0 }), 1600, '空闲默认 1600ms');
  assert.strictEqual(adaptiveCycleMs({ busy: false, idleTicks: 3 }), 1600, '连续空闲 <4 轮仍 1600ms');
  assert.strictEqual(adaptiveCycleMs({ busy: false, idleTicks: 4 }), 2000, '连续空闲 ≥4 轮退避到 2000ms');
  assert.strictEqual(adaptiveCycleMs({ busy: false, idleTicks: 999 }), 2000, '空闲上限 2000ms');
  assert.strictEqual(adaptiveCycleMs({ busy: true, activeMs: 50 }), 200, 'activeMs 下限夹到 200');
  assert.strictEqual(adaptiveCycleMs({ busy: true, activeMs: 9999 }), 2000, 'activeMs 上限夹到 2000');
  assert.strictEqual(adaptiveCycleMs({ busy: false, idleMs: 100 }), 800, 'idleMs 下限夹到 800');
  assert.strictEqual(adaptiveCycleMs({ busy: false, idleTicks: 9, idleMs: 1600, idleMaxMs: 1000 }), 1600, 'idleMaxMs 小于 idleMs 时取 idleMs');
  assert.strictEqual(adaptiveCycleMs({ busy: false, idleTicks: 2, idleMs: 1200, idleMaxMs: 3000 }), 1200, '可自定义 idleMs');
  assert.strictEqual(adaptiveCycleMs({ busy: false, idleTicks: 5, idleMs: 1200, idleMaxMs: 3000 }), 3000, '可自定义 idleMaxMs');
  assert.strictEqual(adaptiveCycleMs({}), 1600, '空参数按空闲默认');
  // 60 秒模拟：空闲（1600→2000ms）对比旧固定 700ms；忙碌（400ms）反应更快
  function ticksIn60s(mode) {
    let t = 0, n = 0, idle = 0;
    while (t < 60000) {
      const d = mode === 'fixed' ? 700 : adaptiveCycleMs({ busy: mode === 'busy', idleTicks: mode === 'idle' ? ++idle : 0 });
      t += d; n++;
    }
    return n;
  }
  const idle60 = ticksIn60s('idle');
  const fixed60 = ticksIn60s('fixed');
  const busy60 = ticksIn60s('busy');
  assert(idle60 <= Math.floor(fixed60 * 0.45), '空闲 60s tick 次数应不到固定 700ms 的一半: idle=' + idle60 + ' fixed=' + fixed60);
  assert(idle60 >= 25 && idle60 <= 40, '空闲 60s 约 30~37 次: ' + idle60);
  assert(busy60 >= Math.floor(fixed60 * 1.6), '忙碌 60s tick 次数应明显多于固定 700ms: busy=' + busy60 + ' fixed=' + fixed60);
  ok('adaptiveCycleMs：忙碌 400ms、空闲 1600→2000ms、边界夹紧；60s 空闲 ' + idle60 + ' 次 vs 固定 ' + fixed60 + ' 次，忙碌 ' + busy60 + ' 次');

  console.log('\n[D] 守护自适应开关与优雅退出日志');
  const dAdapt = new Daemon({ port: 9999, apiPort: 49998, serve: false, logger: function () {} });
  assert.strictEqual(dAdapt.adaptivePoll, true, '未显式传 cycleMs 时默认启用自适应轮询');
  assert.strictEqual(dAdapt._pollBusy, true, '启动首轮按忙碌（先注入/宣告就绪）');
  const dFixed = new Daemon({ port: 9999, apiPort: 49998, serve: false, cycleMs: 300, logger: function () {} });
  assert.strictEqual(dFixed.adaptivePoll, false, '显式传 cycleMs（测试/调试）保持固定周期');
  const dOff = new Daemon({ port: 9999, apiPort: 49998, serve: false, adaptivePoll: false, logger: function () {} });
  assert.strictEqual(dOff.adaptivePoll, false, 'adaptivePoll:false 可显式关闭');
  const logged = [];
  const fake = { stopping: false, stopped: false, log: function (m) { logged.push(m); }, teardownPages: async function () {}, stop: function () { this.stopped = true; } };
  await Daemon.prototype.stopGraceful.call(fake);
  assert(logged.some(function (m) { return /收到停止请求/.test(m); }), '优雅退出应写一行关闭日志: ' + JSON.stringify(logged));
  assert.strictEqual(fake.stopped, true, 'stopGraceful 应调用 stop()');
  const dSrc = fs.readFileSync(path.join(ROOT, 'src', 'daemon.js'), 'utf8');
  assert(dSrc.includes("this.log('[退出] 收到停止请求"), 'daemon.js 应保留关闭日志');
  ok('Daemon：未传 cycleMs 启用自适应、传 cycleMs 保持固定；stopGraceful 写「收到停止请求」日志');

  console.log('\n[E] 页面侧 v1.10 信号（注入脚本输出）');
  const injectOut = buildInjectScript({ apiBase: 'http://127.0.0.1:1', token: 't' });
  assert(injectOut.includes('currentChatBusy') && injectOut.includes('liveTicking'), '注入脚本应包含 currentChatBusy / liveTicking');
  assert(injectOut.includes('MutationObserver') && injectOut.includes('startSideEffects'), '注入脚本应包含事件驱动的副作用调度');
  assert(injectOut.includes('setInterval(runSideEffects, 2000)'), '副作用保留 2000ms 低频兜底心跳');
  assert(!injectOut.includes('}, 1200)'), '旧的 1200ms 固定副作用轮询应已移除');
  assert(injectOut.includes('sideObserver.disconnect()'), 'teardown 应断开 MutationObserver');
  ok('注入脚本：autoEnhanceTick 产出 liveTicking/currentBusy；1200ms 固定轮询改为 MutationObserver 去抖 + 2000ms 兜底心跳并可随 teardown 清理');

  console.log('\n[F] 悬浮球可拖动（位置记忆 / 面板越界夹紧 / 还原）');
  assert(injectOut.includes('dbflow_fab_pos_v1') && injectOut.includes('function onFabPointerDown') && injectOut.includes('function endFabDrag'), '注入脚本应包含悬浮球拖动与位置记忆实现');
  assert(injectOut.includes('addEventListener(\'pointerdown\', onFabPointerDown)') && injectOut.includes('removeEventListener(\'pointerup\', endFabDrag, true)'), '拖动监听应可随 teardown 解绑');
  assert(injectOut.includes('getFabPos') && injectOut.includes('resetFabPos'), '应暴露 getFabPos / resetFabPos 供测试与面板还原');
  assert(injectOut.includes('function placePanel') && injectOut.includes('fab-reset'), '应有面板越界夹紧与设置页「还原位置」入口');
  assert(injectOut.includes('cursor:grab') && injectOut.includes('touch-action:none'), '悬浮球光标与触控样式应为可拖动');
  ok('注入脚本：悬浮球指针拖动 + localStorage 位置记忆 + 面板越界夹紧 + 设置页还原入口，且 teardown 解绑监听');

  console.log('\n[G] 小时级计时识别（v1.10.1 真机修复：超过 1 小时的「已处理 X 小时 Y 分 Z 秒」）');
  assert(injectOut.includes('function parseElapsedSec'), '注入脚本应提供 parseElapsedSec 统一解析计时文案');
  assert(injectOut.includes("已处理\\s*((?:\\d+\\s*(?:小时|时|分钟|分|秒)\\s*)+)"), '计时解析应同时支持 小时/时/分钟/分/秒 单位');
  assert(injectOut.includes("u === '小时' || u === '时'"), '小时应换算为 3600 秒');
  assert(injectOut.includes("(已处理|共用时|用时)") && injectOut.includes('(?:小时|时|分钟|分|秒)'), '进展指纹应把含小时的整段计时归一剔除');
  assert(dSrc.includes('liveTicking: pageTk.liveTicking === true'), '守护进程应把 liveTicking 传给停更自愈判定');
  ok('注入脚本：parseElapsedSec 解析「X 小时 Y 分 Z 秒 / Y 分 Z 秒 / Z 秒」；进展指纹归一剔除整段计时（含小时）');

  console.log('\n[H] 守护进程看门狗（v1.10.1：意外消失自动重启 / 正常停止退出 / 重启次数上限）');
  const wd = require('../src/watchdog.js');
  assert.strictEqual(typeof wd.decideWatchdog, 'function', 'watchdog 应导出 decideWatchdog');
  const winfo = { pid: 1234 };
  assert.strictEqual(wd.decideWatchdog({ info: null, alive: false, healthOk: false, deadTicks: 5 }), 'exit', 'daemon.json 不在（正常停止）→ 退出');
  assert.strictEqual(wd.decideWatchdog({ info: winfo, alive: true, healthOk: true, deadTicks: 0 }), 'wait', '守护存活且健康 → 等待');
  assert.strictEqual(wd.decideWatchdog({ info: winfo, alive: true, healthOk: false, deadTicks: 0 }), 'wait', '进程还在只是忙 → 不重启');
  assert.strictEqual(wd.decideWatchdog({ info: winfo, alive: false, healthOk: true, deadTicks: 3 }), 'wait', '健康接口正常 → 不重启');
  assert.strictEqual(wd.decideWatchdog({ info: winfo, alive: false, healthOk: false, deadTicks: 1 }), 'wait', '仅一次失联 → 再观察');
  assert.strictEqual(wd.decideWatchdog({ info: winfo, alive: false, healthOk: false, deadTicks: 2 }), 'restart', '连续两次失联 → 重启');
  const nowW = 1000000;
  assert.strictEqual(wd.decideWatchdog({ info: winfo, alive: false, healthOk: false, deadTicks: 2, recent: [nowW - 1000, nowW - 2000, nowW - 3000, nowW - 4000], now: nowW }), 'backoff', '10 分钟内已重启 4 次 → 进入冷却（v1.10.2 不永久放弃）');
  assert.strictEqual(wd.decideWatchdog({ info: winfo, alive: false, healthOk: false, deadTicks: 2, recent: [nowW - 11 * 60 * 1000], now: nowW }), 'restart', '超过 10 分钟的重启记录不计入上限');
  const cliSrc = fs.readFileSync(path.join(ROOT, 'src', 'cli.js'), 'utf8');
  assert(cliSrc.includes('spawnWatchdog') && cliSrc.includes("watchdog.js"), 'cli.js start 应拉起看门狗');
  assert(cliSrc.includes('uncaughtException') && cliSrc.includes('daemon-crash'), 'cli.js 应记录崩溃栈并写 daemon-crash 审计');
  const wdSrc = fs.readFileSync(path.join(ROOT, 'src', 'watchdog.js'), 'utf8');
  assert(wdSrc.includes('[看门狗]') && wdSrc.includes("'bin', 'dbflow.js'"), '看门狗应写日志并重新拉起守护进程');
  assert(wdSrc.includes("stdio: 'ignore'") && wdSrc.includes('DBFLOW_LOG_FILE') && !wdSrc.includes("'ignore', fd, fd") && !wdSrc.includes("'pipe', 'pipe'"),
    '看门狗重启守护应用 stdio ignore + DBFLOW_LOG_FILE 日志旁路（继承 fd/管道会让子进程偶发以退出码 5 静默结束）');
  assert(wdSrc.includes('const waitUp') && wdSrc.includes('attempt <= 3') && wdSrc.includes('正在重试'),
    '看门狗拉起后应核验新 PID 与健康接口，未起来自动重试（最多 3 次）');
  assert(cliSrc.includes('installLogTee') && cliSrc.includes('DBFLOW_LOG_FILE'), 'cli.js 应按 DBFLOW_LOG_FILE 旁路追加启动日志（看门狗重启后日志不断档）');
  ok('看门狗：意外消失（连续 2 次失联）自动重启并记日志；正常停止退出；10 分钟 4 次上限；cli 崩溃留痕');

  console.log('\n[I] 守护不掉线加固（v1.10.2：EPIPE 不崩溃 / 看门狗永不放弃 / 接口卡死重启 / 看门狗保活 / 交接不空档）');
  assert(cliSrc.includes("stream.on('error'") && cliSrc.includes('忽略 EPIPE'), 'cli.js 应吞掉 stdout/stderr 的 EPIPE 写管道错误，写日志失败不能让守护进程崩溃');
  assert(cliSrc.includes('crashHandled') && cliSrc.includes('safeCrashLog') && cliSrc.includes('fs.appendFileSync'), '崩溃日志应直接同步追加 launcher.log 且只处理一次（不依赖已断开的 stdout）');
  assert(cliSrc.includes('ensureWatchdog') && cliSrc.includes('watchdogPidAlive') && cliSrc.includes('setInterval(ensureWatchdog'), 'cli.js 应周期检查看门狗锁 PID 并在缺失时补拉');
  assert.strictEqual(wd.decideWatchdog({ info: winfo, alive: true, healthOk: false, hangTicks: 5, hangLimit: 12 }), 'wait', '接口短暂无响应（未到阈值）→ 继续观察');
  assert.strictEqual(wd.decideWatchdog({ info: winfo, alive: true, healthOk: false, hangTicks: 12, hangLimit: 12 }), 'restart', '进程在但接口连续无响应达到阈值 → 判定卡死并重启');
  assert.strictEqual(wd.decideWatchdog({ info: winfo, alive: false, healthOk: false, deadTicks: 2, recent: [nowW - 1000, nowW - 2000, nowW - 3000, nowW - 4000], now: nowW }), 'backoff', '10 分钟内重启达上限 → 进入冷却（不再永久放弃）');
  assert(wdSrc.includes("dec === 'backoff'") && wdSrc.includes('不会放弃') && wdSrc.includes('await sleep(backoffMs)'), '看门狗达上限应冷却后继续恢复，永不退出放弃');
  assert(wdSrc.includes('hangTicks') && wdSrc.includes('API 连续'), '看门狗应识别进程存活但接口卡死并写日志');
  assert(wdSrc.includes('for (let i = 0; i < 12 && !claimed; i++)') && wdSrc.includes('daemonPid'), '看门狗锁竞争应等待交接并写心跳，避免新守护启动时无人看守');
  assert(wdSrc.includes('守护进程已自动恢复'), '重启成功后看门狗应继续看守新 PID（不交棒空档）');
  ok('加固：EPIPE 吞错 + 崩溃日志直写一次 + 接口卡死重启 + 冷却永不放弃 + 看门狗保活 + 锁交接等待');

  console.log('\n通过 ' + pass + ' 项 v1.10 针对性测试');
})().catch(function (e) { console.error('失败: ' + (e && e.stack ? e.stack : e)); process.exit(1); });
