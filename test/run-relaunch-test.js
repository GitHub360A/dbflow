'use strict';

/**
 * 启动顺序端到端测试：验证「只启动豆包Daddy就能自动带起豆包」。
 *
 * 场景完全对齐 WorkDaddy 的启动体验：
 *   1. 先有一个「用户手动打开的旧豆包」（无调试端口，常驻进程）；
 *   2. 运行 `doubao-daddy start`（--app 指向测试用的假豆包启动器）；
 *   3. 断言：旧实例被自动关闭 → 假豆包以 --remote-debugging-port 重新拉起
 *      → 调试端口就绪 → 守护进程注入面板 → 本地 API 健康；
 *   4. `stop` 后守护进程退出、API 关闭。
 *
 * 说明：假豆包启动器（fake-doubao.sh）在被带端口调用时用 chromium 打开模拟豆包页面，
 * 因此整条链路不需要真实豆包客户端即可验证。
 *
 * 运行：node test/run-relaunch-test.js
 */

const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');
const http = require('http');

const ROOT = path.resolve(__dirname, '..');
const HOME_DIR = path.join(os.tmpdir(), 'doubao-daddy-relaunch-home-' + Date.now());
const CDP_PORT = Number(process.env.RELAUNCH_CDP_PORT || 9491);
const API_PORT = Number(process.env.RELAUNCH_API_PORT || 47931);
const PAGE_PORT = Number(process.env.RELAUNCH_PAGE_PORT || 9492);
const PROFILE = path.join(os.tmpdir(), 'doubao-daddy-relaunch-profile-' + Date.now());
const FAKE_TAG = 'ddfake' + Date.now();
const MOCK_FILE = path.resolve(__dirname, 'mock-doubao.html');
const FAKE_SH = path.resolve(__dirname, 'fake-doubao.sh');
const CLI = path.join(ROOT, 'bin', 'doubao-daddy.js');

let passed = 0;
function ok(name) { passed++; console.log('  ✓ ' + name); }
function assert(cond, msg) { if (!cond) throw new Error('断言失败: ' + msg); }
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

async function waitFor(fn, timeoutMs, label, intervalMs) {
  const start = Date.now();
  let lastErr = null;
  while (Date.now() < start + timeoutMs) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) { lastErr = e; }
    await sleep(intervalMs || 200);
  }
  throw new Error('等待超时: ' + label + (lastErr ? '（' + lastErr.message + '）' : ''));
}

async function fetchOK(url) {
  try { const r = await fetch(url, { signal: AbortSignal.timeout(800) }); return r.ok; }
  catch (e) { return false; }
}
async function httpJson(url, opts) {
  const r = await fetch(url, opts);
  return await r.json();
}

function makeOldDoubao() {
  // 一个带唯一标记的常驻进程，模拟「无调试端口的旧豆包」
  const sh = 'while true; do sleep 3600; done';
  const child = spawn('bash', ['-c', '# ' + FAKE_TAG + '\n' + sh], { stdio: 'ignore', detached: true });
  child.unref();
  return child.pid;
}

(async function main() {
  fs.rmSync(HOME_DIR, { recursive: true, force: true });
  fs.rmSync(PROFILE, { recursive: true, force: true });
  fs.chmodSync(FAKE_SH, 0o755);

  const portStdout = [];
  const env = Object.assign({}, process.env, {
    DOUBAO_DADDY_HOME: HOME_DIR,
    DOUBAO_DADDY_API_PORT: String(API_PORT),
    DOUBAO_DADDY_FAKE_PAGE_PORT: String(PAGE_PORT),
    DOUBAO_DADDY_FAKE_PROFILE: PROFILE,
    DOUBAO_CLOSE_ALIAS: FAKE_TAG
  });

  // 1) 本地 HTTP 提供模拟豆包页面
  const pageServer = http.createServer(function (req, res) {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(fs.readFileSync(MOCK_FILE));
  });
  await new Promise(function (r) { pageServer.listen(PAGE_PORT, '127.0.0.1', r); });
  ok('模拟豆包页面服务已启动 (' + PAGE_PORT + ')');

  // 2) 先有一个无调试端口的旧豆包进程
  const oldPid = makeOldDoubao();
  await sleep(300);
  const cdpBefore = await fetchOK('http://127.0.0.1:' + CDP_PORT + '/json/version');
  assert(cdpBefore === false, '启动前调试端口应关闭');
  ok('启动前：旧豆包进程已在运行 (PID ' + oldPid + ')，且无调试端口');

  // 3) 运行 CLI start —— 关键：只启动豆包Daddy这一个动作
  const cli = spawn(process.execPath, [CLI, 'start', '--port', String(CDP_PORT), '--app', FAKE_SH], {
    cwd: ROOT,
    env: env,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  cli.stdout.on('data', function (d) { portStdout.push(String(d)); });
  cli.stderr.on('data', function (d) { portStdout.push(String(d)); });

  try {
    // 4) 调试端口应被带起
    await waitFor(function () { return fetchOK('http://127.0.0.1:' + CDP_PORT + '/json/version'); },
      45000, '调试端口就绪');
    ok('自动关闭旧实例 → 带 --remote-debugging-port 重新拉起豆包，端口就绪');

    // 5) 旧进程应已被关闭
    await waitFor(function () {
      try { process.kill(oldPid, 0); return false; } catch (e) { return true; }
    }, 8000, '旧进程退出');
    ok('旧的「无端口豆包」进程已被自动关闭');

    // 6) 本地 API 应健康（守护进程已注入）
    await waitFor(function () { return fetchOK('http://127.0.0.1:' + API_PORT + '/api/health'); },
      20000, '本地 API 健康');
    const health = await httpJson('http://127.0.0.1:' + API_PORT + '/api/health');
    assert(health && health.app === 'doubao-daddy', 'API 应为豆包Daddy');
    ok('守护进程已随豆包一起启动，本地 API 健康');

    // 7) 面板已注入模拟豆包页面
    const { CDP, listTargets } = require('../src/cdp');
    const targets = await listTargets(CDP_PORT);
    const page = targets.find(function (t) { return /mock-doubao/.test(t.url); });
    assert(page, '应能找到模拟豆包页面 target');
    const { CDP: C } = require('../src/cdp');
    const cdp = await new C(page.webSocketDebuggerUrl).connect();
    const injected = await cdp.evaluate('!!window.__DOUBAO_DADDY__');
    assert(injected === true || injected === 'true', '面板脚本应已注入');
    ok('右下角面板已自动注入到豆包页面');
    cdp.close();

    // 8) 输出里应体现启动顺序
    const joined = portStdout.join('');
    assert(joined.indexOf('自动关闭') !== -1, '日志应体现自动关闭旧实例');
    assert(joined.indexOf('remote-debugging-port') !== -1, '日志应体现带调试端口拉起');
    ok('启动日志正确体现「关闭旧实例→带端口拉起」顺序');

    // 9) 重复 start 应识别已在运行，不再重复拉起
    const twice = spawn(process.execPath, [CLI, 'start', '--port', String(CDP_PORT), '--app', FAKE_SH], {
      cwd: ROOT, env: env, stdio: ['ignore', 'pipe', 'pipe']
    });
    let twiceOut = '';
    twice.stdout.on('data', function (d) { twiceOut += String(d); });
    await new Promise(function (r) { twice.on('exit', r); });
    assert(twiceOut.indexOf('已在运行') !== -1, '重复 start 应提示已在运行');
    ok('重复执行 start 能识别守护进程已在运行，不会重复拉起');

    // 10) stop 应关闭守护进程与 API（守护进程与 CLI 是同一进程，进程退出即等于 API 关闭）
    const cliExited = new Promise(function (r) { if (cli.exitCode !== null) return r(); cli.on('exit', r); });
    const stop = spawn(process.execPath, [CLI, 'stop'], { cwd: ROOT, env: env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stopOut = '';
    stop.stdout.on('data', function (d) { stopOut += String(d); });
    stop.stderr.on('data', function (d) { stopOut += String(d); });
    const stopCode = await new Promise(function (r) { stop.on('exit', r); });
    assert(stopCode === 0, 'stop 命令应正常退出');
    assert(/已停止/.test(stopOut), 'stop 应报告已停止，实际: ' + stopOut.trim());
    await Promise.race([
      cliExited,
      sleep(8000).then(function () { throw new Error('守护进程未在 stop 后退出'); })
    ]);
    ok('stop 后守护进程退出、本地 API 关闭');

    console.log('\n启动顺序测试全部通过 ✓（共 ' + passed + ' 项）');
    process.exit(0);
  } catch (err) {
    console.error('\n✗ 启动顺序测试失败: ' + err.message);
    console.error(err.stack);
    console.error('--- CLI 输出（末尾 30 行）---');
    console.error(portStdout.join('').split('\n').slice(-30).join('\n'));
    process.exit(1);
  } finally {
    try { cli.kill('SIGTERM'); } catch (e) { /* ignore */ }
    try { pageServer.close(); } catch (e) { /* ignore */ }
    try { process.kill(oldPid, 'SIGKILL'); } catch (e) { /* ignore */ }
  }
})();
