// v1.9.1 针对性回归测试：R1 首页豆包健康卡 + R2 自愈自检 + R3 异常聚合 + U3 审计可解释
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
let pass = 0;
function ok(name) { pass++; console.log('  ✓ ' + name); }

const inject = read('src/inject.js');
const daemon = read('src/daemon.js');
const server = read('src/server.js');
const guard = read('src/guard.js');

console.log('\n[R1] 首页豆包健康卡');
assert(inject.includes('data-k="doubao-state"'), '首页应有豆包健康状态字段');
assert(inject.includes('data-k="doubao-detail"'), '首页应有豆包健康详情字段');
assert(/dg\.launchCount/.test(inject) && /dg\.lastLaunchOk/.test(inject), '健康卡应显示累计自愈次数与上次拉起结果');
assert(/remote\.doubao/.test(inject), '健康卡应读 remote.doubao（guard.status）');
assert(/doubao: this\.daemon[\s\S]*doubaoStatus/.test(server), 'state 应暴露 doubao 字段');
ok('首页 5 张卡含豆包健康 + 自愈次数/拉起结果 + 数据链路');

console.log('\n[R2] 自愈链路健康自检（mock 演练）');
assert(/static selfTest\(\)/.test(guard), 'guard 应有 selfTest 静态方法');
assert(/launchFn: function \(\) \{ launched\+\+/.test(guard), '自检 launchFn 只记录不真启动');
assert(/checkFn: function \(\) \{ return Promise\.resolve\(false\)/.test(guard), '自检应模拟 CDP 断开');
assert(/guardSelfTest\(\)/.test(daemon), 'daemon 应暴露 guardSelfTest');
assert(/type: 'guard-selftest'/.test(daemon), '自检结果应记审计');
assert(/body\.action === 'selftest'/.test(server), 'server 应接 selftest 动作');
assert(/home-guard-selftest/.test(inject), '首页应有自愈自检按钮');
ok('自检入口/审计/前端动作齐全');

// 行为验证：mock 断连时仍触发拉起（真正防死锁回归）
const { DoubaoGuard } = require('../src/guard');
DoubaoGuard.selfTest().then(function (r) {
  assert(r.ok === true, '自检 ok 应为 true');
  assert(r.launched === 1, 'mock 断连应触发恰好一次模拟拉起');
  assert(r.audit && r.audit.indexOf('doubao-auto-restart') !== -1, '应产生自动拉起审计');
  ok('行为验证：CDP 断开路径仍走到拉起（死锁未回归，且未真启动豆包）');

  console.log('\n[R3] 异常聚合告警条');
  assert(/audit\.issues/.test(inject) && /home-issue-alert/.test(inject), '首页应有异常聚合告警条');
  assert(/home-audit-issue/.test(inject) && /ensureAudit\(true\)/.test(inject), '告警条应一键直达审计');
  assert(/issueTypes/.test(server) && /windowMs = 30/.test(server), 'server 应聚合最近 30 分钟异常');
  assert(/issues: issues/.test(server) && /issueCounts/.test(server), 'state 应返回 issues 与计数');
  assert(/guard-selftest': 'guardSelftest'/.test(server), '审计映射应含自检类型');
  ok('异常聚合（30 分钟窗口 + 首页告警 + 直达审计）');

  console.log('\n[R4/U3] 审计可解释');
  assert(/命中规则/.test(inject) && /点击方式/.test(inject), '审计项应有中文规则/点击方式标签');
  assert(/methodLabel/.test(inject) && /mouse: L\('鼠标点击'/.test(inject), '点击方式应做中文映射');
  assert(/原因'/.test(inject) && /已尝试'/.test(inject), '审计项应显示原因与尝试次数');
  ok('审计中文可解释：规则/方式/原因/尝试次数');

  console.log('\n[版本] 一致性');
  const pkg = JSON.parse(read('package.json'));
  const vm = pkg.version.split('.').map(Number);
  assert(/^\d+\.\d+\.\d+$/.test(pkg.version) && (vm[0] > 1 || (vm[0] === 1 && vm[1] >= 9)), 'package.json 应为 1.9.x 及以上: ' + pkg.version);
  assert(inject.includes("const VERSION = '" + pkg.version + "'"), 'inject 顶部 VERSION 应与 package.json 一致: ' + pkg.version);
  assert(inject.includes("var VERSION = '" + pkg.version + "'"), '页面脚本 VERSION 应与 package.json 一致: ' + pkg.version);
  ok('版本号三处一致（含页面脚本）');

  console.log('\n通过 ' + pass + ' 项 v1.9.1 回归检查');
}).catch(function (e) {
  console.error(e);
  process.exit(1);
});
