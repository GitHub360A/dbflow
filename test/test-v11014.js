'use strict';
// v1.10.14：豆包重启/升级冷启动空白页不误报适配自检失败与桌面通知
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const tmpHome = path.join(os.tmpdir(), 'dbflow-v11014-' + Date.now());
process.env.DBFLOW_HOME = tmpHome;
fs.rmSync(tmpHome, { recursive: true, force: true });

const store = require('../src/store');
const { Daemon } = require('../src/daemon');

let passed = 0;
function ok(name) { passed++; console.log('  ✓ ' + name); }

function blankReport(browser) {
  return {
    at: new Date().toISOString(), cdpOk: true, browser: { raw: browser, chromium: '147.0.7727.149' },
    pages: [{ score: { level: 'blank', blank: true, injected: false, missingCore: 4, notes: ['页面空白或尚未渲染完成'] } }],
    summary: {
      level: 'missing', pages: 1, okPages: 0, skippedBackground: 1, unresponsive: 0, blank: 1,
      advice: ['对话页为空白或尚未渲染完成：稍等后重试；若持续空白，请从桌面「豆包」快捷方式重开豆包。']
    }
  };
}
function missingReport(browser) {
  return {
    at: new Date().toISOString(), cdpOk: true, browser: { raw: browser, chromium: '147.0.7727.149' },
    pages: [{ score: { level: 'missing', blank: false, injected: true, missingCore: 1, notes: [] } }],
    summary: { level: 'missing', pages: 1, okPages: 0, skippedBackground: 0, unresponsive: 0, blank: 0, advice: ['核心选择器组「输入框」未命中'] }
  };
}
function okReport(browser) {
  return {
    at: new Date().toISOString(), cdpOk: true, browser: { raw: browser, chromium: '147.0.7727.149' },
    pages: [{ score: { level: 'ok', blank: false, injected: true, missingCore: 0, notes: [] } }],
    summary: { level: 'ok', pages: 1, okPages: 1, skippedBackground: 1, unresponsive: 0, blank: 0, advice: [] }
  };
}

function makeDaemon(suffix, logs, audits, notices) {
  return new Daemon({
    port: 9999, apiPort: 49990 + suffix, serve: false,
    adaptDelayMs: 50, adaptRetryMs: 60, adaptPendingMax: 3,
    logger: function (m) { logs.push(String(m)); }
  });
}
function clearTimer(d) {
  if (d._adaptCheck && d._adaptCheck.timer) clearTimeout(d._adaptCheck.timer);
}

(async function () {
  console.log('\n[A] 冷启动空白页静默等待，渲染完成后静默通过');
  {
    const logs = [], audits = [], notices = [];
    const d = makeDaemon(1, logs, audits, notices);
    d.audit = function (a) { audits.push(a); };
    d.emitNotice = function (n) { notices.push(n); };
    const br = 'Chrome/147.0.7727.149';
    for (let i = 1; i <= 3; i++) {
      const r = d.handleAdaptReport(blankReport(br), br);
      assert.strictEqual(r.action, 'wait', '第 ' + i + ' 次空白应静默等待: ' + JSON.stringify(r));
      assert.strictEqual(d._adaptCheck.running, true, '等待期间应保持 running');
      assert.strictEqual(d._adaptCheck.tries, i, '等待计数递增');
      assert.strictEqual(notices.length, 0, '冷启动等待不弹桌面通知');
      assert.strictEqual(audits.length, 0, '冷启动等待不写失败审计');
      clearTimer(d);
    }
    assert(logs.some(l => l.includes('自动自检暂缓') && l.includes('3/3')), '日志应说明冷启动等待次数: ' + logs.join(' | '));
    const done = d.handleAdaptReport(okReport(br), br);
    assert.strictEqual(done.action, 'done');
    assert.strictEqual(notices.length, 0, '最终通过不弹通知');
    assert.strictEqual(audits.length, 1, '仅记 1 条 ok 审计');
    assert.strictEqual(audits[0].level, 'ok');
    assert.strictEqual(d._adaptCheck.tries, 0, '通过后等待计数归零');
    assert(fs.existsSync(path.join(tmpHome, 'logs', 'adapt-report.json')), '等待期间仍应保存只读报告');
    ok('空白页最多静默等待 3 轮（无通知/无失败审计），页面渲染通过后仅记 ok 审计');
  }

  console.log('\n[B] 长期空白仍会通知；渲染后仍缺核心选择器则立即通知');
  {
    const logs = [], audits = [], notices = [];
    const d = makeDaemon(2, logs, audits, notices);
    d.audit = function (a) { audits.push(a); };
    d.emitNotice = function (n) { notices.push(n); };
    const br = 'Chrome/148.0.0.1';
    for (let i = 0; i < 3; i++) { d.handleAdaptReport(blankReport(br), br); clearTimer(d); }
    const r = d.handleAdaptReport(blankReport(br), br);
    assert.strictEqual(r.action, 'notify', '超过静默等待上限后应通知: ' + JSON.stringify(r));
    assert.strictEqual(notices.length, 1, '应发 1 条 adapt 通知');
    assert.strictEqual(notices[0].category, 'adapt');
    assert(notices[0].text.includes('对话页为空白或尚未渲染完成'), '通知应带可执行建议');
    assert.strictEqual(notices[0].throttleMs, 6 * 3600 * 1000, '6 小时节流保留');
    assert.strictEqual(audits.length, 1, '应记 1 条失败审计');
    assert.strictEqual(audits[0].level, 'missing');
    ok('持续空白超过上限仍写审计 + 弹通知（含建议与 6h 节流）');
  }
  {
    const logs = [], audits = [], notices = [];
    const d = makeDaemon(3, logs, audits, notices);
    d.audit = function (a) { audits.push(a); };
    d.emitNotice = function (n) { notices.push(n); };
    const br = 'Chrome/148.0.0.2';
    d.handleAdaptReport(blankReport(br), br); clearTimer(d);
    d.handleAdaptReport(blankReport(br), br); clearTimer(d);
    const r = d.handleAdaptReport(missingReport(br), br);
    assert.strictEqual(r.action, 'notify', '已渲染但核心选择器缺失应立即通知（已等过冷启动）');
    assert.strictEqual(notices.length, 1);
    assert(notices[0].text.includes('核心选择器组「输入框」未命中'));
    ok('冷启动等待后出现真实选择器缺失 → 立即通知并给出选择器建议');
  }

  console.log('\n[C] 源码接线与默认参数');
  {
    const ds = fs.readFileSync(path.join(ROOT, 'src/daemon.js'), 'utf8');
    assert(ds.includes('this.adaptPendingMax = Number(opts.adaptPendingMax) || 3;'), '应有冷启动等待上限参数');
    assert(ds.includes("const coldBlank = pages > 0 && Number(sum.blank || 0) >= pages && okPages === 0;"), '应识别全空白冷启动');
    assert(ds.includes("return { action: 'wait'"), '应返回 wait 动作');
    const d = new Daemon({ port: 9999, apiPort: 49999, serve: false, logger: function () {} });
    assert.strictEqual(d.adaptPendingMax, 3, '默认静默等待 3 轮');
    assert.strictEqual(d.adaptDelayMs, 6000, '首检延迟保持 6 秒');
    assert.strictEqual(d.adaptRetryMs, 20000, '重试间隔保持 20 秒');
    ok('守护默认参数与冷启动判定接线完整（6s 首检 + 20s×3 静默等待）');
  }

  console.log('\nv1.10.14 针对性测试：' + passed + ' 项全部通过');
})().catch(function (e) {
  console.error('测试失败：', e && e.stack ? e.stack : e);
  process.exit(1);
});
