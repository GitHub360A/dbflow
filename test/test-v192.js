// v1.9.2 自动化 2.0 引擎针对性测试：新步骤（waitFor/condition/webhook）、重试/超时/onError、
// 变量插值、事件触发、错过补偿、时区、模板库、导入预览、dry-run。
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const tmpHome = path.join(os.tmpdir(), 'dd-v192-' + Date.now());
process.env.DBFLOW_HOME = tmpHome;

const A = require('../src/automation');
const store = require('../src/store');
let pass = 0;
function ok(name) { pass++; console.log('  ✓ ' + name); }

function stubDaemon(opts) {
  opts = opts || {};
  const calls = { pageEval: [], notify: [], start: 0, after: 0 };
  return {
    calls: calls,
    pageEval: async function (expr) { calls.pageEval.push(expr); return typeof opts.evalResult === 'function' ? opts.evalResult(expr) : !!opts.evalResult; },
    notifyUser: async function (t) { calls.notify.push(t); return true; },
    onTaskStart: function () { calls.start++; },
    afterAutomationRun: function () { calls.after++; }
  };
}

(async function () {
  console.log('\n[A] 校验与归一化');
  assert.deepStrictEqual(A.validateTask({ name: '旧任务', trigger: { type: 'manual' }, steps: [{ type: 'sendMessage', text: 'hi' }, { type: 'wait', ms: 100 }] }), [], 'v1 旧任务必须仍然合法');
  assert(A.validateTask({ name: 'x', trigger: { type: 'manual' }, steps: [{ type: 'waitFor', match: { text: '发送' }, state: 'appear' }] }).length === 0, '合法 waitFor 应通过');
  assert(A.validateTask({ name: 'x', trigger: { type: 'manual' }, steps: [{ type: 'waitFor', match: {} }] }).length > 0, 'waitFor 缺 text/selector 应拒绝');
  assert(A.validateTask({ name: 'x', trigger: { type: 'manual' }, steps: [{ type: 'waitFor', match: { text: 'a' }, state: 'gone' }] }).length > 0, '非法 state 应拒绝');
  assert(A.validateTask({ name: 'x', trigger: { type: 'manual' }, steps: [{ type: 'condition', check: { text: 'a' }, then: [{ type: 'notify', text: 'yes' }], else: [{ type: 'bogus' }] }] }).length > 0, 'condition.else 嵌套非法步骤应拒绝');
  assert(A.validateTask({ name: 'x', trigger: { type: 'manual' }, steps: [{ type: 'condition', check: { selector: '.x' }, then: [{ type: 'notify', text: 'yes' }] }] }).length === 0, '合法 condition 应通过');
  assert(A.validateTask({ name: 'x', trigger: { type: 'manual' }, steps: [{ type: 'webhook', url: 'http://example.com/hook' }] }).length > 0, '非本机 http webhook 应拒绝');
  assert(A.validateTask({ name: 'x', trigger: { type: 'manual' }, steps: [{ type: 'webhook', url: 'https://example.com/hook', method: 'POST', body: '{}' }] }).length === 0, 'https webhook 应通过');
  assert(A.validateTask({ name: 'x', trigger: { type: 'manual' }, steps: [{ type: 'webhook', url: 'http://127.0.0.1:9/hook' }] }).length === 0, '本机 http webhook 允许（调试）');
  assert(A.validateTask({ name: 'x', trigger: { type: 'manual' }, timeoutMs: 9999999, steps: [{ type: 'notify', text: 'a' }] }).length > 0, '超范围 timeoutMs 应拒绝');
  assert(A.validateTask({ name: 'x', trigger: { type: 'manual' }, retry: { count: 9 }, steps: [{ type: 'notify', text: 'a' }] }).length > 0, '超范围 retry.count 应拒绝');
  assert(A.validateTask({ name: 'x', trigger: { type: 'manual' }, onError: 'explode', steps: [{ type: 'notify', text: 'a' }] }).length > 0, '非法 onError 应拒绝');
  assert(A.validateTask({ name: 'x', trigger: { type: 'daily', time: '09:00', missPolicy: 'always' }, steps: [{ type: 'notify', text: 'a' }] }).length > 0, '非法 missPolicy 应拒绝');
  assert(A.validateTask({ name: 'x', trigger: { type: 'daily', time: '09:00', tzOffsetMin: 9999 }, steps: [{ type: 'notify', text: 'a' }] }).length > 0, '非法时区偏移应拒绝');
  const norm = A.normalizeTask({ name: 'x', trigger: { type: 'manual' }, steps: [{ type: 'notify', text: 'a', onerror: 'alert(1)' }, { type: 'condition', check: { text: 'a' }, then: [{ type: 'notify', text: 'b', onclick: 'x' }] }] });
  assert(!JSON.stringify(norm).includes('onerror') && !JSON.stringify(norm).includes('onclick'), '归一化应剔除未知字段（白名单清洗）');
  ok('v1 兼容 + 新步骤/任务级字段校验 + 白名单清洗');

  console.log('\n[B] 变量插值与时区/错过');
  const vars = A.buildVars({ name: '日报', lastResult: '成功：ok' }, { account: '账号A' });
  const s = A.interpolate('{{date}} {{time}} {{task}} {{account}} {{lastResult}} {{unknown}}', vars);
  assert(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2} 日报 账号A 成功：ok \{\{unknown\}\}$/.test(s), '变量应正确替换且未知变量保留: ' + s);
  const nowUtc = Date.UTC(2026, 11, 21, 0, 0, 0); // 08:00 +08
  const nr = A.nextRunFor({ type: 'daily', time: '09:00', tzOffsetMin: 480 }, nowUtc);
  assert.strictEqual(nr, Date.UTC(2026, 11, 21, 1, 0, 0), '时区 +8 每日 09:00 应对应 01:00 UTC: ' + new Date(nr).toISOString());
  assert.strictEqual(A.missedBy({ type: 'interval', minutes: 5 }, Date.now() - 5 * 60000, Date.now()), true, '超过宽限应判定错过');
  assert.strictEqual(A.missedBy({ type: 'interval', minutes: 5 }, Date.now() - 1000, Date.now()), false, '刚到期不算错过');
  ok('变量插值 / 时区计算 / 错过判定');

  console.log('\n[C] 模板库');
  const tpls = A.listTemplates();
  assert(tpls.length >= 8, '内置模板应不少于 8 个: ' + tpls.length);
  tpls.forEach(function (t) { assert.deepStrictEqual(A.validateTask(Object.assign({ name: t.name }, t)), [], '模板必须通过校验: ' + t.id); });
  ok('内置 ' + tpls.length + ' 个模板全部通过校验');

  console.log('\n[D] 执行：waitFor / condition / 变量 / 重试 / onError / dry-run');
  const d = stubDaemon({ evalResult: true });
  const eng = new A.AutomationEngine({ getDaemon: function () { return d; }, logger: function () {} });

  const saved = eng.save({ name: '引擎测试', trigger: { type: 'manual' }, steps: [
    { type: 'waitFor', match: { text: '发送' }, state: 'appear', timeoutMs: 800, intervalMs: 100 },
    { type: 'condition', check: { selector: '.ok' }, then: [{ type: 'notify', text: '命中-{{task}}' }], else: [{ type: 'notify', text: '未中' }] }
  ] });
  const dry = eng.dryRun(saved);
  assert(dry.ok && dry.plan.length >= 3 && /命中|条件/.test(dry.plan.join('\n')) && dry.plan.join('\n').indexOf('引擎测试') !== -1, 'dry-run 应渲染计划与变量且不执行: ' + JSON.stringify(dry.plan));
  assert(d.calls.pageEval.length === 0 && d.calls.notify.length === 0, 'dry-run 不应触碰页面');
  const r1 = await eng.runTask(saved.id);
  assert(r1.ok === true && r1.summary.indexOf('waitFor') !== -1 && r1.summary.indexOf('condition') !== -1, 'waitFor+condition 应成功: ' + r1.summary);
  assert(d.calls.notify.length === 1 && d.calls.notify[0] === '命中-引擎测试', 'condition 命中后应执行 then 并插值任务名: ' + JSON.stringify(d.calls.notify));
  ok('dry-run 不触碰页面；waitFor + condition 分支 + 变量插值执行正确');

  // waitFor 超时 + 任务级 retry
  let evalCount = 0;
  const df = stubDaemon({ evalResult: false });
  const engF = new A.AutomationEngine({ getDaemon: function () { return df; }, logger: function () {} });
  const tf = engF.save({ name: '超时重试', trigger: { type: 'manual' }, retry: { count: 1, delayMs: 10 }, steps: [{ type: 'waitFor', match: { text: '永不出现' }, timeoutMs: 250, intervalMs: 100 }] });
  const rf = await engF.runTask(tf.id);
  const evals = (df.calls.pageEval.length);
  assert(rf.ok === false && /等待超时/.test(rf.summary), 'waitFor 超时应失败: ' + rf.summary);
  assert(rf.summary.indexOf('重试第 2 次') !== -1 && evals >= 4, '失败后应按 retry.count 重试一次（页面轮询 ≥4 次）: ' + evals);
  ok('waitFor 超时 + retry 重试一次并记录');

  // onError continue + task timeout
  const dc = stubDaemon({ evalResult: false });
  const engC = new A.AutomationEngine({ getDaemon: function () { return dc; }, logger: function () {} });
  const tc = engC.save({ name: '容错', trigger: { type: 'manual' }, onError: 'continue', steps: [
    { type: 'waitFor', match: { text: 'x' }, timeoutMs: 250, intervalMs: 100 },
    { type: 'notify', text: '继续执行' }
  ] });
  const rc = await engC.runTask(tc.id);
  assert(rc.ok === true && rc.summary.indexOf('⚠ waitFor') !== -1 && dc.calls.notify.length === 1 && dc.calls.notify[0] === '继续执行', 'onError=continue 应跳过失败步骤继续后续步骤: ' + rc.summary);
  ok('onError=continue 跳过失败步骤并继续');

  // 任务总超时
  const tt = eng.save({ name: '总超时', trigger: { type: 'manual' }, timeoutMs: 120, steps: [{ type: 'wait', ms: 600 }, { type: 'notify', text: '不应执行' }] });
  const rt = await eng.runTask(tt.id);
  assert(rt.ok === false && /任务超时/.test(rt.summary) && d.calls.notify.length === 1, '任务总超时应中断后续步骤: ' + rt.summary);
  ok('任务级 timeoutMs 生效（等待被截断并报任务超时）');

  console.log('\n[E] 事件触发 / 错过补偿 / 导入预览');
  const ev = eng.save({ name: 'UAC 事件', trigger: { type: 'event', event: 'uac-pending' }, steps: [{ type: 'notify', text: 'uac' }] });
  eng.toggle(ev.id, true);
  let runCalls = [];
  const origRun = eng.runTask.bind(eng);
  eng.runTask = async function (id) { runCalls.push(id); return { ok: true, summary: 'stub', results: [] }; };
  const n = await eng.emitEvent('uac-pending');
  assert(n === 1 && runCalls[0] === ev.id, 'uac-pending 事件应触发对应任务: ' + JSON.stringify(runCalls));
  assert((await eng.emitEvent('not-a-real-event')) === 0, '未知事件不应触发');
  ok('事件触发 uac-pending 生效，未知事件被忽略');

  // 错过补偿：skip vs run-once
  const m1 = eng.save({ name: '错过跳过', trigger: { type: 'interval', minutes: 30, missPolicy: 'skip' }, steps: [{ type: 'notify', text: 'a' }] });
  eng.toggle(m1.id, true);
  store.update(function (db) { const t = db.automations.find(function (x) { return x.id === m1.id; }); t.nextRunAt = Date.now() - 5 * 60000; });
  runCalls = [];
  await eng.tick();
  assert(runCalls.indexOf(m1.id) === -1, 'skip 策略错过任务不应补跑');
  assert(eng.get(m1.id).logs.some(function (l) { return /错过触发时间.*skip/.test(l.msg); }), 'skip 应写跳过日志');
  assert(eng.get(m1.id).nextRunAt > Date.now(), 'skip 后 nextRunAt 应推进到未来');
  const m2 = eng.save({ name: '错过补跑', trigger: { type: 'interval', minutes: 30, missPolicy: 'run-once' }, steps: [{ type: 'notify', text: 'b' }] });
  eng.toggle(m2.id, true);
  store.update(function (db) { const t = db.automations.find(function (x) { return x.id === m2.id; }); t.nextRunAt = Date.now() - 5 * 60000; });
  runCalls = [];
  await eng.tick();
  assert(runCalls.indexOf(m2.id) !== -1, 'run-once 策略错过任务应补跑一次');
  ok('错过补偿：skip 跳过并留日志 / run-once 补跑一次');

  // 导入预览：不落盘，区分新增/无效/重复
  const pv = eng.previewImport([
    { name: '新任务', trigger: { type: 'manual' }, steps: [{ type: 'notify', text: 'n' }] },
    { name: '坏任务', trigger: { type: 'manual' }, steps: [{ type: 'nope' }] },
    { id: saved.id, name: '重复任务', trigger: { type: 'manual' }, steps: [{ type: 'notify', text: 'd' }] }
  ]);
  assert(pv.add.length === 1 && pv.invalid.length === 1 && pv.duplicates.length === 1, '预览应区分 1 新增 / 1 无效 / 1 重复: ' + JSON.stringify(pv));
  assert(eng.list().length === store.load().automations.length, '预览不应写入数据');
  const beforeCount = eng.list().length;
  assert(eng.previewImport([{ name: '新任务2', trigger: { type: 'manual' }, steps: [{ type: 'notify', text: 'n' }] }]).add[0].stepTypes[0] === 'notify', '预览应返回步骤类型摘要');
  assert(eng.list().length === beforeCount, '预览后任务数不变');
  ok('导入预览：区分新增/无效/重复且不落盘');

  // 模板保存：默认停用
  const fromTpl = eng.saveFromTemplate('tpl-daily-backup');
  assert(fromTpl.enabled === false && fromTpl.trigger.type === 'daily' && fromTpl.steps.length === 2, '从模板创建应默认停用并带正确触发/步骤');
  ok('模板一键创建（默认停用）');

  console.log('\n通过 ' + pass + ' 项 v1.9.2 自动化 2.0 测试');
  try { fs.rmSync(tmpHome, { recursive: true, force: true }); } catch (e) { /* ignore */ }
})().catch(function (e) { console.error(e); process.exit(1); });
