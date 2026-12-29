'use strict';

/**
 * 本地 HTTP API（默认 127.0.0.1:47832），面板通过它读写设置/账号/会话/模型/自动化等。
 * 所有接口要求 X-DD-Token 头（令牌在 ~/.dbflow/token.txt，注入页面时带给面板）。
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./store');
const security = require('./security');
const { MODES, WALLPAPER_PRESETS, ACCENT_PRESETS, normalizeAccent, normalizeWallpaper } = require('./theme');
const { normalizePowerAction } = require('./power');
const { extractZip } = require('./zip');
const { migrateDefaultAccountNames } = require('./account-identity');
const privacy = require('./privacy');
const apiV2 = require('./api-v2');
const pkg = require('../package.json');

const VERSION = pkg.version;
const MAX_UPDATE_BYTES = 300 * 1024 * 1024;

/* ============ v1.9.8 输入辅助纯函数（快捷短语分组/搜索/变量/导入导出 + 暂存排序/搜索） ============
 * 页面注入脚本不能 require Node 模块，故这些逻辑在 server.js 以纯函数实现并导出，
 * 供单测直接覆盖；面板 UI 通过本地 API 调用等价逻辑。全部为本地计算，不上传、不伪造。
 */

/** 分组名归一化：去空白、合并间隔、限长 20；空值回退「默认分组」 */
function normalizeGroup(g) {
  var s = String(g == null ? '' : g).trim().replace(/\s+/g, ' ').slice(0, 20);
  return s || '默认分组';
}

/** 快捷短语分组汇总：按首次出现顺序返回 [{ name, count }]，含「全部」以外的真实分组 */
function phraseGroups(phrases) {
  var order = [];
  var counts = {};
  (Array.isArray(phrases) ? phrases : []).forEach(function (p) {
    if (!p || typeof p !== 'object') return;
    var g = normalizeGroup(p.group);
    if (!(g in counts)) { counts[g] = 0; order.push(g); }
    counts[g]++;
  });
  return order.map(function (g) { return { name: g, count: counts[g] }; });
}

/** 快捷短语搜索：group='' 表示全部分组；q 分词 AND，命中 title / text / group */
function searchPhrases(phrases, q, group) {
  var tokens = String(q || '').trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
  var g = group ? normalizeGroup(group) : '';
  return (Array.isArray(phrases) ? phrases : []).filter(function (p) {
    if (!p || typeof p !== 'object') return false;
    if (g && normalizeGroup(p.group) !== g) return false;
    if (!tokens.length) return true;
    var hay = [p.title || '', p.text || '', normalizeGroup(p.group)].join(' ').toLowerCase();
    return tokens.every(function (t) { return hay.indexOf(t) >= 0; });
  });
}

/** 短语文本变量插值：{{date}} {{time}} {{weekday}} {{account}} {{lastResult}}（未知变量保留原样） */
function renderPhraseText(text, vars) {
  if (typeof text !== 'string') return text;
  return text.replace(/\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g, function (all, k) {
    return (vars && Object.prototype.hasOwnProperty.call(vars, k)) ? String(vars[k]) : all;
  });
}

/** v1.9.10 内置短语变量（与页面侧 pgBuildPhraseVars 保持一致）；API 调用方传入的 vars 优先覆盖 */
function builtinPhraseVars(now, accountName) {
  var d = (now instanceof Date) ? now : new Date();
  var p2 = function (n) { return n < 10 ? '0' + n : '' + n; };
  var wd = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  return {
    date: d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()),
    time: p2(d.getHours()) + ':' + p2(d.getMinutes()),
    weekday: wd[d.getDay()],
    account: accountName || '',
    lastResult: ''
  };
}

/** 暂存队列排序：newest（默认）/ oldest / conversation（按会话名再按时间倒序）
 *  同毫秒 createdAt 相等时，用原始数组下标做稳定次级比较：
 *  push 走 unshift，下标越小越晚插入，故 newest 按下标升序、oldest 按下标降序。
 */
function sortStaged(items, mode) {
  var list = Array.isArray(items) ? items : [];
  var m = mode || 'newest';
  var wrapped = list.map(function (it, i) { return { it: it, i: i }; });
  wrapped.sort(function (A, B) {
    var a = A.it || {}, b = B.it || {};
    var ta = a.createdAt || 0, tb = b.createdAt || 0;
    if (m === 'conversation') {
      var ca = String(a.conversation || ''), cb = String(b.conversation || '');
      if (ca !== cb) return ca.localeCompare(cb);
      if (ta !== tb) return tb - ta;
      return A.i - B.i;
    }
    if (m === 'oldest') {
      if (ta !== tb) return ta - tb;
      return B.i - A.i;
    }
    if (ta !== tb) return tb - ta;
    return A.i - B.i;
  });
  return wrapped.map(function (w) { return w.it; });
}

/** 暂存搜索：q 分词 AND，命中 text / conversation */
function searchStaged(items, q) {
  var tokens = String(q || '').trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
  if (!tokens.length) return Array.isArray(items) ? items.slice() : [];
  return (Array.isArray(items) ? items : []).filter(function (s) {
    if (!s || typeof s !== 'object') return false;
    var hay = [s.text || '', s.conversation || ''].join(' ').toLowerCase();
    return tokens.every(function (t) { return hay.indexOf(t) >= 0; });
  });
}

/** 短语导出格式：dbflow-phrases/v1，含 version/exportedAt/count/items（title/text/group，不含内部 id） */
function exportPhrases(phrases, nowMs) {
  var items = (Array.isArray(phrases) ? phrases : []).map(function (p) {
    return { title: String((p && p.title) || ''), text: String((p && p.text) || ''), group: normalizeGroup(p && p.group) };
  });
  return { format: 'dbflow-phrases/v1', version: 1, exportedAt: new Date(nowMs || Date.now()).toISOString(), count: items.length, items: items };
}

/** 短语导入解析：兼容 v1 载荷与裸数组；校验每项 text，去重（title+text），限长 500 条；返回归一化条目数组 */
function parsePhrasesImport(input) {
  var raw = input;
  if (typeof raw === 'string') raw = JSON.parse(raw);
  var items = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.items) ? raw.items : null);
  if (!items) throw new Error('导入格式不正确：缺少短语列表');
  var seen = Object.create(null);
  var out = [];
  for (var i = 0; i < items.length && out.length < 500; i++) {
    var p = items[i];
    if (!p || typeof p !== 'object') continue;
    var text = String(p.text == null ? '' : p.text).trim().slice(0, 500);
    if (!text) continue;
    var title = String(p.title == null ? '' : p.title).trim().slice(0, 30) || text.slice(0, 12);
    var group = normalizeGroup(p.group);
    var key = group + '\u0000' + title + '\u0000' + text;
    if (seen[key]) continue;
    seen[key] = 1;
    out.push({ title: title, text: text, group: group });
  }
  return out;
}

/* ============ v1.9.9 模型标签与主备降级纯函数 ============
 * 模型功能已有「主用 / 启停 / 备注 / 扫描 / 切换」。本版补三点：
 *   ① 多标签（逗号分隔、汇总、筛选）  ② 明确的备用顺序 backupOrder
 *   ③ 页面模型不可用时按备用链降级提示——仅依据页面扫描结果 availableNames 匹配，
 *      不调用官方 API、不伪造探测结果；匹配不到时如实说明「页面未发现该模型」。
 * 纯函数便于单测直接覆盖；面板 UI 通过本地 API 得到等价结果。
 */

/** 单个标签归一化：去首尾空白与前置 #，折叠空白，限长 12；空返回 '' */
function normalizeModelTag(t) {
  return String(t == null ? '' : t).trim().replace(/^#+/, '').replace(/\s+/g, ' ').slice(0, 12);
}

/** 标签串解析：逗号（含中文逗号）或空格分词 → 去重标签数组（最多 6 个，兼容数组入参） */
function parseModelTags(input) {
  var parts = Array.isArray(input) ? input.slice() : String(input == null ? '' : input).split(/[,，\s]+/);
  var out = [];
  var seen = Object.create(null);
  for (var i = 0; i < parts.length && out.length < 6; i++) {
    var tag = normalizeModelTag(parts[i]);
    if (tag && !seen[tag]) { seen[tag] = 1; out.push(tag); }
  }
  return out;
}

/** 标签汇总：按首次出现顺序返回 [{ name, count }]，统计所有模型 tags */
function modelTagList(models) {
  var order = [], counts = Object.create(null);
  (Array.isArray(models) ? models : []).forEach(function (m) {
    if (!m || typeof m !== 'object') return;
    (Array.isArray(m.tags) ? m.tags : parseModelTags(m.tags || '')).forEach(function (t) {
      var tag = normalizeModelTag(t);
      if (!tag) return;
      if (!(tag in counts)) { counts[tag] = 0; order.push(tag); }
      counts[tag]++;
    });
  });
  return order.map(function (t) { return { name: t, count: counts[t] }; });
}

/** 按标签筛选模型：tag='' 返回全部副本；否则命中任一标签 */
function filterModelsByTag(models, tag) {
  var t = normalizeModelTag(tag);
  var arr = Array.isArray(models) ? models.slice() : [];
  if (!t) return arr;
  return arr.filter(function (m) {
    var tags = (m && Array.isArray(m.tags)) ? m.tags : parseModelTags(m && m.tags);
    return tags.some(function (x) { return normalizeModelTag(x) === t; });
  });
}

/** 模型名归一化：去空格与常见符号、小写，用于页面模型名匹配 */
function normModelName(s) {
  return String(s == null ? '' : s).replace(/[\s·•\-_()（）.]/g, '').replace(/^v/i, '').toLowerCase();
}

/** 判断某模型是否在页面扫描到的可用列表中（归一化后相等或前缀包含；短名仅精确匹配） */
function matchAvailable(model, availableNames) {
  var want = normModelName(model && model.name);
  if (!want) return false;
  var names = Array.isArray(availableNames) ? availableNames : [];
  for (var i = 0; i < names.length; i++) {
    var have = normModelName(names[i]);
    if (!have) continue;
    if (want === have) return true;
    if (want.length >= 2 && have.length >= 2 && (have.indexOf(want) === 0 || want.indexOf(have) === 0)) return true;
  }
  return false;
}

/**
 * 主备降级决策：按「主用 → backupOrder 升序（1,2,3…）→ 其余」排成链，
 * 依据页面可用列表标记每项 available，选出第一个可用的作为 chosen。
 * 不访问官方 API、不伪造探测；availableNames 为空则所有项 available=false。
 * 返回 { chain, primaryAvailable, chosen, degraded, reason }。
 */
function fallbackDecision(models, availableNames) {
  var all = (Array.isArray(models) ? models : []).slice();
  all.sort(function (a, b) {
    if (!!a.primary !== !!b.primary) return a.primary ? -1 : 1;
    var oa = Number(a.backupOrder || 0) || 0, ob = Number(b.backupOrder || 0) || 0;
    if (!!oa !== !!ob) return oa ? -1 : 1; // 有备用序号的排在无序号之前
    if (oa !== ob) return oa - ob;
    return 0;
  });
  var chain = all.map(function (m) {
    var bo = Number(m.backupOrder || 0) || 0;
    var role = m.primary ? 'primary' : (bo ? 'backup-' + bo : 'other');
    return { id: m.id, name: String(m.name || ''), role: role, enabled: m.enabled !== false, available: !!m.enabled && matchAvailable(m, availableNames) };
  });
  var primaryItem = chain.filter(function (x) { return x.role === 'primary'; })[0] || null;
  var primaryAvailable = !!(primaryItem && primaryItem.available);
  var chosen = chain.filter(function (x) { return x.available; })[0] || null;
  var degraded = !!(chosen && primaryItem && !primaryAvailable);
  var reason;
  if (!all.length) reason = '清单为空，请先添加模型';
  else if (!availableNames || !availableNames.length) reason = '页面未扫描到模型，无法判断可用性（可先在面板点「从页面读取模型」）';
  else if (primaryAvailable) reason = '主用模型在页面可用';
  else if (chosen) {
    // v1.9.10：只有落到显式备用序号上才说「按备用顺序降级」；未设备用时如实说明
    var viaBackup = /^backup-/.test(String(chosen.role || ''));
    reason = viaBackup
      ? '主用模型当前不可用，已按备用顺序降级到「' + chosen.name + '」'
      : '主用模型当前不可用，且未设置备用顺序，暂用页面可用的「' + chosen.name + '」';
  }
  else reason = '页面可用列表中未匹配到清单里的任何模型，请从页面读取后校准名称';
  return { chain: chain, primaryAvailable: primaryAvailable, chosen: chosen, degraded: degraded, reason: reason };
}

/* ============ 在线更新检查 ============
 * 从发布页的 version.json 拉取最新版本信息。
 * 可用 DD_UPDATE_URL 环境变量覆盖（便于测试 / 自建发布源）。
 * 默认地址以编码保存，避免在公开仓库或页面中出现旧称文字。
 * 失败一律回退为「已是最新」，绝不阻断面板其它功能。
 */
const UPDATE_MANIFEST_URL = process.env.DD_UPDATE_URL ||
  Buffer.from('aHR0cHM6Ly9kb3ViYW8tZGFkZHktcmVsZWFzZS5hcHAud29ya2J1ZGR5Lmhvc3QvdmVyc2lvbi5qc29uP3NoYXJlY29kZT1FVUVKUFpQU1RO', 'base64').toString('utf8');

/** 更新包下载地址：仅 https；回环 http 仅用于本地测试源 */
function isLoopbackUpdateUrl(u) {
  return /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\//i.test(String(u || ''));
}
function isSafeUpdateUrl(u) {
  const s = String(u || '').trim();
  return /^https:\/\//i.test(s) || isLoopbackUpdateUrl(s);
}

/** 读取更新清单（8 秒超时 / 256KB 上限）；失败抛出异常由调用方决定回退 */
async function fetchUpdateManifest() {
  const ctl = new AbortController();
  const timer = setTimeout(function () { ctl.abort(); }, 8000);
  let res;
  try {
    res = await fetch(UPDATE_MANIFEST_URL, {
      signal: ctl.signal,
      headers: { 'Accept': 'application/json', 'Cache-Control': 'no-cache' }
    });
  } finally { clearTimeout(timer); }
  if (!res || !res.ok) throw new Error('HTTP ' + (res && res.status));
  const bodyText = await res.text();
  if (bodyText.length > 256 * 1024) throw new Error('更新清单过大');
  const info = JSON.parse(bodyText);
  const latest = String(info.version || info.latest || VERSION).replace(/^v/i, '');
  let downloadUrl = String(info.downloadUrl || '').trim();
  if (downloadUrl && !isSafeUpdateUrl(downloadUrl)) downloadUrl = '';
  return {
    latest: latest,
    note: info.note || info.notes || '',
    downloadUrl: downloadUrl,
    sha256: String(info.sha256 || '').trim().toLowerCase(),
    size: Number(info.size) || 0
  };
}

function readJsonFile(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fallback; }
}

/** 比较语义化版本：a>b 返回 1，a<b 返回 -1，相等返回 0 */
function compareVersions(a, b) {
  var pa = String(a || '').replace(/^v/i, '').split(/[.+-]/);
  var pb = String(b || '').replace(/^v/i, '').split(/[.+-]/);
  var n = Math.max(pa.length, pb.length);
  for (var i = 0; i < n; i++) {
    var x = parseInt(pa[i], 10) || 0;
    var y = parseInt(pb[i], 10) || 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  return 0;
}

function readBody(req) {
  return new Promise(function (resolve, reject) {
    let size = 0;
    const chunks = [];
    req.on('data', function (c) {
      size += c.length;
      if (size > 2 * 1024 * 1024) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', function () {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (e) { reject(new Error('JSON 解析失败')); }
    });
    req.on('error', reject);
  });
}

/** 常量时间比较令牌（先哈希到等长摘要，避免长度与逐字节时序泄露） */
function tokenEquals(a, b) {
  const ha = crypto.createHash('sha256').update(String(a || ''), 'utf8').digest();
  const hb = crypto.createHash('sha256').update(String(b || ''), 'utf8').digest();
  return crypto.timingSafeEqual(ha, hb);
}

/** 只对豆包页面 / 本地调试页面回显 CORS，避免任意网站探测或调用本机接口 */
function isAllowedOrigin(origin) {
  if (!origin) return false;
  if (/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(origin)) return true;
  if (/^https?:\/\/([a-z0-9-]+\.)*doubao\.com$/i.test(origin)) return true;
  if (/^doubao:\/\/[A-Za-z0-9._-]+$/i.test(origin)) return true;
  return false;
}

/** 一次性定时必须是合法且晚于当前时间的本地时间（YYYY-MM-DDTHH:MM） */
function isFutureLocalDateTime(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(v || ''));
  if (!m) return false;
  const y = Number(m[1]); const mo = Number(m[2]); const d = Number(m[3]);
  const hh = Number(m[4]); const mm = Number(m[5]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || hh > 23 || mm > 59) return false;
  const dt = new Date(y, mo - 1, d, hh, mm, 0, 0);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d || dt.getHours() !== hh || dt.getMinutes() !== mm) return false;
  return dt.getTime() > Date.now();
}

function accountSummary(a) {
  return {
    id: a.id, name: a.name, note: a.note || '', uid: a.uid || '',
    createdAt: a.createdAt, updatedAt: a.updatedAt || a.createdAt || '', autoSnapshotAt: a.autoSnapshotAt || '',
    active: !!a.active, cookieCount: (a.cookies || []).length
  };
}

/* ============ v1.9.4 会话资产：搜索 / 标签 / 收藏 / Markdown 导出 ============ */

const SESSION_TAGS_MAX = 12;
const SESSION_TAG_LEN = 20;

/** 标签归一化：去空白/首尾 #、去重（不区分大小写）、限长限量 */
function normalizeSessionTags(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = {};
  for (const raw of list) {
    const t = String(raw == null ? '' : raw).replace(/^#+/, '').replace(/\s+/g, ' ').trim().slice(0, SESSION_TAG_LEN);
    if (!t) continue;
    const k = t.toLowerCase();
    if (seen[k]) continue;
    seen[k] = true;
    out.push(t);
    if (out.length >= SESSION_TAGS_MAX) break;
  }
  return out;
}

function sessionSummary(s) {
  return {
    id: s.id, title: s.title, account: s.account || '', updatedAt: s.updatedAt || 0,
    count: (s.messages || []).length,
    tags: Array.isArray(s.tags) ? s.tags : [],
    favorite: s.favorite === true
  };
}

function allSessionTags(list) {
  const out = [];
  const seen = {};
  (list || []).forEach(function (s) {
    (Array.isArray(s.tags) ? s.tags : []).forEach(function (t) {
      const k = String(t).toLowerCase();
      if (!seen[k]) { seen[k] = true; out.push(t); }
    });
  });
  return out;
}

/** 搜索条件：q 按空白拆成多个关键词，需全部命中（标题 / 标签 / 账号 / 消息正文，不区分大小写） */
function sessionQueryNeedles(q) {
  return String(q == null ? '' : q).toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
}

function sessionMatches(s, q, tag, favOnly) {
  if (favOnly && s.favorite !== true) return false;
  if (tag) {
    const tl = String(tag).toLowerCase();
    if (!(Array.isArray(s.tags) ? s.tags : []).some(function (t) { return String(t).toLowerCase() === tl; })) return false;
  }
  const needles = sessionQueryNeedles(q);
  if (!needles.length) return true;
  const msgs = Array.isArray(s.messages) ? s.messages : [];
  const hay = [s.title || '', (Array.isArray(s.tags) ? s.tags : []).join(' '), s.account || '']
    .concat(msgs.map(function (m) { return String(m && m.text != null ? m.text : ''); }))
    .join('\n').toLowerCase();
  return needles.every(function (n) { return hay.indexOf(n) !== -1; });
}

/** 命中消息数（每条消息需包含全部关键词） */
function sessionMatchCount(s, q) {
  const needles = sessionQueryNeedles(q);
  if (!needles.length) return 0;
  const msgs = Array.isArray(s.messages) ? s.messages : [];
  let n = 0;
  for (const m of msgs) {
    const t = String(m && m.text != null ? m.text : '').toLowerCase();
    if (needles.every(function (x) { return t.indexOf(x) !== -1; })) n++;
  }
  return n;
}

/** 正文命中片段（优先展示消息里的命中上下文；标题/标签命中返回标签提示或空） */
function sessionSnippet(s, q) {
  const needles = sessionQueryNeedles(q);
  if (!needles.length) return '';
  const first = needles[0];
  const msgs = Array.isArray(s.messages) ? s.messages : [];
  for (const m of msgs) {
    const text = String(m && m.text != null ? m.text : '');
    const idx = text.toLowerCase().indexOf(first);
    if (idx === -1) continue;
    const start = Math.max(0, idx - 24);
    const end = Math.min(text.length, idx + first.length + 48);
    return (start > 0 ? '…' : '') + text.slice(start, end).replace(/\s+/g, ' ') + (end < text.length ? '…' : '');
  }
  const tags = Array.isArray(s.tags) ? s.tags : [];
  const hitTag = tags.find(function (t) { return String(t).toLowerCase().indexOf(first) !== -1; });
  if (hitTag) return '#' + hitTag;
  if (String(s.title || '').toLowerCase().indexOf(first) !== -1) return '';
  return '';
}

function sessionRoleLabel(role) {
  if (role === 'assistant') return '助手';
  if (role === 'user') return '我';
  return String(role || '消息');
}

/** 单个会话 → Markdown（level=1 标题；批量导出用 level=2） */
function sessionMarkdown(s, now, level) {
  const h = '#'.repeat(level || 1);
  const lines = [];
  lines.push(h + ' ' + String(s.title || '未命名会话'));
  lines.push('');
  lines.push('- 导出时间：' + (now || new Date()).toISOString());
  if (s.updatedAt) lines.push('- 保存时间：' + new Date(s.updatedAt).toISOString());
  if (s.account) lines.push('- 账号：' + s.account);
  if (Array.isArray(s.tags) && s.tags.length) lines.push('- 标签：' + s.tags.join('、'));
  lines.push('- 收藏：' + (s.favorite ? '是' : '否'));
  lines.push('- 消息数：' + ((s.messages || []).length));
  lines.push('');
  const msgs = Array.isArray(s.messages) ? s.messages : [];
  if (!msgs.length) {
    lines.push('> 该会话暂无保存的消息正文（仅同步了标题）。');
    lines.push('');
  }
  msgs.forEach(function (m, i) {
    lines.push('### ' + (i + 1) + '. ' + sessionRoleLabel(m && m.role));
    lines.push('');
    lines.push(String(m && m.text != null ? m.text : ''));
    lines.push('');
  });
  return lines.join('\n');
}

function safeFilePart(s) {
  return String(s || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 40) || 'session';
}

/** 批量导出：按给定顺序拼接多个会话，附条件说明 */
function sessionsBundleMarkdown(list, cond, now) {
  now = now || new Date();
  const lines = [];
  lines.push('# 豆Flow 会话导出');
  lines.push('');
  lines.push('- 导出时间：' + now.toISOString());
  lines.push('- 会话数：' + list.length);
  const c = [];
  if (cond && cond.q) c.push('关键词「' + cond.q + '」');
  if (cond && cond.tag) c.push('标签「' + cond.tag + '」');
  if (cond && cond.favorite) c.push('仅收藏');
  if (c.length) lines.push('- 筛选条件：' + c.join(' / '));
  lines.push('');
  if (!list.length) {
    lines.push('> 没有符合条件的会话。');
    lines.push('');
    return lines.join('\n');
  }
  list.forEach(function (s, i) {
    lines.push('---');
    lines.push('');
    lines.push('<!-- session ' + (i + 1) + ' / ' + list.length + ' -->');
    lines.push('');
    lines.push(sessionMarkdown(s, now, 2));
  });
  return lines.join('\n');
}

class ApiServer {
  constructor(opts) {
    opts = opts || {};
    this.daemon = opts.daemon;
    this.port = Number(opts.port || store.load().config.apiPort || 47832);
    this.host = opts.host || '127.0.0.1';
    this.logger = opts.logger || function () {};
    this.server = null;
    // v2.1.0 API v2：限流、SSE 订阅与只读回环 Webhook 统计
    this.rateLimiter = new apiV2.RateLimiter(opts.rateLimit || store.load().config.apiV2.rateLimit);
    this.sseClients = new Set();
    this.sseTimer = null;
    this.sseSeq = 0;
    this.requestSeq = 0;
    this.webhookStats = { sent: 0, failed: 0, lastStatus: 0, lastAt: 0, lastFailLogAt: 0 };
    // v2.5.0：账号快照与审计尾部按 stat 指纹缓存，避免面板每 5 秒 /api/state 重复解析 MB 级 JSON
    this._accountsCache = null;
    this._auditTailCache = new Map();
  }

  state() {
    const db = store.load();
    const accounts = this.listAccounts();
    return {
      version: VERSION,
      config: db.config,
      enhance: db.enhance,
      resume: db.resume,
      // v1.9.7 通知配置（总开关 / 桌面通知 / 免打扰时段 / 事件开关）
      notify: db.notify || {},
      notifications: this.daemon && typeof this.daemon.notifyStatus === 'function'
        ? this.daemon.notifyStatus()
        : { unread: 0, items: [], quietActive: false, quietEnabled: false },
      theme: db.theme,
      themeMeta: { modes: MODES, presets: WALLPAPER_PRESETS, accents: ACCENT_PRESETS },
      phrases: db.phrases,
      staged: db.staged,
      accounts: accounts.map(accountSummary),
      models: db.models,
      sessions: db.sessions.map(sessionSummary),
      sessionTags: allSessionTags(db.sessions),
      automations: db.automations,
      runtime: {
        runningTasks: (this.daemon && this.daemon.engine) ? this.daemon.engine.running.size : 0,
        pageRunning: !!(this.daemon && this.daemon.pageRunning),
        // v1.9：真实任务数量（引擎 + 页面运行 + 侧边栏待确认），供面板准确显示
        pageRunningCount: (this.daemon && this.daemon.pageRunningCount) || 0,
        pendingConfirmCount: (this.daemon && this.daemon.pendingConfirmCount) || 0,
        totalTasks: ((this.daemon && this.daemon.engine) ? this.daemon.engine.running.size : 0) +
          ((this.daemon && this.daemon.pageRunningCount) || 0) + ((this.daemon && this.daemon.pendingConfirmCount) || 0)
      },
      power: Object.assign({}, db.power, this.daemon ? this.daemon.powerStatus() : { prevented: false }),
      // v1.9.4 多会话待确认队列：守护进程每轮从各页面汇总（只读快照，不含会话正文）
      pendingQueue: {
        items: (this.daemon && Array.isArray(this.daemon.pendingQueue)) ? this.daemon.pendingQueue : [],
        updatedAt: (this.daemon && this.daemon.pendingQueueAt) || 0
      },
      // v1.9.5 账号登录态健康：守护进程最近一次页面探测结果（只读快照，不含 cookie / 令牌）
      accountHealth: (this.daemon && this.daemon.accountHealth)
        ? this.daemon.accountHealth
        : { status: 'unknown', reason: '', evidence: '', uid: '', at: 0, since: 0, lastOkAt: 0, lastExpiredAt: 0, lastRestoredAt: 0 },
      doubao: this.daemon && this.daemon.doubaoStatus
        ? this.daemon.doubaoStatus()
        : { autoRestart: !!(db.config && db.config.autoRestartDoubao), running: null },
      manualPending: this.daemon && this.daemon.uacStatus
        ? (function (u) { return { uac: !!u.pending, since: u.since || 0, lastError: u.lastError || '' }; })(this.daemon.uacStatus())
        : { uac: false, since: 0, lastError: '' },
      uac: this.daemon && this.daemon.uacStatus ? this.daemon.uacStatus() : null,
      usage: db.usage,
      audit: this.auditSummary(),
      pages: this.daemon ? this.daemon.snapshot() : [],
      about: {
        version: VERSION, home: store.HOME, auditDir: store.AUDIT_DIR,
        node: process.version, platform: process.platform,
        update: this.updateStatus()
      },
      // v2.1.0 本地 API v2 元信息（不含令牌与敏感正文）
      apiV2: {
        level: 'v2',
        openapi: '/api/v2/openapi.json',
        stream: '/api/v2/stream',
        rateLimit: {
          windowMs: this.rateLimiter.windowMs,
          max: this.rateLimiter.max
        },
        webhook: {
          enabled: !!db.config.apiV2.webhook.enabled,
          url: db.config.apiV2.webhook.url,
          events: db.config.apiV2.webhook.events.slice(),
          ...this.webhookStats
        },
        sseClients: this.sseClients.size
      }
    };
  }

  listAccounts() {
    const accounts = this.loadAccounts();
    // v1.10.16：历史「账号 N」默认名一次性补全为可辨识名称并回填 uid；用户自定义名绝不覆盖
    const changed = migrateDefaultAccountNames(accounts);
    if (changed.length) {
      const ids = new Set(changed.map(function (c) { return c.id; }));
      for (const a of accounts) if (ids.has(a.id)) this.writeAccount(a);
      if (this.logger) this.logger('[账号] 已补全 ' + changed.length + ' 条默认账号名称与用户 ID');
    }
    return accounts;
  }

  handle(req, res) {
    const url = new URL(req.url, 'http://127.0.0.1');
    const p = url.pathname;
    const self = this;

    const origin = req.headers.origin;
    if (isAllowedOrigin(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-DD-Token');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');

    if (req.method === 'OPTIONS') { res.statusCode = 204; res.end(); return; }

    // v2.1.0 统一错误信封：保留旧 error 字符串，附稳定 code 与 requestId
    const reqId = 'r' + (++self.requestSeq).toString(36) + '-' + Date.now().toString(36);
    res.setHeader('X-DBFlow-Request-Id', reqId);
    const STATUS_CODES = {
      400: 'BAD_REQUEST', 401: 'UNAUTHORIZED', 403: 'FORBIDDEN', 404: 'NOT_FOUND',
      405: 'METHOD_NOT_ALLOWED', 413: 'PAYLOAD_TOO_LARGE', 429: 'RATE_LIMITED', 500: 'INTERNAL_ERROR'
    };
    const send = function (code, obj, headers) {
      if (headers) for (const k of Object.keys(headers)) res.setHeader(k, headers[k]);
      let body = obj;
      if (code >= 400 && obj && typeof obj === 'object') {
        body = Object.assign({ code: STATUS_CODES[code] || 'ERROR', requestId: reqId }, obj);
      }
      res.statusCode = code;
      res.end(JSON.stringify(body));
    };

    if (p === '/api/health') {
      return send(200, {
        ok: true,
        app: 'dbflow',
        product: 'DBFlow',
        name: '豆Flow',
        version: VERSION
      });
    }

    if (!tokenEquals(req.headers['x-dd-token'], store.token())) {
      return send(401, apiV2.apiError('UNAUTHORIZED', undefined, undefined, reqId).body);
    }

    // v2.1.0 SSE 事件流（鉴权走 X-DD-Token 头，避免令牌进入 URL 与日志）
    if (p === '/api/v2/stream' && req.method === 'GET') {
      return self.handleStream(req, res);
    }
    if (p === '/api/v2/openapi.json' && req.method === 'GET') {
      return send(200, apiV2.openapiSpec(VERSION));
    }

    // 供 stop 命令 / 绿色版启动器优雅退出守护进程（豆包客户端保持运行）
    if (p === '/api/shutdown' && req.method === 'POST') {
      send(200, { ok: true, stopping: true });
      setTimeout(function () {
        Promise.resolve()
          .then(function () { if (self.daemon) return self.daemon.stopGraceful ? self.daemon.stopGraceful() : self.daemon.stop(); })
          .catch(function () { /* ignore */ })
          .finally(function () { process.exit(0); });
      }, 30);
      return;
    }

    // v2.1.0 写接口限流（滑动窗口，按回环来源计数；/api/health 与 /api/shutdown 豁免）
    if (req.method === 'POST') {
      const cfgLimit = apiV2.normalizeRateLimit(store.load().config.apiV2 && store.load().config.apiV2.rateLimit);
      if (cfgLimit.windowMs !== self.rateLimiter.windowMs || cfgLimit.max !== self.rateLimiter.max) {
        self.rateLimiter.windowMs = cfgLimit.windowMs;
        self.rateLimiter.max = cfgLimit.max;
      }
      const rl = self.rateLimiter.check(req.socket && req.socket.remoteAddress || 'loopback');
      if (!rl.allowed) {
        return send(429, apiV2.apiError('RATE_LIMITED', undefined, { retryAfterMs: rl.retryAfterMs, limit: rl.limit }, reqId).body,
          { 'Retry-After': String(Math.ceil(rl.retryAfterMs / 1000)) });
      }
    }

    const run = async function () {
      try {
        if (req.method === 'GET' && p === '/api/state') {
          return send(200, self.state());
        }
        // v1.9.10 只读查询当前配置（POST 仍用于更新）
        if (req.method === 'GET' && p === '/api/config') {
          return send(200, self.state().config);
        }
        if (req.method === 'GET' && p === '/api/audit') {
          return send(200, self.readAudit(url.searchParams.get('limit'), url.searchParams.get('type')));
        }
        if (req.method === 'GET' && p === '/api/calibrate') {
          return send(200, await self.onCalibrate());
        }
        if (req.method === 'GET' && p === '/api/privacy/inventory') {
          return send(200, privacy.inventory(store.HOME, VERSION));
        }
        if (req.method === 'GET' && p === '/api/privacy/download') {
          await self.onPrivacyDownload(url.searchParams.get('file'), res);
          return;
        }
        // 未知路径先返回 404，已注册路径的方法不匹配才返回 405
        if (!apiV2.ROUTES.some(function (r) { return r.path === p; })) {
          return send(404, apiV2.apiError('NOT_FOUND', '接口不存在: ' + p, undefined, reqId).body);
        }
        if (req.method !== 'POST') return send(405, apiV2.apiError('METHOD_NOT_ALLOWED', undefined, undefined, reqId).body);
        const body = await readBody(req);

        if (p === '/api/config') return send(200, self.onConfig(body));
        if (p === '/api/enhance') return send(200, self.onEnhance(body));
        if (p === '/api/notify') return send(200, await self.onNotify(body));
        if (p === '/api/theme') return send(200, await self.onTheme(body));
        if (p === '/api/phrases') return send(200, self.onPhrases(body));
        if (p === '/api/phrases/render') {
          // v1.9.10：未传 vars 时自动注入内置变量（date/time/weekday/account/lastResult），与页面「插入」行为一致
          var activeAcc = null;
          try { activeAcc = self.loadAccounts().find(function (a) { return a && a.active; }) || null; } catch (e) { /* ignore */ }
          var pvars = Object.assign(builtinPhraseVars(new Date(), activeAcc ? (activeAcc.name || '') : ''), body.vars || {});
          return send(200, { text: renderPhraseText(body.text, pvars), vars: pvars });
        }
        if (p === '/api/phrases/export') return send(200, exportPhrases(store.load().phrases, Date.now()));
        if (p === '/api/staged') return send(200, self.onStaged(body));
        if (p === '/api/accounts') return send(200, await self.onAccounts(body));
        if (p === '/api/accounts/export') return send(200, self.onAccountsExport(body));
        if (p === '/api/accounts/import') return send(200, self.onAccountsImport(body));
        if (p === '/api/sessions') return send(200, await self.onSessions(body));
        if (p === '/api/models') return send(200, await self.onModels(body));
        if (p === '/api/automations') return send(200, await self.onAutomations(body));
        if (p === '/api/power') {
          if (typeof body.scheduleAt === 'string' && body.scheduleAt.trim() && !isFutureLocalDateTime(body.scheduleAt.trim())) {
            return send(400, { error: '一次性定时必须晚于当前时间（格式 YYYY-MM-DDTHH:MM）' });
          }
          return send(200, self.onPower(body));
        }
        if (p === '/api/doubao') return send(200, await self.onDoubao(body));
        if (p === '/api/privacy/export') return send(200, self.onPrivacyExport(body));
        if (p === '/api/privacy/clear') return send(200, self.onPrivacyClear(body));
        if (p === '/api/privacy/rotate-token') return send(200, await self.onPrivacyRotateToken());
        if (p === '/api/privacy/rotate-audit') return send(200, self.onPrivacyRotateAudit(body));
        if (p === '/api/about') return send(200, await self.onAbout(body));
        if (p === '/api/uac') return send(200, await self.onUac(body));
        if (p === '/api/update') return send(200, await self.onUpdate(body));
        if (p === '/api/events') {
          const n = self.daemon ? await self.daemon.engine.emitEvent(String(body.name || '')) : 0;
          return send(200, { triggered: n });
        }
        return send(404, apiV2.apiError('NOT_FOUND', '接口不存在: ' + p, undefined, reqId).body);
      } catch (e) {
        const big = /请求体过大/.test(String(e && e.message));
        send(big ? 413 : 400, apiV2.apiError(big ? 'PAYLOAD_TOO_LARGE' : 'BAD_REQUEST', e.message || String(e), undefined, reqId).body);
      }
    };
    run();
  }

  /** v2.1.0 SSE：hello + 状态摘要变化推送 + 15 秒心跳；最多 4 个订阅，关闭即清理 */
  handleStream(req, res) {
    if (this.sseClients.size >= 4) {
      res.statusCode = 429;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify(apiV2.apiError('RATE_LIMITED', 'SSE 订阅已达上限（4）', { limit: 4 }).body));
      return;
    }
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (res.flushHeaders) res.flushHeaders();
    const client = { res: res, lastSig: '', lastBeat: Date.now() };
    this.sseClients.add(client);
    const sendFrame = (event, data) => {
      try { res.write(apiV2.sseFrame(event, data, ++this.sseSeq)); } catch (e) { this.sseClients.delete(client); }
    };
    sendFrame('hello', { api: 'v2', version: VERSION, at: new Date().toISOString(), events: ['snapshot', 'heartbeat'] });
    req.on('close', () => {
      this.sseClients.delete(client);
      if (!this.sseClients.size && this.sseTimer) { clearInterval(this.sseTimer); this.sseTimer = null; }
    });
    if (this.sseTimer) return;
    this.sseTimer = setInterval(() => {
      if (!this.sseClients.size) { clearInterval(this.sseTimer); this.sseTimer = null; return; }
      let sig = '', snap = null;
      try {
        const st = this.state();
        snap = {
          version: st.version, runtime: st.runtime, audit: st.audit,
          unread: st.notifications && st.notifications.unread,
          pendingQueue: st.pendingQueue && st.pendingQueue.items.length,
          accountHealth: st.accountHealth && st.accountHealth.status,
          doubao: st.doubao, sseClients: this.sseClients.size
        };
        sig = JSON.stringify(snap);
      } catch (e) { return; }
      const now = Date.now();
      for (const c of Array.from(this.sseClients)) {
        if (c.lastSig !== sig) {
          try { c.res.write(apiV2.sseFrame('snapshot', snap, ++this.sseSeq)); c.lastSig = sig; c.lastBeat = now; }
          catch (e) { this.sseClients.delete(c); }
        } else if (now - c.lastBeat >= 15000) {
          try { c.res.write(': heartbeat ' + now + '\n\n'); c.lastBeat = now; }
          catch (e) { this.sseClients.delete(c); }
        }
      }
    }, 2000);
    if (this.sseTimer.unref) this.sseTimer.unref();
  }

  /** v2.1.0 只读回环 Webhook：仅在显式启用且 URL 为 127.0.0.1/localhost/[::1] 时投递，失败静默 */
  emitWebhook(event, data) {
    const cfg = store.load().config.apiV2 && store.load().config.apiV2.webhook;
    if (!cfg || !cfg.enabled || !apiV2.isLoopbackHttpUrl(cfg.url) || cfg.events.indexOf(event) < 0) {
      return Promise.resolve({ sent: false, reason: 'disabled' });
    }
    const payload = Buffer.from(JSON.stringify(apiV2.webhookPayload(event, data, VERSION)), 'utf8');
    let u;
    try { u = new URL(cfg.url); } catch (e) { return Promise.resolve({ sent: false, reason: 'bad-url' }); }
    return new Promise((resolve) => {
      let done = false;
      const finish = (r) => {
        if (done) return;
        done = true;
        if (!r.ok) {
          this.webhookStats.failed++;
          const now = Date.now();
          if (now - this.webhookStats.lastFailLogAt > 60000) {
            this.webhookStats.lastFailLogAt = now;
            this.logger('[API v2] 回环 Webhook 投递失败：' + r.reason);
          }
        } else {
          this.webhookStats.sent++;
          this.webhookStats.lastStatus = r.status;
          this.webhookStats.lastAt = Date.now();
        }
        resolve(r);
      };
      try {
        const req = http.request({
          hostname: u.hostname === '[::1]' ? '::1' : u.hostname,
          port: u.port || 80,
          path: (u.pathname || '/') + u.search,
          method: 'POST',
          timeout: 1500,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Length': String(payload.length),
            'X-DBFlow-Event': String(event || '').slice(0, 80),
            'X-DBFlow-Schema': 'dbflow-webhook/v1'
          }
        }, (resp) => {
          resp.resume();
          finish({ ok: resp.statusCode >= 200 && resp.statusCode < 300, status: resp.statusCode || 0 });
        });
        req.on('timeout', () => { req.destroy(); finish({ ok: false, reason: 'timeout' }); });
        req.on('error', (e) => finish({ ok: false, reason: e.message || String(e) }));
        req.end(payload);
      } catch (e) { finish({ ok: false, reason: e.message || String(e) }); }
    });
  }

  /** 优雅关闭 SSE 连接（守护停止时避免悬挂定时器） */
  closeStreams() {
    for (const c of Array.from(this.sseClients)) {
      this.sseClients.delete(c);
      try { c.res.end(); } catch (e) { /* ignore */ }
    }
    if (this.sseTimer) { clearInterval(this.sseTimer); this.sseTimer = null; }
  }

  onConfig(body) {
    const prevLang = store.load().config.lang;
    const result = store.update(function (db) {
      if (body.lang === 'zh' || body.lang === 'en') db.config.lang = body.lang;
      if (typeof body.diagnostics === 'boolean') db.config.diagnostics = body.diagnostics;
      if (typeof body.autoRestartDoubao === 'boolean') db.config.autoRestartDoubao = body.autoRestartDoubao;
      // v2.1.0 API v2：限流阈值与仅回环 Webhook 配置（非回环地址一律拒绝启用）
      if (body.apiV2 && typeof body.apiV2 === 'object') {
        const a = body.apiV2;
        const cur = db.config.apiV2 || { rateLimit: { windowMs: 60000, max: 240 }, webhook: { enabled: false, url: '', events: [] } };
        if (a.rateLimit && typeof a.rateLimit === 'object') {
          cur.rateLimit = apiV2.normalizeRateLimit(Object.assign({}, cur.rateLimit, a.rateLimit));
        }
        if (a.webhook && typeof a.webhook === 'object') {
          const merged = Object.assign({}, cur.webhook, a.webhook);
          merged.enabled = typeof a.webhook.enabled === 'boolean' ? a.webhook.enabled : !!cur.webhook.enabled;
          const wc = apiV2.normalizeWebhookConfig(merged);
          if (wc.enabled && !wc.validUrl) {
            throw new Error('回环 Webhook 仅允许启用 http://127.0.0.1、http://localhost 或 http://[::1]');
          }
          cur.webhook = wc;
        }
        db.config.apiV2 = cur;
      }
      return db.config;
    });
    // v2.3.0：语言变更即时推送到已注入页面，避免等 5 秒轮询才刷新双语标签
    if ((body.lang === 'zh' || body.lang === 'en') && prevLang !== body.lang && this.daemon && this.daemon.primaryConn && this.daemon.primaryConn()) {
      Promise.resolve(this.daemon.pageEval('window.__DBFLOW__ && window.__DBFLOW__.refresh && window.__DBFLOW__.refresh()')).catch(function () { /* ignore */ });
    }
    return result;
  }

  /** 豆包状态检查 / 自动开启开关 / v1.9.1 自愈链路自检 */
  async onDoubao(body) {
    body = body || {};
    if (typeof body.autoRestart === 'boolean') {
      store.update(function (db) { db.config.autoRestartDoubao = body.autoRestart; });
    }
    // v1.9.1：自愈链路健康自检（只读演练，不真杀豆包/不影响运行任务）
    if (body.action === 'selftest') {
      if (this.daemon && this.daemon.guardSelfTest) {
        const r = await this.daemon.guardSelfTest();
        return Object.assign({ ok: true }, r);
      }
      return { ok: false, error: '守护进程未连接' };
    }
    if (this.daemon && this.daemon.checkDoubaoStatus) {
      if (body.action === 'check' || typeof body.autoRestart === 'boolean') {
        await this.daemon.checkDoubaoStatus(body.action === 'check');
      }
    }
    const st = this.daemon && this.daemon.doubaoStatus ? this.daemon.doubaoStatus() : {};
    return Object.assign({ ok: true, autoRestart: !!store.load().config.autoRestartDoubao }, st);
  }

  onEnhance(body) {
    return store.update(function (db) {
      const patch = body.patch && typeof body.patch === 'object' ? body.patch : body;
      ['autoContinue', 'autoResume', 'crossChatPatrol', 'sessionFork', 'stagedPrompt', 'quickPhrases', 'autoCopyOnSwitch', 'pendingQueueAuto'].forEach(function (k) {
        if (typeof patch[k] === 'boolean') db.enhance[k] = patch[k];
      });
      // v1.9.4 待确认队列自动切换的等待秒数与最短切换间隔（边界：5~600 / 10~3600）
      const isNumPatch = function (v) {
        return v !== undefined && v !== null && typeof v !== 'boolean' && !(typeof v === 'string' && v.trim() === '') && Number.isFinite(Number(v));
      };
      if (isNumPatch(patch.pendingQueueWaitSec)) {
        db.enhance.pendingQueueWaitSec = Math.min(600, Math.max(5, Math.floor(Number(patch.pendingQueueWaitSec))));
      }
      if (isNumPatch(patch.pendingQueueMinIntervalSec)) {
        db.enhance.pendingQueueMinIntervalSec = Math.min(3600, Math.max(10, Math.floor(Number(patch.pendingQueueMinIntervalSec))));
      }
      // v1.9.4 页面停更自愈：0=关闭；开启时 60~3600 秒
      if (isNumPatch(patch.resyncStuckSec)) {
        const rs = Math.min(3600, Math.max(0, Math.floor(Number(patch.resyncStuckSec))));
        db.enhance.resyncStuckSec = rs > 0 && rs < 60 ? 60 : rs;
      }
      if (isNumPatch(patch.resyncCooldownSec)) {
        db.enhance.resyncCooldownSec = Math.min(7200, Math.max(60, Math.floor(Number(patch.resyncCooldownSec))));
      }
      // v1.8.3 追问参数与开关同走 /api/enhance，避免新增未鉴权端点
      if (typeof patch.resumePhrase === 'string') {
        const phrase = patch.resumePhrase.trim().slice(0, 200);
        if (phrase) db.resume.phrase = phrase;
      }
      if (patch.resumeMax !== undefined && Number.isFinite(Number(patch.resumeMax))) {
        db.resume.maxPerTask = Math.min(10, Math.max(1, Math.floor(Number(patch.resumeMax))));
      }
      if (patch.resumeIdle !== undefined && Number.isFinite(Number(patch.resumeIdle))) {
        db.resume.idleSec = Math.min(60, Math.max(2, Math.floor(Number(patch.resumeIdle))));
      }
      if (typeof patch.resumeSkipWords === 'string') {
        db.resume.skipWords = patch.resumeSkipWords.trim().slice(0, 500);
      }
      return db.enhance;
    });
  }

  /**
   * v1.9.7 通知与免打扰时段：
   *   action=config：更新总开关 / 桌面通知 / 免打扰时段开关与起止时间（HH:MM）/ 事件开关
   *   action=test：发一条测试通知（走统一通知中心，受总开关与免打扰时段控制）
   *   action=read：标记已读（传 id 仅标该条，否则全部已读）；action=clear：清空通知列表
   *   action=status：只读查询（未读数 / 最近通知 / 当前是否处于免打扰时段）
   */
  async onNotify(body) {
    body = body || {};
    const act = String(body.action || 'config');
    const hmRe = /^([01]\d|2[0-3]):[0-5]\d$/;
    if (act === 'config' || act === 'update') {
      const cfg = store.update(function (db) {
        const p = body.patch && typeof body.patch === 'object' ? body.patch : body;
        if (!db.notify || typeof db.notify !== 'object') db.notify = {};
        if (!db.notify.events || typeof db.notify.events !== 'object') db.notify.events = {};
        if (typeof p.enabled === 'boolean') db.notify.enabled = p.enabled;
        if (typeof p.desktop === 'boolean') db.notify.desktop = p.desktop;
        if (typeof p.quietEnabled === 'boolean') db.notify.quietEnabled = p.quietEnabled;
        if (typeof p.quietStart === 'string') {
          const v = p.quietStart.trim();
          if (!hmRe.test(v)) throw new Error('免打扰开始时间格式应为 HH:MM（00:00~23:59）');
          db.notify.quietStart = v;
        }
        if (typeof p.quietEnd === 'string') {
          const v = p.quietEnd.trim();
          if (!hmRe.test(v)) throw new Error('免打扰结束时间格式应为 HH:MM（00:00~23:59）');
          db.notify.quietEnd = v;
        }
        if (p.events && typeof p.events === 'object') {
          ['login', 'uac', 'missed', 'power', 'automation', 'adapt'].forEach(function (k) {
            if (typeof p.events[k] === 'boolean') db.notify.events[k] = p.events[k];
          });
        }
        return db.notify;
      });
      return { ok: true, notify: cfg, notifications: this.daemon && this.daemon.notifyStatus ? this.daemon.notifyStatus() : null };
    }
    if (!this.daemon) throw new Error('守护进程未连接');
    if (act === 'test') {
      const text = String(body.text == null ? '' : body.text).trim().slice(0, 200) || '这是一条来自豆Flow的测试通知';
      const r = await this.daemon.emitNotice({ category: 'automation', text: text, urgent: body.urgent === true });
      return Object.assign({ ok: !!(r && r.ok) }, r || {}, { notifications: this.daemon.notifyStatus() });
    }
    if (act === 'read') {
      const n = this.daemon.markNoticesRead(body.id ? String(body.id) : '');
      return { ok: true, marked: n, notifications: this.daemon.notifyStatus() };
    }
    if (act === 'clear') {
      this.daemon.clearNotices();
      return { ok: true, notifications: this.daemon.notifyStatus() };
    }
    if (act === 'status') {
      return { ok: true, notifications: this.daemon.notifyStatus() };
    }
    throw new Error('未知通知操作: ' + act);
  }

  async onTheme(body) {
    // v2.2.0：强调色与壁纸在落库前先做纯函数归一化；强调色非法直接 400，壁纸非法降级为 none
    let accent;
    if (typeof body.accent === 'string') {
      const raw = body.accent.trim();
      if (!raw || raw.toLowerCase() === 'default') accent = '';
      else {
        accent = normalizeAccent(raw);
        if (!accent) throw new Error('强调色格式无效，请使用 #RRGGBB 或 #RGB');
      }
    }
    const db = store.update(function (db) {
      if (typeof body.takeOver === 'boolean') db.theme.takeOver = body.takeOver;
      if (body.mode && MODES[body.mode]) db.theme.mode = body.mode;
      if (accent !== undefined) db.theme.accent = accent;
      if (body.wallpaper && typeof body.wallpaper === 'object') {
        db.theme.wallpaper = normalizeWallpaper(body.wallpaper);
      }
      return db.theme;
    });
    if (this.daemon) await this.daemon.pushTheme();
    return db;
  }

  onPhrases(body) {
    return store.update(function (db) {
      const act = body.action || 'add';
      if (act === 'add') {
        const text = String(body.text || '').trim();
        if (!text) throw new Error('短语内容不能为空');
        db.phrases.push({
          id: 'ph-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
          title: String(body.title || text.slice(0, 12)).slice(0, 30),
          text: text.slice(0, 500),
          group: normalizeGroup(body.group)
        });
      } else if (act === 'update') {
        const item = db.phrases.find(function (x) { return x.id === body.id; });
        if (!item) throw new Error('短语不存在');
        if (body.text != null) item.text = String(body.text).slice(0, 500);
        if (body.title != null) item.title = String(body.title).slice(0, 30);
        if (body.group != null) item.group = normalizeGroup(body.group);
      } else if (act === 'delete') {
        db.phrases = db.phrases.filter(function (x) { return x.id !== body.id; });
      } else if (act === 'delete-group') {
        var g = normalizeGroup(body.group);
        db.phrases = db.phrases.filter(function (x) { return normalizeGroup(x && x.group) !== g; });
      } else if (act === 'import') {
        var incoming = parsePhrasesImport(body.payload);
        // 追加模式：跳过与现有完全相同的条目（title+text+group）
        var existing = Object.create(null);
        db.phrases.forEach(function (x) {
          existing[normalizeGroup(x && x.group) + '\u0000' + String(x && x.title || '') + '\u0000' + String(x && x.text || '')] = 1;
        });
        var added = 0;
        incoming.forEach(function (p) {
          var key = p.group + '\u0000' + p.title + '\u0000' + p.text;
          if (existing[key]) return;
          existing[key] = 1;
          db.phrases.push({ id: 'ph-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5) + added, title: p.title, text: p.text, group: p.group });
          added++;
        });
        db.phrases.slice(0, 500);
      } else if (act === 'replace') {
        // 整包替换（导入时选择覆盖）
        var incomingAll = parsePhrasesImport(body.payload);
        db.phrases = incomingAll.map(function (p, i) {
          return { id: 'ph-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5) + i, title: p.title, text: p.text, group: p.group };
        });
      }
      return db.phrases;
    });
  }

  onStaged(body) {
    return store.update(function (db) {
      const act = body.action || 'push';
      if (act === 'push') {
        const text = String(body.text || '').trim();
        if (!text) throw new Error('草稿为空，无法暂存');
        db.staged.unshift({
          id: 'st-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
          text: text.slice(0, 8000),
          conversation: String(body.conversation || ''),
          createdAt: Date.now()
        });
        if (db.staged.length > 30) db.staged.length = 30;
      } else if (act === 'delete') {
        db.staged = db.staged.filter(function (x) { return x.id !== body.id; });
      } else if (act === 'clear') {
        db.staged = [];
      }
      return db.staged;
    });
  }

  /** v2.5.0：账号目录 stat 指纹（文件名 + size + mtimeMs），无任何文件读取/解析开销 */
  _accountsStatKey(files) {
    let key = '';
    for (const f of files) {
      try {
        const st = fs.statSync(path.join(store.ACCOUNTS_DIR, f));
        key += f + ':' + st.size + ':' + st.mtimeMs + '|';
      } catch (e) { key += f + ':missing|'; }
    }
    return key;
  }

  loadAccounts() {
    store.ensure(store.ACCOUNTS_DIR);
    let files = [];
    try { files = fs.readdirSync(store.ACCOUNTS_DIR).filter(function (f) { return /\.json$/.test(f); }); } catch (e) { /* ignore */ }
    const key = this._accountsStatKey(files);
    // 返回浅拷贝数组：调用方可能排序/迁移顶层字段，绝不污染缓存对象
    if (this._accountsCache && this._accountsCache.key === key) {
      return this._accountsCache.list.map(function (a) { return Object.assign({}, a); });
    }
    const out = [];
    files.forEach(function (f) {
      try {
        const a = JSON.parse(fs.readFileSync(path.join(store.ACCOUNTS_DIR, f), 'utf8'));
        if (a && a.id) out.push(a);
      } catch (e) { /* skip 损坏文件 */ }
    });
    out.sort(function (a, b) { return (b.createdAt || '').localeCompare(a.createdAt || ''); });
    this._accountsCache = { key: key, list: out };
    return out.map(function (a) { return Object.assign({}, a); });
  }

  writeAccount(a) {
    store.ensure(store.ACCOUNTS_DIR);
    const f = path.join(store.ACCOUNTS_DIR, encodeURIComponent(a.id) + '.json');
    fs.writeFileSync(f, JSON.stringify(a, null, 2), { mode: 0o600 });
    this._accountsCache = null;
  }

  clearActiveAccount() {
    this.loadAccounts().forEach(function (a) {
      if (a.active) {
        a.active = false;
        const f = path.join(store.ACCOUNTS_DIR, encodeURIComponent(a.id) + '.json');
        try { fs.writeFileSync(f, JSON.stringify(a, null, 2), { mode: 0o600 }); } catch (e) { /* ignore */ }
      }
    });
  }

  async onAccounts(body) {
    const act = body.action;
    if (act === 'capture') {
      if (!this.daemon) throw new Error('守护进程未连接');
      const acc = await this.daemon.captureAccount(body.name || '');
      this.clearActiveAccount();
      acc.active = true;
      this.writeAccount(acc);
      if (this.daemon.engine) this.daemon.engine.emitEvent('account-switch');
      return { account: accountSummary(acc), accounts: this.loadAccounts().map(accountSummary) };
    }
    if (act === 'switch') {
      const target = this.loadAccounts().find(function (a) { return a.id === body.id; });
      if (!target) throw new Error('账号不存在');
      if (!this.daemon) throw new Error('守护进程未连接');
      await this.daemon.switchAccount(target.id);
      this.clearActiveAccount();
      target.active = true;
      this.writeAccount(target);
      if (this.daemon.engine) this.daemon.engine.emitEvent('account-switch');
      return { account: accountSummary(target), accounts: this.loadAccounts().map(accountSummary) };
    }
    if (act === 'login') {
      if (!this.daemon) throw new Error('守护进程未连接');
      const mode = body.mode === 'incognito' ? 'incognito' : 'fakeExit';
      const r = await this.daemon.loginNewAccount(mode, body.name || '');
      if (r.backedUp && this.daemon.engine) this.daemon.engine.emitEvent('account-switch');
      return Object.assign({}, r, { accounts: this.loadAccounts().map(accountSummary) });
    }
    if (act === 'delete') {
      const id = String(body.id || '');
      if (!id) throw new Error('缺少 id');
      const f = path.join(store.ACCOUNTS_DIR, encodeURIComponent(id) + '.json');
      if (fs.existsSync(f)) fs.unlinkSync(f);
      return { accounts: this.loadAccounts().map(accountSummary) };
    }
    if (act === 'rename' || act === 'note') {
      const target = this.loadAccounts().find(function (a) { return a.id === body.id; });
      if (!target) throw new Error('账号不存在');
      if (act === 'rename' && body.name) target.name = String(body.name).slice(0, 40);
      if (act === 'note' && body.note != null) target.note = String(body.note).slice(0, 80);
      this.writeAccount(target);
      return { accounts: this.loadAccounts().map(accountSummary) };
    }
    // v1.9.5 立即检查登录态（页面登录标识 / 登录页 / 401 迹象）
    if (act === 'health' || act === 'checkHealth') {
      if (!this.daemon) throw new Error('守护进程未连接');
      if (typeof this.daemon.checkLoginHealth !== 'function') throw new Error('当前守护进程不支持登录态检查（请升级到 v1.9.5 及以上）');
      const h = await this.daemon.checkLoginHealth();
      return { accountHealth: h, accounts: this.loadAccounts().map(accountSummary) };
    }
    throw new Error('未知操作: ' + act);
  }

  onAccountsExport(body) {
    const list = this.loadAccounts();
    if (!list.length) throw new Error('还没有备份任何账号');
    // v1.9.5：保持 dbflow-accounts/v1 载荷兼容，补记 version / exportedAt / count；旧版本仍可解密导入
    return security.encryptJSON({
      format: 'dbflow-accounts/v1',
      version: 1,
      exportedAt: new Date().toISOString(),
      count: list.length,
      accounts: list
    }, String(body.password || ''));
  }

  onAccountsImport(body) {
    let blob = body.blob;
    if (typeof blob === 'string') {
      try { blob = JSON.parse(blob); } catch (e) { throw new Error('导入内容不是合法 JSON'); }
    }
    const data = security.decryptJSON(blob, String(body.password || ''));
    if (!data || typeof data !== 'object') throw new Error('导入内容不是有效账号导出');
    // v1.9.5：兼容 v1（无 version 字段的旧导出同样接受）；拒绝未知的新格式/新版本，避免误导入坏数据
    if (data.format !== undefined && data.format !== 'dbflow-accounts/v1') {
      throw new Error('不支持的账号导出格式: ' + String(data.format).slice(0, 40));
    }
    if (data.version !== undefined && Number(data.version) !== 1) {
      throw new Error('不支持的账号导出版本: ' + String(data.version).slice(0, 20));
    }
    const accounts = Array.isArray(data.accounts) ? data.accounts : [];
    let added = 0;
    accounts.forEach(function (a) {
      if (!a || !a.id) return;
      this.writeAccount(a);
      added++;
    }, this);
    return {
      imported: added, format: 'dbflow-accounts/v1', version: 1,
      exportedAt: data.exportedAt || '', accounts: this.loadAccounts().map(accountSummary)
    };
  }

  async onSessions(body) {
    const act = body.action || 'sync';
    if (act === 'sync') {
      if (!this.daemon) throw new Error('守护进程未连接');
      const r = await this.daemon.syncSessions();
      return Object.assign({ sessions: store.load().sessions }, r);
    }
    if (act === 'capture') {
      if (!this.daemon) throw new Error('守护进程未连接');
      const r = await this.daemon.captureSession(body.title || '');
      return Object.assign({ session: r }, { sessions: store.load().sessions });
    }
    if (act === 'delete') {
      store.update(function (db) { db.sessions = db.sessions.filter(function (s) { return s.id !== body.id; }); });
      return { sessions: store.load().sessions };
    }
    if (act === 'startNew') {
      const s = store.load().sessions.find(function (x) { return x.id === body.id; });
      if (!s) throw new Error('会话不存在');
      if (!this.daemon) throw new Error('守护进程未连接');
      const text = '【接续会话】' + s.title + '\n' + (s.messages || []).map(function (m) { return m.role + '：' + m.text; }).join('\n').slice(0, 2000);
      const r = await this.daemon.startNewChatWith(text);
      return { result: r };
    }
    if (act === 'fork') {
      if (!this.daemon) throw new Error('守护进程未连接');
      const upTo = Array.isArray(body.messages) ? body.messages : [];
      const r = await this.daemon.forkSession(upTo);
      return r;
    }
    // v1.9.4 会话资产：全文搜索（标题 / 消息正文 / 标签 / 账号）
    if (act === 'search') {
      const q = String(body.q == null ? '' : body.q).trim().slice(0, 200);
      const tag = String(body.tag || '').trim().slice(0, SESSION_TAG_LEN);
      const favOnly = body.favorite === true;
      const limit = Math.min(200, Math.max(1, Math.floor(Number(body.limit) || 100)));
      const offset = Math.max(0, Math.floor(Number(body.offset) || 0));
      const list = store.load().sessions || [];
      const matched = list.filter(function (s) { return sessionMatches(s, q, tag, favOnly); });
      matched.sort(function (a, b) {
        return ((b.favorite === true ? 1 : 0) - (a.favorite === true ? 1 : 0)) || ((b.updatedAt || 0) - (a.updatedAt || 0));
      });
      return {
        items: matched.slice(offset, offset + limit).map(function (s) {
          const o = sessionSummary(s);
          o.snippet = sessionSnippet(s, q);
          o.matchCount = sessionMatchCount(s, q);
          return o;
        }),
        total: matched.length, q: q, tag: tag, favorite: favOnly,
        tags: allSessionTags(list)
      };
    }
    // v1.9.4 编辑会话：标题 / 标签 / 收藏
    if (act === 'update') {
      const id = String(body.id || '');
      let changed = null;
      store.update(function (db) {
        const s = db.sessions.find(function (x) { return x.id === id; });
        if (!s) throw new Error('会话不存在');
        if (body.title !== undefined) {
          const t = String(body.title || '').trim().slice(0, 80);
          if (!t) throw new Error('标题不能为空');
          s.title = t;
        }
        if (body.tags !== undefined) s.tags = normalizeSessionTags(body.tags);
        if (typeof body.favorite === 'boolean') s.favorite = body.favorite;
        if (!Array.isArray(s.tags)) s.tags = [];
        changed = s;
      });
      return { session: sessionSummary(changed), sessions: store.load().sessions.map(sessionSummary), tags: allSessionTags(store.load().sessions) };
    }
    // v1.9.4 Markdown 导出：单个会话（id）或按当前搜索/筛选条件批量导出
    if (act === 'export') {
      const now = new Date();
      const stamp = now.toISOString().slice(0, 10);
      const list = store.load().sessions || [];
      if (body.id) {
        const s = list.find(function (x) { return x.id === String(body.id); });
        if (!s) throw new Error('会话不存在');
        return {
          format: 'dbflow-session/v1', version: VERSION, exportedAt: now.toISOString(), count: 1,
          filename: 'dbflow-session-' + safeFilePart(s.title || s.id) + '-' + stamp + '.md',
          markdown: sessionMarkdown(s, now, 1)
        };
      }
      const q = String(body.q == null ? '' : body.q).trim().slice(0, 200);
      const tag = String(body.tag || '').trim().slice(0, SESSION_TAG_LEN);
      const favorite = body.favorite === true;
      const picked = list.filter(function (s) { return sessionMatches(s, q, tag, favorite); })
        .sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); });
      return {
        format: 'dbflow-session-export/v1', version: VERSION, exportedAt: now.toISOString(), count: picked.length,
        filename: 'dbflow-sessions-' + stamp + '.md',
        markdown: sessionsBundleMarkdown(picked, { q: q, tag: tag, favorite: favorite }, now)
      };
    }
    throw new Error('未知操作: ' + act);
  }

  async onModels(body) {
    const act = body.action || 'list';
    if (act === 'add') {
      const name = String(body.name || '').trim();
      if (!name) throw new Error('模型名不能为空');
      return store.update(function (db) {
        if (db.models.some(function (m) { return m.name === name; })) throw new Error('模型已存在');
        db.models.push({ id: 'model-' + Date.now().toString(36), name: name.slice(0, 40), enabled: true, primary: false, backupOrder: Math.max(0, Math.min(99, Number(body.backupOrder) || 0)), tags: parseModelTags(body.tags || ''), note: String(body.note || '').slice(0, 80) });
        return db.models;
      });
    }
    if (act === 'delete') {
      return store.update(function (db) {
        db.models = db.models.filter(function (m) { return m.id !== body.id; });
        return db.models;
      });
    }
    if (act === 'toggle') {
      return store.update(function (db) {
        const m = db.models.find(function (x) { return x.id === body.id; });
        if (!m) throw new Error('模型不存在');
        m.enabled = typeof body.enabled === 'boolean' ? body.enabled : !m.enabled;
        return db.models;
      });
    }
    if (act === 'primary') {
      return store.update(function (db) {
        if (!db.models.some(function (x) { return x.id === body.id; })) throw new Error('模型不存在');
        db.models.forEach(function (m) { m.primary = m.id === body.id; });
        return db.models;
      });
    }
    if (act === 'update') {
      return store.update(function (db) {
        const m = db.models.find(function (x) { return x.id === body.id; });
        if (!m) throw new Error('模型不存在');
        if (body.name) m.name = String(body.name).slice(0, 40);
        if (body.note != null) m.note = String(body.note).slice(0, 80);
        if (body.tags != null) m.tags = parseModelTags(body.tags);
        if (body.backupOrder != null) m.backupOrder = Math.max(0, Math.min(99, Number(body.backupOrder) || 0));
        return db.models;
      });
    }
    if (act === 'backup') {
      return store.update(function (db) {
        const m = db.models.find(function (x) { return x.id === body.id; });
        if (!m) throw new Error('模型不存在');
        const order = Math.max(1, Math.min(99, Number(body.order) || 1));
        // 备用序号唯一：若已有模型占用该序号，与其交换，避免出现两个「备用 1」
        const clash = db.models.find(function (x) { return x.id !== body.id && (Number(x.backupOrder) || 0) === order; });
        if (clash) clash.backupOrder = Number(m.backupOrder) || 0;
        m.backupOrder = order;
        m.primary = false;
        return db.models;
      });
    }
    if (act === 'decide') {
      // 降级决策：仅依据页面扫描到的模型名匹配，不调官方 API、不伪造探测
      if (!this.daemon) throw new Error('守护进程未连接');
      const scanned = await this.daemon.pageEval('window.__DBFLOW__ ? window.__DBFLOW__.scanModels() : []');
      const available = Array.isArray(scanned) ? scanned : [];
      return fallbackDecision(store.load().models, available);
    }
    if (act === 'test') {
      if (!this.daemon) throw new Error('守护进程未连接');
      const m = store.load().models.find(function (x) { return x.id === body.id; });
      if (!m) throw new Error('模型不存在');
      const r = await this.daemon.pageEval('window.__DBFLOW__ ? window.__DBFLOW__.switchModel(' + JSON.stringify(m.name) + ') : null');
      return { ok: !!(r && r.ok), detail: r || { ok: false, error: '页面未注入' } };
    }
    if (act === 'scan') {
      if (!this.daemon) throw new Error('守护进程未连接');
      const r = await this.daemon.pageEval('window.__DBFLOW__ ? window.__DBFLOW__.scanModels() : []');
      const found = Array.isArray(r) ? r : [];
      let added = 0;
      store.update(function (db) {
        found.forEach(function (name) {
          if (!name) return;
          if (db.models.some(function (m) { return m.name === name || m.name.indexOf(name) === 0; })) return;
          db.models.push({ id: 'model-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 4), name: String(name).slice(0, 40), enabled: true, primary: false, backupOrder: 0, tags: [], note: '来自页面' });
          added++;
        });
      });
      return { found: found, added: added, models: store.load().models };
    }
    if (act === 'copy') {
      return store.update(function (db) {
        const m = db.models.find(function (x) { return x.id === body.id; });
        if (!m) throw new Error('模型不存在');
        const copy = Object.assign({}, m, { id: 'model-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 4), name: m.name + ' 副本', primary: false });
        db.models.push(copy);
        return db.models;
      });
    }
    return store.load().models;
  }

  async onAutomations(body) {
    const engine = this.daemon && this.daemon.engine;
    if (!engine) throw new Error('自动化引擎未启动');
    const act = body.action;
    if (act === 'save') return { task: engine.save(body.task || {}) };
    if (act === 'delete') return { ok: engine.remove(body.id) };
    if (act === 'toggle') return { task: engine.toggle(body.id, body.enabled) };
    if (act === 'run') return await engine.runTask(body.id);
    if (act === 'stop') return { stopped: engine.stop(body.id) };
    if (act === 'clear-logs') return { ok: engine.clearLogs(body.id) };
    if (act === 'discover') {
      const tasks = await engine.discover(body.repo);
      const report = body.import === false ? { added: [], skipped: [] } : engine.importTasks(tasks);
      return { found: tasks.length, report: report, tasks: engine.list() };
    }
    if (act === 'import') {
      let payload = body.payload;
      if (typeof payload === 'string') { try { payload = JSON.parse(payload); } catch (e) { throw new Error('导入内容不是合法 JSON'); } }
      const tasks = Array.isArray(payload) ? payload : (payload && payload.tasks) || [];
      return { report: engine.importTasks(tasks), tasks: engine.list() };
    }
    if (act === 'import-preview') {
      let payload = body.payload;
      if (typeof payload === 'string') { try { payload = JSON.parse(payload); } catch (e) { throw new Error('导入内容不是合法 JSON'); } }
      const tasks = Array.isArray(payload) ? payload : (payload && payload.tasks) || [];
      return { preview: engine.previewImport(tasks) };
    }
    if (act === 'templates') {
      const reg = require('./template-registry');
      return { templates: require('./automation').listTemplates(), checklist: reg.checklistSummary() };
    }
    if (act === 'template-preview' || act === 'template-check') {
      const reg = require('./template-registry');
      let tpl = body.template;
      if (typeof tpl === 'string') { try { tpl = JSON.parse(tpl); } catch (e) { throw new Error('模板不是合法 JSON'); } }
      const input = (tpl !== undefined && tpl !== null) ? tpl : body.templateId;
      if (input === undefined || input === null) throw new Error('需要 templateId 或 template');
      const res = reg.previewTemplate(input);
      return act === 'template-check'
        ? { ok: res.ok, errors: res.errors, warnings: res.warnings }
        : { preview: res, checklist: reg.checklistSummary() };
    }
    if (act === 'template-save') {
      return { task: engine.saveFromTemplate(body.templateId), tasks: engine.list() };
    }
    if (act === 'dryrun') {
      let task = body.task;
      if (typeof task === 'string') { try { task = JSON.parse(task); } catch (e) { throw new Error('任务不是合法 JSON'); } }
      if (!task && body.id) task = engine.get(body.id);
      if (!task) throw new Error('需要 task 或 id');
      return engine.dryRun(task);
    }
    if (act === 'export') {
      if (body.zip) {
        const buf = engine.exportZipBuffer(body.ids);
        return { filename: 'dbflow-tasks.zip', base64: buf.toString('base64') };
      }
      return { filename: 'dbflow-tasks.json', json: engine.exportBundle(body.ids) };
    }
    if (act === 'validate') return { errors: require('./automation').validateTask(body.task) };
    throw new Error('未知操作: ' + act);
  }

  onPower(body) {
    if (!this.daemon) throw new Error('守护进程未连接');
    if (body.action === 'prevent') this.daemon.powerAction('prevent');
    if (body.action === 'allow') this.daemon.powerAction('allow');
    if (body.action === 'shutdown-now') {
      const dbp = store.load().power || {};
      let delay = Number(body.delaySec);
      if (body.delaySec === undefined) {
        delay = Number(dbp.shutdownDelaySec);
        if (!isFinite(delay)) delay = 60;
      }
      if (!isFinite(delay) || delay < 0) delay = 0;
      if (delay > 3600) delay = 3600;
      const act = normalizePowerAction(body.powerAction || dbp.action);
      const reason = String(body.reason || 'manual');
      this.daemon.power.scheduleShutdown(delay, { action: act, reason: reason, force: dbp.forceShutdown !== false });
      this.daemon.audit({ type: 'shutdown-now', delaySec: Math.round(delay), action: act, reason: reason });
      return this.state().power;
    }
    if (body.action === 'shutdown-cancel') {
      if (this.daemon.cancelPowerSchedule) this.daemon.cancelPowerSchedule('manual');
      else this.daemon.power.cancelShutdown();
      return this.state().power;
    }
    if (typeof body.autoRestore === 'boolean') {
      store.update(function (db) { db.power.autoRestore = body.autoRestore; });
    }
    if (typeof body.shutdownAfterTasks === 'boolean') {
      store.update(function (db) { db.power.shutdownAfterTasks = body.shutdownAfterTasks; });
      if (!body.shutdownAfterTasks) {
        const cur = this.daemon.power.shutdownStatus();
        if (cur.reason === 'tasks-done' || cur.reason === '') {
          this.daemon.cancelPowerSchedule('toggle-off-after-tasks');
        }
      }
    }
    if (typeof body.shutdownAfterPageTasks === 'boolean') {
      store.update(function (db) { db.power.shutdownAfterPageTasks = body.shutdownAfterPageTasks; });
      if (!body.shutdownAfterPageTasks && this.daemon.power.shutdownStatus().reason === 'page-tasks-done') {
        this.daemon.cancelPowerSchedule('toggle-off-after-page-tasks');
      }
    }
    if (body.shutdownWhenIdleMinutes !== undefined) {
      let m = Number(body.shutdownWhenIdleMinutes);
      if (!isFinite(m) || m < 0) m = 0;
      if (m > 1440) m = 1440;
      store.update(function (db) { db.power.shutdownWhenIdleMinutes = Math.round(m); });
      if (Math.round(m) === 0 && this.daemon.power.shutdownStatus().reason === 'idle') {
        this.daemon.cancelPowerSchedule('toggle-off-idle');
      }
    }
    if (body.shutdownDelaySec !== undefined) {
      const ds = Number(body.shutdownDelaySec);
      if (isFinite(ds) && ds >= 0 && ds <= 3600) {
        store.update(function (db) { db.power.shutdownDelaySec = Math.round(ds); });
      }
    }
    if (typeof body.powerAction === 'string') {
      store.update(function (db) { db.power.action = normalizePowerAction(body.powerAction); });
    }
    if (typeof body.scheduleAt === 'string') {
      let v = String(body.scheduleAt).trim();
      if (!/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.test(v)) v = '';
      store.update(function (db) {
        if (db.power.scheduleAt !== v) db.power.lastScheduleTriggeredAt = 0;
        db.power.scheduleAt = v;
      });
    }
    if (typeof body.dailyTime === 'string') {
      let v = String(body.dailyTime).trim();
      if (!/^([01]\d|2[0-3]):([0-5]\d)$/.test(v)) v = '';
      store.update(function (db) {
        if (db.power.dailyTime !== v) db.power.lastDailyDate = '';
        db.power.dailyTime = v;
      });
    }
    if (typeof body.waitForIdle === 'boolean') {
      store.update(function (db) { db.power.waitForIdle = body.waitForIdle; });
    }
    if (typeof body.forceShutdown === 'boolean') {
      store.update(function (db) { db.power.forceShutdown = body.forceShutdown; });
      if (this.daemon && this.daemon.power) this.daemon.power.force = body.forceShutdown;
    }
    return this.state().power;
  }

  /** 读取审计文件尾部（最多 maxBytes），按文件顺序返回可解析对象数组；按 stat 指纹缓存 */
  _auditTail(maxBytes) {
    maxBytes = maxBytes || 1024 * 1024;
    const file = path.join(store.AUDIT_DIR, 'no-disturb.jsonl');
    let fp = 'missing';
    try {
      const st = fs.statSync(file);
      fp = st.size + ':' + st.mtimeMs;
    } catch (e) { /* 尚无审计文件 */ }
    const cached = this._auditTailCache.get(maxBytes);
    if (cached && cached.fp === fp) return cached.lines.slice();
    const out = [];
    try {
      const st = fs.statSync(file);
      const start = Math.max(0, st.size - maxBytes);
      const len = st.size - start;
      if (len > 0) {
        const buf = Buffer.alloc(len);
        const fd = fs.openSync(file, 'r');
        try { fs.readSync(fd, buf, 0, len, start); } finally { fs.closeSync(fd); }
        let text = buf.toString('utf8');
        if (start > 0) {
          const nl = text.indexOf('\n');
          if (nl !== -1) text = text.slice(nl + 1);
        }
        const lines = text.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          const ln = lines[i].trim();
          if (!ln) continue;
          try {
            const obj = JSON.parse(ln);
            if (obj && typeof obj === 'object') out.push(obj);
          } catch (e) { /* 跳过损坏行 */ }
        }
      }
    } catch (e) { /* 尚无审计文件 */ }
    this._auditTailCache.set(maxBytes, { fp: fp, lines: out });
    return out.slice();
  }

  /* ============ v2.0.0 隐私与权限中心 ============ */

  onPrivacyExport(body) {
    const r = privacy.exportAll(store.HOME, { version: VERSION, includeToken: !!(body && body.includeToken) });
    if (this.daemon && this.daemon.audit) this.daemon.audit({ type: 'privacy-export', file: r.file, entries: r.entries, includeToken: r.includeToken });
    return r;
  }

  async onPrivacyDownload(file, res) {
    const name = String(file || '');
    let buf = null;
    if (/^privacy-export-\d{8}-\d{6}\.zip$/.test(name)) {
      try { buf = fs.readFileSync(path.join(store.EXPORT_DIR, name)); } catch (e) { /* ignore */ }
    }
    if (!buf) {
      res.statusCode = 404;
      res.end(JSON.stringify({ error: '导出文件不存在或文件名非法' }));
      return null;
    }
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="' + name + '"');
    res.setHeader('Content-Length', buf.length);
    res.statusCode = 200;
    res.end(buf);
    return null;
  }

  onPrivacyClear(body) {
    const r = privacy.clearScope(store.HOME, body && body.scope, body && body.confirm);
    if (r.ok) {
      if ((body.scope === 'settings' || body.scope === 'all') && store.reload) store.reload();
      if (this.daemon && this.daemon.audit) this.daemon.audit({ type: 'privacy-cleared', scope: r.scope, removed: r.removed, bytes: r.bytes });
    }
    return r;
  }

  async onPrivacyRotateToken() {
    const t = store.rotateToken();
    const synced = this.daemon && this.daemon.onTokenRotated ? await this.daemon.onTokenRotated(t) : 0;
    if (this.daemon && this.daemon.audit) this.daemon.audit({ type: 'token-rotated', syncedPages: synced });
    return { ok: true, rotatedAt: new Date().toISOString(), syncedPages: synced, note: '令牌已轮换并同步到已注入页面；请重新打开导出文件以使用新令牌' };
  }

  onPrivacyRotateAudit() {
    const r = privacy.rotateAuditIfNeeded(store.HOME);
    return Object.assign({ ok: true }, r);
  }

  /** 读取最近审计事件（newest first；最多 500 条、最多读文件尾部 1MB） */
  readAudit(limit, type) {
    let n = Number(limit);
    if (!isFinite(n) || n <= 0) n = 100;
    n = Math.min(500, Math.round(n));
    const wantedType = String(type || '').trim();
    const all = this._auditTail(1024 * 1024);
    const items = [];
    for (let i = all.length - 1; i >= 0 && items.length < n; i--) {
      if (wantedType && all[i].type !== wantedType) continue;
      items.push(all[i]);
    }
    return { items: items, count: items.length, limit: n, type: wantedType || undefined };
  }

  /** 首页状态台汇总：今日各类事件计数 + 最近 5 条事件（单次读取审计尾部，最多 512KB） */
  auditSummary() {
    const now = new Date();
    const pad = function (n) { return n < 10 ? '0' + n : '' + n; };
    const localDay = function (d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
    const todayStr = localDay(now);
    const counts = { autoAllow: 0, autoAllowFailed: 0, autoAllowMissed: 0, chatPatrol: 0, queueSwitch: 0, pageResync: 0, autoContinue: 0, autoContinueFailed: 0, autoResume: 0, autoResumeFailed: 0, autoResumeSkipped: 0, autoShutdownFailed: 0, autoShutdownRetry: 0, autoShutdownIdleConfirmed: 0, uacPending: 0, uacCleared: 0, doubaoAutoRestart: 0, doubaoAutoRestartFailed: 0, guardSelftest: 0, guardSelftestFailed: 0, loginExpired: 0, loginRestored: 0 };
    const map = {
      'auto-allow': 'autoAllow', 'auto-allow-failed': 'autoAllowFailed', 'auto-allow-missed': 'autoAllowMissed', 'chat-patrol': 'chatPatrol',
      'queue-switch': 'queueSwitch', 'page-resync': 'pageResync',
      'auto-continue': 'autoContinue', 'auto-continue-failed': 'autoContinueFailed',
      'auto-resume': 'autoResume', 'auto-resume-failed': 'autoResumeFailed', 'auto-resume-skipped': 'autoResumeSkipped',
      'auto-shutdown-failed': 'autoShutdownFailed', 'auto-shutdown-retry': 'autoShutdownRetry', 'auto-shutdown-idle-confirmed': 'autoShutdownIdleConfirmed',
      'uac-pending': 'uacPending', 'uac-cleared': 'uacCleared',
      'doubao-auto-restart': 'doubaoAutoRestart', 'doubao-auto-restart-failed': 'doubaoAutoRestartFailed',
      'guard-selftest': 'guardSelftest',
      'login-expired': 'loginExpired', 'login-restored': 'loginRestored'
    };
    const all = this._auditTail(512 * 1024);
    // v1.9.1 R3：最近 30 分钟的异常事件聚合（首页顶部告警条用），不受"今天"边界限制
    const issueTypes = {
      'auto-allow-failed': 1, 'auto-allow-missed': 1, 'auto-continue-failed': 1,
      'auto-resume-failed': 1, 'auto-shutdown-failed': 1, 'doubao-auto-restart-failed': 1,
      'guard-selftest': 1, 'uac-pending': 1, 'login-expired': 1
    };
    const windowMs = 30 * 60 * 1000;
    const cutoff = now.getTime() - windowMs;
    const issues = [];
    const typeCounts = {};
    for (let i = 0; i < all.length; i++) {
      const e = all[i];
      if (!e || typeof e.ts !== 'string') continue;
      const d = new Date(e.ts);
      const ts = d.getTime();
      if (isNaN(ts)) continue;
      if (localDay(d) === todayStr) {
        const k = map[e.type];
        if (k) counts[k]++;
      }
      // guard-selftest 只有 ok:false 才算异常
      if (issueTypes[e.type] && ts >= cutoff && !(e.type === 'guard-selftest' && e.ok !== false) && !(e.type === 'uac-pending')) {
        typeCounts[e.type] = (typeCounts[e.type] || 0) + 1;
        if (issues.length < 8) {
          issues.push({
            type: e.type, ts: e.ts,
            page: e.page || '', reason: e.reason || '', label: e.label || '',
            note: e.note || '', error: e.error || ''
          });
        }
      }
    }
    return { today: counts, recent: all.slice(-5).reverse(), issues: issues, issueCounts: typeCounts, windowMin: 30 };
  }

  async onCalibrate() {
    const d = this.daemon;
    const pages = [];
    if (d && d.conns) {
      for (const [id, conn] of d.conns) {
        if (!conn.injected) continue;
        try {
          const r = await conn.cdp.evaluate(
            '(function(){var a=window.__DBFLOW__;return a&&a.calibrate?a.calibrate():null;})()'
          );
          if (r && Array.isArray(r.items)) {
            pages.push({
              id: id, title: String(conn.title || '').slice(0, 80), url: String(conn.url || '').slice(0, 200),
              version: r.version || '', items: r.items, okCount: r.okCount || 0, total: r.total || r.items.length
            });
          } else {
            pages.push({ id: id, title: String(conn.title || '').slice(0, 80), url: String(conn.url || '').slice(0, 200), error: '页面未返回校准结果（可能正在跳转）', items: [], okCount: 0, total: 0 });
          }
        } catch (e) {
          pages.push({ id: id, title: String(conn.title || '').slice(0, 80), url: String(conn.url || '').slice(0, 200), error: e.message || String(e), items: [], okCount: 0, total: 0 });
        }
      }
    }
    return { ok: true, checkedAt: new Date().toISOString(), pages: pages };
  }

  /** UAC 检测状态 / 立即检查 */
  async onUac(body) {
    if (!this.daemon) throw new Error('守护进程未连接');
    if (body && body.action === 'check' && this.daemon.checkUac) {
      const u = await this.daemon.checkUac(true);
      return Object.assign({ ok: true }, u);
    }
    return Object.assign({ ok: true }, this.daemon.uacStatus ? this.daemon.uacStatus() : {});
  }

  updatesDir() {
    const dir = path.join(store.HOME, 'updates');
    store.ensure(dir);
    return dir;
  }

  updateStatus() {
    const dir = this.updatesDir();
    const staged = readJsonFile(path.join(dir, 'staged.json'), null);
    const lastDownload = readJsonFile(path.join(dir, 'last-update.json'), null);
    return {
      lastDownload: lastDownload ? { version: lastDownload.version, file: lastDownload.file, size: lastDownload.size, sha256: lastDownload.sha256, verifiedAt: lastDownload.verifiedAt } : null,
      staged: staged ? { version: staged.version, dir: staged.dir, files: staged.files, bytes: staged.bytes, stagedAt: staged.stagedAt } : null
    };
  }

  /** 更新包下载校验 / 暂存解压（不静默安装、不覆盖正在运行的目录） */
  async onUpdate(body) {
    body = body || {};
    const act = String(body.action || 'status');
    if (act === 'status') return this.updateStatus();
    if (act !== 'download' && act !== 'stage') throw new Error('未知操作: ' + act);
    const dir = this.updatesDir();

    if (act === 'download') {
      const manifest = await fetchUpdateManifest();
      if (compareVersions(manifest.latest, VERSION) <= 0) throw new Error('当前已是最新版本，无需下载');
      if (!manifest.downloadUrl) throw new Error('没有可用的安全下载链接（仅允许 https）');
      if (!/^[a-f0-9]{64}$/.test(manifest.sha256)) throw new Error('更新清单缺少合法的 sha256 校验值');
      if (!(manifest.size > 0 && manifest.size <= MAX_UPDATE_BYTES)) throw new Error('更新清单的包大小不合法');
      const ctl = new AbortController();
      const timer = setTimeout(function () { ctl.abort(); }, 180000);
      let res = null;
      let buf = null;
      try {
        res = await fetch(manifest.downloadUrl, {
          signal: ctl.signal,
          headers: { 'User-Agent': 'dbflow-updater', 'Accept': 'application/octet-stream, application/zip, */*' }
        });
        if (!res || !res.ok) throw new Error('下载失败 HTTP ' + (res && res.status));
        if (res.url && !isSafeUpdateUrl(res.url)) throw new Error('下载被重定向到不安全地址');
        const cl = Number(res.headers.get('content-length') || 0);
        if (cl > MAX_UPDATE_BYTES) throw new Error('更新包超过大小上限');
        buf = Buffer.from(await res.arrayBuffer());
      } finally { clearTimeout(timer); }
      if (buf.length !== manifest.size) throw new Error('更新包大小不匹配（期望 ' + manifest.size + '，实际 ' + buf.length + '）');
      if (buf.length > MAX_UPDATE_BYTES) throw new Error('更新包超过大小上限');
      const sha = crypto.createHash('sha256').update(buf).digest('hex');
      if (sha !== manifest.sha256) throw new Error('更新包 SHA-256 校验失败（文件可能损坏或被篡改）');
      const filename = 'DBFlow-Portable-' + manifest.latest + '.zip';
      const file = path.join(dir, filename);
      const tmp = file + '.part-' + process.pid;
      fs.writeFileSync(tmp, buf);
      fs.renameSync(tmp, file);
      const meta = {
        version: manifest.latest, file: filename, size: buf.length, sha256: sha,
        downloadUrl: manifest.downloadUrl, note: manifest.note, verifiedAt: new Date().toISOString()
      };
      fs.writeFileSync(path.join(dir, 'last-update.json'), JSON.stringify(meta, null, 2));
      if (this.daemon && this.daemon.audit) this.daemon.audit({ type: 'update-verified', version: manifest.latest, size: buf.length, sha256: sha.slice(0, 16) });
      return Object.assign({ ok: true, verified: true }, meta);
    }

    // stage：复校验已下载更新包并解压到暂存目录（不覆盖正在运行的目录）
    const meta = readJsonFile(path.join(dir, 'last-update.json'), null);
    if (!meta || !meta.file) throw new Error('尚未下载更新包，请先执行下载并校验');
    if (!/^[A-Za-z0-9._-]+$/.test(String(meta.file)) || !/^\d+\.\d+\.\d+$/.test(String(meta.version))) throw new Error('更新记录不合法');
    const file = path.join(dir, meta.file);
    if (!fs.existsSync(file)) throw new Error('已下载的更新包不存在，请重新下载');
    const buf = fs.readFileSync(file);
    const sha = crypto.createHash('sha256').update(buf).digest('hex');
    if (sha !== meta.sha256) throw new Error('更新包复校验失败，请重新下载');
    const target = path.join(dir, 'staged-' + meta.version);
    try { fs.rmSync(target, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    const stats = extractZip(buf, target, { maxFiles: 2000, maxTotalBytes: MAX_UPDATE_BYTES * 2 });
    if (!stats.files) throw new Error('更新包为空，无法暂存');
    const staged = {
      version: meta.version, dir: target, files: stats.files, bytes: stats.bytes,
      stagedAt: new Date().toISOString(), sha256: sha,
      instructions: '请先停止当前版本（Stop-DBFlow.cmd），再运行新目录的 Start-DBFlow.cmd；账号与数据保留在数据目录。'
    };
    fs.writeFileSync(path.join(dir, 'staged.json'), JSON.stringify(staged, null, 2));
    if (this.daemon && this.daemon.audit) this.daemon.audit({ type: 'update-staged', version: meta.version, files: stats.files, bytes: stats.bytes });
    return Object.assign({ ok: true }, staged);
  }

  async onAbout(body) {
    if (body.action === 'check-update') {
      var fallback = {
        current: VERSION,
        latest: VERSION,
        updateAvailable: false,
        failed: true,
        note: '暂时无法连接更新源，请稍后重试',
        checkedAt: new Date().toISOString()
      };
      try {
        var m = await fetchUpdateManifest();
        var latest = m.latest;
        var available = compareVersions(latest, VERSION) > 0;
        return {
          current: VERSION,
          latest: latest,
          updateAvailable: available,
          note: m.note,
          downloadUrl: m.downloadUrl,
          sha256: m.sha256 || '',
          size: m.size || 0,
          checkedAt: new Date().toISOString()
        };
      } catch (e) {
        fallback.note = '检查更新失败：' + (e && e.message ? e.message : String(e));
        return fallback;
      }
    }
    return this.state().about;
  }

  start() {
    return new Promise((resolve, reject) => {
      this.server = http.createServer(this.handle.bind(this));
      this.server.on('error', (e) => reject(new Error('本地 API 端口 ' + this.port + ' 启动失败: ' + e.message)));
      this.server.listen(this.port, this.host, () => {
        this.logger('[API] 本地接口已就绪 http://' + this.host + ':' + this.port);
        resolve(this.port);
      });
    });
  }

  stop() {
    this.closeStreams();
    if (this.server) {
      try { this.server.close(); } catch (e) { /* ignore */ }
      this.server = null;
    }
  }
}

module.exports = {
  ApiServer: ApiServer, VERSION: VERSION,
  normalizeGroup: normalizeGroup,
  phraseGroups: phraseGroups,
  searchPhrases: searchPhrases,
  renderPhraseText: renderPhraseText,
  builtinPhraseVars: builtinPhraseVars,
  sortStaged: sortStaged,
  searchStaged: searchStaged,
  exportPhrases: exportPhrases,
  parsePhrasesImport: parsePhrasesImport,
  normalizeModelTag: normalizeModelTag,
  parseModelTags: parseModelTags,
  modelTagList: modelTagList,
  filterModelsByTag: filterModelsByTag,
  normModelName: normModelName,
  matchAvailable: matchAvailable,
  fallbackDecision: fallbackDecision
};
