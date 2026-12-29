'use strict';

/**
 * 端到端自测（不依赖真实豆包客户端）：
 * 用本机 Chromium 打开「模拟豆包」页面（test/mock-doubao.html，经本地 HTTP 提供），
 * 拉起完整守护进程（CDP 注入 + 本地 API + 自动化引擎 + 休眠控制），逐项验证：
 *   1. 免打扰授权弹窗自动允许（规则 / 总开关 / 兜底）
 *   2. 面板九标签渲染与切换
 *   3. 主题接管（深色 + 壁纸）
 *   4. 暂存提示词 / 快捷短语 / 输入框
 *   5. 异常中断自动续接
 *   6. 模型读取与切换
 *   7. 会话同步 / 保存 / 接续 / 分叉
 *   8. 账号快照 / 切换（重载后登录态还原）/ 加密导出导入
 *   9. 自动化：保存/运行/日志/导出/导入/发现/定时触发
 *  10. 电脑（休眠控制）/ 语言切换 / 关于 / 审计日志
 *
 * 运行：node test/run-mock-test.js
 */

const { spawn, spawnSync } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');
const http = require('http');

// 隔离数据目录 + 端口（必须在 require 项目模块之前设置）
const HOME_DIR = path.join(os.tmpdir(), 'dbflow-test-home-' + Date.now());
process.env.DBFLOW_HOME = HOME_DIR;
// 更新源指向本地 mock（server.js 在 require 时读取一次），避免外网依赖
const UPDATE_PORT = Number(process.env.MOCK_UPDATE_PORT || 9470);
process.env.DD_UPDATE_URL = 'http://127.0.0.1:' + UPDATE_PORT + '/version.json';
// 自动关机演练模式：验证逻辑但不真正关机
process.env.DD_POWER_DRY_RUN = '1';

const { CDP, listTargets, waitForPort, sleep } = require('../src/cdp');
const { Daemon } = require('../src/daemon');
const { buildInjectScript, VERSION } = require('../src/inject');
const store = require('../src/store');

const PORT = Number(process.env.MOCK_CDP_PORT || 9460);
const API_PORT = Number(process.env.MOCK_API_PORT || 47850);
const PAGE_PORT = Number(process.env.MOCK_PAGE_PORT || 9461);
// 每次运行使用独立 profile 目录：Windows 上上一轮若残留 msedge（Edge 会重新拉起进程，chrome.pid 可能已不是真正的主进程），
// 复用同一个 --user-data-dir 时新进程会把 URL 交给僵尸实例并立刻退出，导致新页面一直 about:blank、注入超时
const PROFILE = process.env.E2E_FIXED_PROFILE ? path.join(os.tmpdir(), 'dbflow-mock-profile') : path.join(os.tmpdir(), 'dbflow-mock-profile-' + process.pid + '-' + Date.now());
const PROFILE_BASE = 'dbflow-mock-profile';
const PID_FILE = path.join(os.tmpdir(), 'dbflow-mock-pids.json');
/** 仅清理本工具记录过的测试浏览器 PID 树；不依赖 PowerShell（沙箱下可能被拦），也绝不碰用户自己的浏览器 */
function killRecordedMockPids() {
  if (process.platform !== 'win32') return;
  let pids = [];
  try { pids = JSON.parse(fs.readFileSync(PID_FILE, 'utf8')); } catch (e) { pids = []; }
  if (!Array.isArray(pids)) pids = [];
  const alive = [];
  for (const pid of pids) {
    if (!Number.isInteger(pid) || pid <= 0) continue;
    try {
      const r = spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { encoding: 'utf8', timeout: 5000 });
      const out = String((r && r.stdout) || '') + String((r && r.stderr) || '');
      if (r.status !== 0 && !/没有找到进程|not found|No process/i.test(out)) alive.push(pid);
    } catch (e) { alive.push(pid); }
  }
  try { fs.writeFileSync(PID_FILE, JSON.stringify(alive), 'utf8'); } catch (e) { /* ignore */ }
}
function recordMockPid(pid) {
  if (process.platform !== 'win32' || !Number.isInteger(pid) || pid <= 0) return;
  let pids = [];
  try { pids = JSON.parse(fs.readFileSync(PID_FILE, 'utf8')); } catch (e) { pids = []; }
  if (!Array.isArray(pids)) pids = [];
  if (!pids.includes(pid)) { pids.push(pid); try { fs.writeFileSync(PID_FILE, JSON.stringify(pids), 'utf8'); } catch (e) { /* ignore */ } }
}
// 只结束命令行里带测试 profile 名的 msedge（不影响用户自己的浏览器）
function killMockBrowsers() {
  if (process.platform !== 'win32') return;
  killRecordedMockPids();
  try {
    const cmd = "Get-CimInstance Win32_Process -Filter \"Name='msedge.exe'\" | Where-Object { $_.CommandLine -like '*" + PROFILE_BASE + "*' -or $_.CommandLine -like '*remote-debugging-port=" + PORT + "*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }";
    spawnSync('powershell', ['-NoProfile', '-Command', cmd], { stdio: 'ignore', timeout: 8000 });
  } catch (e) { /* ignore */ }
}
const MOCK_FILE = path.resolve(__dirname, 'mock-doubao.html');
const REAL_MOCK_FILE = path.resolve(__dirname, 'mock-real-doubao.html');

let passed = 0;
function ok(name) { passed++; console.log('  ✓ ' + name); }
function assert(cond, msg) { if (!cond) throw new Error('断言失败: ' + msg); }

async function waitFor(fn, timeoutMs, label, intervalMs) {
  const start = Date.now();
  let lastErr = null;
  while (Date.now() - start < timeoutMs) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) { lastErr = e; }
    await sleep(intervalMs || 150);
  }
  throw new Error('等待超时: ' + label + (lastErr ? '（最后错误：' + lastErr.message + '）' : ''));
}

(async function main() {
  const chromium = process.env.CHROMIUM || 'chromium';
  fs.rmSync(PROFILE, { recursive: true, force: true });
  fs.rmSync(HOME_DIR, { recursive: true, force: true });
  if (!process.env.E2E_FIXED_PROFILE) { try { killMockBrowsers(); } catch (e) { /* ignore */ } await sleep(300); } // 清掉上一轮可能残留的测试浏览器，避免占住 9460/9461

  // 1) 本地 HTTP 提供模拟页面（保证 localStorage 行为与真实站点一致）
  const pageServer = http.createServer(function (req, res) {
    if (req.url === '/' || req.url.indexOf('/mock') === 0) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(fs.readFileSync(req.url.indexOf('/mock-real-doubao.html') === 0 ? REAL_MOCK_FILE : MOCK_FILE));
    } else if (req.url.indexOf('/unauth') === 0) {
      // v1.9.5：模拟登录态失效时接口返回 401（供登录态健康检查的 401 迹象用例使用）
      res.statusCode = 401;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end('unauthorized');
    } else { res.statusCode = 404; res.end('not found'); }
  });
  await new Promise(function (r) { pageServer.listen(PAGE_PORT, '127.0.0.1', r); });
  const PAGE_URL = 'http://127.0.0.1:' + PAGE_PORT + '/mock-doubao.html';

  // 2) 本地 HTTP 提供「公开任务仓库」（发现任务测试用）
  const repoServer = http.createServer(function (req, res) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (req.url === '/tasks/index.json') return res.end(JSON.stringify(['discover-1.json']));
    if (req.url === '/tasks/discover-1.json') {
      return res.end(JSON.stringify({
        id: 'disc-1', name: '发现的任务', desc: '来自仓库',
        trigger: { type: 'manual' },
        steps: [{ type: 'notify', text: '来自发现' }]
      }));
    }
    if (req.url === '/big/tasks/index.json') return res.end(JSON.stringify(['big.json']));
    if (req.url === '/big/tasks/big.json') {
      return res.end(JSON.stringify({
        id: 'big-1', name: '超大文件', trigger: { type: 'manual' },
        steps: [{ type: 'notify', text: 'x'.repeat(1100 * 1024) }]
      }));
    }
    res.statusCode = 404; res.end('{}');
  });
  await new Promise(function (r) { repoServer.listen(0, '127.0.0.1', r); });
  const REPO_URL = 'http://127.0.0.1:' + repoServer.address().port;

  // 2b) 本地「更新源」mock：返回一个比当前更高的版本，验证真实联网检查逻辑
  let mockUpdateDownloadUrl = 'https://example.com/download.zip';
  let mockUpdateSha = 'abc123';
  let mockUpdateSize = 12345;
  let mockPkgBuf = null;
  const updateServer = http.createServer(function (req, res) {
    if (req.url === '/download.zip' && mockPkgBuf) {
      res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': String(mockPkgBuf.length) });
      return res.end(mockPkgBuf);
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (req.url === '/version.json') {
      return res.end(JSON.stringify({
        version: '99.0.0',
        note: '测试更新源',
        downloadUrl: mockUpdateDownloadUrl,
        sha256: mockUpdateSha, size: mockUpdateSize
      }));
    }
    res.statusCode = 404; res.end('{}');
  });
  await new Promise(function (r) { updateServer.listen(UPDATE_PORT, '127.0.0.1', r); });

  const chrome = spawn(chromium, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    // 防止后台标签/隐藏页面被 headless 浏览器节流导致 CDP evaluate 偶发超时（第 15 组后台页面用例需要页面 visibilityState=hidden 但脚本仍可正常评估）
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
    '--window-size=1280,900',
    '--remote-debugging-port=' + PORT,
    '--user-data-dir=' + PROFILE,
    PAGE_URL
  ], { stdio: 'ignore' });
  if (chrome && chrome.pid) recordMockPid(chrome.pid);

  let cdp = null;
  let daemon = null;
  let mockConsent = false; // 模拟 Windows UAC（consent.exe）是否出现
  const logs = [];

  function cleanup() {
    try { if (daemon) daemon.stop(); } catch (e) { /* ignore */ }
    try { if (cdp) cdp.close(); } catch (e) { /* ignore */ }
    // Windows 下 chrome.kill 只结束主进程，子进程（GPU/渲染器）会残留并继续占用调试端口（Edge 还可能重新拉起进程使 chrome.pid 失效）；
    // 先 taskkill /T，再按本轮的独立 profile 名兜底清理所有属于本次运行的 msedge
    try {
      if (process.platform === 'win32' && chrome && chrome.pid) spawnSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore', timeout: 5000 });
      else chrome.kill('SIGKILL');
    } catch (e) { /* ignore */ }
    try { killMockBrowsers(); } catch (e) { /* ignore */ }
    try { pageServer.close(); } catch (e) { /* ignore */ }
    try { repoServer.close(); } catch (e) { /* ignore */ }
    try { updateServer.close(); } catch (e) { /* ignore */ }
    try { fs.rmSync(HOME_DIR, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
  process.on('exit', cleanup);

  let token = store.token();
  async function api(method, p, body) {
    const res = await fetch('http://127.0.0.1:' + API_PORT + p, {
      method: method,
      headers: { 'Content-Type': 'application/json', 'X-DD-Token': token },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const data = await res.json().catch(function () { return {}; });
    if (!res.ok) { const e = new Error(data.error || ('HTTP ' + res.status)); e.status = res.status; throw e; }
    return data;
  }
  // headless 模拟浏览器在页面重载 / 切后台瞬间偶发 Runtime.evaluate 超时或连接瞬断：短暂等待后重试，避免环境抖动误伤断言
  async function page(expr) {
    let lastErr = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try { return await cdp.evaluate(expr); } catch (e) {
        lastErr = e;
        const msg = String((e && e.message) || '');
        if (!/CDP 调用超时|CDP 连接已关闭|CDP 未连接|WebSocket/i.test(msg)) throw e;
        await sleep(500);
      }
    }
    throw lastErr;
  }

  async function waitInjected() {
    await waitFor(async function () {
      try {
        if (!(await page('!!window.__DBFLOW__ && window.__DBFLOW__.ping() === "pong"'))) return false;
        const st = await api('GET', '/api/state');
        return Array.isArray(st.pages) && st.pages.some(function (p) { return p.injected; });
      } catch (e) { return false; }
    }, 12000, '页面注入完成');
  }

  try {
    await waitForPort(PORT, 40000); // 冷启动 headless Edge 在杀毒扫描/高负载下可能超过 15 秒才暴露调试端口
    console.log('✓ 模拟豆包客户端已启动（CDP 端口 ' + PORT + '，页面 ' + PAGE_URL + '）');

    let target = null;
    await waitFor(async function () {
      const list = await listTargets(PORT);
      target = list.find(function (t) { return (t.url || '').indexOf('/mock-doubao.html') !== -1; });
      return !!target;
    }, 8000, '找到模拟页面 target');
    cdp = await new CDP(target.webSocketDebuggerUrl).connect();
    // 等页面真正完成首次导航再启动守护（target 的 url 在导航提交前就已显示目标地址；慢机器上先注入会打进 about:blank 然后丢失）
    await waitFor(async function () {
      try {
        const href = await page('location.href');
        const rs = await page('document.readyState');
        return href.indexOf('/mock-doubao.html') !== -1 && rs === 'complete';
      } catch (e) { return false; }
    }, 25000, '模拟页面加载完成');

    daemon = new Daemon({
      port: PORT, apiPort: API_PORT, cycleMs: 300,
      logger: function (m) { logs.push(m); },
      // 测试环境不真的去 tasklist 查本机豆包进程 / consent.exe
      doubaoCheckFn: async function () { return true; },
      consentCheckFn: async function () { return mockConsent; }
    });
    await daemon.start();
    await waitInjected();
    ok('守护进程启动 + 本地 API :' + API_PORT + ' + CDP 注入成功');

    let st = await api('GET', '/api/state');
    assert(st.pages.length === 1 && st.pages[0].injected, 'state.pages 应显示 1 个已注入页面');
    assert(await page('!!document.querySelector("#dbflow-host")'), '悬浮入口应挂载');
    ok('本地 API /api/state 可访问，页面状态正常');

    // 测试隔离：v1.8.3「任务停下自动追问继续」默认开启，会打扰其它用例的消息计数断言；
    // 先关掉，在 17h 专项用例里再开启并验证。
    await api('POST', '/api/enhance', { patch: { autoResume: false, crossChatPatrol: false } });

    /* ---------- 1. 增强自动开启（任务/项目运行 → 自动全开；也可手动开启） ---------- */
    console.log('\n[1] 增强自动开启');
    const st0 = await page('window.__DBFLOW__.getState()');
    assert(st0.master === false, '默认待命：总开关应为关');
    assert(st0.autoOnRun === true, '默认应启用「任务/项目运行时自动开启」');
    assert(Object.keys(st0.rules).every(function (k) { return st0.rules[k] === false; }), '默认 5 条规则应关闭');
    ok('默认待命：总开关与规则全关，自动开启开关默认打开');

    // 1a. ★核心回归★ 待命、且没有「停止生成」按钮时，出现真正的授权弹窗也要自动放行
    //     模拟真实豆包：请求工具权限时会暂停生成流（停止按钮消失），旧逻辑因此漏放行
    await page('document.getElementById("trigger").click()');
    await waitFor(async function () { return (await page('window.__allowed')) === 1; }, 6000, '待命时授权弹窗自动放行');
    assert(!(await page('!!document.querySelector(".mock-dialog")')), '授权弹窗应被自动点允许');
    const stProbe = await page('window.__DBFLOW__.getState()');
    assert(stProbe.autoArmed === true, '弹窗触发的放行应标记 autoArmed，弹窗消失后还原');
    ok('★核心修复★：无运行按钮、仅出现授权弹窗也自动放行（不再死锁）');

    // 1a2. 弹窗消失后自动还原待命
    await waitFor(async function () {
      const s = await page('window.__DBFLOW__.getState()');
      return s.running === false && s.master === false && s.autoArmed === false;
    }, 6000, '弹窗消失后还原待命');
    ok('授权弹窗处理后自动还原待命');

    // 1a3. 普通确认框（选择登录方式）不应触发自动放行
    await page('document.getElementById("variant-btn").click()');
    await sleep(900);
    assert((await page('window.__variantAllowed')) === 0, '普通确认框不应被自动点');
    await page('document.getElementById("v-cancel").click()');
    await sleep(120);
    ok('普通确认框（选择登录方式）不误触发自动放行');

    // 1b. 任务/项目开始运行 → 自动全开（总开关 + 5 条规则）
    await page('document.getElementById("running-btn").click()');
    await waitFor(async function () {
      const s = await page('window.__DBFLOW__.getState()');
      return s.master === true && Object.keys(s.rules).every(function (k) { return s.rules[k]; });
    }, 6000, '任务运行时自动开启全开');
    const stRun = await page('window.__DBFLOW__.getState()');
    assert(stRun.running === true && stRun.autoArmed === true, '应标记为运行自动开启状态');
    ok('任务运行中：自动开启总开关 + 5 条规则（autoArmed）');

    // 1c. 运行中触发弹窗 → 自动点允许
    await page('document.getElementById("trigger").click()');
    await waitFor(async function () { return (await page('window.__allowed')) === 2; }, 6000, '运行中自动放行');
    assert(!(await page('!!document.querySelector(".mock-dialog")')), '全自动应自动点允许并关闭弹窗');
    ok('任务运行中：授权弹窗自动点「允许」，无需手动');

    // 1d. 任务结束 → 自动还原关闭
    await page('document.getElementById("running-btn").click()');
    await waitFor(async function () {
      const s = await page('window.__DBFLOW__.getState()');
      return s.running === false && s.master === false && s.autoArmed === false;
    }, 6000, '任务结束后自动还原');
    ok('任务结束：自动还原为全关，回到待命');

    // 1e. 手动开启：无任务运行时手动全开 → 弹窗自动允许
    await sleep(1600);
    await page('window.__DBFLOW__.setAll(true)');
    await page('document.getElementById("trigger").click()');
    await waitFor(async function () { return (await page('window.__allowed')) === 3; }, 6000, '手动开启后自动放行');
    const stManual = await page('window.__DBFLOW__.getState()');
    assert(stManual.master === true && stManual.autoArmed === false, '手动开启不应被标为自动');
    ok('可手动开启：无任务运行时手动全开 → 弹窗自动允许');

    // 1f. 手动开启后任务开始又结束 → 保持开启，不被自动关闭
    await sleep(1600);
    await page('document.getElementById("running-btn").click()');
    await waitFor(async function () { return (await page('window.__DBFLOW__.getState()')).running === true; }, 6000, '进入运行中');
    await page('document.getElementById("running-btn").click()');
    await waitFor(async function () { return (await page('window.__DBFLOW__.getState()')).running === false; }, 6000, '结束运行');
    assert((await page('window.__DBFLOW__.getState()')).master === true, '手动开启不应被任务结束关闭');
    ok('手动开启保持：任务结束不会把手动开启关掉');

    // 1g. 总开关可手动关闭
    await page('window.__DBFLOW__.setMaster(false)');
    await sleep(1600);
    await page('document.getElementById("trigger").click()');
    await sleep(900);
    assert((await page('window.__allowed')) === 3, '总开关关闭后不应再自动允许');
    ok('可手动关闭：总开关关 → 不再自动放行');
    await page('document.getElementById("mock-deny").click()');
    await sleep(100);

    // 1h. 具体规则识别：关闭自动开启开关以隔离，再全关后仅开 outsideWrite
    await page('window.__DBFLOW__.setAutoOnRun(false)');
    await page('window.__DBFLOW__.setAll(false)');
    await page('window.__DBFLOW__.setRule("outsideWrite", true)');
    await sleep(1600);
    await page('document.getElementById("trigger").click()');
    await waitFor(async function () { return (await page('window.__allowed')) === 4; }, 6000, 'outsideWrite 自动允许');
    ok('规则识别：仅开 outsideWrite 时「本地文件访问」弹窗被自动允许');

    // 1i. autoApprove 兜底
    await page('window.__DBFLOW__.setAll(false)');
    await page('window.__DBFLOW__.setRule("autoApprove", true)');
    await sleep(1600);
    await page('document.getElementById("trigger").click()');
    await waitFor(async function () { return (await page('window.__allowed')) === 5; }, 6000, 'autoApprove 兜底');
    ok('兜底 autoApprove：任何授权弹窗自动允许');

    // 恢复到默认（自动开启开启 + 手动全开），供后续测试
    await page('window.__DBFLOW__.setAutoOnRun(true)');
    await page('window.__DBFLOW__.setAll(true)');

    // 1j. 变体弹窗识别：「确定」按钮 + class 关键词（对齐 WorkDaddy「选择登录方式」）
    await sleep(1600);
    await page('document.getElementById("variant-btn").click()');
    await waitFor(async function () { return (await page('window.__variantAllowed')) === 1; }, 6000, '确定按钮识别');
    ok('变体弹窗：「选择登录方式」的「确定」按钮被自动点击');

    // 1k. Shadow DOM 弹窗：「允许一次」按钮藏于 shadow root
    await sleep(1600);
    await page('document.getElementById("shadow-btn").click()');
    await waitFor(async function () { return (await page('window.__variantAllowed')) === 2; }, 6000, 'Shadow DOM 弹窗识别');
    ok('Shadow DOM 弹窗：穿透 shadow root 自动点「允许一次」');

    // 1l. 诊断接口：返回完整识别状态，便于真实环境校准
    const diag = await page('window.__DBFLOW__.diagnose()');
    assert(diag && typeof diag.master === 'boolean' && Array.isArray(diag.scanned), 'diagnose() 应返回状态与扫描列表');
    assert(typeof diag.autoOnRun === 'boolean' && 'probe' in diag, 'diagnose() 应含 autoOnRun/probe 字段');
    ok('诊断接口 diagnose() 可用（含按钮扫描 / 弹窗探测 / 日志）');

    // 1m. 内联终端确认卡片（豆包桌面版真实形态）：
    //     无 dialog role、无 fixed 定位、CSS Modules 哈希类名；按钮带「允许一次 Ctrl+Enter」后缀
    await sleep(400);
    await page('document.getElementById("inline-btn").click()');
    await waitFor(async function () { return (await page('window.__inlineAllowed')) === 1; }, 6000, '内联终端卡片自动允许');
    assert(!(await page('!!document.getElementById("mock-inline-card")')), '内联终端卡片应被自动点允许并关闭');
    ok('内联终端卡片：按钮带「允许一次 Ctrl+Enter」也能识别并自动允许');

    // 1n. 被透明层遮挡、鼠标坐标点击失效 → DOM 直点兜底
    await sleep(400);
    await page('document.getElementById("covered-btn").click()');
    await waitFor(async function () { return (await page('window.__coveredAllowed')) === 1; }, 6000, '被遮挡弹窗 DOM 直点兜底');
    assert(!(await page('!!document.getElementById("mock-cover-wrap")')), '被遮挡弹窗应被 DOM 直点关闭');
    ok('被遮挡 / 鼠标点不动：DOM 直点兜底生效');

    // 1o. 按钮点击无响应 → Ctrl+Enter 快捷键兜底
    await sleep(400);
    await page('document.getElementById("shortcut-btn").click()');
    await waitFor(async function () { return (await page('window.__shortcutAllowed')) === 1; }, 7000, 'Ctrl+Enter 快捷键兜底');
    assert(!(await page('!!document.getElementById("mock-shortcut-dlg")')), '仅快捷键弹窗应被 Ctrl+Enter 关闭');
    ok('按钮点不动：Ctrl+Enter 快捷键兜底生效');

    // 1p. 三种方式全部失效 → 记录 auto-allow-failed 审计与页面告警，不误记成功
    await sleep(400);
    await page('document.getElementById("stuck-btn").click()');
    await waitFor(async function () {
      const d = await page('window.__DBFLOW__.diagnose()');
      return d && d.allowStuck >= 1;
    }, 8000, '点不动弹窗记录告警');
    assert((await page('window.__stuckAllowed')) === 0, '点不动弹窗不应被记为成功放行');
    await page('document.getElementById("mock-stuck-dlg").remove()');
    ok('完全点不动：记录告警（allowStuck），提示可能需手机端确认');

    // 1q. 超长授权卡片（真实豆包把整篇脚本/Markdown 塞进确认卡，实测 4576 字符）：
    //     旧版上下文识别有 4000 字符上限，整张卡片被跳过 → 找不到「允许一次」 → 不自动放行
    await sleep(400);
    const longInfo = await page('(function(){document.getElementById("long-btn").click();var c=document.getElementById("mock-long-card");var a=window.__DBFLOW__;return {len:c.innerText.length,probe:a.probeAuthDialog(),cand:a.findAllowCandidate()};})()');
    assert(longInfo.len > 4000, '超长卡片正文应超过 4000 字符，实际：' + longInfo.len);
    assert(longInfo.probe && /是否允许/.test(longInfo.probe.text || ''), '超长卡片应被探测为待放行授权弹窗: ' + JSON.stringify(longInfo.probe));
    assert(longInfo.cand && /允许一次/.test(longInfo.cand.label || ''), '超长卡片应识别到「允许一次」按钮: ' + JSON.stringify(longInfo.cand));
    await waitFor(async function () { return (await page('window.__longAllowed')) === 1; }, 8000, '超长授权卡片自动允许');
    assert(!(await page('!!document.getElementById("mock-long-card")')), '超长授权卡片应被自动放行并关闭');
    ok('超长授权卡片（>4000 字符，role=dialog）：仍识别「允许一次」并自动放行');

    // 1r. 超长内联卡片（无 dialog role / 无 fixed 定位）走「问句窗口 + 紧凑卡片」兜底
    // 等上一张卡片的守护流程（点击 → 确认 → 审计）完全收敛，避免测试自身并发干扰
    await sleep(1600);
    const longInlineInfo = await page('(function(){document.getElementById("long-inline-btn").click();var c=document.getElementById("mock-long-inline-card");var a=window.__DBFLOW__;return {len:c.innerText.length,probe:a.probeAuthDialog(),cand:a.findAllowCandidate()};})()');
    assert(longInlineInfo.len > 4000, '超长内联卡片正文应超过 4000 字符，实际：' + longInlineInfo.len);
    assert(longInlineInfo.cand && /允许一次/.test(longInlineInfo.cand.label || ''), '超长内联卡片应识别到「允许一次」按钮: ' + JSON.stringify(longInlineInfo.cand));
    await waitFor(async function () { return (await page('window.__longInlineAllowed')) === 1; }, 8000, '超长内联卡片自动允许');
    assert(!(await page('!!document.getElementById("mock-long-inline-card")')), '超长内联卡片应被自动放行并关闭');
    ok('超长内联卡片（无 dialog role）：问句窗口兜底识别并自动放行');

    // 审计由守护进程在确认弹窗消失后落盘，可能略晚于页面被点击，等它写入再断言
    const longAudit = await waitFor(async function () {
      const r = await api('GET', '/api/audit?limit=200&type=auto-allow');
      return r.items.some(function (e) { return /目录下创建包含/.test(e.text || ''); }) &&
             r.items.some(function (e) { return /目录下生成第 163 章/.test(e.text || ''); }) ? r : null;
    }, 8000, '两种超长卡片放行审计落盘');
    assert(longAudit.items.some(function (e) { return /目录下创建包含/.test(e.text || ''); }), 'role=dialog 超长卡片应写入 auto-allow 审计');
    assert(longAudit.items.some(function (e) { return /目录下生成第 163 章/.test(e.text || ''); }), '超长内联卡片应写入 auto-allow 审计');
    ok('两种超长卡片放行均写入 auto-allow 审计（不伪造成功）');

    /* ---------- 2. 面板五组导航与首页状态台 ---------- */
    console.log('\n[2] 面板五组导航与首页状态台');
    await page('window.__DBFLOW__.openPanel()');
    await waitFor(async function () { const p = await page('window.__DBFLOW__.getPanel()'); return p.groups.length === 5 && p.tabs.length >= 1; }, 6000, '面板导航渲染');
    const panelInfo = await page('window.__DBFLOW__.getPanel()');
    assert(panelInfo.open === true, '面板应打开');
    assert(panelInfo.groups.join(',') === '首页,运行,资产,自动化,系统', '导航应为五组: ' + panelInfo.groups.join(','));
    assert(panelInfo.classic === false && panelInfo.tab === 'home' && panelInfo.group === 'home' && panelInfo.tabs.join(',') === '首页', '默认应停在首页状态台: ' + JSON.stringify(panelInfo));
    // 首页 6 张状态卡：自动授权 / 人工待确认 / 今日防护 / 自动化 / 豆包健康（v1.9.1 R1）/ 账号健康（v1.9.5）
    await waitFor(async function () { return await page('document.querySelector("#dbflow-host").shadowRoot.querySelectorAll(".dd-scard").length') === 6; }, 4000, '首页状态台渲染');
    const homeTxt = await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;return JSON.stringify({auto:!!sr.querySelector("[data-home=\\"auto\\"]"),manual:!!sr.querySelector("[data-home=\\"manual\\"]"),guard:!!sr.querySelector("[data-home=\\"guard\\"]"),automation:!!sr.querySelector("[data-home=\\"automation\\"]"),doubao:!!sr.querySelector("[data-home=\\"doubao\\"]"),account:!!sr.querySelector("[data-home=\\"account\\"]"),cards:sr.querySelectorAll(".dd-scard").length,recent:!!sr.querySelector("[data-el=\\"home-recent\\"]"),pills:sr.querySelectorAll(".dd-head .dd-pill").length});})()');
    const homeInfo = JSON.parse(homeTxt);
    assert(homeInfo.auto && homeInfo.manual && homeInfo.guard && homeInfo.automation && homeInfo.doubao && homeInfo.account && homeInfo.cards === 6 && homeInfo.recent && homeInfo.pills >= 2, '首页应有 6 张状态卡（含豆包健康与账号健康）+ 最近事件 + 头部状态胶囊: ' + homeTxt);
    // 344px 默认宽度下不出现横向滚动
    await page('window.__DBFLOW__.setPanelSize(344, 500); true');
    await sleep(180);
    const ovRaw = await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;var panel=sr.querySelector(".dd-panel");var bodyEl=sr.querySelector(".dd-body");var head=sr.querySelector(".dd-head");var pills=sr.querySelector(".dd-pills");var hb=sr.querySelector(".dd-hbtns").getBoundingClientRect();var overflowPill=false;for(var i=0;i<pills.children.length;i++){var b=pills.children[i].getBoundingClientRect();if(b.right>hb.left+0.5)overflowPill=true;}if(pills.scrollWidth>pills.clientWidth+1)overflowPill=true;return JSON.stringify({panelW:panel.clientWidth,panelSW:panel.scrollWidth,bodyCW:bodyEl.clientWidth,bodySW:bodyEl.scrollWidth,headSW:head.scrollWidth,headCW:head.clientWidth,overflowPill:overflowPill});})()');
    const ov = JSON.parse(ovRaw);
    assert(ov.panelSW <= ov.panelW + 1 && ov.bodySW <= ov.bodyCW + 1 && ov.headSW <= ov.headCW + 1 && !ov.overflowPill, '344px 下首页不应横向溢出: ' + ovRaw);
    ok('首页状态台：6 张状态卡（含豆包健康与账号健康）+ 头部状态胶囊 + 最近事件，344px 无横向滚动');
    await page('window.__DBFLOW__.setTab("theme")');
    await waitFor(async function () { return (await page('document.querySelector("#dbflow-host").shadowRoot.querySelector(".dd-body").innerHTML')).indexOf('接管主题') !== -1; }, 4000, '切到主题标签');
    const assetsPanel = await page('window.__DBFLOW__.getPanel()');
    assert(assetsPanel.group === 'assets' && assetsPanel.tabs.join(',') === '账号,会话,模型,主题', '资产组子标签应为 账号,会话,模型,主题: ' + JSON.stringify(assetsPanel));
    ok('面板五组导航齐全（首页/运行/资产/自动化/系统），子标签与切换正常');
    await page('window.__DBFLOW__.setTab("automations")');
    await waitFor(async function () {
      const html = await page('document.querySelector("#dbflow-host").shadowRoot.querySelector(".dd-body").innerHTML');
      return html.indexOf('新建任务') !== -1;
    }, 4000, '切到自动化标签');
    ok('自动化标签渲染正常');

    // 面板外观（CSS 变量 Token）+ 经典九标签回退 + Esc 关闭
    await page('window.__DBFLOW__.setTab("settings")');
    await sleep(350);
    assert(await page('!!document.querySelector("#dbflow-host").shadowRoot.querySelector("[data-act=\\"ui-appearance\\"][data-v=\\"light\\"]")'), '设置页应提供外观切换');
    await page('(function(){var el=document.querySelector("#dbflow-host").shadowRoot.querySelector("[data-act=\\"ui-appearance\\"][data-v=\\"light\\"]"); el.click(); return true;})()');
    await sleep(220);
    assert(await page('document.getElementById("dbflow-host").classList.contains("dd-light")'), '浅色外观应给宿主加 dd-light 类');
    await page('(function(){var el=document.querySelector("#dbflow-host").shadowRoot.querySelector("[data-act=\\"ui-appearance\\"][data-v=\\"system\\"]"); el.click(); return true;})()');
    await sleep(220);
    assert(await page('!!document.querySelector("#dbflow-host").shadowRoot.querySelector("[data-act=\\"ui-classic\\"]")'), '设置页应有经典九标签回退开关');
    await page('(function(){var el=document.querySelector("#dbflow-host").shadowRoot.querySelector("[data-act=\\"ui-classic\\"]"); el.click(); return true;})()');
    await waitFor(async function () { const p = await page('window.__DBFLOW__.getPanel()'); return p.classic === true && p.tabs.length === 9; }, 4000, '经典九标签回退');
    const classicInfo = await page('window.__DBFLOW__.getPanel()');
    assert(classicInfo.tabs.join(',') === '增强,账号,主题,会话,模型,自动化,电脑,关于,设置' && classicInfo.groups.length === 0, '经典模式应渲染九标签: ' + JSON.stringify(classicInfo));
    await page('(function(){var el=document.querySelector("#dbflow-host").shadowRoot.querySelector("[data-act=\\"ui-classic\\"]"); el.click(); return true;})()');
    await waitFor(async function () { const p = await page('window.__DBFLOW__.getPanel()'); return p.classic === false && p.groups.length === 5; }, 4000, '切回五组导航');
    await page('window.__DBFLOW__.openPanel(); true');
    await page('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); true');
    await sleep(150);
    assert((await page('window.__DBFLOW__.getPanel()')).open === false, 'Esc 应关闭面板');
    await page('window.__DBFLOW__.openPanel(); true');
    ok('面板外观与交互：浅色/跟随系统即时生效、经典九标签可回退再切回、Esc 可关闭面板');

    /* ---------- 3. 主题 ---------- */
    console.log('\n[3] 主题接管');
    await api('POST', '/api/theme', { takeOver: true, mode: 'dark', wallpaper: { type: 'preset', value: 'aurora' } });
    await waitFor(async function () { return await page('document.documentElement.classList.contains("dd-theme")'); }, 4000, '主题 class 生效');
    const css = await page('(document.getElementById("dbflow-theme")||{}).textContent||""');
    assert(css.indexOf('#0f1319') !== -1 && css.indexOf('linear-gradient') !== -1, '主题 CSS 应包含深色背景与预设壁纸');
    ok('主题接管：深色 + 极光壁纸 CSS 已注入页面');
    await api('POST', '/api/theme', { takeOver: false });
    await waitFor(async function () { return !(await page('document.documentElement.classList.contains("dd-theme")')); }, 4000, '关闭主题接管');
    ok('关闭接管主题：页面恢复原生外观');

    /* ---------- 4. 输入框 / 暂存 / 快捷短语 ---------- */
    console.log('\n[4] 暂存提示词与快捷短语');
    await page('window.__DBFLOW__.setComposerText("  测试草稿内容  ")');
    assert((await page('window.__DBFLOW__.getComposerText()')) === '  测试草稿内容  ', '输入框写入/读取应一致');
    await page('window.__DBFLOW__.clearComposer()');
    assert((await page('window.__DBFLOW__.getComposerText()')) === '', '清空输入框应生效');

    await api('POST', '/api/phrases', { action: 'add', text: '帮我总结今天的会议纪要' });
    await api('POST', '/api/enhance', { patch: { stagedPrompt: true, quickPhrases: true } });
    await api('POST', '/api/staged', { action: 'push', text: '这是一段暂存草稿' });
    st = await api('GET', '/api/state');
    assert(st.phrases.length === 1 && st.staged.length === 1, '短语与暂存应已写入');
    const beforeSent = await page('window.__sentCount');
    await page('window.__DBFLOW__.setTab("enhance")');
    await waitFor(async function () { return await page('!!document.querySelector("#dbflow-host").shadowRoot.querySelector("[data-act=staged-send]")'); }, 4000, '暂存条目渲染');
    await page('window.__DBFLOW__.clickAct("staged-send")');
    await waitFor(async function () { return (await page('window.__sentCount')) === beforeSent + 1; }, 5000, '暂存草稿发送');
    assert((await page('window.__lastSent')) === '这是一段暂存草稿', '发送内容应为暂存草稿');
    st = await api('GET', '/api/state');
    assert(st.staged.length === 0, '发送后暂存队列应清空');
    ok('暂存提示词：入队 → 面板一键发送 → 队列清空');
    await waitFor(async function () { return await page('!!document.getElementById("dbflow-composer-bar")'); }, 5000, '输入框旁增强按钮出现');
    assert((await page('document.getElementById("dbflow-composer-bar").textContent')).indexOf('快捷语') !== -1, '输入框旁应有快捷语按钮');
    ok('输入框旁注入「暂存 / 快捷语」按钮');

    /* ---------- 5. 自动续接 ---------- */
    console.log('\n[5] 异常中断自动续接');
    await api('POST', '/api/enhance', { patch: { autoContinue: true } });
    await page('document.getElementById("interrupt-btn").click()');
    await waitFor(async function () { return (await page('window.__continued')) === 1; }, 6000, '自动续接点击');
    assert(!(await page('window.__interrupted')), '续接后中断条应消失');
    ok('检测到「继续生成」→ 守护进程自动点击 → 续接成功');
    await api('POST', '/api/enhance', { patch: { autoContinue: false } });

    /* ---------- 6. 模型 ---------- */
    console.log('\n[6] 模型管理');
    const scan = await api('POST', '/api/models', { action: 'scan' });
    assert(scan.found.indexOf('豆包 Seed 1.6 深度思考') !== -1, '应从页面读到模型列表: ' + JSON.stringify(scan.found));
    const deep = (await api('GET', '/api/state')).models.find(function (m) { return m.name === '豆包 Seed 1.6 深度思考'; });
    assert(deep, '模型列表应有深度思考');
    const tRes = await api('POST', '/api/models', { action: 'test', id: deep.id });
    assert(tRes.ok === true, '模型测试应成功: ' + JSON.stringify(tRes));
    assert((await page('document.getElementById("model-trigger").textContent')).indexOf('深度思考') !== -1, '页面模型选择器应切到深度思考');
    await api('POST', '/api/models', { action: 'primary', id: deep.id });
    st = await api('GET', '/api/state');
    assert(st.models.find(function (m) { return m.id === deep.id; }).primary === true, '主用模型应更新');
    ok('模型：从页面读取 → 匹配切换 → 设为主用');

    /* ---------- 7. 会话 ---------- */
    console.log('\n[7] 会话同步 / 接续 / 分叉');
    const synced = await api('POST', '/api/sessions', { action: 'sync' });
    assert(synced.count === 3, '应同步到 3 个侧边栏会话，实际 ' + synced.count);
    const cap = await api('POST', '/api/sessions', { action: 'capture' });
    assert((cap.session.messages || []).length >= 2, '保存当前对话应有消息');
    ok('会话：从页面同步列表 + 保存当前对话内容');

    const sentBefore = await page('window.__sentCount');
    await api('POST', '/api/sessions', { action: 'startNew', id: cap.session.id });
    await waitFor(async function () { return (await page('window.__sentCount')) === sentBefore + 1; }, 6000, '会话接续发送');
    const lastSent1 = await page('window.__lastSent');
    assert(lastSent1.indexOf('接续会话') !== -1, '接续消息应带【接续会话】前缀');
    ok('会话接续：新对话 + 引用内容发送');

    // 新对话里目前只有一条 user 消息，模拟一条助手回复用于测试「分叉」按钮
    await page('(function(){var d=document.createElement("div");d.className="message-item";d.setAttribute("data-message-role","assistant");d.textContent="好的，这是助手回复。";document.getElementById("transcript").appendChild(d);return true;})()');
    await api('POST', '/api/enhance', { patch: { sessionFork: true } });
    await page('window.__DBFLOW__.refresh()');
    await waitFor(async function () { return (await page('document.querySelectorAll(".dd-fork-btn").length')) > 0; }, 8000, '分叉按钮出现');
    ok('开启会话分支：助手消息旁出现「从此分叉」按钮');
    const sentBefore2 = await page('window.__sentCount');
    await page('document.querySelector(".dd-fork-btn").click()');
    await waitFor(async function () { return (await page('window.__sentCount')) === sentBefore2 + 1; }, 8000, '分叉创建新会话并发送');
    assert((await page('window.__lastSent')).indexOf('会话分支') !== -1, '分叉消息应带【会话分支】前缀');
    ok('会话分叉：复制到该回复为止的内容并在新对话继续');
    await waitInjected();

    /* ---------- 8. 账号 ---------- */
    console.log('\n[8] 账号快照 / 切换 / 加密导入导出');
    const capA = await api('POST', '/api/accounts', { action: 'capture', name: '工作号' });
    assert(capA.account.name === '工作号' && capA.accounts.length === 1, '应生成账号 A');
    await page('localStorage.setItem("mock_account","私人号")');
    await page('window.__DBFLOW__.setComposerText("")');
    await page('window.__dd_reload_marker = 1; true');
    await page('location.reload(); true').catch(function () {});
    await waitFor(async function () {
      try {
        return await page('(!window.__dd_reload_marker) && !!window.__DBFLOW__ && window.__DBFLOW__.ping() === "pong" && document.getElementById("acc-badge").textContent === "私人号"');
      } catch (e) { return false; }
    }, 12000, '重载后识别私人号');
    await waitInjected();
    const capB = await api('POST', '/api/accounts', { action: 'capture', name: '私人号' });
    assert(capB.accounts.length === 2, '应有 2 个账号');
    ok('账号快照：分别备份「工作号」「私人号」登录态（cookie + storage）');

    const sw = await api('POST', '/api/accounts', { action: 'switch', id: capA.account.id });
    assert(sw.account.name === '工作号', '切换目标应为工作号');
    await sleep(300);
    await waitFor(async function () {
      try { return await page('!!window.__DBFLOW__ && document.getElementById("acc-badge").textContent === "默认账号"'); } catch (e) { return false; }
    }, 15000, '切换账号后登录态还原');
    ok('账号切换：恢复快照 → 页面重载 → 登录态还原为「工作号」快照内容');

    let expErr = null;
    try { await api('POST', '/api/accounts/export', { password: '12' }); } catch (e) { expErr = e; }
    assert(expErr && expErr.status === 400, '过短密码应被拒绝');
    const blob = await api('POST', '/api/accounts/export', { password: 'pass1234' });
    assert(blob.format === 'DOUBAO-DADDY-ACCOUNT-EXPORT/v2' && blob.alg === 'aes-256-gcm', '导出应为 AES-256-GCM 加密格式');
    await api('POST', '/api/accounts', { action: 'delete', id: capA.account.id });
    await api('POST', '/api/accounts', { action: 'delete', id: capB.accounts.find(function (a) { return a.name === '私人号'; }).id });
    assert((await api('GET', '/api/state')).accounts.length === 0, '删除后应无账号');
    let impErr = null;
    try { await api('POST', '/api/accounts/import', { blob: JSON.stringify(blob), password: 'wrong' }); } catch (e) { impErr = e; }
    assert(impErr && impErr.status === 400, '错误密码导入应失败');
    const imp = await api('POST', '/api/accounts/import', { blob: JSON.stringify(blob), password: 'pass1234' });
    assert(imp.imported === 2 && imp.accounts.length === 2, '导入应恢复 2 个账号');
    ok('账号导入导出：加密导出 → 错误密码被拒 → 正确密码恢复 2 个账号');

    // 登录方式：对话框渲染 + incognito API（不动当前登录态）
    await page('window.__DBFLOW__.setTab("accounts")');
    await waitFor(async function () {
      return await page('!!document.querySelector("#dbflow-host").shadowRoot.querySelector("[data-act=acc-login]")');
    }, 4000, '登录新账号按钮渲染');
    await page('document.querySelector("#dbflow-host").shadowRoot.querySelector("[data-act=acc-login]").click()');
    await waitFor(async function () {
      return await page('(function(){var m=document.querySelector("#dbflow-host").shadowRoot.querySelector(".dd-login-modal");return !!m && m.style.display === "flex";})()');
    }, 4000, '选择登录方式对话框打开');
    const modeCount = await page('document.querySelector("#dbflow-host").shadowRoot.querySelectorAll("input[name=dd-login-mode]").length');
    assert(modeCount === 2, '对话框应有假退出/无痕两种登录方式');
    ok('登录方式对话框：渲染「假退出（推荐）/无痕登录」两种选项');
    await page('document.querySelector("#dbflow-host").shadowRoot.querySelector("[data-act=login-cancel]").click()');
    await sleep(100);
    const loginR = await api('POST', '/api/accounts', { action: 'login', mode: 'incognito' });
    assert(loginR.mode === 'incognito' && /无痕|private/i.test(loginR.message), 'incognito 应返回引导信息');
    assert((await page('document.getElementById("acc-badge").textContent')) === '默认账号', '无痕登录不应改动当前登录态');
    ok('登录方式 API：incognito 保留当前登录态并返回引导；假退出会先备份再退出');

    /* ---------- 9. 自动化 ---------- */
    console.log('\n[9] 自动化任务');
    const saved = await api('POST', '/api/automations', { action: 'save', task: {
      name: '测试任务', trigger: { type: 'manual' },
      steps: [
        { type: 'noDisturb', rule: 'autoApprove' },
        { type: 'sendMessage', text: '自动化消息' },
        { type: 'wait', ms: 60 },
        { type: 'notify', text: '完成' }
      ]
    } });
    const taskId = saved.task.id;
    const beforeRun = await page('window.__sentCount');
    const run = await api('POST', '/api/automations', { action: 'run', id: taskId });
    assert(run.ok === true, '任务应成功: ' + run.summary);
    assert((await page('window.__sentCount')) === beforeRun + 1, '自动化应发送一条消息');
    assert((await page('window.__lastSent')) === '自动化消息', '消息内容应为自动化消息');
    st = await api('GET', '/api/state');
    const t1 = st.automations.find(function (x) { return x.id === taskId; });
    assert(t1 && t1.logs.length >= 1 && t1.lastResult.indexOf('成功') === 0, '任务应写入运行日志');
    ok('任务运行：免打扰 + 发送消息 + 等待 + 通知，日志已记录');

    const expJson = await api('POST', '/api/automations', { action: 'export', zip: false });
    assert(expJson.json.tasks.length === 1, 'JSON 导出应包含 1 个任务');
    const expZip = await api('POST', '/api/automations', { action: 'export', zip: true });
    assert(Buffer.from(expZip.base64, 'base64').slice(0, 2).toString() === 'PK', 'ZIP 导出应为合法 zip 头');
    const dupImp = await api('POST', '/api/automations', { action: 'import', payload: expJson.json });
    assert(dupImp.report.skipped.length === 1 && dupImp.report.added.length === 0, '同 ID 任务不应被覆盖');
    ok('任务导出：JSON / ZIP 有效；导入时同 ID 自动跳过');

    const disc = await api('POST', '/api/automations', { action: 'discover', repo: REPO_URL });
    assert(disc.found === 1 && disc.report.added.length === 1, '发现任务应导入 1 个: ' + JSON.stringify(disc.report));
    assert(disc.tasks.find(function (x) { return x.id === 'disc-1'; }).enabled === false, '发现导入的任务应保持停用');
    ok('发现任务：从任务仓库发现并导入（默认停用）');

    // 定时触发：建一个 interval 任务并把 nextRunAt 拨到过去，等守护进程自动触发
    const iv = await api('POST', '/api/automations', { action: 'save', task: {
      name: '间隔任务', trigger: { type: 'interval', minutes: 5 },
      steps: [{ type: 'notify', text: '定时触发' }]
    } });
    await api('POST', '/api/automations', { action: 'toggle', id: iv.task.id, enabled: true });
    store.update(function (db) {
      const t = db.automations.find(function (x) { return x.id === iv.task.id; });
      if (t) t.nextRunAt = Date.now() - 10;
    });
    await waitFor(async function () {
      const s = await api('GET', '/api/state');
      const t = s.automations.find(function (x) { return x.id === iv.task.id; });
      return t && t.logs.length > 0;
    }, 6000, '定时任务自动触发');
    ok('定时触发：interval 任务到点由守护进程自动执行');

    // v1.9.2 自动化 2.0：waitFor/condition 真机（mock 页面）执行 + 模板库 + dry-run + 导入预览
    const wf = await api('POST', '/api/automations', { action: 'save', task: {
      name: '等待与分支', trigger: { type: 'manual' },
      steps: [
        { type: 'waitFor', match: { selector: 'body' }, state: 'appear', timeoutMs: 1000, intervalMs: 100 },
        { type: 'condition', check: { selector: 'body' }, then: [{ type: 'notify', text: '分支-{{task}}' }], else: [{ type: 'notify', text: 'else' }] }
      ]
    } });
    const wfRun = await api('POST', '/api/automations', { action: 'run', id: wf.task.id });
    assert(wfRun.ok === true && /waitFor/.test(wfRun.summary) && /condition/.test(wfRun.summary), 'waitFor+condition 应成功: ' + wfRun.summary);
    const dry = await api('POST', '/api/automations', { action: 'dryrun', id: wf.task.id });
    assert(dry.ok === true && dry.plan.length >= 3 && dry.plan.join(' ').indexOf('分支-等待与分支') !== -1, 'dry-run 应返回含变量插值的计划: ' + JSON.stringify(dry.plan));
    const tpls = await api('POST', '/api/automations', { action: 'templates' });
    assert(tpls.templates.length >= 8, '模板库应返回 ≥8 个模板: ' + tpls.templates.length);
    const tplSaved = await api('POST', '/api/automations', { action: 'template-save', templateId: 'tpl-daily-backup' });
    assert(tplSaved.task.enabled === false && tplSaved.task.trigger.type === 'daily', '模板创建应默认停用');
    const pv = await api('POST', '/api/automations', { action: 'import-preview', payload: { format: 'dbflow-automation/v2', tasks: [
      { name: '预览新任务', trigger: { type: 'manual' }, steps: [{ type: 'notify', text: 'p' }] },
      { name: '预览坏任务', trigger: { type: 'manual' }, steps: [{ type: 'bogus' }] },
      { id: wf.task.id, name: '预览重复任务', trigger: { type: 'manual' }, steps: [{ type: 'notify', text: 'd' }] }
    ] } });
    assert(pv.preview.add.length === 1 && pv.preview.invalid.length === 1 && pv.preview.duplicates.length === 1, '导入预览应区分新增/无效/重复: ' + JSON.stringify(pv.preview));
    await api('POST', '/api/automations', { action: 'delete', id: tplSaved.task.id });
    ok('自动化 2.0：waitFor + condition 执行 + dry-run + 模板库 + 导入预览');

    /* ---------- 10. 电脑 / 语言 / 关于 / 审计 ---------- */
    console.log('\n[10] 电脑 / 设置 / 关于 / 审计');
    const p1 = await api('POST', '/api/power', { action: 'prevent' });
    assert(p1.prevented === true, '阻止休眠应生效');
    ok('电脑页：阻止休眠（' + (p1.mode || 'simulated') + '）');
    const p2 = await api('POST', '/api/power', { action: 'allow' });
    assert(p2.prevented === false, '允许休眠应生效');
    ok('电脑页：恢复允许休眠');

    await api('POST', '/api/config', { lang: 'en' });
    await page('window.__DBFLOW__.setTab("home")');
    await page('window.__DBFLOW__.refresh()');
    await waitFor(async function () {
      const p = await page('window.__DBFLOW__.getPanel()');
      return p.groups.indexOf('Home') !== -1 && p.tabs.indexOf('Home') !== -1;
    }, 5000, '英文导航生效');
    ok('设置：语言切换为 English，五组导航与首页标签变英文');
    await api('POST', '/api/config', { lang: 'zh' });
    await page('window.__DBFLOW__.refresh()');
    await page('window.__DBFLOW__.setTab("home")');

    const upd = await api('POST', '/api/about', { action: 'check-update' });
    assert(upd.current === require('../package.json').version, '关于页版本应一致');
    assert(upd.updateAvailable === true, '应发现测试源里的新版本');
    assert(upd.latest === '99.0.0', '最新版本号应来自更新源');
    assert(upd.downloadUrl === 'https://example.com/download.zip', '应返回下载链接');
    assert(!!upd.checkedAt, '应带检查时间');
    ok('检查更新：联网读取更新源，发现 v' + upd.latest + ' 并返回下载链接');

    // 非 https 下载链接应被过滤（防止更新清单指向明文链接）
    mockUpdateDownloadUrl = 'http://example.com/download.zip';
    const updBad = await api('POST', '/api/about', { action: 'check-update' });
    assert(updBad.updateAvailable === true && updBad.downloadUrl === '', '非 https 下载链接应被过滤为空: ' + JSON.stringify(updBad));
    ok('检查更新：非 https 下载链接被过滤，不提供给页面打开');
    mockUpdateDownloadUrl = 'https://example.com/download.zip';

    // 通过面板按钮触发检查更新，结果应渲染成「发现新版本」卡片 + 下载入口
    await page('window.__DBFLOW__.setTab("about")');
    assert(await page('window.__DBFLOW__.clickAct("about-check")'), '应能点击检查更新按钮');
    await waitFor(async function () {
      return await page('!!document.querySelector("#dbflow-host").shadowRoot.querySelector(".dd-has-update")');
    }, 5000, '发现新版本卡片渲染');
    assert(await page('!!document.querySelector("#dbflow-host").shadowRoot.querySelector("[data-act=\\"about-download\\"]")'), '应有前往下载按钮');
    ok('关于页：点击检查更新后渲染新版本卡片与下载入口');

    /* ---------- 11. 面板拖拽缩放 ---------- */
    console.log('\n[11] 面板调整大小');
    await page('window.__DBFLOW__.openPanel()');
    await sleep(200);
    const sizeBefore = await page('window.__DBFLOW__.getPanelSize()');
    assert(sizeBefore && sizeBefore.w > 0 && sizeBefore.h > 0, '面板应有有效初始尺寸');
    await page('window.__DBFLOW__.setPanelSize(560, 520)');
    const sizeAfter = await page('window.__DBFLOW__.getPanelSize()');
    assert(sizeAfter.w === 560 && sizeAfter.h === 520, '面板尺寸应变更为 560x520: ' + JSON.stringify(sizeAfter));
    assert(await page('document.querySelector("#dbflow-host").shadowRoot.querySelector(".dd-panel").style.width') === '560px', '面板 DOM 宽度应同步');
    // 持久化：localStorage 应写入，重新注入后仍生效（这里直接验证存储值）
    const stored = await page('JSON.parse(localStorage.getItem("dbflow_panel_size_v1")||"null")');
    assert(stored && stored.w === 560 && stored.h === 520, '尺寸应持久化到 localStorage');
    ok('面板缩放：调整到 560x520 并持久化');
    // 恢复默认尺寸供后续（虽然已是最后）
    await page('window.__DBFLOW__.setPanelSize(344, 500)');

    /* ---------- 12. 自动关机（任务完成后） ---------- */
    console.log('\n[12] 自动关机（任务完成后）');
    await page('window.__DBFLOW__.setTab("computer")');
    await sleep(400);
    assert(await page('!!document.querySelector("#dbflow-host").shadowRoot.querySelector("[data-act=\\"pc-shutdown\\"]")'), '电脑页应显示「任务完成后自动关机」开关');
    assert(await page('!!document.querySelector("#dbflow-host").shadowRoot.querySelector("[data-act=\\"pc-shutdown-delay\\"]")'), '电脑页应显示关机延迟选择');
    ok('电脑页：渲染「任务完成后自动关机」开关与延迟选择');
    let pw = await api('POST', '/api/power', { shutdownAfterTasks: true, shutdownDelaySec: 300 });
    assert(pw.shutdownAfterTasks === true && pw.shutdownDelaySec === 300, '应保存开关与延迟: ' + JSON.stringify(pw));
    pw = await api('POST', '/api/power', { action: 'shutdown-now', delaySec: 300 });
    assert(pw.shutdown && pw.shutdown.scheduled === true, '应立即进入关机倒计时');
    assert(pw.shutdown.dryRun === true, '测试中应为演练模式');
    pw = await api('POST', '/api/power', { action: 'shutdown-cancel' });
    assert(pw.shutdown.scheduled === false, '取消后应不再倒计时');
    ok('自动关机：开关 / 延迟 / 手动倒计时 / 取消');

    const runShut = await api('POST', '/api/automations', { action: 'run', id: taskId });
    assert(runShut.ok === true, '任务应成功: ' + runShut.summary);
    pw = (await api('GET', '/api/state')).power;
    assert(pw.shutdown.scheduled === true, '任务完成后应自动进入关机倒计时: ' + JSON.stringify(pw.shutdown));
    assert(pw.shutdown.delaySec === 300, '倒计时延迟应为设定的 300 秒');
    ok('自动关机：自动化任务完成后自动进入 300 秒关机倒计时');

    pw = await api('POST', '/api/power', { shutdownAfterTasks: false });
    assert(pw.shutdown.scheduled === false, '关闭自动关机开关应取消倒计时');
    ok('自动关机：关闭开关取消倒计时');

    await api('POST', '/api/power', { shutdownAfterTasks: true, shutdownDelaySec: 0 });
    pw = (await api('GET', '/api/state')).power;
    const firedBefore = pw.shutdown.lastFiredAt || 0;
    const runShut2 = await api('POST', '/api/automations', { action: 'run', id: taskId });
    assert(runShut2.ok === true, '任务应再次成功');
    await waitFor(async function () {
      const p = (await api('GET', '/api/state')).power;
      return p.shutdown.lastFiredAt > firedBefore;
    }, 5000, '演练模式关机触发');
    pw = (await api('GET', '/api/state')).power;
    assert(pw.shutdown.lastMode === 'dry-run', '演练模式应记录 dry-run: ' + pw.shutdown.lastMode);
    ok('自动关机：0 秒延迟任务结束后触发（演练模式 dry-run，不真关机）');

    await api('POST', '/api/power', { shutdownAfterTasks: false, shutdownDelaySec: 60 });
    ok('自动关机：恢复默认开关');

    /* ---------- 12b. 关机增强版：多动作 + 多场景 ---------- */
    console.log('\n[12b] 关机增强版（多动作 + 多场景）');
    await api('POST', '/api/power', {
      powerAction: 'shutdown', shutdownAfterPageTasks: false, shutdownWhenIdleMinutes: 0,
      scheduleAt: '', dailyTime: '', waitForIdle: true
    });
    await page('window.__DBFLOW__.refresh()');
    await page('window.__DBFLOW__.setTab("computer")');
    await sleep(350);
    const shadowSel = function (sel) { return '!!document.querySelector("#dbflow-host").shadowRoot.querySelector(' + JSON.stringify(sel) + ')'; };
    assert(await page(shadowSel('[data-act="pc-power-action"]')), '电脑页应有动作选择下拉');
    assert(await page(shadowSel('[data-act="pc-shutdown-page"]')), '电脑页应有「页面任务结束」开关');
    assert(await page(shadowSel('[data-act="pc-idle-minutes"]')), '电脑页应有「空闲 N 分钟」输入框');
    assert(await page(shadowSel('[data-act="pc-schedule-at"]')), '电脑页应有「一次性定时」输入框');
    assert(await page(shadowSel('[data-act="pc-daily-time"]')), '电脑页应有「每日定时」输入框');
    assert(await page(shadowSel('[data-act="pc-wait-idle"]')), '电脑页应有「等任务结束再执行」开关');
    assert(await page(shadowSel('[data-act="pc-doubao-auto"]')), '电脑页应有「豆包关闭时自动开启」开关');
    ok('电脑页：渲染动作选择、空闲/一次性/每日定时、等待空闲与豆包自动开启开关');

    const powerMod = require('../src/power');
    assert(powerMod.POWER_ACTIONS.length === 5 && powerMod.POWER_ACTIONS.indexOf('restart') !== -1 && powerMod.POWER_ACTIONS.indexOf('sleep') !== -1 && powerMod.POWER_ACTIONS.indexOf('hibernate') !== -1 && powerMod.POWER_ACTIONS.indexOf('lock') !== -1, '应支持 5 种电源动作');
    assert(powerMod.normalizePowerAction('RESTART') === 'restart' && powerMod.powerActionLabel('sleep') === '睡眠', '动作规范化与中文标签');
    const cmdWin = {
      shutdown: powerMod.buildPowerCommand('shutdown', 'win32'),
      restart: powerMod.buildPowerCommand('restart', 'win32'),
      sleep: powerMod.buildPowerCommand('sleep', 'win32'),
      hibernate: powerMod.buildPowerCommand('hibernate', 'win32'),
      lock: powerMod.buildPowerCommand('lock', 'win32')
    };
    assert(cmdWin.shutdown.cmd === 'shutdown' && cmdWin.shutdown.args.indexOf('/s') !== -1, 'win 关机命令应含 /s: ' + JSON.stringify(cmdWin.shutdown));
    assert(cmdWin.restart.cmd === 'shutdown' && cmdWin.restart.args.indexOf('/r') !== -1, 'win 重启命令应含 /r: ' + JSON.stringify(cmdWin.restart));
    assert(cmdWin.sleep.cmd === 'powershell.exe' && /SetSuspendState\('Suspend'/.test(cmdWin.sleep.args.join(' ')), 'win 睡眠应走 PowerShell SetSuspendState Suspend: ' + JSON.stringify(cmdWin.sleep));
    assert(cmdWin.hibernate.cmd === 'shutdown' && cmdWin.hibernate.args.indexOf('/h') !== -1, 'win 休眠命令应含 /h: ' + JSON.stringify(cmdWin.hibernate));
    assert(/LockWorkStation/.test(cmdWin.lock.args.join(' ')), 'win 锁屏应调用 LockWorkStation: ' + JSON.stringify(cmdWin.lock));
    ok('电源动作：关机/重启/睡眠/休眠/锁屏 命令映射正确（Windows）');

    function fmtLocalDT(ms) {
      const d = new Date(ms);
      function p(n) { return n < 10 ? '0' + n : '' + n; }
      return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes());
    }
    const futureAt = fmtLocalDT(Date.now() + 10 * 60 * 1000);
    let pc = await api('POST', '/api/power', {
      powerAction: 'restart', shutdownAfterPageTasks: true, shutdownWhenIdleMinutes: 15,
      scheduleAt: futureAt, dailyTime: '23:45', waitForIdle: false, shutdownDelaySec: 120
    });
    assert(pc.action === 'restart' && pc.shutdownAfterPageTasks === true && pc.shutdownWhenIdleMinutes === 15 && pc.scheduleAt === futureAt && pc.dailyTime === '23:45' && pc.waitForIdle === false && pc.shutdownDelaySec === 120, '新字段应保存: ' + JSON.stringify(pc));
    ok('关机增强版：动作/页面结束/空闲分钟/一次性定时/每日定时/等待空闲 字段经 API 保存');

    // 一次性定时必须是未来时间：过去时间被拒绝且不覆盖已有设置
    let pastRejected = false;
    try { await api('POST', '/api/power', { scheduleAt: '2020-01-01T00:00' }); } catch (e) { pastRejected = e.status === 400; }
    assert(pastRejected, '过去的一次性定时应返回 400');
    assert((await api('GET', '/api/state')).power.scheduleAt === futureAt, '被拒绝的过去时间不应覆盖已保存的定时');
    ok('一次性定时校验：过去时间返回 400 且不覆盖已有设置');

    // 直接调用守护进程调度方法（暂停 tick 避免并发干扰）
    daemon.tickBusy = true;
    try {
      await api('POST', '/api/power', {
        powerAction: 'sleep', shutdownAfterTasks: false, shutdownAfterPageTasks: false,
        shutdownWhenIdleMinutes: 0, scheduleAt: '', dailyTime: '', waitForIdle: true, shutdownDelaySec: 300
      });

      // 场景：无任务空闲 1 分钟
      await api('POST', '/api/power', { powerAction: 'sleep', shutdownWhenIdleMinutes: 1 });
      daemon.pageRunning = false;
      daemon.pageRunningCount = 0;
      daemon.pendingConfirmCount = 0;
      daemon.idleSince = Date.now() - 61000;
      daemon._idleConfirmTicks = 0; // v1.9 二次确认：需连续多个 tick 判定空闲
      daemon.power.cancelShutdown();
      daemon.pendingPower = null;
      // v1.9 空闲关机加二次确认（连续 6 tick 都空闲才安排），循环调用模拟
      for (let i = 0; i < 6; i++) daemon.checkPowerScenarios(Date.now());
      pw = (await api('GET', '/api/state')).power;
      assert(pw.shutdown.scheduled === true && pw.shutdown.reason === 'idle' && pw.shutdown.action === 'sleep', '空闲场景应安排睡眠倒计时: ' + JSON.stringify(pw.shutdown));
      assert(pw.shutdown.delaySec === 300, '延迟应为 300 秒');
      await api('POST', '/api/power', { action: 'shutdown-cancel' });
      ok('场景 · 空闲超时：无任务空闲 N 分钟 → 安排「睡眠」倒计时（reason=idle, action=sleep）');

      // 场景：一次性定时（保存未来时间，用推进后的时间模拟到点；waitForIdle=false 直接执行）
      const schedA = fmtLocalDT(Date.now() + 2 * 60 * 1000);
      await api('POST', '/api/power', { powerAction: 'restart', shutdownWhenIdleMinutes: 0, shutdownDelaySec: 60, scheduleAt: schedA, waitForIdle: false });
      daemon.pageRunning = false;
      daemon.checkPowerScenarios(Date.now() + 3 * 60 * 1000);
      pw = (await api('GET', '/api/state')).power;
      assert(pw.shutdown.scheduled === true && pw.shutdown.reason === 'schedule-at' && pw.shutdown.action === 'restart', '一次性定时应安排重启: ' + JSON.stringify(pw.shutdown));
      await api('POST', '/api/power', { action: 'shutdown-cancel' });
      ok('场景 · 一次性定时：到点触发重启倒计时（reason=schedule-at, action=restart）');

      // 场景：每日定时（当前本地 HH:MM）
      const nowD = new Date();
      const hmNow = String(nowD.getHours()).padStart(2, '0') + ':' + String(nowD.getMinutes()).padStart(2, '0');
      await api('POST', '/api/power', { powerAction: 'lock', scheduleAt: '', dailyTime: hmNow });
      daemon.pageRunning = false;
      daemon.checkPowerScenarios(nowD.getTime()); // 固定用计算 hmNow 的同一时刻，避免跨分钟边界偶发不匹配
      pw = (await api('GET', '/api/state')).power;
      assert(pw.shutdown.scheduled === true && pw.shutdown.reason === 'daily' && pw.shutdown.action === 'lock', '每日定时应安排锁屏: ' + JSON.stringify(pw.shutdown));
      await api('POST', '/api/power', { action: 'shutdown-cancel' });
      await api('POST', '/api/power', { dailyTime: '' });
      ok('场景 · 每日定时：到点触发锁屏倒计时（reason=daily, action=lock）');

      // 场景：定时到点但仍有任务 → waitForIdle 延后；任务结束才执行
      const schedB = fmtLocalDT(Date.now() + 2 * 60 * 1000);
      await api('POST', '/api/power', { powerAction: 'hibernate', scheduleAt: schedB, dailyTime: '', waitForIdle: true, shutdownDelaySec: 30 });
      daemon.pageRunning = true;
      daemon.checkPowerScenarios(Date.now() + 3 * 60 * 1000);
      pw = (await api('GET', '/api/state')).power;
      assert(pw.shutdown.scheduled === false && daemon.pendingPower && daemon.pendingPower.reason === 'schedule-at', '仍有任务时应延后不立即安排: ' + JSON.stringify({ sd: pw.shutdown, pending: daemon.pendingPower }));
      daemon.pageRunning = false;
      // v1.9.6：清掉可能在飞 tick 回写的页面计数（暂停 tick 期间的并发干扰），仅测延后场景本身
      daemon.pageRunningCount = 0;
      daemon.pendingConfirmCount = 0;
      // 先等后台自动化任务（如定时任务）收尾，避免 engine.running 占用导致判定仍忙
      await waitFor(function () { return daemon.engine.running.size === 0; }, 3000, '后台自动化任务收尾');
      daemon.pageRunningCount = 0;
      daemon.pendingConfirmCount = 0;
      daemon.checkPowerScenarios(Date.now() + 3 * 60 * 1000);
      pw = (await api('GET', '/api/state')).power;
      assert(pw.shutdown.scheduled === true && pw.shutdown.reason === 'schedule-at' && pw.shutdown.action === 'hibernate', '任务结束后应执行延后的定时休眠: ' + JSON.stringify(pw.shutdown));
      await api('POST', '/api/power', { action: 'shutdown-cancel' });
      await api('POST', '/api/power', { scheduleAt: '', waitForIdle: true, powerAction: 'shutdown', shutdownDelaySec: 300 });
      ok('waitForIdle：到点仍有任务时延后，任务空闲后才安排「休眠」倒计时');

      // 新任务开始取消已安排倒计时
      await api('POST', '/api/power', { action: 'shutdown-now', delaySec: 120, powerAction: 'shutdown', reason: 'manual-test' });
      assert((await api('GET', '/api/state')).power.shutdown.scheduled === true, '前置：应已进入倒计时');
      daemon.onTaskStart();
      assert((await api('GET', '/api/state')).power.shutdown.scheduled === false, '新任务开始应取消倒计时');
      ok('新任务开始：取消已安排的电源倒计时');
    } finally {
      // 恢复 tick：必须置 false，不能还原进入场景时可能为 true 的瞬时快照，否则后续 tick 会被永久跳过
      daemon.tickBusy = false;
      await api('POST', '/api/power', { action: 'shutdown-cancel' });
      await api('POST', '/api/power', {
        powerAction: 'shutdown', shutdownAfterTasks: false, shutdownAfterPageTasks: false,
        shutdownWhenIdleMinutes: 0, scheduleAt: '', dailyTime: '', waitForIdle: true, shutdownDelaySec: 300
      });
      daemon.pageRunning = false; daemon.pendingPower = null; daemon.idleSince = null;
    }
    ok('关机增强版：场景测试后恢复默认配置');

    // 多动作实际触发（演练模式）记录 action / reason
    const lockFiredBefore = ((await api('GET', '/api/state')).power.shutdown.lastFiredAt) || 0;
    await api('POST', '/api/power', { action: 'shutdown-now', delaySec: 0, powerAction: 'lock', reason: 'manual-lock' });
    await waitFor(async function () {
      const s = (await api('GET', '/api/state')).power.shutdown;
      return s.lastFiredAt > lockFiredBefore;
    }, 5000, '锁屏动作演练触发');
    pw = (await api('GET', '/api/state')).power;
    assert(pw.shutdown.lastAction === 'lock' && pw.shutdown.lastReason === 'manual-lock' && pw.shutdown.lastMode === 'dry-run', '应记录锁屏动作与来源: ' + JSON.stringify(pw.shutdown));
    ok('电源动作触发：锁屏动作 + 来源记录 + 演练模式 dry-run');

    // 场景：豆包页面任务/项目运行结束（真实 tick 边沿）
    await api('POST', '/api/power', { action: 'shutdown-cancel' });
    await api('POST', '/api/power', {
      powerAction: 'sleep', shutdownAfterTasks: false, shutdownAfterPageTasks: true,
      shutdownWhenIdleMinutes: 0, scheduleAt: '', dailyTime: '', waitForIdle: true, shutdownDelaySec: 300
    });
    await page('document.getElementById("running-btn").click()');
    await waitFor(async function () { return daemon.pageRunning === true; }, 8000, '页面任务开始运行边沿');
    await sleep(500);
    await page('document.getElementById("running-btn").click()');
    await waitFor(async function () {
      const s = (await api('GET', '/api/state')).power.shutdown;
      return s.scheduled === true;
    }, 8000, '页面任务结束触发电源倒计时');
    pw = (await api('GET', '/api/state')).power;
    assert(pw.shutdown.reason === 'page-tasks-done' && pw.shutdown.action === 'sleep' && pw.shutdown.delaySec === 300, '页面任务结束应安排睡眠倒计时: ' + JSON.stringify(pw.shutdown));
    await api('POST', '/api/power', { action: 'shutdown-cancel' });
    await api('POST', '/api/power', { shutdownAfterPageTasks: false, powerAction: 'shutdown', shutdownDelaySec: 300 });
    ok('场景 · 页面任务结束：页面运行结束后自动安排「睡眠」倒计时（reason=page-tasks-done）');

    /* ---------- 13. 真实豆包 DOM 校准回归（test/mock-real-doubao.html） ---------- */
    console.log('\n[13] 真实豆包 DOM 校准回归');
    await page('localStorage.removeItem("dbflow_state_v1"); localStorage.removeItem("dbflow_update_info"); true');
    await page('location.href = "http://127.0.0.1:' + PAGE_PORT + '/mock-real-doubao.html"; true').catch(function () {});
    await waitFor(async function () {
      try {
        return await page('!!window.__DBFLOW__ && window.__DBFLOW__.ping() === "pong" && !!document.querySelector(\'[data-testid="chat_input"]\') && !!document.querySelector(".tiptap.ProseMirror")');
      } catch (e) { return false; }
    }, 15000, '真实 DOM 模拟页注入');
    ok('真实 DOM 模拟页：导航后守护进程自动重新注入');

    // 13a. 会话列表与消息
    const realConvs = JSON.parse(await page('JSON.stringify(window.__DBFLOW__.listConversations())'));
    assert(realConvs.length === 2, '应读取到 2 个真实结构会话: ' + JSON.stringify(realConvs));
    assert(realConvs[0].id === '38459560120780034' && realConvs[0].title === '电话沟通', '会话 1 应使用 data-conversation-id 与干净标题: ' + JSON.stringify(realConvs[0]));
    assert(realConvs[1].id === '38459026613659650' && realConvs[1].title === '周报整理', '会话 2 标题应为周报整理');
    ok('校准：会话列表识别 data-conversation-id，标题去掉隐藏副本与「待确认」徽标');

    const realTr = JSON.parse(await page('JSON.stringify(window.__DBFLOW__.getTranscript())'));
    assert(realTr.length === 2 && realTr[0].role === 'user' && realTr[0].text.indexOf('旧问题') !== -1 && realTr[1].role === 'assistant' && realTr[1].text.indexOf('旧回答') !== -1, '按 data-message-role 读取对话失败: ' + JSON.stringify(realTr));
    ok('校准：getTranscript 按 data-message-role 读取 user/assistant 消息');

    // 13b. 真实 ProseMirror 输入框
    await page('window.__DBFLOW__.setComposerText("真实输入框测试")');
    assert((await page('window.__DBFLOW__.getComposerText()')) === '真实输入框测试', 'ProseMirror 输入框写入/读取应一致');
    assert(await page('!!(document.activeElement && document.activeElement.closest && document.activeElement.closest("[data-testid=\\"chat_input_input\\"]"))'), '应定位到 chat_input_input 内的 contenteditable');
    await page('window.__DBFLOW__.clearComposer()');
    ok('校准：优先定位 [data-testid=chat_input_input] 内的 ProseMirror contenteditable');

    // 13c. 发送：等真实发送按钮异步出现后再点击
    const realSend = await page('window.__DBFLOW__.sendMessage("真实校准发送")');
    assert(realSend && realSend.ok === true && realSend.via === 'button', 'sendMessage 应等到发送按钮出现并点击: ' + JSON.stringify(realSend));
    assert((await page('window.__sentCount')) === 1 && (await page('window.__lastSent')) === '真实校准发送', '发送内容应记录到页面');
    await waitFor(async function () { return (await page('document.querySelector(\'[data-testid="chat_input_send_button"]\').disabled')) === true; }, 4000, '发送后按钮复位');
    ok('校准：异步等待 [data-testid=chat_input_send_button] 可点击后发送，并清空输入框');

    // 13d. 运行中信号：chat_input_local_break_button
    assert((await page('window.__DBFLOW__.detectRunning()')) === false, '空闲时不应判定运行中');
    await page('window.__setRealBreak(true)');
    assert((await page('window.__DBFLOW__.detectRunning()')) === true, '出现 chat_input_local_break_button 应判定运行中');
    await waitFor(async function () {
      const s = await page('window.__DBFLOW__.getState()');
      return s.master === true && s.running === true && s.autoArmed === true && Object.keys(s.rules).every(function (k) { return s.rules[k]; });
    }, 6000, '真实运行信号触发自动全开');
    ok('校准：chat_input_local_break_button 识别为运行中 → 自动全开（autoArmed）');
    await page('window.__setRealBreak(false)');
    await waitFor(async function () {
      const s = await page('window.__DBFLOW__.getState()');
      return s.running === false && s.master === false && s.autoArmed === false;
    }, 6000, '运行结束自动还原');
    ok('校准：break 按钮消失（运行结束）→ 自动还原待命');

    // 13e. 模型：真实 Radix 下拉
    const realScan = await api('POST', '/api/models', { action: 'scan' });
    assert(realScan.found.indexOf('自动') !== -1 && realScan.found.indexOf('豆包 2.2 Turbo') !== -1 && realScan.found.indexOf('DeepSeek V4.1 Flash') !== -1, '应扫描到真实模型名: ' + JSON.stringify(realScan.found));
    assert(realScan.found.indexOf('推理强度 自动') === -1, '子菜单入口「推理强度 自动」不应算模型');
    assert(realScan.found.indexOf('豆包 2.2 Turbo 限时优惠 0.05x') === -1 && realScan.found.indexOf('限时优惠 0.05x') === -1, '模型名应去掉优惠/价格徽标: ' + JSON.stringify(realScan.found));
    assert(await page('!document.querySelector(".mock-portal-menu")'), '扫描后应自动关闭模型菜单');
    ok('校准：临时展开 Radix 模型下拉读取 ' + realScan.found.length + ' 个干净模型名（排除子菜单与价格徽标）并关闭菜单');

    const modelList = (await api('GET', '/api/state')).models;
    const turbo = modelList.find(function (m) { return m.name === '豆包 2.2 Turbo'; });
    assert(turbo, '模型库应有 豆包 2.2 Turbo');
    const sw1 = await api('POST', '/api/models', { action: 'test', id: turbo.id });
    assert(sw1.ok === true && sw1.detail && sw1.detail.ok === true && sw1.detail.picked === '豆包 2.2 Turbo', '切换模型应成功: ' + JSON.stringify(sw1));
    assert((await page('window.__model')) === '豆包 2.2 Turbo', '页面模型应切换为 豆包 2.2 Turbo');
    assert(await page('!document.querySelector(".mock-portal-menu")'), '选择后菜单应关闭');
    const autoM = modelList.find(function (m) { return m.name === '自动'; });
    const sw2 = await api('POST', '/api/models', { action: 'test', id: autoM.id });
    assert(sw2.ok === true && (await page('window.__model')) === '自动', '应能切回 自动: ' + JSON.stringify(sw2));
    const sw3 = await api('POST', '/api/models', { action: 'test', id: autoM.id });
    assert(sw3.ok === true && sw3.detail && sw3.detail.already === true, '当前已是该模型时应返回 already: ' + JSON.stringify(sw3));
    ok('校准：switchModel 经 Radix 下拉（pointerdown）切换模型、切回「自动」、已是目标时返回 already');

    // 13f. 授权模式下拉菜单里的「全部允许」不能被误判为授权弹窗自动点击
    await page('window.__DBFLOW__.setAll(true)');
    await sleep(400);
    await page('window.__openAuthMenu()');
    await sleep(1500);
    const authProbe = await page('window.__DBFLOW__.probeAuthDialog()');
    assert(authProbe === null, '菜单打开时 probeAuthDialog 应为 null: ' + JSON.stringify(authProbe));
    assert((await page('window.__authPicked')) === 0, '菜单里的「全部允许」不应被自动点击');
    assert(await page('!!document.querySelector(".mock-portal-menu")'), '用户打开的菜单应保持打开');
    await page('window.__closeMenus()');
    await sleep(300);
    ok('校准：role=menu 下拉项被 dialogContext 排除——授权模式菜单「全部允许」不会被误自动点击');

    // 13g. 真实形态内联终端卡片自动放行
    await page('document.getElementById("show-inline").click()');
    await waitFor(async function () { return (await page('window.__inlineAllowed')) === 1; }, 7000, '真实形态内联终端卡片自动允许');
    assert(!(await page('!!document.getElementById("real-inline-card")')), '内联卡片应被点击允许并移除');
    await page('window.__DBFLOW__.setAll(false)');
    ok('校准：真实形态内联终端卡片（无 dialog role、按钮带 Ctrl+Enter 后缀）自动允许');

    // 13h. 本地模式回归：注入运行中切换模式生效且保持；只读不改豆包原生存储
    const storeBefore = await page('JSON.stringify({ mode: localStorage.getItem("mode_select_value"), auth: localStorage.getItem("doubao-authorization-mode"), cloud: localStorage.getItem("client_cloud_config") })');
    const lm = await page('window.__DBFLOW__.diagnose().localMode');
    assert(lm && lm.hasModeButton === true && lm.modeLabel === '本地电脑' && lm.pendingConfirmChats === 1 && lm.modeSelectValue === '7', 'localMode 诊断应反映真实结构: ' + JSON.stringify(lm));
    await page('window.__openModeMenu()');
    assert(await page('(function(){ var it = [].slice.call(document.querySelectorAll(".mock-portal-menu [role=menuitem]")).filter(function(x){ return (x.textContent||"").trim() === "工作 云电脑"; })[0]; if (!it) return false; it.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 })); return true; })()'), '模式菜单应有「工作 云电脑」项');
    assert((await page('window.__mode')) === '云电脑' && (await page('document.querySelector(\'[data-testid="chat_input_action_mode"]\').textContent.trim()')) === '云电脑', '切换模式应生效');
    await sleep(1500);
    assert((await page('window.__mode')) === '云电脑' && (await page('document.querySelector(\'[data-testid="chat_input_action_mode"]\').textContent.trim()')) === '云电脑', '模式切换后应保持（多轮注入 tick 不干扰）');
    const storeAfter = await page('JSON.stringify({ mode: localStorage.getItem("mode_select_value"), auth: localStorage.getItem("doubao-authorization-mode"), cloud: localStorage.getItem("client_cloud_config") })');
    assert(storeAfter === storeBefore, '注入不得改写豆包原生 localStorage: ' + storeAfter + ' vs ' + storeBefore);
    const nativeKeys = await page('JSON.stringify(Object.keys(localStorage).filter(function(k){ return k.indexOf("doubao") === 0 && k.indexOf("dbflow_") !== 0; }).sort())');
    assert(nativeKeys === '["doubao-authorization-mode"]', '除自身 dbflow_* 外不应写入豆包 key: ' + nativeKeys);
    ok('本地模式回归：注入运行中模式切换生效且保持，未改写豆包原生存储（mode_select_value / doubao-authorization-mode / client_cloud_config）');

    // 13i. 修复：真实「新对话」按钮文案带快捷键（新对话 Ctrl Shift K），优先 create_conversation_button
    const newBtnInfo = await page(`(function(){
      var el = document.querySelector('[data-testid="create_conversation_button"] [role="button"]');
      if (!el) return null;
      var r = el.getBoundingClientRect();
      return { text: (el.innerText || '').split(/\\s+/).join(' ').trim(), vis: r.width > 2 && r.height > 2 };
    })()`);
    assert(newBtnInfo && /新对话/.test(newBtnInfo.text) && /Ctrl Shift K/.test(newBtnInfo.text) && newBtnInfo.vis, '模拟页应有带快捷键的真实结构新对话按钮: ' + JSON.stringify(newBtnInfo));
    const beforeChats = await page('window.__newChats');
    const newRes = await page('window.__DBFLOW__.startNewChatWith("真实新对话测试")');
    assert(newRes && newRes.ok === true, 'startNewChatWith 应成功发送: ' + JSON.stringify(newRes));
    assert((await page('window.__newChats')) === beforeChats + 1, '应点击真实结构新对话按钮（create_conversation_button）');
    assert((await page('window.__lastSent')) === '真实新对话测试', '新对话应发送传入内容');
    ok('校准：真实「新对话 Ctrl Shift K」按钮可被识别并点击（优先 create_conversation_button），新对话发送成功');

    // 13j. 热升级：同版本幂等；旧版带 teardown 时就地清理（定时器/监听器/面板）再注入
    const injectSrc = buildInjectScript({ apiBase: 'http://127.0.0.1:' + API_PORT, token: token });
    const sameRes = await page(injectSrc);
    assert(sameRes === 'already-injected', '同版本重复注入应返回 already-injected: ' + JSON.stringify(sameRes));
    assert((await page('document.querySelectorAll("#dbflow-host").length')) === 1, '同版本重复注入不应重复挂载面板');
    await page('window.__DBFLOW__.version = "1.6.9"; true');
    const upRes = await page(injectSrc);
    assert(upRes === 'injected', '页面旧版带 teardown 时应就地清理并重装新版本: ' + JSON.stringify(upRes));
    assert((await page('window.__DBFLOW__.version')) === VERSION, '重装后应为新版本 ' + VERSION);
    assert((await page('document.querySelectorAll("#dbflow-host").length')) === 1, '重装后只应保留 1 个面板宿主');
    assert((await page('window.__DBFLOW__.ping()')) === 'pong', '重装后 API 应正常');
    ok('热注入：同版本幂等不重复挂载；页面旧版带 teardown 时自动清理并就地升级到 v' + VERSION);

    const auditFile = path.join(store.AUDIT_DIR, 'no-disturb.jsonl');
    assert(fs.existsSync(auditFile), '审计日志应存在');
    const lines = fs.readFileSync(auditFile, 'utf8').trim().split('\n').map(function (l) { return JSON.parse(l); });
    assert(lines.some(function (l) { return l.type === 'auto-allow' && l.rule === 'outsideWrite'; }), '应有 outsideWrite 自动放行审计');
    assert(lines.some(function (l) { return l.type === 'auto-allow' && l.rule === 'autoApprove'; }), '应有 autoApprove 自动放行审计');
    assert(lines.some(function (l) { return l.type === 'auto-continue'; }), '应有自动续接审计');
    assert(lines.some(function (l) { return l.type === 'account-switch'; }), '应有账号切换审计');
    assert(lines.some(function (l) { return l.type === 'session-fork'; }), '应有会话分叉审计');
    ok('审计日志：auto-allow / auto-continue / account-switch / session-fork 均已落盘');

    // 13k. 热升级兜底：页面为旧版且没有 teardown → 注入返回 need-reload，守护进程自动刷新页面后注入新版
    await page('window.__DBFLOW__.version = "1.6.2"; delete window.__DBFLOW__.teardown; typeof window.__DBFLOW__.teardown !== "function"');
    assert((await page('typeof window.__DBFLOW__.teardown')) === 'undefined', '测试前置：应移除 teardown');
    const needReloadRes = await page(injectSrc);
    assert(needReloadRes === 'need-reload', '旧版无 teardown 时注入应返回 need-reload: ' + JSON.stringify(needReloadRes));
    let connForPage = null;
    for (const c of daemon.conns.values()) { if (c.injected) { connForPage = c; break; } }
    assert(connForPage, '应能找到已注入的页面连接');
    connForPage.injected = false;
    const logsBeforeReload = logs.length;
    await waitFor(async function () {
      try {
        return await page('!!window.__DBFLOW__ && window.__DBFLOW__.version === "' + VERSION + '" && window.__DBFLOW__.ping() === "pong"');
      } catch (e) { return false; }
    }, 15000, '旧版页面自动刷新并重注入新版');
    assert(logs.slice(logsBeforeReload).some(function (l) { return /旧版脚本|刷新页面/.test(l); }), '守护进程日志应记录旧版刷新: ' + JSON.stringify(logs.slice(logsBeforeReload)));
    assert((await page('document.querySelectorAll("#dbflow-host").length')) === 1, '刷新注入后只应有 1 个面板宿主');
    ok('热升级：页面为旧版且无 teardown 时守护进程自动刷新页面并注入 v' + VERSION);

    /* ---------- 14. 豆包状态检查与自动开启开关 ---------- */
    console.log('\n[14] 豆包状态检查与自动开启');
    let dgRes = await api('POST', '/api/doubao', { autoRestart: true });
    assert(dgRes.ok === true && dgRes.autoRestart === true && dgRes.running === true, '开启开关并检查应返回运行中: ' + JSON.stringify(dgRes));
    const stDg = await api('GET', '/api/state');
    assert(stDg.config.autoRestartDoubao === true && stDg.doubao.autoRestart === true && stDg.doubao.running === true, 'state 应反映开关与进程状态: ' + JSON.stringify(stDg.doubao));
    dgRes = await api('POST', '/api/doubao', { autoRestart: false });
    assert(dgRes.autoRestart === false && dgRes.running === true, '应可关闭开关: ' + JSON.stringify(dgRes));
    ok('豆包状态 API：开关保存/读取 + 立即检查返回进程状态（running=true）');

    // v1.9.1 R2：自愈链路自检（mock 演练，不真杀豆包/不影响运行任务）
    const selfTest = await api('POST', '/api/doubao', { action: 'selftest' });
    assert(selfTest.ok === true && selfTest.launched === 1 && selfTest.audit && selfTest.audit.indexOf('doubao-auto-restart') !== -1, '自愈自检应 mock 触发拉起并写审计: ' + JSON.stringify(selfTest));
    const stAfterSelftest = await api('GET', '/api/state');
    assert(stAfterSelftest.doubao && stAfterSelftest.doubao.running === true, '自检后真实豆包进程不应被影响: ' + JSON.stringify(stAfterSelftest.doubao));
    ok('自愈链路自检：mock 断连可拉起 + 写审计，且不影响真实豆包');

    // 电脑页状态展示 + 立即检查按钮
    await page('window.__DBFLOW__.refresh()');
    await page('window.__DBFLOW__.setTab("computer")');
    await sleep(350);
    const dgText = await page('(function(){var el=document.querySelector("#dbflow-host").shadowRoot.querySelector("[data-act=\\"pc-doubao-auto\\"]");if(!el)return "";var c=el.closest(".dd-card");return c?c.innerText:"";})()');
    assert(/豆包进程/.test(dgText) && /运行中/.test(dgText), '电脑页应显示豆包进程状态: ' + String(dgText).slice(0, 120));
    assert(await page(shadowSel('[data-act="pc-doubao-check"]')), '电脑页应有「立即检查豆包状态」按钮');
    await page('window.__DBFLOW__.clickAct("pc-doubao-check")');
    await sleep(400);
    ok('电脑页：展示豆包进程状态与「立即检查豆包状态」按钮');

    // DoubaoGuard 单测：注入假检测/假查找/假启动，不真正拉起豆包
    const { DoubaoGuard } = require('../src/guard');
    let gNow = 1000000;
    let gEnabled = true;
    let gRunning = false;
    let gFind = { path: 'C:\\Fake\\Doubao.exe', from: 'test' };
    let gLaunchError = '';
    const gLaunches = [];
    const gAudits = [];
    const guard = new DoubaoGuard({
      port: 9333, intervalMs: 1000, downThreshold: 2, cooldownMs: 10000,
      isEnabled: function () { return gEnabled; },
      checkFn: async function () { return gRunning; },
      findFn: async function () { return gFind; },
      launchFn: function (p, a) {
        if (gLaunchError) throw new Error(gLaunchError);
        gLaunches.push({ path: p, args: a });
        return { ok: true, pid: 4321 };
      },
      logger: function () {},
      onAudit: function (e) { gAudits.push(e); },
      now: function () { return gNow; }
    });
    let gs = await guard.tick();
    assert(gs.running === false && gs.downCount === 1 && gLaunches.length === 0, '第 1 次检测到关闭只累计不拉起: ' + JSON.stringify(gs));
    gNow += 1000;
    gs = await guard.tick();
    assert(gs.launchCount === 1 && gLaunches.length === 1 && gLaunches[0].path === 'C:\\Fake\\Doubao.exe' && gLaunches[0].args[0] === '--remote-debugging-port=9333', '连续 2 次关闭应自动拉起并带调试端口: ' + JSON.stringify(gLaunches));
    assert(gAudits.some(function (e) { return e.type === 'doubao-auto-restart' && e.port === 9333; }), '应写入 doubao-auto-restart 审计');
    ok('豆包守护：连续检测到关闭 → 以 --remote-debugging-port 自动拉起并写审计');

    gNow += 500;
    gs = await guard.tick();
    assert(gs.downCount === 2, '未到检测间隔不应重复检测: ' + JSON.stringify(gs));
    gNow += 500;
    gs = await guard.tick();
    assert(gLaunches.length === 1 && gs.downCount === 3, '冷却期内不应重复拉起: ' + JSON.stringify(gs));
    gRunning = true;
    gNow += 10000;
    gs = await guard.tick();
    assert(gs.running === true && gs.downCount === 0 && gs.launchCount === 1 && gs.lastUpAt === gNow, '豆包恢复运行后应清零并记录 lastUpAt: ' + JSON.stringify(gs));
    ok('豆包守护：检测间隔节流 / 冷却期内不重复拉起 / 运行恢复后状态复位');

    // 开关关闭：即使关闭也不拉起
    gRunning = false; gEnabled = false; gNow += 20000;
    gs = await guard.tick(); gNow += 1000; gs = await guard.tick();
    assert(gs.running === false && gs.downCount === 2 && gLaunches.length === 1 && gs.autoRestart === false, '开关关闭时不应拉起豆包: ' + JSON.stringify(gs));
    // 找不到客户端路径 → 记录失败，不调用 launchFn
    gEnabled = true; gFind = null; gNow += 20000;
    gs = await guard.tick();
    assert(gs.lastLaunchOk === false && /未找到豆包客户端/.test(gs.lastError) && gLaunches.length === 1, '找不到客户端路径应记录失败: ' + JSON.stringify(gs));
    assert(gAudits.some(function (e) { return e.type === 'doubao-auto-restart-failed' && e.reason === 'app-not-found'; }), '找不到路径应写失败审计');
    // 启动抛错 → 记录失败不崩溃
    gFind = { path: 'C:\\Fake\\Doubao.exe' }; gLaunchError = 'boom'; gNow += 20000;
    gs = await guard.tick();
    assert(gs.lastLaunchOk === false && /boom/.test(gs.lastError) && gs.launchCount === 1, '启动异常应被捕获并记录: ' + JSON.stringify(gs));
    assert(gAudits.some(function (e) { return e.type === 'doubao-auto-restart-failed' && e.reason === 'launch-error'; }), '启动异常应写失败审计');
    ok('豆包守护：开关关闭不拉起 / 找不到路径与启动异常均记录失败并可恢复');

    // 默认检测路径（不注入 checkFn）：调试端口可达即判定运行中，不依赖 tasklist/子进程
    {
      const httpMod = require('http');
      const probeSrv = httpMod.createServer(function (req, res) {
        if (req.url === '/json/version') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"Browser":"Mock/1.0"}'); return; }
        res.writeHead(404); res.end();
      });
      await new Promise(function (resolve) { probeSrv.listen(0, '127.0.0.1', resolve); });
      const probePort = probeSrv.address().port;
      try {
        const realGuard = new DoubaoGuard({ port: probePort, intervalMs: 5000, downThreshold: 2 });
        const rgs = await realGuard.tick(true);
        assert(rgs.running === true && rgs.downCount === 0 && rgs.lastError === '', '调试端口可达时默认检测应判定运行中: ' + JSON.stringify(rgs));
        ok('豆包守护：默认检测优先探测调试端口（tasklist 不可用也不误判）');
      } finally {
        await new Promise(function (resolve) { probeSrv.close(resolve); });
      }
    }

    /* ---------- 15. 后台（非前台/被遮挡/最小化）自动授权与自动续接 ---------- */
    console.log('\n[15] 豆包页面在后台（非前台）也能自动授权与自动续接');
    let bgTab = null;
    const bgAuditFile = path.join(store.AUDIT_DIR, 'no-disturb.jsonl');
    // 13 组把页面切到了真实 DOM 模拟页，这里切回基础模拟页（有 #trigger / #interrupt-btn 触发器）
    await page('location.href = "/mock-doubao.html"; true').catch(function () {});
    await waitFor(async function () {
      try { return (await page('location.pathname')) === '/mock-doubao.html'; } catch (e) { return false; }
    }, 8000, '切回基础模拟页');
    await waitInjected();
    try {
      bgTab = await (await fetch('http://127.0.0.1:' + PORT + '/json/new?url=about:blank', { method: 'PUT' })).json();
      await sleep(200);
      await fetch('http://127.0.0.1:' + PORT + '/json/activate/' + bgTab.id);
      await waitFor(async function () { return (await page('document.visibilityState')) === 'hidden'; }, 4000, '模拟豆包页进入后台');

      // 15a. 后台页面授权弹窗：CDP 坐标点击在隐藏页可能被丢，应优先 DOM 直点成功
      await page('window.__DBFLOW__.setAll(true)');
      const allowBefore = await page('window.__allowed');
      await page('document.getElementById("trigger").click(); true');
      await waitFor(async function () { return (await page('window.__allowed')) === allowBefore + 1; }, 12000, '后台页面授权弹窗自动放行');
      assert(!(await page('!!document.querySelector(".mock-dialog")')), '后台页面授权弹窗应被点击允许并移除');
      function lastAudit(type) {
        const ls = fs.readFileSync(bgAuditFile, 'utf8').trim().split('\n').map(function (l) { return JSON.parse(l); });
        for (let i = ls.length - 1; i >= 0; i--) if (ls[i].type === type) return ls[i];
        return null;
      }
      let bgAllowLog = null;
      await waitFor(async function () {
        bgAllowLog = lastAudit('auto-allow');
        return !!(bgAllowLog && bgAllowLog.background === true && bgAllowLog.method === 'dom');
      }, 10000, '后台自动放行审计落盘（background/dom）');
      ok('后台页面（visibilityState=hidden）：授权弹窗自动放行（DOM 直点，不依赖前台焦点）');

      // 15b. 后台页面任务中断：「继续生成」也应自动续接
      await api('POST', '/api/enhance', { patch: { autoContinue: true } });
      const contBefore = await page('window.__continued');
      await page('document.getElementById("interrupt-btn").click(); true');
      await waitFor(async function () { return (await page('window.__continued')) === contBefore + 1; }, 22000, '后台页面自动续接');
      assert(!(await page('window.__interrupted')), '后台自动续接后中断条应消失');
      let bgContLog = null;
      await waitFor(async function () {
        bgContLog = lastAudit('auto-continue');
        return !!(bgContLog && bgContLog.background === true && bgContLog.method === 'dom');
      }, 4000, '后台自动续接审计落盘（background/dom）');
      ok('后台页面（visibilityState=hidden）：任务中断「继续生成」自动续接（DOM 直点）');
    } finally {
      if (bgTab) { try { await fetch('http://127.0.0.1:' + PORT + '/json/close/' + bgTab.id); } catch (e) { /* ignore */ } }
      try { await fetch('http://127.0.0.1:' + PORT + '/json/activate/' + target.id); } catch (e) { /* ignore */ }
      await sleep(350);
      try { await page('window.__DBFLOW__.setAll(false)'); } catch (e) { /* ignore */ }
      try { await api('POST', '/api/enhance', { patch: { autoContinue: false } }); } catch (e) { /* ignore */ }
    }

    /* ---------- 16. 安全与健壮性回归（v1.7.5） ---------- */
    console.log('\n[16] 安全与健壮性回归');

    // 16a. CORS 白名单 + 错误令牌 401
    const corsBad = await fetch('http://127.0.0.1:' + API_PORT + '/api/state', {
      headers: { Origin: 'https://evil.example', 'X-DD-Token': token }
    });
    assert(corsBad.status === 200 && !corsBad.headers.get('access-control-allow-origin'), '非白名单来源不应回显 CORS 头: ' + corsBad.headers.get('access-control-allow-origin'));
    const allowedOrigin = 'http://127.0.0.1:' + PAGE_PORT;
    const corsOk = await fetch('http://127.0.0.1:' + API_PORT + '/api/state', {
      headers: { Origin: allowedOrigin, 'X-DD-Token': token }
    });
    assert(corsOk.status === 200 && corsOk.headers.get('access-control-allow-origin') === allowedOrigin, '本地调试来源应回显 CORS 头: ' + corsOk.headers.get('access-control-allow-origin'));
    const preflight = await fetch('http://127.0.0.1:' + API_PORT + '/api/state', {
      method: 'OPTIONS',
      headers: { Origin: allowedOrigin, 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'X-DD-Token' }
    });
    assert(preflight.status === 204 && preflight.headers.get('access-control-allow-origin') === allowedOrigin, '允许来源的 OPTIONS 预检应通过');
    const wrongTok = await fetch('http://127.0.0.1:' + API_PORT + '/api/state', { headers: { 'X-DD-Token': 'wrong-token' } });
    assert(wrongTok.status === 401, '错误令牌应返回 401: ' + wrongTok.status);
    ok('API 安全：CORS 仅放行本地/豆包来源，错误令牌返回 401（常量时间比较）');

    // 16b. 自动化导入校验：事件/星期/月份字段中的 HTML 与非法 id 一律拒绝
    const badImport = await api('POST', '/api/automations', { action: 'import', payload: { format: 'dbflow-automation/v1', tasks: [
      { id: 'xss-1', name: '事件XSS', trigger: { type: 'event', event: '"><img src=x onerror="window.__ddXss=1">' }, steps: [{ type: 'notify', text: 'x' }] },
      { id: 'xss-2', name: '每周XSS', trigger: { type: 'weekly', days: ['"><img src=x onerror="window.__ddXss=2">'], time: '09:00' }, steps: [{ type: 'notify', text: 'x' }] },
      { id: 'xss-3', name: '每月XSS', trigger: { type: 'monthly', day: '<img src=x onerror=window.__ddXss=3>', time: '09:00' }, steps: [{ type: 'notify', text: 'x' }] },
      { id: '../evil', name: '穿越ID', trigger: { type: 'manual' }, steps: [{ type: 'notify', text: 'x' }] },
      { id: 'ok-trigger', name: '合法事件', trigger: { type: 'event', event: 'panel-open' }, steps: [{ type: 'notify', text: 'x' }] }
    ] } });
    assert(badImport.report.added.length === 1 && badImport.report.added[0] === 'ok-trigger' && badImport.report.skipped.length === 4, '恶意任务应全部被拒绝、合法任务保留: ' + JSON.stringify(badImport.report));
    assert(!JSON.stringify(store.load().automations).includes('onerror'), '存储中不应出现恶意 HTML 内容');
    ok('自动化导入校验：事件/星期/月份字段非法与非法 id 均被拒绝（XSS 输入校验）');

    // 16c. 渲染兜底：即使旧数据绕过校验直接进库，triggerSummary 也必须转义后再拼 HTML
    store.update(function (db) {
      db.automations.push({
        id: 'legacy-xss', name: '旧数据XSS', desc: '', enabled: false,
        trigger: { type: 'event', event: '"><img id="ddXssImg" src=x onerror="window.__ddXss=1">' },
        steps: [{ type: 'notify', text: 'x' }],
        createdAt: new Date().toISOString(), lastRunAt: 0, lastResult: '', nextRunAt: 0, logs: []
      });
    });
    await page('window.__DBFLOW__.openPanel(); window.__DBFLOW__.refresh(); true');
    await page('window.__DBFLOW__.setTab("automations"); true');
    await sleep(450);
    const xssRaw = await page(`JSON.stringify({
      xss: typeof window.__ddXss,
      img: document.querySelector("#dbflow-host").shadowRoot.querySelectorAll("img").length,
      text: (function(){ var items=document.querySelector("#dbflow-host").shadowRoot.querySelectorAll(".dd-item-sub"); for (var i=0;i<items.length;i++) if ((items[i].textContent||"").indexOf("onerror")!==-1) return items[i].textContent; return ""; })()
    })`);
    const xssCheck = JSON.parse(xssRaw);
    assert(xssCheck.xss === 'undefined' && xssCheck.img === 0 && xssCheck.text.indexOf('<img') !== -1, '旧数据恶意 trigger 应被转义为纯文本且不执行脚本: ' + xssRaw);
    store.update(function (db) { db.automations = db.automations.filter(function (t) { return t.id !== 'legacy-xss'; }); });
    ok('自动化渲染：旧数据中的恶意 trigger 被转义显示，页面不执行脚本、不插入 img');

    // 16d. 发现任务：拒绝非本机 http，超大响应跳过
    let discoverRejected = false;
    try { await api('POST', '/api/automations', { action: 'discover', repo: 'http://example.com/repo' }); } catch (e) { discoverRejected = /https/.test(e.message); }
    assert(discoverRejected, '非本机 http 仓库地址应被拒绝');
    const discBig = await api('POST', '/api/automations', { action: 'discover', repo: REPO_URL + '/big' });
    assert(discBig.found === 0, '超过 1MB 的任务文件应被跳过: ' + discBig.found);
    ok('发现任务：非本机 http 拒绝，超大响应（>1MB）跳过，请求含超时');

    // 16e. ZIP 条目名防御路径穿越
    const { makeZip } = require('../src/zip');
    let zipRejected = 0;
    ['../evil.json', '/abs.json', 'a/../../b.json', 'C:evil.json', 'tasks\\evil.json'].forEach(function (badName) {
      try { makeZip([{ name: badName, data: 'x' }]); } catch (e) { zipRejected++; }
    });
    assert(zipRejected === 5, 'ZIP 打包应拒绝路径穿越/绝对路径/盘符/反斜杠条目名: ' + zipRejected);
    ok('ZIP 导出：拒绝 ../、绝对路径、盘符与反斜杠条目名');

    // 16f. 豆包守护默认启动器：spawn error 被监听，路径不存在时记录失败而不崩溃
    {
      const realG = new DoubaoGuard({
        port: 9222, intervalMs: 5000, downThreshold: 1, cooldownMs: 0,
        isEnabled: function () { return true; },
        checkFn: async function () { return false; },
        findFn: async function () { return { path: 'C:\\__nope__\\Doubao.exe', from: 'test' }; },
        logger: function () {}
      });
      const r1 = await realG.tick(true);
      assert(r1.lastLaunchOk === false && /自动开启豆包失败/.test(r1.lastError) && realG.launching === false, '默认启动器遇到不存在的路径应记录失败而不是崩溃: ' + JSON.stringify(r1));
      ok('豆包守护：默认启动器监听 spawn error，路径不存在时记录 lastError 且进程不崩溃');
    }

    /* ---------- 17. v1.8 看得见的控制台：首页 / 审计 / 黑名单 / UAC / 校准 / 更新 ---------- */
    console.log('\n[17] v1.8 控制台：审计 / 黑名单 / UAC / 校准 / 更新');
    const auditFileV18 = path.join(store.AUDIT_DIR, 'no-disturb.jsonl');

    // 17a. 首页状态台 6 卡数据与 API 一致（v1.9.1 R1 加豆包健康卡；v1.9.5 加账号健康卡）
    await page('window.__DBFLOW__.openPanel(); true');
    await page('window.__DBFLOW__.setTab("home")');
    await waitFor(async function () {
      return await page('document.querySelector("#dbflow-host").shadowRoot.querySelectorAll(".dd-scard").length') === 6;
    }, 5000, '首页状态台渲染');
    const stHome = await api('GET', '/api/state');
    assert(stHome.audit && stHome.audit.today && Array.isArray(stHome.audit.recent), 'state 应包含 audit.today / audit.recent 汇总');
    assert(stHome.doubao && 'running' in stHome.doubao, 'state 应包含 doubao 健康状态');
    const homeCards = JSON.parse(await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;function t(k){var e=sr.querySelector("[data-k=\\""+k+"\\"]");return e?e.textContent:"";}return JSON.stringify({state:t("auto-state"),today:t("auto-today"),manual:t("manual-count"),count:t("auto-count"),doubao:t("doubao-state"),pills:sr.querySelectorAll(".dd-head .dd-pill").length});})()'));
    assert(/待命|Standby/.test(homeCards.state), '空闲时自动授权状态应为待命: ' + homeCards.state);
    assert(homeCards.today.indexOf(String(stHome.usage.autoAllows)) !== -1, '首页今日放行数应与 API 一致: ' + homeCards.today + ' vs ' + stHome.usage.autoAllows);
    assert(homeCards.manual.indexOf('0') !== -1, '无 UAC 时人工待确认应为 0 项: ' + homeCards.manual);
    const enabledAuto = (stHome.automations || []).filter(function (t) { return t.enabled; }).length;
    assert(homeCards.count.indexOf(enabledAuto + '/' + (stHome.automations || []).length) !== -1, '首页自动化启用数应与 API 一致: ' + homeCards.count + ' vs ' + enabledAuto + '/' + (stHome.automations || []).length);
    assert(/运行中|未运行|未知|Running|Offline|Unknown/.test(homeCards.doubao), '首页豆包健康卡应显示在线状态: ' + homeCards.doubao);
    assert(homeCards.pills >= 3, '头部应有守护/豆包/任务状态胶囊: ' + homeCards.pills);
    ok('首页状态台：自动授权 / 人工待确认 / 今日防护 / 自动化 / 豆包健康 5 卡与 /api/state 一致');

    // 17b. 审计中心：读取 / 筛选 / 字段展示
    await page('window.__DBFLOW__.setTab("audit")');
    await waitFor(async function () {
      return await page('document.querySelector("#dbflow-host").shadowRoot.querySelectorAll(".dd-audit-item").length') > 0;
    }, 6000, '审计中心加载列表');
    const auditInfo = JSON.parse(await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;var items=sr.querySelectorAll(".dd-audit-item");var txt=(items[0]||{}).textContent||"";var all="";for(var i=0;i<items.length;i++){all+=items[i].textContent+"|";}return JSON.stringify({count:items.length,hasRule:all.indexOf("命中规则=")!==-1||all.indexOf("Rule=")!==-1,hasLabel:all.indexOf("按钮「")!==-1||all.indexOf("Button=")!==-1,hasMethod:all.indexOf("点击方式=")!==-1||all.indexOf("Method=")!==-1,chips:sr.querySelectorAll("[data-act=\\"audit-filter\\"]").length,exportBtn:!!sr.querySelector("[data-act=\\"audit-export\\"]")});})()'));
    assert(auditInfo.count > 0 && auditInfo.hasRule && auditInfo.hasMethod && auditInfo.chips === 15 && auditInfo.exportBtn, '审计列表应展示中文规则/按钮文案/点击方式并含筛选（v1.9.5 起 15 项，含队列切换/登录失效）与导出: ' + JSON.stringify(auditInfo));
    await page('(function(){var c=document.querySelector("#dbflow-host").shadowRoot.querySelector("[data-act=\\"audit-filter\\"][data-type=\\"auto-allow\\"]"); c.click(); return true;})()');
    await waitFor(async function () {
      return await page('(function(){var items=document.querySelector("#dbflow-host").shadowRoot.querySelectorAll(".dd-audit-item");if(!items.length)return false;for(var i=0;i<items.length;i++){if(items[i].getAttribute("data-audit-type")!=="auto-allow")return false;}return true;})()');
    }, 6000, '审计筛选 auto-allow');
    const apiAudit = await api('GET', '/api/audit?limit=200&type=auto-allow');
    assert(apiAudit.items.length > 0 && apiAudit.items.every(function (e) { return e.type === 'auto-allow'; }), 'API /api/audit?type=auto-allow 应只返回 auto-allow 事件');
    const shownAudit = await page('document.querySelector("#dbflow-host").shadowRoot.querySelectorAll(".dd-audit-item").length');
    assert(shownAudit === apiAudit.items.length, '筛选后列表数量应与 API 一致: ' + shownAudit + ' vs ' + apiAudit.items.length);
    await page('(function(){var c=document.querySelector("#dbflow-host").shadowRoot.querySelector("[data-act=\\"audit-filter\\"][data-type=\\"\\"]"); c.click(); return true;})()');
    await sleep(700);
    ok('审计中心：读取尾部事件并按类型筛选，展示规则/label/method，数量与 /api/audit 一致');

    // 17c. 放行黑名单：命中关键词时绝不自动允许；移除后恢复
    await page('window.__DBFLOW__.setAll(true); true');
    await page('(function(){window.__payAllowed = 0; var dlg=document.createElement("div"); dlg.id="mock-pay-dlg"; dlg.className="mock-dialog pay-dialog"; dlg.setAttribute("role","dialog"); dlg.innerHTML="<div>豆包请求支付授权</div><div>是否允许本次支付操作？</div><div><button id=\\"pay-allow\\">允许</button></div>"; document.body.appendChild(dlg); dlg.querySelector("#pay-allow").addEventListener("click", function(){ window.__payAllowed++; dlg.remove(); }); return true;})()');
    await waitFor(async function () { return (await page('window.__payAllowed')) === 1; }, 6000, '未加黑名单时支付弹窗应自动允许');
    ok('黑名单前置：未加黑名单时含「支付」关键词的授权弹窗会被自动允许');
    const blkAdded = await page('window.__DBFLOW__.addBlock("支付")');
    assert(Array.isArray(blkAdded) && blkAdded.indexOf('支付') !== -1, 'addBlock 应写入黑名单: ' + JSON.stringify(blkAdded));
    await page('window.__DBFLOW__.setTab("enhance")');
    await sleep(450);
    const blkUi = JSON.parse(await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;var card=sr.querySelector("[data-el=\\"blocklist\\"]");var stored=JSON.parse(localStorage.getItem("dbflow_block_v1")||"[]");return JSON.stringify({hasCard:!!card,text:card?card.textContent:"",stored:stored});})()'));
    assert(blkUi.hasCard && blkUi.text.indexOf('支付') !== -1 && blkUi.stored.indexOf('支付') !== -1, '授权页应显示黑名单关键词并持久化: ' + JSON.stringify(blkUi));
    await page('(function(){window.__payAllowed2 = 0; var dlg=document.createElement("div"); dlg.id="mock-pay-dlg2"; dlg.className="mock-dialog pay-dialog"; dlg.setAttribute("role","dialog"); dlg.innerHTML="<div>豆包请求支付授权</div><div>是否允许本次支付操作？</div><div><button id=\\"pay-allow2\\">允许</button></div>"; document.body.appendChild(dlg); dlg.querySelector("#pay-allow2").addEventListener("click", function(){ window.__payAllowed2++; dlg.remove(); }); return true;})()');
    await sleep(1600);
    assert((await page('window.__payAllowed2')) === 0 && await page('!!document.getElementById("mock-pay-dlg2")'), '黑名单命中的弹窗不应被自动允许');
    assert((await page('window.__DBFLOW__.findAllowCandidate()')) === null, 'findAllowCandidate 应排除黑名单弹窗');
    assert((await page('window.__DBFLOW__.probeAuthDialog()')) === null, 'probeAuthDialog 应同步排除黑名单弹窗');
    ok('放行黑名单：关键词命中时 findAllowCandidate / probeAuthDialog 均排除，弹窗保持等待人工确认');
    assert(await page('window.__DBFLOW__.clickAct("block-del")'), '应能点击移除黑名单按钮');
    await sleep(350);
    assert((await page('window.__DBFLOW__.getBlock()')).length === 0, '黑名单应已移除并持久化');
    await waitFor(async function () { return (await page('window.__payAllowed2')) === 1; }, 6000, '移除黑名单后恢复自动允许');
    await page('(function(){var d=document.getElementById("mock-pay-dlg2"); if(d) d.remove(); return true;})()');
    await page('window.__DBFLOW__.setAll(false); true');
    ok('移除黑名单后恢复自动放行（黑名单与候选/探测同步生效）');

    // 17d. UAC 检测：模拟 consent.exe → uac-pending + 暂停/取消关机倒计时 + 首页/徽标提示
    await api('POST', '/api/power', { shutdownAfterTasks: false, shutdownAfterPageTasks: false, shutdownWhenIdleMinutes: 0, scheduleAt: '', dailyTime: '', waitForIdle: true, shutdownDelaySec: 120 });
    const pwU = await api('POST', '/api/power', { action: 'shutdown-now', delaySec: 120 });
    assert(pwU.shutdown.scheduled === true, '前置：应已进入关机倒计时');
    mockConsent = true;
    const uacRes = await api('POST', '/api/uac', { action: 'check' });
    assert(uacRes.ok === true && uacRes.pending === true && uacRes.since > 0, 'UAC 检查应返回 pending=true: ' + JSON.stringify(uacRes));
    let stU = await api('GET', '/api/state');
    assert(stU.uac && stU.uac.pending === true && stU.manualPending && stU.manualPending.uac === true, 'state.uac / manualPending 应反映待人工确认');
    assert(stU.power.shutdown.scheduled === false, 'UAC 待确认期间应取消已安排的关机倒计时');
    assert(fs.readFileSync(auditFileV18, 'utf8').indexOf('"type":"uac-pending"') !== -1, '应写入 uac-pending 审计');
    // UAC 待人工确认期间：页面授权弹窗照常自动放行（UAC 是系统级弹窗、与豆包页面授权无关，不阻断自动授权）
    await page('window.__DBFLOW__.setAll(true); true');
    const allowBeforeU = await page('window.__allowed');
    await page('document.getElementById("trigger").click(); true');
    await waitFor(async function () { return (await page('window.__allowed')) === allowBeforeU + 1 && !(await page('!!document.querySelector(".mock-dialog")')); }, 9000, 'UAC 待确认期间页面授权弹窗仍应自动放行');
    assert((await api('GET', '/api/state')).uac.pending === true, '自动放行后 UAC 待确认状态应保持（仅提示）');
    await page('window.__DBFLOW__.setAll(false); true');
    await api('POST', '/api/power', { shutdownAfterTasks: true, powerAction: 'shutdown', shutdownDelaySec: 120 });
    const runU = await api('POST', '/api/automations', { action: 'run', id: taskId });
    assert(runU.ok === true, 'UAC 待确认期间自动化任务仍可手动运行: ' + runU.summary);
    stU = await api('GET', '/api/state');
    assert(stU.power.shutdown.scheduled === false, 'UAC 待确认期间不应安排自动关机倒计时: ' + JSON.stringify(stU.power.shutdown));
    await api('POST', '/api/power', { shutdownAfterTasks: false });
    await page('window.__DBFLOW__.setTab("home")');
    await page('window.__DBFLOW__.refresh()');
    await waitFor(async function () {
      return await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;var a=sr.querySelector(".dd-alert");return !!(a&&a.classList.contains("show")&&a.classList.contains("warn")&&a.textContent.indexOf("UAC")!==-1);})()');
    }, 6000, 'UAC 顶部提示条');
    const uacUi = JSON.parse(await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;var fab=sr.querySelector(".dd-fab");var mc=sr.querySelector("[data-k=\\"manual-count\\"]");var badge=sr.querySelector(".dd-fab-badge");return JSON.stringify({manual:mc?mc.textContent:"",fabWarn:fab.classList.contains("warn"),badge:badge?getComputedStyle(badge).display:"none",pillUac:(function(){var ps=sr.querySelectorAll(".dd-head .dd-pill");for(var i=0;i<ps.length;i++){if(ps[i].textContent.indexOf("UAC")!==-1)return true;}return false;})()});})()'));
    assert(uacUi.manual.indexOf('UAC') !== -1 && uacUi.fabWarn && uacUi.badge !== 'none' && uacUi.pillUac, '首页人工待确认、头部胶囊与悬浮球徽标应提示 UAC: ' + JSON.stringify(uacUi));
    ok('UAC 检测：模拟 consent.exe → uac-pending 审计 + 取消/暂停关机倒计时 + 自动放行不中断 + 首页/胶囊/徽标提示');
    // 检测命令暂不可用（返回 null）时应沿用上次结果，不误清除待确认状态
    mockConsent = null;
    const uacDegraded = await api('POST', '/api/uac', { action: 'check' });
    assert(uacDegraded.pending === true && /暂按上次检测结果/.test(String(uacDegraded.lastError || '')), '检测不可用时应保留 pending 并提示暂按上次结果: ' + JSON.stringify(uacDegraded));
    ok('UAC 检测降级：检测命令不可用时保留待确认状态并标记 lastError，不误判为已解除');
    mockConsent = false;
    const uacGone = await api('POST', '/api/uac', { action: 'check' });
    assert(uacGone.pending === false, 'UAC 消失后 pending 应为 false');
    assert(fs.readFileSync(auditFileV18, 'utf8').indexOf('"type":"uac-cleared"') !== -1, '应写入 uac-cleared 审计');
    await page('window.__DBFLOW__.refresh()');
    await waitFor(async function () {
      // v1.9.7 起：UAC 提示消失后若存在未读通知，提示条会切换为未读通知提醒（非 UAC）
      return await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;var a=sr.querySelector(".dd-alert");return !a || !a.classList.contains("show") || a.textContent.indexOf("UAC")===-1;})()');
    }, 6000, 'UAC 提示消失');
    ok('UAC 解除：写入 uac-cleared 审计，提示条与徽标恢复正常');

    // 17e. v1.8.2：紧急暂停功能已移除（统一由增强总开关 + 任务/项目运行自动开启控制）
    const stNoPause = await api('GET', '/api/state');
    assert(stNoPause.runtime && !('paused' in stNoPause.runtime), 'state.runtime 不应再包含 paused 字段: ' + JSON.stringify(stNoPause.runtime));
    let pauseGone = false;
    try { await api('POST', '/api/emergency-pause', { paused: true }); } catch (e) { pauseGone = !!(e && e.status >= 400); }
    assert(pauseGone, 'POST /api/emergency-pause 应已移除（返回 4xx）');
    await page('window.__DBFLOW__.setTab("home")');
    await page('window.__DBFLOW__.refresh()');
    await sleep(600);
    const noEmg = JSON.parse(await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;var st=window.__DBFLOW__.getState();return JSON.stringify({btns:sr.querySelectorAll("[data-act=\\"emg-toggle\\"]").length, head:sr.querySelector(".dd-head").textContent, hasPaused:("paused" in st)});})()'));
    assert(noEmg.btns === 0 && noEmg.head.indexOf('⏸') === -1 && noEmg.head.indexOf('▶') === -1 && noEmg.hasPaused === false, '面板不应再有紧急暂停按钮/状态: ' + JSON.stringify(noEmg));
    ok('v1.8.2：紧急暂停已移除（无按钮 / 无 paused 字段 / 接口 4xx），统一由增强总开关与运行自动开启控制');

    // 17f. 校准中心：选择器登记表逐项命中 + /api/calibrate 汇总 + 改版标红
    const calDirect = await page('window.__DBFLOW__.calibrate()');
    assert(calDirect && Array.isArray(calDirect.items) && calDirect.items.length === 12 && calDirect.total === 12, '页面 calibrate() 应返回 12 项选择器检查');
    const calComposer = calDirect.items.find(function (x) { return x.key === 'composer'; });
    assert(calComposer && calComposer.ok === true && calComposer.state === 'hit' && /textarea/.test(calComposer.sample), '模拟页输入框应命中并返回样本节点: ' + JSON.stringify(calComposer));
    const calApi = await api('GET', '/api/calibrate');
    assert(calApi.ok === true && calApi.pages.length >= 1 && calApi.pages[0].items.length === 12 && calApi.pages[0].total === 12 && calApi.pages[0].okCount === calDirect.okCount, '守护进程 /api/calibrate 应汇总页面校准结果');
    await page('window.__DBFLOW__.setTab("calibrate")');
    await waitFor(async function () {
      return await page('document.querySelector("#dbflow-host").shadowRoot.querySelectorAll(".dd-cal-item").length') >= 12;
    }, 6000, '校准中心渲染');
    const calUi = JSON.parse(await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;var hit=sr.querySelector(".dd-cal-item[data-cal-key=\\"composer\\"]");return JSON.stringify({hit:hit?hit.getAttribute("data-cal-state"):"",copy:!!sr.querySelector("[data-act=\\"cal-copy\\"]"),reload:!!sr.querySelector("[data-act=\\"cal-reload\\"]")});})()'));
    assert(calUi.hit === 'hit' && calUi.copy && calUi.reload, '校准页应显示命中状态与诊断按钮: ' + JSON.stringify(calUi));
    await page('(function(){var cs=document.querySelectorAll("textarea"); for(var i=0;i<cs.length;i++){cs[i].style.display="none";} return true;})()');
    const calHidden = await page('window.__DBFLOW__.calibrate()');
    const comp2 = calHidden.items.find(function (x) { return x.key === 'composer'; });
    assert(comp2 && comp2.state === 'miss' && comp2.ok === false, '模拟 DOM 改版（输入框消失）时校准项应标红 miss: ' + JSON.stringify(comp2));
    await page('(function(){var cs=document.querySelectorAll("textarea"); for(var i=0;i<cs.length;i++){cs[i].style.display="";} return true;})()');
    ok('校准中心：12 项选择器逐项命中/样本节点，模拟改版标红 miss，/api/calibrate 汇总一致');

    // 17g. 更新下载校验 + 暂存升级（本地 mock 更新源；含 SHA 错误与 ZIP 穿越负例）
    const zipMod = require('../src/zip');
    const nodeCrypto = require('crypto');
    const pkgFiles = [
      { name: 'Start-DBFlow.cmd', data: '@echo off\r\necho mock 99.0.0\r\n' },
      { name: 'README.txt', data: 'mock update package for tests\n' }
    ];
    const goodZip = zipMod.makeZip(pkgFiles, { deflate: true });
    const goodSha = nodeCrypto.createHash('sha256').update(goodZip).digest('hex');
    mockPkgBuf = goodZip;
    mockUpdateDownloadUrl = 'http://127.0.0.1:' + UPDATE_PORT + '/download.zip';
    mockUpdateSha = 'abc123'; mockUpdateSize = goodZip.length;
    let updErr1 = null;
    try { await api('POST', '/api/update', { action: 'download' }); } catch (e) { updErr1 = e; }
    assert(updErr1 && updErr1.status === 400 && /sha256/i.test(updErr1.message), '清单 sha256 格式非法应拒绝下载: ' + (updErr1 && updErr1.message));
    mockUpdateSha = '0'.repeat(64);
    let updErr2 = null;
    try { await api('POST', '/api/update', { action: 'download' }); } catch (e) { updErr2 = e; }
    assert(updErr2 && updErr2.status === 400 && /SHA-256 校验失败/.test(updErr2.message), '下载内容 SHA-256 不匹配应拒绝: ' + (updErr2 && updErr2.message));
    mockUpdateSha = goodSha; mockUpdateSize = 0;
    let updErr3 = null;
    try { await api('POST', '/api/update', { action: 'download' }); } catch (e) { updErr3 = e; }
    assert(updErr3 && updErr3.status === 400, '清单包大小非法应拒绝: ' + (updErr3 && updErr3.message));
    mockUpdateSize = goodZip.length;
    const dl = await api('POST', '/api/update', { action: 'download' });
    assert(dl.ok === true && dl.verified === true && dl.version === '99.0.0' && dl.sha256 === goodSha && dl.size === goodZip.length, '下载应校验通过并返回元数据: ' + JSON.stringify({ ok: dl.ok, verified: dl.verified, version: dl.version, size: dl.size }));
    const upDir = path.join(store.HOME, 'updates');
    assert(fs.existsSync(path.join(upDir, 'last-update.json')) && fs.existsSync(path.join(upDir, dl.file)), '更新包与 last-update.json 应写入数据目录 updates/');
    ok('更新下载校验：拒绝非法 sha / 大小非法 / SHA-256 不匹配，正例下载并校验通过写入 updates/');

    // 负例：ZIP 路径穿越条目（手写 stored ZIP，sha 与清单一致也不能逃逸）
    function rawStoredZip(entries) {
      const parts = []; const central = []; let offset = 0;
      entries.forEach(function (e) {
        const name = Buffer.from(e.name, 'utf8'); const data = Buffer.from(e.data || 'x', 'utf8');
        const crc = zipMod.crc32(data);
        const lh = Buffer.alloc(30);
        lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt32LE(crc, 14);
        lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(name.length, 26);
        parts.push(lh, name, data);
        const ch = Buffer.alloc(46);
        ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt32LE(crc, 16);
        ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(offset, 42);
        central.push(ch, name);
        offset += lh.length + name.length + data.length;
      });
      const cbuf = Buffer.concat(central);
      const eocd = Buffer.alloc(22);
      eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10);
      eocd.writeUInt32LE(cbuf.length, 12); eocd.writeUInt32LE(offset, 16);
      return Buffer.concat([Buffer.concat(parts), cbuf, eocd]);
    }
    const badZip = rawStoredZip([{ name: '../evil.txt', data: 'pwn' }]);
    mockPkgBuf = badZip;
    mockUpdateSha = nodeCrypto.createHash('sha256').update(badZip).digest('hex');
    mockUpdateSize = badZip.length;
    const dlBad = await api('POST', '/api/update', { action: 'download' });
    assert(dlBad.ok === true && dlBad.sha256 === mockUpdateSha, '恶意包（SHA 与清单一致）可被下载校验');
    let stageBad = null;
    try { await api('POST', '/api/update', { action: 'stage' }); } catch (e) { stageBad = e; }
    assert(stageBad && stageBad.status === 400 && /不合法|路径/.test(stageBad.message), '含 ../ 路径穿越条目的 ZIP 暂存解压应被拒绝: ' + (stageBad && stageBad.message));
    assert(!fs.existsSync(path.join(store.HOME, 'evil.txt')) && !fs.existsSync(path.join(upDir, 'evil.txt')), '恶意条目不得被写到目标目录之外');
    ok('更新暂存：拒绝含 ../ 路径穿越条目的 ZIP（即使 SHA 与清单一致），不写出目录之外');

    // 恢复合法包 → 下载 → 暂存解压（不覆盖运行目录）
    mockPkgBuf = goodZip; mockUpdateSha = goodSha; mockUpdateSize = goodZip.length;
    const dl3 = await api('POST', '/api/update', { action: 'download' });
    assert(dl3.ok === true && dl3.sha256 === goodSha, '重新下载合法包应校验通过');
    const stg = await api('POST', '/api/update', { action: 'stage' });
    assert(stg.ok === true && stg.version === '99.0.0' && stg.files === 2 && String(stg.dir).indexOf('staged-99.0.0') !== -1, '暂存应解压 2 个文件到新目录: ' + JSON.stringify({ ok: stg.ok, version: stg.version, files: stg.files, dir: stg.dir }));
    assert(fs.existsSync(path.join(stg.dir, 'Start-DBFlow.cmd')) && fs.existsSync(path.join(stg.dir, 'README.txt')), '暂存目录应包含解压后的文件');
    assert(stg.dir.indexOf(upDir) === 0, '暂存目录应位于数据目录 updates/ 下，不覆盖运行目录');
    const stateUpd = await api('GET', '/api/state');
    assert(stateUpd.about.update && stateUpd.about.update.staged && stateUpd.about.update.staged.version === '99.0.0' && stateUpd.about.update.lastDownload && stateUpd.about.update.lastDownload.sha256 === goodSha, 'state.about.update 应反映已下载与已暂存');
    const auditTxtV18 = fs.readFileSync(auditFileV18, 'utf8');
    assert(auditTxtV18.indexOf('"type":"update-verified"') !== -1 && auditTxtV18.indexOf('"type":"update-staged"') !== -1, '应写入 update-verified / update-staged 审计');
    ok('更新暂存：二次校验 SHA 后解压到 updates/staged-99.0.0（不覆盖运行目录），写入审计');

    // 关于页更新面板展示 + 操作按钮
    await page('window.__DBFLOW__.setTab("about")');
    await page('window.__DBFLOW__.refresh()');
    assert(await page('window.__DBFLOW__.clickAct("about-check")'), '应能点击检查更新');
    await waitFor(async function () {
      return await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;var p=sr.querySelector("[data-el=\\"update-panel\\"]");return !!(p&&p.textContent.indexOf("99.0.0")!==-1);})()');
    }, 6000, '关于页更新面板');
    const updUi = JSON.parse(await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;var p=sr.querySelector("[data-el=\\"update-panel\\"]");return JSON.stringify({text:p?p.textContent:"",download:!!sr.querySelector("[data-act=\\"upd-download\\"]"),stage:!!sr.querySelector("[data-act=\\"upd-stage\\"]")});})()'));
    assert(updUi.download && updUi.stage && updUi.text.indexOf('已暂存') !== -1 && updUi.text.indexOf('校验通过') !== -1, '关于页应展示已下载校验/已暂存状态与下载、暂存按钮: ' + JSON.stringify(updUi).slice(0, 260));
    ok('关于页：展示更新包下载校验/已暂存状态与操作按钮');
    // 恢复 mock 更新源默认值
    mockUpdateDownloadUrl = 'https://example.com/download.zip';
    mockUpdateSha = 'abc123'; mockUpdateSize = 12345; mockPkgBuf = null;

    /* ---------- 17h. v1.8.3 任务停下自动追问继续执行 ----------
     * 模拟两个真实痛点：① 完成一小节就回复用户，一回复任务就停了；
     * ② 手机端误碰停止生成，留下半截回复。都要自动发一句「继续执行」把任务接起来。
     */
    console.log('\n[17h] 任务停下自动追问继续（v1.8.3）');
    await api('POST', '/api/enhance', { patch: { autoResume: true, resumePhrase: '继续执行', resumeIdle: 2, resumeMax: 3 } });
    await page('window.__DBFLOW__.setAll(true); window.__DBFLOW__.clearComposer(); true');
    const stResumeCfg = await api('GET', '/api/state');
    assert(stResumeCfg.enhance.autoResume === true && stResumeCfg.resume && stResumeCfg.resume.phrase === '继续执行' && stResumeCfg.resume.idleSec === 2 && stResumeCfg.resume.maxPerTask === 3,
      '/api/state 应暴露追问开关与参数: ' + JSON.stringify({ enhance: stResumeCfg.enhance, resume: stResumeCfg.resume }));
    ok('增强开关与追问参数：/api/state 暴露 resume 配置（短语 / 静止秒数 / 单轮上限）');

    const addRunningBtn = '(function(){var b=document.getElementById("mock-stop");if(b)return true;b=document.createElement("button");b.id="mock-stop";b.textContent="停止生成";b.style.cssText="position:fixed;right:16px;top:90px;z-index:60";document.body.appendChild(b);return true;})()';
    const rmRunningBtn = '(function(){var b=document.getElementById("mock-stop");if(b)b.remove();return true;})()';
    const addAssistant = function (text) {
      return '(function(){var t=document.getElementById("transcript");var d=document.createElement("div");d.className="message-item";d.setAttribute("data-message-role","assistant");d.textContent=' + JSON.stringify(text) + ';t.appendChild(d);return true;})()';
    };
    const resumeRunning = async function () {
      await waitFor(async function () { return (await page('window.__DBFLOW__.getResumeState()')).lastRunning === true; }, 5000, '守护进程识别到任务运行中');
      await page(rmRunningBtn);
    };

    // ① 完成一小节就回复用户
    const sentPreR1 = await page('window.__sentCount');
    await page('(function(){var t=document.getElementById("transcript");t.innerHTML="";var u=document.createElement("div");u.className="message-item";u.setAttribute("data-message-role","user");u.textContent="帮我把整个项目做完";t.appendChild(u);return true;})()');
    await page(addAssistant('第一部分已完成，接下来我继续处理剩下的数据。'));
    await page(addRunningBtn);
    await resumeRunning();
    // 同 21c：CI 慢机下 14s 余量不足（守护轮询 + resumeIdle + 发送前 CDP 往返叠加），统一放宽到 26s
    await waitFor(async function () { return (await page('window.__sentCount')) > sentPreR1; }, 26000, '完成一小节后自动追问继续');
    assert((await page('window.__lastSent')) === '继续执行', '自动追问应发送配置的短语「继续执行」，实际：' + (await page('window.__lastSent')));
    const auditR1 = await waitFor(async function () {
      const a = await api('GET', '/api/audit?limit=200&type=auto-resume');
      return a.items.some(function (e) { return e.reason === 'partial' && String(e.text || '').indexOf('第一部分已完成') !== -1; }) ? a : null;
    }, 8000, 'auto-resume 审计落盘');
    assert(auditR1.items.some(function (e) { return e.reason === 'partial'; }), '应写入 reason=partial 的 auto-resume 审计');
    await waitFor(async function () { return (await api('GET', '/api/state')).usage.autoResumes >= 1; }, 6000, '追问用量落盘');
    ok('完成一小节就回复停止：回复静止后自动发「继续执行」，写入 auto-resume 审计与用量');

    // 同一条回复不得重复追问（防止把普通聊天变成无限循环）
    const sentAfterR1 = await page('window.__sentCount');
    await sleep(4500);
    assert((await page('window.__sentCount')) === sentAfterR1, '同一条回复只能追问一次，不应重复发送');
    ok('同一条回复只追问一次，不会无限循环发消息');

    // ② 手机端误碰停止生成，留下半截回复
    const sentPreR2 = await page('window.__sentCount');
    await page(addAssistant('（生成已停止）正在写入第 3 个文件…'));
    await page(addRunningBtn);
    await resumeRunning();
    await waitFor(async function () { return (await page('window.__sentCount')) > sentPreR2; }, 26000, '停止后自动追问继续');
    const auditR2 = await waitFor(async function () {
      const a = await api('GET', '/api/audit?limit=200&type=auto-resume');
      return a.items.some(function (e) { return e.reason === 'stopped' && String(e.text || '').indexOf('生成已停止') !== -1; }) ? a : null;
    }, 8000, 'stopped 追问审计落盘');
    assert(auditR2.items.some(function (e) { return e.reason === 'stopped'; }), '应写入 reason=stopped 的 auto-resume 审计');
    ok('手机端误碰停止：识别「已停止」半截回复，自动发「继续执行」让任务接着跑');

    // ③ 用户手动关闭总开关后不再追问（自动行为仍由总开关体系统一控制）
    await sleep(4300);
    await page('window.__DBFLOW__.setAll(false); true');
    const sentPreR3 = await page('window.__sentCount');
    await page(addAssistant('（生成已停止）还有 2 个文件未写入…'));
    await page(addRunningBtn);
    await resumeRunning();
    await sleep(4200);
    assert((await page('window.__sentCount')) === sentPreR3, '用户手动关闭总开关后不应再自动追问');
    ok('手动关闭免打扰总开关：自动追问立即停用（与任务运行时自动开启同一套控制）');

    // ④ 增强页开关与文案配置可见、可保存
    await page('window.__DBFLOW__.setTab("enhance")');
    await waitFor(async function () {
      return await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;return !!sr.querySelector("[data-el=\\"resume-config\\"]") && !!sr.querySelector("[data-act=\\"enh-toggle\\"][data-key=\\"autoResume\\"]");})()');
    }, 6000, '增强页追问设置渲染');
    await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;sr.querySelector("#dd-resume-phrase").value="接着做，不要停";return true;})()');
    assert(await page('window.__DBFLOW__.clickAct("resume-save")'), '应能点击保存追问设置');
    await waitFor(async function () { return (await api('GET', '/api/state')).resume.phrase === '接着做，不要停'; }, 6000, '追问文案保存');
    ok('增强页：追问开关、文案/静止秒数/上限设置可编辑并保存到 /api/enhance');

    // 恢复默认，避免影响退出清理
    await api('POST', '/api/enhance', { patch: { autoResume: false, resumePhrase: '继续执行', resumeIdle: 8, resumeMax: 3 } });
    await page('window.__DBFLOW__.setTab("home")');

    /* ---------- 17i. v1.8.4 需真人现场操作硬件时不追问（避免死循环） ----------
     * 豆包要求人工断电上电 / 解锁屏锁 / 开 WiFi / 连上离线设备时，
     * 发「继续执行」只会让它再问一遍，必须跳过并在审计里能看到原因。 */
    console.log('\n[17i] 现场硬件待办不追问（v1.8.4）');
    await api('POST', '/api/enhance', { patch: { autoResume: true, resumePhrase: '继续执行', resumeIdle: 2, resumeMax: 3, resumeSkipWords: '工装板拨到 DFU 档' } });
    await page('window.__DBFLOW__.setAll(true); window.__DBFLOW__.clearComposer(); true');
    const stSkipCfg = await api('GET', '/api/state');
    assert(stSkipCfg.resume.skipWords === '工装板拨到 DFU 档', '现场待办关键词应可通过 /api/enhance 保存: ' + JSON.stringify(stSkipCfg.resume));
    ok('现场待办关键词：可配置并出现在 /api/state');

    const resetTranscript = '(function(){var t=document.getElementById("transcript");t.innerHTML="";var u=document.createElement("div");u.className="message-item";u.setAttribute("data-message-role","user");u.textContent="帮我把整个项目做完";t.appendChild(u);return true;})()';
    const appendUser = function (text) {
      return '(function(){var t=document.getElementById("transcript");var d=document.createElement("div");d.className="message-item";d.setAttribute("data-message-role","user");d.textContent=' + JSON.stringify(text) + ';t.appendChild(d);return true;})()';
    };

    // ① 内置语义：真人现场断电 / 重新上电
    const sentPreM1 = await page('window.__sentCount');
    await page(resetTranscript);
    await page(addAssistant('需要人工现场对设备硬件断电，重新上电后告诉我，我才能继续连上设备。'));
    await page(addRunningBtn);
    await resumeRunning();
    await waitFor(async function () { return (await page('window.__DBFLOW__.getResumeState()')).manualBlocked === true; }, 8000, '识别现场断电上电并锁定本轮追问');
    await sleep(4200);
    assert((await page('window.__sentCount')) === sentPreM1, '需真人现场断电/上电时不应发「继续执行」');
    const skipAudit = await waitFor(async function () {
      const a = await api('GET', '/api/audit?limit=200&type=auto-resume-skipped');
      return a.items.some(function (e) { return e.reason === 'manual-hardware' && String(e.text || '').indexOf('断电') !== -1; }) ? a : null;
    }, 8000, '现场待办审计落盘');
    assert(skipAudit.items.some(function (e) { return e.reason === 'manual-hardware'; }), '应写入「等待真人现场操作」审计');
    assert((await api('GET', '/api/state')).audit.today.autoResumeSkipped >= 1, '今日汇总应计入现场待办跳过次数');
    ok('断电上电 / 设备离线：不追问、写入 auto-resume-skipped 审计与今日汇总');

    // ② 用户发新消息（现场处理完）后解除锁定，后续不会永久停用
    await page(appendUser('已经断电重新上电，设备连上了。'));
    await waitFor(async function () { return (await page('window.__DBFLOW__.getResumeState()')).manualBlocked === false; }, 8000, '用户新消息解除现场等待锁定');
    ok('现场处理完：用户发新消息立即解除锁定，不会永久停用追问');

    // ③ 屏锁 / WiFi 关闭 / 无法连接设备等同类回复同样不追问
    const manualCases = [
      '手机屏锁了，麻烦你到现场解锁屏幕后我再继续。',
      'WiFi 关闭了，设备离线，无法连接设备，请先打开无线网。'
    ];
    for (let mi = 0; mi < manualCases.length; mi++) {
      const sentPreMx = await page('window.__sentCount');
      await page(appendUser('继续这个任务'));
      await page(addAssistant(manualCases[mi]));
      await page(addRunningBtn);
      await resumeRunning();
      await waitFor(async function () { return (await page('window.__DBFLOW__.getResumeState()')).manualBlocked === true; }, 8000, '识别现场待办回复 ' + mi);
      await sleep(2600);
      assert((await page('window.__sentCount')) === sentPreMx, '屏锁/WiFi/设备离线类回复不应追问: ' + manualCases[mi]);
    }
    ok('屏锁 / WiFi 关闭 / 无法连接设备：同样跳过追问，不进入死循环');

    // ④ 自定义关键词兜底：用户补充新的现场操作措辞
    const sentPreM4 = await page('window.__sentCount');
    await page(appendUser('继续这个任务'));
    await page(addAssistant('工装板拨到 DFU 档，麻烦处理一下，我这边等着。'));
    await page(addRunningBtn);
    await resumeRunning();
    await waitFor(async function () { return (await page('window.__DBFLOW__.getResumeState()')).manualBlocked === true; }, 8000, '自定义现场关键词命中');
    await sleep(2600);
    assert((await page('window.__sentCount')) === sentPreM4, '自定义现场待办关键词命中时不应追问');
    ok('自定义关键词：新增的现场操作措辞也能拦住追问');

    // ⑤ 增强页可见该配置与说明
    await page('window.__DBFLOW__.setTab("enhance")');
    await waitFor(async function () {
      return await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;var i=sr.querySelector("#dd-resume-skip");return !!i && i.value.indexOf("工装板")!==-1;})()');
    }, 6000, '增强页现场关键词输入框渲染');
    ok('增强页：现场待办关键词输入框与规避说明可见');

    await api('POST', '/api/enhance', { patch: { autoResume: false, resumePhrase: '继续执行', resumeIdle: 8, resumeMax: 3, resumeSkipWords: '' } });
    await page('window.__DBFLOW__.setTab("home")');

    console.log('\n[17j] 跨会话待确认巡检 / 通用兜底 / 漏检可观测（v1.8.5）');
    // 免打扰总开关与巡检开关都打开（自动行为仍由总开关统一控制）
    await page('window.__DBFLOW__.setAll(true)');
    await api('POST', '/api/enhance', { patch: { crossChatPatrol: true } });
    assert((await api('GET', '/api/state')).enhance.crossChatPatrol === true, '巡检开关应可持久化开启');

    // ① 侧边栏「待确认」徽标：真实豆包的 data-testid 形态
    await page('document.getElementById("expand-projects").click()');
    const pend = await page('window.__DBFLOW__.findPendingConfirmChats({expand:false})');
    assert(pend.enabled && pend.chats.length === 1 && /斐讯盒子/.test(pend.chats[0].title) && pend.chats[0].href === '/chat/38456677435706882',
      '应识别侧边栏待确认会话: ' + JSON.stringify(pend));
    ok('侧边栏「待确认」会话徽标可被结构化识别');

    // ② 守护进程主动打开该会话（卡片原本不在 DOM 里）
    daemon.lastPatrolAt = 0;
    await waitFor(async function () { return (await page('window.__openedChat')) === '/chat/38456677435706882'; }, 12000, '巡检自动打开待确认会话');
    const patrolAudit = await api('GET', '/api/audit?limit=50&type=chat-patrol');
    assert(patrolAudit.items.length >= 1 && /斐讯盒子/.test(patrolAudit.items[0].chat || ''), '打开会话应写 chat-patrol 审计');
    ok('跨会话巡检：自动打开未渲染的待确认会话并写审计');

    // ③ 会话里的卡片按钮文案不在白名单（「通过本次」），通用结构化兜底仍应放行
    //    点击生效与审计写入之间有一轮确认间隔，直接等审计而不是等按钮计数
    let genericAudit = null;
    await waitFor(async function () {
      genericAudit = await api('GET', '/api/audit?limit=200&type=auto-allow');
      return genericAudit.items.some(function (e) { return e.label === '通过本次'; });
    }, 12000, '通用兜底自动放行并写入审计');
    assert((await page('window.__genericAllowed')) >= 1, '通用兜底应真实点击到非白名单按钮');
    assert((await api('GET', '/api/state')).usage.autoAllows >= 1, '放行应计入今日用量');
    ok('通用结构化兜底：换文案/换 DOM 的授权卡片仍能自动放行');
    assert(!(await page('!!document.getElementById("pending-badge")')), '放行后待确认徽标应消失');
    ok('放行后侧边栏待确认标记同步消失');

    // ④ 识别不到时不再静默：写 auto-allow-missed 审计并附按钮文案快照
    //    v1.9.7：前置放行后可能已有一条更早的漏检记录，这里按「查看详情」快照定位本次用例的审计
    await page('window.__showMissedCard()');
    await waitFor(async function () {
      const r = await api('GET', '/api/audit?limit=50&type=auto-allow-missed');
      return r.items.some(function (e) { return /查看详情/.test(e.buttons || ''); });
    }, 12000, '漏检告警审计');
    const missAll = (await api('GET', '/api/audit?limit=50&type=auto-allow-missed')).items;
    const miss = missAll.find(function (e) { return /查看详情/.test(e.buttons || ''); });
    assert(miss && /授权/.test(miss.signal || ''), '漏检审计应带按钮与信号快照: ' + JSON.stringify(miss));
    assert(logs.some(function (l) { return /授权漏检/.test(l); }), '漏检应写守护日志');
    ok('漏检可观测：识别不到允许按钮时留证并告警，不再静默跳过');
    await page('window.__hideMissedCard()');

    // ⑤ 增强页开关与审计筛选项可见；总开关关闭后巡检立即停用
    await page('window.__DBFLOW__.setTab("enhance")');
    await waitFor(async function () {
      return await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;return !!sr.querySelector("[data-act=enh-toggle][data-key=crossChatPatrol]");})()');
    }, 6000, '增强页巡检开关渲染');
    ok('增强页：跨会话待确认巡检开关可见');
    await page('window.__DBFLOW__.setTab("home")');
    await page('window.__DBFLOW__.setAll(false)');
    const pendOff = await page('window.__DBFLOW__.findPendingConfirmChats({expand:false})');
    assert(pendOff.enabled === false && pendOff.chats.length === 0, '总开关关闭后巡检应立即停用');
    ok('免打扰总开关关闭后跨会话巡检立即停用（体系一致）');
    await api('POST', '/api/enhance', { patch: { crossChatPatrol: false } });

    /* ---------- 17k. 空闲关机不生效根治（v1.8.6） ---------- */
    console.log('\n[17k] 空闲关机不生效根治（v1.8.6）');
    const { EventEmitter } = require('events');
    const powerMod2 = require('../src/power');
    const cmdForced = powerMod2.buildPowerCommand('shutdown', 'win32', { force: true });
    const cmdPlain = powerMod2.buildPowerCommand('shutdown', 'win32', { force: false });
    assert(cmdForced.args.indexOf('/f') !== -1 && cmdForced.args.indexOf('/s') !== -1 && cmdForced.args.indexOf('/t') !== -1, '强制关机应带 /f: ' + JSON.stringify(cmdForced));
    assert(cmdPlain.args.indexOf('/f') === -1, '关闭强制时不应带 /f');
    assert(powerMod2.buildPowerCommand('restart', 'win32', { force: true }).args.indexOf('/f') !== -1, '重启也应带 /f');
    ok('Windows 关机/重启命令支持 /f 强制关闭阻止关机的应用');

    // 假 spawn：全程不真的执行系统关机，但可注入任意退出码
    const fakeCalls = [];
    let fakeCode = 0;
    let fakeErr = '';
    function fakeSpawn(cmd, args) {
      fakeCalls.push({ cmd: cmd, args: args });
      const c = new EventEmitter();
      c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.unref = function () {};
      process.nextTick(function () {
        if (fakeErr && c.stderr) c.stderr.emit('data', Buffer.from(fakeErr));
        c.emit('close', fakeCode);
      });
      return c;
    }
    const pRes = [];
    const pTest = new powerMod2.Power({ logger: function () {}, dryRun: false, spawnFn: fakeSpawn, onFireResult: function (r) { pRes.push(r); } });
    fakeCode = 5; fakeErr = '拒绝访问。(5)';
    fakeCalls.length = 0;
    pTest.fireShutdown({ force: true, action: 'shutdown', reason: 'idle' });
    await sleep(80);
    assert(pTest.shutdownStatus().lastFireCode === 5 && /拒绝访问|退出码 5/.test(pTest.shutdownStatus().lastError), '退出码非 0 应记录 lastError: ' + JSON.stringify(pTest.shutdownStatus()));
    assert(pRes.length === 1 && pRes[0].ok === false, '失败应通过回调通知守护进程');
    ok('shutdown.exe 退出码/错误输出可观测，不再把 spawn 成功当成关机成功');

    // 配置可持久化 + 电脑页开关
    let fp = await api('POST', '/api/power', { forceShutdown: false });
    assert(fp.forceShutdown === false, '强制开关应能关闭');
    fp = await api('POST', '/api/power', { forceShutdown: true });
    assert(fp.forceShutdown === true, '强制开关应能恢复');
    await page('window.__DBFLOW__.setTab("computer")');
    await waitFor(async function () { return await page(shadowSel('[data-act="pc-force-shutdown"]')); }, 6000, '电脑页强制开关渲染');
    ok('强制关机开关经 API 持久化且在「电脑」页可见');

    // 关机发起了但守护仍在运行 → 审计 + 明确日志 + /f 重试一次
    daemon.tickBusy = true;
    const origDry = daemon.power.dryRun;
    const origSpawn = daemon.power.spawnFn;
    const origVerifyMs = daemon.powerVerifyMs;
    try {
      daemon.power.dryRun = false;
      daemon.power.spawnFn = fakeSpawn;
      daemon.powerVerifyMs = 90000;
      fakeCode = 0; fakeErr = '';
      fakeCalls.length = 0;
      daemon._powerVerifiedFireAt = 0;
      daemon._powerRetryCount = 0;
      const stP = daemon.power;
      stP.lastShutdownAt = Date.now() - 120000;
      stP.lastShutdownMode = 'shutdown';
      stP.lastAction = 'shutdown';
      stP.lastReason = 'idle';
      stP.lastError = '';
      stP.lastFireCode = 0;
      stP.lastFireForce = false;
      const failedBefore = (await api('GET', '/api/audit?limit=200&type=auto-shutdown-failed')).items.length;
      assert(daemon.checkPowerResult(Date.now()) === true, '关机未生效应被自检判定');
      await sleep(80);
      const failedAfter = (await api('GET', '/api/audit?limit=200&type=auto-shutdown-failed')).items;
      const retryAfter = (await api('GET', '/api/audit?limit=200&type=auto-shutdown-retry')).items;
      assert(failedAfter.length > failedBefore && failedAfter.some(function (e) { return e.reason === 'idle'; }), '应写 auto-shutdown-failed 审计: ' + JSON.stringify(failedAfter.slice(0, 2)));
      assert(retryAfter.some(function (e) { return e.force === true; }), '应写 auto-shutdown-retry 审计');
      assert(fakeCalls.length === 1 && fakeCalls[0].args.indexOf('/f') !== -1, '应以 /f 强制重试一次: ' + JSON.stringify(fakeCalls));
      assert(logs.some(function (l) { return /关机未生效/.test(l); }) && logs.some(function (l) { return /自动重试一次/.test(l); }), '应写明确日志');
      ok('关机未生效：写审计/日志并自动 /f 重试一次，不再静默每 10 分钟重复');

      assert(daemon.checkPowerResult(Date.now()) === false, '冷却窗口内不应重复自检');
      daemon._powerVerifiedFireAt = 0;
      stP.lastShutdownAt = Date.now() - 120000;
      stP.lastFireForce = true;
      stP.lastShutdownMode = 'shutdown';
      const retryBefore2 = (await api('GET', '/api/audit?limit=200&type=auto-shutdown-retry')).items.length;
      assert(daemon.checkPowerResult(Date.now()) === true, '强制重试后仍未生效应再次判定');
      assert((await api('GET', '/api/audit?limit=200&type=auto-shutdown-retry')).items.length === retryBefore2, '强制重试后不应无限重试');
      assert(logs.some(function (l) { return /不再自动重试/.test(l); }), '应提示人工检查');
      ok('重试上限：强制后仍不生效只提示检查，不无限重试');
    } finally {
      daemon.power.dryRun = origDry;
      daemon.power.spawnFn = origSpawn;
      daemon.powerVerifyMs = origVerifyMs;
      daemon._powerVerifiedFireAt = 0;
      daemon._powerRetryCount = 0;
      daemon.tickBusy = false;
    }

    // 审计/首页可观测
    await page('window.__DBFLOW__.setTab("audit")');
    await waitFor(async function () { return await page(shadowSel('[data-act="audit-filter"][data-type="auto-shutdown-failed"]')); }, 6000, '审计关机未生效筛选项渲染');
    assert((await api('GET', '/api/state')).audit.today.autoShutdownFailed >= 1, '今日汇总应计入关机未生效');
    ok('审计中心与首页状态台可观测「关机未生效」');

    /* ---------- 19. v1.9.4 多会话待确认队列 / 会话搜索与导出 ---------- */
    console.log('\n[19] 多会话待确认队列 + 会话搜索与导出（v1.9.4）');

    // 19a. 会话搜索：抓取当前对话（追加一条可检索正文）→ 打标签/收藏 → 全文搜索 / 筛选 / UI
    await page('(function(){var t=document.getElementById("transcript");var d=document.createElement("div");d.className="message-item";d.setAttribute("data-message-role","assistant");d.textContent="本季度华东区销售复盘：授权模块上线后周报效率提升。";t.appendChild(d);return true;})()');
    const capQ = await api('POST', '/api/sessions', { action: 'capture', title: '季度复盘' });
    assert(capQ.session && capQ.session.id, '应保存当前对话为「季度复盘」: ' + JSON.stringify(capQ.session && capQ.session.id));
    const capQId = capQ.session.id;
    const upTags = await api('POST', '/api/sessions', { action: 'update', id: capQId, tags: ['#工作', '复盘', '工作'], favorite: true });
    assert(JSON.stringify(upTags.session.tags) === JSON.stringify(['工作', '复盘']) && upTags.session.favorite === true, '标签应归一化去重且收藏生效: ' + JSON.stringify(upTags.session));
    let stS = await api('GET', '/api/state');
    const weekly = stS.sessions.find(function (s) { return s.title === '周报生成'; });
    assert(weekly, '应存在同步来的「周报生成」会话: ' + JSON.stringify(stS.sessions.map(function (s) { return s.title; })));
    await api('POST', '/api/sessions', { action: 'update', id: weekly.id, tags: ['周报'] });

    const searchBody = await api('POST', '/api/sessions', { action: 'search', q: '华东区 周报' });
    assert(searchBody.total === 1 && searchBody.items[0].id === capQId && searchBody.items[0].matchCount >= 1 && /华东区/.test(searchBody.items[0].snippet) && searchBody.items[0].favorite === true,
      '全文搜索应命中正文（多词 AND）并返回片段/命中数/收藏: ' + JSON.stringify(searchBody.items));
    const searchTag = await api('POST', '/api/sessions', { action: 'search', tag: '周报' });
    assert(searchTag.total >= 1 && searchTag.items.every(function (s) { return (s.tags || []).indexOf('周报') !== -1; }), '按标签筛选应只返回带该标签会话');
    const searchFav = await api('POST', '/api/sessions', { action: 'search', favorite: true });
    assert(searchFav.total >= 1 && searchFav.items[0].id === capQId && searchFav.items.every(function (s) { return s.favorite === true; }), '仅收藏筛选应只返回收藏会话且收藏排前: ' + JSON.stringify(searchFav.items.map(function (s) { return s.id; })));
    const exOne = await api('POST', '/api/sessions', { action: 'export', id: capQId });
    assert(exOne.format === 'dbflow-session/v1' && /\.md$/.test(exOne.filename) && exOne.markdown.indexOf('本季度华东区销售复盘') !== -1 && exOne.markdown.indexOf('# 季度复盘') === 0 && exOne.markdown.indexOf('### 1. ') !== -1,
      '单会话应导出 Markdown（含标题/角色/正文）: ' + exOne.filename + ' / ' + exOne.markdown.slice(0, 120));
    const exMany = await api('POST', '/api/sessions', { action: 'export', q: '华东区' });
    assert(exMany.format === 'dbflow-session-export/v1' && exMany.count === 1 && exMany.markdown.indexOf('本季度华东区销售复盘') !== -1, '按条件批量导出 Markdown 应只含命中会话: ' + exMany.count);
    ok('会话：打标签去重 + 收藏 + 全文搜索（正文片段/命中数/标签/收藏筛选）+ Markdown 导出（单条/按条件）');

    // 会话页 UI：搜索框、结果片段、标签筛选、清除、标签 prompt 编辑、收藏切换、导出按钮
    await page('window.__DBFLOW__.setTab("sessions")');
    await waitFor(async function () {
      return await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;return !!sr.querySelector("#dd-ses-search") && !!sr.querySelector("[data-act=ses-export-all]");})()');
    }, 6000, '会话页搜索/导出按钮渲染');
    await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;var i=sr.querySelector("#dd-ses-search");i.value="华东区";sr.querySelector("[data-act=ses-search]").click();return true;})()');
    await waitFor(async function () {
      return await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;var items=sr.querySelectorAll(".dd-item[data-ses-id]");var sn=sr.querySelector("[data-el=ses-snippet]");var sec=sr.textContent;return items.length===1 && items[0].getAttribute("data-ses-id")===' + JSON.stringify(capQId) + ' && !!sn && sn.textContent.indexOf("华东区")!==-1 && sec.indexOf("搜索结果")!==-1;})()');
    }, 6000, '会话页搜索结果与片段展示');
    const sesUi = JSON.parse(await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;return JSON.stringify({chips:sr.querySelectorAll("[data-el=ses-filters] [data-act=ses-filter]").length,items:sr.querySelectorAll(".dd-item[data-ses-id]").length,exportBtn:!!sr.querySelector("[data-act=ses-export]"),favBtn:!!sr.querySelector("[data-act=ses-fav]"),tagBtn:!!sr.querySelector("[data-act=ses-tag]"),clear:!!sr.querySelector("[data-act=ses-search-clear]")});})()'));
    assert(sesUi.items === 1 && sesUi.chips >= 3 && sesUi.exportBtn && sesUi.favBtn && sesUi.tagBtn && sesUi.clear, '搜索状态 UI 应展示片段/筛选/导出/收藏/标签/清除: ' + JSON.stringify(sesUi));
    ok('会话页：全文搜索展示片段与命中会话，筛选/导出/收藏/标签按钮齐全');

    // 收藏筛选（chip）→ 只显示收藏会话；清除恢复全部
    await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;var chip=sr.querySelector("[data-act=ses-filter][data-fav=\\"1\\"]");chip.click();return true;})()');
    await waitFor(async function () {
      return await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;var items=sr.querySelectorAll(".dd-item[data-ses-id]");if(!items.length)return false;for(var i=0;i<items.length;i++){if(items[i].getAttribute("data-ses-fav")!=="1")return false;}return true;})()');
    }, 6000, '收藏筛选只显示收藏会话');
    await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;sr.querySelector("[data-act=ses-search-clear]").click();return true;})()');
    const allCount = (await api('GET', '/api/state')).sessions.length;
    await waitFor(async function () {
      return await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;return !sr.querySelector("[data-act=ses-search-clear]") && sr.querySelectorAll(".dd-item[data-ses-id]").length===' + allCount + ';})()');
    }, 6000, '清除搜索恢复全部会话');

    // 标签编辑（prompt）与收藏切换（UI 按钮）
    await page('window.__qPrompt = function(){ return "周报, 重点, 周报"; }; window.prompt = window.__qPrompt; true');
    await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;var b=sr.querySelector("[data-act=ses-tag][data-id=\\"' + weekly.id + '\\"]");b.click();return true;})()');
    await waitFor(async function () {
      const st = await api('GET', '/api/state');
      const w = st.sessions.find(function (s) { return s.id === weekly.id; });
      return w && JSON.stringify(w.tags) === JSON.stringify(['周报', '重点']);
    }, 6000, 'UI 标签编辑保存');
    const favBefore = (await api('GET', '/api/state')).sessions.find(function (s) { return s.id === weekly.id; }).favorite;
    await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;var b=sr.querySelector("[data-act=ses-fav][data-id=\\"' + weekly.id + '\\"]");b.click();return true;})()');
    await waitFor(async function () {
      const st = await api('GET', '/api/state');
      return st.sessions.find(function (s) { return s.id === weekly.id; }).favorite === !favBefore;
    }, 6000, 'UI 收藏切换');
    ok('会话页：标签筛选/清除/标签编辑（去重）/收藏切换经 UI 生效并持久化');

    // 19b. 多会话待确认队列：可见性 → 升级/点击前往 → 默认关闭不自动切 → 生成中不打断 → 空闲后自动切 → 限频
    await api('POST', '/api/enhance', { patch: { crossChatPatrol: false, pendingQueueAuto: false, pendingQueueWaitSec: 5, pendingQueueMinIntervalSec: 10 } });
    await page('window.__DBFLOW__.setAll(true)');
    await page('window.__DBFLOW__.setTab("home")');
    await page('(function(){var box=document.getElementById("more-projects");box.style.display="block";window.__queueOpened=[];function add(href,title,id){var a=document.createElement("a");a.href=href;a.id=id;a.textContent=title+" ";var sp=document.createElement("span");sp.setAttribute("data-testid","conversation-list-v2-status-pending-confirmation");sp.textContent="待确认";a.appendChild(sp);a.addEventListener("click",function(e){e.preventDefault();window.__queueOpened.push(a.getAttribute("href"));});box.appendChild(a);}add("/chat/queue111","队列会话甲","q-link-1");add("/chat/queue222","队列会话乙","q-link-2");return true;})()');
    await waitFor(async function () {
      const r = await page('JSON.stringify(window.__DBFLOW__.getPendingQueue({expand:false}))');
      const q = JSON.parse(r);
      return q.count === 2 && q.items.every(function (x) { return x.waitedMs >= 0 && x.current === false; });
    }, 6000, '页面识别两条待确认会话');
    await waitFor(async function () {
      const st = await api('GET', '/api/state');
      const its = st.pendingQueue.items || [];
      return its.length === 2 && its.some(function (x) { return x.href === '/chat/queue111' && /队列会话甲/.test(x.title); }) && its.some(function (x) { return x.href === '/chat/queue222'; });
    }, 6000, '守护进程汇总待确认队列到 /api/state');
    assert((await api('GET', '/api/state')).enhance.pendingQueueAuto === false, '自动切换默认必须关闭');
    ok('待确认队列识别与汇总：页面扫描 2 条、/api/state.pendingQueue 可见、自动切换默认关闭');

    // 首页卡片列出会话 + 「前往」点击切到该会话（手动跳转）
    await page('window.__DBFLOW__.refresh()');
    await waitFor(async function () {
      return await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;var c=sr.querySelector("[data-el=home-pending-queue]");return !!c && c.textContent.indexOf("队列会话甲")!==-1 && c.textContent.indexOf("队列会话乙")!==-1 && !!sr.querySelector("[data-act=queue-jump][data-href=\\"/chat/queue111\\"]");})()');
    }, 6000, '首页待确认队列卡片列出会话');
    await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;sr.querySelector("[data-act=queue-jump][data-href=\\"/chat/queue111\\"]").click();return true;})()');
    await waitFor(async function () { return (await page('JSON.stringify(window.__queueOpened)')) === JSON.stringify(['/chat/queue111']); }, 5000, '点击前往切换会话');
    ok('首页待确认队列卡片：列出等待会话与已等待时间，点击「前往」切到对应会话');

    // 自动切换关闭：即使等待超过 5 秒也不自动切
    await sleep(6200);
    assert((await page('JSON.stringify(window.__queueOpened)')) === JSON.stringify(['/chat/queue111']), '自动切换关闭时不得自动切会话');
    assert((await api('GET', '/api/state')).audit.today.queueSwitch === 0, '关闭时不应产生 queue-switch 审计');
    ok('自动切换默认关闭：等待超过阈值仍不自动切会话');

    // 当前会话正在生成（出现「停止生成」按钮）：绝不打断，写 queue-switch-deferred 审计
    await page('(function(){var b=document.createElement("button");b.id="q-stop-btn";b.textContent="停止生成";document.querySelector("main").appendChild(b);return true;})()');
    const busyTick = JSON.parse(await page('JSON.stringify(window.__DBFLOW__.autoEnhanceTick(0))'));
    assert(busyTick.queueBusy === true, '存在停止生成按钮时应判定当前会话忙碌: ' + JSON.stringify(busyTick.queueBusy));
    await api('POST', '/api/enhance', { patch: { pendingQueueAuto: true } });
    await waitFor(async function () {
      const a = await api('GET', '/api/audit?limit=50&type=queue-switch-deferred');
      return a.items.length >= 1 && a.items[0].reason === 'busy' && /队列会话/.test(a.items[0].chat || '');
    }, 9000, '生成中暂不切换的审计');
    await sleep(5500);
    assert((await page('JSON.stringify(window.__queueOpened)')) === JSON.stringify(['/chat/queue111']), '当前会话正在生成时绝不自动切换');
    assert((await api('GET', '/api/audit?limit=50&type=queue-switch')).items.length === 0, '生成中不应产生 queue-switch');
    assert(logs.some(function (l) { return /待确认队列/.test(l) && /暂不切换/.test(l); }), '应写暂不切换日志');
    ok('绝不打断生成中会话：检测到生成/运行信号时暂缓切换并写 queue-switch-deferred 审计与日志');

    // 生成结束后空闲：自动切到等待最久的会话；写 queue-switch 审计与日志
    await page('(function(){var b=document.getElementById("q-stop-btn");if(b)b.remove();return true;})()');
    await waitFor(async function () {
      const arr = JSON.parse(await page('JSON.stringify(window.__queueOpened)'));
      return arr.length >= 2 && arr[1] === '/chat/queue111';
    }, 9000, '空闲后自动切换到等待最久的待确认会话');
    const qSw = await api('GET', '/api/audit?limit=50&type=queue-switch');
    assert(qSw.items.length >= 1 && qSw.items[0].href === '/chat/queue111' && /队列会话甲/.test(qSw.items[0].chat || '') && qSw.items[0].waitedSec >= 5, '应写 queue-switch 审计（含会话/等待秒数）: ' + JSON.stringify(qSw.items[0]));
    assert((await api('GET', '/api/state')).audit.today.queueSwitch >= 1, '今日汇总应计入自动切换次数');
    assert(logs.some(function (l) { return /待确认队列/.test(l) && /已自动切到该会话/.test(l); }), '应写自动切换日志');
    ok('连续等待达到阈值且空闲：自动切到等待最久的会话，写 queue-switch 审计与日志');

    // 限频：刚切过一次，第二条待确认会话即使已等满也必须等最短间隔（10s）后才切
    await sleep(2500);
    let openedNow = JSON.parse(await page('JSON.stringify(window.__queueOpened)'));
    assert(openedNow.length === 2, '最短切换间隔内不得再次自动切换: ' + JSON.stringify(openedNow));
    await waitFor(async function () {
      const arr = JSON.parse(await page('JSON.stringify(window.__queueOpened)'));
      return arr.length >= 3 && arr[2] === '/chat/queue222';
    }, 14000, '间隔到达后自动切换到下一条待确认会话');
    const qSw2 = await api('GET', '/api/audit?limit=50&type=queue-switch');
    assert(qSw2.items.filter(function (e) { return e.href === '/chat/queue222'; }).length >= 1, '第二条切换应写 queue-switch 审计');
    ok('限频：两次自动切换间隔不短于设定秒数，间隔到达后才切下一条');

    // 清理：移除测试用待确认会话与测试策略，恢复关闭
    await page('(function(){["q-link-1","q-link-2","q-stop-btn"].forEach(function(id){var e=document.getElementById(id);if(e)e.remove();});return true;})()');
    await api('POST', '/api/enhance', { patch: { pendingQueueAuto: false, crossChatPatrol: false, pendingQueueWaitSec: 20, pendingQueueMinIntervalSec: 30 } });
    await page('window.__DBFLOW__.setAll(false)');
    await waitFor(async function () {
      const st = await api('GET', '/api/state');
      return st.pendingQueue.items.length === 0 && st.enhance.pendingQueueAuto === false;
    }, 6000, '队列清理后快照为空');

    console.log('\n[20] 账号登录态健康检查 + 切换前自动快照（v1.9.5）');

    // 20a. 正常主界面（有聊天输入框）→ ok
    let lp = JSON.parse(await page('JSON.stringify(window.__DBFLOW__.probeLoginState())'));
    assert(lp && lp.state === 'ok' && lp.reason === 'composer-visible', '模拟豆包主界面（有输入框）应判登录态正常: ' + JSON.stringify(lp));
    ok('页面探测：有聊天输入框的主界面 → state=ok（composer-visible）');

    // 20b. 出现「登录已失效，请重新登录」弹窗 → expired；health 动作确认；审计 login-expired + 首页/账号页 UI
    await page('(function(){var d=document.createElement("div");d.id="e2e-login-lost";d.setAttribute("role","dialog");d.textContent="登录已失效，请重新登录";document.body.appendChild(d);return true;})()');
    lp = JSON.parse(await page('JSON.stringify(window.__DBFLOW__.probeLoginState())'));
    assert(lp.state === 'expired' && lp.reason === 'login-lost-dialog' && /登录已失效/.test(lp.evidence || ''), '登录失效弹窗应判 expired（login-lost-dialog）: ' + JSON.stringify(lp));
    const healthExp = await api('POST', '/api/accounts', { action: 'health' });
    assert(healthExp.accountHealth && healthExp.accountHealth.status === 'expired' && healthExp.accountHealth.reason === 'login-lost-dialog', 'health 动作应立即判 expired: ' + JSON.stringify(healthExp.accountHealth));
    let stH = await api('GET', '/api/state');
    assert(stH.accountHealth.status === 'expired' && /登录已失效/.test(stH.accountHealth.evidence || ''), '/api/state.accountHealth 应为 expired 带证据: ' + JSON.stringify(stH.accountHealth));
    const aExp = await api('GET', '/api/audit?limit=50&type=login-expired');
    assert(aExp.items.length >= 1 && aExp.items[0].reason === 'login-lost-dialog' && /登录已失效/.test(aExp.items[0].evidence || ''), '应写 login-expired 审计（原因/证据）: ' + JSON.stringify(aExp.items[0]));
    assert(stH.audit.today.loginExpired >= 1, '今日汇总应计入登录失效次数');
    assert(logs.some(function (l) { return /登录态失效/.test(l); }), '应写登录态失效日志');
    ok('登录失效：页面失效弹窗 → 探测 expired → health 动作确认 → login-expired 审计/今日计数/日志');

    await page('window.__DBFLOW__.setTab("home")');
    await page('window.__DBFLOW__.refresh()');
    await waitFor(async function () {
      return await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;var s=sr.querySelector("[data-home=account] [data-k=account-state]");return !!s && s.textContent.indexOf("登录已失效")!==-1;})()');
    }, 6000, '首页账号健康卡片显示登录已失效');
    await page('window.__DBFLOW__.setTab("accounts")');
    await waitFor(async function () {
      return await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;var t=sr.querySelector("[data-el=acc-health-tag]");var b=sr.querySelector("[data-act=acc-health]");return !!t && t.textContent.indexOf("登录已失效")!==-1 && !!b;})()');
    }, 6000, '账号页健康卡显示登录已失效与「立即检查」按钮');
    ok('界面：首页账号健康卡片与账号页登录态健康卡均显示「登录已失效」，含立即检查按钮');

    // 20c. 移除弹窗 → 账号页点「立即检查」→ 恢复 ok + login-restored 审计 + 健康卡刷新
    await page('(function(){var e=document.getElementById("e2e-login-lost");if(e)e.remove();return true;})()');
    lp = JSON.parse(await page('JSON.stringify(window.__DBFLOW__.probeLoginState())'));
    assert(lp.state === 'ok', '移除弹窗后应回到 ok: ' + JSON.stringify(lp));
    await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;sr.querySelector("[data-act=acc-health]").click();return true;})()');
    await waitFor(async function () {
      const st = await api('GET', '/api/state');
      return st.accountHealth.status === 'ok' && st.audit.today.loginRestored >= 1;
    }, 8000, '点击立即检查后恢复 ok 并写 login-restored 审计');
    const aRest = await api('GET', '/api/audit?limit=50&type=login-restored');
    assert(aRest.items.length >= 1 && aRest.items[0].reason === 'composer-visible', '应写 login-restored 审计: ' + JSON.stringify(aRest.items[0]));
    await waitFor(async function () {
      return await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;var t=sr.querySelector("[data-el=acc-health-tag]");return !!t && t.textContent.indexOf("登录态正常")!==-1;})()');
    }, 6000, '账号页健康卡刷新为登录态正常');
    ok('「立即检查」：移除弹窗后恢复 ok、写 login-restored 审计、健康卡刷新为正常');

    // 20d. 401 迹象：主界面可用 → 仅记录证据；无输入框 + 401 → expired（http-401）
    await page('fetch("/unauth-check", { cache: "no-store" }).then(function(){return true;}).catch(function(){return true;})');
    await sleep(300);
    lp = JSON.parse(await page('JSON.stringify(window.__DBFLOW__.probeLoginState())'));
    assert(lp.state === 'ok' && lp.reason === 'composer-visible-401' && /401/.test(lp.evidence || ''), '有输入框时 401 只作证据、不误判失效: ' + JSON.stringify(lp));
    await page('(function(){var c=document.getElementById("composer");window.__cDisp=c.style.display;c.style.display="none";fetch("/unauth-check2", { cache: "no-store" }).then(function(){return true;}).catch(function(){return true;});return true;})()');
    await sleep(400);
    lp = JSON.parse(await page('JSON.stringify(window.__DBFLOW__.probeLoginState())'));
    assert(lp.state === 'expired' && lp.reason === 'http-401', '无输入框且最近有 401 → expired（http-401）: ' + JSON.stringify(lp));
    const health401 = await api('POST', '/api/accounts', { action: 'health' });
    assert(health401.accountHealth.status === 'expired' && health401.accountHealth.reason === 'http-401', 'health 动作应识别 401 迹象: ' + JSON.stringify(health401.accountHealth));
    const a401 = await api('GET', '/api/audit?limit=50&type=login-expired');
    assert(a401.items.length >= 2 && a401.items[0].reason === 'http-401', '401 失效应写新的 login-expired 审计: ' + JSON.stringify(a401.items[0]));
    ok('401 迹象：主界面可用时仅作证据；无输入框 + 401 → expired（http-401）并写审计');

    // 20e. 登录页迹象（无输入框 + 登录表单文案）→ expired（login-page-form）；清理后恢复 ok
    await page('(function(){var l=document.createElement("div");l.id="e2e-login-page";l.textContent="扫码登录 验证码登录 其他登录方式";document.body.appendChild(l);return true;})()');
    lp = JSON.parse(await page('JSON.stringify(window.__DBFLOW__.probeLoginState())'));
    assert(lp.state === 'expired' && lp.reason === 'login-page-form', '无输入框 + 登录表单文案 → expired（login-page-form）: ' + JSON.stringify(lp));
    await page('(function(){var l=document.getElementById("e2e-login-page");if(l)l.remove();var c=document.getElementById("composer");c.style.display=window.__cDisp||"";window.__dbflow_auth_hints__=[];return true;})()');
    const hOk = await api('POST', '/api/accounts', { action: 'health' });
    assert(hOk.accountHealth.status === 'ok', '清理后应恢复 ok: ' + JSON.stringify(hOk.accountHealth));
    await waitFor(async function () { return (await api('GET', '/api/state')).accountHealth.status === 'ok'; }, 6000, '恢复主界面后登录态回到 ok');
    ok('登录页迹象：无输入框 + 登录表单文案 → expired（login-page-form）；恢复主界面后回到 ok');

    // 20f. 切换前自动快照：capture 两个测试账号（后者为激活），切回前者 → 后者快照自动刷新并写审计
    const swAccA = await api('POST', '/api/accounts', { action: 'capture', name: 'E2E切号前A' });
    const swAccB = await api('POST', '/api/accounts', { action: 'capture', name: 'E2E切号前B' });
    assert(swAccB.account && swAccB.account.active === true && swAccA.account.id !== swAccB.account.id, '应创建两个测试账号且后者为当前激活');
    const swRes = await api('POST', '/api/accounts', { action: 'switch', id: swAccA.account.id });
    assert(swRes.account && swRes.account.id === swAccA.account.id && swRes.account.active === true, '应切换到 E2E切号前A');
    await sleep(250);
    await waitInjected();
    const accAfter = (await api('GET', '/api/state')).accounts;
    const bAcc = accAfter.find(function (a) { return a.id === swAccB.account.id; });
    const aAcc = accAfter.find(function (a) { return a.id === swAccA.account.id; });
    assert(bAcc && !!bAcc.autoSnapshotAt, '切换前应自动快照被切走的账号（autoSnapshotAt 写入）: ' + JSON.stringify(bAcc));
    assert(aAcc && !aAcc.autoSnapshotAt, '目标账号本身不应被标为切号前自动快照');
    const snapAudit = await api('GET', '/api/audit?limit=50&type=account-auto-snapshot');
    assert(snapAudit.items.length >= 1 && /E2E切号前B/.test(snapAudit.items[0].account || '') && snapAudit.items[0].action === 'updated', '应写 account-auto-snapshot 审计: ' + JSON.stringify(snapAudit.items[0]));
    assert(logs.some(function (l) { return /切换前已自动快照/.test(l); }), '应写切换前自动快照日志');
    await api('POST', '/api/accounts', { action: 'delete', id: swAccA.account.id });
    await api('POST', '/api/accounts', { action: 'delete', id: swAccB.account.id });
    ok('切换前自动快照：切换时被切走账号的快照自动刷新（autoSnapshotAt）+ 审计 + 日志');

    /* ---------- [21] v1.9.6 运行态误判修复 + 自动追问分诊 ---------- */
    console.log('\n[21] 运行态误判修复 + 自动追问分诊（v1.9.6）');
    await page('window.__DBFLOW__.clearComposer(); true');
    const runInit = JSON.parse(await page('JSON.stringify({detect:window.__DBFLOW__.detectRunning(),count:window.__DBFLOW__.countRunningTasks()})'));
    assert(runInit.detect === false && runInit.count.current === 0, '初始应无运行任务: ' + JSON.stringify(runInit));

    // 21a. 真机长任务段停止按钮会隐藏：侧边栏 loading 指示器可见即视为运行中
    await page('(function(){var it=document.createElement("div");it.id="e2e-load-item";it.setAttribute("data-testid","conversation-list-v2-item");it.setAttribute("data-conversation-id","e2eload1");it.style.cssText="display:flex;align-items:center;width:120px;height:24px";var sp=document.createElement("span");sp.setAttribute("data-testid","conversation-list-v2-status-loading");sp.style.cssText="display:inline-block;width:16px;height:16px";it.appendChild(sp);(document.querySelector("aside.sidebar")||document.querySelector("aside")||document.body).appendChild(it);return true;})()');
    await waitFor(async function () { return (await page('window.__DBFLOW__.detectRunning()')) === true; }, 5000, '侧边栏 loading 指示器应识别为运行中');
    const runLoad = JSON.parse(await page('JSON.stringify(window.__DBFLOW__.countRunningTasks())'));
    assert(runLoad.current >= 1 && runLoad.loading >= 1 && runLoad.count >= 1, 'countRunningTasks 应计入侧边栏 loading 会话: ' + JSON.stringify(runLoad));
    await waitFor(async function () {
      const st = await api('GET', '/api/state');
      return st.runtime.pageRunning === true && st.runtime.pageRunningCount >= 1;
    }, 6000, '守护进程上报运行中');
    ok('运行态检测：停止按钮隐藏时按侧边栏 loading 指示器识别为运行中（含守护进程 runtime）');

    // 21b. 「已处理 X 分 Y 秒」计时递增兜底（侧边栏收起 / 无 loading 指示器时）
    await page('(function(){var it=document.getElementById("e2e-load-item");if(it)it.remove();var t=document.getElementById("transcript");t.innerHTML="";var u=document.createElement("div");u.className="message-item";u.setAttribute("data-message-role","user");u.textContent="开始任务";t.appendChild(u);var d=document.createElement("div");d.className="message-item";d.setAttribute("data-message-role","assistant");d.id="e2e-timer-msg";d.textContent="已处理 1 分 10 秒 正在执行";t.appendChild(d);return true;})()');
    await sleep(1700);
    await page('(function(){var d=document.getElementById("e2e-timer-msg");d.textContent="已处理 1 分 11 秒 正在执行";return true;})()');
    await waitFor(async function () { return (await page('window.__DBFLOW__.detectRunning()')) === true; }, 5000, '已处理计时递增应识别为运行中');
    ok('运行态检测：「已处理 X 分 Y 秒」每秒递增作为兜底，侧边栏收起也能识别运行中');
    await page('(function(){var d=document.getElementById("e2e-timer-msg");if(d)d.remove();return true;})()');
    await waitFor(async function () { return (await page('window.__DBFLOW__.detectRunning()')) === false; }, 5000, '移除计时后应恢复待命');

    // 21c. 自动追问分诊：完成型 / 反问型不再自动发「继续执行」，明显半截的才发
    await api('POST', '/api/enhance', { patch: { autoResume: true, resumePhrase: '继续执行', resumeIdle: 2, resumeMax: 10, resumeSkipWords: '' } });
    await page('window.__DBFLOW__.setAll(true); window.__DBFLOW__.clearComposer(); true');
    const addStop2 = '(function(){var b=document.getElementById("mock-stop");if(b)return true;b=document.createElement("button");b.id="mock-stop";b.textContent="停止生成";b.style.cssText="position:fixed;right:16px;top:90px;z-index:60";document.body.appendChild(b);return true;})()';
    const rmStop2 = '(function(){var b=document.getElementById("mock-stop");if(b)b.remove();return true;})()';
    const cycleReply = async function (text) {
      await page('(function(){var t=document.getElementById("transcript");t.innerHTML="";var u=document.createElement("div");u.className="message-item";u.setAttribute("data-message-role","user");u.textContent="继续做任务";t.appendChild(u);var d=document.createElement("div");d.className="message-item";d.setAttribute("data-message-role","assistant");d.textContent=' + JSON.stringify(text) + ';t.appendChild(d);return true;})()');
      await page(addStop2);
      await waitFor(async function () { return (await page('window.__DBFLOW__.getResumeState()')).lastRunning === true; }, 5000, '识别任务运行中');
      // v1.10 自适应轮询空闲时最长 2000ms 一轮：等守护进程真正观察到「运行中」再撤掉停止按钮，
      // 否则短暂的运行窗口可能落在两轮轮询之间（真实任务持续数秒以上不会出现），造成用例偶发超时
      await waitFor(async function () { const s = await api('GET', '/api/state'); return s.runtime && s.runtime.pageRunning === true; }, 6000, '守护进程观察到运行中');
      await page(rmStop2);
    };
    const logsBeforeCls = logs.length;
    const sentPreDone2 = await page('window.__sentCount');
    await cycleReply('我已经把三个文件都改好了，测试也全部通过，结果稳定。');
    await sleep(5200);
    assert((await page('window.__sentCount')) === sentPreDone2, '已答完的回复不应自动发「继续执行」');
    assert(logs.slice(logsBeforeCls).some(function (l) { return /回复看起来已答完（complete）/.test(l); }), '完成型回复应记录跳过日志（complete）');
    ok('追问分诊：完整答复（普通长答）不再自动发「继续执行」，只记跳过日志');

    const sentPreAsk2 = await page('window.__sentCount');
    await cycleReply('需要我继续处理剩下的部分吗？');
    await sleep(5200);
    assert((await page('window.__sentCount')) === sentPreAsk2, '反问用户的回复不应自动发「继续执行」');
    assert(logs.some(function (l) { return /回复看起来已答完（ask-user）/.test(l); }), '反问型回复应记录跳过日志（ask-user）');
    ok('追问分诊：反问用户（需要我继续…吗？）不再自动发「继续执行」');

    const sentPreCut2 = await page('window.__sentCount');
    await cycleReply('接下来我会修改以下配置文件：');
    // CI runner 的 CPU 不稳定：守护自适应轮询 + resumeIdle=2s + 发送前多次 CDP 往返叠加后，
    // 14000ms 在慢机上会真的不够（2026-12-24 实测超时）。放宽到 26s；超时时打印现场便于定位。
    try {
      await waitFor(async function () { return (await page('window.__sentCount')) > sentPreCut2; }, 26000, '半截回复应自动追问继续');
    } catch (e) {
      try {
        const rsD = await page('window.__DBFLOW__.getResumeState()');
        const stD = await api('GET', '/api/state');
        const sentNow = await page('window.__sentCount');
        console.log('  [诊断] 自动追问未在时限内发出');
        console.log('    sentCount=' + sentNow + '（期望 > ' + sentPreCut2 + '）');
        console.log('    resumeState=' + JSON.stringify(rsD));
        console.log('    runtime=' + JSON.stringify(stD && stD.runtime));
        console.log('    近期日志=' + JSON.stringify(logs.slice(-20)));
      } catch (e2) { console.log('  [诊断] 采集失败: ' + (e2 && e2.message)); }
      throw e;
    }
    const auditCut2 = await waitFor(async function () {
      const a = await api('GET', '/api/audit?limit=100&type=auto-resume');
      return a.items.some(function (e) { return e.reason === 'cut' && String(e.text || '').indexOf('接下来我会修改') !== -1; }) ? a : null;
    }, 8000, 'cut 追问审计落盘');
    assert(auditCut2.items.some(function (e) { return e.reason === 'cut'; }), '应写 reason=cut 的 auto-resume 审计');
    ok('追问分诊：明显半截（以冒号/逗号等结尾）仍自动发「继续执行」，审计 reason=cut');

    await api('POST', '/api/enhance', { patch: { autoResume: false, resumePhrase: '继续执行', resumeIdle: 8, resumeMax: 3, resumeSkipWords: '' } });
    await page('window.__DBFLOW__.setAll(false); window.__DBFLOW__.clearComposer(); true');

    /* ---------- [22] v1.9.7 通知中心与免打扰时段 ---------- */
    console.log('\n[22] 通知中心与免打扰时段（v1.9.7）');

    // 22a. 默认配置与状态
    let stN = await api('GET', '/api/state');
    assert(stN.notify && stN.notify.enabled !== false && stN.notify.desktop !== false && stN.notify.quietEnabled !== true && stN.notify.quietStart === '22:00' && stN.notify.quietEnd === '08:00', '默认通知配置应齐全: ' + JSON.stringify(stN.notify));
    assert(stN.notify.events && ['login', 'uac', 'missed', 'power', 'automation'].every(function (k) { return stN.notify.events[k] === true; }), '默认五类事件开关应全开: ' + JSON.stringify(stN.notify.events));
    assert(stN.notifications && typeof stN.notifications.unread === 'number' && Array.isArray(stN.notifications.items) && stN.notifications.quietActive === false, '/api/state 应含 notifications 状态: ' + JSON.stringify(stN.notifications));
    ok('/api/state 通知配置默认值（总开关/桌面/免打扰关 22:00–08:00/五类事件开）与 notifications 状态');

    // 22b. config 校验与持久化
    const cfgN = await api('POST', '/api/notify', { action: 'config', patch: { quietStart: '23:30', quietEnd: '07:15', quietEnabled: true } });
    assert(cfgN.ok === true && cfgN.notify.quietStart === '23:30' && cfgN.notify.quietEnd === '07:15' && cfgN.notify.quietEnabled === true, 'config 应更新免打扰时段: ' + JSON.stringify(cfgN.notify));
    let badT = null;
    try { await api('POST', '/api/notify', { action: 'config', patch: { quietStart: '25:99' } }); } catch (e) { badT = e; }
    assert(badT && badT.status === 400 && /HH:MM/.test(badT.message || ''), '非法时间应 400 拒绝: ' + (badT && badT.message));
    let badAct = null;
    try { await api('POST', '/api/notify', { action: 'nope' }); } catch (e) { badAct = e; }
    assert(badAct && badAct.status === 400, '未知通知操作应 400 拒绝');
    stN = await api('GET', '/api/state');
    assert(stN.notify.quietStart === '23:30' && stN.notify.quietEnd === '07:15' && stN.notify.quietEnabled === true, '非法更新不应改动已保存配置: ' + JSON.stringify(stN.notify));
    await api('POST', '/api/notify', { action: 'config', patch: { quietEnabled: false, quietStart: '22:00', quietEnd: '08:00' } });
    ok('通知配置：更新免打扰时段持久化；非法 HH:MM / 未知操作返回 400 且不改动已保存配置');

    // 22c. 页面桌面通知可用 → 弹桌面并记录
    const notiChk = await page('(function(){window.__e2eNotes=[];window.__e2eOrigNotification=window.Notification;window.Notification=function(t,o){window.__e2eNotes.push({t:t,b:(o&&o.body)||""});this.close=function(){};};return typeof window.Notification;})()');
    assert(notiChk === 'function', '页面应可 stub Notification: ' + notiChk);
    await api('POST', '/api/notify', { action: 'clear' });
    const tOk = await api('POST', '/api/notify', { action: 'test', text: 'E2E 桌面通知成功' });
    assert(tOk.ok === true && tOk.recorded === true && tOk.desktop === true && tOk.quiet === false && tOk.reason === 'ok', '测试通知应弹桌面成功: ' + JSON.stringify(tOk));
    await sleep(120);
    const notesOk = JSON.parse(await page('JSON.stringify(window.__e2eNotes)'));
    assert(notesOk.length >= 1 && notesOk[notesOk.length - 1].b.indexOf('E2E 桌面通知成功') !== -1 && notesOk[notesOk.length - 1].t === '豆Flow', '页面应收到桌面通知: ' + JSON.stringify(notesOk));
    stN = await api('GET', '/api/state');
    assert(stN.notifications.unread >= 1 && stN.notifications.items[0].text.indexOf('E2E 桌面通知成功') !== -1 && stN.notifications.items[0].desktop === true, '通知应记入面板并标 desktop=true: ' + JSON.stringify(stN.notifications.items[0]));
    assert(logs.some(function (l) { return /\[通知\] 已弹桌面通知：E2E 桌面通知成功/.test(l); }), '应写已弹桌面通知日志');
    ok('页面桌面通知可用：/api/notify test 弹桌面通知（new Notification("豆Flow")）并记入面板，日志写入');

    // 22d. 桌面通知不可用 → 降级面板
    await page('window.Notification=function(){throw new Error("not allowed");}; true');
    const tDown = await api('POST', '/api/notify', { action: 'test', text: 'E2E 降级面板通知' });
    assert(tDown.ok === true && tDown.recorded === true && tDown.desktop === false && tDown.reason === 'ok', '桌面不可用应降级记录: ' + JSON.stringify(tDown));
    stN = await api('GET', '/api/state');
    assert(stN.notifications.items[0].text.indexOf('E2E 降级面板通知') !== -1 && stN.notifications.items[0].desktop === false && stN.notifications.unread >= 2, '降级通知应出现在面板列表且 desktop=false: ' + JSON.stringify(stN.notifications.items[0]));
    assert(logs.some(function (l) { return /\[通知\] 桌面通知不可用，已记入面板：E2E 降级面板通知/.test(l); }), '应写降级日志');
    ok('页面桌面通知不可用：自动降级记入面板（desktop=false）不阻塞不丢通知');

    // 22e. 免打扰时段（覆盖当前时间 ±5 分钟）+ 紧急穿透
    const hmOf = function (ms) { const d = new Date(ms); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
    const qsNow = hmOf(Date.now() - 5 * 60000), qeNow = hmOf(Date.now() + 5 * 60000);
    await page('window.__e2eNotes=[];window.Notification=function(t,o){window.__e2eNotes.push({t:t,b:(o&&o.body)||""});this.close=function(){};}; true');
    await api('POST', '/api/notify', { action: 'config', patch: { quietEnabled: true, quietStart: qsNow, quietEnd: qeNow } });
    stN = await api('GET', '/api/state');
    assert(stN.notifications.quietActive === true, '当前应处于免打扰时段: ' + JSON.stringify({ qs: qsNow, qe: qeNow, quietActive: stN.notifications.quietActive }));
    const tQuiet = await api('POST', '/api/notify', { action: 'test', text: 'E2E 免打扰普通通知' });
    assert(tQuiet.ok === true && tQuiet.recorded === true && tQuiet.quiet === true && tQuiet.desktop === false && tQuiet.reason === 'quiet', '免打扰普通通知应仅记面板: ' + JSON.stringify(tQuiet));
    await sleep(120);
    let notesQ = JSON.parse(await page('JSON.stringify(window.__e2eNotes)'));
    assert(notesQ.length === 0, '免打扰时段不应调用页面桌面通知: ' + JSON.stringify(notesQ));
    const tUrgent = await api('POST', '/api/notify', { action: 'test', text: 'E2E 免打扰紧急通知', urgent: true });
    assert(tUrgent.ok === true && tUrgent.recorded === true && tUrgent.desktop === true && tUrgent.quiet === false && tUrgent.reason === 'urgent-quiet', '紧急通知应穿透免打扰: ' + JSON.stringify(tUrgent));
    await sleep(120);
    notesQ = JSON.parse(await page('JSON.stringify(window.__e2eNotes)'));
    assert(notesQ.length === 1 && notesQ[0].b.indexOf('E2E 免打扰紧急通知') !== -1, '紧急通知应实际弹桌面: ' + JSON.stringify(notesQ));
    assert(logs.some(function (l) { return /\[通知\] 免打扰时段，仅记入面板：E2E 免打扰普通通知/.test(l); }), '应写免打扰仅记面板日志');
    await api('POST', '/api/notify', { action: 'config', patch: { quietEnabled: false, quietStart: '22:00', quietEnd: '08:00' } });
    ok('免打扰时段：普通通知不弹桌面仅记面板（quiet=true），紧急通知（UAC/登录失效）穿透并弹出');

    // 22f. 事件开关与总开关
    await api('POST', '/api/notify', { action: 'clear' });
    await api('POST', '/api/notify', { action: 'config', patch: { events: { automation: false } } });
    const tOffEv = await api('POST', '/api/notify', { action: 'test', text: '事件关闭不应记录' });
    assert(tOffEv.ok === false && tOffEv.recorded === false && tOffEv.reason === 'event-off', '事件开关关闭应跳过: ' + JSON.stringify(tOffEv));
    stN = await api('GET', '/api/state');
    assert(stN.notifications.items.length === 0, '事件关闭时不应记录通知');
    await api('POST', '/api/notify', { action: 'config', patch: { events: { automation: true } } });
    await api('POST', '/api/notify', { action: 'config', patch: { enabled: false } });
    const tOffAll = await api('POST', '/api/notify', { action: 'test', text: '总开关关闭不应记录' });
    assert(tOffAll.ok === false && tOffAll.recorded === false && tOffAll.reason === 'disabled', '总开关关闭应跳过: ' + JSON.stringify(tOffAll));
    stN = await api('GET', '/api/state');
    assert(stN.notify.enabled === false && stN.notifications.items.length === 0, '总开关关闭时不应记录通知');
    await api('POST', '/api/notify', { action: 'config', patch: { enabled: true, desktop: true, quietEnabled: false, quietStart: '22:00', quietEnd: '08:00', events: { login: true, uac: true, missed: true, power: true, automation: true } } });
    await page('window.__e2eNotes=[];window.Notification=function(t,o){window.__e2eNotes.push({t:t,b:(o&&o.body)||""});this.close=function(){};}; true');
    ok('事件开关（automation=false → event-off）与总开关关闭（disabled）均不记录不弹桌面，恢复后正常');

    // 22g. UI：首页通知中心卡片、悬浮球未读角标、顶部提示条
    await api('POST', '/api/notify', { action: 'test', text: 'E2E 面板角标通知一' });
    await api('POST', '/api/notify', { action: 'test', text: 'E2E 面板角标通知二' });
    await page('window.__DBFLOW__.openPanel(); window.__DBFLOW__.setTab("home"); window.__DBFLOW__.refresh(); true');
    await waitFor(async function () {
      return await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;var h=sr.querySelector("[data-el=home-notify]");var f=sr.querySelector(".dd-fab");var nb=f&&f.querySelector(".dd-fab-n");var ab=sr.querySelector(".dd-alert");return !!h && h.textContent.indexOf("通知中心")!==-1 && h.textContent.indexOf("未读 2")!==-1 && h.textContent.indexOf("E2E 面板角标通知二")!==-1 && !!f && f.classList.contains("has-notice") && !!nb && nb.textContent==="2" && !!ab && ab.classList.contains("show") && ab.textContent.indexOf("2 条未读通知")!==-1 && ab.textContent.indexOf("全部已读")!==-1;})()');
    }, 8000, '首页通知卡片/悬浮球角标/顶部未读提示条');
    ok('界面：首页通知中心卡片显示未读 2 与最近通知、悬浮球显示未读角标 2、顶部提示条提示「2 条未读通知」并带全部已读');

    // 22h. 设置页通知与免打扰时段渲染 + 界面操作
    await page('window.__DBFLOW__.setTab("settings"); window.__DBFLOW__.refresh(); true');
    await waitFor(async function () {
      return await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;var c=sr.querySelector("[data-el=notify-config]");if(!c)return false;var qs=c.querySelector("#dd-notify-qs");var qe=c.querySelector("#dd-notify-qe");var st=c.querySelector("[data-el=notify-state]");return !!qs && !!qe && qs.value==="22:00" && qe.value==="08:00" && !!c.querySelector("[data-act=notify-toggle][data-key=enabled]") && !!c.querySelector("[data-act=notify-toggle][data-key=desktop]") && !!c.querySelector("[data-act=notify-toggle][data-key=quietEnabled]") && !!c.querySelector("[data-act=notify-event][data-cat=automation]") && !!st && st.textContent.indexOf("未读 2")!==-1 && st.textContent.indexOf("当前未在免打扰时段")!==-1 && c.querySelectorAll("[data-notify-id]").length===2;})()');
    }, 8000, '设置页通知与免打扰时段渲染');
    ok('界面：设置页「通知与免打扰时段」渲染（总开关/桌面/免打扰/五类事件/时间输入/未读 2/2 条通知列表）');

    // 单条已读（未读 2 → 1）
    await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;var c=sr.querySelector("[data-el=notify-config]");c.querySelector("[data-act=notify-read]").click();return true;})()');
    await waitFor(async function () { return (await api('GET', '/api/state')).notifications.unread === 1; }, 6000, '界面单条已读后未读 1');
    ok('界面：「已读」按钮单条标记已读（未读 2 → 1）');

    // 桌面通知开关切换（关→开）；每次点击前等待界面重渲染出对应勾选状态
    await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;sr.querySelector("[data-el=notify-config] [data-act=notify-toggle][data-key=desktop]").click();return true;})()');
    await waitFor(async function () { return (await api('GET', '/api/state')).notify.desktop === false; }, 6000, '界面关闭桌面通知');
    await waitFor(async function () {
      return await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;var el=sr.querySelector("[data-el=notify-config] [data-act=notify-toggle][data-key=desktop]");return !!el && el.checked === false;})()');
    }, 6000, '桌面通知开关渲染为关闭');
    await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;sr.querySelector("[data-el=notify-config] [data-act=notify-toggle][data-key=desktop]").click();return true;})()');
    await waitFor(async function () { return (await api('GET', '/api/state')).notify.desktop === true; }, 6000, '界面重新开启桌面通知');
    ok('界面：设置页「桌面通知」开关切换（关 → state.desktop=false，再开 → true）');

    // 修改并保存免打扰时段
    await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;sr.querySelector("#dd-notify-qs").value="21:30";sr.querySelector("#dd-notify-qe").value="06:45";sr.querySelector("[data-act=notify-save]").click();return true;})()');
    await waitFor(async function () { const st = await api('GET', '/api/state'); return st.notify.quietStart === '21:30' && st.notify.quietEnd === '06:45'; }, 6000, '界面保存免打扰时段');
    ok('界面：设置页修改并保存免打扰时段（21:30–06:45）持久化到 /api/state');

    // 界面发送测试通知 → 桌面 stub 成功 → 面板未读变 2
    await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;sr.querySelector("#dd-notify-test").value="E2E 界面测试通知";sr.querySelector("[data-act=notify-test]").click();return true;})()');
    await waitFor(async function () {
      const st = await api('GET', '/api/state');
      return st.notifications.items[0] && st.notifications.items[0].text === 'E2E 界面测试通知' && st.notifications.items[0].desktop === true && st.notifications.items[0].read === false && st.notifications.unread === 2 && st.notify.quietStart === '21:30';
    }, 6000, '界面发送测试通知成功');
    ok('界面：「发送测试通知」按钮发出通知（desktop=true，未读变 2）');

    // 全部已读 → 角标与提示条消失
    await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;sr.querySelector("[data-el=notify-config] [data-act=notify-read-all]").click();return true;})()');
    await waitFor(async function () {
      return await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;var f=sr.querySelector(".dd-fab");var ab=sr.querySelector(".dd-alert");return !!f && !f.classList.contains("has-notice") && (!ab || ab.textContent.indexOf("未读通知")===-1);})()') && (await api('GET', '/api/state')).notifications.unread === 0;
    }, 7000, '全部已读后角标与未读提示条清除');
    ok('界面：全部已读后未读归零，悬浮球角标与顶部未读提示条同步消失');

    // 清空通知
    await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;sr.querySelector("[data-el=notify-config] [data-act=notify-clear]").click();return true;})()');
    await waitFor(async function () {
      const st = await api('GET', '/api/state');
      return st.notifications.items.length === 0 && await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;var c=sr.querySelector("[data-el=notify-config]");return !!c && c.textContent.indexOf("暂无通知记录")!==-1;})()');
    }, 6000, '清空通知后列表为空');
    ok('界面：「清空通知」清空列表并显示「暂无通知记录」');

    // 22i. 自动化 notify 步骤走统一通知中心（返回结构化结果 + 面板记录）
    await api('POST', '/api/notify', { action: 'clear' });
    const nsRes = await daemon.notifyStep('E2E 自动化 notify 步骤');
    assert(nsRes && nsRes.ok === true && nsRes.desktop === true && nsRes.quiet === false && nsRes.reason === 'ok', 'notifyStep 应返回结构化成功结果: ' + JSON.stringify(nsRes));
    stN = await api('GET', '/api/state');
    assert(stN.notifications.items.length === 1 && stN.notifications.items[0].text === 'E2E 自动化 notify 步骤' && stN.notifications.items[0].category === 'automation', '自动化 notify 步骤应记入面板: ' + JSON.stringify(stN.notifications.items));
    ok('自动化 notify 步骤：经统一通知中心（结构化结果 ok/desktop/quiet/reason）并记入面板');

    // 清理：恢复通知默认配置与页面 Notification
    await api('POST', '/api/notify', { action: 'config', patch: { enabled: true, desktop: true, quietEnabled: false, quietStart: '22:00', quietEnd: '08:00', events: { login: true, uac: true, missed: true, power: true, automation: true } } });
    await api('POST', '/api/notify', { action: 'clear' });
    await page('(function(){if(window.__e2eOrigNotification)window.Notification=window.__e2eOrigNotification;try{delete window.__e2eOrigNotification;delete window.__e2eNotes;}catch(e){}return true;})()');

    /* ---------- [23] v1.9.8 输入辅助：短语分组/搜索/变量/导入导出 + 暂存排序/搜索 ---------- */
    console.log('\n[23] 输入辅助：短语分组/搜索/变量/导入导出 + 暂存排序/搜索（v1.9.8）');

    // 23a. 短语分组持久化 + 分组汇总（纯函数经 API 数据）
    var preState = await api('GET', '/api/state');
    for (var pi = 0; pi < preState.phrases.length; pi++) {
      await api('POST', '/api/phrases', { action: 'delete', id: preState.phrases[pi].id });
    }
    await api('POST', '/api/phrases', { action: 'add', title: '早会问候', text: '早上好 {{date}} {{weekday}}', group: '工作' });
    await api('POST', '/api/phrases', { action: 'add', title: '晚安', text: '晚安，好梦', group: '生活' });
    await api('POST', '/api/phrases', { action: 'add', title: '日报', text: '今日完成\n明日计划', group: '工作' });
    var phState = await api('GET', '/api/state');
    assert(phState.phrases.length === 3, '应有 3 条短语');
    assert(phState.phrases.filter(function (p) { return p.group === '工作'; }).length === 2, '工作分组应有 2 条');
    assert(phState.phrases.every(function (p) { return !!p.group; }), '所有短语都应有 group 字段');
    ok('短语分组：add 带 group 持久化，旧数据补齐 group 字段');

    // 23b. 变量渲染：插入带 {{date}} {{weekday}} 的短语时按当前时间替换（页面侧 pgRenderPhraseText）
    await page('window.__DBFLOW__.setTab("enhance"); true');
    await waitFor(async function () {
      return await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;return !!sr.querySelector("[data-el=phrase-tools]");})()');
    }, 5000, '短语工具区渲染');
    var uiCheck = await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;var t=sr.querySelector("[data-el=phrase-tools]");return JSON.stringify({groups:t.querySelectorAll("[data-act=phrase-group]").length,hasSearch:!!t.querySelector("#dd-phrase-q"),hasExport:!!t.querySelector("[data-act=phrase-export]"),hasImport:!!t.querySelector("#dd-phrase-import-file"),hasVarHint:t.textContent.indexOf("{{date}}")!==-1});})()');
    var uiObj = JSON.parse(uiCheck);
    assert(uiObj.groups >= 3 && uiObj.hasSearch && uiObj.hasExport && uiObj.hasImport && uiObj.hasVarHint, '短语工具区应含分组 chips/搜索/导入导出/变量提示: ' + uiCheck);
    ok('界面：短语分组 chips + 搜索框 + 导入导出按钮 + 变量提示齐全');

    // 23c. 点分组 chip 过滤：点「生活」后列表只剩晚安
    await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;var btns=sr.querySelectorAll("[data-act=phrase-group]");for(var i=0;i<btns.length;i++){if(btns[i].getAttribute("data-group")==="生活"){btns[i].click();return true;}}return false;})()');
    await waitFor(async function () {
      return await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;var items=sr.querySelectorAll("[data-el=phrase-tools] [data-act=phrase-use]");return items.length===1;})()');
    }, 4000, '分组过滤后仅 1 条');
    var filteredTitle = await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;return sr.querySelector("[data-el=phrase-tools] .dd-item-title").textContent;})()');
    assert(filteredTitle.indexOf('晚安') !== -1, '生活分组过滤后应剩晚安');
    ok('界面：点分组 chip 过滤短语列表');

    // 23d. 变量渲染 API + 插入：渲染结果与服务端纯函数一致
    var rendered = await api('POST', '/api/phrases/render', { text: '日期 {{date}} 星期 {{weekday}} 未知 {{nope}}', vars: { date: '2026-12-21', weekday: '周日' } });
    assert(rendered.text === '日期 2026-12-21 星期 周日 未知 {{nope}}', '渲染应替换已知变量、保留未知变量: ' + JSON.stringify(rendered));
    ok('变量渲染 API：已知变量替换、未知变量原样保留');

    // 23e. 导出：返回 dbflow-phrases/v1 格式，不含内部 id
    var exp = await api('POST', '/api/phrases/export', {});
    assert(exp.format === 'dbflow-phrases/v1' && exp.version === 1 && exp.count === 3, '导出格式与计数正确: ' + JSON.stringify(exp).slice(0, 200));
    assert(exp.items.every(function (x) { return !('id' in x) && !!x.group; }), '导出项不含内部 id 且含 group');
    ok('导出 JSON：dbflow-phrases/v1 格式、计数正确、不含内部 id');

    // 23f. 导入：追加去重（再导入自身导出，不应新增）
    var afterImport = await api('POST', '/api/phrases', { action: 'import', payload: exp });
    assert(afterImport.length === 3, '导入自身导出应全部跳过（去重）: ' + afterImport.length);
    // 导入新条目（含新分组）
    var afterImport2 = await api('POST', '/api/phrases', { action: 'import', payload: { items: [{ title: '新短语', text: '新的内容', group: '临时' }] } });
    assert(afterImport2.length === 4 && afterImport2.some(function (p) { return p.group === '临时'; }), '导入新条目应追加并带新分组');
    ok('导入 JSON：重复项跳过、新条目按分组追加');

    // 23g. 暂存排序 + 搜索：构造 3 条暂存，验证搜索与排序（页面侧与服务端纯函数等价）
    for (var si = 0; si < preState.staged.length; si++) {
      await api('POST', '/api/staged', { action: 'delete', id: preState.staged[si].id });
    }
    await api('POST', '/api/staged', { action: 'push', text: '甲任务草稿', conversation: '/chat/b' });
    await sleep(20);
    await api('POST', '/api/staged', { action: 'push', text: '乙任务草稿', conversation: '/chat/a' });
    await sleep(20);
    await api('POST', '/api/staged', { action: 'push', text: '丙任务草稿', conversation: '/chat/a' });
    var ss = await api('GET', '/api/state');
    assert(ss.staged.length === 3, '应有 3 条暂存');
    // 页面侧排序下拉：切到 oldest，检查第一条应为甲（最早）。注：面板 remote 状态由 5 秒兜底同步刷新，等待窗口须大于一个同步周期
    await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;var sel=sr.querySelector("#dd-staged-sort");if(!sel)return false;sel.value="oldest";sel.dispatchEvent(new Event("change",{bubbles:true}));return true;})()');
    await waitFor(async function () {
      return await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;var c=sr.querySelector("[data-el=staged-tools]");return c && c.textContent.indexOf("甲任务草稿")!==-1;})()');
    }, 9000, '暂存排序渲染');
    var firstOldest = await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;return sr.querySelector("[data-el=staged-tools] .dd-item-title").textContent;})()');
    assert(firstOldest.indexOf('甲任务草稿') !== -1, '最早优先时第一条应为甲: ' + firstOldest);
    ok('界面：暂存排序下拉切换（最早优先）生效');

    // 23h. 暂存搜索：回车搜索「乙」，列表仅剩 1 条
    await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;var inp=sr.querySelector("#dd-staged-q");inp.value="乙";inp.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}));return true;})()');
    await waitFor(async function () {
      return await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;return sr.querySelectorAll("[data-el=staged-tools] [data-act=staged-send]").length===1;})()');
    }, 9000, '暂存搜索过滤');
    ok('界面：暂存搜索框回车过滤（命中 1 条）');

    // 清理：恢复短语/暂存为空，避免影响 [18]
    var cleanState = await api('GET', '/api/state');
    for (var ci = 0; ci < cleanState.phrases.length; ci++) {
      await api('POST', '/api/phrases', { action: 'delete', id: cleanState.phrases[ci].id });
    }
    for (var cj = 0; cj < cleanState.staged.length; cj++) {
      await api('POST', '/api/staged', { action: 'delete', id: cleanState.staged[cj].id });
    }

    /* ---------- [24] v1.9.9 模型标签与主备降级 ---------- */
    console.log('\n[24] 模型标签与主备降级（v1.9.9）');

    // 24a. add 带 tags + backupOrder 持久化（API 层）
    var mState0 = await api('GET', '/api/state');
    var tagAdded = await api('POST', '/api/models', { action: 'add', name: '测试模型Z', tags: '工作, 推理, 工作', backupOrder: 3 });
    var zModel = tagAdded.find(function (m) { return m.name === '测试模型Z'; });
    assert(zModel && zModel.tags.length === 2 && zModel.tags[0] === '工作' && zModel.tags[1] === '推理', 'add 应带去重标签: ' + JSON.stringify(zModel));
    assert(zModel.backupOrder === 3, 'add 应带 backupOrder=3');
    ok('模型 add：tags 去重 + backupOrder 持久化');

    // 24b. backup 设备用序号（重复序号交换）+ 取消主用
    var pModel = tagAdded.find(function (m) { return m.primary; });
    var afterBackup = await api('POST', '/api/models', { action: 'backup', id: zModel.id, order: 1 });
    var zb = afterBackup.find(function (m) { return m.id === zModel.id; });
    assert(zb.backupOrder === 1 && zb.primary === false, 'backup 应设序号 1 且取消主用');
    var order1Count = afterBackup.filter(function (m) { return (m.backupOrder || 0) === 1; }).length;
    assert(order1Count === 1, '备用序号 1 应唯一（重复被交换）');
    ok('模型 backup：序号唯一（交换去重）且取消主用');

    // 24c. decide 降级决策：基于页面扫描（mock 页含 豆包 Seed 1.6 等），不调官方 API
    var decide = await api('POST', '/api/models', { action: 'decide' });
    assert(decide && Array.isArray(decide.chain) && typeof decide.reason === 'string', 'decide 应返回链与说明: ' + JSON.stringify(decide).slice(0, 200));
    assert(decide.chain.some(function (x) { return x.role === 'primary'; }), '链中应含主用角色');
    ok('降级检查 API：基于页面扫描返回决策链与如实说明');

    // 24d. UI：模型面板渲染标签 chips / 设备用按钮 / 降级检查按钮 + 结果面板
    await page('window.__DBFLOW__.setTab("models"); true');
    await waitFor(async function () {
      return await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;return !!sr.querySelector("[data-act=mdl-decide]");})()');
    }, 5000, '模型面板渲染');
    var modelUi = await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;return JSON.stringify({tags:sr.querySelectorAll("[data-act=mdl-tag]").length,backup:sr.querySelectorAll("[data-act=mdl-backup]").length,decide:!!sr.querySelector("[data-act=mdl-decide]"),tagInput:!!sr.querySelector("#dd-mdl-tags"),backupLabel:sr.textContent.indexOf("备用")!==-1});})()');
    var modelUiObj = JSON.parse(modelUi);
    assert(modelUiObj.tags >= 2 && modelUiObj.backup >= 1 && modelUiObj.decide && modelUiObj.tagInput && modelUiObj.backupLabel, '模型面板应含标签 chips/设备用/降级检查/标签输入/备用标识: ' + modelUi);
    ok('界面：模型标签 chips + 设备用按钮 + 降级检查按钮 + 标签输入 + 备用标识齐全');

    // 24e. UI：点降级检查显示结果面板（reason）
    await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;var b=sr.querySelector("[data-act=mdl-decide]");b.click();return true;})()');
    await waitFor(async function () {
      return await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;return sr.textContent.indexOf("降级检查")!==-1 && sr.textContent.indexOf("主用模型")!==-1;})()');
    }, 5000, '降级检查结果面板渲染');
    ok('界面：降级检查显示结果面板与决策说明');

    // 24f. UI：点标签 chip 过滤模型列表
    await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;var btns=sr.querySelectorAll("[data-act=mdl-tag]");for(var i=0;i<btns.length;i++){if(btns[i].getAttribute("data-tag")==="推理"){btns[i].click();return true;}}return false;})()');
    await waitFor(async function () {
      return await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;return sr.querySelectorAll("[data-act=mdl-primary]").length>=1;})()');
    }, 4000, '标签过滤后渲染');
    ok('界面：点标签 chip 过滤模型列表');

    // 24g. v1.9.10 UI：模型条目标签编辑（内联输入保存后标签 chips 出现）
    await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;var bs=sr.querySelectorAll("[data-act=mdl-tags]");if(!bs.length)return false;bs[bs.length-1].click();return true;})()');
    await waitFor(async function () {
      return await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;return !!sr.querySelector("#dd-mdl-tags-edit");})()');
    }, 4000, '标签内联编辑框渲染');
    await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;var inp=sr.querySelector("#dd-mdl-tags-edit");inp.value="快答, 英文";var b=sr.querySelector("[data-act=mdl-tags-save]");b.click();return true;})()');
    await waitFor(async function () {
      var st = await api('GET', '/api/state');
      return st.models.some(function (m) { return m.name === '测试模型Z' && Array.isArray(m.tags) && m.tags.indexOf('快答') >= 0 && m.tags.indexOf('英文') >= 0; });
    }, 5000, '保存模型标签持久化');
    ok('界面：模型条目标签内联编辑保存后持久化');

    // 清理：删除测试模型，恢复备用序号，避免影响 [18] 与默认态
    var cleanModels = await api('GET', '/api/state');
    for (var cm = 0; cm < cleanModels.models.length; cm++) {
      if (cleanModels.models[cm].name === '测试模型Z') await api('POST', '/api/models', { action: 'delete', id: cleanModels.models[cm].id });
    }
    await page('window.__DBFLOW__.setTab("home"); true');

    /* ---------- [25] v1.10 停更自愈防误触发信号 + 事件驱动页面增强 ---------- */
    console.log('\n[25] 停更自愈防误触发信号 + 事件驱动页面增强（v1.10）');
    await page('window.__DBFLOW__.clearComposer(); window.__DBFLOW__.setAll(false); true');

    // 25a. autoEnhanceTick 空闲时产出 liveTicking=false / currentBusy=false
    const tickIdle = JSON.parse(await page('JSON.stringify(window.__DBFLOW__.autoEnhanceTick(0))'));
    assert(tickIdle && tickIdle.liveTicking === false && tickIdle.currentBusy === false, '空闲时应 liveTicking=false currentBusy=false: ' + JSON.stringify(tickIdle).slice(0, 200));
    ok('autoEnhanceTick 产出 liveTicking / currentBusy，空闲时均为 false');

    // 25b. 侧边栏 loading 属于「别的会话」→ running=true 但 currentBusy=false（不触发停更重载）
    await page('(function(){var it=document.createElement("div");it.id="e2e-other-load";it.setAttribute("data-testid","conversation-list-v2-item");it.setAttribute("data-conversation-id","otherconv1");it.style.cssText="display:flex;align-items:center;width:120px;height:24px";var a=document.createElement("a");a.setAttribute("href","/chat/otherconv1");a.style.cssText="display:flex;align-items:center;width:120px;height:24px";var sp=document.createElement("span");sp.setAttribute("data-testid","conversation-list-v2-status-loading");sp.style.cssText="display:inline-block;width:16px;height:16px";a.appendChild(sp);it.appendChild(a);(document.querySelector("aside.sidebar")||document.querySelector("aside")||document.body).appendChild(it);return true;})()');
    const tickOther = JSON.parse(await page('JSON.stringify(window.__DBFLOW__.autoEnhanceTick(0))'));
    assert(tickOther.running === true && tickOther.currentBusy === false, '别的会话在跑时 running=true 但 currentBusy=false: ' + JSON.stringify(tickOther).slice(0, 220));
    await page('(function(){var it=document.getElementById("e2e-other-load");if(it)it.remove();return true;})()');
    ok('别的会话在跑：running=true 但 currentBusy=false（当前页自身空闲，不触发停更重载）');

    // 25c. 当前会话「已处理 X 分 Y 秒」递增 → liveTicking=true 且 currentBusy=true
    await page('(function(){var t=document.getElementById("transcript");t.innerHTML="";var u=document.createElement("div");u.className="message-item";u.setAttribute("data-message-role","user");u.textContent="开始任务";t.appendChild(u);var d=document.createElement("div");d.className="message-item";d.setAttribute("data-message-role","assistant");d.id="e2e-timer-msg2";d.textContent="已处理 0 分 2 秒 正在执行";t.appendChild(d);return true;})()');
    await page('window.__DBFLOW__.autoEnhanceTick(0); true');
    await sleep(320);
    await page('(function(){var d=document.getElementById("e2e-timer-msg2");d.textContent="已处理 0 分 3 秒 正在执行";return true;})()');
    const tickRun = JSON.parse(await page('JSON.stringify(window.__DBFLOW__.autoEnhanceTick(0))'));
    assert(tickRun.liveTicking === true && tickRun.currentBusy === true, '计时递增时应 liveTicking=true currentBusy=true: ' + JSON.stringify(tickRun).slice(0, 220));
    ok('当前会话计时递增：liveTicking=true、currentBusy=true（长任务静默段不会被判停更重载）');
    await page('(function(){var d=document.getElementById("e2e-timer-msg2");if(d)d.remove();return true;})()');
    await page('window.__DBFLOW__.autoEnhanceTick(0); true');

    // 25e. v1.10.1 真机修复：「已处理 X 小时 Y 分 Z 秒」超过 1 小时后的计时写法也要识别递增；仅计时变化时进展指纹不变
    await page('(function(){var t=document.getElementById("transcript");var u=document.createElement("div");u.className="message-item";u.setAttribute("data-message-role","user");u.textContent="长任务";t.appendChild(u);var d=document.createElement("div");d.className="message-item";d.id="e2e-timer-hour";d.setAttribute("data-message-role","assistant");d.textContent="已处理 1 小时 2 分 3 秒 正在执行";t.appendChild(d);return true;})()');
    const tickH0 = JSON.parse(await page('JSON.stringify(window.__DBFLOW__.autoEnhanceTick(0))'));
    assert(tickH0.liveTicking === false, '首次出现计时为基线（尚未递增）: ' + JSON.stringify(tickH0).slice(0, 200));
    assert(typeof tickH0.progress === 'string' && tickH0.progress.indexOf(':') > 0, '应产出进展指纹 len:hash: ' + JSON.stringify(tickH0.progress));
    await sleep(320);
    await page('(function(){var d=document.getElementById("e2e-timer-hour");d.textContent="已处理 1 小时 2 分 4 秒 正在执行";return true;})()');
    const tickH1 = JSON.parse(await page('JSON.stringify(window.__DBFLOW__.autoEnhanceTick(0))'));
    assert(tickH1.liveTicking === true && tickH1.currentBusy === true && tickH1.running === true, '「1 小时 2 分 3 秒→4 秒」递增应 liveTicking=true / currentBusy=true: ' + JSON.stringify(tickH1).slice(0, 240));
    assert(tickH1.progress === tickH0.progress, '仅计时变化时进展指纹应保持稳定（' + tickH0.progress + ' vs ' + tickH1.progress + '）');
    await page('(function(){var d=document.getElementById("e2e-timer-hour");d.textContent="已处理 1 小时 2 分 4 秒 正在执行 新步骤";return true;})()');
    const tickH2 = JSON.parse(await page('JSON.stringify(window.__DBFLOW__.autoEnhanceTick(0))'));
    assert(tickH2.progress !== tickH1.progress, '内容变化时进展指纹应改变: ' + tickH1.progress + ' vs ' + tickH2.progress);
    ok('长任务计时超过 1 小时（已处理 X 小时 Y 分 Z 秒）仍识别为运行中，进展指纹剔除整段计时且内容变化会更新');
    await page('(function(){var d=document.getElementById("e2e-timer-hour");if(d)d.remove();return true;})()');
    await page('window.__DBFLOW__.autoEnhanceTick(0); true');

    // 25d. 事件驱动页面增强：移除输入框增强条后由 DOM 变更回调（去抖 220ms）迅速挂回，不等 2000ms 兜底心跳
    await api('POST', '/api/enhance', { patch: { stagedPrompt: true, quickPhrases: true } });
    await waitFor(async function () { return await page('!!document.getElementById("dbflow-composer-bar")'); }, 7000, '输入框增强条出现（等待远程同步）');
    const readdMs = [];
    for (let t = 0; t < 3; t++) {
      const t0 = Date.now();
      await page('(function(){var b=document.getElementById("dbflow-composer-bar");if(b)b.remove();return true;})()');
      await waitFor(async function () { return await page('!!document.getElementById("dbflow-composer-bar")'); }, 1800, '增强条经事件回调重新挂回');
      readdMs.push(Date.now() - t0);
      await sleep(120);
    }
    assert(readdMs.some(function (v) { return v < 900; }), '至少一次在 900ms 内重新挂回（说明走事件去抖而非 2000ms 兜底心跳）: ' + readdMs.join(','));
    ok('事件驱动页面增强：输入框增强条被移除后经 MutationObserver 去抖迅速恢复（' + readdMs.join('/') + ' ms）');

    /* ---------- [26] v1.10 悬浮球可拖动（位置记忆 · 面板越界夹紧 · 还原） ---------- */
    console.log('\n[26] 悬浮球可拖动（位置记忆 · 面板越界夹紧 · 还原）');
    const dragFab = async function (tx, ty) {
      await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;var f=sr.querySelector(".dd-fab");var r=f.getBoundingClientRect();var opt={bubbles:true,pointerId:1,isPrimary:true,pointerType:"mouse",button:0};f.dispatchEvent(new PointerEvent("pointerdown",Object.assign({clientX:r.left+20,clientY:r.top+20},opt)));document.dispatchEvent(new PointerEvent("pointermove",Object.assign({clientX:' + tx + ',clientY:' + ty + '},opt)));document.dispatchEvent(new PointerEvent("pointerup",Object.assign({clientX:' + tx + ',clientY:' + ty + '},opt)));return true;})()');
      await sleep(80);
    };
    const fabPos0 = JSON.parse(await page('JSON.stringify(window.__DBFLOW__.getFabPos())'));
    assert(fabPos0.custom === false && fabPos0.right === '18px' && fabPos0.bottom === '18px', '默认悬浮球在右下角 18px: ' + JSON.stringify(fabPos0));

    // 26a. 拖动到页面中部：位置更新、持久化到 localStorage、球落在目标处（跟随指针偏移 20px）
    await dragFab(200, 300);
    const fabPos1 = JSON.parse(await page('JSON.stringify(window.__DBFLOW__.getFabPos())'));
    assert(fabPos1.custom === true && fabPos1.saved && typeof fabPos1.saved.right === 'number' && typeof fabPos1.saved.bottom === 'number', '拖动后位置应保存: ' + JSON.stringify(fabPos1));
    const stored1 = JSON.parse(await page('localStorage.getItem("dbflow_fab_pos_v1")'));
    assert(stored1 && stored1.right === fabPos1.saved.right && stored1.bottom === fabPos1.saved.bottom, 'localStorage 应记住悬浮球位置: ' + JSON.stringify(stored1));
    const rect1 = JSON.parse(await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;var r=sr.querySelector(".dd-fab").getBoundingClientRect();return JSON.stringify({l:Math.round(r.left),t:Math.round(r.top),w:Math.round(r.width)});})()'));
    assert(Math.abs(rect1.l - 180) <= 3 && Math.abs(rect1.t - 280) <= 3, '悬浮球应落在拖动目标处（180,280）: ' + JSON.stringify(rect1));
    ok('悬浮球可拖动：拖动后位置生效、写入 localStorage，松手后停在目标位置 ' + rect1.l + ',' + rect1.t);

    // 26b. 拖动后打开面板：面板仍在视口内；球不因面板展开而移动
    await page('window.__DBFLOW__.openPanel(); true');
    await sleep(350);
    const after1 = JSON.parse(await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;var p=sr.querySelector(".dd-panel").getBoundingClientRect();var f=sr.querySelector(".dd-fab").getBoundingClientRect();return JSON.stringify({p:{l:Math.round(p.left),t:Math.round(p.top),r:Math.round(p.right),b:Math.round(p.bottom)},f:{l:Math.round(f.left),t:Math.round(f.top)},vw:window.innerWidth,vh:window.innerHeight});})()'));
    assert(after1.p.l >= 0 && after1.p.t >= 0 && after1.p.r <= after1.vw && after1.p.b <= after1.vh, '拖动后打开的面板应在视口内: ' + JSON.stringify(after1));
    assert(Math.abs(after1.f.l - 180) <= 3 && Math.abs(after1.f.t - 280) <= 3, '面板展开时悬浮球不应移动: ' + JSON.stringify(after1.f));
    ok('拖动后打开面板：面板完整显示在视口内，悬浮球位置不跳动');

    // 26c. 拖到左上角：面板自动改到球下方并夹紧在视口内（不再被裁掉）
    await dragFab(40, 40);
    await sleep(250);
    const after2 = JSON.parse(await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;var p=sr.querySelector(".dd-panel").getBoundingClientRect();var f=sr.querySelector(".dd-fab").getBoundingClientRect();return JSON.stringify({p:{l:Math.round(p.left),t:Math.round(p.top),r:Math.round(p.right),b:Math.round(p.bottom)},f:{l:Math.round(f.left),t:Math.round(f.top)},vw:window.innerWidth,vh:window.innerHeight,pos:sr.querySelector(".dd-panel").style.position});})()'));
    assert(after2.p.l >= 0 && after2.p.t >= 0 && after2.p.r <= after2.vw && after2.p.b <= after2.vh, '拖到左上角后面板仍应在视口内: ' + JSON.stringify(after2));
    assert(after2.f.t <= 60, '悬浮球应留在左上角附近: ' + JSON.stringify(after2.f));
    ok('拖到左上角：面板自动避让（' + after2.pos + ' 定位）并夹紧在视口内，不被裁掉');

    // 26d. 还原默认位置：清除记忆、回到右下角 18px、面板仍正常
    await page('window.__DBFLOW__.closePanel(); window.__DBFLOW__.resetFabPos(); true');
    await sleep(120);
    const fabPos2 = JSON.parse(await page('JSON.stringify(window.__DBFLOW__.getFabPos())'));
    assert(fabPos2.custom === false && fabPos2.right === '18px' && fabPos2.bottom === '18px', '还原后应回到右下角 18px: ' + JSON.stringify(fabPos2));
    assert((await page('localStorage.getItem("dbflow_fab_pos_v1")')) === null, '还原后应清除 localStorage 记忆');
    const fabRectDef = JSON.parse(await page('(function(){var sr=document.querySelector("#dbflow-host").shadowRoot;var f=sr.querySelector(".dd-fab").getBoundingClientRect();return JSON.stringify({r:Math.round(window.innerWidth-f.right),b:Math.round(window.innerHeight-f.bottom)});})()'));
    assert(Math.abs(fabRectDef.r - 18) <= 1 && Math.abs(fabRectDef.b - 18) <= 1, '还原后悬浮球距右/下边应约 18px: ' + JSON.stringify(fabRectDef));
    ok('还原悬浮球位置：清除本地记忆并回到默认右下角 18px');

    /* ---------- [27] v1.10.17 无 <a href> 会话容器兜底 ---------- */
    console.log('\n[27] 待确认会话无 <a href> 时按 data-conversation-id 兜底（v1.10.17）');
    await page('(function(){var box=document.getElementById("more-projects")||document.body;box.style.display="block";var d=document.createElement("div");d.id="v1017-item";d.setAttribute("data-testid","conversation-list-v2-item");d.setAttribute("data-conversation-id","v1017chat1");d.style.display="block";d.innerHTML="<span>无链接会话甲</span><span data-testid=\\"conversation-list-v2-status-pending-confirmation\\">待确认</span>";d.addEventListener("click",function(){window.__v1017Clicked=(window.__v1017Clicked||0)+1;});box.appendChild(d);window.__v1017Clicked=0;return true;})()');
    await waitFor(async function () {
      const q = JSON.parse(await page('JSON.stringify(window.__DBFLOW__.getPendingQueue({expand:false}))'));
      return q.items.some(function (x) { return x.href === '/chat/v1017chat1' && /无链接会话甲/.test(x.title); });
    }, 7000, '无 <a href> 的待确认会话容器应被识别');
    ok('待确认队列：无 <a href> 时按 data-conversation-id 生成 /chat/<id>');
    assert((await page('window.__DBFLOW__.openPendingChat("/chat/v1017chat1")')) === true, '应能打开无 <a> 会话');
    assert((await page('window.__v1017Clicked')) === 1, '应真实点击会话容器');
    assert((await page('window.__DBFLOW__.openPendingChat("/chat/../../evil")')) === false, '非法路径仍必须拒绝');
    ok('openPendingChat：无 <a> 时点击 data-conversation-id 容器，非法路径拒绝');
    await page('(function(){var d=document.getElementById("v1017-item");if(d)d.remove();return true;})()');

    /* ---------- [28] v2.0.0 隐私与权限中心（清单 · 导出 · 清除 · 令牌轮换同步） ---------- */
    console.log('\n[28] v2.0.0 隐私与权限中心');
    const inv = await api('GET', '/api/privacy/inventory');
    assert(Array.isArray(inv.categories) && inv.categories.length >= 6, '清单应覆盖多类本机数据');
    assert(inv.categories.some(function (c) { return c.key === 'runtime' && c.protected === true; }), '运行态应标记受保护');
    assert(!JSON.stringify(inv).includes(token), '清单不得泄露令牌明文');
    ok('隐私清单：分类/敏感/受保护元信息齐全且零令牌明文');

    const privExport = await api('POST', '/api/privacy/export', {});
    assert(privExport.ok === true && /^privacy-export-\d{8}-\d{6}\.zip$/.test(privExport.file) && privExport.sha256.length === 64, '导出应返回 ZIP 元数据与 SHA');
    assert(privExport.includeToken === false, '默认导出不含令牌');
    const dlRes = await fetch('http://127.0.0.1:' + API_PORT + '/api/privacy/download?file=' + encodeURIComponent(privExport.file), { headers: { 'X-DD-Token': token } });
    assert(dlRes.ok && Number(dlRes.headers.get('content-length')) === privExport.size, '导出包下载字节数应一致');
    ok('一键导出与下载：ZIP 元数据、大小与 SHA 闭环');

    await page('window.__DBFLOW__.openPanel(); window.__DBFLOW__.setTab("privacy"); true');
    await waitFor(async function () {
      return await page('!!document.querySelector("#dbflow-host").shadowRoot.querySelector(\'[data-act="privacy-export"]\')');
    }, 7000, '隐私标签渲染');
    const panelTxt = await page('document.querySelector("#dbflow-host").shadowRoot.querySelector(".dd-body").innerText');
    assert(/本机数据清单/.test(panelTxt) && /一键清除/.test(panelTxt) && /轮换本地令牌/.test(panelTxt), '隐私标签应含清单/导出/清除/轮换入口');
    ok('面板隐私标签：清单、导出、令牌轮换与二次确认清除入口齐全');

    // E2E 直接实例化 Daemon（不经 cli.cmdServe），故先放运行态保护哨兵，验证清除不会误删
    const lockSentinel = path.join(HOME_DIR, 'logs', 'daemon.lock');
    const wdSentinel = path.join(HOME_DIR, 'logs', 'watchdog.json');
    fs.writeFileSync(lockSentinel, JSON.stringify({ pid: process.pid, at: Date.now() }));
    fs.writeFileSync(wdSentinel, JSON.stringify({ pid: process.pid, daemonPid: process.pid }));
    const clr = await api('POST', '/api/privacy/clear', { scope: 'logs', confirm: 'CLEAR' });
    assert(clr.ok === true && clr.removed > 0, '日志清除应成功');
    assert(fs.existsSync(lockSentinel) && JSON.parse(fs.readFileSync(lockSentinel, 'utf8')).pid === process.pid, '清除日志不得删除单实例锁');
    assert(fs.existsSync(wdSentinel), '清除日志不得删除看门狗心跳');
    assert((await api('POST', '/api/privacy/clear', { scope: 'audit', confirm: 'no' })).ok === false, '未确认不得清除');
    ok('分类清除：强制 CLEAR 确认且不触碰单实例锁');

    const oldToken = token;
    const rot = await api('POST', '/api/privacy/rotate-token', {});
    assert(rot.ok === true && rot.syncedPages >= 1, '令牌轮换应同步至少一个已注入页面');
    assert(!JSON.stringify(rot).includes(store.token()), '轮换响应不得含明文令牌');
    const newToken = fs.readFileSync(path.join(HOME_DIR, 'token.txt'), 'utf8').trim();
    assert(newToken !== oldToken && newToken.length === 64, 'token.txt 应写入新令牌');
    token = newToken; // 后续 [29] 组走 api() 辅助函数需使用轮换后的新令牌
    const okNew = await fetch('http://127.0.0.1:' + API_PORT + '/api/state', { headers: { 'X-DD-Token': newToken } });
    const okOld = await fetch('http://127.0.0.1:' + API_PORT + '/api/state', { headers: { 'X-DD-Token': oldToken } });
    assert(okNew.ok && okOld.status === 401, '新令牌可用且旧令牌立即失效');
    const pageNew = await page('fetch("http://127.0.0.1:' + API_PORT + '/api/state",{headers:{"X-DD-Token":' + JSON.stringify(newToken) + '}}).then(function(r){return r.status;})');
    assert(pageNew === 200, '页面侧 setToken 同步后应能正常访问本地 API: ' + pageNew);
    ok('令牌轮换：旧令牌失效、新令牌生效且页面侧同步成功');

    /* ---------- [29] v2.1.0 本地 API v2（错误码 · 限流 · OpenAPI · SSE · 回环 Webhook） ---------- */
    console.log('\n[29] v2.1.0 本地 API v2 契约与回环 Webhook');
    const oa = await api('GET', '/api/v2/openapi.json');
    assert(oa.openapi === '3.0.3' && oa.paths['/api/v2/stream'] && oa.components.schemas.Error.properties.code, 'OpenAPI 描述应完整');
    ok('GET /api/v2/openapi.json：OpenAPI 3.0.3 与统一错误模型齐全');

    const unauth = await fetch('http://127.0.0.1:' + API_PORT + '/api/state', { headers: { 'X-DD-Token': 'wrong-token' } });
    const unauthBody = await unauth.json();
    assert(unauth.status === 401 && unauthBody.code === 'UNAUTHORIZED' && unauthBody.requestId && typeof unauthBody.error === 'string', '401 应含统一错误码与兼容文案');
    const noRoute = await fetch('http://127.0.0.1:' + API_PORT + '/api/does-not-exist', { headers: { 'X-DD-Token': token } });
    const noRouteBody = await noRoute.json();
    assert(noRoute.status === 404 && noRouteBody.code === 'NOT_FOUND', '404 应含 NOT_FOUND 错误码');
    const badJson = await fetch('http://127.0.0.1:' + API_PORT + '/api/config', { method: 'POST', headers: { 'X-DD-Token': token, 'Content-Type': 'application/json' }, body: '{bad' });
    const badJsonBody = await badJson.json();
    assert(badJson.status === 400 && badJsonBody.code === 'BAD_REQUEST', '非法 JSON 应返回 BAD_REQUEST');
    ok('统一错误码：401/404/400 均含 code/requestId 且保留中文 error');

    const sseCtrl = new AbortController();
    try {
      const sseRes = await fetch('http://127.0.0.1:' + API_PORT + '/api/v2/stream', { headers: { 'X-DD-Token': token }, signal: sseCtrl.signal });
      assert(sseRes.ok && /text\/event-stream/.test(sseRes.headers.get('content-type') || ''), 'SSE 应返回 text/event-stream');
      const first = await sseRes.body.getReader().read();
      const hello = Buffer.from(first.value || Buffer.alloc(0)).toString('utf8');
      assert(/event: hello/.test(hello) && /"api":"v2"/.test(hello), 'SSE 首帧应为 hello: ' + hello.slice(0, 200));
    } finally { sseCtrl.abort(); }
    ok('GET /api/v2/stream：令牌鉴权与 hello 事件帧正常');

    await api('POST', '/api/config', { apiV2: { rateLimit: { windowMs: 60000, max: 4 } } });
    let limited = null;
    for (let i = 0; i < 6; i++) {
      const r = await fetch('http://127.0.0.1:' + API_PORT + '/api/config', {
        method: 'POST', headers: { 'X-DD-Token': token, 'Content-Type': 'application/json' }, body: '{"diagnostics":true}'
      });
      if (r.status === 429) { limited = { status: r.status, body: await r.json(), retryAfter: r.headers.get('retry-after') }; break; }
    }
    assert(limited && limited.body.code === 'RATE_LIMITED' && Number(limited.retryAfter) >= 1, '高频 POST 应触发 429 与 Retry-After: ' + JSON.stringify(limited));
    daemon.server.rateLimiter.clear();
    await api('POST', '/api/config', { apiV2: { rateLimit: { windowMs: 60000, max: 240 } } });
    ok('写接口限流：超限返回 429/RATE_LIMITED/Retry-After，恢复配置后正常');

    const nonLoop = await api('POST', '/api/config', { apiV2: { webhook: { enabled: true, url: 'http://example.com/hook' } } }).then(function () { return null; }, function (e) { return e; });
    assert(nonLoop && /回环/.test(nonLoop.message), '非回环 Webhook 必须被拒绝');
    let hookGot = null;
    const hookServer = http.createServer(function (req, res) {
      let raw = '';
      req.on('data', function (c) { raw += c; });
      req.on('end', function () { try { hookGot = JSON.parse(raw); } catch (e) { /* ignore */ } res.end('ok'); });
    });
    await new Promise(function (r) { hookServer.listen(0, '127.0.0.1', r); });
    try {
      const hookUrl = 'http://127.0.0.1:' + hookServer.address().port + '/hook';
      await api('POST', '/api/config', { apiV2: { webhook: { enabled: true, url: hookUrl, events: ['auto-allow'] } } });
      const wr = await daemon.server.emitWebhook('auto-allow', { label: '允许一次', token: 'SHOULD_NOT_LEAK' });
      assert(wr.ok === true && wr.status === 200, '本机回环 Webhook 应投递成功: ' + JSON.stringify(wr));
      await waitFor(function () { return !!hookGot; }, 3000, '回环 Webhook 收到载荷');
      assert(hookGot.schema === 'dbflow-webhook/v1' && hookGot.event === 'auto-allow' && hookGot.data.label === '允许一次', '载荷格式应正确');
      assert(!JSON.stringify(hookGot).includes('SHOULD_NOT_LEAK'), 'Webhook 载荷不得包含令牌等敏感字段');
      ok('回环只读 Webhook：拒绝非本机地址、本机投递成功且载荷脱敏');
    } finally {
      hookServer.close();
      await api('POST', '/api/config', { apiV2: { webhook: { enabled: false, url: '', events: ['auto-allow', 'auto-allow-missed', 'auto-allow-failed'] } } });
    }
    const stV2 = await api('GET', '/api/state');
    assert(stV2.apiV2 && stV2.apiV2.level === 'v2' && stV2.apiV2.webhook.enabled === false, 'state.apiV2 应暴露 v2 元信息');
    ok('state.apiV2：限流/Webhook/SSE 元信息可观测且默认关闭');

    /* ---------- [30] v2.2.0 主题增强（强调色 · 面板/页面分离 · 本地壁纸 IndexedDB · 视频隐藏暂停） ---------- */
    console.log('\n[30] v2.2.0 主题增强');
    await page('window.__DBFLOW__.openPanel(); true');
    const t220Acc = await api('POST', '/api/theme', { accent: '#3b82f6', takeOver: true });
    assert(t220Acc.accent === '#3b82f6', '应保存自定义强调色');
    let t220BadAccent = null;
    try { await api('POST', '/api/theme', { accent: 'red' }); } catch (e) { t220BadAccent = e; }
    assert(t220BadAccent && t220BadAccent.status === 400 && /强调色/.test(t220BadAccent.message), '非法强调色应返回 400');
    await waitFor(async function () { return await page('document.getElementById("dbflow-host").style.getPropertyValue("--dd-accent").trim() === "#3b82f6"'); }, 4000, '面板强调色变量生效');
    const t220AccVars = JSON.parse(await page('(function(){var h=document.getElementById("dbflow-host");var v=function(n){return h.style.getPropertyValue(n).trim()};return JSON.stringify({a:v("--dd-accent"),a2:v("--dd-accent2"),fg:v("--dd-accent-fg")});})()'));
    assert(t220AccVars.a === '#3b82f6' && t220AccVars.a2 && t220AccVars.a2 !== t220AccVars.a && t220AccVars.fg === '#ffffff', '强调色变量应完整: ' + JSON.stringify(t220AccVars));
    const t220Css = await page('(document.getElementById("dbflow-theme")||{}).textContent||""');
    assert(t220Css.indexOf('--dd-flow-accent:#3b82f6') !== -1 && t220Css.indexOf('::selection') !== -1, '页面选中色与主题变量应写入注入 CSS');
    ok('强调色：保存/非法 400/面板变量/页面选中色同步生效');

    await page('window.__DBFLOW__.setTab("settings")');
    await sleep(250);
    await page('(function(){var el=document.querySelector("#dbflow-host").shadowRoot.querySelector("[data-act=\\"ui-appearance\\"][data-v=\\"light\\"]"); el.click(); return true;})()');
    await sleep(200);
    assert(await page('document.getElementById("dbflow-host").classList.contains("dd-light")'), '面板浅色应生效');
    await api('POST', '/api/theme', { mode: 'dark', wallpaper: { type: 'preset', value: 'aurora' }, takeOver: true });
    await sleep(350);
    assert(await page('document.getElementById("dbflow-host").classList.contains("dd-light")'), '页面切到深色主题时面板浅色外观不应被改写');
    await page('window.__DBFLOW__.setTab("theme")');
    await waitFor(async function () { return await page('!!document.querySelector("#dbflow-host").shadowRoot.querySelector("[data-act=\\"th-accent\\"][data-value=\\"#3b82f6\\"]")'); }, 4000, '主题页强调色预设渲染');
    const t220Ui = JSON.parse(await page('(function(){var r=document.querySelector("#dbflow-host").shadowRoot;return JSON.stringify({accent:!!r.querySelector("#dd-accent-hex"),local:!!r.querySelector("#dd-wp-file"),custom:!!r.querySelector("[data-act=\\"th-accent-custom\\"]"),panelChips:r.querySelectorAll("[data-act=\\"ui-appearance\\"]").length});})()'));
    assert(t220Ui.accent && t220Ui.local && t220Ui.custom && t220Ui.panelChips === 3, '主题页应含强调色/本地壁纸/面板外观控件: ' + JSON.stringify(t220Ui));
    ok('面板与页面主题分离：页面主题切换不改面板外观，主题页可独立选择并包含新控件');

    const t220Png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const t220Local = await page('window.__DBFLOW__.saveLocalWallpaperDataUrl(' + JSON.stringify(t220Png) + ', "image", "dot.png")');
    assert(t220Local && t220Local.id && t220Local.kind === 'image' && t220Local.width === 1 && t220Local.height === 1 && t220Local.bytes > 0, '本地图片应压缩并保存: ' + JSON.stringify(t220Local));
    await waitFor(async function () { const st = await api('GET', '/api/state'); return st.theme && st.theme.wallpaper && st.theme.wallpaper.type === 'local' && st.theme.wallpaper.value === t220Local.id; }, 5000, '本地壁纸元信息落库');
    const t220St = await api('GET', '/api/state');
    assert(t220St.theme.wallpaper.kind === 'image' && t220St.theme.wallpaper.name === 'dot.png' && t220St.theme.wallpaper.bytes === t220Local.bytes, '落库元信息应完整: ' + JSON.stringify(t220St.theme.wallpaper));
    assert(JSON.stringify(t220St.theme).length < 800, 'state.theme 不得包含壁纸二进制');
    await waitFor(async function () { return await page('(function(){var s=document.getElementById("dbflow-theme-local");return !!(s && /blob:/.test(s.textContent) && /background-image/.test(s.textContent));})()'); }, 5000, '页面本地壁纸样式叠加 blob');
    const t220Rec = await page('window.__DBFLOW__.getLocalWallpaperRecord(' + JSON.stringify(t220Local.id) + ')');
    assert(t220Rec && t220Rec.kind === 'image' && t220Rec.bytes === t220Local.bytes && t220Rec.name === 'dot.png', 'IndexedDB 应保存壁纸记录: ' + JSON.stringify(t220Rec));
    ok('本地图片壁纸：压缩后存 IndexedDB、db.json 仅存元信息、页面用 blob URL 叠加背景');

    await page('window.__DBFLOW__.clearLocalWallpaper()');
    await waitFor(async function () { const st = await api('GET', '/api/state'); return st.theme.wallpaper.type === 'none'; }, 4000, '移除本地壁纸');
    await waitFor(async function () { return await page('!document.getElementById("dbflow-theme-local")'); }, 4000, '本地壁纸样式清理');
    const t220Gone = await page('window.__DBFLOW__.getLocalWallpaperRecord(' + JSON.stringify(t220Local.id) + ')');
    assert(t220Gone === null, '清除后 IndexedDB 记录应删除');
    ok('本地壁纸移除：theme 置 none、页面样式清理、IndexedDB 记录删除');

    await api('POST', '/api/theme', { takeOver: true, mode: 'dark', wallpaper: { type: 'video', value: 'http://127.0.0.1:' + PAGE_PORT + '/fake.mp4' } });
    await waitFor(async function () { return await page('!!document.getElementById("dbflow-wallpaper")'); }, 4000, '视频壁纸元素创建');
    const t220Vis = JSON.parse(await page('(function(){var v=document.getElementById("dbflow-wallpaper");window.__wpPlay=0;window.__wpPause=0;v.play=function(){window.__wpPlay++;return Promise.resolve();};v.pause=function(){window.__wpPause++;};Object.defineProperty(document,"hidden",{configurable:true,get:function(){return true;}});document.dispatchEvent(new Event("visibilitychange"));var p1=window.__wpPause;Object.defineProperty(document,"hidden",{configurable:true,get:function(){return false;}});document.dispatchEvent(new Event("visibilitychange"));delete document.hidden;return JSON.stringify({p1:p1,p2:window.__wpPause,play:window.__wpPlay});})()'));
    assert(t220Vis.p1 >= 1 && t220Vis.p2 === t220Vis.p1 && t220Vis.play >= 1, '视频壁纸应在隐藏时暂停、可见时恢复: ' + JSON.stringify(t220Vis));
    ok('视频壁纸：窗口隐藏暂停、恢复可见自动播放');

    await api('POST', '/api/theme', { takeOver: false, accent: '', wallpaper: { type: 'none', value: '' } });
    await waitFor(async function () { return !(await page('document.documentElement.classList.contains("dd-theme")')); }, 4000, '关闭主题接管');
    await page('(function(){var el=document.querySelector("#dbflow-host").shadowRoot.querySelector("[data-act=\\"ui-appearance\\"][data-v=\\"system\\"]"); if (el) el.click(); return true;})()');
    await sleep(250);

    /* ---------- [31] v2.3.0 完整双语与无障碍复审 ---------- */
    console.log('\n[31] v2.3.0 完整双语与无障碍复审');
    await api('POST', '/api/config', { lang: 'en' });
    await waitFor(async function () { return await page('!!document.querySelector("#dbflow-host").shadowRoot.querySelector(".dd-tab[data-group=\\"assets\\"]") && document.querySelector("#dbflow-host").shadowRoot.querySelector(".dd-tab[data-group=\\"assets\\"]").textContent === "Assets"'); }, 4000, '英文导航渲染');
    const a11yEn = JSON.parse(await page('(function(){var h=document.getElementById("dbflow-host"),r=h.shadowRoot;function q(s){return r.querySelector(s);}return JSON.stringify({host:r.host.getAttribute("aria-label"),tablist:q(".dd-tabs").getAttribute("aria-label"),tabSel:q(".dd-tab.on").getAttribute("aria-selected"),tabCtrl:q(".dd-tab.on").getAttribute("aria-controls"),bodyRole:q(".dd-body").getAttribute("role"),bodyId:q(".dd-body").id,fabExp:q(".dd-fab").getAttribute("aria-expanded"),fabCtrl:q(".dd-fab").getAttribute("aria-controls"),toastRole:q(".dd-toast-stack").getAttribute("role"),toastLive:q(".dd-toast-stack").getAttribute("aria-live")});})()'));
    assert(a11yEn.host === 'DBFlow control panel' && a11yEn.tablist === 'Feature groups' && a11yEn.bodyRole === 'tabpanel' && a11yEn.bodyId === 'dbflow-body', '英文无障碍名称应完整: ' + JSON.stringify(a11yEn));
    assert(a11yEn.tabSel === 'true' && a11yEn.tabCtrl === 'dbflow-body' && a11yEn.fabExp === 'true' && a11yEn.fabCtrl === 'dbflow-panel', '标签/悬浮球 ARIA 关系应完整: ' + JSON.stringify(a11yEn));
    assert(a11yEn.toastRole === 'status' && a11yEn.toastLive === 'polite', 'toast 容器应可播报');
    ok('英文双语 + ARIA：导航/宿主/标签栏/标签/面板/悬浮球/toast 语义完整');

    await page('window.__DBFLOW__.setTab("settings")');
    await waitFor(async function () { return await page('document.querySelector("#dbflow-host").shadowRoot.querySelectorAll(".dd-sw input[role=\\"switch\\"]").length > 0'); }, 4000, '设置页开关渲染');
    const a11ySw = JSON.parse(await page('(function(){var r=document.getElementById("dbflow-host").shadowRoot;var s=r.querySelector(".dd-sw input[role=\\"switch\\"]");var row=s.closest(".dd-row")||s.closest(".dd-card");var lb=row&&row.querySelector(".dd-label");return JSON.stringify({role:s.getAttribute("role"),checked:s.getAttribute("aria-checked"),label:s.getAttribute("aria-label"),rowLabel:lb?lb.textContent.trim():""});})()'));
    assert(a11ySw.role === 'switch' && (a11ySw.checked === 'true' || a11ySw.checked === 'false') && a11ySw.label && a11ySw.label === a11ySw.rowLabel, '开关应自动继承同排英文标签: ' + JSON.stringify(a11ySw));
    await page('(function(){var r=document.getElementById("dbflow-host").shadowRoot;return r.querySelector("[data-act=\\"fab-reset\\"]").click(), r.querySelector("[data-act=\\"fab-reset\\"]").click(), r.querySelector("[data-act=\\"fab-reset\\"]").click(), true;})()');
    const toastStack = JSON.parse(await page('(function(){var r=document.getElementById("dbflow-host").shadowRoot;return JSON.stringify({count:r.querySelectorAll(".dd-toast-stack .dd-toast").length,text:r.querySelector(".dd-toast-stack .dd-toast").textContent});})()'));
    assert(toastStack.count >= 2 && toastStack.count <= 3 && /reset|还原/i.test(toastStack.text), 'toast 应右上叠加且不超过 3 条: ' + JSON.stringify(toastStack));
    ok('开关自动命名 + 可叠加 toast：role=switch/aria-checked/aria-label 与多条 toast 并存');

    await api('POST', '/api/config', { lang: 'zh' });
    await waitFor(async function () { return await page('document.querySelector("#dbflow-host").shadowRoot.querySelector(".dd-tab[data-group=\\"assets\\"]").textContent === "资产"'); }, 4000, '中文导航恢复');
    const a11yZh = JSON.parse(await page('(function(){var r=document.getElementById("dbflow-host").shadowRoot;var s=r.querySelector(".dd-sw input[role=\\"switch\\"]");return JSON.stringify({host:r.host.getAttribute("aria-label"),sw:s?s.getAttribute("aria-label"):""});})()'));
    assert(a11yZh.host === '豆Flow 控制面板' && /[\u4e00-\u9fa5]/.test(a11yZh.sw), '切回中文后无障碍名称应同步: ' + JSON.stringify(a11yZh));
    ok('中英切换：ARIA 名称随语言同步（英文 → 中文）');

    await page('window.__DBFLOW__.setTab("accounts")');
    await waitFor(async function () { return await page('!!document.querySelector("#dbflow-host").shadowRoot.querySelector("[data-act=\\"acc-login\\"]")'); }, 4000, '账号页渲染');
    await page('(function(){var r=document.getElementById("dbflow-host").shadowRoot;r.querySelector("[data-act=\\"acc-login\\"]").click();return true;})()');
    const modalOk = JSON.parse(await page('(function(){var r=document.getElementById("dbflow-host").shadowRoot;var m=r.querySelector(".dd-login-modal");return JSON.stringify({display:m.style.display,role:m.getAttribute("role"),modal:m.getAttribute("aria-modal"),labelled:m.getAttribute("aria-labelledby"),title:!!r.getElementById(m.getAttribute("aria-labelledby"))});})()'));
    assert(modalOk.display === 'flex' && modalOk.role === 'dialog' && modalOk.modal === 'true' && modalOk.title, '登录方式对话框应具备完整模态语义: ' + JSON.stringify(modalOk));
    await page('(function(){document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",code:"Escape",keyCode:27,bubbles:true,cancelable:true}));return true;})()');
    await sleep(120);
    assert(await page('document.querySelector("#dbflow-host").shadowRoot.querySelector(".dd-login-modal").style.display === "none"'), 'Esc 应优先关闭登录对话框');
    await page('(function(){document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",code:"Escape",keyCode:27,bubbles:true,cancelable:true}));return true;})()');
    await sleep(120);
    const escState = JSON.parse(await page('(function(){var r=document.getElementById("dbflow-host").shadowRoot;return JSON.stringify({open:r.querySelector(".dd-panel").classList.contains("open"),exp:r.querySelector(".dd-fab").getAttribute("aria-expanded"),focusFab:!!(r.activeElement&&r.activeElement.classList.contains("dd-fab"))});})()'));
    assert(!escState.open && escState.exp === 'false', '再次 Esc 应收起面板并同步 aria-expanded: ' + JSON.stringify(escState));
    ok('键盘可达：Esc 分层关闭对话框/面板，焦点归还悬浮球，aria-expanded 同步');

    /* ---------- [32] v2.4.0 官方任务模板库校验清单 ---------- */
    console.log('\n[32] v2.4.0 官方任务模板库校验清单');
    const tplApi = (await api('POST', '/api/automations', { action: 'templates' }));
    assert(tplApi.templates && tplApi.templates.length === 10, '官方模板目录应含 10 项');
    assert(tplApi.templates.every(t => t.nameEn && t.descEn && t.verified === true), '模板应带双语元数据与校验标记');
    assert(tplApi.checklist && /^[0-9a-f]{64}$/.test(tplApi.checklist.sha256) && tplApi.checklist.defaultDisabled === true, '清单应提供 SHA-256 与默认停用声明: ' + JSON.stringify(tplApi.checklist));
    ok('模板目录 API：10 项官方精选 + 双语元数据 + 校验清单 SHA-256');

    const tplPv = (await api('POST', '/api/automations', { action: 'template-preview', templateId: 'tpl-daily-brief' }));
    assert(tplPv.preview.ok === true && tplPv.preview.enabled === false && tplPv.preview.task.enabled === false, '预览应返回默认停用的归一化任务');
    assert(tplPv.preview.steps.length === 2 && tplPv.preview.errors.length === 0, '预览应列出步骤: ' + JSON.stringify(tplPv.preview));
    const checkEvil = (await api('POST', '/api/automations', { action: 'template-check', template: { name: 'Evil', trigger: { type: 'manual' }, steps: [{ type: 'exec', code: 'calc.exe' }] } }));
    assert(checkEvil.ok === false && checkEvil.errors.some(e => /白名单|高风险/.test(e)), '远程代码类模板必须被只读校验拒绝: ' + JSON.stringify(checkEvil));
    const checkVar = (await api('POST', '/api/automations', { action: 'template-check', template: { name: 'BadVar', trigger: { type: 'manual' }, steps: [{ type: 'notify', text: '{{evil}}' }] } }));
    assert(checkVar.ok === false && checkVar.errors.some(e => /未授权变量/.test(e)), '未授权变量必须被拒绝: ' + JSON.stringify(checkVar));
    ok('只读校验与预览：默认停用归一化任务、远程代码步骤与未授权变量拒绝');

    await page('window.__DBFLOW__.setTab("automations")');
    await waitFor(async function () { return await page('!!document.querySelector("#dbflow-host").shadowRoot.querySelector("[data-act=\\"auto-tpl\\"]")'); }, 4000, '自动化页渲染');
    await page('(function(){document.querySelector("#dbflow-host").shadowRoot.querySelector("[data-act=\\"auto-tpl\\"]").click();return true;})()');
    await waitFor(async function () { return await page('!!document.querySelector("#dbflow-host").shadowRoot.querySelector("[data-el=\\"auto-templates\\"] [data-act=\\"auto-tpl-use\\"]")'); }, 4000, '模板库展开');
    const tplUi = JSON.parse(await page('(function(){var r=document.getElementById("dbflow-host").shadowRoot,c=r.querySelector("[data-el=\\"auto-templates\\"]");return JSON.stringify({cards:c.querySelectorAll("[data-act=\\"auto-tpl-use\\"]").length,previewBtns:c.querySelectorAll("[data-act=\\"auto-tpl-preview\\"]").length,verified:c.querySelectorAll(".dd-tag.on").length,sha:/SHA [0-9a-f]{12}/.test(c.textContent),note:/远程代码/.test(c.textContent)});})()'));
    assert(tplUi.cards === 10 && tplUi.previewBtns === 10 && tplUi.verified === 10 && tplUi.sha && tplUi.note, '模板库面板应显示校验标记/预览按钮/清单摘要: ' + JSON.stringify(tplUi));
    await page('(function(){document.querySelector("#dbflow-host").shadowRoot.querySelector("[data-act=\\"auto-tpl-preview\\"]").click();return true;})()');
    await waitFor(async function () { return await page('document.querySelector("#dbflow-host").shadowRoot.querySelector("[data-tpl-preview]").style.display === "block"'); }, 4000, '模板预览展开');
    const pvText = await page('document.querySelector("#dbflow-host").shadowRoot.querySelector("[data-tpl-preview]").textContent');
    assert(/✓/.test(pvText) && /sendMessage/.test(pvText) && /notify/.test(pvText), '模板预览应列出归一化步骤: ' + pvText);
    ok('面板模板库：10 项已校验卡片、清单摘要、预览展开归一化步骤');

    await page('(function(){document.querySelector("#dbflow-host").shadowRoot.querySelector("[data-act=\\"auto-tpl-use\\"]").click();return true;})()');
    await sleep(400);
    const stateTpl = (await api('GET', '/api/state'));
    const created = (stateTpl.automations || []).filter(t => t.id && t.name === '每日简报');
    assert(created.length >= 1 && created[created.length - 1].enabled === false, '从模板创建的任务必须默认停用: ' + JSON.stringify(created.slice(-1)));
    ok('使用模板：创建任务成功且 enabled=false（默认停用维持）');

    console.log('\n[18] 优雅退出清理（无残留）');
    await page('window.__DBFLOW__.openPanel(); true');
    assert(await page('!!document.getElementById("dbflow-host")'), '退出前注入面板宿主应存在');
    await daemon.stopGraceful();
    assert(logs.some(function (l) { return /收到停止请求/.test(l); }), '优雅退出应写「收到停止请求」日志（v1.10 便于事后区分优雅停止与异常退出）');
    await sleep(600);
    const leftRaw = await page('JSON.stringify({hosts:document.querySelectorAll("#dbflow-host").length,api:typeof window.__DBFLOW__,pageStyle:!!document.getElementById("dbflow-page-style"),themeStyle:!!document.getElementById("dbflow-theme"),wall:!!document.getElementById("dbflow-wallpaper"),phrase:!!document.getElementById("dbflow-phrase-menu"),fork:document.querySelectorAll(".dd-fork-btn").length,cls:document.documentElement.className})');
    const left = JSON.parse(leftRaw);
    assert(left.hosts === 0 && left.api === 'undefined' && !left.pageStyle && !left.themeStyle && !left.wall && !left.phrase && left.fork === 0 && left.cls.indexOf('dd-theme') === -1 && left.cls.indexOf('dd-resizing') === -1, '退出后页面应清理全部注入痕迹: ' + leftRaw);
    assert(!store.daemonInfo(), '退出后应删除 daemon.json');
    let apiDown = false;
    try { await fetch('http://127.0.0.1:' + API_PORT + '/api/health', { signal: AbortSignal.timeout(800) }); } catch (e) { apiDown = true; }
    assert(apiDown, '退出后本地 API 端口应关闭');
    ok('优雅退出清理：页面面板/样式/分叉按钮全部移除且 API 关闭、daemon.json 删除');

    console.log('\n全部通过 ✓（共 ' + passed + ' 项）');
    process.exit(0);
  } catch (err) {
    console.error('\n✗ 测试失败: ' + err.message);
    console.error(err.stack);
    console.error('--- daemon 日志（末尾 20 条）---');
    logs.slice(-20).forEach(function (l) { console.error('  ' + l); });
    const keyLogs = logs.filter(function (l) { return /自动追问|自动续接|页面自愈|重载|看门狗|崩溃|注入\]/.test(l); });
    if (keyLogs.length) {
      console.error('--- 关键日志（自动追问 / 续接 / 自愈 / 看门狗）---');
      keyLogs.slice(-40).forEach(function (l) { console.error('  ' + l); });
    }
    process.exit(1);
  }
})();
