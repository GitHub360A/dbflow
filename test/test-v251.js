'use strict';
/**
 * v2.5.1 针对性测试：跨会话巡检「打开→1.5s 切回」死循环根治
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { patrolShouldReturn, Daemon } = require('../src/daemon');
const adapt = require('../src/adapt');

const ROOT = path.resolve(__dirname, '..');
let pass = 0;
function ok(name) { pass++; console.log('✓ ' + name); }

(async function () {
  console.log('\n[A] patrolShouldReturn：仅在待确认会话处理完/离开/超时后切回');
  const H = '/chat/38455224312212482';
  const O = '/chat/creation';
  // 刚打开待确认会话：仍在目标会话且仍待确认 → 不切回（这是 v2.5.0 死循环的根因）
  assert.strictEqual(patrolShouldReturn({
    patrolOrigin: O, patrolHref: H, chats: [{ href: H, title: 'SK-D748' }],
    current: H, elapsedMs: 2000
  }), false, '刚打开待确认会话时绝不能切回');
  assert.strictEqual(patrolShouldReturn({
    patrolOrigin: O, patrolHref: H, chats: [{ href: H }],
    current: H, elapsedMs: 30000
  }), false, '授权卡片尚未处理、停留 30s 仍应给放行机会');
  // 授权已被放行 / 拒绝：待确认清单不再包含目标会话 → 切回
  assert.strictEqual(patrolShouldReturn({
    patrolOrigin: O, patrolHref: H, chats: [], current: H, elapsedMs: 2000
  }), true, '待确认标记消失后可切回原会话');
  // 用户自己离开了目标会话 → 切回
  assert.strictEqual(patrolShouldReturn({
    patrolOrigin: O, patrolHref: H, chats: [{ href: H }], current: O, elapsedMs: 2000
  }), true, '用户主动离开目标会话后不再强行停留');
  // 最小停留保护 + 最大停留兜底
  assert.strictEqual(patrolShouldReturn({
    patrolOrigin: O, patrolHref: H, chats: [], current: H, elapsedMs: 1000
  }), false, '不足最小停留 1.5s 不切回');
  assert.strictEqual(patrolShouldReturn({
    patrolOrigin: O, patrolHref: H, chats: [{ href: H }], current: H, elapsedMs: 61000
  }), true, '超过 60s 最大停留兜底切回，避免永久停留');
  assert.strictEqual(patrolShouldReturn({
    patrolOrigin: '', patrolHref: H, chats: [], current: H, elapsedMs: 10000
  }), false, '未处于巡检态不切回');
  ok('patrolShouldReturn 7 项：目标会话待确认不切回 / 处理完切回 / 用户离开 / 最小与最大停留');

  console.log('\n[B] 守护巡检接线与版本单测加固');
  const dsrc = fs.readFileSync(path.join(ROOT, 'src', 'daemon.js'), 'utf8');
  assert(dsrc.includes('patrolShouldReturn: patrolShouldReturn'), 'patrolShouldReturn 应导出供回归测试');
  assert(dsrc.includes('conn.patrolHref = target.href;'), '打开待确认会话时应记录目标 href');
  assert(dsrc.includes('patrolShouldReturn({'), '巡检切回分支应使用新判定');
  assert(!dsrc.includes("} else if (conn.patrolOrigin && patNow - (conn.patrolAt || 0) > 1500) {"), '旧误判分支应已移除');
  assert(fs.readFileSync(path.join(ROOT, 'test', 'test-v240.js'), 'utf8').includes("require('../package.json').version"), '旧版本断言应读 package.json，避免升版后 CI 误报');
  ok('接线与 CI 加固 5 项：导出/目标 href/新判定/旧分支移除/版本单一来源');

  console.log('\n[C] 创作页适配自检不误报 missing、不弹桌面通知');
  assert.strictEqual(adapt.isNonChatPage('chrome://doubao-chat/chat/creation'), true);
  assert.strictEqual(adapt.isNonChatPage('chrome://doubao-chat/chat/creation?from=tab'), true);
  assert.strictEqual(adapt.isNonChatPage('chrome://doubao-chat/chat/38455224312212482'), false);
  assert.strictEqual(adapt.isBackgroundPage('doubao://doubao-background'), true);
  const skipSum = adapt.buildSummary({
    cdpOk: true, browser: { raw: 'Chrome/147.0.7727.149' },
    pages: [
      { title: '豆包创作', url: 'chrome://doubao-chat/chat/creation', skipped: true, skipReason: 'non-chat' },
      { title: '', url: 'doubao://doubao-background', skipped: true, skipReason: 'background' }
    ]
  });
  assert.strictEqual(skipSum.level, 'skipped', '只有非对话页/后台页时应为 skipped，不伪造 ok 也不误报 missing');
  const audits = [], logs = [];
  let notices = 0;
  const fake = {
    _adaptCheck: { running: true, tries: 0, browser: 'Chrome/147.0.7727.149', timer: null },
    audit: (e) => audits.push(e),
    log: (m) => logs.push(m),
    emitNotice: () => { notices++; return Promise.resolve(); }
  };
  const r = Daemon.prototype.handleAdaptReport.call(fake, { summary: skipSum, pages: [] }, 'Chrome/147.0.7727.149');
  assert.strictEqual(r.action, 'done');
  assert.strictEqual(r.level, 'skipped');
  assert.strictEqual(audits.length, 1, '应静默记一条审计');
  assert.strictEqual(audits[0].level, 'skipped', '审计等级应为 skipped（不伪造 ok）');
  assert.strictEqual(notices, 0, 'skipped 不应弹桌面通知');
  assert(logs.some(m => m.includes('自动自检跳过')), '应写明跳过原因');
  ok('适配自检 8 项：创作页识别 / skipped 等级 / 静默审计 / 零通知');

  console.log('\n合计 ' + pass + ' 项通过');
})().catch(function (e) {
  console.error('✗ ' + (e && e.stack ? e.stack : e));
  process.exit(1);
});
