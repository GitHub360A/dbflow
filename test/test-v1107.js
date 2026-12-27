// v1.10.7 针对性测试：绝不关闭运行中的豆包 + 桌面豆包快捷方式直达启动器
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const versionTool = require('../scripts/version.js');

const ROOT = path.resolve(__dirname, '..');
const read = function (p) { return fs.readFileSync(path.join(ROOT, p), 'utf8'); };
const pkg = JSON.parse(read('package.json'));
const cli = read('src/cli.js');
const launcherVbs = read('scripts/Launch-Doubao.vbs');
const shortcutVbs = read('scripts/Set-Doubao-Debug-Shortcut.vbs');

let pass = 0;
function ok(name) { pass++; console.log('  ✓ ' + name); }

function runVbs(file, args) {
  return spawnSync('cscript', ['//nologo', file].concat(args || []), { encoding: 'utf8', timeout: 20000, windowsHide: true });
}

(function () {
  console.log('\n[A] 版本单一来源');
  const vm = pkg.version.split('.').map(Number);
  assert(/^\d+\.\d+\.\d+$/.test(pkg.version) && (vm[0] > 1 || (vm[0] === 1 && vm[1] === 10 && vm[2] >= 7)), '版本不低于 1.10.7：' + pkg.version);
  const rows = versionTool.checkCode();
  assert.strictEqual(rows.filter(function (r) { return !r.ok; }).length, 0);
  assert.strictEqual(rows.length, 7);
  ok('package.json / inject.js 内外层 / main.go 均为 ' + pkg.version);

  console.log('\n[B] Start 分支绝不关闭运行中的豆包');
  const startBody = cli.slice(cli.indexOf('async function cmdStart('), cli.indexOf('async function cmdAttach('));
  assert(!startBody.includes('closeApp('), 'cmdStart 不再调用 closeApp');
  assert(!startBody.includes('closeAll'), 'cmdStart 不再调用关闭全部实例');
  assert(startBody.includes('return cmdServe(port, flags);'), '运行中无调试端口时降级为 serve');
  assert(startBody.includes('绝不关闭或重开豆包'), '明确保护用户任务');
  assert(startBody.includes("'--remote-debugging-port=' + port"), '仅豆包未运行时带调试端口拉起');
  ok('豆包在跑但无 9222 时只起 serve；豆包完全没运行才带端口拉起');

  console.log('\n[C] 桌面豆包直达启动器');
  assert.strictEqual(launcherVbs.split(/\r?\n/).filter(function (l) { return /^\s*Option\s+Explicit\b/i.test(l); }).length, 1);
  assert(launcherVbs.indexOf('Option Explicit') < launcherVbs.indexOf('Dim sh'), 'Option Explicit 在声明前');
  assert(!/taskkill|runas|Stop-Process/i.test(launcherVbs), '不杀进程、不提权');
  assert(launcherVbs.indexOf('""" & launcher & """ --companion') < launcherVbs.indexOf('--remote-debugging-port=9222'),
    '先起豆Flow 本地服务（--companion/serve），再起豆包');
  assert(launcherVbs.includes('sh.Run """" & doubao & """ --remote-debugging-port=9222", 0, False'));
  const tmp1 = fs.mkdtempSync(path.join(os.tmpdir(), 'dbflow-launch-'));
  const f1 = path.join(tmp1, 'Launch-Doubao.vbs');
  fs.writeFileSync(f1, launcherVbs, 'ascii');
  const r1 = runVbs(f1);
  fs.rmSync(tmp1, { recursive: true, force: true });
  const out1 = (r1.stdout || '') + (r1.stderr || '');
  assert(!/800A|缺少语句|Expected statement|编译错误/i.test(out1), 'VBScript 编译通过：' + out1);
  assert.strictEqual(r1.status, 1, '无 DBFlowLauncher.exe 时静默退出码 1');
  ok('Launch-Doubao.vbs 引擎编译通过，不触碰真机');

  console.log('\n[D] 快捷方式接入与可逆还原（隔离桌面演练）');
  assert(!/taskkill|runas|Stop-Process/i.test(shortcutVbs), '快捷方式脚本不杀进程、不提权');
  assert(shortcutVbs.includes('doubao-shortcut-orig.txt') && shortcutVbs.includes('Launch-Doubao.vbs'));
  if (process.env.GITHUB_ACTIONS) {
    console.log('  ⚠ CI runner 无交互桌面快捷方式会话，跳过 [D] cscript 真机演练（[C] 已完成 VBS 引擎编译校验）');
    console.log('\n通过 ' + pass + ' 项（v1.10.7 不关豆包与桌面豆包直启 DBFlow；CI 跳过桌面快捷方式真机演练）');
    return;
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dbflow-shortcut-'));
  const desk = path.join(tmp, 'desktop');
  fs.mkdirSync(desk);
  const nameExpr = 'ChrW(&H8C46) & ChrW(&H5305) & ".lnk"';
  const origTarget = 'D:\\Program Files\\Doubao\\app\\Doubao.exe';
  const probe = path.join(tmp, 'probe.vbs');
  const setup = path.join(tmp, 'setup.vbs');
  const patched = path.join(tmp, 'Set-Doubao-Debug-Shortcut.vbs');
  const backup = path.join(tmp, 'orig.txt');
  fs.writeFileSync(setup,
    'Option Explicit\r\nDim sh, s, lnk\r\nSet sh = CreateObject("WScript.Shell")\r\n' +
    'lnk = "' + desk + '\\" & ' + nameExpr + '\r\n' +
    'Set s = sh.CreateShortcut(lnk)\r\n' +
    's.TargetPath = "' + origTarget + '"\r\ns.Arguments = ""\r\ns.WorkingDirectory = "D:\\Program Files\\Doubao\\app"\r\ns.Save\r\n', 'ascii');
  fs.writeFileSync(probe,
    'Option Explicit\r\nDim sh, s, lnk\r\nSet sh = CreateObject("WScript.Shell")\r\n' +
    'lnk = "' + desk + '\\" & ' + nameExpr + '\r\n' +
    'Set s = sh.CreateShortcut(lnk)\r\n' +
    'WScript.Echo s.TargetPath & "|" & s.Arguments & "|" & s.WorkingDirectory\r\n', 'ascii');
  fs.writeFileSync(patched, shortcutVbs
    .replace('desk = sh.SpecialFolders("Desktop")', 'desk = "' + desk + '"')
    .replace(/bak = sh\.ExpandEnvironmentStrings\("%APPDATA%"\) & "\\DBFlow\\logs\\doubao-shortcut-orig\.txt"/,
      'bak = "' + backup + '"'), 'ascii');
  const setupRun = runVbs(setup);
  assert.strictEqual(setupRun.status, 0,
    'setup 创建演练快捷方式失败：rc=' + setupRun.status + ' out=' + ((setupRun.stdout || '') + (setupRun.stderr || '')));
  let r = runVbs(patched, ['enable']);
  if (r.status !== 0) {
    let listing;
    try { listing = fs.readdirSync(desk).join(' | ') || '(空目录)'; } catch (e) { listing = '读取失败:' + e.message; }
    const deskLine = fs.readFileSync(patched, 'utf8').split(/\r?\n/)
      .filter(function (l) { return /^\s*desk\s*=/.test(l); })[0] || '(未找到 desk 赋值行)';
    assert.strictEqual(r.status, 0,
      'enable 返回 ' + r.status + '（期望 0）'
      + ' ｜ desk=' + desk
      + ' ｜ 目录内容=[' + listing + ']'
      + ' ｜ patched内desk行=' + deskLine.trim()
      + ' ｜ stdout=' + (r.stdout || '') + ' stderr=' + (r.stderr || ''));
  }
  let state = runVbs(probe).stdout.trim();
  assert(state.includes('wscript.exe|"' + path.join(tmp, 'Launch-Doubao.vbs') + '"|'), 'enable 指向 Launch-Doubao.vbs：' + state);
  assert(fs.existsSync(backup), '原目标/参数/工作目录已备份');
  r = runVbs(patched, ['disable']);
  assert.strictEqual(r.status, 0, 'disable 成功：' + (r.stderr || ''));
  state = runVbs(probe).stdout.trim();
  assert(state.startsWith(origTarget + '||'), 'disable 精确还原：' + state);
  assert(!fs.existsSync(backup), '备份文件已清理');
  fs.rmSync(tmp, { recursive: true, force: true });
  ok('enable 指向 Launch-Doubao.vbs，disable 完整还原原快捷方式');

  console.log('\n通过 ' + pass + ' 项（v1.10.7 不关豆包与桌面豆包直启 DBFlow）');
})();
