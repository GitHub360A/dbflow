// v1.10.4 针对性测试：双向启动（豆包启动即拉起豆Flow）+ 备份目录约定
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const versionTool = require('../scripts/version.js');

const ROOT = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const go = fs.readFileSync(path.join(ROOT, 'scripts', 'windows-native', 'main.go'), 'utf8');
const build = fs.readFileSync(path.join(ROOT, 'scripts', 'build-win-portable.sh'), 'utf8');
const ignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');

let pass = 0;
function ok(name) { pass++; console.log('  ✓ ' + name); }

(function () {
  console.log('\n[A] 版本单一来源（四处）');
  const rows = versionTool.checkCode();
  assert.strictEqual(rows.filter(function (r) { return !r.ok; }).length, 0);
  assert.strictEqual(rows.length, 7);
  assert(go.includes('launcherVersion = "' + pkg.version + '"'));
  ok('version.js check 7 项通过，package.json / inject 模板+分片 / main.go 均为 ' + pkg.version);

  console.log('\n[B] 伴随常驻模式（豆包启动即拉起豆Flow）');
  assert(go.includes('func runCompanion(') && go.includes('if hasArg("--companion")'), '应有伴随模式入口');
  assert(go.includes('acquireNamedMutex("DBFlowCompanion"') && go.includes('func companionInfoPath('), '独立互斥与 PID 心跳文件');
  assert(go.includes('func doubaoProcessAlive(') && go.includes('"Doubao.exe"'), '以豆包主进程存在为触发条件');
  assert(go.includes('misses >= 2') && go.includes('time.Since(lastLaunch) > 20*time.Second'), '连续 2 次才拉起且 20 秒节流');
  assert(go.includes('launchDaemonDetached(appDir, data)') && go.includes('[伴随] 豆Flow 已自动恢复'), '用干净环境拉起守护并写恢复日志');
  assert(go.includes('supervisorAlive(data)'), '常驻监督在线时让位，避免重复拉起');
  assert(go.includes('companionPausePath(data)') && go.includes('notifyCompanionPause(data)'), '正常停止先暂停伴随，避免把停止误判为掉线');
  assert(go.includes('_ = os.Remove(companionPausePath(data))') && go.includes('spawnCompanionDetached(appDir, data)'), '主动启动一次豆Flow 即解除暂停并补拉伴随');
  assert(go.includes('if hasArg("--stop-companion")') && go.includes('func notifyCompanionStop('), '可干净退出伴随常驻');
  assert(go.includes('"companion": true'), '自检载荷标明伴随能力');
  ok('Go 伴随模式：豆包进程探测 + 健康检查 + 监督让位 + 节流拉起 + 停止暂停/启动恢复 + 可退出');

  console.log('\n[C] 只读进程快照，不触碰红线');
  assert(go.includes('procCreateToolhelp32Snapshot') && go.includes('func snapshotProcesses('), '用 Toolhelp32 只读快照');
  assert(go.includes('th32csSnapProcess') && go.includes('func pidAlive('), '进程存活判断只读');
  ['WriteProcessMemory', 'CreateRemoteThread', 'VirtualAllocEx', 'AdjustTokenPrivileges', 'runas', 'ShellExecuteW'].forEach(function (k) {
    assert(!go.includes(k), '不应出现 ' + k);
  });
  assert(go.includes('createNoWindow | createNewProcessGrp | detachedProcess'), '伴随进程脱离控制台、无窗口');
  ok('只读进程枚举：无进程注入 / 无提权 / 无 UAC，脱离控制台隐藏窗口');

  console.log('\n[D] 用户级伴随自启脚本与打包');
  const enable = fs.readFileSync(path.join(ROOT, 'scripts', 'Enable-DBFlow-Companion.cmd'), 'utf8');
  const disable = fs.readFileSync(path.join(ROOT, 'scripts', 'Disable-DBFlow-Companion.cmd'), 'utf8');
  const vbs = fs.readFileSync(path.join(ROOT, 'scripts', 'DBFlow-Companion.vbs'), 'utf8');
  assert(enable.includes('Microsoft\\Windows\\Start Menu\\Programs\\Startup'), '写入用户级启动文件夹（普通权限）');
  assert(enable.includes('type "%APPDIR%DBFlow-Companion.vbs"'), '自启项由随包模板生成');
  assert(vbs.includes('CreateObject("WScript.Shell")') && vbs.includes('--companion'), '模板静默拉起伴随模式');
  assert(disable.includes('--stop-companion') && disable.includes('del /f /q'), '可停用自启并通知伴随退出');
  assert(build.includes('cp scripts/Enable-DBFlow-Companion.cmd') && build.includes('cp scripts/Disable-DBFlow-Companion.cmd'), '两个脚本随包发布');
  assert(build.includes('cp scripts/DBFlow-Companion.vbs'), '模板随包发布');
  ok('Enable/Disable 伴随自启脚本随包发布（用户级启动文件夹，普通权限）');

  console.log('\n[E] 既有双向启动链路回归');
  assert(go.includes('code = runSupervise(appDir, data)'), '启动豆Flow 后常驻监督不变');
  const cliSrc = fs.readFileSync(path.join(ROOT, 'src', 'cli.js'), 'utf8');
  const guardSrc = fs.readFileSync(path.join(ROOT, 'src', 'guard.js'), 'utf8');
  assert(go.includes('func runStart(') && cliSrc.includes("'--remote-debugging-port=' + port") && guardSrc.includes("'--remote-debugging-port=' + this.port"), '启动豆Flow 时仍可拉起豆包并开调试端口');
  assert(go.includes('func runStop(') && go.includes('notifySupervisorStop(data)'), '停止仍先通知监督');
  assert(fs.readFileSync(path.join(ROOT, 'scripts', 'Stop-DBFlow.cmd'), 'utf8').includes('--stop-lifecycle'), '停止脚本入口不变');
  ok('启动豆Flow 拉起豆包 / 启动豆包拉起豆Flow 两种入口并存，既有链路不变');

  console.log('\n[F] 备份目录约定与必读记忆');
  assert(ignore.includes('/install-backups/'), '备份目录不应进公开仓库');
  const mem = path.join(ROOT, '.workbuddy', 'memory', 'MEMORY.md');
  if (fs.existsSync(mem)) {
    const m = fs.readFileSync(mem, 'utf8');
    assert(m.includes('install-backups/') && m.includes('D:/Program Files/DBFlow'), '必读记忆应写明备份目录与唯一运行目录');
  }
  const handover = path.join(ROOT, '.workbuddy', 'HANDOVER.md');
  if (fs.existsSync(handover)) {
    const h = fs.readFileSync(handover, 'utf8');
    assert(h.includes('install-backups/'), '交接文档应写明新备份目录');
  }
  ok('.gitignore / 必读记忆 / 交接文档均记录备份目录约定');

  console.log('\n通过 ' + pass + ' 项（v1.10.4 双向启动与备份约定）');
})();
