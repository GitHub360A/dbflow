// v1.10.3 针对性测试：守护进程掉线根治（Go 常驻监督 + 内置运行时独立进程名 + 子进程环境清洗 + 看门狗协同）
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const versionTool = require('../scripts/version.js');
const { cleanChildEnv, isBlocked, BLOCK_PREFIXES } = require('../src/child-env');
const { decideWatchdog } = require('../src/watchdog');

let pass = 0;
function ok(name) { pass++; console.log('  ✓ ' + name); }

(async function () {
  console.log('\n[A] 版本单一来源（v1.10.3 三处 + 派生）');
  const rows = versionTool.checkCode();
  assert.strictEqual(rows.filter(function (r) { return !r.ok; }).length, 0, '源码版本应一致');
  assert(/^\d+\.\d+\.\d+$/.test(pkg.version), '版本号应为 x.y.z（历史回归不绑定固定版本）');
  assert.strictEqual(rows.length, 7, '应校验 7 处（v1.10.13 起含模板外层、分片内层与构建同步）');
  const cli = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'version.js'), 'check'], { encoding: 'utf8' });
  assert.strictEqual(cli.status, 0, 'CLI 版本校验应通过');
  ok('version.js check：6 处源码版本一致（当前 ' + pkg.version + '）');

  console.log('\n[B] 子进程环境清洗（宿主注入变量不再让拉起的子进程静默退出）');
  const base = {
    PATH: 'C:/bin', DBFLOW_HOME: 'C:/old', NODE_OPTIONS: '--require shim.js',
    ELECTRON_RUN_AS_NODE: '1', NODE_INSPECT: '9229', NODE_REPL_HISTORY: 'x', SystemRoot: 'C:/Windows'
  };
  const env = cleanChildEnv({ DBFLOW_HOME: 'C:/new', DBFLOW_LOG_FILE: 'C:/launcher.log' }, base);
  assert.strictEqual(env.PATH, 'C:/bin');
  assert.strictEqual(env.SystemRoot, 'C:/Windows');
  assert.strictEqual(env.DBFLOW_HOME, 'C:/new', 'extra 应覆盖同名键');
  assert.strictEqual(env.DBFLOW_LOG_FILE, 'C:/launcher.log');
  BLOCK_PREFIXES.forEach(function (k) {
    assert(!Object.keys(env).some(function (n) { return (n + '=').toUpperCase().indexOf(k) === 0; }), '应剔除 ' + k);
  });
  assert(!('NODE_OPTIONS' in cleanChildEnv({ NODE_OPTIONS: 'again' }, {})), 'extra 也不能重新注入被屏蔽项');
  assert(isBlocked('node_options=--x') && isBlocked('ELECTRON_RUN_AS_NODE=1') && isBlocked('NODE_INSPECT=1'));
  assert(!isBlocked('DBFLOW_HOME=C:/x') && !isBlocked('PATH=C:/bin'));
  assert(cleanChildEnv({}, {}).PATH === undefined, '空环境不凭空造键');
  ok('cleanChildEnv：剔除 4 类注入项、保留正常环境、extra 覆盖且不可重新注入');

  console.log('\n[C] 守护与看门狗都经过环境清洗');
  const cliSrc = fs.readFileSync(path.join(ROOT, 'src', 'cli.js'), 'utf8');
  const wdSrc = fs.readFileSync(path.join(ROOT, 'src', 'watchdog.js'), 'utf8');
  assert(cliSrc.includes("require('./child-env')") && cliSrc.includes('cleanChildEnv({ DBFLOW_HOME'), 'cli.js 拉起看门狗应清洗环境');
  assert(wdSrc.includes("require('./child-env')") && wdSrc.includes('cleanChildEnv({ DBFLOW_HOME: home, DBFLOW_LOG_FILE: logPath })'), '看门狗重启守护应清洗环境');
  assert(!wdSrc.includes('Object.assign({}, process.env') && !cliSrc.includes('Object.assign({}, process.env'), '不应再直接原样继承 process.env');
  ok('cli.js / watchdog.js 所有 spawn 均走 cleanChildEnv（不再原样继承注入环境）');

  console.log('\n[D] 看门狗与 Go 常驻监督协同、重启节流');
  assert(wdSrc.includes('supervisorActive') && wdSrc.includes('supervisor.json'), '看门狗应能识别常驻监督在线');
  assert(wdSrc.includes('deferTicks < 3') && wdSrc.includes('常驻监督在线，等待其自动拉起守护进程'), '监督在线时最多让 3 轮，避免重复拉起');
  assert(wdSrc.includes('deferTicks = 0'), '监督僵死或恢复后应清零让位计数');
  const restartTail = wdSrc.slice(wdSrc.indexOf('if (dec === \'restart\')'), wdSrc.indexOf('await sleep(interval);\n  }'));
  assert(restartTail.includes('await sleep(interval); // v1.10.3'), 'restart 分支失败后应节流，不紧密空转');
  assert.strictEqual(decideWatchdog({ info: { pid: 1 }, alive: false, healthOk: false, deadTicks: 2, recent: [] }), 'restart', '既有看门狗决策不变');
  ok('看门狗：监督在线让位（上限 3 轮兜底）+ 重启分支节流 + 既有决策回归');

  console.log('\n[E] Go 常驻监督（不同失效域的独立进程）');
  const go = fs.readFileSync(path.join(ROOT, 'scripts', 'windows-native', 'main.go'), 'utf8');
  assert(go.includes('launcherVersion = "' + pkg.version + '"'), '启动器版本应同步');
  assert(go.includes('func runSupervise(') && go.includes('func launchDaemonDetached('), '应有常驻监督与独立拉起函数');
  assert(go.includes('acquireNamedMutex("DBFlowSupervisor"') && go.includes('supervisor.json'), '监督应有独立单实例锁与 PID 心跳文件');
  assert(go.includes('misses >= 2') && go.includes('[监督] 守护进程已自动恢复'), '健康连续 2 次不通才拉起，恢复后写日志');
  assert(go.includes('code = runSupervise(appDir, data)'), '启动成功后 main 应进入常驻监督');
  assert(go.includes('func notifySupervisorStop(') && go.includes('notifySupervisorStop(data)') && go.includes('os.Remove(supervisorStopPath(data))'), '正常停止应先通知监督退出再停守护，避免误拉起');
  assert(go.includes('func cleanEnv(') && go.includes('NODE_OPTIONS=') && go.includes('ELECTRON_RUN_AS_NODE='), 'Go 侧也应清洗注入环境');
  assert(go.includes('_ = cmd.Process.Release()'), '监督拉起守护应释放进程句柄，不持有管道');
  ok('Go 启动器：常驻监督 + 独立互斥/PID 文件 + 干净环境拉起 + 正常停止通知 + 版本同步');

  console.log('\n[F] 内置运行时改名（不被批量清理 node.exe 误杀）');
  assert(go.includes('dbflow-runtime.exe') && go.includes('return filepath.Join(base, "node.exe")'), '启动器优先新名并兼容旧包');
  const build = fs.readFileSync(path.join(ROOT, 'scripts', 'build-win-portable.sh'), 'utf8');
  assert(build.includes("(root + '/node.exe', 'dbflow-runtime.exe')") && build.includes('test -s "$STAGE/scripts/runtime/node/dbflow-runtime.exe"'), '打包应输出 dbflow-runtime.exe 并校验');
  assert(!build.includes("'node.exe'), (root + '/LICENSE'"), '打包不应再输出同目录 node.exe');
  ok('内置运行时改名 dbflow-runtime.exe（启动器/打包脚本一致，旧包回退兼容）');

  console.log('\n通过 ' + pass + ' 项 v1.10.3 针对性测试');
})().catch(function (e) { console.error('失败: ' + (e && e.stack ? e.stack : e)); process.exit(1); });
