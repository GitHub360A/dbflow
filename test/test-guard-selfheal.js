'use strict';

/**
 * v1.8.8 针对性回归测试（不依赖 chromium）：
 *  1. daemon.tick() 在 CDP listTargets 抛错（豆包崩溃/端口不可达）时，guard.tick 仍必须被调用
 *  2. listTargets 的 fetch 带 AbortSignal 超时，避免永久挂起锁死 tickBusy
 *  通过 mock require 注入，隔离真实网络与页面。
 */

const assert = require('assert');
const path = require('path');
const Module = require('module');

let pass = 0;
function ok(name) { pass++; console.log('  ✓ ' + name); }

// ---- 1. 静态检查：guard.tick 调用必须出现在 listTargets 之前 ----
const daemonSrc = require('fs').readFileSync(path.join(__dirname, '..', 'src', 'daemon.js'), 'utf8');
// 去掉注释行再判断，避免文档措辞干扰
const codeLines = daemonSrc.split('\n').filter(function (l) { return !/^\s*(\/\/|\*|\/\*)/.test(l); });
const codeNoComment = codeLines.join('\n');
const tickStart = codeNoComment.indexOf('async tick()');
const guardCall = codeNoComment.indexOf('await this.guard.tick()', tickStart);
const listCall = codeNoComment.indexOf('await listTargets(', tickStart);
assert(tickStart >= 0 && guardCall >= 0 && listCall >= 0, 'tick 内应同时含 guard.tick 与 listTargets');
assert(guardCall < listCall, 'guard.tick 必须在 listTargets 之前调用（否则 CDP 不可达时自愈失效）');
ok('源码结构：guard.tick 调用位于 listTargets 之前');

// ---- 2. 静态检查：listTargets fetch 带超时 ----
const cdpSrc = require('fs').readFileSync(path.join(__dirname, '..', 'src', 'cdp.js'), 'utf8');
const ltStart = cdpSrc.indexOf('async function listTargets');
const ltEnd = cdpSrc.indexOf('\n}', ltStart);
const ltBody = cdpSrc.slice(ltStart, ltEnd);
assert(/AbortSignal\.timeout|signal:/.test(ltBody), 'listTargets 的 fetch 必须带超时 signal');
ok('源码结构：listTargets fetch 带 AbortSignal 超时');

// ---- 3. 行为检查：CDP 抛错时 guard.tick 仍被调用 ----
// mock cdp.listTargets 让它抛错，mock store 避免真实 IO 依赖
const cdpPath = require.resolve('../src/cdp');
const storePath = require.resolve('../src/store');
const realCdp = require(cdpPath);
const realStore = require(storePath);

let guardTickCount = 0;
let listThrow = true;
const mockedCdp = Object.assign({}, realCdp, {
  listTargets: async function () {
    if (listThrow) throw new Error('mock: CDP 不可达');
    return [];
  }
});
require.cache[cdpPath].exports = mockedCdp;

// store mock：load 返回含必要字段的对象，其余方法透传
const mockedStore = Object.assign({}, realStore, {
  load: function () {
    return {
      enhance: {},
      config: { autoRestartDoubao: true },
      power: {},
      resume: {},
      accounts: []
    };
  }
});
require.cache[storePath].exports = mockedStore;

// 清掉 daemon 缓存后重新加载，使其拿到 mock
const daemonPath = require.resolve('../src/daemon');
delete require.cache[daemonPath];
const { Daemon } = require(daemonPath);

const logs = [];
const d = new Daemon({
  port: 9999, apiPort: 49999, serve: false, cycleMs: 50,
  logger: function (m) { logs.push(m); },
  doubaoDownThreshold: 1,
  doubaoCheckFn: async function () { return false; }, // 始终报告豆包关闭
  doubaoFindFn: async function () { return 'C:\\fake\\Doubao.exe'; },
  doubaoLaunchFn: async function () { return { ok: true, pid: 12345 }; }
});
let launched = 0;
const origOnAudit = d.audit.bind(d);
d.audit = function (entry) {
  if (entry && entry.type === 'doubao-auto-restart') launched++;
  return origOnAudit(entry);
};
// 直接包一层 guard.tick 计数（保留原逻辑）
const origGuardTick = d.guard.tick.bind(d.guard);
d.guard.tick = async function (force) { guardTickCount++; return origGuardTick(force); };

(async function () {
  await d.tick();
  assert(guardTickCount >= 1, 'CDP 抛错时 guard.tick 仍应被调用');
  ok('行为：CDP 不可达时 guard.tick 被调用（旧版此处为 0）');

  // 豆包报告关闭 + downThreshold=1 → 应触发自动拉起
  assert(launched >= 1, '豆包关闭时应触发自动拉起审计');
  ok('行为：豆包关闭时 guard 触发自动拉起（自愈生效）');

  assert(d.tickBusy === false, 'tick 结束后 tickBusy 必须复位');
  ok('行为：tick 结束 tickBusy 复位，主循环不死锁');

  // 恢复真实模块缓存，避免影响同进程后续测试
  require.cache[cdpPath].exports = realCdp;
  require.cache[storePath].exports = realStore;
  console.log('\n通过 ' + pass + '/' + pass + ' 项针对性回归测试');
  process.exit(0);
})().catch(function (e) {
  console.error('\n✗ 测试失败：' + (e && e.message ? e.message : e));
  process.exit(1);
});
