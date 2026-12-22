// v1.10.5 针对性测试：本地服务不依赖豆包调试端口 + 用户会话级启动源
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const versionTool = require('../scripts/version.js');

const ROOT = path.resolve(__dirname, '..');
const read = function (p) { return fs.readFileSync(path.join(ROOT, p), 'utf8'); };
const pkg = JSON.parse(read('package.json'));
const cli = read('src/cli.js');
const daemon = read('src/daemon.js');
const go = read('scripts/windows-native/main.go');
const build = read('scripts/build-win-portable.sh');
const enable = read('scripts/Enable-DBFlow-Companion.cmd');
const disable = read('scripts/Disable-DBFlow-Companion.cmd');
const vbs = read('scripts/DBFlow-Companion.vbs');
const shortcutVbs = read('scripts/Set-Doubao-Debug-Shortcut.vbs');
const shortcutCmd = read('scripts/Set-Doubao-Debug-Shortcut.cmd');

let pass = 0;
function ok(name) { pass++; console.log('  ✓ ' + name); }

(function () {
  console.log('\n[A] 版本单一来源');
  assert(/^\d+\.\d+\.\d+$/.test(pkg.version), '版本号格式合法');
  const rows = versionTool.checkCode();
  assert.strictEqual(rows.filter(function (r) { return !r.ok; }).length, 0);
  assert.strictEqual(rows.length, 6);
  ok('package.json / inject.js 内外层 / main.go 均为 ' + pkg.version);

  console.log('\n[B] serve 入口：本地 API 与豆包调试端口解耦');
  assert(cli.includes('async function cmdServe(') && cli.includes("if (cmd === 'serve') return cmdServe(port, flags);"), '新增 serve 命令与分派');
  assert(cli.includes('dbflow serve') && cli.includes('不重启/不关闭豆包'), '用法说明写明不触碰豆包');
  assert(cli.includes('async function cmdServe(port, flags) {'));
  const serveBody = cli.slice(cli.indexOf('async function cmdServe('), cli.indexOf('async function cmdStop('));
  assert(serveBody.includes('currentDaemonInfo()'), '已有服务时不重复拉起');
  assert(serveBody.includes('runDaemon(port, flags)'), '直接常驻守护');
  assert(!serveBody.includes('closeApp') && !serveBody.includes('waitForPort') && !serveBody.includes('findApp'), 'serve 绝不关闭/等待/重开豆包');
  assert(daemon.includes('const begin = this.serve && !this.server ? this.startServer() : Promise.resolve(this.server);'), '守护先起本地 API 再进入轮询');
  assert(daemon.includes('[等待] 无法访问调试端口') && daemon.includes('降频重试'), 'CDP 不可达时降频重试而非退出');
  assert(daemon.includes('[就绪] 已连接调试端口'), 'CDP 恢复后自动进入注入流程');
  ok('serve 只起本地 API；CDP 不可达时守护降频重试，恢复后自动注入');

  console.log('\n[C] 自动恢复链路不再强关豆包');
  const detached = go.slice(go.indexOf('func launchDaemonDetached('), go.indexOf('// runSupervise'));
  assert(detached.includes('exec.Command(node, script, "serve")'), '监督/伴随自动恢复走 serve');
  assert(!detached.includes('"start"'), '自动恢复不再调用会重启豆包的 start');
  const runStart = go.slice(go.indexOf('func runStart('), go.indexOf('// launchDaemonDetached'));
  assert(runStart.includes('exec.Command(node, script, "start")'), '用户主动启动仍保留原有 start 入口');
  assert(go.includes('launchDaemonDetached(appDir, data)'), '监督与伴随仍共用同一恢复函数');
  ok('自动恢复绝不关闭豆包；用户主动 Start-DBFlow.cmd 的行为不变');

  console.log('\n[D] 用户会话级循环看护（启动源脱离会话派生进程树）');
  assert(vbs.includes('Do While True') && vbs.includes('WScript.Sleep 8000'), 'VBS 常驻循环');
  assert(vbs.includes('companion.json') && vbs.includes('DateDiff("s", f.DateLastModified, Now) > 25'), '以心跳陈旧判定伴随掉线');
  assert(vbs.includes('sh.Run """" & exe & """ --companion", 0, False') && vbs.includes('DateDiff("s", lastSpawn, Now) > 12'), '补拉伴随且节流');
  assert(vbs.includes('companion-guard.stop') && vbs.includes('WScript.Quit 0'), '停用标记可干净退出');
  assert(!/^Const APPDIR/m.test(vbs) && !vbs.includes('Option Explicit'), '模板不含 Option Explicit（须位于生成文件首行）');
  assert(enable.includes('echo Option Explicit') && enable.includes('echo Const APPDIR = "%APPDIR%"'), 'Enable 生成合法两行头：Option Explicit + Const APPDIR');
  assert(enable.includes('start "" wscript.exe "%VBS%"') && enable.includes('pause'), '双击立即启动且窗口保留可见结果');
  assert(enable.includes('companion.json'), '双击后核验心跳');
  assert(disable.includes('companion-guard.stop') && disable.includes('del /f /q'), '停用先写标记再删启动项');
  ok('VBS 循环看护 + Enable 立即生效可见反馈 + Disable 干净退出');

  console.log('\n[E] 豆包调试端口的可逆快捷方式设置');
  assert(shortcutVbs.includes('Launch-Doubao.vbs') && shortcutVbs.includes('s.TargetPath ='), '桌面快捷方式接入直达启动器（v1.10.7 起）');
  assert(shortcutVbs.includes('doubao-shortcut-orig.txt') && shortcutVbs.includes('s.Arguments = oldArgs'), '备份原目标/参数/工作目录并可还原');
  assert(shortcutVbs.includes('ChrW(&H8C46) & ChrW(&H5305)'), '中文快捷方式名用 ChrW 匹配，避免编码问题');
  assert(!shortcutVbs.includes('taskkill') && !shortcutVbs.includes('runas'), '不杀进程、不提权');
  assert(shortcutCmd.includes('cscript //nologo'), 'cmd 静默调用');
  assert(enable.includes('Set-Doubao-Debug-Shortcut.cmd" enable') && disable.includes('Set-Doubao-Debug-Shortcut.cmd" disable'), '启用/停用联动');
  ok('桌面快捷方式可逆接入启动器，Enable 自动带端口、Disable 自动还原');

  console.log('\n[F] 打包与红线');
  ['DBFlow-Companion.vbs', 'Set-Doubao-Debug-Shortcut.cmd', 'Set-Doubao-Debug-Shortcut.vbs', 'Launch-Doubao.vbs'].forEach(function (f) {
    assert(build.includes('cp scripts/' + f), '随包发布 ' + f);
  });
  ['WriteProcessMemory', 'CreateRemoteThread', 'AdjustTokenPrivileges', 'runas'].forEach(function (k) {
    assert(!go.includes(k), '不应出现 ' + k);
  });
  ok('新增脚本全部随包发布，仍无进程注入 / 提权 / UAC');

  console.log('\n通过 ' + pass + ' 项（v1.10.5 本地服务解耦与用户级启动源）');
})();
