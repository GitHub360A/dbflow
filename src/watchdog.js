#!/usr/bin/env node
'use strict';
/**
 * 豆Flow 守护进程看门狗（v1.10.1 引入；v1.10.2 加固）
 *
 * 背景：真机曾出现「面板提示本地服务未连接」，排查发现 node 守护进程在某时刻无声消失（无停止日志、无崩溃栈），
 * 而启动器拉起守护进程后即退出（不常驻），因此没有任何角色负责把它拉回来。
 * 本脚本由 `cli.js start` 在守护就绪后以 detached 方式拉起（独立进程、隐藏窗口），每 4 秒检查：
 *   - daemon.json 是否还在、PID 是否还是它（被正常停止 → 自行退出）；
 *   - 原守护 PID 是否存活、/api/health 是否正常响应；
 *   - 连续两次确认「进程不在 且 健康接口不通」→ 判定意外消失；或「进程在但接口连续 45 秒无响应」→ 判定接口卡死；
 *     写 launcher.log 并用 `node bin/dbflow.js start` 独立重新拉起守护；重启成功后继续由自己看守（不交棒，无空档）。
 *   - 10 分钟内重启达到 4 次后进入 60 秒冷却再继续自动恢复（**永不放弃**，避免必须手动重启）。
 *   - 守护进程每 20 秒检查本看门狗锁文件里的 PID 是否存活，看门狗自己被误杀/交接空档会被立即补拉（cli.js ensureWatchdog）。
 *
 * 用法（无需手工执行，由守护进程自动拉起）：
 *   node src/watchdog.js --home <数据目录> --api <API 端口>
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { cleanChildEnv } = require('./child-env');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--home') out.home = argv[++i];
    else if (a === '--api') out.api = argv[++i];
    else if (a === '--interval') out.interval = Number(argv[++i]) || 0;
    else if (a === '--hang-limit') out.hangLimit = Number(argv[++i]) || 0;
    else if (a === '--backoff-ms') out.backoffMs = Number(argv[++i]) || 0;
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
 * state = { info, alive, healthOk, deadTicks, hangTicks, hangLimit, restarts, maxRestarts, windowMs, now, recent }
 *   info        daemon.json 内容（null = 已正常停止）
 *   alive       守护 PID 是否存活
 *   healthOk    /api/health 是否正常
 *   deadTicks   连续「进程不在 且 健康不通」的次数
 *   hangTicks   连续「进程在 但 健康不通」的次数（接口卡死判定）
 *   hangLimit   接口卡死阈值（默认 12 次 ≈ 45 秒）
 *   recent      滑动窗口内（默认 10 分钟）最近自动重启时间戳数组
 * 返回 'exit' | 'restart' | 'wait' | 'backoff'
 *   backoff = 10 分钟内重启次数达上限，进入冷却后继续自动恢复（v1.10.2 不再永久放弃）
 */
function decideWatchdog(st) {
  st = st || {};
  if (!st.info || !st.info.pid) return 'exit';
  const alive = !!st.alive;
  const healthOk = !!st.healthOk;
  if (alive && healthOk) return 'wait';
  if (alive && !healthOk) {
    const hangLimit = st.hangLimit === undefined ? 12 : Number(st.hangLimit);
    return (Number(st.hangTicks) || 0) >= hangLimit ? 'restart' : 'wait';
  }
  if (healthOk) return 'wait';
  if ((Number(st.deadTicks) || 0) < 2) return 'wait';
  const windowMs = Number(st.windowMs) || 10 * 60 * 1000;
  const maxRestarts = st.maxRestarts === undefined ? 4 : Number(st.maxRestarts);
  const now = Number(st.now) || Date.now();
  const recent = (st.recent || []).filter(function (t) { return now - t < windowMs; });
  if (recent.length >= maxRestarts) return 'backoff';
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

  // 单实例锁（v1.10.2）：若锁被另一个存活的看门狗持有，先等最多 12 秒看它是否交接退出；
  // 避免「新守护刚拉起新看门狗，旧看门狗还没到下一个检查周期」时新看门狗直接退出、出现无人看守的空档。
  let claimed = false;
  for (let i = 0; i < 12 && !claimed; i++) {
    let cur = null;
    try { cur = JSON.parse(fs.readFileSync(lockPath, 'utf8')); } catch (e) { /* 无锁或损坏 */ }
    if (cur && cur.pid && cur.pid !== process.pid && pidAlive(cur.pid)) { await sleep(1000); continue; }
    try { fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, daemonPid: 0, at: Date.now() })); claimed = true; } catch (e) { await sleep(500); }
  }
  if (!claimed) return;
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

  // v1.10.3：Go 常驻监督在线时，优先让它拉起守护（不同失效域、更可靠）；
  // 最多让 3 轮（约 12 秒），仍未恢复则本看门狗自己拉起，避免监督僵死形成死角。
  let deferTicks = 0;
  const supervisorActive = function () {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(logsDir, 'supervisor.json'), 'utf8'));
      return !!(j && j.pid && pidAlive(j.pid));
    } catch (e) { return false; }
  };
  let deadTicks = 0;
  let hangTicks = 0;
  let backoffLogged = false;
  const interval = args.interval > 0 ? args.interval : 4000;
  const hangLimit = args.hangLimit > 0 ? args.hangLimit : Math.max(3, Math.ceil(45000 / interval));
  const backoffMs = args.backoffMs > 0 ? args.backoffMs : 60000;
  for (;;) {
    const info = readDaemonInfo(home);
    if (!info || !info.pid) { releaseLock(); return; }            // 已正常停止（daemon.json 被删除）
    if (info.pid !== targetPid) { releaseLock(); return; }        // 已被新守护取代（新守护的看门狗接管）
    // 心跳：让守护进程的 ensureWatchdog 知道看门狗还活着
    try { fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, daemonPid: targetPid, at: Date.now() })); } catch (e) { /* ignore */ }
    const alive = pidAlive(info.pid);
    const healthOk = await healthCheck(args.api || info.apiPort || 47832, 1500);
    if (alive && !healthOk) hangTicks++; else hangTicks = 0;
    if (!alive && !healthOk) deadTicks++; else deadTicks = 0;

    let recent = [];
    try {
      const sj = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      if (sj && Array.isArray(sj.restarts)) recent = sj.restarts;
    } catch (e) { /* ignore */ }
    const now = Date.now();
    recent = recent.filter(function (t) { return now - t < 10 * 60 * 1000; });

    const dec = decideWatchdog({ info: info, alive: alive, healthOk: healthOk, deadTicks: deadTicks, hangTicks: hangTicks, hangLimit: hangLimit, recent: recent, now: now });
    if (dec === 'exit') { releaseLock(); return; }
    if (dec === 'backoff') {
      if (!backoffLogged) {
        writeLog('守护进程（PID ' + info.pid + '）10 分钟内已自动重启 ' + recent.length + ' 次仍在退出，进入冷却 ' + Math.round(backoffMs / 1000) + ' 秒后继续自动恢复（不会放弃）');
        backoffLogged = true;
      }
      await sleep(backoffMs);
      continue;
    }
    if (dec === 'restart') {
      if (supervisorActive() && deferTicks < 3) {
        deferTicks++;
        writeLog('常驻监督在线，等待其自动拉起守护进程（第 ' + deferTicks + ' 次）');
        await sleep(interval);
        continue;
      }
      deferTicks = 0;
      backoffLogged = false;
      recent.push(now);
      try { fs.writeFileSync(statePath, JSON.stringify({ restarts: recent })); } catch (e) { /* ignore */ }
      const why = alive ? ('API 连续 ' + hangTicks + ' 次无响应（进程在但本地接口卡死）') : '已意外消失（无停止日志）';
      writeLog('守护进程（PID ' + info.pid + '）' + why + '，正在自动重启（10 分钟内第 ' + recent.length + ' 次）');
      // 不释放锁：由本看门狗继续看守；新守护启动后尝试的看门狗会因锁被占用自动退出，不会出现两只看门狗并存。
      // 真机踩坑（v1.10.1）：无控制台的看门狗直接拉起守护时，子进程会偶发在启动瞬间以退出码 5 静默结束
      // （继承 raw fd / 管道 / cmd 重定向都可能遇到，且与我们自己的代码无关）。因此每次拉起后用「新 PID 存活 + 健康接口正常」
      // 核验，未起来就重试（最多 3 次）；stdio 用 ignore，日志由新守护按 DBFLOW_LOG_FILE 旁路追加到 launcher.log。
      const spawnOnce = function () {
        const nodeExe = process.execPath;
        const bin = path.join(__dirname, '..', 'bin', 'dbflow.js');
        try {
          // v1.10.12：自动恢复只走 serve（与 v1.10.5 铁律一致，绝不触发 start 的拉起豆包分支）；
          // 新守护若发现另有存活实例（单实例锁）会自行退出，不会形成双守护。
          const child = spawn(nodeExe, [bin, 'serve'], {
            cwd: path.join(__dirname, '..'),
            detached: true,
            windowsHide: true,
            stdio: 'ignore',
            env: cleanChildEnv({ DBFLOW_HOME: home, DBFLOW_LOG_FILE: logPath })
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
            if (await healthCheck(args.api || cur.apiPort || 47832, 1000)) return cur.pid;
          }
        }
        return 0;
      };
      let upPid = 0;
      for (let attempt = 1; attempt <= 3 && !upPid; attempt++) {
        if (attempt > 1) writeLog('第 ' + (attempt - 1) + ' 次拉起未成功，正在重试（' + attempt + '/3）');
        spawnOnce();
        upPid = await waitUp(info.pid, 9000);
      }
      if (upPid) {
        targetPid = upPid;
        deadTicks = 0;
        hangTicks = 0;
        writeLog('守护进程已自动恢复（新 PID ' + upPid + '），看门狗继续看守');
      } else {
        writeLog('连续 3 次自动重启均未成功，稍后继续自动重试（不会放弃）');
      }
      await sleep(interval); // v1.10.3：重启分支也按周期节流，避免失败时紧密空转
      continue;
    }
    await sleep(interval);
  }
}

if (require.main === module) {
  run().catch(function () { process.exit(0); });
}

module.exports = { decideWatchdog: decideWatchdog, pidAlive: pidAlive, readDaemonInfo: readDaemonInfo };
