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
  return errs;
}

function normalizeTask(task) {
  const out = {
    id: task.id || uid('task'),
    name: String(task.name || '未命名任务').slice(0, 60),
    desc: String(task.desc || '').slice(0, 200),
    enabled: task.enabled === true,
    trigger: Object.assign({ type: 'manual' }, task.trigger || {}),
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
      return { name: 'tasks/' + t.id + '.json', data: JSON.stringify(t, null, 2) };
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
      const res = await fetch(api, { headers: { 'User-Agent': 'doubao-daddy', Accept: 'application/vnd.github+json' } });
      if (!res.ok) throw new Error('GitHub 仓库读取失败 HTTP ' + res.status);
      const arr = await res.json();
      files = (Array.isArray(arr) ? arr : []).filter(function (x) { return /\.json$/i.test(x.name) && x.download_url; })
        .map(function (x) { return x.download_url; });
    } else if (/gitee\.com/i.test(url) && /^https?:\/\/(www\.)?gitee\.com\//i.test(url)) {
      const m = /gitee\.com\/([^/]+)\/([^/#?]+)/i.exec(url);
      if (!m) throw new Error('Gitee 仓库地址不合法');
      const api = 'https://gitee.com/api/v5/repos/' + m[1] + '/' + m[2].replace(/\.git$/, '') + '/contents/tasks';
      const res = await fetch(api);
      if (!res.ok) throw new Error('Gitee 仓库读取失败 HTTP ' + res.status);
      const arr = await res.json();
      files = (Array.isArray(arr) ? arr : []).filter(function (x) { return /\.json$/i.test(x.name) && x.download_url; })
        .map(function (x) { return x.download_url; });
    } else if (/^https?:\/\//i.test(url)) {
      base = url.replace(/\/+$/, '');
      const res = await fetch(base + '/tasks/index.json');
      if (!res.ok) throw new Error('任务仓库读取失败 HTTP ' + res.status);
      const names = await res.json();
      files = (Array.isArray(names) ? names : []).filter(function (n) { return /\.json$/i.test(n); })
        .map(function (n) { return base + '/tasks/' + n; });
    } else {
      throw new Error('仓库地址需是 GitHub / Gitee / http(s) 地址');
    }

    const tasks = [];
    for (const f of files.slice(0, 200)) {
      try {
        const r = await fetch(f);
        if (!r.ok) continue;
        const txt = await r.text();
        if (txt.length > 1024 * 1024) continue;
        const obj = JSON.parse(txt);
        if (obj && Array.isArray(obj.steps)) tasks.push(obj);
      } catch (e) { /* 单个坏文件跳过 */ }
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
