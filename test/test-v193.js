// v1.9.3 对外命名（DBFlow / 豆Flow / dbflow）针对性测试：
// 包名与入口、版本一致性、健康检查字段、旧数据目录只读复制迁移、可发布内容零旧称。
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
let pass = 0;
function ok(name) { pass++; console.log('  ✓ ' + name); }
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }

// 旧称字样 / 旧代号（以编码保存，仅用于检查可发布内容与源码是否清理干净；迁移函数里的历史目录名单独放行）
const dec = (b) => Buffer.from(b, 'base64').toString('utf8');
const BANNED = [
  '6LGG5YyF54i454i4', '6LGG5YyFRGFkZHk=', '6LGG5YyFZGFkZHk=', 'RG91YmFvRGFkZHk=',
  'RG91YmFvIERhZGR5', 'ZG91YmFvLWRhZGR5', 'ZG91YmFvX2RhZGR5', 'RE9VQkFPX0RBRERZ'
].map(dec);
const BAD_CODE = dec('REJB');
const BANNED_DOCS = BANNED.concat([BAD_CODE, 'RG91YmFvQXV0bw==', 'RG91YmFvIEF1dG8=', 'ZGJhdXRv'].map(dec));
const LEGACY_DIR = dec('RG91YmFvRGFkZHk=');
const HOSTED = dec('ZG91YmFvLWRhZGR5LXJlbGVhc2UuYXBwLndvcmtidWRkeS5ob3N0');

function walk(dir, exts, out) {
  out = out || [];
  for (const name of fs.readdirSync(dir)) {
    if (name === '.git' || name === 'node_modules' || name === 'release' || name === '.workbuddy' || name === '.localtest') continue;
    const full = path.join(dir, name);
    const st = fs.statSync(full);
    if (st.isDirectory()) {
      if (name === 'runtime' || name === 'downloads' || name === 'backup') continue;
      walk(full, exts, out);
    } else if (!exts || exts.some(e => name.toLowerCase().endsWith(e))) out.push(full);
  }
  return out;
}

(async function () {
  console.log('\n[A] 命名与入口');
  assert.strictEqual(pkg.name, 'dbflow', '包名应为 dbflow');
  assert.strictEqual(pkg.bin && pkg.bin.dbflow, 'bin/dbflow.js', 'bin 别名应为 dbflow → bin/dbflow.js');
  assert(fs.existsSync(path.join(ROOT, 'bin', 'dbflow.js')), 'bin/dbflow.js 应存在');
  assert(fs.readFileSync(path.join(ROOT, 'bin', 'dbflow.js'), 'utf8').includes("require('../src/cli')"), 'bin/dbflow.js 应委托 src/cli');
  assert(/^豆Flow（DBFlow）/.test(pkg.description), 'package.json 描述首句应为「豆Flow（DBFlow）」');
  ok('包名 dbflow / 入口 bin/dbflow.js / 描述首句 豆Flow（DBFlow）');

  console.log('\n[B] 版本号与发布结构');
  const inject = read('src/inject.js');
  assert(inject.includes("const VERSION = '" + pkg.version + "';"), 'inject.js 外层 VERSION 应与 package.json 一致');
  assert(inject.includes("var VERSION = '" + pkg.version + "';"), 'inject.js 内层 VERSION 应与 package.json 一致');
  assert(read('scripts/windows-native/main.go').includes('launcherVersion = "' + pkg.version + '"'), '启动器版本应与 package.json 一致');
  assert(fs.existsSync(path.join(ROOT, 'scripts', 'Start-DBFlow.cmd')), '应有 Start-DBFlow.cmd');
  assert(fs.existsSync(path.join(ROOT, 'scripts', 'Stop-DBFlow.cmd')), '应有 Stop-DBFlow.cmd');
  assert(!fs.existsSync(path.join(ROOT, 'scripts', 'Start-' + LEGACY_DIR + '.cmd')), '旧启动脚本应已移除');
  const build = read('scripts/build-win-portable.sh');
  assert(build.includes('DBFlowLauncher.exe') && build.includes('DBFlow.portable') && build.includes('DBFlow-Portable-${VERSION}.zip'), '构建脚本产物名应为 DBFlow');
  ok('三处版本一致 + 启动/停止脚本与构建产物均为 DBFlow 命名');

  console.log('\n[C] 健康检查与 CLI');
  const server = read('src/server.js');
  assert(server.includes("app: 'dbflow'") && server.includes("product: 'DBFlow'") && server.includes("name: '豆Flow'"), '健康接口应返回 app=dbflow / product=DBFlow / name=豆Flow');
  assert(!server.includes('codename'), '健康接口不应再带 codename（避免再混用旧代号）');
  const help = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'dbflow.js'), '--help'], { encoding: 'utf8' });
  assert(help.status === 0 && help.stdout.includes('豆Flow（DBFlow）') && help.stdout.includes('dbflow start'), 'CLI 帮助首行应为 豆Flow（DBFlow）且命令为 dbflow');
  ok('健康字段 app=dbflow/product=DBFlow/name=豆Flow；CLI 帮助为 豆Flow（DBFlow）+ dbflow');

  console.log('\n[D] 数据目录与旧目录只读迁移');
  assert(read('src/store.js').includes("path.join(appData, 'DBFlow')"), '默认数据目录应为 %APPDATA%\\DBFlow');
  const tmp = path.join(os.tmpdir(), 'dbflow-v193-' + Date.now());
  const roaming = path.join(tmp, 'roaming');
  const legacy = path.join(roaming, LEGACY_DIR);
  fs.mkdirSync(path.join(legacy, 'accounts'), { recursive: true });
  fs.mkdirSync(path.join(legacy, 'logs'), { recursive: true });
  fs.mkdirSync(path.join(legacy, 'updates'), { recursive: true });
  fs.writeFileSync(path.join(legacy, 'db.json'), JSON.stringify({ config: { apiPort: 47833 } }));
  fs.writeFileSync(path.join(legacy, 'accounts', 'a.json'), '{"x":1}');
  fs.writeFileSync(path.join(legacy, 'token.txt'), 'legacytoken1234567890');
  fs.writeFileSync(path.join(legacy, 'logs', 'launcher.log'), 'old');
  fs.writeFileSync(path.join(legacy, 'updates', 'last.json'), '{}');
  fs.writeFileSync(path.join(legacy, 'daemon.json'), '{"pid":1,"apiPort":47833}');
  const childEnv = Object.assign({}, process.env, { APPDATA: roaming });
  delete childEnv.DBFLOW_HOME;
  const probe = spawnSync(process.execPath, ['-e',
    'const fs=require("fs");const s=require(process.argv[1]);const db=s.load();' +
    'console.log(JSON.stringify({home:s.HOME,migrated:s.MIGRATED_FROM_LEGACY,port:db.config.apiPort,files:fs.readdirSync(s.HOME).sort()}));',
    path.join(ROOT, 'src', 'store.js')], { encoding: 'utf8', env: childEnv });
  assert(probe.status === 0, '子进程读取 store 失败：' + (probe.stderr || '').slice(0, 300));
  const info = JSON.parse(probe.stdout.trim().split(/\r?\n/).pop());
  assert(path.resolve(info.home) === path.resolve(path.join(roaming, 'DBFlow')), '新数据目录应为 %APPDATA%\\DBFlow');
  assert(info.migrated === true, '首次以新目录启动应触发从旧目录迁移');
  assert(info.port === 47833, '应复制旧 db.json（配置保持一致）');
  assert(info.files.includes('db.json') && info.files.includes('accounts') && info.files.includes('token.txt'), '应复制 db.json / accounts / token.txt');
  assert(!info.files.includes('logs') && !info.files.includes('updates') && !info.files.includes('daemon.json'), '不应复制 logs / updates / daemon.json');
  assert(fs.existsSync(path.join(legacy, 'logs', 'launcher.log')) && fs.existsSync(path.join(legacy, 'db.json')), '旧目录必须原样保留');
  fs.rmSync(tmp, { recursive: true, force: true });
  ok('新目录 %APPDATA%\\DBFlow + 旧目录只读复制（排除 logs/updates/daemon.json，旧目录保留）');

  console.log('\n[E] 可发布内容零旧称');
  // USER_PREFERENCES.md 属 git 忽略的本机偏好文件，CI 干净检出时可能不存在；存在才校验
  const docFiles = ['README.md', 'CHANGELOG.md', 'USER_PREFERENCES.md', 'package.json',
    'dbflow-site/index.html', 'dbflow-site/version.json']
    .map(f => path.join(ROOT, f))
    .filter(f => fs.existsSync(f))
    .concat(walk(path.join(ROOT, 'docs'), ['.md']));
  const hits = [];
  // 线上发布页域名由已发布应用绑定，仍为历史子域（无法在本工作区改名），属基础设施地址，单独放行
  for (const f of docFiles) {
    const raw = fs.readFileSync(f, 'utf8');
    const s = raw.split(HOSTED).join('');
    for (const w of BANNED_DOCS) if (s.includes(w)) hits.push(path.relative(ROOT, f) + ' → ' + w);
  }
  assert.strictEqual(hits.length, 0, '文档/站点/配置仍含旧称：\n' + hits.slice(0, 10).join('\n'));
  const srcHits = [];
  for (const f of walk(path.join(ROOT, 'src'), ['.js']).concat([path.join(ROOT, 'bin', 'dbflow.js')], walk(path.join(ROOT, 'scripts'), ['.js', '.go', '.sh', '.bat', '.cmd', '.command', '.mod']))) {
    const s = fs.readFileSync(f, 'utf8').split(HOSTED).join('');
    for (const w of BANNED) if (s.includes(w)) srcHits.push(path.relative(ROOT, f) + ' → ' + w);
    if (s.includes(BAD_CODE)) srcHits.push(path.relative(ROOT, f) + ' → 旧代号');
  }
  // src/store.js 仅允许 legacyHome() 中以编码常量保存历史目录名（首次启动只读复制迁移用）
  const storeOnly = srcHits.filter(function (h) { return !h.startsWith('src' + path.sep + 'store.js'); });
  assert.strictEqual(storeOnly.length, 0, '源码/脚本仍含旧称或旧代号：\n' + storeOnly.slice(0, 10).join('\n'));
  const storeText = read('src/store.js');
  const storeOcc = storeText.split(/\r?\n/).filter(l => BANNED.some(w => l.includes(w)) || l.includes(BAD_CODE));
  assert.strictEqual(storeOcc.length, 0, 'store.js 不应再出现旧称明文：\n' + storeOcc.join('\n'));
  assert(read('README.md').split(/\r?\n/)[0].includes('DBFlow'), 'README 标题应使用 DBFlow');
  ok('README/CHANGELOG/docs/站点/配置/源码 均无旧称字样与旧代号（store.js 历史目录名仅以编码常量保存）');

  console.log('\n通过 ' + pass + ' 项 v1.9.3 对外命名检查');
})().catch(function (e) {
  console.error('失败：' + (e && e.message ? e.message : e));
  process.exit(1);
});
