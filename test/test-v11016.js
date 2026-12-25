'use strict';
/**
 * v1.10.16 针对性测试：账号身份可读化（从本机快照提取豆包用户 ID，替代「账号 1 / 账号 2」默认名）
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  extractAccountUid, defaultAccountName, isDefaultAccountName, migrateDefaultAccountNames
} = require('../src/account-identity');
const { ApiServer } = require('../src/server');

const ROOT = path.resolve(__dirname, '..');
let pass = 0;
function ok(name) { pass++; console.log('✓ ' + name); }

(async function () {
  console.log('\n[A] extractAccountUid：从本机快照提取稳定用户 ID');
  assert.strictEqual(extractAccountUid({
    storage: { local: { flow_tea_user_id: '1819064310964084' } }, cookies: []
  }), '1819064310964084');
  assert.strictEqual(extractAccountUid({
    storage: { local: { uid: 'abc123', flow_tea_user_id: '1819064310964084' } }, cookies: []
  }), '1819064310964084', 'flow_tea_user_id 优先于泛用 uid');
  assert.strictEqual(extractAccountUid({
    storage: { local: {} }, cookies: [{ name: 'uid_tt', value: 'deadbeef' }, { name: '__tea__ug__uid', value: '4541987645123945' }]
  }), '4541987645123945', 'cookie 优先 __tea__ug__uid');
  assert.strictEqual(extractAccountUid({ storage: { local: { uid: 'x'.repeat(80) } }, cookies: [{ name: 'uid_tt', value: 'cafe1234' }] }), 'cafe1234', '过长/非法值跳过');
  assert.strictEqual(extractAccountUid({}), '');
  assert.strictEqual(extractAccountUid({ storage: { local: { flow_tea_user_id: 'bad token!' } }, cookies: [] }), '');
  ok('extractAccountUid 6 项：storage/cookie 优先级、容错、不伪造');

  console.log('\n[B] defaultAccountName：默认命名不再只显示「账号 N」');
  assert.strictEqual(defaultAccountName('1819064310964084', [], '2026-12-18T07:56:56.602Z'), '豆包 1819064310964084');
  assert.strictEqual(defaultAccountName('', [], '2026-12-18T07:56:56.602Z'), '账号 1', '无用户 ID 时保留旧兜底');
  const second = defaultAccountName('1819064310964084', [
    { name: '豆包 1819064310964084', createdAt: '2026-12-18T07:56:56.602Z' }
  ], '2026-12-19T04:02:20.006Z');
  assert(second.startsWith('豆包 1819064310964084 ') && second !== '豆包 1819064310964084', '同 ID 多份快照应按时分区分: ' + second);
  assert(isDefaultAccountName('账号 1') && isDefaultAccountName('账号 23'));
  assert(!isDefaultAccountName('豆包 1819064310964084') && !isDefaultAccountName('工作号'));
  ok('defaultAccountName + isDefaultAccountName：可辨识命名、同名避让、兜底与识别');

  console.log('\n[C] migrateDefaultAccountNames：历史「账号 1/2/3」幂等迁移');
  const sample = [
    { id: 'acc-1', name: '账号 1', uid: '', createdAt: '2026-12-18T07:56:56.602Z',
      storage: { local: { flow_tea_user_id: '1819064310964084' } }, cookies: [] },
    { id: 'acc-2', name: '账号 2', uid: '', createdAt: '2026-12-19T04:02:20.006Z',
      storage: { local: { flow_tea_user_id: '1819064310964084' } }, cookies: [] },
    { id: 'acc-3', name: '账号 3', uid: '', createdAt: '2026-12-19T04:05:44.276Z',
      storage: { local: { flow_tea_user_id: '1862334455667788' } }, cookies: [] },
    { id: 'acc-4', name: '工作号', uid: '', createdAt: '2026-12-20T00:00:00.000Z',
      storage: { local: { flow_tea_user_id: '1999000011112222' } }, cookies: [] }
  ];
  const changed = migrateDefaultAccountNames(sample);
  assert.strictEqual(changed.length, 4, '3 条默认名改名 + 4 条 uid 回填');
  assert(sample[0].name === '豆包 1819064310964084');
  assert(sample[1].name !== sample[0].name && sample[1].name.startsWith('豆包 1819064310964084 '), '同 uid 两份快照不重名');
  assert(sample[2].name === '豆包 1862334455667788');
  assert.strictEqual(sample[3].name, '工作号', '自定义名绝不覆盖');
  assert.strictEqual(sample[3].uid, '1999000011112222', '自定义名也回填 uid');
  assert.strictEqual(migrateDefaultAccountNames(sample).length, 0, '二次调用幂等');
  ok('migrateDefaultAccountNames：同 ID 区分、自定义名保护、uid 回填、幂等');

  console.log('\n[D] ApiServer.listAccounts 自动补全（mock 磁盘，不碰真机数据）');
  const written = [];
  const srv = new ApiServer({ port: 0 });
  let disk = [
    { id: 'acc-a', name: '账号 1', createdAt: '2026-12-18T07:56:56.602Z',
      storage: { local: { flow_tea_user_id: '1819064310964084' } }, cookies: [] },
    { id: 'acc-b', name: '私人号', createdAt: '2026-12-19T04:05:44.276Z',
      storage: { local: {} }, cookies: [{ name: 'uid_tt', value: 'cafe1234' }] }
  ];
  srv.loadAccounts = function () { return disk.map(function (a) { return Object.assign({}, a); }); };
  srv.writeAccount = function (a) { written.push(a); disk = disk.map(function (x) { return x.id === a.id ? a : x; }); };
  const list1 = srv.listAccounts();
  assert.strictEqual(list1[0].name, '豆包 1819064310964084');
  assert.strictEqual(list1[1].name, '私人号');
  assert.strictEqual(list1[1].uid, 'cafe1234');
  assert.strictEqual(written.length, 2);
  assert.strictEqual(srv.listAccounts().length, 2);
  assert.strictEqual(written.length, 2, '幂等后不再写盘');
  ok('ApiServer.listAccounts：迁移自动生效且不重复写盘');

  console.log('\n[E] 面板文案与注入产物同步');
  const render = fs.readFileSync(path.join(ROOT, 'src/renderer/07-render.js'), 'utf8');
  const auto = fs.readFileSync(path.join(ROOT, 'src/renderer/03-auto.js'), 'utf8');
  const inject = fs.readFileSync(path.join(ROOT, 'src/inject.js'), 'utf8');
  assert(render.includes('豆包用户 ID') && !render.includes('账号备注（可选）'), '面板引导说明应体现用户 ID 默认命名');
  assert(auto.includes('flow_tea_user_id'), 'probeLoginState 应识别 flow_tea_user_id');
  assert(inject.includes('豆包用户 ID') && inject.includes('flow_tea_user_id'), 'src/inject.js 应与分片同步');
  ok('面板文案 / 登录探测 / 注入产物一致');

  console.log('\n通过 ' + pass + ' 项 v1.10.16 针对性测试');
})().catch(function (e) {
  console.error('测试失败:', e && e.stack ? e.stack : e);
  process.exit(1);
});
