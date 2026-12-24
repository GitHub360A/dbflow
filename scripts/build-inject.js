#!/usr/bin/env node
'use strict';
/**
 * 豆Flow 页面注入脚本构建器（v1.10）
 *
 * 源码拆分在 `src/renderer/*.js`（按文件名排序、无依赖拼接为 pageSide 函数体），
 * 外壳（'use strict' / 文档注释 / 外层 VERSION / buildInjectScript / module.exports）
 * 在 `src/inject.template.js`，拼接产物写回 `src/inject.js`（运行时唯一入口，需提交）。
 *
 * 用法：
 *   node scripts/build-inject.js           生成 src/inject.js
 *   node scripts/build-inject.js --check   只校验 src/inject.js 是否与源码同步（不同步退出码 1）
 *   node scripts/build-inject.js --list    列出分片与行数
 *
 * 约束：拼接结果必须与拆分前逐字节一致（`buildInjectScript(cfg)` 输出不变），
 *       分片只能改 pageSide 函数体内部，不能引用 Node 侧变量。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const RENDERER_DIR = path.join(ROOT, 'src', 'renderer');
const TEMPLATE = path.join(ROOT, 'src', 'inject.template.js');
const OUT = path.join(ROOT, 'src', 'inject.js');
const MARKER = '/* @@RENDERER@@ */';

function chunkNames() {
  if (!fs.existsSync(RENDERER_DIR)) throw new Error('缺少分片目录: ' + RENDERER_DIR);
  const names = fs.readdirSync(RENDERER_DIR).filter(function (f) { return /\.js$/.test(f); }).sort();
  if (!names.length) throw new Error('分片目录为空: ' + RENDERER_DIR);
  return names;
}

function render() {
  const tpl = fs.readFileSync(TEMPLATE, 'utf8');
  const markerLine = MARKER + '\n';
  if (tpl.indexOf(markerLine) < 0) throw new Error('模板缺少占位行: ' + MARKER);
  let body = '';
  for (const name of chunkNames()) {
    const text = fs.readFileSync(path.join(RENDERER_DIR, name), 'utf8');
    if (!text) throw new Error('分片为空: ' + name);
    if (text.slice(-1) !== '\n') throw new Error('分片必须以换行结尾: ' + name);
    body += text;
  }
  if (body.indexOf(markerLine) >= 0) throw new Error('分片内不应包含模板占位行');
  return tpl.replace(markerLine, function () { return body; });
}

function check() {
  const want = render();
  const have = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  return { ok: want === have, want: want, have: have };
}

function write() {
  const want = render();
  fs.writeFileSync(OUT, want, 'utf8');
  return want;
}

function main(argv) {
  const args = argv.slice(2);
  if (args.indexOf('--list') >= 0) {
    for (const name of chunkNames()) {
      const text = fs.readFileSync(path.join(RENDERER_DIR, name), 'utf8');
      console.log(name + '\t' + text.split('\n').length + ' 行\t' + Buffer.byteLength(text, 'utf8') + ' 字节');
    }
    return 0;
  }
  if (args.indexOf('--check') >= 0) {
    const r = check();
    if (r.ok) {
      console.log('inject 构建同步 ✓（' + chunkNames().length + ' 个分片 → src/inject.js，' + r.have.length + ' 字符）');
      return 0;
    }
    console.error('src/inject.js 与 src/renderer/*.js 不一致，请运行: node scripts/build-inject.js');
    return 1;
  }
  const out = write();
  console.log('已生成 src/inject.js（' + chunkNames().length + ' 个分片拼接，' + out.length + ' 字符）');
  return 0;
}

module.exports = { ROOT: ROOT, RENDERER_DIR: RENDERER_DIR, TEMPLATE: TEMPLATE, OUT: OUT, MARKER: MARKER, chunkNames: chunkNames, render: render, check: check, write: write };

if (require.main === module) process.exit(main(process.argv));
