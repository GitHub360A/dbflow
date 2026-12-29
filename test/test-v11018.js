'use strict';
/**
 * v1.10.18 针对性测试：自动放行真空根治（行为级 + 接线）
 *  [A] vm 加载真实 pageSide，验证 autoEnhanceTick 结束滞回与自动还原观察窗
 *  [B] 观察窗内授权卡片救回放行；用户手动关闭绝不救回
 *  [C] 长脚本授权卡片（>4000 字符 / >8 按钮）识别与漏检去静默
 *  [D] daemon.js 巡检节流、漏检留证与 rescued 审计接线
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const { buildInjectScript } = require(path.join(ROOT, 'src/inject'));
let pass = 0;
function ok(name) { pass++; console.log('  ✓ ' + name); }

function makeEl(tag, extra) {
  const e = {
    tagName: String(tag || 'div').toUpperCase(),
    style: {}, dataset: {}, className: '', id: '', innerHTML: '', innerText: '', textContent: '',
    children: [], parentElement: null, isConnected: true, disabled: false,
    classList: { add() {}, remove() {}, contains() { return false; }, toggle() {} },
    appendChild(c) { this.children.push(c); c.parentElement = this; return c; },
    removeChild(c) { this.children = this.children.filter(x => x !== c); return c; },
    insertBefore(c) { this.children.push(c); c.parentElement = this; return c; },
    remove() {}, setAttribute() {}, getAttribute() { return null; }, removeAttribute() {},
    addEventListener() {}, removeEventListener() {},
    getBoundingClientRect() { return { width: 120, height: 32, left: 10, top: 20, right: 130, bottom: 52 }; },
    querySelector() { return null; },
    querySelectorAll(sel) {
      if (this.__buttons && /button|\[role="button"\]/.test(sel)) return this.__buttons;
      return [];
    },
    closest() { return null; },
    contains() { return false; },
    matches() { return false; },
    getRootNode() { return { host: null }; },
    attachShadow() { return makeEl('shadowroot'); },
    focus() {}, click() {}, scrollIntoView() {}
  };
  return Object.assign(e, extra || {});
}

function makeRuntime() {
  const store = {};
  const localStorage = {
    getItem(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
    setItem(k, v) { store[k] = String(v); },
    removeItem(k) { delete store[k]; }
  };
  const buttons = [];
  const root = makeEl('div');
  const document = {
    readyState: 'complete',
    visibilityState: 'hidden',
    title: 'test - 豆包',
    documentElement: makeEl('html'),
    body: makeEl('body'),
    location: { href: 'chrome://doubao-chat/chat/123456', reload() {} },
    localStorage,
    addEventListener() {}, removeEventListener() {},
    createElement: makeEl,
    getElementById(id) { return id === 'dbflow-host' ? null : null; },
    querySelector(sel) { return null; },
    querySelectorAll(sel) {
      if (/button|\[role="button"\]|\[role="menuitem"\]|\[class\*="btn"\]|\[class\*="button"\]/.test(sel)) return buttons.slice();
      if (sel === '*') return buttons.slice();
      return [];
    }
  };
  const windowObj = {
    document, localStorage, innerWidth: 1200, innerHeight: 800,
    addEventListener() {}, removeEventListener() {},
    setInterval() { return 1; }, clearInterval() {}, setTimeout() { return 1; }, clearTimeout() {},
    requestAnimationFrame() { return 1; },
    getComputedStyle() { return { display: 'block', visibility: 'visible', opacity: '1', position: 'static', zIndex: '0' }; },
    fetch() { return Promise.resolve({ ok: false, status: 500, json() { return Promise.resolve({}); }, text() { return Promise.resolve(''); } }); },
    location: document.location,
    Notification: function () {},
    matchMedia() { return { matches: false, addEventListener() {} }; }
  };
  windowObj.window = windowObj;
  windowObj.self = windowObj;
  const sandbox = {
    window: windowObj, document, localStorage, console: { log() {}, warn() {}, error() {} },
    setInterval: windowObj.setInterval, clearInterval: windowObj.clearInterval,
    setTimeout: windowObj.setTimeout, clearTimeout: windowObj.clearTimeout,
    getComputedStyle: windowObj.getComputedStyle, fetch: windowObj.fetch,
    Notification: windowObj.Notification, location: document.location,
    navigator: { userAgent: 'unit-test' },
    performance: { now: () => Date.now() },
    crypto: { randomUUID: () => 'test-uuid' },
    MutationObserver: function () { this.observe = () => {}; this.disconnect = () => {}; }
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(buildInjectScript({ apiBase: 'http://127.0.0.1:47832', token: 'unit-token' }), sandbox);
  const api = windowObj.__DBFLOW__;
  assert(api && api.version === require(path.join(ROOT, 'package.json')).version, 'pageSide 应成功注入并暴露 API');

  function setAuthCard(text, btnLabels, longScript) {
    btnLabels = btnLabels || {};
    buttons.length = 0;
    const deny = makeEl('button', { innerText: btnLabels.deny || '拒绝' });
    const allow = makeEl('button', { innerText: btnLabels.allow || '允许一次 Ctrl+Enter' });
    const card = makeEl('div', {
      innerText: text + (longScript ? '\n' + longScript : ''),
      className: 'auth-card'
    });
    card.__buttons = [deny, allow];
    deny.parentElement = card;
    allow.parentElement = card;
    root.appendChild(card);
    buttons.push(deny, allow, ...(btnLabels.extra || []).map((t) => {
      const b = makeEl('button', { innerText: t });
      b.parentElement = card;
      return b;
    }));
    // 同步 card.__buttons（含额外按钮）
    card.__buttons = buttons.slice();
    return { deny, allow, card };
  }

  return { api, buttons, setAuthCard, localStorage, store };
}

(async function () {
  console.log('\n[A] autoEnhanceTick 结束滞回（2 秒级抖动不再关断放行总开关）');
  {
    const { api } = makeRuntime();
    const t1 = api.autoEnhanceTick(1);
    assert.strictEqual(t1.master, true, '任务开始应自动全开');
    assert.strictEqual(t1.autoArmed, true);
    const t2 = api.autoEnhanceTick(0);
    assert.strictEqual(t2.holding, true, '第 1 轮无信号应进入滞回保持');
    assert.strictEqual(t2.master, true, '滞回期间 master 不能被还原');
    const t3 = api.autoEnhanceTick(0);
    assert.strictEqual(t3.holding, true, '第 2 轮仍保持');
    assert.strictEqual(t3.master, true);
    const t4 = api.autoEnhanceTick(0);
    assert.strictEqual(t4.changed, true, '第 3 轮才确认结束');
    assert.strictEqual(t4.master, false, '确认结束后还原待命');
    assert.strictEqual(t4.autoPaused, true, '还原后进入自动放行救援观察窗');
    ok('结束滞回 3 轮 + 自动还原观察窗 autoPaused=true');
  }

  console.log('\n[B] 观察窗内救回放行；用户手动关闭绝不救回');
  {
    const { api, setAuthCard } = makeRuntime();
    api.autoEnhanceTick(1);
    const ended = api.autoEnhanceTick(0); // 1 轮滞回
    api.autoEnhanceTick(0);
    api.autoEnhanceTick(0); // 进入观察窗
    assert.strictEqual(ended.autoPaused, false); // ended 是滞回轮，下面再核对当前状态
    assert.strictEqual(api.getState().autoPaused, true);
    setAuthCard('终端 是否允许执行脚本？ $x=1');
    const cand = api.findAllowCandidate();
    assert(cand && cand.rescued === true, '观察窗内应触发救回放行: ' + JSON.stringify(cand));
    assert.strictEqual(cand.label, '允许一次Ctrl+Enter');
    const st = api.getState();
    assert.strictEqual(st.master, true, '救回后立即恢复全开');
    assert.strictEqual(st.autoArmed, true);
    assert.strictEqual(st.autoRescues, 1, '救援次数应计入 stats');
    assert.strictEqual(st.autoPaused, false, '观察窗应关闭');
    ok('自动还原观察窗内出现授权卡片：恢复全开 + rescued 标记 + autoRescues=1');

    api.setAll(false); // 用户手动关闭
    assert.strictEqual(api.getState().userOff !== false, true, '手动关闭应记录 userOff');
    // 模拟再次进入观察窗（手动开启→运行→自动还原）不会抹掉 userOff
    api.setAutoOnRun(true);
    assert.strictEqual(api.findAllowCandidate(), null, '用户手动关闭后绝不自动救回放行');
    ok('用户手动关闭总开关：绝不救回放行');
  }

  console.log('\n[C] 长脚本授权卡片识别 + 漏检去静默');
  {
    const { api, setAuthCard } = makeRuntime();
    api.setAll(true);
    const long = 'powershell '.repeat(500); // ~5500 字符正文
    const extra = ['复制', '分享', '编辑', '更多', '引用', '重试', '收藏', '反馈'].map(t => 'x'.repeat(1) + t);
    setAuthCard('终端 是否允许修改 E:\\光猫\\应知应会.md 并执行以下命令？', { extra }, long);
    const cand = api.findAllowCandidate();
    assert(cand && /允许一次/.test(cand.label), '长脚本卡片仍应识别允许按钮: ' + JSON.stringify(cand));
    const snap = api.authSignalSnapshot();
    assert.strictEqual(snap.missed, false, '能识别候选时不应报漏检');
    assert.strictEqual(snap.hasDeny, true);
    ok('5500 字符正文 + 10 按钮长卡片：仍可识别「允许一次」');

    api.setAll(false); // userOff=true 且 master=false
    // 手动关闭后，长卡片仍应能识别（识别不受 master 影响，是否放行由门控决定）
    const snapOff = api.authSignalSnapshot();
    assert.strictEqual(snapOff.missed, false, '用户主动关闭不算漏检');
    assert.strictEqual(api.findAllowCandidate(), null, '手动关闭时 findAllowCandidate 必须返回 null');
    ok('漏检去静默边界：用户主动关闭不算漏检且绝不放行');

    // 自动还原观察窗内 master=false 但非 userOff：漏检必须留证
    const r2 = makeRuntime();
    r2.api.autoEnhanceTick(2);
    r2.api.autoEnhanceTick(0); r2.api.autoEnhanceTick(0); r2.api.autoEnhanceTick(0);
    assert.strictEqual(r2.api.getState().autoPaused, true);
    r2.setAuthCard('终端 是否允许执行脚本？', { allow: '查看详情' });
    assert.strictEqual(r2.api.findAllowCandidate(), null, '未知允许文案不自动放行');
    const snapPaused = r2.api.authSignalSnapshot();
    assert.strictEqual(snapPaused.master, false);
    assert.strictEqual(snapPaused.autoPaused, true);
    assert.strictEqual(snapPaused.hasDeny, true);
    assert.strictEqual(snapPaused.missed, true, '自动还原窗口内漏检必须留证（旧版静默）');
    ok('自动还原窗口内漏检去静默：authSignalSnapshot.missed=true 且带 master/autoPaused');
  }

  console.log('\n[D] daemon.js 巡检与审计接线');
  {
    const dm = fs.readFileSync(path.join(ROOT, 'src/daemon.js'), 'utf8');
    assert(dm.includes("patNow - (this.lastPatrolAt || 0) >= 4000"), '跨会话巡检节流应收窄到 4s');
    assert(dm.includes("findPendingConfirmChats({throttleDeep:true})"), '巡检文本兜底应节流');
    assert(dm.includes("minStayMs: 1500") && dm.includes("patrolShouldReturn({"), '巡检切回应保留 1.5s 最小停留且按待确认状态判定（v2.5.1 根治误切回）');
    assert(!dm.includes("snap.missed && snap.master !== false"), '漏检告警不得再因 master=false 静默');
    assert(dm.includes("type: 'auto-allow-missed'") && dm.includes("autoPaused: !!snap.autoPaused"), '漏检审计应记录观察窗状态');
    assert(dm.includes("background: bgPage, rescued: !!cand.rescued"), '放行审计应记录是否救回');
    ok('daemon.js：4s 巡检 + 漏检留证 + rescued 审计字段');
  }

  console.log('\n全部通过：' + pass + ' 项');
})().catch((e) => { console.error(e); process.exit(1); });
