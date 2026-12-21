'use strict';

/**
 * 自动化任务引擎 v2（v1.9.2 自动化 2.0）：
 *  - 任务结构：{ id, name, desc, enabled, trigger, steps[], timeoutMs?, retry?, onError? }
 *  - 触发：manual / interval / daily / weekly / monthly / event
 *    · 事件：panel-open / page-ready / account-switch / automation-run / uac-pending / uac-cleared /
 *            doubao-offline / doubao-online / login-expired / idle
 *    · 定时：支持 tzOffsetMin 时区偏移；missPolicy=skip|run-once 错过补偿
 *  - 步骤：noDisturb / sendMessage / switchAccount / captureAccount / applyTheme /
 *          syncSessions / power / wait / waitFor / condition / notify / webhook / openPanel
 *  - 任务级：timeoutMs（总超时）/ retry{count,delayMs}（失败重试）/ onError（stop|continue）
 *  - 变量：{{date}} {{time}} {{datetime}} {{weekday}} {{task}} {{account}} {{lastResult}}
 *  - 支持：运行日志、停止、dry-run 预览、模板库、导入预览、JSON/ZIP 导出、从公开仓库发现导入
 *  - 安全：webhook 仅 https（本机调试允许 http://127.0.0.1）；限流 + 超时 + 响应大小上限
 */

const store = require('./store');
const { makeZip } = require('./zip');

const TRIGGER_TYPES = ['manual', 'interval', 'daily', 'weekly', 'monthly', 'event'];
const STEP_TYPES = ['noDisturb', 'sendMessage', 'switchAccount', 'captureAccount', 'applyTheme', 'syncSessions', 'power', 'wait', 'waitFor', 'condition', 'notify', 'webhook', 'openPanel'];
const EVENT_NAMES = ['panel-open', 'page-ready', 'account-switch', 'automation-run', 'uac-pending', 'uac-cleared', 'doubao-offline', 'doubao-online', 'login-expired', 'idle'];
const MISS_POLICIES = ['skip', 'run-once'];
const ON_ERROR_POLICIES = ['stop', 'continue'];

const MAX_TEXT = 20000;
const WEBHOOK_TIMEOUT_MS = 10000;
const WEBHOOK_MAX_RESP = 4096;
const WEBHOOK_MIN_GAP_MS = 200;

function uid(prefix) {
  return (prefix || 'task') + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

function isLocalHostname(host) {
  return host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1';
}

function str(v, max) {
  return typeof v === 'string' ? v.slice(0, max || 200) : '';
}

function bool(v) { return v === true; }

/* ---------- 校验（v1 任务全部合法；新增字段可选带默认值） ---------- */

function validateMatch(m, label, errs) {
  if (!m || typeof m !== 'object') { errs.push(label + ' 需要 match/check 对象（text 或 selector）'); return; }
  const hasText = typeof m.text === 'string' && m.text.trim().length > 0;
  const hasSel = typeof m.selector === 'string' && m.selector.trim().length > 0;
  if (!hasText && !hasSel) errs.push(label + ' 需要 text 或 selector 之一');
  if (m.text !== undefined && (typeof m.text !== 'string' || m.text.length > 500)) errs.push(label + '.text 需为不超过 500 字符的字符串');
  if (m.selector !== undefined && (typeof m.selector !== 'string' || m.selector.length > 300)) errs.push(label + '.selector 需为不超过 300 字符的字符串');
}

function validateStep(s, i, errs) {
  const p = 'steps[' + i + ']';
  if (!s || typeof s !== 'object') { errs.push(p + ' 必须是对象'); return; }
  if (STEP_TYPES.indexOf(s.type) === -1) { errs.push(p + '.type 不支持: ' + (s && s.type)); return; }
  if (s.continueOnError !== undefined && typeof s.continueOnError !== 'boolean') errs.push(p + '.continueOnError 需为布尔值');
  if (s.type === 'sendMessage' && !(typeof s.text === 'string' && s.text.length)) errs.push(p + ' sendMessage 需要 text');
  if (s.type === 'sendMessage' && typeof s.text === 'string' && s.text.length > MAX_TEXT) errs.push(p + ' sendMessage.text 过长');
  if (s.type === 'wait') {
    const ms = Number(s.ms);
    if (!(ms >= 0 && ms <= 600000)) errs.push(p + ' wait.ms 需在 0~600000');
  }
  if (s.type === 'waitFor') {
    validateMatch(s.match, p + '.match', errs);
    if (s.state !== undefined && s.state !== 'appear' && s.state !== 'disappear') errs.push(p + '.state 必须是 appear/disappear');
    if (s.timeoutMs !== undefined && !(Number(s.timeoutMs) >= 100 && Number(s.timeoutMs) <= 300000)) errs.push(p + '.timeoutMs 需在 100~300000');
    if (s.intervalMs !== undefined && !(Number(s.intervalMs) >= 100 && Number(s.intervalMs) <= 10000)) errs.push(p + '.intervalMs 需在 100~10000');
  }
  if (s.type === 'condition') {
    validateMatch(s.check, p + '.check', errs);
    if (!Array.isArray(s.then) || !s.then.length) errs.push(p + '.then 不能为空');
    else s.then.forEach(function (x, j) { validateStep(x, i + '.then[' + j + ']', errs); });
    if (s.else !== undefined) {
      if (!Array.isArray(s.else)) errs.push(p + '.else 需为数组');
      else s.else.forEach(function (x, j) { validateStep(x, i + '.else[' + j + ']', errs); });
    }
  }
  if (s.type === 'notify' && s.text !== undefined && (typeof s.text !== 'string' || s.text.length > 2000)) errs.push(p + ' notify.text 需为不超过 2000 字符的字符串');
  if (s.type === 'webhook') {
    let u = null;
    try { u = new URL(String(s.url || '')); } catch (e) { u = null; }
    if (!u) errs.push(p + ' webhook.url 不合法');
    else if (!(u.protocol === 'https:' || (u.protocol === 'http:' && isLocalHostname(u.hostname)))) errs.push(p + ' webhook.url 必须使用 https（仅本机调试允许 http）');
    if (s.method !== undefined && s.method !== 'GET' && s.method !== 'POST') errs.push(p + '.method 只支持 GET/POST');
    if (s.body !== undefined && (typeof s.body !== 'string' || s.body.length > 4000)) errs.push(p + '.body 需为不超过 4000 字符的字符串');
    if (s.timeoutMs !== undefined && !(Number(s.timeoutMs) >= 100 && Number(s.timeoutMs) <= 30000)) errs.push(p + '.timeoutMs 需在 100~30000');
    if (s.headers !== undefined) {
      if (!s.headers || typeof s.headers !== 'object' || Array.isArray(s.headers)) errs.push(p + '.headers 需为对象');
      else {
        const keys = Object.keys(s.headers);
        if (keys.length > 20) errs.push(p + '.headers 最多 20 项');
        keys.forEach(function (k) {
          if (!/^[A-Za-z0-9_-]{1,64}$/.test(k)) errs.push(p + '.headers 名称不合法: ' + k);
          if (typeof s.headers[k] !== 'string' || s.headers[k].length > 1000) errs.push(p + '.headers 值需为不超过 1000 字符的字符串');
        });
      }
    }
  }
  if (s.type === 'switchAccount' && (typeof s.id !== 'string' || !s.id || s.id.length > 80)) errs.push(p + ' switchAccount 需要 id');
}

function validateTask(task) {
  const errs = [];
  if (!task || typeof task !== 'object') return ['任务必须是对象'];
  if (!task.name || typeof task.name !== 'string') errs.push('缺少 name');
  if (typeof task.name === 'string' && task.name.length > 100) errs.push('name 不超过 100 字符');
  if (!task.trigger || TRIGGER_TYPES.indexOf(task.trigger.type) === -1) errs.push('trigger.type 必须是 ' + TRIGGER_TYPES.join('/'));
  if (!Array.isArray(task.steps) || !task.steps.length) errs.push('steps 不能为空');
  else task.steps.forEach(function (s, i) { validateStep(s, i, errs); });
  if (task.timeoutMs !== undefined) {
    const v = Number(task.timeoutMs);
    if (!(v >= 0 && v <= 1800000)) errs.push('timeoutMs 需在 0~1800000（0=不限制）');
  }
  if (task.retry !== undefined) {
    if (!task.retry || typeof task.retry !== 'object' || Array.isArray(task.retry)) errs.push('retry 需为 {count, delayMs}');
    else {
      const c = Number(task.retry.count);
      const d = Number(task.retry.delayMs || 0);
      if (!(Number.isInteger(c) && c >= 0 && c <= 5)) errs.push('retry.count 需为 0~5 的整数');
      if (!(d >= 0 && d <= 60000)) errs.push('retry.delayMs 需在 0~60000');
    }
  }
  if (task.onError !== undefined && ON_ERROR_POLICIES.indexOf(task.onError) === -1) errs.push('onError 必须是 stop / continue');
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
  if (tr.missPolicy !== undefined && MISS_POLICIES.indexOf(tr.missPolicy) === -1) errs.push('trigger.missPolicy 必须是 skip / run-once');
  if (tr.tzOffsetMin !== undefined) {
    const z = Number(tr.tzOffsetMin);
    if (!(Number.isInteger(z) && z >= -720 && z <= 840)) errs.push('trigger.tzOffsetMin 需为 -720~840 的整数（分钟，东为正）');
  }
  if (task.id !== undefined && task.id !== null && task.id !== '') {
    if (typeof task.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(task.id)) errs.push('id 只能包含字母/数字/_/- 且不超过 64 字符');
  }
  return errs;
}

/* ---------- 归一化（字段白名单，避免导入数据夹带任意内容） ---------- */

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
    out.event = EVENT_NAMES.indexOf(String(src.event || '')) !== -1 ? String(src.event) : 'page-ready';
  }
  if (MISS_POLICIES.indexOf(src.missPolicy) !== -1) out.missPolicy = src.missPolicy;
  if (typeof src.tzOffsetMin === 'number' && Number.isInteger(src.tzOffsetMin) && src.tzOffsetMin >= -720 && src.tzOffsetMin <= 840) {
    out.tzOffsetMin = src.tzOffsetMin;
  }
  return out;
}

function normalizeMatch(m) {
  const out = {};
  if (m && typeof m === 'object') {
    if (typeof m.text === 'string' && m.text.trim()) out.text = m.text.slice(0, 500);
    if (typeof m.selector === 'string' && m.selector.trim()) out.selector = m.selector.slice(0, 300);
  }
  return out;
}

function normalizeStep(s) {
  const t = s.type;
  const out = { type: t };
  if (s.continueOnError === true) out.continueOnError = true;
  switch (t) {
    case 'wait':
      out.ms = Math.min(600000, Math.max(0, Number(s.ms) || 0));
      break;
    case 'waitFor':
      out.match = normalizeMatch(s.match);
      out.state = s.state === 'disappear' ? 'disappear' : 'appear';
      if (s.timeoutMs !== undefined) out.timeoutMs = Math.min(300000, Math.max(100, Number(s.timeoutMs) || 30000));
      if (s.intervalMs !== undefined) out.intervalMs = Math.min(10000, Math.max(100, Number(s.intervalMs) || 500));
      break;
    case 'condition':
      out.check = normalizeMatch(s.check);
      out.then = (Array.isArray(s.then) ? s.then : []).map(normalizeStep);
      if (Array.isArray(s.else)) out.else = s.else.map(normalizeStep);
      break;
    case 'notify':
      out.text = typeof s.text === 'string' ? s.text.slice(0, 2000) : '';
      break;
    case 'sendMessage':
      out.text = typeof s.text === 'string' ? s.text.slice(0, MAX_TEXT) : '';
      break;
    case 'noDisturb':
      if (s.master !== undefined) out.master = s.master !== false;
      if (typeof s.rule === 'string' && s.rule) out.rule = s.rule.slice(0, 64);
      if (s.all === true) out.all = true;
      break;
    case 'switchAccount':
      out.id = typeof s.id === 'string' ? s.id.slice(0, 80) : '';
      break;
    case 'captureAccount':
      out.name = typeof s.name === 'string' ? s.name.slice(0, 80) : '';
      break;
    case 'applyTheme':
      if (typeof s.mode === 'string') out.mode = s.mode.slice(0, 20);
      break;
    case 'syncSessions':
      break;
    case 'power':
      out.action = s.action === 'allow' ? 'allow' : 'prevent';
      break;
    case 'webhook': {
      out.url = typeof s.url === 'string' ? s.url.slice(0, 2000) : '';
      out.method = s.method === 'GET' ? 'GET' : 'POST';
      if (s.body !== undefined) out.body = String(s.body).slice(0, 4000);
      if (s.timeoutMs !== undefined) out.timeoutMs = Math.min(30000, Math.max(100, Number(s.timeoutMs) || WEBHOOK_TIMEOUT_MS));
      if (s.headers && typeof s.headers === 'object' && !Array.isArray(s.headers)) {
        const hs = {};
        Object.keys(s.headers).slice(0, 20).forEach(function (k) {
          if (/^[A-Za-z0-9_-]{1,64}$/.test(k)) hs[k] = String(s.headers[k]).slice(0, 1000);
        });
        if (Object.keys(hs).length) out.headers = hs;
      }
      break;
    }
    case 'openPanel':
      break;
  }
  return out;
}

function normalizeTask(task) {
  let retry;
  if (task.retry && typeof task.retry === 'object') {
    retry = {
      count: Math.min(5, Math.max(0, Math.round(Number(task.retry.count) || 0))),
      delayMs: Math.min(60000, Math.max(0, Math.round(Number(task.retry.delayMs) || 0)))
    };
  }
  const out = {
    id: /^[A-Za-z0-9_-]{1,64}$/.test(String(task.id || '')) ? String(task.id) : uid('task'),
    name: String(task.name || '未命名任务').slice(0, 60),
    desc: String(task.desc || '').slice(0, 200),
    enabled: task.enabled === true,
    trigger: normalizeTrigger(task.trigger),
    steps: (task.steps || []).map(normalizeStep),
    createdAt: task.createdAt || new Date().toISOString(),
    lastRunAt: task.lastRunAt || 0,
    lastResult: task.lastResult || '',
    nextRunAt: task.nextRunAt || 0,
    logs: Array.isArray(task.logs) ? task.logs.slice(-50) : []
  };
  if (task.timeoutMs !== undefined) out.timeoutMs = Math.min(1800000, Math.max(0, Math.round(Number(task.timeoutMs) || 0)));
  if (retry) out.retry = retry;
  if (ON_ERROR_POLICIES.indexOf(task.onError) !== -1) out.onError = task.onError;
  return out;
}

/* ---------- 触发计算（支持时区偏移与错过补偿元数据） ---------- */

function parseHHMM(s) {
  const m = /^(\d{2}):(\d{2})$/.exec(String(s || ''));
  if (!m) return null;
  return { h: Number(m[1]), m: Number(m[2]) };
}

function tzParts(d, offsetMin) {
  const t = new Date(d.getTime() + offsetMin * 60000);
  return { y: t.getUTCFullYear(), mo: t.getUTCMonth(), da: t.getUTCDate(), h: t.getUTCHours(), mi: t.getUTCMinutes(), wd: t.getUTCDay() };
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
    const tz = typeof trigger.tzOffsetMin === 'number' && Number.isInteger(trigger.tzOffsetMin) ? trigger.tzOffsetMin : null;
    if (tz !== null) {
      const off = tz * 60000;
      const p = tzParts(new Date(now), tz);
      const mk = (y, mo, da) => Date.UTC(y, mo, da, hm.h, hm.m, 0, 0) - off;
      if (t === 'daily') {
        let cand = mk(p.y, p.mo, p.da);
        if (cand <= now) cand = mk(p.y, p.mo, p.da + 1);
        return cand;
      }
      if (t === 'weekly') {
        const days = Array.isArray(trigger.days) && trigger.days.length ? trigger.days.map(Number) : [p.wd];
        for (let i = 0; i < 8; i++) {
          const probe = new Date(Date.UTC(p.y, p.mo, p.da + i) - off);
          const pp = tzParts(probe, tz);
          const cand = mk(pp.y, pp.mo, pp.da);
          if (days.indexOf(pp.wd) !== -1 && cand > now) return cand;
        }
        return 0;
      }
      if (t === 'monthly') {
        const day = Math.min(31, Math.max(1, Number(trigger.day) || 1));
        for (let i = 0; i < 14; i++) {
          const probe = new Date(Date.UTC(p.y, p.mo + i, 1) - off);
          const pp = tzParts(probe, tz);
          const lastDay = new Date(Date.UTC(pp.y, pp.mo + 1, 0)).getUTCDate();
          const dd = Math.min(day, lastDay);
          const cand = mk(pp.y, pp.mo, dd);
          if (cand > now) return cand;
        }
        return 0;
      }
    }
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

/** 错过判定宽限：计划时间过去超过该值视为"错过"（关机/睡眠导致的漏跑） */
const MISS_GRACE_MS = 120000;
function missedBy(trigger, nextRunAt, now) {
  return nextRunAt > 0 && now - nextRunAt > MISS_GRACE_MS;
}

/* ---------- 变量插值 ---------- */

function pad2(n) { return n < 10 ? '0' + n : '' + n; }

function buildVars(task, extra) {
  const d = new Date();
  const wd = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const base = {
    date: d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()),
    time: pad2(d.getHours()) + ':' + pad2(d.getMinutes()),
    datetime: d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()),
    weekday: wd[d.getDay()],
    task: task ? String(task.name || '') : '',
    account: '',
    lastResult: task ? String(task.lastResult || '') : ''
  };
  return Object.assign(base, extra || {});
}

function interpolate(text, vars) {
  if (typeof text !== 'string') return text;
  return text.replace(/\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g, function (all, k) {
    return Object.prototype.hasOwnProperty.call(vars || {}, k) ? String(vars[k]) : all;
  });
}

function renderStep(step, vars) {
  const s = Object.assign({}, step);
  ['text', 'name', 'rule', 'url', 'body', 'mode'].forEach(function (k) {
    if (typeof s[k] === 'string') s[k] = interpolate(s[k], vars);
  });
  if (s.match) s.match = { text: interpolate(s.match.text || '', vars), selector: s.match.selector || '' };
  if (s.check) s.check = { text: interpolate(s.check.text || '', vars), selector: s.check.selector || '' };
  if (Array.isArray(s.then)) s.then = s.then.map(function (x) { return renderStep(x, vars); });
  if (Array.isArray(s.else)) s.else = s.else.map(function (x) { return renderStep(x, vars); });
  return s;
}

/* ---------- 模板库（内置，默认停用；导入/启用前可预览） ---------- */

const TEMPLATES = [
  {
    id: 'tpl-daily-brief', name: '每日简报', desc: '每天 08:30 给豆包发一条简报请求（可自行改写内容）',
    trigger: { type: 'daily', time: '08:30' },
    steps: [
      { type: 'sendMessage', text: '早上好，今天是 {{date}} {{weekday}}，请给我一份简短的今日要点提醒。' },
      { type: 'notify', text: '每日简报已发送（{{time}}）' }
    ]
  },
  {
    id: 'tpl-daily-backup', name: '每日会话备份', desc: '每天 22:30 同步保存当前会话列表并通知',
    trigger: { type: 'daily', time: '22:30' },
    steps: [
      { type: 'syncSessions' },
      { type: 'notify', text: '会话已同步备份（{{date}} {{time}}）' }
    ]
  },
  {
    id: 'tpl-account-snapshot', name: '手动账号快照', desc: '手动运行：备份当前登录态快照（名称带日期时间）',
    trigger: { type: 'manual' },
    steps: [
      { type: 'captureAccount', name: '快照-{{date}}-{{time}}' },
      { type: 'notify', text: '账号快照已保存' }
    ]
  },
  {
    id: 'tpl-switch-snapshot', name: '切换账号后自动快照', desc: '事件触发：账号切换完成后自动留一份快照（便于回溯）',
    trigger: { type: 'event', event: 'account-switch' },
    steps: [
      { type: 'captureAccount', name: '切换后-{{date}}-{{time}}' }
    ]
  },
  {
    id: 'tpl-night-theme', name: '夜间深色主题', desc: '每天 21:00 自动切换到深色主题',
    trigger: { type: 'daily', time: '21:00' },
    steps: [{ type: 'applyTheme', mode: 'dark' }]
  },
  {
    id: 'tpl-morning-theme', name: '早晨浅色主题', desc: '每天 08:00 自动切换到浅色主题',
    trigger: { type: 'daily', time: '08:00' },
    steps: [{ type: 'applyTheme', mode: 'light' }]
  },
  {
    id: 'tpl-hourly-break', name: '每小时活动提醒', desc: '每小时提醒起来活动一下（本地通知）',
    trigger: { type: 'interval', minutes: 60 },
    steps: [{ type: 'notify', text: '已连续工作一小时，起来活动一下（{{time}}）' }]
  },
  {
    id: 'tpl-night-dnd', name: '每日免打扰保护', desc: '每天 09:00 打开自动授权免打扰并启用常用规则',
    trigger: { type: 'daily', time: '09:00' },
    steps: [{ type: 'noDisturb', master: true, rule: 'autoApprove' }]
  },
  {
    id: 'tpl-ready-wait', name: '页面就绪检测', desc: '页面注入完成后等待「发送」按钮出现（超时 15 秒，不阻断任务）',
    trigger: { type: 'event', event: 'page-ready' },
    steps: [
      { type: 'waitFor', match: { text: '发送' }, state: 'appear', timeoutMs: 15000, continueOnError: true },
      { type: 'notify', text: '豆包页面已就绪（{{time}}）' }
    ]
  },
  {
    id: 'tpl-weekly-sync', name: '每周会话归档', desc: '每周五 18:00 同步会话并通知',
    trigger: { type: 'weekly', days: [5], time: '18:00' },
    steps: [
      { type: 'syncSessions' },
      { type: 'notify', text: '本周会话已归档（{{date}}）' }
    ]
  }
];

function listTemplates() {
  return TEMPLATES.map(function (t) {
    return { id: t.id, name: t.name, desc: t.desc, trigger: Object.assign({}, t.trigger), steps: JSON.parse(JSON.stringify(t.steps)) };
  });
}

/* ---------- 页面匹配表达式（文本/选择器，供 waitFor 与 condition 复用） ---------- */

function matchExpr(match) {
  const sel = match && match.selector ? JSON.stringify(String(match.selector)) : 'null';
  const txt = match && match.text ? JSON.stringify(String(match.text)) : 'null';
  return '(function(){var sel=' + sel + ',txt=' + txt + ';var found=false;' +
    'if(sel){try{var el=document.querySelector(sel);found=!!el;if(found){var st=null;try{st=getComputedStyle(el);}catch(e){}if(st&&(st.display==="none"||st.visibility==="hidden"))found=false;}}catch(e){found=false;}}' +
    'if(!found&&txt!==null){try{found=String(document.body&&document.body.innerText||"").indexOf(txt)!==-1;}catch(e){found=false;}}' +
    'return !!found;})()';
}

function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

/* ---------- 引擎 ---------- */

class AutomationEngine {
  constructor(opts) {
    opts = opts || {};
    this.getDaemon = opts.getDaemon || function () { return null; };
    this.logger = opts.logger || function () {};
    this.running = new Map(); // id -> {stopped}
    this._webhookTimes = [];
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

  saveFromTemplate(tplId) {
    const tpl = TEMPLATES.find(function (t) { return t.id === tplId; });
    if (!tpl) throw new Error('模板不存在: ' + tplId);
    return this.save({
      name: tpl.name, desc: tpl.desc, trigger: tpl.trigger,
      steps: JSON.parse(JSON.stringify(tpl.steps)), enabled: false
    });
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

  async _checkMatch(page, match) {
    const r = await page.pageEval(matchExpr(match));
    return r === true || r === 'true';
  }

  async _runSteps(steps, ctx, state, results, depth) {
    for (let i = 0; i < steps.length; i++) {
      if (state.stopped) { results.push('已手动停止'); throw new Error('已手动停止'); }
      if (state.deadline && Date.now() > state.deadline) throw new Error('任务超时（timeoutMs=' + state.timeoutMs + '）');
      const step = steps[i];
      try {
        const r = await this.execStep(step, ctx, state);
        results.push('✓ ' + step.type + '：' + r);
      } catch (e) {
        if (e && e.message === '已手动停止') { results.push('已手动停止'); throw e; }
        if (step.continueOnError || state.onError === 'continue') {
          results.push('⚠ ' + step.type + '：' + e.message + '（继续）');
          continue;
        }
        results.push('✗ ' + step.type + '：' + e.message);
        throw e;
      }
      if (depth > 4) throw new Error('条件嵌套过深');
    }
  }

  async execStep(step, ctx, state) {
    const daemon = this.getDaemon();
    const page = daemon ? daemon : null;
    const vars = ctx.vars || {};
    const s = renderStep(step, vars);
    switch (s.type) {
      case 'wait': {
        let ms = Number(s.ms) || 0;
        let capped = false;
        if (state && state.deadline) {
          const remain = state.deadline - Date.now();
          if (ms >= remain) { ms = Math.max(0, remain); capped = true; }
        }
        await sleep(ms);
        if (capped) throw new Error('任务超时（timeoutMs=' + state.timeoutMs + '）');
        return '等待 ' + (Number(s.ms) || 0) + 'ms';
      }
      case 'waitFor': {
        if (!page) throw new Error('守护进程未连接页面');
        const want = s.state !== 'disappear';
        const timeoutMs = Number(s.timeoutMs) || 30000;
        const intervalMs = Number(s.intervalMs) || 500;
        const start = Date.now();
        const deadline = state && state.deadline ? Math.min(start + timeoutMs, state.deadline) : start + timeoutMs;
        const desc = s.match.selector ? '选择器 ' + s.match.selector : '文本「' + String(s.match.text || '').slice(0, 30) + '」';
        let lastErr = '';
        while (true) {
          if (state && state.stopped) throw new Error('已手动停止');
          try {
            const hit = await this._checkMatch(page, s.match);
            if (hit === want) return desc + (want ? ' 已出现' : ' 已消失') + '（' + (Date.now() - start) + 'ms）';
          } catch (e) { lastErr = e && e.message ? e.message : String(e); }
          const remain = deadline - Date.now();
          if (remain <= 0) throw new Error('等待超时（' + desc + (want ? ' 未出现' : ' 未消失') + '，' + timeoutMs + 'ms）' + (lastErr ? '：' + lastErr : ''));
          await sleep(Math.min(intervalMs, remain));
        }
      }
      case 'condition': {
        if (!page) throw new Error('守护进程未连接页面');
        const hit = await this._checkMatch(page, s.check);
        const branch = hit ? (s.then || []) : (s.else || []);
        if (!branch.length) return '条件' + (hit ? '成立' : '不成立') + '（无分支）';
        await this._runSteps(branch, ctx, state || { stopped: false }, ctx.results || [], (ctx.depth || 0) + 1);
        return '条件' + (hit ? '成立' : '不成立') + '，执行 ' + branch.length + ' 步';
      }
      case 'notify': {
        const text = String(s.text || '');
        let res = null;
        try {
          if (page && typeof page.notifyStep === 'function') res = await page.notifyStep(text);
          else if (page && page.notifyUser) res = { desktop: !!(await page.notifyUser(text)), quiet: false, reason: '' };
          else if (page && typeof page.emitNotice === 'function') res = await page.emitNotice({ category: 'automation', text: text });
        } catch (e) { res = null; }
        let note = '';
        if (!res) note = '（通知未发出：守护进程未连接）';
        else if (res.reason === 'disabled') note = '（通知总开关已关闭，未发送）';
        else if (res.reason === 'event-off') note = '（自动化通知已在事件开关中关闭，未发送）';
        else if (res.quiet) note = '（免打扰时段，仅记入面板通知）';
        else if (!res.desktop) note = '（桌面通知不可用，已记入面板通知）';
        else if (res.reason === 'empty') note = '（通知内容为空）';
        return '通知：' + text + note;
      }
      case 'webhook': {
        let u;
        try { u = new URL(String(s.url || '')); } catch (e) { throw new Error('webhook.url 不合法'); }
        if (!(u.protocol === 'https:' || (u.protocol === 'http:' && isLocalHostname(u.hostname)))) throw new Error('webhook.url 必须使用 https（仅本机调试允许 http）');
        const now = Date.now();
        this._webhookTimes = this._webhookTimes.filter(function (t) { return now - t < 60000; });
        if (this._webhookTimes.length >= 30) throw new Error('webhook 触发过于频繁（每分钟最多 30 次）');
        if (this._webhookTimes.length && now - this._webhookTimes[this._webhookTimes.length - 1] < WEBHOOK_MIN_GAP_MS) throw new Error('webhook 触发过于频繁（间隔至少 ' + WEBHOOK_MIN_GAP_MS + 'ms）');
        this._webhookTimes.push(now);
        const timeoutMs = Number(s.timeoutMs) || WEBHOOK_TIMEOUT_MS;
        let res;
        try {
          res = await fetch(u.toString(), {
            method: s.method || 'POST',
            headers: Object.assign({ 'Content-Type': 'application/json' }, s.headers || {}),
            body: (s.method || 'POST') === 'GET' ? undefined : (s.body || '{}'),
            signal: AbortSignal.timeout(timeoutMs),
            redirect: 'error'
          });
        } catch (e) {
          throw new Error('webhook 请求失败：' + (e && e.message ? e.message : e));
        }
        let txt = '';
        try { txt = (await res.text()).slice(0, WEBHOOK_MAX_RESP); } catch (e) { /* ignore */ }
        if (!res.ok) throw new Error('webhook 返回 HTTP ' + res.status);
        return 'webhook HTTP ' + res.status + (txt ? '（' + txt.length + ' 字节）' : '');
      }
      case 'noDisturb': {
        if (!page) throw new Error('守护进程未连接页面');
        await page.pageEval('(function(){var a=window.__DBFLOW__;if(!a)return null;if(' + (s.master === false ? 'false' : 'true') + '){a.setMaster(true);}' +
          (s.rule ? 'a.setRule(' + JSON.stringify(s.rule) + ',true);' : '') +
          (s.all ? 'a.setAll(true);' : '') + 'return a.getState().master;})()');
        return '免打扰已按任务配置';
      }
      case 'sendMessage': {
        if (!page) throw new Error('守护进程未连接页面');
        const r = await page.pageEval('window.__DBFLOW__ ? window.__DBFLOW__.sendMessage(' + JSON.stringify(String(s.text || '')) + ') : null');
        if (r !== true && !(r && r.ok)) throw new Error('页面上没找到输入框/发送按钮（sendMessage 返回 ' + JSON.stringify(r) + '）');
        store.bumpUsage('messages');
        return '已发送消息：' + String(s.text).slice(0, 30);
      }
      case 'switchAccount': {
        if (!page) throw new Error('守护进程未连接页面');
        const r = await page.switchAccount(s.id);
        return '已切换账号：' + (r && r.name ? r.name : s.id);
      }
      case 'captureAccount': {
        if (!page) throw new Error('守护进程未连接页面');
        const r = await page.captureAccount(s.name || '');
        return '已备份账号：' + (r && r.name ? r.name : '');
      }
      case 'applyTheme': {
        if (!page) throw new Error('守护进程未连接页面');
        store.update(function (db) {
          db.theme.takeOver = true;
          if (s.mode) db.theme.mode = s.mode;
        });
        await page.pushTheme();
        return '主题已切换：' + (s.mode || '');
      }
      case 'syncSessions': {
        if (!page) throw new Error('守护进程未连接页面');
        const r = await page.syncSessions();
        return '已同步会话：' + (r && r.count !== undefined ? r.count : 0) + ' 条';
      }
      case 'power': {
        if (!page) throw new Error('守护进程未连接页面');
        const r = page.powerAction(s.action === 'allow' ? 'allow' : 'prevent');
        return '电脑状态：' + (r && r.prevented ? '阻止休眠' : '允许休眠');
      }
      case 'openPanel': {
        if (!page) throw new Error('守护进程未连接页面');
        await page.pageEval('window.__DBFLOW__ && window.__DBFLOW__.openPanel()');
        return '已展开面板';
      }
      default:
        throw new Error('不支持的步骤类型: ' + s.type);
    }
  }

  _ctxFor(task) {
    const d = this.getDaemon();
    let account = '';
    try {
      if (d && d.lastAccountName) account = d.lastAccountName;
      if (!account && store.load().config) account = store.load().config.accountName || '';
    } catch (e) { /* ignore */ }
    return { vars: buildVars(task, { account: account || '默认账号' }), depth: 0 };
  }

  /** dry-run：只做校验与变量渲染，不执行任何页面动作 */
  dryRun(task) {
    const errs = validateTask(task);
    if (errs.length) return { ok: false, errors: errs, plan: [] };
    const norm = normalizeTask(task);
    const ctx = this._ctxFor(norm);
    const plan = [];
    function walk(steps, prefix) {
      steps.forEach(function (st, i) {
        const r = renderStep(st, ctx.vars);
        let d = r.type;
        if (r.text) d += '：' + String(r.text).slice(0, 60);
        if (r.type === 'wait') d += '：' + r.ms + 'ms';
        if (r.type === 'waitFor') d += '：' + JSON.stringify(r.match) + ' ' + r.state + ' ≤' + (r.timeoutMs || 30000) + 'ms';
        if (r.type === 'condition') d += '：' + JSON.stringify(r.check);
        if (r.type === 'webhook') d += '：' + r.method + ' ' + r.url;
        if (r.type === 'switchAccount') d += '：' + r.id;
        if (r.type === 'captureAccount') d += '：' + r.name;
        plan.push((prefix || '') + '#' + (i + 1) + ' ' + d);
        if (r.type === 'condition') {
          walk(r.then || [], (prefix || '') + '#' + (i + 1) + '.then ');
          walk(r.else || [], (prefix || '') + '#' + (i + 1) + '.else ');
        }
      });
    }
    walk(norm.steps, '');
    return { ok: true, errors: [], plan: plan, triggerNext: norm.trigger.type === 'manual' || norm.trigger.type === 'event' ? 0 : nextRunFor(norm.trigger, Date.now()) };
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

    const ctx = this._ctxFor(task);
    const retryCount = (task.retry && Number(task.retry.count)) || 0;
    const retryDelay = (task.retry && Number(task.retry.delayMs)) || 0;
    const maxAttempts = 1 + Math.min(5, Math.max(0, retryCount));
    let allResults = [];
    let ok = false;
    let lastErr = '';
    try {
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        if (flag.stopped) break;
        const state = {
          onError: task.onError || 'stop',
          timeoutMs: Number(task.timeoutMs) || 0,
          deadline: task.timeoutMs ? Date.now() + Number(task.timeoutMs) : 0
        };
        Object.defineProperty(state, 'stopped', { get: function () { return flag.stopped; }, enumerable: true });
        const results = [];
        ctx.results = results;
        const before = allResults.length;
        try {
          if (attempt > 1) {
            this.log('[自动化] 「' + task.name + '」第 ' + attempt + ' 次尝试');
            allResults.push('↻ 重试第 ' + attempt + ' 次');
          }
          this.log('[自动化] 开始运行「' + task.name + '」');
          await this._runSteps(task.steps, ctx, state, results, 0);
          ok = true;
          allResults = allResults.concat(results);
          break;
        } catch (e) {
          lastErr = e && e.message ? e.message : String(e);
          allResults = allResults.concat(results);
          if (flag.stopped) { ok = false; break; }
          if (attempt >= maxAttempts) { ok = false; break; }
          if (retryDelay) {
            const wait = Math.min(retryDelay, Math.max(0, retryDelay));
            let waited = 0;
            while (waited < wait && !flag.stopped) { const step = Math.min(200, wait - waited); await sleep(step); waited += step; }
            if (flag.stopped) break;
          }
        }
      }
    } finally {
      this.running.delete(id);
    }
    const summary = allResults.join(' | ') + (ok ? '' : (lastErr && allResults.length === 0 ? lastErr : ''));
    this.pushLog(id, ok, summary || (ok ? '完成' : '失败'));
    try {
      const d = this.getDaemon();
      if (d && typeof d.afterAutomationRun === 'function') d.afterAutomationRun();
      // v1.9.7：自动化任务失败通知（受通知中心总开关/免打扰时段/automation 事件开关控制）
      if (!ok && d && typeof d.emitNotice === 'function') {
        d.emitNotice({ category: 'automation', text: '自动化任务「' + task.name + '」失败：' + String(lastErr || summary || '未知错误').slice(0, 100), key: 'task-fail:' + task.id, throttleMs: 30000 }).catch(function () {});
      }
    } catch (e) { /* ignore */ }
    if (task.trigger && task.trigger.type !== 'manual' && task.trigger.type !== 'event' && task.enabled) {
      store.update(function (db) {
        const t = db.automations.find(function (x) { return x.id === id; });
        if (t) t.nextRunAt = nextRunFor(t.trigger, Date.now());
      });
    }
    this.log('[自动化] 「' + task.name + '」' + (ok ? '完成' : '失败') + '：' + summary.slice(0, 120));
    return { ok: ok, summary: summary, results: allResults };
  }

  stop(id) {
    const flag = this.running.get(id);
    if (flag) { flag.stopped = true; return true; }
    return false;
  }

  /** 事件触发 */
  async emitEvent(name) {
    if (EVENT_NAMES.indexOf(name) === -1) return 0;
    const due = this.list().filter(function (t) {
      return t.enabled && t.trigger && t.trigger.type === 'event' && t.trigger.event === name;
    });
    for (const t of due) {
      this.runTask(t.id).catch(function () {});
    }
    return due.length;
  }

  /** 定时器：每 tick 检查到期任务（daemon 每 ~700ms 调一次）；支持错过补偿 */
  async tick() {
    const now = Date.now();
    const due = this.list().filter(function (t) {
      return t.enabled && t.trigger && ['interval', 'daily', 'weekly', 'monthly'].indexOf(t.trigger.type) !== -1 &&
        t.nextRunAt && t.nextRunAt <= now;
    });
    for (const t of due) {
      const missed = missedBy(t.trigger, t.nextRunAt, now);
      const policy = t.trigger.missPolicy === 'run-once' ? 'run-once' : 'skip';
      const scheduledAt = t.nextRunAt;
      // 先推进 nextRunAt 防止重复触发
      store.update(function (db) {
        const x = db.automations.find(function (a) { return a.id === t.id; });
        if (x) x.nextRunAt = nextRunFor(x.trigger, Date.now());
      });
      if (missed && policy === 'skip') {
        this.pushLog(t.id, true, '错过触发时间（已按 skip 策略跳过，原定 ' + new Date(scheduledAt).toLocaleString() + '）');
        continue;
      }
      if (missed && policy === 'run-once') {
        this.pushLog(t.id, true, '错过触发时间，按 run-once 策略补跑一次');
      }
      this.runTask(t.id).catch(function () {});
    }
  }

  /* ---------- 导出 / 导入 / 预览 ---------- */

  exportBundle(ids) {
    const all = this.list();
    const picked = ids && ids.length ? all.filter(function (t) { return ids.indexOf(t.id) !== -1; }) : all;
    return {
      format: 'dbflow-automation/v2',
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

  /** 导入预览：只校验与比对，不落盘 */
  previewImport(tasks) {
    const existing = this.list();
    const out = { total: (tasks || []).length, add: [], invalid: [], duplicates: [] };
    (tasks || []).forEach(function (raw) {
      const errs = validateTask(raw);
      if (errs.length) { out.invalid.push({ name: (raw && raw.name) || '(未命名)', errors: errs }); return; }
      const id = raw.id || '';
      if (id && existing.some(function (t) { return t.id === id; })) {
        out.duplicates.push({ name: raw.name, id: id, reason: '相同 ID 已存在，未覆盖' });
        return;
      }
      const norm = normalizeTask(raw);
      out.add.push({
        id: norm.id, name: norm.name, desc: norm.desc,
        trigger: norm.trigger, stepTypes: norm.steps.map(function (s) { return s.type; }),
        timeoutMs: norm.timeoutMs || 0, retry: norm.retry || null, onError: norm.onError || 'stop'
      });
    });
    return out;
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

  /* ---------- 发现（GitHub / Gitee / 通用 HTTP） ---------- */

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
        const txt = await fetchLimitedText(api, { headers: { 'User-Agent': 'dbflow', Accept: 'application/vnd.github+json' } });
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

/** 中队/内网地址不允许（非本机） */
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

module.exports = {
  AutomationEngine: AutomationEngine,
  validateTask: validateTask,
  normalizeTask: normalizeTask,
  nextRunFor: nextRunFor,
  uid: uid,
  EVENT_NAMES: EVENT_NAMES,
  TEMPLATES: TEMPLATES,
  listTemplates: listTemplates,
  interpolate: interpolate,
  buildVars: buildVars,
  missedBy: missedBy,
  MISS_GRACE_MS: MISS_GRACE_MS
};
