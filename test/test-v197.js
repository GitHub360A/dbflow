// v1.9.7 通知中心与免打扰时段针对性测试：
// 免打扰时段计算（含跨零点/相同时间/非法）、通知决策（总开关/桌面开关/免打扰/紧急穿透）、
// 配置默认值与旧数据修正、通知投递（桌面成功/失败降级/节流/事件开关/已读与清空）。
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmpHome = path.join(os.tmpdir(), 'dbflow-v197-' + Date.now());
process.env.DBFLOW_HOME = tmpHome;
fs.rmSync(tmpHome, { recursive: true, force: true });

const store = require('../src/store');
const { Daemon, parseHM, inQuietHours, classifyNotify } = require('../src/daemon');

let pass = 0;
function ok(name) { pass++; console.log('  ✓ ' + name); }

function at(y, mo, d, h, mi) { return new Date(y, mo - 1, d, h, mi, 0, 0).getTime(); }

(async function () {
  console.log('\n[A] 免打扰时段计算（纯函数）');
  assert.strictEqual(parseHM('00:00'), 0);
  assert.strictEqual(parseHM('23:59'), 1439);
  assert.strictEqual(parseHM('9:00'), -1);
  assert.strictEqual(parseHM('24:00'), -1);
  assert.strictEqual(parseHM('22:60'), -1);
  assert.strictEqual(parseHM(null), -1);
  ok('parseHM：合法 HH:MM 转为分钟数，非法/越界/空值返回 -1');

  assert.strictEqual(inQuietHours({ quietEnabled: false, quietStart: '22:00', quietEnd: '08:00' }, at(2026, 12, 21, 23, 30)), false, '未开启时必须 false');
  const cross = { quietEnabled: true, quietStart: '22:00', quietEnd: '08:00' };
  assert.strictEqual(inQuietHours(cross, at(2026, 12, 21, 23, 30)), true, '跨零点时段 23:30 应生效');
  assert.strictEqual(inQuietHours(cross, at(2026, 12, 22, 0, 10)), true, '跨零点时段 00:10 应生效');
  assert.strictEqual(inQuietHours(cross, at(2026, 12, 22, 7, 59)), true, '结束前 07:59 应生效');
  assert.strictEqual(inQuietHours(cross, at(2026, 12, 22, 8, 0)), false, '结束时刻 08:00 应结束');
  assert.strictEqual(inQuietHours(cross, at(2026, 12, 21, 12, 0)), false, '白天不应生效');
  const day = { quietEnabled: true, quietStart: '09:00', quietEnd: '17:00' };
  assert.strictEqual(inQuietHours(day, at(2026, 12, 21, 9, 0)), true, '当天时段起点应生效');
  assert.strictEqual(inQuietHours(day, at(2026, 12, 21, 16, 59)), true, '当天时段内应生效');
  assert.strictEqual(inQuietHours(day, at(2026, 12, 21, 17, 0)), false, '当天时段终点应结束');
  assert.strictEqual(inQuietHours({ quietEnabled: true, quietStart: '10:00', quietEnd: '10:00' }, at(2026, 12, 21, 10, 0)), false, '起止相同视为不生效');
  assert.strictEqual(inQuietHours({ quietEnabled: true, quietStart: '25:00', quietEnd: '08:00' }, at(2026, 12, 21, 23, 0)), false, '非法时间不生效');
  ok('inQuietHours：跨零点/当天/边界/起止相同/非法时间均正确');

  console.log('\n[B] 通知决策 classifyNotify（总开关 / 桌面 / 免打扰 / 紧急穿透）');
  const quietCfg = { enabled: true, desktop: true, quietEnabled: true, quietStart: '22:00', quietEnd: '08:00' };
  let d = classifyNotify({ enabled: false }, { now: at(2026, 12, 21, 12, 0) });
  assert(d.action === 'skip' && d.reason === 'disabled' && d.desktop === false, '总开关关闭应跳过: ' + JSON.stringify(d));
  d = classifyNotify({ enabled: true, desktop: true }, { now: at(2026, 12, 21, 12, 0) });
  assert(d.action === 'notify' && d.reason === 'ok' && d.desktop === true && d.quiet === false, '普通时段应通知并尝试桌面: ' + JSON.stringify(d));
  d = classifyNotify({ enabled: true, desktop: false }, { now: at(2026, 12, 21, 12, 0) });
  assert(d.action === 'notify' && d.desktop === false, '关闭桌面通知时仅面板: ' + JSON.stringify(d));
  d = classifyNotify(quietCfg, { now: at(2026, 12, 21, 23, 30) });
  assert(d.action === 'defer' && d.reason === 'quiet' && d.quiet === true && d.desktop === false, '免打扰时段普通通知应仅记录: ' + JSON.stringify(d));
  d = classifyNotify(quietCfg, { now: at(2026, 12, 21, 23, 30), urgent: true });
  assert(d.action === 'notify' && d.reason === 'urgent-quiet' && d.quiet === true && d.desktop === true, '紧急通知可穿透免打扰时段: ' + JSON.stringify(d));
  d = classifyNotify(quietCfg, { now: at(2026, 12, 21, 23, 30), desktop: false });
  assert(d.action === 'defer', '调用方禁止桌面时仍受免打扰静音');
  ok('classifyNotify：关闭跳过 / 普通通知 / 桌面关闭 / 免打扰仅记录 / 紧急穿透');

  console.log('\n[C] 配置默认值与旧数据修正');
  let db = store.load();
  assert.deepStrictEqual(db.notify, {
    enabled: true, desktop: true, quietEnabled: false, quietStart: '22:00', quietEnd: '08:00',
    events: { login: true, uac: true, missed: true, power: true, automation: true, adapt: true }
  }, '默认通知配置不符: ' + JSON.stringify(db.notify));
  ok('默认配置：总开关开 / 桌面通知开 / 免打扰时段关（22:00–08:00）/ 6 类事件开');

  fs.writeFileSync(store.DB_FILE, JSON.stringify({
    notify: { enabled: 'yes', desktop: false, quietEnabled: true, quietStart: '99:99', quietEnd: 'bad', events: { login: false, uac: false } }
  }), 'utf8');
  store.reload();
  db = store.load();
  assert.strictEqual(db.notify.enabled, true, '非 false 的 enabled 应回退 true');
  assert.strictEqual(db.notify.desktop, false, '显式 desktop=false 应保留');
  assert.strictEqual(db.notify.quietEnabled, true, '显式 quietEnabled=true 应保留');
  assert.strictEqual(db.notify.quietStart, '22:00', '非法开始时间应回退 22:00');
  assert.strictEqual(db.notify.quietEnd, '08:00', '非法结束时间应回退 08:00');
  assert.strictEqual(db.notify.events.login, false, '显式 events.login=false 应保留');
  assert.strictEqual(db.notify.events.uac, false, '显式 events.uac=false 应保留');
  assert.strictEqual(db.notify.events.missed, true, '缺省事件应补齐为 true');
  assert.strictEqual(db.notify.events.power, true);
  assert.strictEqual(db.notify.events.automation, true);
  assert.strictEqual(db.notify.events.adapt, true);
  ok('旧数据修正：布尔严格化、非法时间回退默认、缺失事件补齐为开启');

  console.log('\n[D] 通知投递 emitNotice / 降级 / 节流 / 已读清空');
  // 恢复默认配置，避免受上一组影响
  store.reload();
  fs.rmSync(store.DB_FILE, { force: true });
  store.reload();
  const desktopCalls = [];
  let desktopOk = true;
  const d1 = new Daemon({
    notifyDesktopFn: async function (msg) { desktopCalls.push(msg); return desktopOk; },
    logger: function () {}
  });

  let r = await d1.emitNotice({ category: 'missed', text: '  页面有授权等待但未识别到允许按钮  ' });
  assert(r.ok && r.recorded && r.desktop === true && r.quiet === false && r.reason === 'ok', '默认应记录并弹桌面: ' + JSON.stringify(r));
  assert(desktopCalls.length === 1 && desktopCalls[0].indexOf('未识别到允许按钮') !== -1, '桌面通知内容应传入: ' + JSON.stringify(desktopCalls));
  let nst = d1.notifyStatus();
  assert(nst.unread === 1 && nst.items.length === 1 && nst.items[0].read === false && nst.items[0].desktop === true, '通知状态应含 1 条未读: ' + JSON.stringify(nst));
  ok('emitNotice：默认记录通知并调用桌面通知，未读 +1');

  // 桌面通知不可用 → 仍记录，desktop=false（悬浮球角标 + 面板提示即降级通道）
  desktopOk = false;
  r = await d1.emitNotice({ category: 'uac', text: 'UAC 测试', urgent: true });
  assert(r.ok && r.recorded && r.desktop === false, '桌面失败仍应记入面板: ' + JSON.stringify(r));
  nst = d1.notifyStatus();
  assert(nst.unread === 2, '未读应累加到 2: ' + JSON.stringify(nst));
  ok('桌面通知不可用：自动降级记录到面板（桌面=false），不阻塞不丢通知');

  // 事件开关关闭
  store.update(function (d) { d.notify.events.login = false; });
  r = await d1.emitNotice({ category: 'login', text: '登录失效测试' });
  assert(r.ok === false && r.recorded === false && r.reason === 'event-off', '事件开关关闭应跳过: ' + JSON.stringify(r));
  assert(d1.notifyStatus().items.length === 2, '事件关闭不应新增通知');
  store.update(function (d) { d.notify.events.login = true; });
  ok('事件开关：关闭某类事件后该类通知不记录');

  // 免打扰时段：普通通知仅记录；紧急通知穿透
  desktopOk = true;
  store.update(function (d) { d.notify.quietEnabled = true; d.notify.quietStart = '22:00'; d.notify.quietEnd = '08:00'; });
  const qNow = at(2026, 12, 21, 23, 30);
  const callsBefore = desktopCalls.length;
  r = await d1.emitNotice({ category: 'missed', text: '夜间普通通知', now: qNow });
  assert(r.ok && r.recorded && r.quiet === true && r.desktop === false && r.reason === 'quiet', '免打扰时段普通通知仅记录: ' + JSON.stringify(r));
  assert(desktopCalls.length === callsBefore, '免打扰时段不应调用桌面通知');
  const quietItem = d1.notifyStatus().items[0];
  assert(quietItem.quiet === true && quietItem.desktop === false, '免打扰记录应标记 quiet: ' + JSON.stringify(quietItem));
  r = await d1.emitNotice({ category: 'uac', text: '夜间紧急通知', urgent: true, now: qNow });
  assert(r.ok && r.recorded && r.desktop === true && r.quiet === false && r.reason === 'urgent-quiet', '紧急通知应穿透免打扰: ' + JSON.stringify(r));
  assert(desktopCalls.length === callsBefore + 1, '紧急通知应调用桌面');
  ok('免打扰时段：普通通知不弹桌面仅记面板；紧急通知（UAC/登录失效）可穿透');

  // 总开关关闭
  store.update(function (d) { d.notify.enabled = false; });
  const cntBefore = d1.notifyStatus().items.length;
  r = await d1.emitNotice({ category: 'missed', text: '关闭后通知' });
  assert(r.ok === false && r.recorded === false && r.reason === 'disabled', '总开关关闭应跳过: ' + JSON.stringify(r));
  assert(d1.notifyStatus().items.length === cntBefore, '关闭后不应记录');
  store.update(function (d) { d.notify.enabled = true; d.notify.quietEnabled = false; });
  ok('通知总开关：关闭后不弹桌面也不记录');

  // 节流（同 key 窗口内只记一次）
  const t0 = at(2026, 12, 21, 12, 0);
  const beforeThrottle = d1.notifyStatus().items.length;
  r = await d1.emitNotice({ category: 'missed', text: '节流一', key: 'k1', throttleMs: 60000, now: t0 });
  assert(r.ok && r.recorded, '首次节流键应记录: ' + JSON.stringify(r));
  r = await d1.emitNotice({ category: 'missed', text: '节流二', key: 'k1', throttleMs: 60000, now: t0 + 1000 });
  assert(r.ok && r.recorded === false && r.reason === 'throttled', '窗口内第二次应被节流: ' + JSON.stringify(r));
  r = await d1.emitNotice({ category: 'missed', text: '节流三', key: 'k1', throttleMs: 60000, now: t0 + 60001 });
  assert(r.ok && r.recorded, '窗口过后应可再记: ' + JSON.stringify(r));
  assert(d1.notifyStatus().items.length === beforeThrottle + 2, '应只新增 2 条');
  ok('按 key 节流：窗口内重复事件不刷屏，窗口过后恢复');

  // 已读 / 清空
  const first = d1.notifyStatus().items[0];
  const unreadBefore = d1.notifyStatus().unread;
  assert(d1.markNoticesRead(first.id) === 1, '按 id 应标记 1 条已读');
  assert(d1.notifyStatus().unread === unreadBefore - 1 && d1.notifyStatus().items[0].read === true, '未读应减 1 且该条 read=true');
  d1.markNoticesRead();
  assert(d1.notifyStatus().unread === 0, '全部已读后未读应为 0');
  d1.clearNotices();
  assert(d1.notifyStatus().items.length === 0 && d1.notifyStatus().unread === 0, '清空后应无通知');
  ok('已读 / 全部已读 / 清空：未读数与列表状态正确');

  // 空文本 / 无内容安全跳过
  r = await d1.emitNotice({ category: 'missed', text: '   ' });
  assert(r.ok === false && r.recorded === false && r.reason === 'empty', '空文本应安全跳过');
  r = await d1.emitNotice(null);
  assert(r.ok === false && r.reason === 'empty', '空输入应安全跳过');
  ok('空文本/null 输入安全跳过');

  console.log('\n通过 ' + pass + ' 项 v1.9.7 针对性测试');
})().catch(function (e) {
  console.error('测试失败:', e && e.stack ? e.stack : e);
  process.exit(1);
});
