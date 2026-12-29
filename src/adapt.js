'use strict';
/**
 * DBFlow · 豆包版本升级适配自检（只读，不改页面、不发消息、不启动/关闭任何进程）
 *
 * 设计目标：豆包每次升级后，一条 `dbflow adapt` 就能给出核心 DOM 选择器、
 * CDP 端口、面板注入与自动追问信号的命中报告；守护注入成功时也会自动记录
 * 版本指纹，版本变化写入审计，便于第一时间发现适配退化。
 */

const fs = require('fs');
const path = require('path');

// 与 src/inject.js 中的选择器保持一致；升级后若某项掉到 0，即定位到需要更新的分支
const SELECTOR_GROUPS = [
  {
    key: 'composer',
    label: '输入框',
    selectors: [
      '[data-testid="chat_input_input"] [contenteditable="true"]',
      '[data-testid="chat_input_input"][contenteditable="true"]',
      'textarea',
      '[contenteditable="true"]',
      'input[type="text"]'
    ]
  },
  {
    key: 'sendButton',
    label: '发送按钮',
    optional: true,
    selectors: ['[data-testid="chat_input_send_button"]', 'button[aria-label*="发送"]']
  },
  {
    key: 'stopButton',
    label: '停止按钮',
    optional: true,
    selectors: ['button[aria-label*="停止"]', '[data-testid*="stop"]', '[data-testid="chat_input_local_break_button"]']
  },
  {
    key: 'messageNodes',
    label: '消息节点',
    selectors: ['[data-message-role]', '.message-item']
  },
  {
    key: 'chatLinks',
    label: '会话链接',
    selectors: ['a[href*="/chat/"]']
  },
  {
    key: 'pendingBadge',
    label: '待确认标记',
    optional: true,
    selectors: ['[data-testid="conversation-list-v2-status-pending-confirmation"]']
  },
  {
    key: 'sidebarLoading',
    label: '任务进行中指示',
    optional: true,
    selectors: ['[data-testid="conversation-list-v2-status-loading"]', '[aria-busy="true"]', '[class*="generating"]']
  }
];

const PROBE_EXPR = `(function(){
  function q(s){ try { return document.querySelectorAll(s).length; } catch(e){ return -1; } }
  function vis(el){ var r=el.getBoundingClientRect(); return r.width>0&&r.height>0&&getComputedStyle(el).visibility!=='hidden'; }
  var host = document.querySelector('#dbflow-host');
  var sels = __SELECTORS__;
  var groups = {};
  for (var g=0; g<sels.length; g++) {
    var item = sels[g];
    groups[item.key] = item.selectors.map(function(s){ return [s, q(s)]; });
  }
  var composerSels = groups.composer;
  var visibleComposer = 0;
  for (var i=0;i<composerSels.length;i++) {
    var ls = document.querySelectorAll(composerSels[i][0]);
    for (var j=0;j<ls.length;j++) {
      if (ls[j].closest && ls[j].closest('#dbflow-host')) continue;
      if (vis(ls[j])) visibleComposer++;
    }
  }
  // v1.10.11：对话区是否有正文（用于区分「新对话/空会话」与「消息节点选择器失效」）
  var transcriptLen = -1;
  try {
    var sc = document.querySelector('[class*="v_list_scroller"]') || document.querySelector('[data-testid="message-list"]') || document.getElementById('transcript');
    if (sc) transcriptLen = String(sc.textContent || '').replace(/\\s+/g, '').length;
  } catch (e) { transcriptLen = -1; }
  return {
    href: location.href.slice(0, 160),
    ua: navigator.userAgent.slice(0, 160),
    ready: document.readyState,
    htmlLen: (document.documentElement && document.documentElement.outerHTML || '').length,
    bodyLen: (document.body && document.body.innerText || '').length,
    transcriptLen: transcriptLen,
    host: !!host,
    dbflow: !!(window.__DBFLOW__ && window.__DBFLOW__.version),
    dbflowVersion: window.__DBFLOW__ ? window.__DBFLOW__.version : null,
    dbflowApi: window.__DBFLOW__ ? Object.keys(window.__DBFLOW__).filter(function(k){return /Resume|Pending|Composer|Running|Open|Ping|AutoEnhance/i.test(k)}) : [],
    groups: groups,
    visibleComposer: visibleComposer
  };
})()`;

/** 将 /json/version 的 Browser 字段解析成可读的豆包/Chromium 版本指纹 */
function parseBrowserVersion(browser) {
  const s = String(browser || '');
  const m = s.match(/(\d+\.\d+\.\d+\.\d+)/);
  return {
    raw: s,
    chromium: m ? m[1] : null
  };
}

/** 对对话页评分：核心项 输入框(可见)/消息节点/会话链接/面板注入 必须命中；
 *  发送/停止/待确认/进行中指示属于按状态才出现的观测项，不参与等级判定。 */
function scorePage(probe) {
  const checks = [];
  let missingCore = 0;
  const notes = [];
  // v1.10.11：新对话/空会话本来就没有消息节点（transcriptLen 为 0 或没有对话容器）——此时消息节点未校验，
  // 不按「选择器失效」处理，避免刚打开豆包空对话就误报 missing；有正文却一个消息节点都没有才算失效。
  const transcriptLen = probe && probe.transcriptLen !== undefined ? Number(probe.transcriptLen) : NaN;
  const emptyChat = !Number.isNaN(transcriptLen) && transcriptLen <= 0;
  for (const g of SELECTOR_GROUPS) {
    const list = (probe && probe.groups && probe.groups[g.key]) || [];
    const hits = list.filter(x => Array.isArray(x) && x[1] > 0);
    const skipEmpty = g.key === 'messageNodes' && emptyChat && hits.length === 0;
    const ok = skipEmpty || (hits.length > 0 && (g.key !== 'composer' || (probe && probe.visibleComposer > 0)));
    if (skipEmpty) notes.push('当前对话暂无消息，消息节点本次未校验');
    else if (!ok) {
      if (g.optional) notes.push(g.label + ' 当前未出现（按需显示，属正常）');
      else missingCore++;
    }
    checks.push({
      key: g.key, label: g.label, ok: ok, optional: !!g.optional, skipped: skipEmpty,
      total: list.length, hit: hits.length,
      visibleComposer: g.key === 'composer' ? ((probe && probe.visibleComposer) || 0) : undefined,
      selectors: list.map(x => ({ selector: x[0], count: x[1] }))
    });
  }
  const injected = !!(probe && probe.host && probe.dbflow);
  if (!injected) missingCore++;
  // 页面空白 / 尚未渲染完成 / 无正文：不能据此判定选择器失效（常见于刚启动、仍在加载或渲染异常）
  const blank = !probe || probe.ready !== 'complete' || !(Number(probe.htmlLen) > 50) || Number(probe.bodyLen || 0) === 0;
  if (blank) notes.push('页面空白或尚未渲染完成');
  const level = blank ? 'blank' : ((missingCore > 0 || !injected) ? 'missing' : 'ok');
  return {
    level: level,
    blank: blank,
    emptyChat: emptyChat,
    injected: injected,
    dbflowVersion: (probe && probe.dbflowVersion) || null,
    dbflowApi: (probe && probe.dbflowApi) || [],
    visibleComposer: (probe && probe.visibleComposer) || 0,
    missingCore: missingCore,
    notes: notes,
    checks: checks
  };
}

/** 后台页（如 doubao://doubao-background）没有聊天 DOM，不参与适配评分 */
function isBackgroundPage(url) {
  const u = String(url || '').toLowerCase();
  return u.includes('doubao-background') || u.includes('background.html') || u === 'about:blank';
}

/** v2.5.1：豆包创作页（/chat/creation）没有对话输入框与消息流，不参与核心选择器评分 */
function isNonChatPage(url) {
  return /\/chat\/creation(?:[/?#]|$)/i.test(String(url || ''));
}

/** 汇总多页探测结果并给出可执行建议 */
function buildSummary(report) {
  const pages = report.pages || [];
  const scored = pages.filter(p => p.score);
  const advice = [];
  const skipped = (report.pages || []).filter(p => p.skipped).length;
  const unresponsive = (report.pages || []).filter(p => p.error).length;
  const blank = scored.filter(p => p.score.blank).length;
  if (!report.cdpOk) {
    advice.push('CDP 端口不可连接：请从桌面「豆包」快捷方式重开豆包（Launch-Doubao.vbs 会带 --remote-debugging-port=9222）。');
  } else if (scored.length === 0 && unresponsive > 0) {
    advice.push('对话页没有响应 CDP 探测（可能仍在加载或渲染异常）：稍等后重试；若持续，请从桌面「豆包」快捷方式重开豆包。');
  } else if (scored.length === 0) {
    advice.push(skipped ? '当前只有后台页/非对话页（如创作页），没有打开的对话页；打开一个豆包对话后再复测。' : '没有可探测的豆包页面，先打开一个对话页再复测。');
  } else if (blank === scored.length) {
    advice.push('对话页为空白或尚未渲染完成：稍等后重试；若持续空白，请从桌面「豆包」快捷方式重开豆包。');
  }
  const bad = scored.filter(p => p.score.level === 'missing' && !p.score.blank);
  if (bad.length) {
    const keys = new Set();
    bad.forEach(p => p.score.checks.filter(c => !c.ok && !c.optional).forEach(c => keys.add(c.key)));
    for (const k of keys) {
      const g = SELECTOR_GROUPS.find(x => x.key === k);
      advice.push('核心选择器组「' + (g ? g.label : k) + '」未命中：对照 docs/DOUBAO-UPGRADE-PLAYBOOK.md 更新 src/inject.js 后重新打包。');
    }
    if (bad.some(p => !p.score.injected)) advice.push('面板未注入：确认豆Flow 守护在线（dbflow serve / --companion），并查看 logs/launcher.log。');
  }
  const versions = new Set(scored.map(p => p.score.dbflowVersion).filter(Boolean));
  if (versions.size > 1) advice.push('页面面板版本不一致（' + Array.from(versions).join(', ') + '）：重启豆Flow 守护以统一注入。');
  const goodPages = scored.filter(p => p.score.level === 'ok').length;
  // v2.5.1：只有后台页/创作页被跳过、且无未响应页时记 skipped（由守护静默留证，不伪造 ok 也不误弹通知）
  const onlySkipped = report.cdpOk && scored.length === 0 && skipped > 0 && unresponsive === 0;
  const level = (report.cdpOk && goodPages > 0 && bad.length === 0) ? 'ok' : (onlySkipped ? 'skipped' : 'missing');
  return { level: level, pages: scored.length, okPages: scored.filter(p => p.score.level === 'ok').length,
    skippedBackground: skipped, unresponsive: unresponsive, blank: blank, advice: advice };
}

async function fetchJson(url, timeoutMs) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs || 5000);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    if (!r.ok) return null;
    return await r.json();
  } catch (e) { return null; }
  finally { clearTimeout(t); }
}

async function evaluateOnce(wsUrl, expr, timeoutMs) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = () => rej(new Error('WebSocket error'));
  });
  try {
    return await new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('evaluate timeout')), timeoutMs || 8000);
      ws.onmessage = ev => {
        let m;
        try { m = JSON.parse(ev.data); } catch (e) { return; }
        if (m.id === 1) { clearTimeout(t); res(m); }
      };
      ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: expr, returnByValue: true, awaitPromise: false } }));
    });
  } finally {
    try { ws.close(); } catch (e) { /* ignore */ }
  }
}

/** 只读采集：CDP 版本 + 所有页面 DOM 命中与注入状态 */
async function probeAll(port) {
  const cdp = Number(port) || 9222;
  const version = await fetchJson('http://127.0.0.1:' + cdp + '/json/version', 4000);
  const list = await fetchJson('http://127.0.0.1:' + cdp + '/json/list', 4000);
  const report = {
    at: new Date().toISOString(),
    cdpPort: cdp,
    cdpOk: !!version,
    browser: version ? parseBrowserVersion(version.Browser) : null,
    pages: []
  };
  if (Array.isArray(list)) {
    const expr = PROBE_EXPR.replace('__SELECTORS__', JSON.stringify(SELECTOR_GROUPS));
    for (const t of list.filter(x => x.type === 'page' && x.webSocketDebuggerUrl)) {
      const bg = isBackgroundPage(t.url);
      const nonChat = !bg && isNonChatPage(t.url);
      const item = { title: t.title || '', url: String(t.url || '').slice(0, 160), probe: null, score: null,
        error: null, skipped: bg || nonChat, skipReason: bg ? 'background' : (nonChat ? 'non-chat' : '') };
      if (item.skipped) { report.pages.push(item); continue; }
      try {
        const out = await evaluateOnce(t.webSocketDebuggerUrl, expr, 8000);
        const val = out && out.result && out.result.result && out.result.result.value;
        if (!val) item.error = 'empty-eval-result';
        else { item.probe = val; item.score = scorePage(val); }
      } catch (e) { item.error = e.message; }
      report.pages.push(item);
    }
  }
  report.summary = buildSummary(report);
  return report;
}

/** 写适配报告；仅当版本指纹或适配等级变化时追加审计，避免刷屏 */
function saveReport(report, dataDir) {
  const dir = dataDir || path.join(process.env.APPDATA || '', 'DBFlow');
  if (!dir) return { ok: false, reason: 'no-data-dir' };
  try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { return { ok: false, reason: e.message }; }
  const logs = path.join(dir, 'logs');
  const audit = path.join(dir, 'audit');
  try { fs.mkdirSync(logs, { recursive: true }); fs.mkdirSync(audit, { recursive: true }); } catch (e) { return { ok: false, reason: e.message }; }
  const reportFile = path.join(logs, 'adapt-report.json');
  const auditFile = path.join(audit, 'doubao-version.jsonl');
  let prev = null;
  try { prev = JSON.parse(fs.readFileSync(reportFile, 'utf8')); } catch (e) { prev = null; }
  const browser = report.browser ? report.browser.raw : '';
  const level = report.summary ? report.summary.level : 'unknown';
  const changed = !prev || (prev.browser && prev.browser.raw) !== browser || (prev.summary && prev.summary.level) !== level;
  try { fs.writeFileSync(reportFile, JSON.stringify(report, null, 2)); } catch (e) { return { ok: false, reason: e.message }; }
  if (changed) {
    const line = JSON.stringify({ at: report.at, browser: browser, chromium: report.browser && report.browser.chromium,
      level: level, cdpOk: report.cdpOk, pages: report.summary && report.summary.pages, okPages: report.summary && report.summary.okPages }) + '\n';
    try { fs.appendFileSync(auditFile, line); } catch (e) { return { ok: false, reason: e.message }; }
  }
  return { ok: true, changed: changed, reportFile: reportFile, auditFile: auditFile };
}

/** 守护注入成功时的轻量版本指纹记录（节流 10 分钟） */
function recordDaemonVersion(browser, dataDir, state) {
  const raw = String(browser || '');
  if (!raw) return null;
  if (state && state.lastBrowser === raw && Date.now() - (state.lastAt || 0) < 600000) return null;
  if (state) { state.lastBrowser = raw; state.lastAt = Date.now(); }
  try {
    const dir = dataDir || path.join(process.env.APPDATA || '', 'DBFlow');
    const audit = path.join(dir, 'audit');
    fs.mkdirSync(audit, { recursive: true });
    const line = JSON.stringify({ at: new Date().toISOString(), event: 'doubao-version', browser: raw,
      chromium: parseBrowserVersion(raw).chromium }) + '\n';
    fs.appendFileSync(path.join(audit, 'doubao-version.jsonl'), line);
    return parseBrowserVersion(raw).chromium;
  } catch (e) { return null; }
}

module.exports = {
  SELECTOR_GROUPS: SELECTOR_GROUPS,
  PROBE_EXPR: PROBE_EXPR,
  parseBrowserVersion: parseBrowserVersion,
  scorePage: scorePage,
  isBackgroundPage: isBackgroundPage,
  isNonChatPage: isNonChatPage,
  buildSummary: buildSummary,
  probeAll: probeAll,
  saveReport: saveReport,
  recordDaemonVersion: recordDaemonVersion
};
