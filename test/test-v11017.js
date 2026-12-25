'use strict';
/**
 * v1.10.17 针对性测试：
 *  [A] 外层官方启动器不存在、回退内层时写明确日志与审计字段（黑盒 DoubaoGuard，不碰真实豆包）
 *  [B] inject 源码接线扫描（无 <a href> 按 data-conversation-id 兜底）
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const { DoubaoGuard, preferLauncherPath, outerLauncherPath } = require(path.join(ROOT, 'src/guard'));

let passed = 0;
function ok(name) { passed++; console.log('  ✓ ' + name); }

function makeGuard(appPath, logs, audits, launched, fail) {
  return new DoubaoGuard({
    port: 0,
    checkFn: () => Promise.resolve(false),
    findFn: () => ({ path: appPath }),
    launchFn: (p, args) => {
      launched.push({ path: p, args: args });
      return Promise.resolve(fail ? { ok: false, error: 'mock fail' } : { ok: true, pid: 12345 });
    },
    isEnabled: () => true,
    downThreshold: 1,
    cooldownMs: 0,
    intervalMs: 0,
    logger: (l) => logs.push(l),
    onAudit: (e) => audits.push(e)
  });
}

(async function () {
  console.log('\n[A] preferLauncherPath / outerLauncherPath 纯函数（外层尚未存在）');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dbflow-launch-1017-'));
  try {
    const inner = path.join(tmp, 'Doubao', 'app', 'Doubao.exe');
    const outer = path.join(tmp, 'Doubao', 'Doubao.exe');
    fs.mkdirSync(path.dirname(inner), { recursive: true });
    fs.writeFileSync(inner, '');
    assert.strictEqual(outerLauncherPath(inner), outer);
    assert.strictEqual(outerLauncherPath(outer), '');
    assert.strictEqual(outerLauncherPath('C:/x/other/App.exe'), '');
    assert.strictEqual(preferLauncherPath(inner), inner, '外层缺失时退回内层');
    ok('outerLauncherPath 与 preferLauncherPath：外层推导/缺失回退');

    console.log('\n[B] 回退内层的黑盒日志与审计');
    let logs = [], audits = [], launched = [];
    await makeGuard(inner, logs, audits, launched, false).tick(true);
    assert.strictEqual(launched.length, 1);
    assert.strictEqual(launched[0].path, inner);
    assert(logs.some(l => l.includes('外层官方启动器不存在') && l.includes('回退使用内层路径')), '回退应写明确日志: ' + JSON.stringify(logs));
    assert.strictEqual(audits[0].type, 'doubao-auto-restart');
    assert.strictEqual(audits[0].fallbackToInner, true);
    assert.strictEqual(audits[0].originalPath, inner);
    ok('外层缺失回退内层：日志明确提示 + 审计 fallbackToInner=true');

    logs = []; audits = []; launched = [];
    await makeGuard(inner, logs, audits, launched, true).tick(true);
    assert.strictEqual(audits[0].type, 'doubao-auto-restart-failed');
    assert.strictEqual(audits[0].fallbackToInner, true);
    ok('回退内层且启动失败：失败审计也记录 fallbackToInner=true');

    fs.writeFileSync(outer, '');
    assert.strictEqual(preferLauncherPath(inner), outer, '外层存在时优先外层');
    logs = []; audits = []; launched = [];
    await makeGuard(inner, logs, audits, launched, false).tick(true);
    assert.strictEqual(launched[0].path, outer);
    assert(!logs.some(l => l.includes('回退使用内层路径')), '走外层时不应写回退日志');
    assert.strictEqual(audits[0].fallbackToInner, false);
    ok('外层 launcher 可用：优先外层、无回退日志、审计 fallbackToInner=false');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }

  console.log('\n[C] 页面运行时接线（无 <a href> 的会话容器兜底）');
  const auth = fs.readFileSync(path.join(ROOT, 'src/renderer/02-auth.js'), 'utf8');
  const inj = fs.readFileSync(path.join(ROOT, 'src/inject.js'), 'utf8');
  assert(auth.includes('function findConversationContainer(node)'));
  assert(auth.includes("cur.getAttribute('data-conversation-id') || cur.getAttribute('data-chat-id')"));
  assert(auth.includes("href = '/chat/' + conv.id"));
  assert(auth.includes("document.querySelectorAll('[data-conversation-id], [data-chat-id]')"));
  assert(auth.includes("if (!href || !/^\\/chat\\/[a-z0-9_-]{1,64}$/i.test(href) || seen[href]) continue;"), '生成 href 仍必须校验站内路径');
  assert(inj.includes('function findConversationContainer(node)') && inj.includes("document.querySelectorAll('[data-conversation-id], [data-chat-id]')"), 'inject.js 应与分片同步');
  ok('scanPendingChatsDom / openPendingChat 已接 data-conversation-id 兜底且保留路径白名单');

  console.log('\n[v1.10.17] ' + passed + ' 项通过');
})().catch(e => { console.error(e); process.exit(1); });
