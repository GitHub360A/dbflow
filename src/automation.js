'use strict';

/**
 * 自动化任务引擎（对应 WorkDaddy 的「自动化」页）：
 *  - 任务结构：{ id, name, desc, enabled, trigger, steps[] }
 *  - 触发：manual / interval / daily / weekly / monthly / event
 *  - 步骤：noDisturb / sendMessage / switchAccount / captureAccount / applyTheme /
 *          syncSessions / power / wait / notify / openPanel
 *  - 支持：运行日志、停止、JSON/ZIP 导出、从公开仓库发现并导入（GitHub / Gitee / 通用 HTTP）
 */

const fs = require('fs');
const path = require('path');
const store = require('./store');
const { makeZip } = require('./zip');

const TRIGGER_TYPES = ['manual', 'interval', 'daily', 'weekly', 'monthly', 'event'];
const STEP_TYPES = ['noDisturb', 'sendMessage', 'switchAccount', 'captureAccount', 'applyTheme', 'syncSessions', 'power', 'wait', 'notify', 'openPanel'];
const EVENT_NAMES = ['panel-open', 'page-ready', 'account-switch', 'automation-run'];

function uid(prefix) {
  return (prefix || 'task') + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

function pad2(n) { return n < 10 ? '0' + n : '' + n; }

function validateTask(task) {
  const errs = [];
  if (!task || typeof task !== 'object') return ['任务必须是对象'];
  if (!task.name || typeof task.name !== 'string') errs.push('缺少 name');
  if (!task.trigger || TRIGGER_TYPES.indexOf(task.trigger.type) === -1) errs.push('trigger.type 必须是 ' + TRIGGER_TYPES.join('/'));
  if (!Array.isArray(task.steps) || !task.steps.length) errs.push('steps 不能为空');
  (task.steps || []).forEach(function (s, i) {
    if (!s || STEP_TYPES.indexOf(s.type) === -1) errs.push('steps[' + i + '].type 不支持: ' + (s && s.type));
    if (s && s.type === 'sendMessage' && !s.text) errs.push('steps[' + i + '] sendMessage 需要 text');
    if (s && s.type === 'wait') {
      const ms = Number(s.ms);
      if (!(ms >= 0 && ms <= 600000)) errs.push('steps[' + i + '] wait.ms 需在 0~600000');
    }
  });
  if (task.trigger && task.trigger.type === 'interval') {
    const m = Number(task.trigger.minutes);
    if (!(m >= 1 && m <= 1440)) errs.push('interval.minutes 需在 1~1440');
  }
  if (task.trigger && ['daily', 'weekly', 'monthly'].indexOf(task.trigger.type) !== -1) {
    if (!/^\d{2}:\d{2}$/.test(String(task.trigger.time || ''))) errs.push('trigger.time 需为 HH:MM');
  }
  const tr = task.trigger || {};
  if (tr.type === 'event' && EVENT_NAMES.indexOf(String(tr.event || '')) === -1) {
    errs.push('trigger.event 必须是 ' + EVENT_NAMES.join(' / '));
  }
  if (tr.type === 'weekly') {
    if (!Array.isArray(tr.days) || !tr.days.length || tr.days.some(function (d) { return !Number.isInteger(d) || d < 0 || d > 6; })) {
      errs.push('trigger.days 需为 0~6 的整数数组');
    }
  }
  if (tr.type === 'monthly') {
    const day = Number(tr.day);
    if (!Number.isInteger(day) || day < 1 || day > 31) errs.push('trigger.day 需为 1~31 的整数');
  }
  if (task.id !== undefined && task.id !== null && task.id !== '') {
    if (typeof task.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(task.id)) errs.push('id 只能包含字母/数字/_/- 且不超过 64 字符');
  }
  return errs;
}

/** 只保留各触发类型允许的字段，避免导入数据夹带任意内容进入任务对象 */
function normalizeTrigger(trigger) {
  const src = trigger && typeof trigger === 'object' ? trigger : {};
  const type = TRIGGER_TYPES.indexOf(src.type) !== -1 ? src.type : 'manual';
  const out = { type: type };
  if (type === 'interval') {
    const m = Number(src.minutes);
    out.minutes = isFinite(m) ? Math.min(1440, Math.max(1, Math.round(m))) : 30;
  }
  if (type === 'daily' || type === 'weekly' || type === 'monthly') {
    out.time = /^\d{2}:\d{2}$/.test(String(src.time || '')) ? String(src.time) : '09:00';
  }
  if (type === 'weekly') {
    out.days = (Array.isArray(src.days) ? src.days : []).map(Number)
      .filter(function (d) { return Number.isInteger(d) && d >= 0 && d <= 6; });
  }
  if (type === 'monthly') {
    const d = Number(src.day);
    out.day = Number.isInteger(d) && d >= 1 && d <= 31 ? d : 1;
  }
  if (type === 'event') {
    out.event = EVENT_NAMES.indexOf(String(src.event || '')) !== -1 ? String(src.event) : 'panel-open';
  }
  return out;
}

function normalizeTask(task) {
  const out = {
    id: /^[A-Za-z0-9_-]{1,64}$/.test(String(task.id || '')) ? String(task.id) : uid('task'),
    name: String(task.name || '未命名任务').slice(0, 60),
    desc: String(task.desc || '').slice(0, 200),
    enabled: task.enabled === true,
    trigger: normalizeTrigger(task.trigger),
    steps: (task.steps || []).map(function (s) { return Object.assign({}, s); }),
    createdAt: task.createdAt || new Date().toISOString(),
    lastRunAt: task.lastRunAt || 0,
    lastResult: task.lastResult || '',
    nextRunAt: task.nextRunAt || 0,
    logs: Array.isArray(task.logs) ? task.logs.slice(-50) : []
  };
  return out;
}

function parseHHMM(s) {
  const m = /^(\d{2}):(\d{2})$/.exec(String(s || ''));
  if (!m) return null;
  return { h: Number(m[1]), m: Number(m[2]) };
}

function nextRunFor(trigger, now) {
  if (!trigger) return 0;
  const t = trigger.type;
  if (t === 'interval') {
    const ms = Math.max(1, Number(trigger.minutes) || 30) * 60000;
    return now + ms;
  }
  const hm = parseHHMM(trigger.time);
  if (t === 'daily' || t === 'weekly' || t === 'monthly') {
    if (!hm) return 0;
    const d = new Date(now);
    const cand = new Date(d.getFullYear(), d.getMonth(), d.getDate(), hm.h, hm.m, 0, 0);
    if (t === 'daily') {
      if (cand.getTime() <= now) cand.setDate(cand.getDate() + 1);
      return cand.getTime();
    }
    if (t === 'weekly') {
      const days = Array.isArray(trigger.days) && trigger.days.length ? trigger.days.map(Number) : [d.getDay()];
      for (let i = 0; i < 8; i++) {
        const probe = new Date(cand.getTime());
        probe.setDate(probe.getDate() + i);
        if (days.indexOf(probe.getDay()) !== -1 && probe.getTime() > now) return probe.getTime();
      }
      return 0;
    }
    if (t === 'monthly') {
      const day = Math.min(31, Math.max(1, Number(trigger.day) || 1));
      for (let i = 0; i < 14; i++) {
        const probe = new Date(cand.getTime());
        probe.setMonth(probe.getMonth() + i);
        probe.setDate(day);
        if (probe.getTime() > now) return probe.getTime();
      }
      return 0;
    }
  }
  return 0;
}

function isLocalHostname(host) {
  return host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1';
}

/** 发现任务时只允许 https（仅本机调试允许 http），避免被引导去请求明文/内网地址 */
function assertSafeRepoUrl(raw) {
  let u;
  try { u = new URL(raw); } catch (e) { throw new Error('仓库地址不合法'); }
  if (u.protocol === 'https:') return u;
  if (u.protocol === 'http:' && isLocalHostname(u.hostname)) return u;
  throw new Error('仓库地址必须使用 https（仅本机调试允许 http）');
}

const DISCOVER_TIMEOUT_MS = 8000;
const DISCOVER_MAX_BYTES = 1024 * 1024;

/** 带超时与大小上限的文本请求（边读边计数，避免慢响应挂死或超大响应吃内存） */
async function fetchLimitedText(url, opts, maxBytes) {
  const limit = maxBytes || DISCOVER_MAX_BYTES;
  let res;
  try {
    res = await fetch(url, Object.assign({
      signal: AbortSignal.timeout(DISCOVER_TIMEOUT_MS),
      redirect: 'follow'
    }, opts || {}));
  } catch (e) {
    throw new Error('请求超时或网络失败: ' + (e && e.message ? e.message : e));
  }
  if (!res.ok) {
    try { if (res.body && res.body.cancel) await res.body.cancel(); } catch (e) { /* ignore */ }
    throw new Error('HTTP ' + res.status);
  }
  const lenHeader = Number(res.headers.get('content-length') || 0);
  if (lenHeader && lenHeader > limit) {
    try { if (res.body && res.body.cancel) await res.body.cancel(); } catch (e) { /* ignore */ }
    throw new Error('响应超过大小上限');
  }
  if (!res.body || typeof res.body.getReader !== 'function') {
    const txt = await res.text();
    if (Buffer.byteLength(txt, 'utf8') > limit) throw new Error('响应超过大小上限');
    return txt;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const step = await reader.read();
    if (step.done) break;
    total += step.value.byteLength;
    if (total > limit) {
      try { await reader.cancel(); } catch (e) { /* ignore */ }
      throw new Error('响应超过大小上限');
    }
    chunks.push(Buffer.from(step.value));
  }
  return Buffer.concat(chunks).toString('utf8');
}

class AutomationEngine {
  constructor(opts) {
    opts = opts || {};
    this.getDaemon = opts.getDaemon || function () { return null; };
    this.logger = opts.logger || function () {};
    this.running = new Map(); // id -> {stopped}
  }

  log(msg) { this.logger(msg); }

  list() {
    return store.load().automations || [];
  }

  get(id) {
    return this.list().find(function (t) { return t.id === id; }) || null;
  }

  save(task) {
    const errs = validateTask(task);
    if (errs.length) throw new Error('任务不合法：' + errs.join('；'));
    const norm = normalizeTask(task);
    if (norm.trigger.type !== 'manual' && norm.trigger.type !== 'event') {
      norm.nextRunAt = norm.enabled ? nextRunFor(norm.trigger, Date.now()) : 0;
    }
    store.update(function (db) {
      const idx = db.automations.findIndex(function (t) { return t.id === norm.id; });
      if (idx === -1) db.automations.push(norm);
      else db.automations[idx] = norm;
      return norm;
    });
    return norm;
  }

  remove(id) {
    store.update(function (db) {
      db.automations = db.automations.filter(function (t) { return t.id !== id; });
    });
    return true;
  }

  toggle(id, on) {
    const t = this.get(id);
    if (!t) throw new Error('任务不存在: ' + id);
    t.enabled = !!on;
    if (t.enabled && t.trigger.type !== 'manual' && t.trigger.type !== 'event') {
      t.nextRunAt = nextRunFor(t.trigger, Date.now());
    }
    if (!t.enabled) t.nextRunAt = 0;
    return this.save(t);
  }

  clearLogs(id) {
    store.update(function (db) {
      const t = db.automations.find(function (x) { return x.id === id; });
      if (t) t.logs = [];
    });
    return true;
  }

  pushLog(id, ok, msg) {
    store.update(function (db) {
      const t = db.automations.find(function (x) { return x.id === id; });
      if (!t) return;
      t.logs.push({ t: Date.now(), ok: !!ok, msg: String(msg).slice(0, 300) });
      if (t.logs.length > 50) t.logs = t.logs.slice(-50);
      t.lastRunAt = Date.now();
      t.lastResult = (ok ? '成功：' : '失败：') + String(msg).slice(0, 120);
    });
  }

  async execStep(step) {
    const daemon = this.getDaemon();
    const page = daemon ? daemon : null;
    switch (step.type) {
      case 'wait':
        await new Promise(function (r) { setTimeout(r, Number(step.ms) || 0); });
        return '等待 ' + (Number(step.ms) || 0) + 'ms';
      case 'notify':
        return '通知：' + String(step.text || '');
      case 'noDisturb': {
        if (!page) throw new Error('守护进程未连接页面');
        await page.pageEval('(function(){var a=window.__DOUBAO_DADDY__;if(!a)return null;if(' + (step.master === false ? 'false' : 'true') + '){a.setMaster(true);}' +
          (step.rule ? 'a.setRule(' + JSON.stringify(step.rule) + ',true);' : '') +
          (step.all ? 'a.setAll(true);' : '') + 'return a.getState().master;})()');
        return '免打扰已按任务配置';
      }
      case 'sendMessage': {
        if (!page) throw new Error('守护进程未连接页面');
        const r = await page.pageEval('window.__DOUBAO_DADDY__ ? window.__DOUBAO_DADDY__.sendMessage(' + JSON.stringify(String(step.text || '')) + ') : null');
        if (r !== true && !(r && r.ok)) throw new Error('页面上没找到输入框/发送按钮（sendMessage 返回 ' + JSON.stringify(r) + '）');
        store.bumpUsage('messages');
        return '已发送消息：' + String(step.text).slice(0, 30);
      }
      case 'switchAccount': {
        if (!page) throw new Error('守护进程未连接页面');
        const r = await page.switchAccount(step.id);
        return '已切换账号：' + (r && r.name ? r.name : step.id);
      }
      case 'captureAccount': {
        if (!page) throw new Error('守护进程未连接页面');
        const r = await page.captureAccount(step.name || '');
        return '已备份账号：' + (r && r.name ? r.name : '');
      }
      case 'applyTheme': {
        if (!page) throw new Error('守护进程未连接页面');
        store.update(function (db) {
          db.theme.takeOver = true;
          if (step.mode) db.theme.mode = step.mode;
        });
        await page.pushTheme();
        return '主题已切换：' + (step.mode || '');
      }
      case 'syncSessions': {
        if (!page) throw new Error('守护进程未连接页面');
        const r = await page.syncSessions();
        return '已同步会话：' + (r && r.count !== undefined ? r.count : 0) + ' 条';
      }
      case 'power': {
        if (!page) throw new Error('守护进程未连接页面');
        const r = page.powerAction(step.action === 'allow' ? 'allow' : 'prevent');
        return '电脑状态：' + (r && r.prevented ? '阻止休眠' : '允许休眠');
      }
      case 'openPanel': {
        if (!page) throw new Error('守护进程未连接页面');
        await page.pageEval('window.__DOUBAO_DADDY__ && window.__DOUBAO_DADDY__.openPanel()');
        return '已展开面板';
      }
      default:
        throw new Error('不支持的步骤类型: ' + step.type);
    }
  }

  async runTask(id, opts) {
    const task = this.get(id);
    if (!task) throw new Error('任务不存在: ' + id);
    if (this.running.has(id)) throw new Error('任务正在运行: ' + task.name);
    const flag = { stopped: false };
    this.running.set(id, flag);
    try {
      const d0 = this.getDaemon();
      if (d0 && typeof d0.onTaskStart === 'function') d0.onTaskStart();
    } catch (e) { /* ignore */ }
    const results = [];
    let ok = true;
    try {
      this.log('[自动化] 开始运行「' + task.name + '」');
      for (const step of task.steps) {
        if (flag.stopped) { ok = false; results.push('已手动停止'); break; }
        try {
          const r = await this.execStep(step);
          results.push('✓ ' + step.type + '：' + r);
        } catch (e) {
          ok = false;
          results.push('✗ ' + step.type + '：' + e.message);
          break;
        }
      }
    } finally {
      this.running.delete(id);
    }
    const summary = results.join(' | ');
    this.pushLog(id, ok, summary);
    try {
      const d = this.getDaemon();
      if (d && typeof d.afterAutomationRun === 'function') d.afterAutomationRun();
    } catch (e) { /* ignore */ }
    if (task.trigger && task.trigger.type !== 'manual' && task.trigger.type !== 'event' && task.enabled) {
      store.update(function (db) {
        const t = db.automations.find(function (x) { return x.id === id; });
        if (t) t.nextRunAt = nextRunFor(t.trigger, Date.now());
      });
    }
    this.log('[自动化] 「' + task.name + '」' + (ok ? '完成' : '失败') + '：' + summary.slice(0, 120));
    return { ok: ok, summary: summary, results: results };
  }

  stop(id) {
    const flag = this.running.get(id);
    if (flag) { flag.stopped = true; return true; }
    return false;
  }

  /** 事件触发 */
  async emitEvent(name) {
    const due = this.list().filter(function (t) {
      return t.enabled && t.trigger && t.trigger.type === 'event' && t.trigger.event === name;
    });
    for (const t of due) {
      this.runTask(t.id).catch(function () {});
    }
    return due.length;
  }

  /** 定时器：每 tick 检查到期任务（daemon 每 ~700ms 调一次） */
  async tick() {
    const now = Date.now();
    const due = this.list().filter(function (t) {
      return t.enabled && t.trigger && ['interval', 'daily', 'weekly', 'monthly'].indexOf(t.trigger.type) !== -1 &&
        t.nextRunAt && t.nextRunAt <= now;
    });
    for (const t of due) {
      // 先推进 nextRunAt 防止重复触发
      store.update(function (db) {
        const x = db.automations.find(function (a) { return a.id === t.id; });
        if (x) x.nextRunAt = nextRunFor(x.trigger, Date.now());
      });
      this.runTask(t.id).catch(function () {});
    }
  }

  /* ---------- 导出 ---------- */

  exportBundle(ids) {
    const all = this.list();
    const picked = ids && ids.length ? all.filter(function (t) { return ids.indexOf(t.id) !== -1; }) : all;
    return {
      format: 'doubao-daddy-automation/v1',
      exportedAt: new Date().toISOString(),
      tasks: picked.map(function (t) {
        const c = Object.assign({}, t);
        delete c.logs; delete c.lastRunAt; delete c.lastResult; delete c.nextRunAt;
        return c;
      })
    };
  }

  exportZipBuffer(ids) {
    const bundle = this.exportBundle(ids);
    return makeZip(bundle.tasks.map(function (t) {
      const safeId = String(t.id || 'task').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64) || 'task';
      return { name: 'tasks/' + safeId + '.json', data: JSON.stringify(t, null, 2) };
    }));
  }

  /** 导入任务（保持停用；不覆盖相同 ID） */
  importTasks(tasks) {
    const report = { added: [], skipped: [] };
    store.update(function (db) {
      (tasks || []).forEach(function (raw) {
        const errs = validateTask(raw);
        if (errs.length) { report.skipped.push({ name: raw && raw.name, reason: errs.join('；') }); return; }
        const id = raw.id || uid('task');
        if (db.automations.some(function (t) { return t.id === id; })) {
          report.skipped.push({ name: raw.name, reason: '相同 ID 已存在，未覆盖' });
          return;
        }
        const t = normalizeTask(Object.assign({}, raw, { id: id, enabled: false }));
        db.automations.push(t);
        report.added.push(t.id);
      });
    });
    return report;
  }

  /**
   * 发现任务：
   *  - GitHub: https://github.com/<owner>/<repo>  → api.github.com/repos/<owner>/<repo>/contents/tasks
   *  - Gitee : https://gitee.com/<owner>/<repo>   → gitee.com/api/v5/repos/<owner>/<repo>/contents/tasks
   *  - 通用 HTTP: <base>                          → <base>/tasks/index.json（返回文件名数组）
   */
  async discover(repo) {
    const url = String(repo || '').trim();
    if (!url) throw new Error('需要仓库地址');
    let files = [];
    let base = '';

    if (/github\.com/i.test(url) && /^https?:\/\/(www\.)?github\.com\//i.test(url)) {
      const m = /github\.com\/([^/]+)\/([^/#?]+)/i.exec(url);
      if (!m) throw new Error('GitHub 仓库地址不合法');
      const api = 'https://api.github.com/repos/' + m[1] + '/' + m[2].replace(/\.git$/, '') + '/contents/tasks';
      let arr;
      try {
        const txt = await fetchLimitedText(api, { headers: { 'User-Agent': 'doubao-daddy', Accept: 'application/vnd.github+json' } });
        arr = JSON.parse(txt);
      } catch (e) { throw new Error('GitHub 仓库读取失败：' + (e && e.message ? e.message : e)); }
      files = (Array.isArray(arr) ? arr : []).filter(function (x) { return /\.json$/i.test(x.name) && x.download_url; })
        .map(function (x) { return x.download_url; });
    } else if (/gitee\.com/i.test(url) && /^https?:\/\/(www\.)?gitee\.com\//i.test(url)) {
      const m = /gitee\.com\/([^/]+)\/([^/#?]+)/i.exec(url);
      if (!m) throw new Error('Gitee 仓库地址不合法');
      const api = 'https://gitee.com/api/v5/repos/' + m[1] + '/' + m[2].replace(/\.git$/, '') + '/contents/tasks';
      let arr;
      try {
        const txt = await fetchLimitedText(api);
        arr = JSON.parse(txt);
      } catch (e) { throw new Error('Gitee 仓库读取失败：' + (e && e.message ? e.message : e)); }
      files = (Array.isArray(arr) ? arr : []).filter(function (x) { return /\.json$/i.test(x.name) && x.download_url; })
        .map(function (x) { return x.download_url; });
    } else if (/^https?:\/\//i.test(url)) {
      assertSafeRepoUrl(url);
      base = url.replace(/\/+$/, '');
      let names;
      try {
        const txt = await fetchLimitedText(base + '/tasks/index.json');
        names = JSON.parse(txt);
      } catch (e) { throw new Error('任务仓库读取失败：' + (e && e.message ? e.message : e)); }
      files = (Array.isArray(names) ? names : []).filter(function (n) { return typeof n === 'string' && /^[A-Za-z0-9._-]+\.json$/i.test(n); })
        .map(function (n) { return base + '/tasks/' + n; });
    } else {
      throw new Error('仓库地址需是 GitHub / Gitee / https 地址（本机调试允许 http）');
    }

    const tasks = [];
    for (const f of files.slice(0, 200)) {
      try {
        if (!/^https:\/\//i.test(String(f)) && !/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\//i.test(String(f))) continue;
        const txt = await fetchLimitedText(f);
        const obj = JSON.parse(txt);
        if (obj && Array.isArray(obj.steps)) tasks.push(obj);
      } catch (e) { /* 单个坏文件/超时/超限跳过 */ }
    }
    return tasks;
  }
}

module.exports = {
  AutomationEngine: AutomationEngine,
  validateTask: validateTask,
  normalizeTask: normalizeTask,
  nextRunFor: nextRunFor,
  uid: uid,
  EVENT_NAMES: EVENT_NAMES
};
