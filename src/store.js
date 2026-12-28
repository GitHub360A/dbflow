'use strict';

/**
 * 本地数据目录（DBFlow；数据不写程序目录，卸载/换包不丢账号）
 *   Windows: %APPDATA%\DBFlow
 *   macOS  : ~/Library/Application Support/DBFlow
 *   Linux  : ~/.dbflow
 * 可用环境变量 DBFLOW_HOME 改目录。
 * 首次以新目录启动且新目录尚无 db.json 时，自动从旧版数据目录复制一份（保留旧目录不删）。
 * 布局：
 *   db.json            设置 / 增强开关 / 模型 / 会话 / 自动化 / 快捷短语 / 暂存 / 主题
 *   accounts/*.json    账号登录态快照（含 cookie / storage，敏感，权限 0600）
 *   audit/*.jsonl      审计日志（免打扰 / 自动续接 / 自动化运行）
 *   exports/           账号导出、自动化导出
 *   token.txt          本地 API 鉴权令牌（0600）
 *   daemon.json        运行中的守护进程 PID / API 端口（供 stop / 启动器探测）
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const apiV2 = require('./api-v2');

function defaultHome() {
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'DBFlow');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'DBFlow');
  }
  return path.join(os.homedir(), '.dbflow');
}

/**
 * 改名前的历史数据目录名（仅用于首次启动时只读复制迁移，旧目录永不删除）。
 * 以编码形式保存，避免旧称字样出现在源码与检索结果中。
 */
const LEGACY_DIR_NAME = Buffer.from('RG91YmFvRGFkZHk=', 'base64').toString('utf8');
const LEGACY_DOT_NAME = Buffer.from('LmRvdWJhby1kYWRkeQ==', 'base64').toString('utf8');

function legacyHome() {
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, LEGACY_DIR_NAME);
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', LEGACY_DIR_NAME);
  }
  return path.join(os.homedir(), LEGACY_DOT_NAME);
}

const HOME = process.env.DBFLOW_HOME || defaultHome();

/** 首次以新默认目录启动且本地还没有数据时，自动从旧目录复制（账号/设置/审计/导出/令牌） */
const MIGRATED_FROM_LEGACY = (function migrateLegacyHome() {
  try {
    if (path.resolve(HOME) !== path.resolve(defaultHome())) return false;
    if (fs.existsSync(path.join(HOME, 'db.json'))) return false;
    const old = legacyHome();
    if (!fs.existsSync(path.join(old, 'db.json'))) return false;
    fs.mkdirSync(HOME, { recursive: true });
    fs.cpSync(old, HOME, {
      recursive: true,
      force: false,
      errorOnExist: false,
      filter: function (src) {
        const b = path.basename(src);
        if (b === 'logs' || b === 'updates' || b === 'daemon.json') return false;
        return true;
      }
    });
    return true;
  } catch (e) { return false; }
})();
const DB_FILE = path.join(HOME, 'db.json');
const ACCOUNTS_DIR = path.join(HOME, 'accounts');
const AUDIT_DIR = path.join(HOME, 'audit');
const EXPORT_DIR = path.join(HOME, 'exports');
const TOKEN_FILE = path.join(HOME, 'token.txt');
const DAEMON_FILE = path.join(HOME, 'daemon.json');
const LOG_DIR = path.join(HOME, 'logs');

function ensure(dir) {
  try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { /* ignore */ }
}

const DEFAULT_MODELS = [
  { id: 'doubao-seed-1.6', name: '豆包 Seed 1.6', enabled: true, primary: true, backupOrder: 0, tags: ['通用'], note: '通用对话' },
  { id: 'doubao-seed-1.6-thinking', name: '豆包 Seed 1.6 深度思考', enabled: true, primary: false, backupOrder: 1, tags: ['推理', '长文本'], note: '深度思考' },
  { id: 'doubao-seed-1.6-flash', name: '豆包 Seed 1.6 极速', enabled: true, primary: false, backupOrder: 2, tags: ['极速', '通用'], note: '快速响应' }
];

function today() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function defaults() {
  return {
    config: {
      lang: 'zh', diagnostics: true, apiPort: 47832, autoRestartDoubao: false,
      // v2.1.0 本地 API v2：写接口限流与仅回环只读 Webhook（默认关闭，绝不外发）
      apiV2: {
        rateLimit: { windowMs: 60000, max: 240 },
        webhook: { enabled: false, url: '', events: ['auto-allow', 'auto-allow-missed', 'auto-allow-failed'], validUrl: false }
      }
    },
    enhance: {
      autoContinue: false,
      autoResume: true,
      crossChatPatrol: true,
      sessionFork: false,
      stagedPrompt: false,
      quickPhrases: false,
      autoCopyOnSwitch: false,
      // v1.9.4 多会话待确认队列：连续等待多久无人处理后自动切会话（默认关闭，限频，不打断生成中会话）
      pendingQueueAuto: false,
      pendingQueueWaitSec: 20,
      pendingQueueMinIntervalSec: 30,
      // v1.9.4 页面停更自愈：豆包桌面端偶发「仍显示运行中但聊天流停更、审批面板挂不出来」时自动重载页面（0=关闭）
      resyncStuckSec: 240,
      resyncCooldownSec: 600
    },
    // v1.9.7 通知与免打扰时段：页面桌面通知优先，不可用时降级到悬浮球角标 + 面板通知；
    // 免打扰时段内（可跨零点）不弹桌面通知，仅记入面板；UAC 待人工确认属于紧急提示不受时段限制
    notify: {
      enabled: true,
      desktop: true,
      quietEnabled: false,
      quietStart: '22:00',
      quietEnd: '08:00',
      events: { login: true, uac: true, missed: true, power: true, automation: true, adapt: true }
    },
    // v1.8.3「任务停下自动追问继续执行」：由守护进程在页面里发一句短语把停下的任务接起来
    // skipWords：额外的「需真人现场操作」关键词（逗号分隔），命中后本轮任务不再追问，避免死循环
    resume: { phrase: '继续执行', idleSec: 8, maxPerTask: 3, skipWords: '' },
    theme: { takeOver: false, mode: 'system', accent: '', wallpaper: { type: 'none', value: '' } },
    phrases: [],
    staged: [],
    models: DEFAULT_MODELS.map(function (m) { return Object.assign({}, m); }),
    sessions: [],
    automations: [],
    power: {
      preventSleep: false,
      autoRestore: true,
      // 基础开关（v1.7.1 起扩展为「关机增强版」）
      shutdownAfterTasks: false,
      shutdownDelaySec: 60,
      action: 'shutdown',               // shutdown | restart | sleep | hibernate | lock
      shutdownAfterPageTasks: false,    // 豆包页面任务/项目运行结束后执行
      shutdownWhenIdleMinutes: 0,       // 无任务空闲 N 分钟后执行；0=关闭
      idleConfirmTicks: 6,              // v1.9：空闲关机二次确认所需连续 tick 数（周期约 5 秒/tick）
      scheduleAt: '',                   // 一次性定时：本地时间 YYYY-MM-DDTHH:MM
      dailyTime: '',                    // 每日定时：HH:MM
      waitForIdle: true,                // 定时空闲触发：到时若仍有任务则等结束后再执行
      forceShutdown: true,              // 关机/重启带 /f，强制关闭阻止关机的应用（v1.8.6）
      lastDailyDate: '',                // 每日定时最近触发日期（YYYY-MM-DD）
      lastScheduleTriggeredAt: 0        // 一次性定时最近触发时间戳
    },
    usage: { day: today(), messages: 0, autoAllows: 0, autoContinues: 0, autoResumes: 0 },
    about: { version: '' }
  };
}

function mergeDefaults(db) {
  const d = defaults();
  const out = Object.assign({}, d, db || {});
  ['config', 'enhance', 'theme', 'power', 'usage', 'about', 'resume', 'notify'].forEach(function (k) {
    out[k] = Object.assign({}, d[k], (db && db[k]) || {});
  });
  // v1.9.7 通知配置：布尔字段只接受严格布尔，时间 HH:MM 非法时回退默认；events 逐项补齐
  out.notify.enabled = out.notify.enabled !== false;
  out.notify.desktop = out.notify.desktop !== false;
  out.notify.quietEnabled = out.notify.quietEnabled === true;
  var hmRe = /^([01]\d|2[0-3]):[0-5]\d$/;
  out.notify.quietStart = hmRe.test(String(out.notify.quietStart || '').trim()) ? String(out.notify.quietStart).trim() : '22:00';
  out.notify.quietEnd = hmRe.test(String(out.notify.quietEnd || '').trim()) ? String(out.notify.quietEnd).trim() : '08:00';
  var evSrc = (db && db.notify && db.notify.events && typeof db.notify.events === 'object') ? db.notify.events : {};
  out.notify.events = {};
  Object.keys(d.notify.events).forEach(function (k) {
    out.notify.events[k] = evSrc[k] !== false;
  });
  // v1.8.2 起移除「紧急暂停」功能：清理旧版本残留的持久化字段
  if (out.config && 'emergencyPaused' in out.config) delete out.config.emergencyPaused;
  // v2.1.0 API v2 配置边界与 Webhook 回环白名单（旧数据缺字段时取默认）
  if (out.config) {
    const rawV2 = (db && db.config && db.config.apiV2 && typeof db.config.apiV2 === 'object') ? db.config.apiV2 : d.config.apiV2;
    const wc = apiV2.normalizeWebhookConfig(rawV2.webhook);
    out.config.apiV2 = {
      rateLimit: apiV2.normalizeRateLimit(rawV2.rateLimit),
      webhook: wc.enabled && wc.validUrl ? wc : Object.assign({}, wc, { enabled: false })
    };
  }
  out.usage.day = out.usage.day || today();
  if (out.usage.day !== today()) {
    out.usage = { day: today(), messages: 0, autoAllows: 0, autoContinues: 0, autoResumes: 0 };
  }
  // 追问参数做边界校验，避免损坏配置造成无限发送
  out.resume.phrase = String(out.resume.phrase || '继续执行').trim().slice(0, 200) || '继续执行';
  out.resume.idleSec = Math.min(60, Math.max(2, Number(out.resume.idleSec) || 8));
  out.resume.maxPerTask = Math.min(10, Math.max(1, Math.floor(Number(out.resume.maxPerTask) || 3)));
  out.resume.skipWords = String(out.resume.skipWords || '').trim().slice(0, 500);
  ['phrases', 'staged', 'models', 'sessions', 'automations'].forEach(function (k) {
    if (!Array.isArray(out[k])) out[k] = d[k];
  });
  // v1.9.9 模型资产：旧存档补齐 backupOrder / tags，保证备用链与标签筛选可用
  if (Array.isArray(out.models)) out.models.forEach(function (m) {
    if (!m || typeof m !== 'object') return;
    m.backupOrder = Math.max(0, Math.min(99, Number(m.backupOrder) || 0));
    if (!Array.isArray(m.tags)) m.tags = [];
  });
  // v1.9.4 待确认队列策略边界（旧数据无字段时取默认值）
  out.enhance.pendingQueueAuto = out.enhance.pendingQueueAuto === true;
  out.enhance.pendingQueueWaitSec = clampInt(out.enhance.pendingQueueWaitSec, 5, 600, 20);
  out.enhance.pendingQueueMinIntervalSec = clampInt(out.enhance.pendingQueueMinIntervalSec, 10, 3600, 30);
  // v1.9.4 页面停更自愈边界：0=关闭；开启时 60~3600 秒；冷却 60~7200 秒
  out.enhance.resyncStuckSec = clampInt(out.enhance.resyncStuckSec, 0, 3600, 240);
  if (out.enhance.resyncStuckSec > 0 && out.enhance.resyncStuckSec < 60) out.enhance.resyncStuckSec = 60;
  out.enhance.resyncCooldownSec = clampInt(out.enhance.resyncCooldownSec, 60, 7200, 600);
  // v1.9.4 会话资产：旧存档补齐 tags / favorite / messages，保证搜索与导出可用
  out.sessions = out.sessions.map(function (s) {
    if (!s || typeof s !== 'object') return null;
    if (!Array.isArray(s.messages)) s.messages = [];
    if (!Array.isArray(s.tags)) s.tags = [];
    s.favorite = s.favorite === true;
    return s;
  }).filter(Boolean);
  return out;
}

function clampInt(v, min, max, dflt) {
  const n = Number(v);
  if (!isFinite(n)) return dflt;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

let cache = null;

function load() {
  if (cache) return cache;
  ensure(HOME);
  let raw = null;
  try {
    raw = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  } catch (e) { /* 首次运行或文件损坏 */ }
  cache = mergeDefaults(raw);
  return cache;
}

function save(db) {
  ensure(HOME);
  const data = db || cache || defaults();
  const tmp = DB_FILE + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, DB_FILE);
  try { fs.chmodSync(DB_FILE, 0o600); } catch (e) { /* ignore */ }
  cache = data;
  return data;
}

function update(fn) {
  const db = load();
  const r = fn(db);
  save(db);
  return r === undefined ? db : r;
}

function reload() {
  cache = null;
  return load();
}

let tokenCache = null;
function token() {
  if (tokenCache) return tokenCache;
  ensure(HOME);
  try {
    const t = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
    if (t.length >= 16) { tokenCache = t; return t; }
  } catch (e) { /* 首次生成 */ }
  const t = crypto.randomBytes(24).toString('hex');
  fs.writeFileSync(TOKEN_FILE, t, { mode: 0o600 });
  tokenCache = t;
  return t;
}

/** v2.0.0 令牌轮换：写新令牌（0600）并刷新本进程缓存，返回新令牌（不得记入日志/审计明文） */
function rotateToken() {
  ensure(HOME);
  const t = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(TOKEN_FILE, t + '\n', { mode: 0o600 });
  try { fs.chmodSync(TOKEN_FILE, 0o600); } catch (e) { /* ignore */ }
  tokenCache = t;
  return t;
}

function bumpUsage(field, n) {
  return update(function (db) {
    if (db.usage.day !== today()) {
      db.usage = { day: today(), messages: 0, autoAllows: 0, autoContinues: 0, autoResumes: 0 };
    }
    db.usage[field] = (db.usage[field] || 0) + (n === undefined ? 1 : n);
    return db.usage;
  });
}

function daemonInfo() {
  try {
    const info = JSON.parse(fs.readFileSync(DAEMON_FILE, 'utf8'));
    return info && info.pid ? info : null;
  } catch (e) { return null; }
}

function writeDaemonInfo(info) {
  ensure(HOME);
  try {
    fs.writeFileSync(DAEMON_FILE, JSON.stringify(info) + '\n', 'utf8');
  } catch (e) { /* ignore */ }
  return info;
}

function clearDaemonInfo(pid) {
  try {
    const cur = daemonInfo();
    if (cur && pid && cur.pid !== pid) return;
    fs.unlinkSync(DAEMON_FILE);
  } catch (e) { /* ignore */ }
}

function pidAlive(pid) {
  pid = Number(pid);
  if (!pid || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e && e.code === 'EPERM';
  }
}

module.exports = {
  HOME: HOME,
  MIGRATED_FROM_LEGACY: MIGRATED_FROM_LEGACY,
  legacyHome: legacyHome,
  DB_FILE: DB_FILE,
  ACCOUNTS_DIR: ACCOUNTS_DIR,
  AUDIT_DIR: AUDIT_DIR,
  EXPORT_DIR: EXPORT_DIR,
  TOKEN_FILE: TOKEN_FILE,
  DAEMON_FILE: DAEMON_FILE,
  LOG_DIR: LOG_DIR,
  DEFAULT_MODELS: DEFAULT_MODELS,
  ensure: ensure,
  today: today,
  load: load,
  save: save,
  update: update,
  reload: reload,
  token: token,
  rotateToken: rotateToken,
  bumpUsage: bumpUsage,
  daemonInfo: daemonInfo,
  writeDaemonInfo: writeDaemonInfo,
  clearDaemonInfo: clearDaemonInfo,
  pidAlive: pidAlive
};
