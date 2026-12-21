// v1.9.5 账号登录态健康检查针对性测试：
// 探测判定（纯函数）、守护进程登录态边沿（失效 / 持续 / 未知不误判 / 恢复 / 再次失效）、
// 多页面探测、切换前自动快照（更新 / 新建 / 覆盖 / 跳过）、账号导出格式版本与 v1 兼容导入、
// /api/accounts health 动作、/api/state.accountHealth、审计汇总 login-expired / login-restored。
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmpHome = path.join(os.tmpdir(), 'dbflow-v195-' + Date.now());
process.env.DBFLOW_HOME = tmpHome;
fs.rmSync(tmpHome, { recursive: true, force: true });

const store = require('../src/store');
const security = require('../src/security');
const { ApiServer } = require('../src/server');
const { Daemon, classifyLoginProbe } = require('../src/daemon');

let pass = 0;
function ok(name) { pass++; console.log('  ✓ ' + name); }

function mkDaemon() {
  const events = [], audits = [], logs = [];
  const d = Object.create(Daemon.prototype);
  d.accountHealth = { status: 'unknown', reason: '', evidence: '', uid: '', at: 0, since: 0, lastOkAt: 0, lastExpiredAt: 0, lastRestoredAt: 0 };
  d._loginExpired = false;
  d.audit = function (e) { audits.push(e); };
  d.log = function (m) { logs.push(m); };
  d.engine = { emitEvent: function (n) { events.push(n); return Promise.resolve(); } };
  d.conns = new Map();
  return { d, events, audits, logs };
}

function mkAccDaemon(initial) {
  const st = { accounts: initial.map(function (a) { return Object.assign({}, a); }) };
  const audits = [], logs = [], wrote = [];
  const d = Object.create(Daemon.prototype);
  d.accountHealth = { status: 'ok' };
  d._loginExpired = false;
  d.audit = function (e) { audits.push(e); };
  d.log = function (m) { logs.push(m); };
  d.primaryConn = function () { return { title: '对话 - 豆包' }; };
  d.__snap = { uid: 'u1', cookies: [{ name: 'fresh' }], storage: { local: { k: 'v' }, session: {} }, url: 'http://127.0.0.1/chat/1' };
  d.captureAccount = async function (name) {
    return { id: 'acc-snap-' + name, name: name, uid: d.__snap.uid, cookies: d.__snap.cookies, storage: d.__snap.storage, url: d.__snap.url, active: false };
  };
  d.server = {
    loadAccounts: function () { return st.accounts; },
    writeAccount: function (a) {
      wrote.push(a);
      const i = st.accounts.findIndex(function (x) { return x.id === a.id; });
      if (i >= 0) st.accounts[i] = a; else st.accounts.push(a);
    },
    clearActiveAccount: function () { st.accounts.forEach(function (a) { a.active = false; }); }
  };
  return { d, st, audits, logs, wrote };
}

(async function () {
  console.log('\n[A] 探测判定纯函数 classifyLoginProbe');
  assert.deepStrictEqual(classifyLoginProbe(null), { status: 'unknown', reason: 'no-probe', evidence: '' }, '空探测 → unknown');
  assert.deepStrictEqual(classifyLoginProbe('oops'), { status: 'unknown', reason: 'no-probe', evidence: '' }, '非对象 → unknown');
  assert.deepStrictEqual(classifyLoginProbe({ state: 'ok' }), { status: 'ok', reason: 'session-ok', evidence: '' }, 'ok 默认 reason');
  assert.deepStrictEqual(
    classifyLoginProbe({ state: 'expired', reason: 'login-lost-dialog', evidence: '  登录已失效\n请重新登录  ' }),
    { status: 'expired', reason: 'login-lost-dialog', evidence: '登录已失效 请重新登录' }, 'expired 保留并压缩 evidence');
  assert.deepStrictEqual(classifyLoginProbe({ state: 'expired' }), { status: 'expired', reason: 'login-required', evidence: '' }, 'expired 缺 reason → login-required');
  assert.deepStrictEqual(classifyLoginProbe({ state: 'weird', reason: 'x' }), { status: 'unknown', reason: 'x', evidence: '' }, '未知 state → unknown');
  const longEv = classifyLoginProbe({ state: 'expired', reason: 'http-401', evidence: '401 ' + 'x'.repeat(300) });
  assert(longEv.status === 'expired' && longEv.evidence.length === 120, 'evidence 应截断到 120 字符: ' + longEv.evidence.length);
  const longReason = classifyLoginProbe({ state: 'ok', reason: 'r'.repeat(100) });
  assert(longReason.reason.length === 40, 'reason 应截断到 40 字符');
  ok('判定纯函数：null/非对象/ok/expired/缺省 reason/未知 state/超长截断');

  console.log('\n[B] 守护进程登录态边沿（login-expired / login-restored）');
  const ev = mkDaemon();
  const expProbe = { state: 'expired', reason: 'login-lost-dialog', evidence: '登录已失效，请重新登录', uid: 'u-9' };
  ev.d.applyLoginHealth(classifyLoginProbe(expProbe), expProbe, '星图助手');
  assert.strictEqual(ev.d.accountHealth.status, 'expired', '首次失效 → expired');
  assert.strictEqual(ev.d._loginExpired, true, '标记已告警');
  assert(ev.audits.length === 1 && ev.audits[0].type === 'login-expired' && ev.audits[0].reason === 'login-lost-dialog' && /登录已失效/.test(ev.audits[0].evidence) && ev.audits[0].page === '星图助手', '应写 login-expired 审计（含原因/证据/页面）: ' + JSON.stringify(ev.audits[0]));
  assert.deepStrictEqual(ev.events, ['login-expired'], '应触发一次 login-expired 事件');
  assert(ev.d.accountHealth.lastExpiredAt > 0 && ev.d.accountHealth.since > 0 && ev.d.accountHealth.uid === 'u-9', '应记录时间/uid');
  assert(ev.logs.some(function (l) { return /登录态失效/.test(l); }), '应写失效日志');

  ev.d.applyLoginHealth(classifyLoginProbe(expProbe), expProbe, '星图助手');
  assert(ev.audits.length === 1 && ev.events.length === 1, '持续失效不重复写审计/事件');

  // 页面跳转/加载中 → unknown：不解除告警、不误发恢复
  ev.d.applyLoginHealth(classifyLoginProbe({ state: 'unknown' }), { state: 'unknown' }, '星图助手');
  assert.strictEqual(ev.d.accountHealth.status, 'unknown', 'unknown 更新状态');
  assert.strictEqual(ev.d._loginExpired, true, 'unknown 不解除失效告警');
  assert.strictEqual(ev.audits.length, 1, 'unknown 不写审计');

  // 恢复 ok → login-restored，且触发恢复边沿
  ev.d.applyLoginHealth(classifyLoginProbe({ state: 'ok', reason: 'composer-visible' }), { state: 'ok' }, '星图助手');
  assert.strictEqual(ev.d.accountHealth.status, 'ok', '恢复为 ok');
  assert.strictEqual(ev.d._loginExpired, false, '清除失效告警标记');
  assert(ev.audits.length === 2 && ev.audits[1].type === 'login-restored' && ev.audits[1].reason === 'composer-visible', '应写 login-restored 审计: ' + JSON.stringify(ev.audits[1]));
  assert(ev.d.accountHealth.lastRestoredAt > 0 && ev.d.accountHealth.lastOkAt > 0, '应记录恢复/正常时间');
  assert(ev.events.length === 1, '恢复不触发事件');
  assert(ev.logs.some(function (l) { return /登录态已恢复/.test(l); }), '应写恢复日志');

  // 再次失效 → 新一次边沿
  ev.d.applyLoginHealth(classifyLoginProbe({ state: 'expired', reason: 'http-401', evidence: '401 /api/x' }), null, '');
  assert(ev.audits.length === 3 && ev.audits[2].type === 'login-expired' && ev.audits[2].reason === 'http-401', '再次失效应重新告警');
  assert.strictEqual(ev.events.length, 2, '再次失效应再触发一次事件');

  // 初次即 ok：不产生任何审计/事件
  const okD = mkDaemon();
  okD.d.applyLoginHealth(classifyLoginProbe({ state: 'ok' }), null, '');
  assert(okD.audits.length === 0 && okD.events.length === 0 && okD.d.accountHealth.status === 'ok', '初次 ok 无审计无事件');
  ok('边沿：首次失效告警 + 事件 / 持续不重复 / unknown 不误判恢复 / 恢复登记录入 / 再次失效重新告警');

  // checkLoginHealth 遍历页面：跳过未注入页面，优先取明确结果
  const mp = mkDaemon();
  mp.d.conns.set('p1', { injected: true, title: '后台 - 豆包', cdp: { evaluate: async function () { return { state: 'unknown', reason: 'no-signal' }; } } });
  mp.d.conns.set('p2', { injected: true, title: '对话 - 豆包', cdp: { evaluate: async function () { return { state: 'ok', reason: 'composer-visible', uid: 'uid-1' }; } } });
  mp.d.conns.set('p3', { injected: false, title: '未注入', cdp: { evaluate: async function () { throw new Error('不应调用未注入页面'); } } });
  let h = await mp.d.checkLoginHealth();
  assert(h.status === 'ok' && h.reason === 'composer-visible' && h.uid === 'uid-1' && mp.audits.length === 0, '多页面应采信 ok 页面: ' + JSON.stringify(h));

  const me = mkDaemon();
  me.d.conns.set('a', { injected: true, title: '页A', cdp: { evaluate: async function () { return { state: 'unknown' }; } } });
  me.d.conns.set('b', { injected: true, title: '页B', cdp: { evaluate: async function () { return { state: 'expired', reason: 'login-page-url', evidence: 'login page /login' }; } } });
  h = await me.d.checkLoginHealth();
  assert(h.status === 'expired' && me.audits.length === 1 && me.audits[0].type === 'login-expired' && me.audits[0].page === '页B', '应采信 expired 页面并记录其标题: ' + JSON.stringify(me.audits[0]));

  // 全部页面 unknown / evaluate 抛错：不误报、不覆盖已失效告警
  const un = mkDaemon();
  un.d._loginExpired = true;
  un.d.accountHealth.status = 'expired';
  un.d.accountHealth.reason = 'http-401';
  un.d.conns.set('a', { injected: true, title: '页A', cdp: { evaluate: async function () { throw new Error('页面跳转中'); } } });
  h = await un.d.checkLoginHealth();
  assert(h.status === 'unknown' && h.reason === 'no-probe' && un.d._loginExpired === true && un.audits.length === 0, 'evaluate 抛错 → unknown 且不解除告警不审计: ' + JSON.stringify(h));

  const noPage = mkDaemon();
  h = await noPage.d.checkLoginHealth();
  assert(h.status === 'unknown' && h.reason === 'no-page' && noPage.audits.length === 0, '无页面时记 no-page 不告警');
  ok('checkLoginHealth：跳过未注入页、优先明确结果、evaluate 异常不误报、无页面记 no-page');

  console.log('\n[C] 切换前自动快照 autoSnapshotBeforeSwitch');
  let ad = mkAccDaemon([
    { id: 'acc-a', name: '星图助手', uid: 'u1', active: true, cookies: [{ name: 'old' }], storage: { local: {}, session: {} } },
    { id: 'acc-b', name: '星云助手', uid: 'u2', active: false, cookies: [], storage: { local: {}, session: {} } }
  ]);
  let ar = await ad.d.autoSnapshotBeforeSwitch('acc-b');
  assert(ar.action === 'updated' && ar.name === '星图助手' && ar.id === 'acc-a', '切到别的账号前应刷新当前激活账号快照: ' + JSON.stringify(ar));
  let aObj = ad.st.accounts.find(function (x) { return x.id === 'acc-a'; });
  assert(aObj.cookies[0].name === 'fresh' && aObj.storage.local.k === 'v' && !!aObj.autoSnapshotAt && aObj.name === '星图助手', '快照内容应更新且不丢原名称: ' + JSON.stringify(aObj).slice(0, 160));
  assert(ad.audits.length === 1 && ad.audits[0].type === 'account-auto-snapshot' && ad.audits[0].action === 'updated', '应写 account-auto-snapshot 审计');
  assert(ad.logs.some(function (l) { return /切换前已自动快照/.test(l); }), '应写自动快照日志');

  // 目标就是当前激活账号：跳过
  ar = await ad.d.autoSnapshotBeforeSwitch('acc-a');
  assert(ar.action === 'skipped' && ar.reason === 'same-account' && ad.audits.length === 1, '切到自己应跳过且不写审计');
  // 当前登录态已失效：不把失效态存进快照
  ad.d.accountHealth = { status: 'expired' };
  ar = await ad.d.autoSnapshotBeforeSwitch('acc-b');
  assert(ar.action === 'skipped' && ar.reason === 'expired' && ad.audits.length === 1, '登录已失效时不做快照');
  ad.d.accountHealth = { status: 'ok' };

  // 无激活账号 → 新建「切号前自动快照」
  let nd = mkAccDaemon([
    { id: 'acc-b', name: '星云助手', uid: 'u2', active: false, cookies: [], storage: { local: {}, session: {} } }
  ]);
  ar = await nd.d.autoSnapshotBeforeSwitch('acc-b');
  assert(ar.action === 'created' && ar.name === '切号前自动快照' && !!ar.id, '无激活账号时应新建自动快照: ' + JSON.stringify(ar));
  let created = nd.st.accounts.find(function (x) { return x.name === '切号前自动快照'; });
  assert(created && created.active === true && created.cookies[0].name === 'fresh' && !!created.note && !!created.autoSnapshotAt, '新快照应为当前登录态并标记 active: ' + JSON.stringify(created).slice(0, 200));
  assert(nd.audits.length === 1 && nd.audits[0].action === 'created', '新建写 created 审计');

  // 当前页面登录的不是激活账号（uid 不一致）→ 不覆盖原账号，改存「切号前自动快照」
  let md = mkAccDaemon([
    { id: 'acc-a', name: '星图助手', uid: 'u-other', active: true, cookies: [{ name: 'old' }], storage: { local: {}, session: {} } },
    { id: 'acc-b', name: '星云助手', uid: 'u2', active: false, cookies: [], storage: { local: {}, session: {} } }
  ]);
  ar = await md.d.autoSnapshotBeforeSwitch('acc-b');
  assert(ar.action === 'created' && ar.name === '切号前自动快照', 'uid 不一致应另存自动快照而非覆盖激活账号: ' + JSON.stringify(ar));
  const kept = md.st.accounts.find(function (x) { return x.id === 'acc-a'; });
  assert(kept.cookies[0].name === 'old' && kept.active === false, '原激活账号快照不应被覆盖，且不再 active');
  const auto1 = md.st.accounts.find(function (x) { return x.name === '切号前自动快照'; });
  assert(auto1 && auto1.active === true && auto1.cookies[0].name === 'fresh', '自动快照应为当前登录态');

  // 已存在同名自动快照：再次触发时覆盖它（不再新增）
  md.d.__snap.cookies = [{ name: 'fresh2' }];
  md.st.accounts.forEach(function (x) { x.active = (x.name === '切号前自动快照'); });
  // 模拟「当前 active 是自动快照，但页面登录的 uid 变了」：把自动快照 uid 改成不同值
  auto1.uid = 'u-stale';
  const beforeCount = md.st.accounts.length;
  ar = await md.d.autoSnapshotBeforeSwitch('acc-b');
  assert(ar.action === 'updated' && ar.name === '切号前自动快照' && md.st.accounts.length === beforeCount, '已有同名自动快照时覆盖而不新增: ' + JSON.stringify(ar) + ' / ' + md.st.accounts.length);
  assert(md.st.accounts.find(function (x) { return x.name === '切号前自动快照'; }).cookies[0].name === 'fresh2', '同名自动快照内容应更新');
  ok('自动快照：更新激活账号 / 同账号跳过 / 失效跳过 / 无激活新建 / uid 不一致另存 / 同名覆盖');

  console.log('\n[D] 账号导出格式版本与 v1 兼容导入（ApiServer）');
  fs.mkdirSync(store.ACCOUNTS_DIR, { recursive: true });
  fs.writeFileSync(path.join(store.ACCOUNTS_DIR, 'acc-a.json'), JSON.stringify({
    id: 'acc-a', name: '星图助手', uid: 'u1', active: true,
    createdAt: '2026-12-21T00:00:00.000Z', updatedAt: '2026-12-21T01:00:00.000Z',
    cookies: [{ name: 'c1' }], storage: { local: {}, session: {} }
  }), 'utf8');
  const srv = new ApiServer({ port: 0 });
  const exp = srv.onAccountsExport({ password: 'pass1234' });
  assert(exp && exp.format === security.PREFIX + '/v2' && !!exp.data, '外层应为既有加密信封（兼容旧版解密）');
  const payload = security.decryptJSON(exp, 'pass1234');
  assert(payload.format === 'dbflow-accounts/v1' && payload.version === 1 && payload.count === 1 && !!payload.exportedAt && payload.accounts.length === 1 && payload.accounts[0].name === '星图助手',
    '导出载荷应保持 v1 兼容并记版本号/导出时间/数量: ' + JSON.stringify({ format: payload.format, version: payload.version, count: payload.count, at: payload.exportedAt }));

  // 新格式导入
  fs.rmSync(store.ACCOUNTS_DIR, { recursive: true, force: true });
  const imp = srv.onAccountsImport({ blob: exp, password: 'pass1234' });
  assert(imp.imported === 1 && imp.format === 'dbflow-accounts/v1' && imp.version === 1 && !!imp.exportedAt && imp.accounts.length === 1 && imp.accounts[0].updatedAt === '2026-12-21T01:00:00.000Z',
    '新格式导入应返回格式/版本/导出时间且账号摘要带 updatedAt: ' + JSON.stringify({ imported: imp.imported, format: imp.format, version: imp.version, up: imp.accounts[0] && imp.accounts[0].updatedAt }));

  // 旧 v1 载荷（无 version / exportedAt）仍可导入
  const legacyBlob = security.encryptJSON({ format: 'dbflow-accounts/v1', accounts: [{ id: 'acc-old', name: '旧版备份', cookies: [], storage: { local: {}, session: {} } }] }, 'pass1234');
  const imp2 = srv.onAccountsImport({ blob: JSON.stringify(legacyBlob), password: 'pass1234' });
  assert(imp2.imported === 1 && imp2.version === 1 && imp2.exportedAt === '' && srv.loadAccounts().some(function (a) { return a.id === 'acc-old'; }), '旧 v1（无版本字段）应兼容导入: ' + JSON.stringify(imp2.imported));

  // 不支持的格式 / 版本应拒绝
  let err = null;
  try { srv.onAccountsImport({ blob: security.encryptJSON({ format: 'dbflow-accounts/v2', accounts: [] }, 'pass1234'), password: 'pass1234' }); } catch (e) { err = e; }
  assert(err && /不支持的账号导出格式/.test(err.message), '未知载荷格式应拒绝: ' + (err && err.message));
  err = null;
  try { srv.onAccountsImport({ blob: security.encryptJSON({ format: 'dbflow-accounts/v1', version: 2, accounts: [] }, 'pass1234'), password: 'pass1234' }); } catch (e) { err = e; }
  assert(err && /不支持的账号导出版本/.test(err.message), '未知载荷版本应拒绝: ' + (err && err.message));
  err = null;
  try { srv.onAccountsImport({ blob: security.encryptJSON({ format: 'dbflow-accounts/v1', version: 1, accounts: 'oops' }, 'pass1234'), password: 'pass1234' }); } catch (e) { err = e; }
  assert(!err || /accounts/.test(err.message), 'accounts 非数组不应崩溃（按空导入处理）');
  err = null;
  try { srv.onAccountsExport({ password: '12' }); } catch (e) { err = e; }
  assert(err && /至少 4 位/.test(err.message), '导出密码过短应拒绝');
  ok('导出/导入：外信封不变、载荷保持 v1 + version/exportedAt/count、旧 v1 兼容、未知格式/版本拒绝');

  console.log('\n[E] /api/accounts health 动作 + /api/state.accountHealth + 审计汇总');
  const srv2 = new ApiServer({ port: 0 });
  err = null;
  try { await srv2.onAccounts({ action: 'health' }); } catch (e) { err = e; }
  assert(err && /守护进程未连接/.test(err.message), '无守护进程应报错');
  srv2.daemon = { checkLoginHealth: async function () { return { status: 'expired', reason: 'http-401', evidence: '401 /api/x', at: 123 }; } };
  const hr = await srv2.onAccounts({ action: 'health' });
  assert(hr && hr.accountHealth && hr.accountHealth.status === 'expired' && hr.accountHealth.reason === 'http-401' && hr.accountHealth.evidence === '401 /api/x' && Array.isArray(hr.accounts),
    'health 动作应返回最新 accountHealth 与账号摘要: ' + JSON.stringify(hr));
  srv2.daemon = { checkLoginHealth: null };
  err = null;
  try { await srv2.onAccounts({ action: 'health' }); } catch (e) { err = e; }
  assert(err && /不支持登录态检查/.test(err.message), '旧版守护缺方法应提示升级: ' + (err && err.message));
  err = null;
  try { await srv2.onAccounts({ action: 'nope' }); } catch (e) { err = e; }
  assert(err && /未知操作/.test(err.message), '未知动作仍应拒绝');

  // state 透传
  const srv3 = new ApiServer({ port: 0 });
  srv3.daemon = {
    accountHealth: { status: 'ok', reason: 'composer-visible', evidence: '', uid: 'u1', at: 111, since: 111, lastOkAt: 111, lastExpiredAt: 0, lastRestoredAt: 0 },
    engine: { running: new Set() }, pageRunning: false, pageRunningCount: 0, pendingConfirmCount: 0,
    powerStatus: function () { return { prevented: false }; },
    doubaoStatus: function () { return { running: true }; },
    uacStatus: function () { return { pending: false, since: 0, lastError: '' }; },
    snapshot: function () { return []; }
  };
  const st = srv3.state();
  assert(st.accountHealth && st.accountHealth.status === 'ok' && st.accountHealth.uid === 'u1' && st.accountHealth.lastOkAt === 111, '/api/state 应透传 accountHealth: ' + JSON.stringify(st.accountHealth));
  const srv4 = new ApiServer({ port: 0 });
  const st4 = srv4.state();
  assert(st4.accountHealth && st4.accountHealth.status === 'unknown' && st4.accountHealth.at === 0 && st4.accountHealth.uid === '', '无守护进程时 accountHealth 默认 unknown 零值: ' + JSON.stringify(st4.accountHealth));

  // 审计汇总：login-expired / login-restored 与 30 分钟异常聚合
  fs.mkdirSync(store.AUDIT_DIR, { recursive: true });
  const auditFile = path.join(store.AUDIT_DIR, 'no-disturb.jsonl');
  fs.writeFileSync(auditFile, [
    JSON.stringify({ ts: new Date().toISOString(), type: 'login-expired', reason: 'login-lost-dialog', evidence: '登录已失效' }),
    JSON.stringify({ ts: new Date().toISOString(), type: 'login-restored', reason: 'composer-visible' }),
    JSON.stringify({ ts: new Date().toISOString(), type: 'account-auto-snapshot', action: 'updated', account: '星图助手' })
  ].join('\n') + '\n', 'utf8');
  const stA = srv3.state().audit;
  assert(stA.today.loginExpired === 1 && stA.today.loginRestored === 1, '今日汇总应计入 login-expired 与 login-restored: ' + JSON.stringify({ e: stA.today.loginExpired, r: stA.today.loginRestored }));
  assert(Array.isArray(stA.issues) && stA.issues.some(function (e) { return e.type === 'login-expired'; }), '最近 30 分钟异常聚合应包含 login-expired: ' + JSON.stringify(stA.issues.map(function (e) { return e.type; })));
  const snapIssue = stA.issues.some(function (e) { return e.type === 'account-auto-snapshot' || e.type === 'login-restored'; });
  assert(!snapIssue, '恢复与自动快照不应计入异常聚合');
  ok('health 动作 / 旧守护提示 / 未知动作拒绝 / state 透传与默认 / 审计汇总 loginExpired+loginRestored 与异常聚合');

  fs.rmSync(tmpHome, { recursive: true, force: true });
  console.log('\n通过 ' + pass + ' 项 v1.9.5 针对性测试');
})().catch(function (e) {
  console.error('失败：' + (e && e.stack ? e.stack : e));
  process.exit(1);
});
