'use strict';

/**
 * v2.0.0 隐私与权限中心（纯本机、零第三方依赖）。
 *
 * 能力：
 *  1. inventory()          展示本机保存了什么（设置/账号快照/审计/日志/导出/令牌/运行态），不泄露内容
 *  2. exportAll()          一键导出为 ZIP（含清单与 SHA-256；默认不含令牌明文）
 *  3. clearScope()         分类清除（须二次确认；保护单实例锁、守护/伴随心跳与运行态文件）
 *  4. rotateToken()        本地 API 令牌轮换（0600，不写日志/审计明文）
 *  5. rotateAuditIfNeeded()审计轮转 5MB×3（no-disturb.jsonl → .1/.2/.3）
 *
 * 所有文件访问都被限制在 home 目录内；绝不停止守护进程、绝不关闭豆包。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { makeZip } = require('./zip');

const AUDIT_MAX_BYTES = 5 * 1024 * 1024;
const AUDIT_KEEP = 3;
const CONFIRM_WORD = 'CLEAR';

/** 运行态文件：清除时永不删除，否则会破坏单实例锁 / 看门狗 / 伴随心跳 */
const PROTECTED_FILES = new Set([
  'daemon.lock', 'daemon.json',
  'watchdog.json', 'watchdog.lock', 'watchdog-state.json',
  'companion.json', 'companion.pause', 'companion.stop', 'companion-guard.stop', 'supervisor.json'
]);

const CATEGORIES = [
  { key: 'settings', zh: '设置与增强', en: 'Settings', path: 'db.json', sensitive: false },
  { key: 'accounts', zh: '账号登录态快照', en: 'Account snapshots', path: 'accounts', sensitive: true },
  { key: 'audit', zh: '审计日志', en: 'Audit logs', path: 'audit', sensitive: true },
  { key: 'logs', zh: '运行日志与内存采样', en: 'Runtime logs', path: 'logs', sensitive: true },
  { key: 'exports', zh: '导出文件', en: 'Exports', path: 'exports', sensitive: true },
  { key: 'token', zh: '本地接口令牌', en: 'Local API token', path: 'token.txt', sensitive: true },
  { key: 'runtime', zh: '守护运行态（受保护）', en: 'Runtime state (protected)', path: 'runtime', sensitive: false }
];

const SCOPES = new Set(['audit', 'logs', 'accounts', 'settings', 'exports', 'all']);

function statSafe(p) {
  try {
    const s = fs.statSync(p);
    return s.isFile() ? { bytes: s.size, mtimeMs: s.mtimeMs } : null;
  } catch (e) { return null; }
}

/** 列出单个目录下的普通文件（不递归、不跟随符号链接） */
function listDirFiles(dir) {
  const out = [];
  let names = [];
  try { names = fs.readdirSync(dir); } catch (e) { return out; }
  for (const n of names) {
    const p = path.join(dir, n);
    const st = statSafe(p);
    if (st) out.push({ name: n, path: p, bytes: st.bytes, mtimeMs: st.mtimeMs });
  }
  return out.sort(function (a, b) { return a.name.localeCompare(b.name); });
}

/** 本机保存内容清单（只含元信息，不含 cookie / 令牌 / 日志正文） */
function inventory(home, version) {
  const h = path.resolve(String(home || ''));
  const items = CATEGORIES.map(function (cat) {
    let files = [];
    if (cat.path === 'runtime') {
      files = ['daemon.lock', 'daemon.json', 'watchdog.json', 'companion.json', 'supervisor.json']
        .map(function (n) { return { name: n, path: path.join(h, 'logs', n), bytes: 0, mtimeMs: 0 }; })
        .map(function (f) { const st = statSafe(f.path); return st ? Object.assign(f, st) : null; })
        .filter(Boolean);
    } else if (cat.path === 'db.json' || cat.path === 'token.txt') {
      const st = statSafe(path.join(h, cat.path));
      if (st) files.push({ name: cat.path, path: path.join(h, cat.path), bytes: st.bytes, mtimeMs: st.mtimeMs });
    } else {
      files = listDirFiles(path.join(h, cat.path));
    }
    const bytes = files.reduce(function (a, f) { return a + f.bytes; }, 0);
    let modifiedAt = '';
    if (files.length) {
      const mx = Math.max.apply(null, files.map(function (f) { return f.mtimeMs || 0; }));
      if (mx > 0) modifiedAt = new Date(mx).toISOString();
    }
    return {
      key: cat.key, zh: cat.zh, en: cat.en,
      path: cat.path === 'runtime' ? 'logs/*（运行态）' : cat.path,
      files: files.length, bytes: bytes, modifiedAt: modifiedAt,
      sensitive: !!cat.sensitive, protected: cat.key === 'runtime'
    };
  });
  return {
    version: String(version || ''),
    generatedAt: new Date().toISOString(),
    home: h,
    totalBytes: items.reduce(function (a, x) { return a + x.bytes; }, 0),
    categories: items
  };
}

/** 审计轮转：主文件超过 maxBytes 时按 .1 → .2 → .3 轮转，最多保留 keep 份历史 */
function rotateAuditIfNeeded(home, opts) {
  opts = opts || {};
  const maxBytes = Number(opts.maxBytes) || AUDIT_MAX_BYTES;
  const keep = Math.max(1, Number(opts.keep) || AUDIT_KEEP);
  const dir = path.join(String(home || ''), 'audit');
  const main = path.join(dir, 'no-disturb.jsonl');
  const st = statSafe(main);
  if (!st || st.bytes <= maxBytes) return { rotated: false, files: listDirFiles(dir).map(function (f) { return f.name; }) };
  try {
    // 先清掉超出保留数的旧备份，再依次后移（.3 → .4 删除，.2 → .3，.1 → .2，主 → .1）
    for (let i = keep + 1; i <= keep + 2; i++) {
      try { fs.unlinkSync(main + '.' + i + '.jsonl'); } catch (e) { /* ignore */ }
    }
    for (let i = keep; i >= 1; i--) {
      try { fs.unlinkSync(main + '.' + i + '.jsonl'); } catch (e) { /* ignore */ }
      if (i > 1) {
        try { fs.renameSync(main + '.' + (i - 1) + '.jsonl', main + '.' + i + '.jsonl'); } catch (e) { /* ignore */ }
      }
    }
    try { fs.renameSync(main, main + '.1.jsonl'); } catch (e) { return { rotated: false, reason: e.message, files: [] }; }
  } catch (e) { return { rotated: false, reason: e.message, files: [] }; }
  return { rotated: true, files: listDirFiles(dir).map(function (f) { return f.name; }) };
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function safeExportName(rel, home) {
  const resolved = path.resolve(home, rel);
  const h = path.resolve(home);
  if (resolved !== h && !resolved.startsWith(h + path.sep)) return '';
  return path.relative(h, resolved).split(path.sep).join('/');
}

/**
 * 一键导出本机数据到 exports/privacy-export-<时间戳>.zip。
 * 默认不含 token.txt（includeToken=true 才纳入，且清单显式标注）。
 * 不递归打包 exports 目录，避免旧导出包套娃膨胀。
 */
function exportAll(home, opts) {
  opts = opts || {};
  const h = path.resolve(String(home || ''));
  const includeToken = !!opts.includeToken;
  const now = new Date();
  const stamp = now.getFullYear() +
    String(now.getMonth() + 1).padStart(2, '0') + String(now.getDate()).padStart(2, '0') + '-' +
    String(now.getHours()).padStart(2, '0') + String(now.getMinutes()).padStart(2, '0') + String(now.getSeconds()).padStart(2, '0');
  const exportDir = path.join(h, 'exports');
  fs.mkdirSync(exportDir, { recursive: true });
  const zipName = 'privacy-export-' + stamp + '.zip';
  const zipPath = path.join(exportDir, zipName);

  const collected = [];
  function addFile(abs, relName) {
    const st = statSafe(abs);
    if (!st) return;
    const safe = safeExportName(relName, h);
    if (!safe) return;
    try { collected.push({ name: safe, data: fs.readFileSync(abs), bytes: st.bytes }); } catch (e) { /* ignore */ }
  }

  addFile(path.join(h, 'db.json'), 'db.json');
  for (const f of listDirFiles(path.join(h, 'accounts'))) addFile(f.path, 'accounts/' + f.name);
  for (const f of listDirFiles(path.join(h, 'audit'))) addFile(f.path, 'audit/' + f.name);
  // 运行日志：只导出文本类（排除 zip/二进制与锁文件）
  for (const f of listDirFiles(path.join(h, 'logs'))) {
    if (/\.(jsonl|json|log|txt)$/i.test(f.name) && !PROTECTED_FILES.has(f.name)) addFile(f.path, 'logs/' + f.name);
  }
  if (includeToken) addFile(path.join(h, 'token.txt'), 'token.txt');

  const manifest = {
    product: 'DBFlow',
    version: String(opts.version || ''),
    createdAt: now.toISOString(),
    home: h,
    includeToken: includeToken,
    warning: includeToken ? '本压缩包含本地 API 令牌明文，请妥善保管，勿分享。' : '本压缩包默认不含本地 API 令牌；含账号快照与日志等本机敏感数据，请妥善保管。',
    entries: collected.map(function (f) { return { name: f.name, bytes: f.bytes, sha256: sha256(f.data) }; })
  };
  const zipBuf = makeZip([{ name: 'manifest.json', data: JSON.stringify(manifest, null, 2) + '\n' }].concat(collected), { deflate: true });
  fs.writeFileSync(zipPath, zipBuf, { mode: 0o600 });
  return {
    ok: true,
    file: zipName,
    path: zipPath,
    size: zipBuf.length,
    sha256: sha256(zipBuf),
    entries: collected.length,
    includeToken: includeToken,
    createdAt: manifest.createdAt
  };
}

/** 令牌轮换：写 0600 并返回新令牌（调用方仅用于进程内同步，绝不写入响应或审计明文） */
function rotateToken(home) {
  const h = path.resolve(String(home || ''));
  const t = crypto.randomBytes(32).toString('hex');
  const file = path.join(h, 'token.txt');
  fs.mkdirSync(h, { recursive: true });
  fs.writeFileSync(file, t + '\n', { mode: 0o600 });
  try { fs.chmodSync(file, 0o600); } catch (e) { /* ignore */ }
  return { token: t, rotatedAt: new Date().toISOString() };
}

/**
 * 分类清除；必须 confirm === 'CLEAR' 才执行。
 * 保护运行态文件（daemon.lock / daemon.json / watchdog.json / companion.json 等），
 * 绝不删除 token.txt（all 场景由调用方轮换令牌而不删文件），绝不停止任何进程。
 */
function clearScope(home, scope, confirm) {
  if (String(confirm || '') !== CONFIRM_WORD) {
    return { ok: false, error: '请再次确认：confirm 必须为 ' + CONFIRM_WORD };
  }
  const s = String(scope || '');
  if (!SCOPES.has(s)) return { ok: false, error: '未知清除范围: ' + s };
  const h = path.resolve(String(home || ''));
  const removed = [];
  let bytes = 0;

  function removeFile(abs, relName) {
    const base = path.basename(abs);
    if (PROTECTED_FILES.has(base)) return;
    const safe = safeExportName(relName, h);
    if (!safe) return;
    const st = statSafe(abs);
    try {
      fs.unlinkSync(abs);
      removed.push(safe);
      if (st) bytes += st.bytes;
    } catch (e) { /* ignore */ }
  }
  function removeDir(dirName) {
    for (const f of listDirFiles(path.join(h, dirName))) removeFile(f.path, dirName + '/' + f.name);
  }

  if (s === 'settings' || s === 'all') removeFile(path.join(h, 'db.json'), 'db.json');
  if (s === 'accounts' || s === 'all') removeDir('accounts');
  if (s === 'audit' || s === 'all') removeDir('audit');
  if (s === 'logs' || s === 'all') removeDir('logs');
  if (s === 'exports' || s === 'all') removeDir('exports');

  return { ok: true, scope: s, removed: removed.length, bytes: bytes, files: removed.slice(0, 60), at: new Date().toISOString() };
}

module.exports = {
  AUDIT_MAX_BYTES: AUDIT_MAX_BYTES,
  AUDIT_KEEP: AUDIT_KEEP,
  CONFIRM_WORD: CONFIRM_WORD,
  PROTECTED_FILES: PROTECTED_FILES,
  CATEGORIES: CATEGORIES,
  inventory: inventory,
  rotateAuditIfNeeded: rotateAuditIfNeeded,
  exportAll: exportAll,
  rotateToken: rotateToken,
  clearScope: clearScope
};
