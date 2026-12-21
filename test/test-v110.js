// v1.10.0 针对性测试：版本单一来源 · 停更自愈防误触发（liveTicking/currentBusy）· 自适应轮询 · 事件驱动页面增强 · 关闭日志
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
  assert.strictEqual(rows.length, 6, '应校验 6 处（package / inject 外层 / inject 内层 / main.go / server.js / cli.js）');
  assert(rows.every(function (r) { return r.detail === pkg.version || /取自 package\.json/.test(r.name); }), '详情应显示当前版本: ' + JSON.stringify(rows));
  const cli = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'version.js'), 'check'], { encoding: 'utf8' });
  assert(cli.status === 0 && /版本校验通过：6 项/.test(cli.stdout), 'CLI check 应通过: ' + cli.stdout + cli.stderr);
  const injectSrc = fs.readFileSync(path.join(ROOT, 'src', 'inject.js'), 'utf8');
  assert(injectSrc.includes("const VERSION = '" + pkg.version + "';") && injectSrc.includes("var VERSION = '" + pkg.version + "';"), 'inject 外层/内层版本应与 package.json 一致');
  ok('version.js check：6 处源码版本一致（package / inject×2 / main.go / server.js / cli.js）且 CLI 退出码 0');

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

  console.log('\n通过 ' + pass + ' 项 v1.10 针对性测试');
})().catch(function (e) { console.error('失败: ' + (e && e.stack ? e.stack : e)); process.exit(1); });
