#!/usr/bin/env node
'use strict';
/**
 * v1.10 轮询基准（scripts/bench-poll.js）
 * 在同一模拟豆包页面（test/mock-doubao.html，headless Chromium）上对比：
 *   A. 固定 700ms 轮询（v1.9.10 及以前的守护主循环周期）
 *   B. 自适应轮询（v1.10 默认：空闲 1600ms → 连续空闲 4 轮后 2000ms；忙碌 400ms）
 * 指标：统计窗口内的 tick 次数、折合每分钟次数、本 Node 进程 CPU 时间（守护 + 基准本身；浏览器子进程不计）。
 * 运行：CHROMIUM="C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" node scripts/bench-poll.js [秒数]
 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');
const http = require('http');

const ROOT = path.resolve(__dirname, '..');
const HOME_DIR = path.join(os.tmpdir(), 'dbflow-bench-home-' + Date.now());
process.env.DBFLOW_HOME = HOME_DIR;
process.env.DD_UPDATE_URL = 'http://127.0.0.1:1/version.json';

const { CDP, listTargets, waitForPort, sleep } = require('../src/cdp');
const { Daemon } = require('../src/daemon');
const store = require('../src/store');

const SECONDS = Math.max(5, Number(process.argv[2]) || 15);
const PAGE_PORT = Number(process.env.BENCH_PAGE_PORT || 9531);
const chromium = process.env.CHROMIUM || 'chromium';
const PAGE_URL = 'http://127.0.0.1:' + PAGE_PORT + '/mock-doubao.html';

let pageServer = null;
let chrome = null;
let cdp = null;
let daemon = null;

function cleanup() {
  try { if (daemon) daemon.stop(); } catch (e) { /* ignore */ }
  try { if (cdp) cdp.close(); } catch (e) { /* ignore */ }
  try { if (chrome) chrome.kill('SIGKILL'); } catch (e) { /* ignore */ }
  try { if (pageServer) pageServer.close(); } catch (e) { /* ignore */ }
  try { fs.rmSync(HOME_DIR, { recursive: true, force: true }); } catch (e) { /* ignore */ }
}
process.on('exit', cleanup);

async function runPhase(name, cdpPort, apiPort, daemonOpts) {
  const profile = path.join(os.tmpdir(), 'dbflow-bench-profile-' + name + '-' + Date.now());
  fs.rmSync(profile, { recursive: true, force: true });
  chrome = spawn(chromium, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    '--window-size=1280,900',
    '--remote-debugging-port=' + cdpPort,
    '--user-data-dir=' + profile,
    PAGE_URL
  ], { stdio: 'ignore' });
  cdp = null; daemon = null;
  try {
    await waitForPort(cdpPort, 15000);
    let target = null;
    const tStart = Date.now();
    while (Date.now() - tStart < 9000) {
      const list = await listTargets(cdpPort);
      target = list.find(function (t) { return (t.url || '').indexOf('/mock-doubao.html') !== -1; });
      if (target) break;
      await sleep(150);
    }
    if (!target) throw new Error('未找到模拟页面 target');
    cdp = await new CDP(target.webSocketDebuggerUrl).connect();
    daemon = new Daemon(Object.assign({
      port: cdpPort, apiPort: apiPort,
      logger: function () {},
      doubaoCheckFn: async function () { return true; },
      consentCheckFn: async function () { return false; }
    }, daemonOpts));
    await daemon.start();
    let injected = false;
    for (let i = 0; i < 90 && !injected; i++) {
      try { injected = !!(await cdp.evaluate('!!window.__DBFLOW__ && window.__DBFLOW__.ping() === "pong"')); } catch (e) { /* ignore */ }
      if (!injected) await sleep(150);
    }
    if (!injected) throw new Error('注入超时');
    // 模拟页默认带一个「待确认」徽标（会让守护判为忙碌），基准前移除它以进入空闲场景
    try { await cdp.evaluate('(function(){var ns=document.querySelectorAll(\'[data-testid="conversation-list-v2-status-pending-confirmation"]\');for(var i=0;i<ns.length;i++)ns[i].remove();return ns.length;})()'); } catch (e) { /* ignore */ }
    // 关掉会引入额外动作的增强项（自动追问 / 跨会话巡逻），保持"空闲"场景一致
    try {
      await fetch('http://127.0.0.1:' + apiPort + '/api/enhance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-DD-Token': store.token() },
        body: JSON.stringify({ patch: { autoResume: false, crossChatPatrol: false } })
      });
    } catch (e) { /* ignore */ }
    await sleep(3500); // 预热 + 等自适应退避稳定

    let ticks = 0;
    const orig = daemon.tick.bind(daemon);
    daemon.tick = function () { ticks++; return orig(); };
    const c0 = process.cpuUsage();
    const t0 = Date.now();
    await sleep(SECONDS * 1000);
    const c1 = process.cpuUsage(c0);
    const elapsed = Date.now() - t0;
    let runtime = null;
    try {
      const r = await fetch('http://127.0.0.1:' + apiPort + '/api/state', { headers: { 'X-DD-Token': store.token() } });
      const j = await r.json();
      runtime = j.runtime || null;
    } catch (e) { /* ignore */ }
    const cpuMs = (c1.user + c1.system) / 1000;
    return {
      name: name,
      seconds: Math.round(elapsed / 100) / 10,
      ticks: ticks,
      ticksPerMin: Math.round(ticks * 60000 / elapsed),
      cpuMs: Math.round(cpuMs),
      cpuPct: Number((cpuMs / elapsed * 100).toFixed(2)),
      runtime: runtime,
      poll: {
        busy: daemon._pollBusy, idleTicks: daemon._pollIdleTicks,
        pageRunningCount: daemon.pageRunningCount, pendingConfirmCount: daemon.pendingConfirmCount,
        engineRunning: daemon.engine && daemon.engine.running ? daemon.engine.running.size : -1
      }
    };
  } finally {
    try { if (daemon) daemon.stop(); } catch (e) { /* ignore */ }
    try { if (cdp) cdp.close(); } catch (e) { /* ignore */ }
    try { if (chrome) chrome.kill('SIGKILL'); } catch (e) { /* ignore */ }
    daemon = null; cdp = null; chrome = null;
    await sleep(300);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
}

(async function main() {
  pageServer = http.createServer(function (req, res) {
    if (req.url === '/' || req.url.indexOf('/mock') === 0) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(fs.readFileSync(path.join(ROOT, 'test', 'mock-doubao.html')));
    } else { res.statusCode = 404; res.end('not found'); }
  });
  await new Promise(function (r) { pageServer.listen(PAGE_PORT, '127.0.0.1', r); });

  console.log('轮询基准：模拟页面 ' + PAGE_URL + '，每段统计 ' + SECONDS + ' 秒空闲');
  const fixed = await runPhase('fixed-700ms', 9532, 47861, { cycleMs: 700 });
  const adaptive = await runPhase('adaptive-v1.10', 9533, 47862, {});
  console.log('\n模式                      tick 次数/分钟    CPU(ms)   CPU%     页面运行状态');
  [fixed, adaptive].forEach(function (r) {
    console.log(
      (r.name + '                    ').slice(0, 20) + '  ' +
      (String(r.ticks) + ' 次 / ' + String(r.ticksPerMin) + ' 次每分').padEnd(20) + '  ' +
      String(r.cpuMs).padStart(6) + '   ' + (r.cpuPct + '%').padEnd(7) + '  ' +
      (r.runtime ? ('pageRunning=' + r.runtime.pageRunning + ' runningTasks=' + r.runtime.runningTasks) : 'n/a') +
      '  poll=' + JSON.stringify(r.poll || {})
    );
  });
  const drop = fixed.ticks > 0 ? Math.round((1 - adaptive.ticks / fixed.ticks) * 100) : 0;
  console.log('\n空闲 tick 次数下降 ' + drop + '%（固定 ' + fixed.ticksPerMin + ' 次/分 → 自适应 ' + adaptive.ticksPerMin + ' 次/分）');
  const out = { at: new Date().toISOString(), seconds: SECONDS, fixed: fixed, adaptive: adaptive, tickDropPct: drop };
  try {
    fs.mkdirSync(path.join(ROOT, '.localtest'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, '.localtest', 'bench-poll.json'), JSON.stringify(out, null, 2));
  } catch (e) { /* ignore */ }
  process.exit(0);
})().catch(function (e) { console.error('基准失败: ' + (e && e.stack ? e.stack : e)); process.exit(1); });
