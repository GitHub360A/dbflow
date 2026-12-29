'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { CDP, listTargets, waitForPort, sleep } = require('./cdp');
const { findApp, candidateApps, isProcessRunning, isProcessRunningAsync, closeApp } = require('./discover');
const { Daemon, AUDIT_DIR } = require('./daemon');
const store = require('./store');
const { cleanChildEnv } = require('./child-env');
const instance = require('./instance');
const adapt = require('./adapt');
const pkg = require('../package.json');

const VERSION = pkg.version;
const DEFAULT_PORT = Number(process.env.DBFLOW_CDP_PORT || 9222);
const VALID_RULES = ['outsideWrite', 'commands', 'bulkDelete', 'systemTools', 'autoApprove'];

/**
 * v1.10.1：看门狗重新拉起守护时 stdio: 'ignore'（继承 fd 会让子进程偶发以退出码 5 静默结束），
 * 通过环境变量 DBFLOW_LOG_FILE 把本进程 stdout/stderr 同步旁路追加到启动日志（launcher.log），重启后的日志不断档。
 */
function installLogTee(file) {
  // v1.10.2：stdout/stderr 一旦被关闭或管道读端退出，再写就会抛 EPIPE 未捕获异常（曾导致守护进程连环崩溃退出）。
  // 无论是否启用日志旁路，都先挂 error 监听吞掉写管道错误——写日志失败绝不能让守护进程掉线。
  ['stdout', 'stderr'].forEach(function (name) {
    const stream = process[name];
    if (stream && typeof stream.on === 'function') stream.on('error', function () { /* 忽略 EPIPE / 管道关闭 */ });
  });
  if (!file) return;
  const append = function (chunk) {
    try {
      const s = typeof chunk === 'string' ? chunk : (Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk));
      fs.appendFileSync(file, s);
    } catch (e) { /* 日志旁路失败不影响主流程 */ }
  };
  ['stdout', 'stderr'].forEach(function (name) {
    const stream = process[name];
    if (!stream || typeof stream.write !== 'function') return;
    const orig = stream.write.bind(stream);
    stream.write = function (chunk, enc, cb) {
      append(chunk);
      try { return orig(chunk, enc, cb); } catch (e) { return true; }
    };
  });
}
installLogTee(process.env.DBFLOW_LOG_FILE);

/**
 * v1.10.12：守护进程单实例锁。开机自启时伴随/看门狗/监督可能同时拉起 `serve`，
 * 冷启动期间首个实例还没开始监听，单靠健康探测会让第二个实例也放行并回退到 47833 端口 → 双守护。
 * 在 CLI 入口最早阶段用 logs/daemon.lock 互斥：已有存活守护实例时直接退出，不再继续启动。
 */
let daemonLockHandle = null;
function acquireDaemonInstance() {
  if (daemonLockHandle) return true;
  const lockFile = path.join(store.LOG_DIR, 'daemon.lock');
  const r = instance.acquireLock(lockFile, { pid: process.pid });
  if (!r.ok) {
    console.log('豆Flow 本地服务已在运行（PID ' + (r.pid || '?') + '），本实例不再重复启动。');
    return false;
  }
  daemonLockHandle = r;
  process.on('exit', function () { try { r.release(); } catch (e) { /* ignore */ } });
  return true;
}

function parseArgs(argv) {
  const out = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') {
      out.flags.help = true;
    } else if (a === '-v' || a === '--version') {
      out.flags.version = true;
    } else if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq !== -1) {
        out.flags[a.slice(2, eq)] = a.slice(eq + 1);
      } else {
        const k = a.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          out.flags[k] = next;
          i++;
        } else {
          out.flags[k] = true;
        }
      }
    } else {
      out._.push(a);
    }
  }
  return out;
}

function printHelp() {
  console.log([
    '豆Flow（DBFlow）v' + VERSION + ' — 豆包桌面端自动化控制台 · 授权弹窗免打扰',
    '',
    '用法:',
    '  dbflow start                 启动豆Flow：豆包未运行时带调试端口拉起豆包；豆包已在运行则只常驻本地服务（绝不关闭豆包）',
    '  dbflow stop                  停止后台守护进程（豆包客户端保持运行）',
    '  dbflow attach                连接已带调试端口运行的豆包',
    '  dbflow serve                 只常驻本地服务（不重启/不关闭豆包，CDP 恢复后自动注入）',
    '  dbflow status                查看注入面板的免打扰状态',
    '  dbflow set <规则> <on|off>   远程开关规则（需守护进程在跑）',
    '  dbflow doctor                环境体检（找客户端 / 查端口 / 看进程）',
    '  dbflow adapt                 豆包升级适配自检（只读探测 DOM 命中 / 面板注入 / 输出报告）',
    '',
    '规则名:',
    '  outsideWrite   沙箱外写文件免确认',
    '  commands       常用命令免确认',
    '  bulkDelete     大批量删除免确认',
    '  systemTools    系统级工具放行',
    '  autoApprove    弹窗自动点「允许」（兜底）',
    '  master         免打扰总开关',
    '  all            全部规则一键开关',
    '',
    '选项:',
    '  --port <n>     调试端口（默认 9222，也可用环境变量 DBFLOW_CDP_PORT）',
    '  --app <path>   指定豆包可执行文件（也可用环境变量 DOUBAO_APP）',
    '  --target <str> 只注入 url/title 含指定字符串的页面',
    '  --no-restart   豆包已开但无调试端口时不自动重启（改为报错退出）',
    '',
    '示例:',
    '  node bin/dbflow.js start',
    '  node bin/dbflow.js set autoApprove on',
    '  node bin/dbflow.js set master off'
  ].join('\n'));
}

async function checkPort(port) {
  try {
    const res = await fetch('http://127.0.0.1:' + port + '/json/version');
    if (!res.ok) return null;
    return await res.json();
  } catch (e) {
    return null;
  }
}

async function currentDaemonInfo() {
  const info = store.daemonInfo();
  const tryPort = async function (p) {
    try {
      const res = await fetch('http://127.0.0.1:' + p + '/api/health', { signal: AbortSignal.timeout(800) });
      if (!res.ok) return null;
      const h = await res.json();
      return h && h.app === 'dbflow' ? { info: info, port: p, health: h } : null;
    } catch (e) { return null; }
  };
  if (info && info.apiPort) {
    const hit = await tryPort(info.apiPort);
    if (hit) return hit;
  }
  const base = Number((process.env.DBFLOW_API_PORT || store.load().config.apiPort || 47832));
  for (let i = 0; i < 10; i++) {
    const hit = await tryPort(base + i);
    if (hit) return hit;
  }
  return null;
}

function stamp() {
  const d = new Date();
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map(function (n) { return String(n).padStart(2, '0'); }).join(':');
}

function runDaemon(port, flags) {
  if (!acquireDaemonInstance()) return;
  const daemon = new Daemon({
    port: port,
    adaptSelfCheck: process.env.DD_ADAPT_AUTO !== '0',
    target: (flags.target && flags.target !== true) ? flags.target : ((process.env.DBFLOW_TARGET || ''))
  });
  daemon.logger = function () {
    const args = Array.prototype.slice.call(arguments);
    console.log('[' + stamp() + '] ' + args.join(' '));
  };
  console.log('');
  console.log('豆Flow v' + VERSION + ' 已启动  ·  CDP 端口 ' + port + '  ·  Ctrl+C 停止守护进程');
  console.log('本地 API：' + (daemon.apiBase || ('http://127.0.0.1:' + daemon.apiPort)) + '  ·  面板标签：增强/账号/主题/会话/模型/自动化/电脑/关于/设置');
  console.log('提示：免打扰默认「待命」——检测到任务/项目运行（含等待授权确认）时自动开启放行，结束后自动还原。');
  console.log('      在豆包右下角点击机器人按钮可打开面板手动开启或调整；关闭用 dbflow set all off。');
  console.log('审计日志：' + path.join(AUDIT_DIR, 'no-disturb.jsonl'));
  console.log('');
  // v1.10.1 / v1.10.2：独立看门狗（detached，隐藏窗口）——守护进程意外消失且非正常停止时自动拉起并记日志；
  // v1.10.2 增加「看门狗保活」：守护进程每 20 秒检查看门狗锁里的 PID 是否存活，不在（被杀 / 启动交接空档）就立即补拉。
  function watchdogPidAlive(pid) {
    const n = Number(pid);
    if (!n || n <= 0) return false;
    try { process.kill(n, 0); return true; } catch (e) { return !!(e && e.code === 'EPERM'); }
  }
  function watchdogPid() {
    try {
      const cur = JSON.parse(fs.readFileSync(path.join(store.HOME, 'logs', 'watchdog.json'), 'utf8'));
      return cur && cur.pid ? cur.pid : 0;
    } catch (e) { return 0; }
  }
  const spawnWatchdog = function () {
    try {
      const wd = path.join(__dirname, 'watchdog.js');
      if (!fs.existsSync(wd)) return;
      const child = spawn(process.execPath, [wd, '--home', store.HOME, '--api', String(daemon.apiPort || 47832)], {
        cwd: path.join(__dirname, '..'),
        detached: true,
        windowsHide: true,
        stdio: 'ignore',
        env: cleanChildEnv({ DBFLOW_HOME: store.HOME })
      });
      child.on('error', function (e) { console.log('[看门狗] 拉起失败: ' + String((e && e.message) || e)); });
      child.unref();
    } catch (e) { console.log('[看门狗] 拉起异常: ' + String((e && e.message) || e)); }
  };
  let watchdogTimer = null;
  const ensureWatchdog = function () {
    try {
      const pid = watchdogPid();
      if (pid && watchdogPidAlive(pid)) return;
      spawnWatchdog();
    } catch (e) { /* ignore */ }
  };
  daemon.start().then(function () {
    spawnWatchdog();
    watchdogTimer = setInterval(ensureWatchdog, 20000);
    if (watchdogTimer.unref) watchdogTimer.unref();
  }).catch(function (e) { console.log('[启动] 异常: ' + e.message); });

  const bye = function () {
    console.log('\n[退出] 守护进程已停止（豆包客户端保持运行）');
    if (watchdogTimer) { try { clearInterval(watchdogTimer); } catch (e) { /* ignore */ } }
    const fallback = setTimeout(function () { process.exit(0); }, 1200);
    if (fallback.unref) fallback.unref();
    Promise.resolve()
      .then(function () { return daemon.stopGraceful ? daemon.stopGraceful() : daemon.stop(); })
      .catch(function () { try { daemon.stop(); } catch (e) { /* ignore */ } })
      .finally(function () { clearTimeout(fallback); process.exit(0); });
  };
  process.on('SIGINT', bye);
  process.on('SIGTERM', bye);
  // v1.10.1：守护进程异常/崩溃时把栈写进日志（launcher.log），方便事后定位「本地服务未连接」原因；不再静默退出
  // v1.10.2：崩溃日志改为直接同步追加到 launcher.log（不依赖可能已断开的 stdout），并加一次性守卫，杜绝 EPIPE 连环崩溃。
  let crashHandled = false;
  const safeCrashLog = function (line) {
    try {
      const dir = path.join(store.HOME, 'logs');
      fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(path.join(dir, 'launcher.log'), '[' + stamp() + '] ' + line + '\r\n');
    } catch (x) { /* 写日志再失败也不能再抛出 */ }
  };
  process.on('uncaughtException', function (e) {
    if (crashHandled) return;
    crashHandled = true;
    safeCrashLog('[崩溃] 守护进程未捕获异常: ' + String((e && e.stack ? e.stack : e)).replace(/\r?\n/g, ' | '));
    try { if (daemon && daemon.audit) daemon.audit({ type: 'daemon-crash', error: String((e && e.message) || e).slice(0, 200) }); } catch (x) { /* ignore */ }
    setTimeout(function () { process.exit(1); }, 80);
  });
  process.on('unhandledRejection', function (e) {
    safeCrashLog('[异常] 守护进程未处理的 Promise 拒绝: ' + String((e && e.stack ? e.stack : e)).replace(/\r?\n/g, ' | '));
  });
  return daemon;
}

async function cmdStart(port, flags) {
  console.log('豆Flow v' + VERSION);
  if (!acquireDaemonInstance()) return;

  const existing = await currentDaemonInfo();
  if (existing) {
    console.log('豆Flow 守护进程已在运行（PID ' + (existing.info && existing.info.pid || '?') + '，API 端口 ' + existing.port + '）。');
    console.log('如需重启：先运行 dbflow stop，再运行 start。');
    return;
  }

  const info = await checkPort(port);
  if (info) {
    console.log('检测到调试端口 ' + port + ' 已开启，直接接管（等同于 attach）。');
    return runDaemon(port, flags);
  }

  let appPath = flags.app || flags.appPath || process.env.DOUBAO_APP || '';
  if (typeof appPath !== 'string') appPath = '';

  if (!appPath) {
    const found = await findApp();
    if (found) {
      appPath = found.path;
      console.log('探测到豆包客户端（' + found.from + '）：' + appPath);
    } else {
      console.log('正在从注册表/快捷方式/运行中进程深度探测豆包路径…');
    }
  }

  if (!appPath || !fs.existsSync(appPath)) {
    console.error('✗ 没找到豆包客户端可执行文件（已查注册表 / 快捷方式 / 运行进程 / 常见路径）。');
    console.error('');
    console.error('  请手动指定豆包主程序 Doubao.exe 的完整路径，二选一：');
    console.error('  ① 在解压目录的 scripts 文件夹里新建一个 doubao-app.txt，把路径贴进去（一行），再双击启动。');
    console.error('     例：C:\\Users\\admin\\AppData\\Local\\Doubao\\Application\\app\\Doubao.exe');
    console.error('  ② 命令行：dbflow start --app "Doubao.exe完整路径"');
    console.error('');
    console.error('  不知道路径？打开任务管理器 → 找到豆包进程 → 右键「打开文件所在的位置」，把地址栏路径连同 Doubao.exe 一起贴进去。');
    const cands = candidateApps();
    if (cands.length) {
      console.error('  已尝试的常见路径:');
      cands.forEach(function (p) {
        console.error('    ' + (fs.existsSync(p) ? '✓ ' : '· ') + p);
      });
    }
    process.exitCode = 1;
    return;
  }

  // v1.10.7：绝不自动关闭正在运行的豆包（保护用户正在进行的任务与宿主客户端）。
  // 豆包在跑但没有调试端口时只常驻本地 API（serve），待用户从带 9222 的入口重开后自动注入；
  // 只有豆包完全没运行时，start 才带调试端口拉起（「启动豆Flow 拉起豆包」方向）。
  const running = await isProcessRunningAsync();
  if (running !== false) {
    console.log('检测到豆包已在运行，但没有调试端口 ' + port + '。');
    console.log('为保护正在进行的任务，绝不关闭或重开豆包；只常驻本地服务（serve）。');
    console.log('需要面板时，请从桌面「豆包」快捷方式重开豆包（已带 --remote-debugging-port=' + port + '）。');
    return cmdServe(port, flags);
  }

  console.log('拉起豆包: ' + appPath);
  console.log('启动参数: --remote-debugging-port=' + port);
  let launchError = null;
  let notifyLaunchError = null;
  const launchErrorPromise = new Promise(function (resolve) { notifyLaunchError = resolve; });
  let child;
  try {
    child = spawn(appPath, ['--remote-debugging-port=' + port], {
      detached: true,
      stdio: 'ignore',
      windowsHide: false
    });
  } catch (e) {
    console.error('✗ 启动豆包失败：' + (e && e.message ? e.message : e));
    process.exitCode = 12;
    return;
  }
  // 必须监听 error：路径失效/无权限时 spawn 会异步触发 error，未监听会让本进程直接崩溃
  child.on('error', function (e) { launchError = e; if (notifyLaunchError) notifyLaunchError(); });
  child.unref();

  console.log('等待调试端口就绪…');
  let portReady = false;
  try {
    await Promise.race([
      waitForPort(port, 30000, function (sec) {
        if (sec > 0 && sec % 5 === 0) console.log('  …已等待 ' + sec + 's');
      }).then(function () { portReady = true; }),
      launchErrorPromise
    ]);
  } catch (e) { /* 等待超时 → portReady 仍为 false */ }
  if (launchError) {
    console.error('✗ 启动豆包失败：' + (launchError.message || launchError));
    process.exitCode = 12;
    return;
  }
  if (!portReady) {
    console.error('✗ 豆包已重新启动，但调试端口 ' + port + ' 一直未就绪。');
    console.error('  可能原因：该版本豆包不支持调试端口，或需要特定启动方式。可用 --no-restart 手动排查。');
    process.exitCode = 11;
    return;
  }
  console.log('✓ 调试端口 ' + port + ' 已就绪');
  return runDaemon(port, flags);
}

async function cmdAttach(port, flags) {
  const info = await checkPort(port);
  if (!info) {
    console.error('✗ 调试端口 ' + port + ' 不可用。');
    console.error('  请确认豆包是用 --remote-debugging-port=' + port + ' 启动的，或直接运行 start。');
    process.exitCode = 1;
    return;
  }
  console.log('连接到已有调试端口 ' + port + (info.Browser ? '（' + info.Browser + '）' : ''));
  return runDaemon(port, flags);
}

/**
 * v1.10.5：只常驻本地 API 与守护循环，绝不检查/关闭/重开豆包进程。
 * CDP 不可达时守护会降频重试（daemon.tick 已有自愈），豆包带调试端口起来后自动注入面板；
 * 因此「本地服务未连接：Failed to fetch」不再依赖豆包的启动方式。
 * 自动恢复链路（常驻监督 / 伴随 / 看门狗）一律走这个入口。
 */
async function cmdServe(port, flags) {
  if (!acquireDaemonInstance()) return;
  const cur = await currentDaemonInfo();
  if (cur) {
    console.log('豆Flow 本地服务已在运行（端口 ' + cur.port + '），无需重复拉起。');
    return;
  }
  console.log('豆Flow v' + VERSION + ' 本地服务常驻模式（不触碰豆包进程）');
  return runDaemon(port, flags);
}

async function cmdStop() {
  const info = store.daemonInfo();
  const token = store.token();
  let stopped = false;
  const ports = [];
  if (info && info.apiPort) ports.push(info.apiPort);
  const base = Number((process.env.DBFLOW_API_PORT || store.load().config.apiPort || 47832));
  for (let i = 0; i < 10; i++) if (ports.indexOf(base + i) === -1) ports.push(base + i);

  for (const p of ports) {
    try {
      const res = await fetch('http://127.0.0.1:' + p + '/api/shutdown', {
        method: 'POST',
        headers: { 'X-DD-Token': token },
        signal: AbortSignal.timeout(1200)
      });
      if (res.ok) { stopped = true; break; }
    } catch (e) { /* 试下一个端口 */ }
  }

  if (!stopped && info && store.pidAlive(info.pid)) {
    try { process.kill(info.pid, 'SIGTERM'); stopped = true; } catch (e) { /* ignore */ }
  }

  if (!stopped) {
    store.clearDaemonInfo();
    console.log('豆Flow 当前没有在运行。');
    return;
  }

  for (let i = 0; i < 30; i++) {
    await sleep(150);
    const alive = info && store.pidAlive(info.pid);
    if (!alive) break;
  }
  store.clearDaemonInfo(info && info.pid);
  console.log('豆Flow 已停止（豆包客户端保持运行，账号数据未删除）。');
}

async function cmdStatus(port, flags) {
  const info = await checkPort(port);
  if (!info) {
    console.error('✗ 调试端口 ' + port + ' 不可用。先运行 start，或确认豆包带 --remote-debugging-port=' + port + ' 启动。');
    process.exitCode = 1;
    return;
  }
  const targets = await listTargets(port);
  if (!targets.length) {
    console.log('调试端口在线，但没有发现可注入的页面 target。');
    return;
  }
  let found = 0;
  for (const t of targets) {
    let cdp;
    try {
      cdp = await new CDP(t.webSocketDebuggerUrl).connect();
      const st = await cdp.evaluate('window.__DBFLOW__ ? window.__DBFLOW__.getState() : null');
      if (!st) continue;
      found++;
      console.log('\n页面: ' + (t.title || t.url || t.id));
      console.log('  免打扰模式: ' + (st.master ? '✓ 开启' : '✗ 关闭'));
      Object.keys(st.rules).forEach(function (k) {
        console.log('  - ' + k.padEnd(12) + ' : ' + (st.rules[k] ? '开' : '关'));
      });
      console.log('  已自动放行: ' + st.stats.autoAllowed + ' 次');
      if (st.stats.lastAutoAt) {
        console.log('  最近一次: ' + new Date(st.stats.lastAutoAt).toLocaleString('zh-CN') + ' · ' + st.stats.lastAutoText);
      }
    } catch (e) {
      /* 某个页面连不上就跳过 */
    } finally {
      if (cdp) cdp.close();
    }
  }
  if (!found) {
    console.log('还连不上已注入的页面（先运行 start 或 attach 让守护进程注入）。');
  }
}

async function cmdSet(port, flags, args) {
  const key = args[0];
  const raw = args[1];

  if (!key || raw === undefined) {
    console.error('用法: dbflow set <规则|master|all> <on|off>');
    console.error('规则: ' + VALID_RULES.join(' / '));
    process.exitCode = 1;
    return;
  }
  if (key !== 'master' && key !== 'all' && VALID_RULES.indexOf(key) === -1) {
    console.error('未知规则: ' + key + '。可用: ' + VALID_RULES.join(' / ') + ' / master / all');
    process.exitCode = 1;
    return;
  }
  const on = /^(on|true|1|开|开启)$/i.test(String(raw));

  const targets = await listTargets(port);
  let hit = 0;
  for (const t of targets) {
    let cdp;
    try {
      cdp = await new CDP(t.webSocketDebuggerUrl).connect();
      let expr;
      if (key === 'master') expr = 'window.__DBFLOW__.setMaster(' + on + ')';
      else if (key === 'all') expr = 'window.__DBFLOW__.setAll(' + on + ')';
      else expr = 'window.__DBFLOW__.setRule(' + JSON.stringify(key) + ',' + on + ')';
      const r = await cdp.evaluate('window.__DBFLOW__ ? (' + expr + ') : undefined');
      if (r !== undefined && r !== null) hit++;
    } catch (e) {
      /* ignore */
    } finally {
      if (cdp) cdp.close();
    }
  }
  if (!hit) {
    console.error('没有找到已注入豆Flow的页面，先运行 start 或 attach。');
    process.exitCode = 1;
    return;
  }
  console.log('已设置 ' + key + ' = ' + (on ? '开' : '关') + '（' + hit + ' 个页面生效）');
}

async function cmdDoctor(port, flags) {
  console.log('豆Flow 环境体检');
  console.log('  平台: ' + process.platform + ' / Node ' + process.version);
  console.log('  内置 WebSocket: ' + (typeof WebSocket !== 'undefined' ? '✓' : '✗（需要 Node 22+）'));

  let appPath = (flags.app && flags.app !== true) ? flags.app : (process.env.DOUBAO_APP || '');
  let appFrom = '';
  if (!appPath) {
    const found = await findApp();
    if (found) { appPath = found.path; appFrom = found.from; }
  }
  if (appPath && fs.existsSync(appPath)) {
    console.log('  豆包客户端: ✓ ' + appPath + (appFrom ? '（' + appFrom + '）' : ''));
  } else {
    console.log('  豆包客户端: ✗ 没找到（用 --app 或 DOUBAO_APP 指定）');
    candidateApps().forEach(function (p) {
      console.log('    ' + (fs.existsSync(p) ? '✓ ' : '· ') + p);
    });
  }

  console.log('  豆包进程运行中: ' + (isProcessRunning() ? '是' : '否'));

  const info = await checkPort(port);
  console.log('  CDP 端口 ' + port + ': ' + (info ? '✓ 可连接' + (info.Browser ? '（' + info.Browser + '）' : '') : '✗ 未开启'));
  let apiOk = false;
  try {
    const r = await fetch('http://127.0.0.1:' + ((process.env.DBFLOW_API_PORT || 47832)) + '/api/health');
    if (r.ok) {
      const h = await r.json();
      apiOk = true;
      console.log('  本地 API: ✓ ' + h.version + '（http://127.0.0.1:' + ((process.env.DBFLOW_API_PORT || 47832)) + '）');
    }
  } catch (e) { /* ignore */ }
  if (!apiOk) console.log('  本地 API: ✗ 未启动（守护进程没在跑时正常，start/attach 后会监听 47832）');
  if (info) {
    try {
      const targets = await listTargets(port);
      console.log('  可注入页面数: ' + targets.length);
      targets.forEach(function (t) {
        console.log('    · [' + (t.title || '无标题') + '] ' + (t.url || '').slice(0, 80));
      });
    } catch (e) { /* ignore */ }
  } else {
    console.log('    下一步：运行 dbflow start（会自动带调试端口拉起豆包）');
  }
}

async function cmdAdapt(port, flags) {
  const report = await adapt.probeAll(port);
  const saved = adapt.saveReport(report);
  if (flags.json) {
    console.log(JSON.stringify({ report: report, saved: saved }, null, 2));
    if (report.summary.level === 'missing') process.exitCode = 2;
    return;
  }
  console.log('豆包版本升级适配自检（只读，不改动页面与进程）');
  console.log('  CDP 端口 ' + report.cdpPort + ': ' +
    (report.cdpOk ? '✓ ' + (report.browser && report.browser.raw ? report.browser.raw : '可连接') : '✗ 未开启'));
  const sum = report.summary || { level: 'missing', pages: 0, okPages: 0, advice: [] };
  console.log('  探测对话页: ' + sum.pages + ' · 完全通过: ' + sum.okPages +
    ' · 跳过后台页: ' + (sum.skippedBackground || 0) + ' · 适配等级: ' + sum.level);
  report.pages.forEach(function (p) {
    const s = p.score;
    if (p.skipped) { console.log('  · [' + (p.title || '后台页') + '] 跳过（' + (p.skipReason === 'non-chat' ? '非对话页' : '无聊天 DOM') + '）'); return; }
    if (!s) { console.log('  · [' + (p.title || '无标题') + '] 探测失败: ' + (p.error || '无响应')); return; }
    if (s.blank) { console.log('  · [' + (p.title || '无标题') + '] 页面空白/尚未渲染完成（不判定为选择器失效）'); return; }
    const miss = s.checks.filter(c => !c.ok && !c.optional).map(c => c.label);
    const emptyNote = s.emptyChat ? ' · 当前为空对话（消息节点未校验）' : '';
    console.log('  · [' + (p.title || '无标题') + '] ' +
      ('注入 ' + (s.dbflowVersion || '否') + ' · 输入框可见 ' + s.visibleComposer +
        ' · ' + (miss.length ? ('核心未命中 ' + miss.join('/')) : '核心全部命中') + emptyNote));
  });
  if (sum.advice && sum.advice.length) {
    console.log('  建议:');
    sum.advice.forEach(function (a) { console.log('    - ' + a); });
  }
  if (saved.ok) console.log('  报告: ' + saved.reportFile + (saved.changed ? '（版本/等级变化已写入审计）' : ''));
  if (sum.level === 'missing') process.exitCode = 2;
}

function main(argv) {
  const parsed = parseArgs(argv);
  const flags = parsed.flags;
  const cmd = (parsed._[0] || 'help').toLowerCase();
  const port = Number((flags.port && flags.port !== true ? flags.port : DEFAULT_PORT));

  if (flags.version) { console.log(VERSION); return Promise.resolve(); }
  if (flags.help || cmd === 'help') { printHelp(); return Promise.resolve(); }
  if (Number.isNaN(port) || port <= 0 || port > 65535) {
    console.error('端口不合法: ' + flags.port);
    process.exitCode = 1;
    return Promise.resolve();
  }

  if (cmd === 'doctor') return cmdDoctor(port, flags);
  if (cmd === 'adapt') return cmdAdapt(port, flags);
  if (cmd === 'start') return cmdStart(port, flags);
  if (cmd === 'stop') return cmdStop();
  if (cmd === 'attach') return cmdAttach(port, flags);
  if (cmd === 'serve') return cmdServe(port, flags);
  if (cmd === 'status') return cmdStatus(port, flags);
  if (cmd === 'set') return cmdSet(port, flags, parsed._.slice(1));

  console.error('未知命令: ' + cmd);
  printHelp();
  process.exitCode = 1;
  return Promise.resolve();
}

module.exports = { main: main };
