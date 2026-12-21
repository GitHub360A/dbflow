#!/usr/bin/env node
'use strict';
/**
 * 本机发布通道（GitHub REST API 推送）：当 git push 因代理/网络波动失败时，
 * 通过本机已登录的 gh CLI（gh api）把本地提交逐个推到远端 main。
 *
 * 用法:
 *   node scripts/gh-api-push.js [baseSha]
 *   - baseSha 省略时取 origin/main；必须是 40 位完整 SHA
 *   - 环境变量: GH_BIN（gh.exe 路径，默认 E:/workbuddy/DevTools/gh/bin/gh.exe）、GH_REPO（默认 GitHub360A/dbflow）
 * 原理:
 *   对 base..HEAD 每个提交：解析 diff → 新增/修改文件上传 blob（gh api POST git/blobs）
 *   → 重命名复用旧 blob、删除传 sha=null → POST git/trees（base_tree=父 tree）
 *   → POST git/commits（保留作者/提交者与时间）→ PATCH git/refs/heads/main。
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const WORK = path.resolve(__dirname, '..');
const REPO = process.env.GH_REPO || 'GitHub360A/dbflow';
const DEFAULT_GH = 'E:/workbuddy/DevTools/gh/bin/gh.exe';
const GH = process.env.GH_BIN || (fs.existsSync(DEFAULT_GH) ? DEFAULT_GH : 'gh');

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log('用法: node scripts/gh-api-push.js [baseSha(40位)]\n' +
    '  环境变量: GH_BIN=' + DEFAULT_GH + '  GH_REPO=' + REPO + '\n' +
    '  作用: 通过 gh api 把 base..HEAD 的本地提交推到远端 main（git push 失败时的备用通道）');
  process.exit(0);
}

process.chdir(WORK);

function git(args, opts) {
  const r = spawnSync('git', args, Object.assign({ cwd: WORK, maxBuffer: 512 * 1024 * 1024 }, opts || {}));
  if (r.status !== 0) throw new Error('git ' + args.join(' ') + ' failed: ' + String(r.stderr || r.stdout).slice(0, 400));
  return r.stdout;
}

function ghJson(args, payloadObj, label) {
  let inputFile = null;
  if (payloadObj !== undefined) {
    inputFile = path.join(os.tmpdir(), 'gh-api-push-' + process.pid + '-' + Date.now() + '.json');
    fs.writeFileSync(inputFile, JSON.stringify(payloadObj));
    args = args.concat(['--input', inputFile]);
  }
  const r = spawnSync(GH, args, { cwd: WORK, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (inputFile) { try { fs.unlinkSync(inputFile); } catch (e) { /* ignore */ } }
  if (r.status !== 0) throw new Error('gh ' + label + ' failed: ' + String(r.stderr || r.stdout).slice(0, 600));
  const out = String(r.stdout || '').trim();
  try { return JSON.parse(out); } catch (e) { return out; }
}

let base = String(process.argv[2] || '').trim();
if (!base) base = String(git(['rev-parse', 'origin/main'], { encoding: 'utf8' })).trim();
if (!/^[0-9a-f]{40}$/.test(base)) {
  console.error('base 必须是 40 位完整提交 SHA（例如 git rev-parse origin/main），收到: ' + base);
  process.exit(1);
}
const commits = String(git(['rev-list', '--reverse', base + '..HEAD'], { encoding: 'utf8' })).trim().split(/\r?\n/).filter(Boolean);
if (!commits.length) { console.log('没有需要推送的提交（base == HEAD）'); process.exit(0); }
console.log('channel=gh-api repo=' + REPO + ' base=' + base + ' commits=' + commits.length);

let parent = base;
let parentTree = String(git(['rev-parse', base + '^{tree}'], { encoding: 'utf8' })).trim();

for (const c of commits) {
  const subject = String(git(['log', '-1', '--format=%s', c], { encoding: 'utf8' })).trim();
  console.log('\n== commit ' + c.slice(0, 7) + ' ' + subject);
  const diff = String(git(['diff-tree', '--no-commit-id', '--name-status', '-r', '-M', c], { encoding: 'utf8' })).trim();
  const entries = [];
  for (const line of (diff ? diff.split(/\r?\n/) : [])) {
    const parts = line.split('\t');
    const status = parts[0];
    if (status[0] === 'R' || status[0] === 'C') {
      const oldPath = parts[1];
      const newPath = parts[2];
      if (status[0] === 'R') {
        const oldMode = String(git(['ls-tree', parent, '--', oldPath], { encoding: 'utf8' })).trim().split(/\s+/)[0] || '100644';
        entries.push({ path: oldPath, mode: oldMode, type: 'blob', sha: null });
      }
      const newMode = String(git(['ls-tree', c, '--', newPath], { encoding: 'utf8' })).trim().split(/\s+/)[0] || '100644';
      // 纯改名复用旧 blob；带内容改动时上传新 blob
      if (status.length > 1 && status[1] && status[0] === 'R' && status[1] !== '100') {
        const buf = git(['show', c + ':' + newPath], { encoding: 'buffer' });
        const blob = ghJson(['api', '--method', 'POST', 'repos/' + REPO + '/git/blobs'], { content: buf.toString('base64'), encoding: 'base64' }, 'blob ' + newPath);
        entries.push({ path: newPath, mode: newMode, type: 'blob', sha: blob.sha });
      } else {
        const oldSha = String(git(['rev-parse', parent + ':' + oldPath], { encoding: 'utf8' })).trim();
        entries.push({ path: newPath, mode: newMode, type: 'blob', sha: oldSha });
      }
      console.log('  R ' + oldPath + ' -> ' + newPath);
      continue;
    }
    if (status === 'D') {
      const oldMode = String(git(['ls-tree', parent, '--', parts[1]], { encoding: 'utf8' })).trim().split(/\s+/)[0] || '100644';
      entries.push({ path: parts[1], mode: oldMode, type: 'blob', sha: null });
      console.log('  D ' + parts[1]);
      continue;
    }
    const p = parts[1];
    const mode = String(git(['ls-tree', c, '--', p], { encoding: 'utf8' })).trim().split(/\s+/)[0] || '100644';
    if (mode === '160000') {
      entries.push({ path: p, mode: mode, type: 'commit', sha: String(git(['rev-parse', c + ':' + p], { encoding: 'utf8' })).trim() });
      continue;
    }
    const buf = git(['show', c + ':' + p], { encoding: 'buffer' });
    const blob = ghJson(['api', '--method', 'POST', 'repos/' + REPO + '/git/blobs'], { content: buf.toString('base64'), encoding: 'base64' }, 'blob ' + p);
    entries.push({ path: p, mode: mode, type: 'blob', sha: blob.sha });
    console.log('  ' + status + ' ' + p + ' (' + buf.length + ' bytes) -> ' + String(blob.sha).slice(0, 10));
  }

  const treeRes = ghJson(['api', '--method', 'POST', 'repos/' + REPO + '/git/trees'], { base_tree: parentTree, tree: entries }, 'create tree');
  console.log('  tree=' + treeRes.sha);

  const meta = String(git(['log', '-1', '--format=%an%n%ae%n%aI%n%cn%n%ce%n%cI%n%B', c], { encoding: 'utf8' })).replace(/\r\n/g, '\n').split('\n');
  const msg = meta.slice(6).join('\n').replace(/\n+$/, '');
  const commitRes = ghJson(['api', '--method', 'POST', 'repos/' + REPO + '/git/commits'], {
    message: msg,
    tree: treeRes.sha,
    parents: [parent],
    author: { name: meta[0], email: meta[1], date: meta[2] },
    committer: { name: meta[3], email: meta[4], date: meta[5] }
  }, 'create commit');
  console.log('  remote commit=' + commitRes.sha + ' local=' + c + (commitRes.sha === c ? ' (MATCH)' : ' (DIFF)'));
  const upd = ghJson(['api', '--method', 'PATCH', 'repos/' + REPO + '/git/refs/heads/main'], { sha: commitRes.sha, force: false }, 'update main');
  console.log('  main -> ' + upd.object.sha);
  parent = commitRes.sha;
  parentTree = treeRes.sha;
}

console.log('\nDONE remote main=' + parent);
console.log('提示：本地 main 与远端 SHA 可能因提交元数据格式不同，可 git fetch origin main && git reset --hard origin/main 对齐。');
