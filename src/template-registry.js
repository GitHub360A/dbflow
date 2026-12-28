'use strict';
/**
 * DBFlow / 豆Flow 官方任务模板库 + 校验清单（v2.4.0）
 *
 * 底线：
 *  - 官方精选 JSON（docs/templates/official-templates.json）由本模块生成并逐字节校验；
 *  - 模板只含声明式白名单步骤，绝不接受远程执行代码类步骤（eval/script/shell/exec/任意 JS）；
 *  - 禁用 power / switchAccount / webhook 三类高风险步骤（系统电源、硬编码账号 ID、远程请求）；
 *  - 所有模板创建后默认停用，导入仍需预览与二次确认。
 */

const crypto = require('crypto');

const CATALOG_VERSION = '1.0.0';
const CATALOG_SCHEMA = 'dbflow.template-catalog/v1';
const CATEGORIES = ['daily', 'backup', 'theme', 'reminder', 'event', 'safety'];

const SAFE_STEP_TYPES = [
  'noDisturb', 'sendMessage', 'captureAccount', 'applyTheme',
  'syncSessions', 'wait', 'waitFor', 'condition', 'notify', 'openPanel'
];
const BLOCKED_STEP_TYPES = ['power', 'switchAccount', 'webhook'];
const ALLOWED_VARS = ['{{date}}', '{{time}}', '{{weekday}}', '{{task}}', '{{account}}', '{{lastResult}}'];

// 禁止任何可执行代码/系统命令/原型污染字段出现在模板或其嵌套步骤中
const FORBIDDEN_KEYS = new Set([
  'code', 'script', 'js', 'javascript', 'shell', 'cmd', 'command', 'exec', 'eval',
  'fn', 'func', 'function', 'expression', 'spawn', 'binary', 'require', 'import',
  'module', 'payload', 'process', 'constructor', 'prototype', '__proto__'
]);
const CODE_MARKERS = [
  'javascript:', 'data:text/html', '<script', 'eval(', 'new function', 'function(',
  'require(', 'child_process', 'powershell', 'cmd.exe', 'cmd /c', 'os.system',
  'process.env', '__proto__', 'constructor', 'xmlhttprequest', 'websocket(',
  'fetch(', 'document.cookie', 'localstorage', 'indexeddb'
];
const TPL_ID_RE = /^tpl-[a-z0-9-]{3,48}$/;
const MAX_STEPS = 12;
const MAX_TOTAL_TEXT = 8000;

const OFFICIAL_CATALOG = [
  {
    id: 'tpl-daily-brief', name: '每日简报', nameEn: 'Daily brief',
    desc: '每天 08:30 给豆包发一条简报请求（可自行改写内容）',
    descEn: 'At 08:30 daily, send a short brief request to Doubao (edit the text as you like)',
    category: 'daily',
    trigger: { type: 'daily', time: '08:30' },
    steps: [
      { type: 'sendMessage', text: '早上好，今天是 {{date}} {{weekday}}，请给我一份简短的今日要点提醒。' },
      { type: 'notify', text: '每日简报已发送（{{time}}）' }
    ]
  },
  {
    id: 'tpl-daily-backup', name: '每日会话备份', nameEn: 'Daily chat backup',
    desc: '每天 22:30 同步保存当前会话列表并通知',
    descEn: 'At 22:30 daily, sync/save the current chat list and notify',
    category: 'backup',
    trigger: { type: 'daily', time: '22:30' },
    steps: [
      { type: 'syncSessions' },
      { type: 'notify', text: '会话已同步备份（{{date}} {{time}}）' }
    ]
  },
  {
    id: 'tpl-account-snapshot', name: '手动账号快照', nameEn: 'Manual account snapshot',
    desc: '手动运行：备份当前登录态快照（名称带日期时间）',
    descEn: 'Manual: back up the current sign-in state with date/time in the label',
    category: 'backup',
    trigger: { type: 'manual' },
    steps: [
      { type: 'captureAccount', name: '快照-{{date}}-{{time}}' },
      { type: 'notify', text: '账号快照已保存' }
    ]
  },
  {
    id: 'tpl-switch-snapshot', name: '切换账号后自动快照', nameEn: 'Snapshot after account switch',
    desc: '事件触发：账号切换完成后自动留一份快照（便于回溯）',
    descEn: 'Event-driven: save a snapshot after an account switch completes',
    category: 'event',
    trigger: { type: 'event', event: 'account-switch' },
    steps: [
      { type: 'captureAccount', name: '切换后-{{date}}-{{time}}' }
    ]
  },
  {
    id: 'tpl-night-theme', name: '夜间深色主题', nameEn: 'Night dark theme',
    desc: '每天 21:00 自动切换到深色主题',
    descEn: 'At 21:00 daily, switch to the dark theme',
    category: 'theme',
    trigger: { type: 'daily', time: '21:00' },
    steps: [{ type: 'applyTheme', mode: 'dark' }]
  },
  {
    id: 'tpl-morning-theme', name: '早晨浅色主题', nameEn: 'Morning light theme',
    desc: '每天 08:00 自动切换到浅色主题',
    descEn: 'At 08:00 daily, switch to the light theme',
    category: 'theme',
    trigger: { type: 'daily', time: '08:00' },
    steps: [{ type: 'applyTheme', mode: 'light' }]
  },
  {
    id: 'tpl-hourly-break', name: '每小时活动提醒', nameEn: 'Hourly stretch reminder',
    desc: '每小时提醒起来活动一下（本地通知）',
    descEn: 'Hourly local reminder to take a break and move around',
    category: 'reminder',
    trigger: { type: 'interval', minutes: 60 },
    steps: [{ type: 'notify', text: '已连续工作一小时，起来活动一下（{{time}}）' }]
  },
  {
    id: 'tpl-night-dnd', name: '每日免打扰保护', nameEn: 'Daily auto-approve protection',
    desc: '每天 09:00 打开自动授权免打扰并启用常用规则',
    descEn: 'At 09:00 daily, enable auto-approve with the standard rule',
    category: 'safety',
    trigger: { type: 'daily', time: '09:00' },
    steps: [{ type: 'noDisturb', master: true, rule: 'autoApprove' }]
  },
  {
    id: 'tpl-ready-wait', name: '页面就绪检测', nameEn: 'Page-ready check',
    desc: '页面注入完成后等待「发送」按钮出现（超时 15 秒，不阻断任务）',
    descEn: 'After injection, wait up to 15s for the Send button without blocking the task',
    category: 'event',
    trigger: { type: 'event', event: 'page-ready' },
    steps: [
      { type: 'waitFor', match: { text: '发送' }, state: 'appear', timeoutMs: 15000, continueOnError: true },
      { type: 'notify', text: '豆包页面已就绪（{{time}}）' }
    ]
  },
  {
    id: 'tpl-weekly-sync', name: '每周会话归档', nameEn: 'Weekly chat archive',
    desc: '每周五 18:00 同步会话并通知',
    descEn: 'Every Friday at 18:00, sync chats and notify',
    category: 'backup',
    trigger: { type: 'weekly', days: [5], time: '18:00' },
    steps: [
      { type: 'syncSessions' },
      { type: 'notify', text: '本周会话已归档（{{date}}）' }
    ]
  }
];

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  return '{' + Object.keys(value).sort().map(function (k) {
    return JSON.stringify(k) + ':' + canonicalJson(value[k]);
  }).join(',') + '}';
}

function catalogPayload(templates) {
  return {
    version: CATALOG_VERSION,
    schema: CATALOG_SCHEMA,
    templates: (templates || OFFICIAL_CATALOG).slice().sort(function (a, b) {
      return String(a && a.id || '').localeCompare(String(b && b.id || ''));
    })
  };
}

function catalogSha256(templates) {
  return crypto.createHash('sha256').update(canonicalJson(catalogPayload(templates)), 'utf8').digest('hex');
}

function walkStrings(node, path, onString, onKey) {
  if (typeof node === 'string') { onString(node, path); return; }
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    node.forEach(function (v, i) { walkStrings(v, path + '[' + i + ']', onString, onKey); });
    return;
  }
  Object.keys(node).forEach(function (k) {
    onKey(k, path + '.' + k);
    walkStrings(node[k], path + '.' + k, onString, onKey);
  });
}

function checkSafetyStrings(tpl, errors) {
  walkStrings(tpl, 'template', function (val, path) {
    const low = String(val).toLowerCase();
    for (let i = 0; i < CODE_MARKERS.length; i++) {
      if (low.indexOf(CODE_MARKERS[i]) !== -1) {
        errors.push(path + ' 含禁止的代码/命令片段: ' + CODE_MARKERS[i]);
      }
    }
    const vars = String(val).match(/\{\{[^{}]*\}\}/g) || [];
    vars.forEach(function (v) {
      if (ALLOWED_VARS.indexOf(v) === -1) errors.push(path + ' 含未授权变量: ' + v);
    });
  }, function (key, path) {
    if (FORBIDDEN_KEYS.has(key.toLowerCase())) errors.push(path + ' 为禁止字段（可执行代码/命令）: ' + key);
  });
}

function checkStepAllowlist(steps, path, errors, count) {
  if (!Array.isArray(steps)) { errors.push(path + ' 需为数组'); return; }
  steps.forEach(function (s, i) {
    const p = path + '[' + i + ']';
    if (!s || typeof s !== 'object' || Array.isArray(s)) { errors.push(p + ' 必须是对象'); return; }
    count.n++;
    if (BLOCKED_STEP_TYPES.indexOf(s.type) !== -1) {
      errors.push(p + '.type 为禁用高风险步骤: ' + s.type);
    } else if (SAFE_STEP_TYPES.indexOf(s.type) === -1) {
      errors.push(p + '.type 不在官方模板安全白名单内: ' + (s && s.type));
    }
    if (s.type === 'condition') {
      checkStepAllowlist(s.then, p + '.then', errors, count);
      if (s.else !== undefined) checkStepAllowlist(s.else, p + '.else', errors, count);
    }
  });
}

/**
 * 校验单个模板；返回 { ok, errors, warnings, normalized }，绝不执行模板内容。
 * official=true 时额外校验双语字段与官方 ID 规范。
 */
function checkTemplate(tpl, opts) {
  opts = opts || {};
  const official = opts.official !== false;
  const errors = [];
  const warnings = [];
  if (!tpl || typeof tpl !== 'object' || Array.isArray(tpl)) {
    return { ok: false, errors: ['模板必须是对象'], warnings: warnings, normalized: null };
  }
  if (official) {
    if (typeof tpl.id !== 'string' || !TPL_ID_RE.test(tpl.id)) errors.push('id 需匹配 ^tpl-[a-z0-9-]{3,48}$');
    ['name', 'nameEn', 'desc', 'descEn'].forEach(function (k) {
      if (typeof tpl[k] !== 'string' || !tpl[k].trim() || tpl[k].length > (k.indexOf('desc') === 0 ? 400 : 100)) {
        errors.push(k + ' 需为 1~' + (k.indexOf('desc') === 0 ? 400 : 100) + ' 字符的非空字符串');
      }
    });
    if (CATEGORIES.indexOf(tpl.category) === -1) errors.push('category 必须是 ' + CATEGORIES.join('/'));
  } else {
    if (typeof tpl.name !== 'string' || !tpl.name.trim() || tpl.name.length > 100) errors.push('缺少合法 name');
    if (tpl.desc !== undefined && (typeof tpl.desc !== 'string' || tpl.desc.length > 400)) errors.push('desc 需为不超过 400 字符的字符串');
  }
  checkSafetyStrings(tpl, errors);

  const count = { n: 0 };
  checkStepAllowlist(tpl.steps, 'steps', errors, count);
  if (count.n > MAX_STEPS) errors.push('步骤数不能超过 ' + MAX_STEPS);

  let totalText = 0;
  walkStrings(tpl.steps || [], 'steps', function (val) { totalText += val.length; }, function () {});
  if (totalText > MAX_TOTAL_TEXT) errors.push('模板文本总量不能超过 ' + MAX_TOTAL_TEXT + ' 字符');

  let normalized = null;
  try {
    const auto = require('./automation');
    const errs = auto.validateTask(tpl);
    errs.forEach(function (e) { errors.push('engine: ' + e); });
    normalized = auto.normalizeTask(tpl);
    normalized.enabled = false; // 官方模板创建后永远默认停用
    if (official && canonicalJson(normalized.trigger) !== canonicalJson(tpl.trigger)) {
      errors.push('trigger 含未知或被归一化的字段（须显式声明）');
    }
    if (official && canonicalJson(normalized.steps) !== canonicalJson(tpl.steps)) {
      errors.push('steps 含未知或被归一化的字段（须显式声明）');
    }
  } catch (e) {
    errors.push('引擎校验不可用: ' + (e && e.message ? e.message : e));
  }
  if (official && normalized && normalized.enabled !== false) errors.push('官方模板必须默认停用');
  if (errors.length) warnings.push('校验未通过：该模板不得导入或启用');
  return { ok: errors.length === 0, errors: errors, warnings: warnings, normalized: normalized };
}

/** 校验整份官方模板目录（ID 唯一性 + 逐条模板校验 + 规范 SHA-256） */
function checkCatalog(templates) {
  const list = Array.isArray(templates) ? templates : OFFICIAL_CATALOG;
  const errors = [];
  const seen = new Set();
  const results = [];
  list.forEach(function (tpl, i) {
    const r = checkTemplate(tpl, { official: true });
    if (!r.ok) r.errors.forEach(function (e) { errors.push('[' + i + '] ' + (tpl && tpl.id || '?') + ': ' + e); });
    const id = tpl && tpl.id;
    if (typeof id === 'string') {
      if (seen.has(id)) errors.push('重复模板 ID: ' + id);
      seen.add(id);
    }
    results.push({ id: id, ok: r.ok, errors: r.errors });
  });
  if (!list.length) errors.push('模板目录不能为空');
  return {
    ok: errors.length === 0,
    count: list.length,
    errors: errors,
    results: results,
    version: CATALOG_VERSION,
    schema: CATALOG_SCHEMA,
    sha256: catalogSha256(list),
    canonical: catalogPayload(list)
  };
}

/** 面板展示用本地化列表 */
function listOfficialTemplates(lang) {
  const en = lang === 'en';
  return OFFICIAL_CATALOG.map(function (t) {
    return {
      id: t.id,
      name: en ? t.nameEn : t.name,
      nameEn: t.nameEn,
      desc: en ? t.descEn : t.desc,
      descEn: t.descEn,
      category: t.category,
      trigger: Object.assign({}, t.trigger),
      steps: JSON.parse(JSON.stringify(t.steps)),
      verified: true
    };
  });
}

function getOfficialTemplate(id) {
  return OFFICIAL_CATALOG.find(function (t) { return t.id === id; }) || null;
}

/** 只读预览：官方模板或自定义模板 JSON，返回校验结果、步骤摘要与默认停用的归一化任务 */
function previewTemplate(input) {
  const isId = typeof input === 'string' || (input && typeof input.templateId === 'string');
  const tpl = isId ? getOfficialTemplate(typeof input === 'string' ? input : input.templateId)
    : (input && input.template ? input.template : input);
  if (!tpl) return { ok: false, errors: ['模板不存在或格式无效'], warnings: [], enabled: false, steps: [] };
  const r = checkTemplate(tpl, { official: isId });
  const steps = (Array.isArray(tpl.steps) ? tpl.steps : []).map(function (s) {
    return { type: s && s.type, detail: s && (s.text || s.name || (s.match && (s.match.text || s.match.selector)) || (s.check && (s.check.text || s.check.selector)) || s.mode || s.rule || s.ms || '') };
  });
  return {
    ok: r.ok,
    errors: r.errors,
    warnings: r.warnings,
    templateId: isId ? (typeof input === 'string' ? input : input.templateId) : '',
    name: tpl.name || '', nameEn: tpl.nameEn || '', desc: tpl.desc || '', descEn: tpl.descEn || '',
    enabled: false,
    task: r.normalized,
    steps: steps
  };
}

function checklistSummary() {
  return {
    version: CATALOG_VERSION,
    schema: CATALOG_SCHEMA,
    sha256: catalogSha256(OFFICIAL_CATALOG),
    count: OFFICIAL_CATALOG.length,
    safeStepTypes: SAFE_STEP_TYPES.slice(),
    blockedStepTypes: BLOCKED_STEP_TYPES.slice(),
    allowedVars: ALLOWED_VARS.slice(),
    forbiddenKeys: Array.from(FORBIDDEN_KEYS).sort(),
    codeMarkers: CODE_MARKERS.slice(),
    maxSteps: MAX_STEPS,
    maxTotalText: MAX_TOTAL_TEXT,
    defaultDisabled: true
  };
}

module.exports = {
  CATALOG_VERSION: CATALOG_VERSION,
  CATALOG_SCHEMA: CATALOG_SCHEMA,
  CATEGORIES: CATEGORIES,
  SAFE_STEP_TYPES: SAFE_STEP_TYPES,
  BLOCKED_STEP_TYPES: BLOCKED_STEP_TYPES,
  ALLOWED_VARS: ALLOWED_VARS,
  FORBIDDEN_KEYS: Array.from(FORBIDDEN_KEYS),
  CODE_MARKERS: CODE_MARKERS,
  OFFICIAL_CATALOG: OFFICIAL_CATALOG,
  canonicalJson: canonicalJson,
  catalogPayload: catalogPayload,
  catalogSha256: catalogSha256,
  checkTemplate: checkTemplate,
  checkCatalog: checkCatalog,
  listOfficialTemplates: listOfficialTemplates,
  getOfficialTemplate: getOfficialTemplate,
  previewTemplate: previewTemplate,
  checklistSummary: checklistSummary
};
