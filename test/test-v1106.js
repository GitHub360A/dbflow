// v1.10.6 针对性测试：循环看护 VBS 生成后的语法合法性
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const versionTool = require('../scripts/version.js');

const ROOT = path.resolve(__dirname, '..');
const read = function (p) { return fs.readFileSync(path.join(ROOT, p), 'utf8'); };
const pkg = JSON.parse(read('package.json'));
const enable = read('scripts/Enable-DBFlow-Companion.cmd');
const tpl = read('scripts/DBFlow-Companion.vbs');

let pass = 0;
function ok(name) { pass++; console.log('  ✓ ' + name); }

(function () {
  console.log('\n[A] 版本单一来源');
  const vm = pkg.version.split('.').map(Number);
  assert(/^\d+\.\d+\.\d+$/.test(pkg.version) && (vm[0] > 1 || (vm[0] === 1 && vm[1] === 10 && vm[2] >= 6)), '版本不低于 1.10.6: ' + pkg.version);
  const rows = versionTool.checkCode();
  assert.strictEqual(rows.filter(function (r) { return !r.ok; }).length, 0);
  assert.strictEqual(rows.length, 7);
  ok('package.json / inject.js 内外层 / main.go 均为 ' + pkg.version);

  console.log('\n[B] Enable 生成的 VBS 语句顺序');
  const head = enable.split(/\r?\n/).filter(function (l) { return l.indexOf('"%VBS%"') !== -1; });
  assert(head.length >= 3, '生成三行：两行头 + type 模板');
  assert(head[0].indexOf('echo Option Explicit') !== -1, '第 1 行 Option Explicit');
  assert(head[1].indexOf('echo Const APPDIR =') !== -1, '第 2 行 Const APPDIR');
  assert(head[2].indexOf('type "%APPDIR%DBFlow-Companion.vbs" >> "%VBS%"') !== -1, '第 3 行追加模板');
  assert(!/^\s*Option Explicit/m.test(tpl), '模板自身不含 Option Explicit');
  const generated = 'Option Explicit\r\nConst APPDIR = "C:\\missing\\DBFlow\\"\r\n' + tpl.replace(/\r?\n/g, '\r\n');
  const lines = generated.split('\r\n');
  assert.strictEqual(lines[0].trim(), 'Option Explicit');
  assert(lines[1].startsWith('Const APPDIR = '));
  assert.strictEqual(lines.filter(function (l) { return /^\s*Option\s+Explicit\b/i.test(l); }).length, 1);
  assert(generated.indexOf('Do While True') !== -1 && generated.indexOf('companion-guard.stop') !== -1);
  ok('Option Explicit 仅在首行，Const APPDIR 紧随其后，循环看护逻辑完整');

  console.log('\n[C] VBScript 引擎真实编译检验');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbflow-vbs-'));
  const file = path.join(dir, 'DBFlow-Companion.vbs');
  fs.writeFileSync(file, generated, 'ascii');
  let res = null;
  try {
    res = spawnSync('cscript', ['//nologo', file], { encoding: 'utf8', timeout: 15000, windowsHide: true });
  } catch (e) {
    res = null;
  }
  if (res && res.error === undefined) {
    const out = (res.stdout || '') + (res.stderr || '');
    assert(!/800A|缺少语句|Expected statement|编译错误|Expected end of statement/i.test(out), '无 VBScript 编译错误：' + out);
    assert.strictEqual((res.stdout || '').trim(), '', 'APPDIR 不存在时应静默退出，无输出：' + out);
    ok('cscript 编译通过并静默退出（APPDIR 不存在，不触碰真机）');
  } else {
    ok('cscript 不可用，跳过引擎编译检验（静态顺序已验证）');
  }
  fs.rmSync(dir, { recursive: true, force: true });

  console.log('\n通过 ' + pass + ' 项（v1.10.6 循环看护 VBS 语法修复）');
})();
