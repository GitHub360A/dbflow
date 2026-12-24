#!/usr/bin/env node
'use strict';
/**
 * 豆Flow 版本单一来源工具（v1.10）
 * `package.json` 的 `version` 是唯一源头；本脚本负责同步派生位置、校验一致性。
 *
 * 用法：
 *   node scripts/version.js check            校验源码各处版本与 package.json 一致
 *   node scripts/version.js check --release  追加校验发布物（zip 大小/SHA、SHA256SUMS、站点本机文件、发布说明）
 *   node scripts/version.js sync             把 package.json 版本写进 inject.js（外层+内层）与 main.go
 *   node scripts/version.js set <x.y.z>      改 package.json 版本并 sync
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const SEMVER = /^\d+\.\d+\.\d+$/;

function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
function readJson(rel) { return JSON.parse(read(rel)); }
function exists(rel) { return fs.existsSync(path.join(ROOT, rel)); }
function sha256File(abs) { return crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex'); }

/** 源码中需要与 package.json 同步/校验的三处外部版本字面量 */
const INJECT_OUTER_RE = /^const VERSION = '([^']+)';/m;
const INJECT_INNER_RE = /^  var VERSION = '([^']+)';/m;
const MAIN_GO_RE = /launcherVersion = "([^"]+)"/;

/** 校验源码版本一致性；返回 [{ name, ok, detail }] */
function checkCode() {
  const pkg = readJson('package.json');
  const v = String(pkg.version || '');
  const out = [];
  const add = (name, ok, detail) => out.push({ name: name, ok: !!ok, detail: detail || '' });
  add('package.json version 为 x.y.z', SEMVER.test(v), v);

  // v1.10.13 起 inject 源码拆分：外层 VERSION 在模板，内层 VERSION 在分片 00-core.js，src/inject.js 为拼接产物
  const tpl = read('src/inject.template.js');
  const m1 = tpl.match(INJECT_OUTER_RE);
  add('src/inject.template.js 外层 VERSION', !!m1 && m1[1] === v, m1 ? m1[1] : '未找到');
  const core = read('src/renderer/00-core.js');
  const m2 = core.match(INJECT_INNER_RE);
  add('src/renderer/00-core.js 内层 VERSION', !!m2 && m2[1] === v, m2 ? m2[1] : '未找到');
  try {
    const bi = require('./build-inject');
    const bc = bi.check();
    add('src/inject.js 与 src/renderer/*.js 构建同步', bc.ok, bc.ok ? (bi.chunkNames().length + ' 个分片') : '请运行 node scripts/build-inject.js');
  } catch (e) {
    add('src/inject.js 与 src/renderer/*.js 构建同步', false, String(e && e.message || e));
  }

  const go = read('scripts/windows-native/main.go');
  const m3 = go.match(MAIN_GO_RE);
  add('scripts/windows-native/main.go launcherVersion', !!m3 && m3[1] === v, m3 ? m3[1] : '未找到');

  const server = read('src/server.js');
  add('src/server.js 取自 package.json', server.includes('const VERSION = pkg.version;'), '应写 const VERSION = pkg.version;');
  const cli = read('src/cli.js');
  add('src/cli.js 取自 package.json', cli.includes('const VERSION = pkg.version;'), '应写 const VERSION = pkg.version;');
  return out;
}

/** 校验发布物（--release）：zip 大小/SHA、SHA256SUMS 行、站点本机文件、发布说明；返回 [{ name, ok, detail }] */
function checkRelease() {
  const pkg = readJson('package.json');
  const v = String(pkg.version || '');
  const out = [];
  const add = (name, ok, detail) => out.push({ name: name, ok: !!ok, detail: detail || '' });
  const zipRel = 'release/DBFlow-Portable-' + v + '.zip';
  const docsRel = 'docs/releases/v' + v + '.md';
  add('发布说明 ' + docsRel, exists(docsRel), '');
  if (!exists(zipRel)) {
    add('发布包 ' + zipRel, false, '不存在（先运行 scripts/release-build.sh）');
    return out;
  }
  const abs = path.join(ROOT, zipRel);
  const size = fs.statSync(abs).size;
  const sha = sha256File(abs);
  add('发布包 ' + zipRel, size > 0, size + ' 字节 / sha256 ' + sha);

  const sums = exists('release/SHA256SUMS') ? read('release/SHA256SUMS') : '';
  const line = sums.split(/\r?\n/).find(function (l) { return l.trim().endsWith('DBFlow-Portable-' + v + '.zip'); });
  add('release/SHA256SUMS 含本版且 SHA 一致', !!line && line.toLowerCase().indexOf(sha) === 0, line ? line.slice(0, 90) : '未找到本版行');

  if (exists('dbflow-site/version.json')) {
    let sj = null;
    try { sj = readJson('dbflow-site/version.json'); } catch (e) { sj = null; }
    const okj = !!sj && String(sj.version || '') === v && Number(sj.size) === size && String(sj.sha256 || '').toLowerCase() === sha;
    add('dbflow-site/version.json 版本/大小/SHA 一致', okj, sj ? (sj.version + ' / ' + sj.size + ' / ' + String(sj.sha256 || '').slice(0, 12)) : '解析失败');
  }
  ['downloads', 'backup'].forEach(function (dir) {
    const rel = 'dbflow-site/' + dir + '/DBFlow-Portable-' + v + '.zip';
    if (exists('dbflow-site/' + dir)) add('站点直链副本 ' + rel, exists(rel) && sha256File(path.join(ROOT, rel)) === sha, exists(rel) ? 'SHA 一致=' + (sha256File(path.join(ROOT, rel)) === sha) : '不存在');
  });
  return out;
}

/** 把 package.json 版本同步到 inject.js（外层+内层）与 main.go；返回改动列表 */
function sync() {
  const v = String(readJson('package.json').version || '');
  if (!SEMVER.test(v)) throw new Error('package.json 版本号不合法: ' + v);
  const changed = [];
  const files = [
    { rel: 'src/inject.template.js', res: [INJECT_OUTER_RE] },
    { rel: 'src/renderer/00-core.js', res: [INJECT_INNER_RE] },
    { rel: 'scripts/windows-native/main.go', res: [MAIN_GO_RE] }
  ];
  for (const f of files) {
    const abs = path.join(ROOT, f.rel);
    const before = fs.readFileSync(abs, 'utf8');
    let after = before;
    for (const re of f.res) {
      const m = after.match(re);
      if (!m) throw new Error(f.rel + ' 中未找到版本字面量: ' + re);
      if (m[1] !== v) {
        after = after.replace(re, function (hit, old) { return hit.replace("'" + old + "'", "'" + v + "'").replace('"' + old + '"', '"' + v + '"'); });
        changed.push(f.rel + ': ' + m[1] + ' → ' + v);
      }
    }
    if (after !== before) fs.writeFileSync(abs, after, 'utf8');
  }
  // 分片改完后重新拼接 src/inject.js（保持产物与源码一致）
  if (exists('src/inject.template.js') && exists('src/renderer')) {
    const bi = require('./build-inject');
    const beforeOut = exists('src/inject.js') ? read('src/inject.js') : '';
    const afterOut = bi.render();
    if (afterOut !== beforeOut) {
      fs.writeFileSync(path.join(ROOT, 'src/inject.js'), afterOut, 'utf8');
      changed.push('src/inject.js: 由 src/renderer/*.js 重新拼接');
    }
  }
  return changed;
}

function setVersion(v) {
  v = String(v || '').trim().replace(/^v/i, '');
  if (!SEMVER.test(v)) throw new Error('版本号格式应为 x.y.z: ' + v);
  const pkg = readJson('package.json');
  const old = pkg.version;
  pkg.version = v;
  fs.writeFileSync(path.join(ROOT, 'package.json'), JSON.stringify(pkg, null, 2) + '\n', 'utf8');
  const changed = sync();
  return { old: old, next: v, changed: changed };
}

function printResults(title, rows) {
  console.log('\n' + title);
  rows.forEach(function (r) { console.log('  ' + (r.ok ? '✓' : '✗') + ' ' + r.name + (r.detail ? '  [' + r.detail + ']' : '')); });
}

function main(argv) {
  const cmd = argv[2] || 'check';
  try {
    if (cmd === 'sync') {
      const changed = sync();
      console.log(changed.length ? '已同步:\n  ' + changed.join('\n  ') : '无需改动：各处版本已与 package.json 一致');
    } else if (cmd === 'set') {
      const r = setVersion(argv[3]);
      console.log('版本 ' + r.old + ' → ' + r.next);
      console.log(r.changed.length ? '已同步:\n  ' + r.changed.join('\n  ') : '派生位置无需改动');
    } else if (cmd === 'check') {
      const code = checkCode();
      printResults('源码版本一致性（源: package.json）', code);
      let rows = code;
      if (argv.includes('--release') || argv.includes('--all')) {
        const rel = checkRelease();
        printResults('发布物一致性', rel);
        rows = code.concat(rel);
      }
      const bad = rows.filter(function (r) { return !r.ok; });
      if (bad.length) { console.log('\n版本校验失败：' + bad.length + ' 项不一致'); process.exit(1); }
      console.log('\n版本校验通过：' + rows.length + ' 项');
    } else {
      console.log('用法: node scripts/version.js check [--release] | sync | set <x.y.z>');
      process.exit(2);
    }
  } catch (e) {
    console.error('版本工具失败: ' + (e && e.message ? e.message : e));
    process.exit(1);
  }
}

if (require.main === module) main(process.argv);

module.exports = { checkCode: checkCode, checkRelease: checkRelease, sync: sync, setVersion: setVersion };
