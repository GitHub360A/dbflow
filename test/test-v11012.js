'use strict';
// v1.10.12：守护单实例锁（开机多路拉起不再双守护）+ 看门狗恢复走 serve + 日志不再重复写
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { cleanChildEnv } = require('../src/child-env');

const ROOT = path.resolve(__dirname, '..');
const tmpHome = path.join(os.tmpdir(), 'dbflow-v11012-' + Date.now());
fs.rmSync(tmpHome, { recursive: true, force: true });
fs.mkdirSync(path.join(tmpHome, 'logs'), { recursive: true });

const instance = require('../src/instance');
let passed = 0;
function ok(name) { passed++; console.log('  ✓ ' + name); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function getHealth(port) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/health', timeout: 600 });
    req.on('response', (res) => { let s = ''; res.on('data', (d) => s += d); res.on('end', () => { try { resolve(JSON.parse(s)); } catch (e) { resolve(null); } }); });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
  });
}
function postShutdown(port, token) {
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/api/shutdown', method: 'POST', timeout: 1500, headers: { 'X-DD-Token': token } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.on('error', () => resolve(0));
    req.on('timeout', () => { req.destroy(); resolve(0); });
    req.end();
  });
}

(async function () {
  console.log('\n[A] 单实例锁（logs/daemon.lock）单元行为');
  const lockFile = path.join(tmpHome, 'logs', 'unit.lock');
  const r1 = instance.acquireLock(lockFile, { pid: 11111, isAlive: () => true });
  assert.strictEqual(r1.ok, true, '首次应获取成功');
  assert.strictEqual(JSON.parse(fs.readFileSync(lockFile, 'utf8')).pid, 11111);
  const r2 = instance.acquireLock(lockFile, { pid: 22222, isAlive: (p) => Number(p) === 11111 });
  assert.strictEqual(r2.ok, false, '存活 PID 占用时应拒绝');
  assert.strictEqual(r2.pid, 11111);
  assert.strictEqual(instance.releaseLock(lockFile, 22222), false, '非持有者不能释放');
  assert(fs.existsSync(lockFile), '非持有者释放失败后锁仍在');
  assert.strictEqual(r1.release(), true, '持有者可释放');
  assert(!fs.existsSync(lockFile), '释放后锁文件应删除');

  fs.writeFileSync(lockFile, JSON.stringify({ pid: 33333, at: 1 }));
  const r3 = instance.acquireLock(lockFile, { pid: 44444, isAlive: () => false });
  assert.strictEqual(r3.ok, true, '陈旧锁（PID 已死）应清理并接管');
  r3.release();

  fs.writeFileSync(lockFile, '{bad');
  const old = new Date(Date.now() - 60000);
  fs.utimesSync(lockFile, old, old);
  const r4 = instance.acquireLock(lockFile, { pid: 55555, staleMs: 5000 });
  assert.strictEqual(r4.ok, true, '过期的损坏锁文件应清理并接管');
  r4.release();

  fs.writeFileSync(lockFile, '{bad');
  const r5 = instance.acquireLock(lockFile, { pid: 66666, staleMs: 5000 });
  assert.strictEqual(r5.ok, false, '刚创建但尚未写入内容的锁应视为占用中（写入窗口）');
  fs.unlinkSync(lockFile);
  ok('首次获取 / 存活占用拒绝 / 非持有者不可释放 / 陈旧锁接管 / 损坏新锁视为占用');

  console.log('\n[B] 接线：CLI 入口互斥、看门狗恢复走 serve、启动器单行日志与冷启动等待');
  const cli = fs.readFileSync(path.join(ROOT, 'src', 'cli.js'), 'utf8');
  assert(cli.includes("const instance = require('./instance');"), 'cli 应引入 instance');
  assert(cli.includes("path.join(store.LOG_DIR, 'daemon.lock')"), '锁文件应为 logs/daemon.lock');
  const iServe = cli.indexOf('async function cmdServe');
  const iServeLock = cli.indexOf('acquireDaemonInstance()', iServe);
  const iServeProbe = cli.indexOf('currentDaemonInfo()', iServe);
  assert(iServeLock > iServe && iServeLock < iServeProbe, 'cmdServe 必须先拿锁再做健康探测');
  const iRun = cli.indexOf('function runDaemon');
  const iRunLock = cli.indexOf('acquireDaemonInstance()', iRun);
  const iRunNew = cli.indexOf('new Daemon(', iRun);
  assert(iRunLock > iRun && iRunLock < iRunNew, 'runDaemon 必须在构造守护前拿锁');
  const iStart = cli.indexOf('async function cmdStart');
  assert(cli.indexOf('acquireDaemonInstance()', iStart) > iStart, 'cmdStart 也应先拿锁');
  const wd = fs.readFileSync(path.join(ROOT, 'src', 'watchdog.js'), 'utf8');
  assert(wd.includes("[bin, 'serve']"), '看门狗自动恢复必须走 serve');
  assert(!wd.includes("[bin, 'start']"), '看门狗不得再走 start（可能触发拉起豆包分支）');
  const go = fs.readFileSync(path.join(ROOT, 'scripts', 'windows-native', 'main.go'), 'utf8');
  assert(go.includes('const companionReadyWaitTicks = 120'), '伴随冷启动等待应扩到 120×500ms=60 秒');
  const iComp = go.indexOf('func runCompanion');
  assert(go.indexOf('i < companionReadyWaitTicks', iComp) > iComp, 'runCompanion 的等待循环应使用新常量');
  const iLd = go.indexOf('func launchDaemonDetached');
  const iLdEnd = go.indexOf('\nfunc ', iLd + 10);
  const ldBody = go.slice(iLd, iLdEnd);
  assert(!ldBody.includes('"DBFLOW_LOG_FILE="+logPath'), '启动器拉起守护时不应同时传 DBFLOW_LOG_FILE（否则每行日志写两遍）');
  assert(ldBody.includes('"DBFLOW_LAUNCHER=1"'), '启动器环境应保留 DBFLOW_LAUNCHER 标记');
  ok('CLI 三入口拿锁顺序、看门狗 serve、启动器等待 60 秒且日志单写均已接线');

  console.log('\n[C] 真进程集成：第二个 serve 被单实例锁拒绝，不产生 47833 式第二守护，停止后锁释放');
  const apiPort = 48512;
  const childEnv = cleanChildEnv({
    DBFLOW_HOME: tmpHome,
    DBFLOW_CDP_PORT: '9433',
    DBFLOW_API_PORT: String(apiPort),
    DBFLOW_LAUNCHER: '1',
    DD_POWER_DRY_RUN: '1',
    DD_ADAPT_AUTO: '0'
  });
  const spawnServe = () => spawn(process.execPath, [path.join(ROOT, 'bin', 'dbflow.js'), 'serve'], {
    cwd: ROOT, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true
  });
  const first = spawnServe();
  let firstOut = '';
  first.stdout.on('data', (d) => { firstOut += d; });
  first.stderr.on('data', () => {});
  let health = null;
  for (let i = 0; i < 120; i++) {
    await sleep(250);
    health = await getHealth(apiPort);
    if (health && health.app === 'dbflow') break;
  }
  assert(health && health.app === 'dbflow', '第一个 serve 应启动并监听 ' + apiPort + '，输出：' + firstOut.slice(-300));
  const second = spawnServe();
  let secondOut = '';
  second.stdout.on('data', (d) => { secondOut += d; });
  second.stderr.on('data', () => {});
  const secondExit = await new Promise((resolve) => {
    let done = false;
    const t = setTimeout(() => { if (!done) { done = true; try { second.kill(); } catch (e) { /* ignore */ } resolve('timeout'); } }, 12000);
    second.on('exit', (code) => { if (!done) { done = true; clearTimeout(t); resolve(code); } });
  });
  assert.notStrictEqual(secondExit, 'timeout', '第二个 serve 应自行退出而不是常驻');
  assert(secondOut.includes('已在运行'), '第二个 serve 应提示已在运行，实际输出：' + secondOut.slice(0, 300));
  assert.strictEqual(await getHealth(apiPort + 1), null, '不应出现第二个端口的守护实例');
  const lockRaw = JSON.parse(fs.readFileSync(path.join(tmpHome, 'logs', 'daemon.lock'), 'utf8'));
  assert.strictEqual(lockRaw.pid, first.pid, '锁文件应记录首个守护 PID');
  assert.strictEqual(await getHealth(apiPort) !== null, true, '首个守护不应被第二个实例干扰');
  const token = fs.readFileSync(path.join(tmpHome, 'token.txt'), 'utf8').trim();
  const code = await postShutdown(apiPort, token);
  assert(code === 200 || code === 204, '停止首个守护应返回成功状态码，实际 ' + code);
  const firstExit = await new Promise((resolve) => {
    let done = false;
    const t = setTimeout(() => { if (!done) { done = true; try { first.kill(); } catch (e) { /* ignore */ } resolve('timeout'); } }, 8000);
    first.on('exit', (c) => { if (!done) { done = true; clearTimeout(t); resolve(c); } });
  });
  assert.notStrictEqual(firstExit, 'timeout', '首个守护收到停止请求后应退出');
  await sleep(300);
  assert(!fs.existsSync(path.join(tmpHome, 'logs', 'daemon.lock')), '正常停止后锁文件应被清理');
  fs.rmSync(tmpHome, { recursive: true, force: true });
  ok('双 serve 并发仅一个存活（另一个提示已在运行并退出、无第二端口），/api/shutdown 后锁清理');

  console.log('\n[v1.10.12] ' + passed + ' 项通过');
})().catch(function (e) { console.error(e && e.stack || e); try { fs.rmSync(tmpHome, { recursive: true, force: true }); } catch (x) { /* ignore */ } process.exit(1); });
