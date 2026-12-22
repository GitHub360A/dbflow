'use strict';
// v1.10.11：豆包升级后守护自动适配自检 + 掉线重连复检版本 + adapt 通知事件类别
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const tmpHome = path.join(os.tmpdir(), 'dbflow-v11011-' + Date.now());
process.env.DBFLOW_HOME = tmpHome;
fs.rmSync(tmpHome, { recursive: true, force: true });

const store = require('../src/store');
const adapt = require('../src/adapt');
const { Daemon } = require('../src/daemon');

let passed = 0;
function ok(name) { passed++; console.log('  ✓ ' + name); }

(async function () {
  console.log('\n[A] 通知事件类别 adapt（默认开启 / 旧数据补齐 / 显式关闭保留 / 面板与接口接线）');
  let db = store.load();
  assert.strictEqual(db.notify.events.adapt, true, '默认 events.adapt 应为 true');
  assert.deepStrictEqual(Object.keys(db.notify.events).sort(), ['adapt', 'automation', 'login', 'missed', 'power', 'uac']);
  fs.writeFileSync(store.DB_FILE, JSON.stringify({ notify: { events: { login: false, adapt: false } } }), 'utf8');
  store.reload();
  db = store.load();
  assert.strictEqual(db.notify.events.adapt, false, '显式 events.adapt=false 应保留');
  assert.strictEqual(db.notify.events.login, false);
  assert.strictEqual(db.notify.events.uac, true, '缺失类别应补齐为 true');
  fs.writeFileSync(store.DB_FILE, JSON.stringify({ notify: { events: { login: true } } }), 'utf8');
  store.reload();
  assert.strictEqual(store.load().notify.events.adapt, true, '旧数据缺 adapt 应补齐为 true');
  const srv = fs.readFileSync(path.join(ROOT, 'src/server.js'), 'utf8');
  assert(srv.includes("'login', 'uac', 'missed', 'power', 'automation', 'adapt'"), '接口应接受 adapt 事件开关');
  const inj = fs.readFileSync(path.join(ROOT, 'src/inject.js'), 'utf8');
  assert(inj.includes("['adapt', '豆包升级适配异常'"), '设置页应有 adapt 事件开关');
  assert(inj.includes("'doubao-adapt': ['豆包升级适配'"), '审计中心应识别 doubao-adapt 类型');
  ok('events.adapt 默认 true、旧数据补齐、显式 false 保留，接口白名单与面板标签已接线');

  console.log('\n[B] 守护自动自检状态机（handleAdaptReport）');
  const logs = [];
  const audits = [];
  const notices = [];
  const d = new Daemon({ port: 9999, apiPort: 49997, serve: false, adaptDelayMs: 50, adaptRetryMs: 60, logger: function (m) { logs.push(String(m)); } });
  d.audit = function (entry) { audits.push(entry); };
  d.emitNotice = async function (input) { notices.push(input); return { ok: true, recorded: true }; };

  const degraded = { at: new Date().toISOString(), cdpOk: true, browser: { raw: 'Chrome/148.0.1.2', chromium: '148.0.1.2' },
    pages: [{ score: { level: 'degraded' } }], summary: { level: 'degraded', pages: 1, okPages: 0, advice: ['输入框选择器未命中'] } };
  const first = d.handleAdaptReport(degraded, 'Chrome/148.0.1.2');
  assert.strictEqual(first.action, 'retry', '首次未通过应先重试一次: ' + JSON.stringify(first));
  assert.strictEqual(d._adaptCheck.running, true, '重试期间应保持 running');
  assert.strictEqual(notices.length, 0, '重试前不发通知');
  assert.strictEqual(audits.length, 0, '重试前不记审计');
  assert(logs.some(l => l.includes('暂未通过') && l.includes('重试一次')), '日志应说明将重试');
  const reportFile = path.join(tmpHome, 'logs', 'adapt-report.json');
  assert(fs.existsSync(reportFile), '应写入 logs/adapt-report.json');
  assert.strictEqual(JSON.parse(fs.readFileSync(reportFile, 'utf8')).summary.level, 'degraded');
  if (d._adaptCheck.timer) clearTimeout(d._adaptCheck.timer);

  const second = d.handleAdaptReport(degraded, 'Chrome/148.0.1.2');
  assert.strictEqual(second.action, 'notify', '重试后仍未通过应通知: ' + JSON.stringify(second));
  assert.strictEqual(d._adaptCheck.running, false, '通知后应结束本次自检');
  assert.strictEqual(notices.length, 1, '应发 1 条通知');
  assert.strictEqual(notices[0].category, 'adapt');
  assert(notices[0].text.includes('Chrome/148.0.1.2') && notices[0].text.includes('degraded') && notices[0].text.includes('输入框选择器未命中'), '通知文案应含版本/等级/建议: ' + notices[0].text);
  assert.strictEqual(notices[0].throttleMs, 6 * 3600 * 1000, '同版本通知应 6 小时节流');
  assert.strictEqual(audits.length, 1);
  assert.strictEqual(audits[0].type, 'doubao-adapt');
  assert.strictEqual(audits[0].level, 'degraded');
  assert(logs.some(l => l.includes('自动自检未通过') && l.includes('DOUBAO-UPGRADE-PLAYBOOK')), '日志应指引升级手册');
  ok('首次未通过→延迟重试一次（写报告、不通知）；仍未通过→audit doubao-adapt + adapt 通知 + 手册指引');

  const okReport = { at: new Date().toISOString(), cdpOk: true, browser: { raw: 'Chrome/147.0.7727.149', chromium: '147.0.7727.149' },
    pages: [{ score: { level: 'ok' } }], summary: { level: 'ok', pages: 1, okPages: 1, advice: [] } };
  const res = d.handleAdaptReport(okReport, 'Chrome/147.0.7727.149');
  assert.strictEqual(res.action, 'done');
  assert.strictEqual(res.level, 'ok');
  assert.strictEqual(notices.length, 1, '通过时不发通知');
  assert.strictEqual(audits.length, 2);
  assert.strictEqual(audits[1].level, 'ok');
  assert.strictEqual(audits[1].okPages, 1);
  assert(logs.some(l => l.includes('自动自检通过') && l.includes('1/1')), '通过日志应含命中页数');
  assert.strictEqual(d._adaptCheck.tries, 0, '通过后重试计数归零');
  ok('自检通过→audit level=ok、日志含命中页数、不发通知、重试计数归零');

  const missingReport = { at: new Date().toISOString(), cdpOk: true, browser: null, pages: [], summary: { level: 'missing', pages: 0, okPages: 0, advice: [] } };
  d.handleAdaptReport(missingReport, '');
  if (d._adaptCheck.timer) clearTimeout(d._adaptCheck.timer);
  notices.length = 0;
  d.handleAdaptReport(missingReport, '');
  assert(notices.length === 1 && notices[0].text.includes('请查看适配报告'), '无建议时通知应有兜底文案: ' + JSON.stringify(notices[0]));
  ok('报告缺少建议时通知文案有兜底');

  console.log('\n[C] 自动自检触发条件与真实只读探针');
  const off = new Daemon({ port: 9999, apiPort: 49996, serve: false, logger: function () {} });
  assert.strictEqual(off.adaptSelfCheck, false, '测试/库调用默认不开启自动自检');
  assert.strictEqual(off.scheduleAdaptCheck('Chrome/1'), false, '未开启时 scheduleAdaptCheck 不排程');
  const on = new Daemon({ port: 9999, apiPort: 49996, serve: false, adaptSelfCheck: true, adaptDelayMs: 10000, adaptRetryMs: 10000, logger: function () {} });
  assert.strictEqual(on.adaptSelfCheck, true);
  assert.strictEqual(on.scheduleAdaptCheck('Chrome/1'), true, '开启后应排程');
  assert.strictEqual(on.scheduleAdaptCheck('Chrome/2'), false, '同一时间只跑一个自检');
  assert.strictEqual(on._adaptCheck.browser, 'Chrome/1');
  if (on._adaptCheck.timer) clearTimeout(on._adaptCheck.timer);
  const ds = fs.readFileSync(path.join(ROOT, 'src/daemon.js'), 'utf8');
  assert(ds.includes("if (this.adaptSelfCheck) this.scheduleAdaptCheck(browser);"), '版本变化/首次连接应触发自动自检');
  assert(/catch \(e\) \{\s*\n\s*\/\/ v1\.10\.11：CDP 掉线后重置就绪标记/.test(ds), 'CDP 掉线应重置 readyAnnounced 以在重连后复检版本');
  const cli = fs.readFileSync(path.join(ROOT, 'src/cli.js'), 'utf8');
  assert(cli.includes("adaptSelfCheck: process.env.DD_ADAPT_AUTO !== '0'"), 'cli 启动守护默认开启自动自检且可用 DD_ADAPT_AUTO=0 关闭');
  const dead = await adapt.probeAll(1);
  assert.strictEqual(dead.cdpOk, false, '端口不可达时探针应如实返回 cdpOk=false');
  assert(dead.summary && dead.summary.level === 'missing', '不可达时应为 missing');
  ok('默认库调用不开启、cli 默认开启可关闭、并发只跑一个、掉线重置就绪标记、死端口探针如实 missing');

  console.log('\n[D] 空对话（新开/无消息）不误判消息节点选择器失效');
  const gmap = {};
  adapt.SELECTOR_GROUPS.forEach(g => { gmap[g.key] = g.selectors.map(s => [s, g.key === 'messageNodes' ? 0 : 1]); });
  const emptyProbe = { host: true, dbflow: true, dbflowVersion: '1.10.11', dbflowApi: ['ping'], visibleComposer: 1,
    ready: 'complete', htmlLen: 498404, bodyLen: 832, transcriptLen: -1, groups: gmap };
  const se = adapt.scorePage(emptyProbe);
  assert.strictEqual(se.level, 'ok', '空对话不应判 missing: ' + JSON.stringify({ level: se.level, notes: se.notes }));
  assert.strictEqual(se.emptyChat, true);
  assert(se.notes.some(n => n.includes('暂无消息')), '应注明消息节点本次未校验');
  const msgCheck = se.checks.find(c => c.key === 'messageNodes');
  assert(msgCheck.ok === true && msgCheck.skipped === true, '消息节点应标记为跳过而非失败');
  const sumEmpty = adapt.buildSummary({ cdpOk: true, browser: { raw: 'Chrome/147.0.7727.149' }, pages: [{ title: '豆包', score: se }] });
  assert.strictEqual(sumEmpty.level, 'ok');
  assert(!sumEmpty.advice.some(a => a.includes('消息节点') || a.includes('更新 src/inject.js')), '空对话不应建议改选择器: ' + JSON.stringify(sumEmpty.advice));

  const zeroTextProbe = Object.assign({}, emptyProbe, { transcriptLen: 0 });
  assert.strictEqual(adapt.scorePage(zeroTextProbe).level, 'ok', '对话容器为空同样不误判');

  const hasTextProbe = Object.assign({}, emptyProbe, { transcriptLen: 50 });
  const sh = adapt.scorePage(hasTextProbe);
  assert.strictEqual(sh.level, 'missing', '对话有正文但消息节点全 0 才算失效');
  assert(!sh.notes.some(n => n.includes('暂无消息')), '有正文时不应写暂无消息提示');
  assert.strictEqual(sh.checks.find(c => c.key === 'messageNodes').ok, false);
  const missCheck = sh.checks.find(c => c.key === 'messageNodes');
  assert(!missCheck.skipped, '有正文时消息节点不得跳过');

  const fullProbe = { host: true, dbflow: true, dbflowVersion: '1.10.11', visibleComposer: 1, ready: 'complete', htmlLen: 50000, bodyLen: 200, transcriptLen: 30,
    groups: (function () { const o = {}; adapt.SELECTOR_GROUPS.forEach(g => { o[g.key] = g.selectors.map(s => [s, 1]); }); return o; })() };
  const sf = adapt.scorePage(fullProbe);
  assert.strictEqual(sf.level, 'ok');
  assert.strictEqual(sf.emptyChat, false);
  assert(!sf.notes.some(n => n.includes('暂无消息')));
  const asrc = fs.readFileSync(path.join(ROOT, 'src/adapt.js'), 'utf8');
  assert(asrc.includes('transcriptLen') && asrc.includes('跳过（无聊天 DOM）') === false);
  assert(fs.readFileSync(path.join(ROOT, 'src/cli.js'), 'utf8').includes('当前为空对话（消息节点未校验）'), 'CLI 应显示空对话提示');
  ok('新开空对话 transcriptLen<=0 且消息节点为 0 → 跳过该组判 ok；有正文仍判 missing；满命中 ok');

  const injSrc = fs.readFileSync(path.join(ROOT, 'src/inject.js'), 'utf8');
  const sigFn = injSrc.slice(injSrc.indexOf('function pageProgressSig'), injSrc.indexOf('function autoEnhanceTick'));
  assert(sigFn.includes("txt = txt.replace(/⑂\\s*从此分叉/g, '');"), '进展指纹应剔除豆Flow注入的分叉按钮文字');
  assert(sigFn.indexOf('从此分叉') < sigFn.indexOf('已处理|共用时'), '应先剔除分叉按钮再做计时归一');
  ok('进展指纹剔除豆Flow注入的分叉按钮文字，按钮异步注入不再让指纹抖动');

  fs.rmSync(tmpHome, { recursive: true, force: true });
  console.log('\n[v1.10.11] ' + passed + ' 项通过');
})().catch(function (e) { console.error(e && e.stack || e); process.exit(1); });
