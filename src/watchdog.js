#!/usr/bin/env node
'use strict';
/**
 * 豆Flow 守护进程看门狗（v1.10.1）
 *
 * 背景：真机多次出现「面板提示本地服务未连接」，排查发现 node 守护进程在某时刻无声消失（无停止日志、无崩溃栈），
 * 而启动器拉起守护进程后即退出（不常驻），因此没有任何角色负责把它拉回来。
 * 本脚本由 `cli.js start` 在守护就绪后以 detached 方式拉起（独立进程、隐藏窗口），每 4 秒检查：
 *   - daemon.json 是否还在、PID 是否还是它（被正常停止或被新守护接管 → 自行退出）；
 *   - 原守护 PID 是否存活、/api/health 是否正常响应；
 *   - 连续两次确认「进程不在 且 健康接口不通」→ 判定为意外消失：写 launcher.log 并用 `node bin/dbflow.js start`
 *     独立重新拉起守护（新守护会再拉起自己的看门狗）；10 分钟内最多自动重启 4 次，避免持续崩溃时无限循环。
 *
 * 用法（无需手工执行，由守护进程自动拉起）：
 *   node src/watchdog.js --home <数据目录> --api <API 端口>
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--home') out.home = argv[++i];
    else if (a === '--api') out.api = argv[++i];
    else if (a === '--interval') out.interval = Number(argv[++i]) || 0;
  }
  return out;
}

function pidAlive(pid) {
  const n = Number(pid);
  if (!n || n <= 0) return false;
  try { process.kill(n, 0); return true; } catch (e) { return !!(e && e.code === 'EPERM'); }
}

function readDaemonInfo(home) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(home, 'daemon.json'), 'utf8'));
    return j && j.pid ? j : null;
  } catch (e) { return null; }
}

function healthCheck(port, timeoutMs) {
  return new Promise(function (resolve) {
    let done = false;
    const finish = function (ok) { if (!done) { done = true; resolve(ok); } };
    try {
      const req = http.get({ host: '127.0.0.1', port: Number(port) || 47832, path: '/api/health', timeout: timeoutMs || 1500 }, function (res) {
        let d = '';
        res.setEncoding('utf8');
        res.on('data', function (c) { d += c; });
        res.on('end', function () {
          try { const j = JSON.parse(d); finish(!!(j && j.ok && j.app === 'dbflow')); } catch (e) { finish(false); }
        });
      });
      req.on('timeout', function () { try { req.destroy(); } catch (e) { /* ignore */ } finish(false); });
      req.on('error', function () { finish(false); });
    } catch (e) { finish(false); }
  });
}

/**
 * 纯函数：看门狗下一步决策（便于单测）。
 * state = { info, alive, healthOk, deadTicks, restarts, maxRestarts, windowMs, now, recent }
 *   info        daemon.json 内容（null = 已正常停止）
 *   alive       守护 PID 是否存活
 *   healthOk    /api/health 是否正常
 *   deadTicks   连续「进程不在 且 健康不通」的次数
 *   recent      滑动窗口内（默认 10 分钟）最近自动重启时间戳数组
 * 返回 'exit' | 'restart' | 'wait' | 'giveup'
 */
function decideWatchdog(st) {
  st = st || {};
  if (!st.info || !st.info.pid) return 'exit';
  if (st.alive) return 'wait';
  if (st.healthOk) return 'wait';
  if ((Number(st.deadTicks) || 0) < 2) return 'wait';
  const windowMs = Number(st.windowMs) || 10 * 60 * 1000;
  const maxRestarts = st.maxRestarts === undefined ? 4 : Number(st.maxRestarts);
  const now = Number(st.now) || Date.now();
  const recent = (st.recent || []).filter(function (t) { return now - t < windowMs; });
  if (recent.length >= maxRestarts) return 'giveup';
  return 'restart';
}

function stamp() {
  const d = new Date();
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map(function (n) { return String(n).padStart(2, '0'); }).join(':');
}

function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

async function run() {
  const args = parseArgs(process.argv.slice(2));
  const home = args.home || process.env.DBFLOW_HOME || '';
  if (!home) return;
  const logsDir = path.join(home, 'logs');
  try { fs.mkdirSync(logsDir, { recursive: true }); } catch (e) { /* ignore */ }
  const logPath = path.join(logsDir, 'launcher.log');
  const lockPath = path.join(logsDir, 'watchdog.json');
  const statePath = path.join(logsDir, 'watchdog-state.json');
  const writeLog = function (msg) {
    try { fs.appendFileSync(logPath, '[' + stamp() + '] [看门狗] ' + msg + '\r\n'); } catch (e) { /* ignore */ }
  };

  // 单实例锁：已有存活的看门狗则退出
  try {
    const cur = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    if (cur && cur.pid && cur.pid !== process.pid && pidAlive(cur.pid)) return;
  } catch (e) { /* 无锁或损坏，继续 */ }
  try { fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, at: Date.now() })); } catch (e) { /* ignore */ }
  const releaseLock = function () {
    try {
      const cur = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
      if (cur && cur.pid === process.pid) fs.unlinkSync(lockPath);
    } catch (e) { /* ignore */ }
  };

  // 等待守护就绪并拿到它的 PID（最多 20 秒）
  let targetPid = 0;
  for (let i = 0; i < 20 && !targetPid; i++) {
    const info = readDaemonInfo(home);
    if (info && info.pid) {
      if (pidAlive(info.pid) && await healthCheck(args.api || info.apiPort || 47832, 1200)) targetPid = info.pid;
    }
    if (!targetPid) await sleep(1000);
  }
  if (!targetPid) { releaseLock(); return; }

  let deadTicks = 0;
  const interval = args.interval > 0 ? args.interval : 4000;
  for (;;) {
    const info = readDaemonInfo(home);
    if (!info || !info.pid) { releaseLock(); return; }            // 已正常停止（daemon.json 被删除）
    if (info.pid !== targetPid) { releaseLock(); return; }        // 已被新守护接管
    const alive = pidAlive(info.pid);
    const healthOk = await healthCheck(args.api || info.apiPort || 47832, 1500);
    if (alive || healthOk) deadTicks = 0;                          // 进程还在（可能正忙）或接口正常 → 不动作
    else deadTicks++;                                              // 连续「进程不在 且 健康不通」才判定意外消失

    let recent = [];
    try {
      const sj = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      if (sj && Array.isArray(sj.restarts)) recent = sj.restarts;
    } catch (e) { /* ignore */ }
    const now = Date.now();
    recent = recent.filter(function (t) { return now - t < 10 * 60 * 1000; });

    const dec = decideWatchdog({ info: info, alive: alive, healthOk: healthOk, deadTicks: deadTicks, recent: recent, now: now });
    if (dec === 'exit') { releaseLock(); return; }
    if (dec === 'giveup') {
      writeLog('守护进程（PID ' + info.pid + '）10 分钟内已自动重启 ' + recent.length + ' 次仍在退出，停止自动重启，请手动运行 Start-DBFlow.cmd 并查看日志');
      releaseLock();
      return;
    }
    if (dec === 'restart') {
      recent.push(now);
      try { fs.writeFileSync(statePath, JSON.stringify({ restarts: recent })); } catch (e) { /* ignore */ }
      writeLog('守护进程（PID ' + info.pid + '）已意外消失（无停止日志），正在自动重启（10 分钟内第 ' + recent.length + ' 次）');
      releaseLock();
      // 真机踩坑（v1.10.1）：无控制台的看门狗直接拉起守护时，子进程会偶发在启动瞬间以退出码 5 静默结束
      // （继承 raw fd / 管道 / cmd 重定向都可能遇到，且与我们自己的代码无关）。因此每次拉起后用「新 PID 存活 + 健康接口正常」
      // 核验，未起来就重试（最多 3 次）；stdio 用 ignore，日志由新守护按 DBFLOW_LOG_FILE 旁路追加到 launcher.log。
      const spawnOnce = function () {
        const nodeExe = process.execPath;
        const bin = path.join(__dirname, '..', 'bin', 'dbflow.js');
        try {
          const child = spawn(nodeExe, [bin, 'start'], {
            cwd: path.join(__dirname, '..'),
            detached: true,
            windowsHide: true,
            stdio: 'ignore',
            env: Object.assign({}, process.env, { DBFLOW_HOME: home, DBFLOW_LOG_FILE: logPath })
          });
          child.on('error', function (e) { writeLog('自动重启失败：' + String((e && e.message) || e)); });
          child.unref();
        } catch (e) {
          writeLog('自动重启失败：' + String((e && e.message) || e));
        }
      };
      const waitUp = async function (oldPid, ms) {
        const until = Date.now() + ms;
        while (Date.now() < until) {
          await sleep(700);
          const cur = readDaemonInfo(home);
          if (cur && cur.pid && cur.pid !== oldPid && pidAlive(cur.pid)) {
            if (await healthCheck(args.api || cur.apiPort || 47832, 1000)) return true;
          }
        }
        return false;
      };
      let up = false;
      for (let attempt = 1; attempt <= 3 && !up; attempt++) {
        if (attempt > 1) writeLog('第 ' + (attempt - 1) + ' 次拉起未成功，正在重试（' + attempt + '/3）');
        spawnOnce();
        up = await waitUp(info.pid, 9000);
      }
      if (!up) writeLog('连续 3 次自动重启均未成功，请手动运行 Start-DBFlow.cmd 并查看上方日志');
      return; // 交棒给新守护（新守护会拉起它自己的看门狗）
    }
    await sleep(interval);
  }
}

if (require.main === module) {
  run().catch(function () { process.exit(0); });
}

module.exports = { decideWatchdog: decideWatchdog, pidAlive: pidAlive, readDaemonInfo: readDaemonInfo };
