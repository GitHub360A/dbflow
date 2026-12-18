'use strict';

/**
 * 容器化双机测试的「外挂机」侧脚本：
 *   - 起一个静态页服务，供「客户机」容器里的 Chromium 加载模拟豆包页面（http://daemon:8080/mock-doubao.html）
 *   - 守护进程运行在本容器，通过 Docker 网络访问客户机容器 client:9222 的 CDP 调试端口
 *   - 通过本地 API（绑定 0.0.0.0:47700，页面侧通过 http://daemon:47700 访问）驱动全套功能
 *
 * 由 test/run-docker-vm-test.sh 启动，验证「外挂与客户端不在同一台机器上」时的完整链路。
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const dns = require('dns');

process.env.DOUBAO_DADDY_HOME = process.env.DOUBAO_DADDY_HOME || '/tmp/dd-docker-home';

const store = require('../src/store');
const { Daemon } = require('../src/daemon');
const { sleep } = require('../src/cdp');

const CDP_HOST = process.env.DD_CDP_HOST || 'client';
const CDP_PORT = Number(process.env.DD_CDP_PORT || 9222);
const API_PORT = Number(process.env.DD_API_PORT || 47700);
const PAGE_PORT = Number(process.env.DD_PAGE_PORT || 8080);

function localIp() {
  const ifs = os.networkInterfaces();
  const keys = Object.keys(ifs);
  for (let i = 0; i < keys.length; i++) {
    const list = ifs[keys[i]] || [];
    for (let j = 0; j < list.length; j++) {
      if (list[j].family === 'IPv4' && !list[j].internal) return list[j].address;
    }
  }
  return '127.0.0.1';
}
const PUBLIC_HOST = (process.env.DD_PUBLIC_HOST && process.env.DD_PUBLIC_HOST !== 'daemon')
  ? process.env.DD_PUBLIC_HOST : localIp();
const MOCK_FILE = path.resolve(__dirname, 'mock-doubao.html');

let passed = 0;
function ok(name) { passed++; console.log('  ✓ ' + name); }
function assert(cond, msg) { if (!cond) throw new Error('断言失败: ' + msg); }

async function waitFor(fn, timeoutMs, label) {
  const start = Date.now();
  let lastErr = null;
  while (Date.now() - start < timeoutMs) {
    try { const v = await fn(); if (v) return v; } catch (e) { lastErr = e; }
    await sleep(250);
  }
  throw new Error('等待超时: ' + label + (lastErr ? '（' + lastErr.message + '）' : ''));
}

(async function main() {
  fs.rmSync(process.env.DOUBAO_DADDY_HOME, { recursive: true, force: true });

  // 1) 模拟豆包页面服务（给客户机里的浏览器访问）
  const pageSrv = http.createServer(function (req, res) {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (process.env.DD_DEBUG) console.log('[pageSrv] ' + req.method + ' ' + req.url + ' ua=' + String(req.headers['user-agent'] || '').slice(0, 40));
    res.end(fs.readFileSync(MOCK_FILE));
  });
  await new Promise(function (r) { pageSrv.listen(PAGE_PORT, '0.0.0.0', r); });
  console.log('[外挂机] 模拟页面服务已启动 http://' + PUBLIC_HOST + ':' + PAGE_PORT + '/mock-doubao.html');

  // 2) 等客户机容器的调试端口可达（跨容器网络）
  //    Chromium 调试端口拒绝非 IP 的 Host 头，所以先把容器名解析成 IP 再访问
  let cdpIp = '';
  await waitFor(async function () {
    try {
      cdpIp = await new Promise(function (resolve, reject) {
        dns.lookup(CDP_HOST, { family: 4 }, function (err, addr) { err ? reject(err) : resolve(addr); });
      });
      const r = await fetch('http://' + cdpIp + ':' + CDP_PORT + '/json/version');
      return r.ok;
    } catch (e) { return false; }
  }, 90000, '客户机 CDP 端口 ' + CDP_HOST + ':' + CDP_PORT);
  console.log('[外挂机] 客户机 ' + CDP_HOST + ' → ' + cdpIp + '，调试端口可达');

  // 3) 启动守护进程（CDP 指向客户机容器；API 监听 0.0.0.0 并给页面一个可达地址）
  const logs = [];
  const daemon = new Daemon({
    port: CDP_PORT,
    host: cdpIp,
    apiPort: API_PORT,
    apiHost: '0.0.0.0',
    apiBase: 'http://' + PUBLIC_HOST + ':' + API_PORT,
    cycleMs: 350,
    logger: function (m) { logs.push(m); console.log('  · ' + m); }
  });
  await daemon.start();

  const token = store.token();
  async function api(method, p, body) {
    const res = await fetch('http://127.0.0.1:' + API_PORT + p, {
      method: method,
      headers: { 'Content-Type': 'application/json', 'X-DD-Token': token },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const data = await res.json().catch(function () { return {}; });
    if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    return data;
  }
  async function page(expr) { return await daemon.pageEval(expr); }

  await waitFor(async function () {
    try { return await page('!!window.__DOUBAO_DADDY__ && window.__DOUBAO_DADDY__.ping() === "pong"'); } catch (e) { return false; }
  }, 20000, '跨容器注入');
  ok('跨容器 CDP 注入：外挂机 —(Docker 网络)→ 客户机 Chromium');

  const st0 = await api('GET', '/api/state');
  assert(st0.pages.length === 1 && st0.pages[0].injected, '应发现 1 个已注入页面');
  const origin = await page('location.origin');
  const pageReady = await waitFor(async function () { return await page('!!document.getElementById("trigger")'); }, 8000, '模拟页面 DOM 就绪').catch(function () { return false; });
  assert(pageReady, '模拟页面 DOM 应加载完成，实际 href=' + (await page('location.href')));
  assert(String(origin).indexOf('http://127.0.0.1:8081') === 0, '页面来源应为客户机本地服务，实际=' + origin + ' href=' + (await page('location.href')));
  ok('页面运行在客户机容器（http://127.0.0.1:8081），外挂进程在另一容器经 Docker 网络访问它');

  // 面板
  await page('window.__DOUBAO_DADDY__.openPanel()');
  await waitFor(async function () { return (await page('window.__DOUBAO_DADDY__.getPanel()')).tabs.length === 9; }, 6000, '面板九标签');
  ok('九标签面板在容器化客户端上正常渲染');

  // 免打扰
  await page('window.__DOUBAO_DADDY__.setRule("outsideWrite", true)');
  await page('document.getElementById("trigger").click()');
  await waitFor(async function () { return (await page('window.__allowed')) === 1; }, 8000, '跨容器自动允许');
  assert(!(await page('!!document.querySelector(".mock-dialog")')), '弹窗应已被允许并关闭');
  ok('免打扰：授权弹窗被客户机上的真实鼠标事件自动点「允许」');

  // 主题
  await api('POST', '/api/theme', { takeOver: true, mode: 'purple' });
  await waitFor(async function () { return await page('document.documentElement.classList.contains("dd-theme")'); }, 5000, '主题跨容器下发');
  const css = await page('(document.getElementById("doubao-daddy-theme")||{}).textContent||""');
  assert(css.indexOf('#1a0f2e') !== -1, '赛博紫主题 CSS 应下发到客户机页面');
  ok('主题接管：外挂机下发「赛博紫」，客户机页面实时生效');
  await api('POST', '/api/theme', { takeOver: false });

  // 账号：快照 → 改登录态 → 切回
  await page('localStorage.setItem("mock_account","容器客户机账号")');
  const cap = await api('POST', '/api/accounts', { action: 'capture', name: '跨机账号' });
  await page('localStorage.setItem("mock_account","被切走的账号")');
  await api('POST', '/api/accounts', { action: 'switch', id: cap.account.id });
  await sleep(400);
  await waitFor(async function () {
    try { return await page('!!window.__DOUBAO_DADDY__ && document.getElementById("acc-badge").textContent === "容器客户机账号"'); } catch (e) { return false; }
  }, 20000, '跨容器账号切换还原');
  ok('账号快照/切换：还原登录态 → 页面重载 → 重新注入 → 登录态正确');

  // 自动化
  const saved = await api('POST', '/api/automations', { action: 'save', task: {
    name: '跨机自动化', trigger: { type: 'manual' },
    steps: [{ type: 'noDisturb', rule: 'autoApprove' }, { type: 'sendMessage', text: '来自外挂容器的消息' }]
  } });
  const run = await api('POST', '/api/automations', { action: 'run', id: saved.task.id });
  assert(run.ok === true, '自动化应执行成功: ' + run.summary);
  assert((await page('window.__lastSent')) === '来自外挂容器的消息', '客户机页面应收到自动化发送的消息');
  ok('自动化任务：外挂机调度 → 客户机页面发消息成功');

  // 审计
  const auditFile = path.join(store.AUDIT_DIR, 'no-disturb.jsonl');
  const lines = fs.readFileSync(auditFile, 'utf8').trim().split('\n').map(function (l) { return JSON.parse(l); });
  assert(lines.some(function (l) { return l.type === 'auto-allow'; }), '应有自动放行审计');
  assert(lines.some(function (l) { return l.type === 'account-switch'; }), '应有账号切换审计');
  ok('审计日志已写入外挂机：' + auditFile);

  console.log('\nDOCKER_E2E_OK ' + passed);
  pageSrv.close();
  daemon.stop();
  process.exit(0);
})().catch(function (e) {
  console.error('\nDOCKER_E2E_FAIL: ' + e.message);
  console.error(e.stack);
  process.exit(1);
});
