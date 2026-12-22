'use strict';
// 暂存升级全链路演练（隔离环境，不触碰真机安装与真机守护）：
// 旧版 1.10.1 安装包解压到临时目录 → 隔离 DBFLOW_HOME + 假 CDP + 本地更新源
// → 预置数据 → 检查更新 → 下载并校验 SHA/大小 → 暂存解压 → 优雅停止 → 从暂存目录运行新版 1.10.2 → 数据保留校验 → 停止
const fs = require('fs');
const path = require('path');
const http = require('http');
const net = require('net');
const crypto = require('crypto');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const { extractZip } = require(path.join(ROOT, 'src/zip.js'));
const WORK = path.join(ROOT, '.localtest/drill-upgrade');
fs.mkdirSync(path.join(ROOT, '.localtest'), { recursive: true });
const HOME = path.join(WORK, 'home');
const OLD_DIR = path.join(WORK, 'old-install');
const OLD_ZIP = path.join(ROOT, 'release/DBFlow-Portable-1.10.1.zip');
const NEW_ZIP = path.join(ROOT, 'release/DBFlow-Portable-1.10.2.zip');
const OLD_VER = '1.10.1';
const NEW_VER = '1.10.2';

function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
function log() { console.log.apply(console, ['[drill ' + new Date().toISOString().slice(11, 19) + ']'].concat(Array.prototype.slice.call(arguments))); }
function assert(cond, msg) { if (!cond) throw new Error('ASSERT FAIL: ' + msg); }

function getFreePort() {
  return new Promise(function (resolve, reject) {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', function () { const p = s.address().port; s.close(function () { resolve(p); }); });
  });
}

function readPid(file) {
  try { return Number(JSON.parse(fs.readFileSync(file, 'utf8')).pid) || 0; } catch (e) { return 0; }
}
function pidAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return false; }
}

function makeServers(cdpPort, updPort, zipBuf, manifest) {
  const cdp = http.createServer(function (req, res) {
    if (req.url === '/json/version') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ Browser: 'MockCDP/1.0' })); }
    if (req.url === '/json/list') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('[]'); }
    res.statusCode = 404; res.end('{}');
  });
  const upd = http.createServer(function (req, res) {
    if (req.url === '/version.json') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify(manifest));
    }
    if (req.url === '/download/DBFlow-Portable-' + NEW_VER + '.zip') {
      res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': String(zipBuf.length) });
      return res.end(zipBuf);
    }
    res.statusCode = 404; res.end('{}');
  });
  return Promise.all([
    new Promise(function (r, j) { cdp.on('error', j); cdp.listen(cdpPort, '127.0.0.1', r); }),
    new Promise(function (r, j) { upd.on('error', j); upd.listen(updPort, '127.0.0.1', r); })
  ]).then(function () { return { cdp: cdp, upd: upd }; });
}

function startDaemon(label, pkgDir, cdpPort, apiPort, updateUrl) {
  const bin = path.join(pkgDir, 'scripts', 'bin', 'dbflow.js');
  assert(fs.existsSync(bin), 'bin missing in ' + pkgDir);
  const env = Object.assign({}, process.env, {
    DBFLOW_HOME: HOME,
    DBFLOW_API_PORT: String(apiPort),
    DBFLOW_CDP_PORT: String(cdpPort),
    DD_UPDATE_URL: updateUrl
  });
  delete env.NODE_OPTIONS;
  delete env.ELECTRON_RUN_AS_NODE;
  const out = fs.openSync(path.join(WORK, label + '.log'), 'a');
  const child = spawn(process.execPath, [bin, 'attach', '--port', String(cdpPort)], {
    cwd: pkgDir, env: env, stdio: ['ignore', out, out], windowsHide: true
  });
  child.__label = label;
  return child;
}

async function waitHealth(apiPort, expectVer, timeoutMs, child) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (child && child.exitCode !== null) throw new Error(child.__label + ' exited early code=' + child.exitCode);
    try {
      const r = await fetch('http://127.0.0.1:' + apiPort + '/api/health', { signal: AbortSignal.timeout(700) });
      if (r.ok) {
        const j = await r.json();
        if (j && j.app === 'dbflow' && (!expectVer || j.version === expectVer)) return j;
      }
    } catch (e) { /* retry */ }
    await sleep(200);
  }
  throw new Error('timeout waiting health ' + expectVer + ' on ' + apiPort);
}

async function api(apiPort, token, method, p, body) {
  const res = await fetch('http://127.0.0.1:' + apiPort + p, {
    method: method,
    headers: Object.assign({ 'X-DD-Token': token }, body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(120000)
  });
  const data = await res.json().catch(function () { return {}; });
  if (!res.ok) throw new Error(method + ' ' + p + ' -> HTTP ' + res.status + ' ' + JSON.stringify(data).slice(0, 240));
  return data;
}

async function stopDaemon(apiPort, token, child) {
  try {
    await fetch('http://127.0.0.1:' + apiPort + '/api/shutdown', {
      method: 'POST', headers: { 'X-DD-Token': token }, signal: AbortSignal.timeout(2500)
    });
  } catch (e) { /* ignore */ }
  const until = Date.now() + 10000;
  while (Date.now() < until && child.exitCode === null) await sleep(150);
  if (child.exitCode === null) {
    try { child.kill(); } catch (e) { /* ignore */ }
    await sleep(500);
  }
  const wd = readPid(path.join(HOME, 'logs', 'watchdog.json'));
  if (wd && pidAlive(wd)) { try { process.kill(wd); } catch (e) { /* ignore */ } }
  await sleep(400);
}

(async function main() {
  fs.rmSync(WORK, { recursive: true, force: true });
  fs.mkdirSync(HOME, { recursive: true });
  fs.mkdirSync(OLD_DIR, { recursive: true });
  log('workdir ready', WORK);

  // 0) 旧版 1.10.1 安装目录（解开历史发布包）
  const oldBuf = fs.readFileSync(OLD_ZIP);
  const oldStats = extractZip(oldBuf, OLD_DIR, { maxFiles: 2000, maxTotalBytes: 400 * 1024 * 1024 });
  assert(oldStats.files > 10, 'old install extracted');
  assert(JSON.parse(fs.readFileSync(path.join(OLD_DIR, 'scripts', 'package.json'), 'utf8')).version === OLD_VER, 'old package version ' + OLD_VER);
  log('old install extracted:', oldStats.files, 'files');

  // 1) 新包与本地更新源
  const newBuf = fs.readFileSync(NEW_ZIP);
  const newSha = crypto.createHash('sha256').update(newBuf).digest('hex');
  const cdpPort = await getFreePort();
  const updPort = await getFreePort();
  const apiPort = await getFreePort();
  const manifest = {
    version: NEW_VER,
    note: '暂存升级演练：' + OLD_VER + ' -> ' + NEW_VER,
    downloadUrl: 'http://127.0.0.1:' + updPort + '/download/DBFlow-Portable-' + NEW_VER + '.zip',
    sha256: newSha,
    size: newBuf.length
  };
  const servers = await makeServers(cdpPort, updPort, newBuf, manifest);
  log('ports: cdp=' + cdpPort + ' update=' + updPort + ' api=' + apiPort + '; new zip=' + newBuf.length + ' bytes');

  let child = null;
  let token = '';
  try {
    // 2) 启动旧版 1.10.1（隔离 HOME）
    child = startDaemon('old', OLD_DIR, cdpPort, apiPort, 'http://127.0.0.1:' + updPort + '/version.json');
    const hOld = await waitHealth(apiPort, OLD_VER, 20000, child);
    assert(hOld.version === OLD_VER, 'old health version');
    token = fs.readFileSync(path.join(HOME, 'token.txt'), 'utf8').trim();
    assert(token.length >= 16, 'old token');
    log('old daemon up:', JSON.stringify(hOld));

    // 3) 预置数据（配置 / 增强项 / 快捷短语 / 暂存提示词）
    await api(apiPort, token, 'POST', '/api/config', { lang: 'en', diagnostics: false });
    await api(apiPort, token, 'POST', '/api/enhance', { patch: { quickPhrases: true, resyncStuckSec: 600 } });
    await api(apiPort, token, 'POST', '/api/phrases', { action: 'add', title: '演练短语', text: '升级后仍在', group: '演练' });
    await api(apiPort, token, 'POST', '/api/staged', { action: 'push', text: '待发送演练', conversation: '/chat/drill' });
    const before = await api(apiPort, token, 'GET', '/api/state');
    assert(before.config.lang === 'en' && before.config.diagnostics === false, 'seed config');
    assert(before.enhance.quickPhrases === true && before.enhance.resyncStuckSec === 600, 'seed enhance');
    assert(before.phrases.some(function (p) { return p.title === '演练短语' && p.text === '升级后仍在'; }), 'seed phrase');
    assert(before.staged.some(function (s) { return s.text === '待发送演练'; }), 'seed staged prompt');
    log('seed data ok: lang=en, quickPhrases=true, resyncStuckSec=600, phrases=' + before.phrases.length + ', staged=' + before.staged.length);

    // 4) 检查更新
    const chk = await api(apiPort, token, 'POST', '/api/about', { action: 'check-update' });
    assert(chk.current === OLD_VER && chk.latest === NEW_VER && chk.updateAvailable === true, 'check-update: ' + JSON.stringify(chk).slice(0, 200));
    assert(chk.downloadUrl === manifest.downloadUrl, 'check-update downloadUrl');
    log('check-update ok: current ' + chk.current + ' -> latest ' + chk.latest);

    // 5) 下载并校验（大小 + SHA-256）
    const dl = await api(apiPort, token, 'POST', '/api/update', { action: 'download' });
    assert(dl.ok === true && dl.verified === true && dl.version === NEW_VER, 'download verified');
    assert(dl.size === newBuf.length && dl.sha256 === newSha, 'download size/sha');
    const upDir = path.join(HOME, 'updates');
    const dlFile = path.join(upDir, 'DBFlow-Portable-' + NEW_VER + '.zip');
    assert(fs.existsSync(dlFile) && fs.statSync(dlFile).size === newBuf.length, 'downloaded file exists with size');
    assert(fs.existsSync(path.join(upDir, 'last-update.json')), 'last-update.json exists');
    log('download+verify ok: ' + dl.size + ' bytes sha256=' + dl.sha256.slice(0, 16) + '...');

    // 6) 暂存解压（二次校验 SHA，不覆盖旧目录）
    const stg = await api(apiPort, token, 'POST', '/api/update', { action: 'stage' });
    const stagedDir = path.join(upDir, 'staged-' + NEW_VER);
    assert(stg.ok === true && stg.version === NEW_VER && String(stg.dir) === stagedDir, 'stage meta: ' + JSON.stringify(stg).slice(0, 200));
    assert(stg.sha256 === newSha && stg.files > 10, 'stage sha/files');
    assert(fs.existsSync(path.join(stg.dir, 'Start-DBFlow.cmd')) && fs.existsSync(path.join(stg.dir, 'Stop-DBFlow.cmd')), 'staged Start/Stop cmd');
    assert(fs.existsSync(path.join(stg.dir, 'scripts', 'bin', 'dbflow.js')), 'staged bin/dbflow.js');
    assert(JSON.parse(fs.readFileSync(path.join(stg.dir, 'scripts', 'package.json'), 'utf8')).version === NEW_VER, 'staged package version');
    assert(fs.existsSync(path.join(upDir, 'staged.json')), 'staged.json');
    const stJson = JSON.parse(fs.readFileSync(path.join(upDir, 'staged.json'), 'utf8'));
    assert(stJson.version === NEW_VER && /Stop-DBFlow\.cmd/.test(stJson.instructions || ''), 'staged.json instructions');
    log('stage ok: ' + stg.files + ' files -> ' + stg.dir);

    // 7) 停止旧版（优雅退出，旧安装目录不被改动）
    await stopDaemon(apiPort, token, child);
    assert(child.exitCode !== null, 'old daemon exited');
    const oldServerStill = await fetch('http://127.0.0.1:' + apiPort + '/api/health', { signal: AbortSignal.timeout(700) }).then(function () { return true; }, function () { return false; });
    assert(!oldServerStill, 'old API stopped');
    assert(JSON.parse(fs.readFileSync(path.join(OLD_DIR, 'scripts', 'package.json'), 'utf8')).version === OLD_VER, 'old install untouched');
    log('old daemon stopped cleanly; old install dir untouched');

    // 8) 从暂存目录运行新版 1.10.2（同一数据目录 = 切换后数据不丢）
    child = startDaemon('new', stagedDir, cdpPort, apiPort, 'http://127.0.0.1:' + updPort + '/version.json');
    const hNew = await waitHealth(apiPort, NEW_VER, 20000, child);
    assert(hNew.version === NEW_VER, 'new health version');
    log('new staged daemon up:', JSON.stringify(hNew));

    const after = await api(apiPort, token, 'GET', '/api/state');
    assert(after.version === NEW_VER, 'new state version');
    assert(after.config.lang === 'en' && after.config.diagnostics === false, 'config preserved');
    assert(after.enhance.quickPhrases === true && after.enhance.resyncStuckSec === 600, 'enhance preserved');
    assert(after.phrases.some(function (p) { return p.title === '演练短语' && p.text === '升级后仍在'; }), 'phrase preserved');
    assert(after.staged.some(function (s) { return s.text === '待发送演练'; }), 'staged prompt preserved');
    const stUpd = await api(apiPort, token, 'GET', '/api/state');
    assert(stUpd.about && stUpd.about.update && stUpd.about.update.staged && stUpd.about.update.staged.version === NEW_VER, 'about.update.staged visible after switch');
    const auditTxt = fs.readFileSync(path.join(HOME, 'audit', 'no-disturb.jsonl'), 'utf8');
    assert(auditTxt.indexOf('"type":"update-verified"') !== -1 && auditTxt.indexOf('"type":"update-staged"') !== -1, 'audit update events');
    log('post-switch data check ok: config/enhance/phrases/staged preserved; audit update events present');

    // 9) 停止新版
    await stopDaemon(apiPort, token, child);
    assert(child.exitCode !== null, 'new daemon exited');
    log('new daemon stopped cleanly');

    const summary = {
      ok: true, at: new Date().toISOString(),
      from: OLD_VER, to: NEW_VER,
      package: { size: newBuf.length, sha256: newSha },
      stagedFiles: stg.files, stagedBytes: stg.bytes,
      checks: ['old 1.10.1 isolated start', 'seed data', 'check-update', 'download+SHA256 verify', 'stage extract', 'graceful stop', 'start from staged dir', 'data preserved', 'audit events', 'graceful stop']
    };
    fs.writeFileSync(path.join(ROOT, '.localtest', 'drill-upgrade-summary.json'), JSON.stringify(summary, null, 2) + '\n');
    console.log('DRILL PASS ' + JSON.stringify(summary));
  } catch (e) {
    console.error('DRILL FAIL: ' + (e && e.stack ? e.stack : e));
    if (child && child.exitCode === null) { try { child.kill(); } catch (x) { /* ignore */ } }
    console.error('--- old.log tail ---');
    try { console.error(fs.readFileSync(path.join(WORK, 'old.log'), 'utf8').slice(-2000)); } catch (x) { /* ignore */ }
    try { console.error('--- new.log tail ---'); console.error(fs.readFileSync(path.join(WORK, 'new.log'), 'utf8').slice(-2000)); } catch (x) { /* ignore */ }
    process.exitCode = 1;
  } finally {
    try { servers.cdp.close(); servers.upd.close(); } catch (e) { /* ignore */ }
  }
})().catch(function (e) { console.error('FATAL', e); process.exit(1); });
