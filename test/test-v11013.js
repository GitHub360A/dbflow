'use strict';
// v1.10.13：inject 源码拆分与构建（src/renderer/*.js 无依赖拼接 → src/inject.js，buildInjectScript 输出不变）
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const bi = require('../scripts/build-inject');
let passed = 0;
function ok(name) { passed++; console.log('  ✓ ' + name); }
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

const EXPECTED = ['00-core.js', '01-dom.js', '02-auth.js', '03-auto.js', '04-resume.js', '05-enhance.js', '06-panel.js', '07-render.js', '08-events.js', '09-api.js'];

console.log('\n[A] 分片与模板结构');
const names = bi.chunkNames();
assert.deepStrictEqual(names, EXPECTED, '分片清单应与约定一致，实际：' + names.join(','));
for (const n of names) {
  const text = fs.readFileSync(path.join(bi.RENDERER_DIR, n), 'utf8');
  assert(text.length > 500, n + ' 不应为空片');
  assert.strictEqual(text.slice(-1), '\n', n + ' 必须以换行结尾');
  assert(!/require\(|process\.|module\.exports|__dirname|__filename/.test(text), n + ' 是页面侧代码，不能引用 Node 侧标识符');
}
const tpl = fs.readFileSync(bi.TEMPLATE, 'utf8');
assert(tpl.includes(bi.MARKER + '\n'), '模板应保留占位行');
assert(tpl.includes('function buildInjectScript(cfg)'), '模板应含 buildInjectScript');
assert(tpl.includes("module.exports = { VERSION: VERSION, buildInjectScript: buildInjectScript, pageSideSource: pageSide.toString() };"), '模板应含模块导出');
assert(tpl.includes("const VERSION = '" + pkg.version + "';"), '模板外层 VERSION 应与 package.json 一致');
const core = fs.readFileSync(path.join(bi.RENDERER_DIR, '00-core.js'), 'utf8');
assert(core.includes("  var VERSION = '" + pkg.version + "';"), '00-core.js 内层 VERSION 应与 package.json 一致');
assert(!tpl.replace(bi.MARKER + '\n', '').includes('window.__DBFLOW__'), '页面运行时逻辑应全部在分片里，模板只留外壳');
ok('10 个分片按序命名、非空且以换行结尾、无 Node 侧引用；模板只保留外壳与版本');

console.log('\n[B] 构建产物与 buildInjectScript 输出');
const generated = fs.readFileSync(path.join(bi.OUT), 'utf8');
const rendered = bi.render();
assert.strictEqual(generated, rendered, 'src/inject.js 应与模板+分片重新拼接结果逐字节一致（改分片后需运行 node scripts/build-inject.js）');
assert(bi.check().ok === true, 'build-inject --check 应通过');
assert.strictEqual(generated, tpl.replace(bi.MARKER + '\n', () => names.map((n) => fs.readFileSync(path.join(bi.RENDERER_DIR, n), 'utf8')).join('')), '拼接方式应为占位行整体替换为分片顺序直连');
const inject = require('../src/inject');
assert.strictEqual(inject.VERSION, pkg.version, 'inject 导出 VERSION 应与 package.json 一致');
const src = inject.pageSideSource;
assert(src.startsWith('function pageSide(cfg) {'), 'pageSideSource 应以函数声明开头');
assert(src.trimEnd().endsWith("return 'injected';\n}"), 'pageSideSource 应以 return injected 收尾');
assert(src.includes('window.__DBFLOW__ = {'), 'pageSideSource 应包含对外 API');
const cfg = { apiBase: 'http://127.0.0.1:47832', token: 'unit-token' };
const built = inject.buildInjectScript(cfg);
assert.strictEqual(built, '(' + src + ')(' + JSON.stringify(cfg) + ')', 'buildInjectScript 输出格式应保持 (pageSide)(cfg) 不变');
assert(built.startsWith('(function pageSide(cfg) {'), '注入脚本应以函数表达式开头');
ok('src/inject.js 与分片构建同步；pageSideSource 结构完整；buildInjectScript 输出格式不变');

console.log('\n[C] 不同步检测与恢复');
const outAbs = path.join(bi.OUT);
const original = generated;
try {
  fs.writeFileSync(outAbs, original + '\n// tamper\n', 'utf8');
  assert.strictEqual(bi.check().ok, false, '产物被改动后 check 应报不同步');
  bi.write();
  assert.strictEqual(fs.readFileSync(outAbs, 'utf8'), original, '重新构建应恢复逐字节一致');
  assert.strictEqual(sha(fs.readFileSync(outAbs, 'utf8')), sha(original), '恢复后 SHA 应一致');
} finally {
  if (fs.readFileSync(outAbs, 'utf8') !== original) fs.writeFileSync(outAbs, original, 'utf8');
}
const chk = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'build-inject.js'), '--check'], { cwd: ROOT, encoding: 'utf8' });
assert.strictEqual(chk.status, 0, 'build-inject --check 退出码应为 0：' + (chk.stderr || ''));
assert(chk.stdout.includes('构建同步'), '--check 输出应提示构建同步');
const syn = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'build-inject.js'), '--list'], { cwd: ROOT, encoding: 'utf8' });
assert.strictEqual(syn.status, 0, '--list 退出码应为 0');
assert(syn.stdout.includes('00-core.js') && syn.stdout.includes('09-api.js'), '--list 应列出全部分片');
ok('产物被改动可被 --check 检出，重新构建逐字节恢复；--list 正常');

console.log('\n[D] 版本脚本与 npm 脚本接线');
const vjs = fs.readFileSync(path.join(ROOT, 'scripts', 'version.js'), 'utf8');
assert(vjs.includes("read('src/inject.template.js')"), 'version.js 校验应读模板外层 VERSION');
assert(vjs.includes("read('src/renderer/00-core.js')"), 'version.js 校验应读 00-core.js 内层 VERSION');
assert(vjs.includes("require('./build-inject')"), 'version.js 应校验/重建拼接产物');
const vc = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'version.js'), 'check'], { cwd: ROOT, encoding: 'utf8' });
assert.strictEqual(vc.status, 0, 'version.js check 应通过：' + (vc.stdout || '') + (vc.stderr || ''));
assert(vc.stdout.includes('src/inject.template.js 外层 VERSION'), 'version check 应输出模板外层 VERSION 项');
assert(vc.stdout.includes('src/renderer/00-core.js 内层 VERSION'), 'version check 应输出分片内层 VERSION 项');
assert(vc.stdout.includes('构建同步'), 'version check 应输出构建同步项');
assert(pkg.scripts && pkg.scripts['build:inject'] === 'node scripts/build-inject.js', 'package.json 应提供 build:inject');
assert(pkg.scripts['build:inject:check'] === 'node scripts/build-inject.js --check', 'package.json 应提供 build:inject:check');
const nc1 = spawnSync(process.execPath, ['--check', path.join(ROOT, 'src', 'inject.js')], { encoding: 'utf8' });
const nc2 = spawnSync(process.execPath, ['--check', path.join(ROOT, 'src', 'inject.template.js')], { encoding: 'utf8' });
assert.strictEqual(nc1.status, 0, 'src/inject.js 语法应通过 node --check');
assert.strictEqual(nc2.status, 0, 'src/inject.template.js 语法应通过 node --check');
ok('version.js 校验/同步覆盖模板+分片并校验构建同步；npm 脚本与语法检查通过');

console.log('\n[v1.10.13] ' + passed + ' 项通过');
