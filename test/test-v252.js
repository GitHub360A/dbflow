'use strict';
/**
 * v2.5.2 针对性测试：单次 CDP 往返合并轮询 + 长空闲退避
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { Daemon, adaptiveCycleMs } = require('../src/daemon');

const ROOT = path.resolve(__dirname, '..');
let pass = 0;
function ok(name) { pass++; console.log('✓ ' + name); }

function loadPollTick() {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'renderer', '09-api.js'), 'utf8');
  const m = /function pollTick\(opts\) \{[\s\S]*?\n  \}\n/.exec(src);
  assert(m, '09-api.js 应包含 pollTick 函数');
  return m[0];
}

(async function () {
  console.log('\n[A] pollPage：页面支持 pollTick 时仅 1 次 CDP 往返');
  const sample = {
    ok: true, version: '2.5.2',
    enhance: { running: true, count: 1, changed: false },
    patrol: { enabled: true, chats: [{ href: '/chat/abc' }] },
    candidate: { x: 10, y: 20, rule: 'autoApprove', label: '允许一次' },
    missed: null,
    continue: { x: 30, y: 40, label: '继续生成' },
    resumeConfirm: null,
    resume: { reason: 'stopped', sig: 'sig1' }
  };
  const calls = [];
  const conn = {
    cdp: {
      evaluate: async function (expr) {
        calls.push(expr);
        if (expr.includes('a.pollTick(')) return sample;
        return null;
      }
    }
  };
  const snap = await Daemon.prototype.pollPage.call({}, conn, {
    runCount: 2, patrol: true, autoContinue: true, autoResume: true,
    confirmResume: false, resumeCfg: { enabled: true, idleSec: 8 }
  });
  assert.strictEqual(calls.length, 1, '合并轮询应只有 1 次 Runtime.evaluate');
  assert(calls[0].includes('a.pollTick('), '应调用页面侧 pollTick');
  assert.deepStrictEqual(snap.tk, sample.enhance, 'autoEnhanceTick 快照应映射为 tk');
  assert.deepStrictEqual(snap.patrol, sample.patrol, '巡检快照应映射为 patrol');
  assert.deepStrictEqual(snap.cand, sample.candidate, '候选快照应映射为 cand');
  assert.strictEqual(snap.missed, null);
  assert.deepStrictEqual(snap.cc, sample.continue, '续接快照应映射为 cc');
  assert.deepStrictEqual(snap.rc, sample.resume, '追问快照应映射为 rc');
  ok('pollPage 合并 1 次往返 + 7 字段映射');

  console.log('\n[B] pollPage：旧页面缺 pollTick 时完整回退逐项调用');
  const calls2 = [];
  const conn2 = {
    cdp: {
      evaluate: async function (expr) {
        calls2.push(expr);
        if (expr.includes('a.pollTick(')) return null;
        if (expr.includes('autoEnhanceTick')) return { changed: false };
        if (expr.includes('findPendingConfirmChats')) return { enabled: false };
        if (expr.includes('findAllowCandidate')) return null;
        if (expr.includes('authSignalSnapshot')) return { missed: false };
        if (expr.includes('findContinueCandidate')) return null;
        if (expr.includes('confirmResumeSent')) return { pending: false, ok: true };
        if (expr.includes('findResumeCandidate')) return { skip: true };
        return null;
      }
    }
  };
  const snap2 = await Daemon.prototype.pollPage.call({}, conn2, {
    runCount: 0, patrol: true, autoContinue: true, autoResume: true, confirmResume: true,
    resumeCfg: { enabled: true, idleSec: 8 }
  });
  assert.strictEqual(calls2.length, 7, '回退应发起 1 次 pollTick 探测 + 6 次逐项调用');
  assert.deepStrictEqual(snap2.tk, { changed: false });
  assert.deepStrictEqual(snap2.patrol, { enabled: false });
  assert.deepStrictEqual(snap2.cand, null);
  assert.deepStrictEqual(snap2.missed, { missed: false });
  assert.deepStrictEqual(snap2.cf, { pending: false, ok: true });
  assert.strictEqual(snap2.cc, null);
  assert.strictEqual(snap2.rc, null, 'confirmResume 分支不应再找新候选');
  const calls3 = [];
  const conn3 = {
    cdp: {
      evaluate: async function (expr) {
        calls3.push(expr);
        if (expr.includes('a.pollTick(')) return null;
        if (expr.includes('findAllowCandidate')) return { x: 1, y: 2, rule: 'r', label: 'l' };
        return null;
      }
    }
  };
  const snap3 = await Daemon.prototype.pollPage.call({}, conn3, {
    runCount: 0, patrol: false, autoContinue: false, autoResume: false, confirmResume: false
  });
  assert.strictEqual(calls3.length, 3, '节流未到且有候选时应只探测 + 增强 + 候选');
  assert(!calls3.some(function (e) { return e.includes('findPendingConfirmChats'); }), '未到 4s 节流不应调用巡检');
  assert(!calls3.some(function (e) { return e.includes('authSignalSnapshot'); }), '有候选不应调用漏检快照');
  ok('pollPage 旧页面回退 3 种分支（全项 / 有候选 / 节流）');

  console.log('\n[C] 页面侧 pollTick：按原顺序执行、仅在需要时计算子项');
  const order = [];
  const sandbox = {
    disposed: false,
    VERSION: '2.5.2',
    window: { __DBFLOW__: {} },
    autoEnhanceTick: function (n) { order.push('enhance:' + n); return { running: false }; },
    findPendingConfirmChats: function (o) { order.push('patrol:' + o.throttleDeep); return { enabled: true }; },
    findAllowCandidate: function () { order.push('cand'); return null; },
    authSignalSnapshot: function () { order.push('missed'); return { missed: false }; },
    findContinueCandidate: function () { order.push('continue'); return null; },
    confirmResumeSent: function () { order.push('confirm'); return { pending: false }; },
    findResumeCandidate: function (o) { order.push('resume:' + o.idleSec); return null; }
  };
  vm.runInNewContext(loadPollTick() + '\nthis.__pollTick = pollTick;', sandbox);
  const res = sandbox.__pollTick({
    runCount: 3, patrol: true, autoContinue: true, autoResume: true,
    confirmResume: true, resumeCfg: { idleSec: 11 }
  });
  assert.strictEqual(res.ok, true);
  assert.deepStrictEqual(order, ['enhance:3', 'patrol:true', 'cand', 'missed', 'continue', 'confirm']);
  assert.strictEqual(res.resume, null, 'confirmResume 分支不应调用 findResumeCandidate');
  const order2 = [];
  sandbox.autoEnhanceTick = function () { order2.push('enhance'); return { running: false }; };
  sandbox.findAllowCandidate = function () { order2.push('cand'); return { x: 1, y: 2 }; };
  sandbox.authSignalSnapshot = function () { order2.push('missed'); return null; };
  sandbox.findPendingConfirmChats = function () { order2.push('patrol'); return null; };
  sandbox.findContinueCandidate = function () { order2.push('continue'); return null; };
  sandbox.findResumeCandidate = function () { order2.push('resume'); return null; };
  const res2 = sandbox.__pollTick({
    runCount: 0, patrol: false, autoContinue: true, autoResume: true, confirmResume: false, resumeCfg: { idleSec: 8 }
  });
  assert.deepStrictEqual(order2, ['enhance', 'cand', 'continue', 'resume']);
  assert.deepStrictEqual(res2.candidate, { x: 1, y: 2 });
  assert.strictEqual(res2.missed, null, '有候选时不应调用 authSignalSnapshot');
  sandbox.disposed = true;
  assert.strictEqual(sandbox.__pollTick({}), null, 'teardown 后返回 null');
  ok('页面侧 pollTick：7 项执行顺序 / 按需短路 / 卸载保护');

  console.log('\n[D] 长空闲退避与接线');
  const d = new Daemon({ port: 1, apiPort: 1, serve: false });
  assert.strictEqual(d.pollIdleMaxMs, 3000, '默认长空闲退避应为 3000ms');
  assert.strictEqual(adaptiveCycleMs({ busy: false, idleTicks: 4 }), 2000, '纯函数默认仍为 2000ms，不破坏历史断言');
  const d2 = new Daemon({ port: 1, apiPort: 1, serve: false, pollIdleMaxMs: 2500 });
  assert.strictEqual(d2.pollIdleMaxMs, 2500, '显式覆盖应生效');
  const dsrc = fs.readFileSync(path.join(ROOT, 'src', 'daemon.js'), 'utf8');
  const tickSrc = dsrc.slice(dsrc.indexOf('  async tick() {'), dsrc.indexOf('  async pageEval('));
  assert.strictEqual((tickSrc.match(/this\.pollPage\(conn,/g) || []).length, 1, 'tick 每页应只调用一次 pollPage');
  assert(!tickSrc.includes("a.autoEnhanceTick?"), 'tick 不应再直接逐项 evaluate autoEnhanceTick');
  assert(!tickSrc.includes('a.findAllowCandidate()'), 'tick 不应再直接逐项 evaluate findAllowCandidate');
  const inject = fs.readFileSync(path.join(ROOT, 'src', 'inject.js'), 'utf8');
  assert(inject.includes('pollTick: pollTick'), 'inject.js 应暴露 pollTick');
  assert(inject.includes("const VERSION = '2.5.2'"), 'inject.js 版本应同步为 2.5.2');
  ok('长空闲退避 3000ms + 接线与构建同步校验');

  console.log('\nv2.5.2 针对性测试通过：' + pass + ' 组');
})().catch(function (e) {
  console.error(e);
  process.exit(1);
});
