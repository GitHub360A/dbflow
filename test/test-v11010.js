'use strict';
// v1.10.10：豆包启动路径统一优先官方外层 launcher + 配置自检空白页/未响应页降噪
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const guard = require(path.join(ROOT, 'src/guard'));
const adapt = require(path.join(ROOT, 'src/adapt'));

let passed = 0;
function ok(name) { passed++; console.log('  ✓ ' + name); }

console.log('\n[A] 优先官方外层启动器');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dbflow-launch-'));
try {
  const appDir = path.join(tmp, 'Doubao', 'app');
  fs.mkdirSync(appDir, { recursive: true });
  const inner = path.join(appDir, 'Doubao.exe');
  const outer = path.join(tmp, 'Doubao', 'Doubao.exe');
  fs.writeFileSync(inner, '');
  assert.strictEqual(guard.preferLauncherPath(inner), inner, '外层缺失时退回内层');
  fs.writeFileSync(outer, '');
  assert.strictEqual(guard.preferLauncherPath(inner), outer, '外层存在时优先外层');
  assert.strictEqual(guard.preferLauncherPath(outer), outer, '已是外层则保持不变');
  assert.strictEqual(guard.preferLauncherPath('C:/x/other/App.exe'), 'C:/x/other/App.exe', '非 app 路径不改');
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
ok('preferLauncherPath：外层 Doubao.exe 优先，缺失才用 app 内层');

console.log('\n[B] 桌面启动器与守护接线');
const vbs = fs.readFileSync(path.join(ROOT, 'scripts/Launch-Doubao.vbs'), 'utf8');
assert.strictEqual(vbs.split(/\r?\n/).find(l => l.trim().startsWith('Option Explicit')).trim(), 'Option Explicit');
const iOuter = vbs.indexOf('Doubao\\Doubao.exe');
const iInner = vbs.indexOf('Doubao\\app\\Doubao.exe');
assert(iOuter > 0 && iInner > 0 && iOuter < iInner, '先外层后内层');
assert(vbs.includes('--remote-debugging-port=9222'));
const gsrc = fs.readFileSync(path.join(ROOT, 'src/guard.js'), 'utf8');
assert(gsrc.includes('const launchPath = preferLauncherPath(appPath)'));
assert(gsrc.includes('this.launchFn(launchPath, args)'));
assert(gsrc.includes('originalPath: appPath'));
ok('Launch-Doubao.vbs 与守护拉起均走外层 launcher 并记录原始路径');

console.log('\n[C] 适配自检空白页/未响应页不误判为选择器失效');
const groups = {};
adapt.SELECTOR_GROUPS.forEach(g => { groups[g.key] = g.selectors.map(s => [s, 1]); });
const good = { host: true, dbflow: true, dbflowVersion: '1.10.10', dbflowApi: ['ping'], visibleComposer: 1,
  ready: 'complete', htmlLen: 5000, bodyLen: 120, groups: groups };
assert.strictEqual(adapt.scorePage(good).level, 'ok');
const blank = Object.assign({}, good, { bodyLen: 0, htmlLen: 20 });
const sc = adapt.scorePage(blank);
assert.strictEqual(sc.level, 'blank');
assert(sc.blank && sc.notes.some(n => n.includes('空白')));
const sum = adapt.buildSummary({ cdpOk: true, pages: [{ score: sc }] });
assert(sum.advice.some(a => a.includes('空白或尚未渲染')));
assert(!sum.advice.some(a => a.includes('更新 src/inject.js')), '空白页不建议改选择器');
const timeout = adapt.buildSummary({ cdpOk: true, pages: [{ error: 'evaluate timeout' }] });
assert(timeout.advice.some(a => a.includes('没有响应 CDP 探测')));
assert.strictEqual(timeout.unresponsive, 1);
ok('空白/未响应页给出重试或重开豆包建议，不再误导为改选择器');

console.log('\n[v1.10.10] ' + passed + ' 项通过');
