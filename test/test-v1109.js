'use strict';
// v1.10.9：豆包版本升级适配自检（只读探测 / 版本指纹审计 / 一键脚本 / Playbook）
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const adapt = require(path.join(ROOT, 'src/adapt'));

let passed = 0;
function ok(name) { passed++; console.log('  ✓ ' + name); }

function mockGroups(overrides) {
  const g = {};
  for (const item of adapt.SELECTOR_GROUPS) {
    g[item.key] = item.selectors.map(s => [s, 1]);
  }
  return Object.assign(g, overrides || {});
}

console.log('\n[A] 版本指纹解析');
assert.strictEqual(adapt.parseBrowserVersion('Chrome/147.0.7727.149').chromium, '147.0.7727.149');
assert.strictEqual(adapt.parseBrowserVersion('').chromium, null);
ok('从 CDP /json/version 解析 Chromium/豆包版本');

console.log('\n[B] 单页与汇总评分');
const good = { host: true, dbflow: true, dbflowVersion: '1.10.9', dbflowApi: ['ping'], visibleComposer: 1,
  ready: 'complete', htmlLen: 5000, bodyLen: 120, groups: mockGroups() };
assert.strictEqual(adapt.scorePage(good).level, 'ok');
const deg = Object.assign({}, good, { groups: mockGroups({ stopButton: [['x', 0], ['y', 0]] }) });
assert.strictEqual(adapt.scorePage(deg).level, 'ok', '停止按钮仅在生成中出现，缺失不判退化');
assert(adapt.scorePage(deg).notes.length > 0);
assert.strictEqual(adapt.isBackgroundPage('doubao://doubao-background/'), true);
assert.strictEqual(adapt.isBackgroundPage('doubao://doubao-chat/chat/123'), false);
const blank = Object.assign({}, good, { bodyLen: 0, htmlLen: 20 });
assert.strictEqual(adapt.scorePage(blank).level, 'blank', '空白页不判定为选择器失效');
const sumBlank = adapt.buildSummary({ cdpOk: true, pages: [{ score: adapt.scorePage(blank) }] });
assert(sumBlank.advice.some(a => a.includes('空白或尚未渲染')), '空白页给出重试/重开豆包建议');
const sumErr = adapt.buildSummary({ cdpOk: true, pages: [{ error: 'evaluate timeout' }] });
assert(sumErr.advice.some(a => a.includes('没有响应 CDP 探测')), '未响应页给出未加载建议');
const noComposer = Object.assign({}, good, { visibleComposer: 0,
  groups: mockGroups({ composer: [['a', 0], ['b', 0]] }) });
assert.strictEqual(adapt.scorePage(noComposer).level, 'missing');
const noPanel = Object.assign({}, good, { host: false, dbflow: false });
assert.strictEqual(adapt.scorePage(noPanel).level, 'missing');
ok('核心项缺失=missing、可选观测项缺失=ok、空白页=blank、全部命中=ok');

const rep = { cdpOk: false, pages: [] };
assert.strictEqual(adapt.buildSummary(rep).level, 'missing');
assert(adapt.buildSummary(rep).advice.some(a => a.includes('9222')));
const rep2 = { cdpOk: true, pages: [
  { score: Object.assign({}, adapt.scorePage(good), { dbflowVersion: '1.10.8' }) },
  { score: Object.assign({}, adapt.scorePage(good), { dbflowVersion: '1.10.9' }) }
] };
assert(adapt.buildSummary(rep2).advice.some(a => a.includes('版本不一致')));
ok('汇总给出 CDP 与面板版本不一致的可执行建议');

console.log('\n[C] 与注入实现一致性');
const inj = fs.readFileSync(path.join(ROOT, 'src/inject.js'), 'utf8');
const sel = adapt.SELECTOR_GROUPS.find(g => g.key === 'composer');
for (const s of sel.selectors.slice(0, 2)) assert(inj.includes("'" + s + "'"), 'inject 缺少 ' + s);
assert(inj.includes('PENDING_BADGE_SEL') && inj.includes('conversation-list-v2-status-pending-confirmation'));
assert(adapt.PROBE_EXPR.includes('__SELECTORS__') && !adapt.PROBE_EXPR.includes('Runtime.evaluate'));
ok('适配清单与 inject.js 核心选择器同步，探针为只读表达式');

console.log('\n[D] CLI 与守护自动记录');
const cli = fs.readFileSync(path.join(ROOT, 'src/cli.js'), 'utf8');
assert(cli.includes("const adapt = require('./adapt')"));
assert(cli.includes("cmd === 'adapt'"));
assert(cli.includes('async function cmdAdapt'));
assert(cli.includes('dbflow adapt'));
const daemon = fs.readFileSync(path.join(ROOT, 'src/daemon.js'), 'utf8');
assert(daemon.includes('checkDoubaoVersion'));
assert(daemon.includes("adapt.recordDaemonVersion"));
ok('dbflow adapt 命令与守护版本指纹审计已接线');

console.log('\n[E] 报告落盘与审计节流');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbflow-adapt-'));
try {
  const r = { at: new Date().toISOString(), cdpPort: 9222, cdpOk: true,
    browser: { raw: 'Chrome/147.0.7727.149', chromium: '147.0.7727.149' },
    pages: [], summary: { level: 'ok', pages: 0, okPages: 0, advice: [] } };
  assert.strictEqual(adapt.saveReport(r, dir).changed, true);
  assert.strictEqual(adapt.saveReport(r, dir).changed, false);
  r.browser = { raw: 'Chrome/148.0.1.1', chromium: '148.0.1.1' };
  assert.strictEqual(adapt.saveReport(r, dir).changed, true);
  const lines = fs.readFileSync(path.join(dir, 'audit', 'doubao-version.jsonl'), 'utf8').trim().split('\n');
  assert.strictEqual(lines.length, 2);
  const st = { lastBrowser: '', lastAt: 0 };
  assert(adapt.recordDaemonVersion('Chrome/147.0.7727.149', dir, st));
  assert.strictEqual(adapt.recordDaemonVersion('Chrome/147.0.7727.149', dir, st), null);
  assert(adapt.recordDaemonVersion('Chrome/148.0.1.1', dir, st));
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
ok('报告落盘、版本/等级变化追加审计、同版本节流');

console.log('\n[F] 一键脚本、手册与打包');
const cmd = fs.readFileSync(path.join(ROOT, 'scripts/Check-Doubao-Adapt.cmd'), 'utf8');
assert(cmd.includes('adapt') && !/taskkill|runas/i.test(cmd));
const build = fs.readFileSync(path.join(ROOT, 'scripts/build-win-portable.sh'), 'utf8');
assert(build.includes('cp scripts/Check-Doubao-Adapt.cmd'));
const play = fs.readFileSync(path.join(ROOT, 'docs/DOUBAO-UPGRADE-PLAYBOOK.md'), 'utf8');
assert(play.includes('dbflow adapt') && play.includes('audit/doubao-version.jsonl') && play.includes('install-backups'));
ok('Check-Doubao-Adapt.cmd 纳入发布包，升级手册给出 SOP 与红线');

console.log('\n[v1.10.9] ' + passed + ' 项通过');
