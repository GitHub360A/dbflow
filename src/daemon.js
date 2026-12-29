'use strict';

/**
 * 豆Flow（DBFlow）守护进程：
 *   - 轮询 CDP 调试端口上的页面 target，注入面板运行时（inject.js）
 *   - 按免打扰规则找授权弹窗的「允许」按钮，用真实鼠标事件点击并记审计
 *   - 增强页的「异常中断自动续接」：找「继续生成/重试」按钮自动点击
 *   - 增强页的「任务停下自动追问继续」：任务回复一小节就停 / 被手机端误碰停止时自动发一句「继续执行」
 *   - 承载本地 HTTP API（server.js）、自动化引擎（automation.js）、休眠控制（power.js）
 *   - 账号登录态快照/切换、会话同步/分叉、主题推送
 */

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { CDP, listTargets, sleep } = require('./cdp');
const { buildInjectScript, VERSION } = require('./inject');
const adapt = require('./adapt');
const store = require('./store');
const { AutomationEngine } = require('./automation');
const { ApiServer } = require('./server');
const { Power, normalizePowerAction, powerActionLabel } = require('./power');
const { buildThemeCss, wallpaperPayload, localWallpaperPayload, accentPalette } = require('./theme');
const { DoubaoGuard } = require('./guard');
const memoryLog = require('./memory-log');
const privacy = require('./privacy');
const { extractAccountUid, defaultAccountName } = require('./account-identity');

const DATA_DIR = store.HOME;
const AUDIT_DIR = store.AUDIT_DIR;

function parseLocalDateTime(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(s || '').trim());
  if (!m) return 0;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), 0, 0);
  return isNaN(d.getTime()) ? 0 : d.getTime();
}

function localHM(now) {
  const d = new Date(now);
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

function localDate(now) {
  const d = new Date(now);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

/* ============ v1.9.4 多会话待确认队列：自动切换策略（纯函数，便于单测与审计） ============ */

function queuePolicyOf(enh) {
  enh = enh || {};
  const num = function (v, min, max, dflt) {
    const n = Number(v);
    if (!isFinite(n)) return dflt;
    return Math.min(max, Math.max(min, Math.floor(n)));
  };
  return {
    auto: enh.pendingQueueAuto === true,
    waitSec: num(enh.pendingQueueWaitSec, 5, 600, 20),
    minIntervalSec: num(enh.pendingQueueMinIntervalSec, 10, 3600, 30)
  };
}

/**
 * 从各页面上报的待确认会话里挑选可自动切换的目标。
 * items: [{ href, title, waitedMs, current, master, busy }]
 * ctx:   { now, lastSwitchAt, auto, waitSec, minIntervalSec }
 * 规则：默认关闭；等待满 waitSec 才可切；非当前会话；免打扰总开关开启；当前会话正在生成（busy）绝不切；
 *      两次自动切换间隔不少于 minIntervalSec（限频）；同等条件优先等待最久的。
 * 返回 { pick, deferred, reason }：reason=off|rate-limited|waiting|busy|ready
 */
function pickQueueSwitchCandidate(items, ctx) {
  ctx = ctx || {};
  const out = { pick: null, deferred: null, reason: '' };
  if (ctx.auto !== true) { out.reason = 'off'; return out; }
  const now = Number(ctx.now) || Date.now();
  const numCtx = function (v, min, max, dflt) {
    const n = Number(v);
    if (!isFinite(n)) return dflt;
    return Math.min(max, Math.max(min, Math.floor(n)));
  };
  const minGap = numCtx(ctx.minIntervalSec, 10, 3600, 30) * 1000;
  if (now - (Number(ctx.lastSwitchAt) || 0) < minGap) { out.reason = 'rate-limited'; return out; }
  const waitMs = numCtx(ctx.waitSec, 5, 600, 20) * 1000;
  // 同一会话刚自动切过：冷却期内不重复切（避免页面未刷新出「当前会话」标记时反复拉回同一会话）
  const repeatMs = numCtx(ctx.repeatCooldownSec === undefined ? 300 : ctx.repeatCooldownSec, 0, 3600, 300) * 1000;
  const list = (Array.isArray(items) ? items : []).filter(function (q) {
    return q && typeof q === 'object' && q.href && /^\/chat\/[a-z0-9_-]+$/i.test(String(q.href)) && q.current !== true;
  }).sort(function (a, b) { return (Number(b.waitedMs) || 0) - (Number(a.waitedMs) || 0); });
  for (const q of list) {
    if ((Number(q.waitedMs) || 0) < waitMs) continue;   // 等满设定秒数才切
    if (q.master !== true) continue;                    // 免打扰总开关关闭时不自动动页面
    if (ctx.lastHref && q.href === ctx.lastHref && now - (Number(ctx.lastSwitchAt) || 0) < repeatMs) continue;
    if (q.busy === true) { if (!out.deferred) out.deferred = q; continue; }  // 正在生成：绝不打断
    out.pick = q;
    out.reason = 'ready';
    return out;
  }
  out.reason = out.deferred ? 'busy' : 'waiting';
  return out;
}

/* ============ v1.9.4 页面停更自愈（授权面板挂不出来时重载会话，纯函数便于单测） ============ */

function resyncPolicyOf(enh) {
  enh = enh || {};
  const num = function (v, min, max, dflt) {
    const n = Number(v);
    if (!isFinite(n)) return dflt;
    return Math.min(max, Math.max(min, Math.floor(n)));
  };
  const stuck = num(enh.resyncStuckSec === undefined ? 240 : enh.resyncStuckSec, 0, 3600, 240);
  return {
    stuckSec: stuck > 0 && stuck < 60 ? 60 : stuck,
    cooldownSec: num(enh.resyncCooldownSec === undefined ? 600 : enh.resyncCooldownSec, 60, 7200, 600)
  };
}

/**
 * 是否需要重载页面自愈。背景：豆包桌面端偶发「仍显示运行中，但聊天流不再更新、新的授权审批面板也挂不出来」，
 * 此时页面上没有任何「允许一次/拒绝」按钮可点，自动放行无从下手，任务会卡在等待授权（手机端却能看到卡片）。
 * 规则：运行中 + 无候选允许按钮 + 进展指纹与上次相同且持续 ≥ stuckSec + 距上次自愈 ≥ 冷却时间。
 * v1.10 防误触发（真机 2026-12-21 实测：长任务静默段计时器在走但聊天气泡不变，被误判停更而重载）：
 *   - liveTicking === true：页面「已处理 X 分 Y 秒」还在递增 = 任务真在跑，绝不重载；
 *   - currentBusy === false：运行的是别的会话、当前页自身并未在跑，重载当前页毫无意义。
 * ctx: { running, hasCandidate, sig, lastSig, unchangedMs, stuckSec, now, lastResyncAt, cooldownSec, liveTicking?, currentBusy? }
 */
function shouldResyncPage(ctx) {
  ctx = ctx || {};
  if (ctx.running !== true) return false;
  if (ctx.hasCandidate === true) return false;
  if (ctx.liveTicking === true) return false;
  if (ctx.currentBusy === false) return false;
  if (!ctx.sig || ctx.sig !== ctx.lastSig) return false;
  const stuckSec = Number(ctx.stuckSec) || 0;
  if (stuckSec <= 0) return false;
  const unchangedMs = Math.max(0, Number(ctx.unchangedMs) || 0);
  if (unchangedMs < stuckSec * 1000) return false;
  const now = Number(ctx.now) || 0;
  const lastAt = Number(ctx.lastResyncAt) || 0;
  const cdMs = Math.max(60, Number(ctx.cooldownSec) || 600) * 1000;
  if (lastAt > 0 && now - lastAt < cdMs) return false;
  return true;
}

/* ============ v1.9.5 账号登录态健康检查：探测结果判定（纯函数，便于单测） ============ */

/**
 * 页面 probeLoginState() 返回 → { status: 'ok' | 'expired' | 'unknown', reason, evidence }
 * 只有明确的 expired / ok 会被采信；缺字段/异常值一律 unknown（不误报登录失效）。
 */
function classifyLoginProbe(probe) {
  if (!probe || typeof probe !== 'object') return { status: 'unknown', reason: 'no-probe', evidence: '' };
  const st = String(probe.state || '');
  const reason = String(probe.reason || '').slice(0, 40);
  const evidence = String(probe.evidence == null ? '' : probe.evidence).replace(/\s+/g, ' ').trim().slice(0, 120);
  if (st === 'expired') return { status: 'expired', reason: reason || 'login-required', evidence: evidence };
  if (st === 'ok') return { status: 'ok', reason: reason || 'session-ok', evidence: evidence };
  return { status: 'unknown', reason: reason || 'no-signal', evidence: evidence };
}

/* ============ v1.9.6 自动追问分诊：哪些回复值得自动发「继续执行」 ============ */

const RESUME_STOP_RE = /(已停止|停止生成|生成已停止|任务已停止|用户中止|已中断|中断了|取消生成|stopped|interrupted|cancelled|canceled)/i;
const RESUME_DONE_RE = /(全部完成|已完成全部|已全部完成|任务完成|完成啦|以上就是|总结如下|到此结束|已经全部|all done|completed)/i;
const RESUME_ASK_RE = /(需要我继续|是否需要我|是否继续|要我继续|要不要我|需不需要我|要不要继续|需要继续吗|是否需要继续|你希望我|你可以选择|请告诉我(是否|要不要|你希望|接下来|如何|该)|告诉我你的(选择|决定)|确认后我|等你(确认|回复|指示)|你想先|要我先)/;
const RESUME_CLOSURE_RE = /(如需(要)?(我)?|如果需要(我)?|有问题(随时)?|随时(告诉我|联系我|叫我)|欢迎随时|希望(这|以上|对你)|还有什么(可以|需要)|祝你|祝您)/;
const RESUME_STRONG_NEXT_RE = /(接下来我(?:还|将|会|要)?(?:继续|再来|接着)|接下来继续|接下来(?:我)?(?:将|会)?继续|下一步(?:我)?(?:将|会)?继续|下面继续|我继续(?:处理|写|做|完成|执行|生成|分析|排查|修复)|继续完成|稍后继续|未完待续|我将继续|继续处理|继续执行|接着做|continue\b)/i;
const RESUME_WEAK_NEXT_RE = /(接下来|下一步|下面(?:我)?|第一部分|这一节|本节|先做|先处理|首先)/;
const RESUME_CUT_TAIL_RE = /(?:[，,、：:（(]|…|\.{3,})\s*$/;

/**
 * 判断一条助手回复是否该自动发「继续执行」（v1.9.6：只优化识别，仍自动发送）。
 * 返回 { action: 'send' | 'skip', reason: 'stopped' | 'partial' | 'cut' | '', why }。
 * 原则：明确被停止 / 明确说接下来还要继续 / 明显写到一半才发；已答完、在反问用户、
 * 收尾客套（如需…/有问题随时…）一律不发。
 */
function classifyResumeReply(text, ctx) {
  const t = String(text == null ? '' : text);
  const trimmed = t.trim();
  if (!trimmed) return { action: 'skip', reason: '', why: 'empty' };
  // v1.10.8：长回复里常含「如需…/请告诉我…/总结如下」等片段，只有结尾语境才算
  // 已答完或在反问；明确的「接下来继续」优先，不再被正文中的收尾句一票否决。
  const tail = ctx && ctx.tail ? String(ctx.tail).trim() : trimmed.slice(-260);
  const fullLen = ctx && Number.isFinite(Number(ctx.fullLength)) ? Number(ctx.fullLength) : trimmed.length;
  if (RESUME_STOP_RE.test(t)) return { action: 'send', reason: 'stopped', why: 'stopped' };
  // 明确反问用户优先于「接下来继续」，避免「需要我继续…吗？」被误发
  if (RESUME_ASK_RE.test(tail) || /[?？]\s*$/.test(trimmed)) return { action: 'skip', reason: '', why: 'ask-user' };
  if (RESUME_STRONG_NEXT_RE.test(t)) return { action: 'send', reason: 'partial', why: 'next-step' };
  if (RESUME_DONE_RE.test(tail)) return { action: 'skip', reason: '', why: 'done' };
  if (RESUME_CLOSURE_RE.test(tail)) return { action: 'skip', reason: '', why: 'closure' };
  const openCode = ((t.match(/```/g) || []).length % 2) === 1;
  const openParen = (t.match(/（/g) || []).length > (t.match(/）/g) || []).length;
  if (RESUME_CUT_TAIL_RE.test(trimmed) || openCode || openParen) return { action: 'send', reason: 'cut', why: 'cut-off' };
  if (ctx && ctx.runEnded && fullLen <= 200 && RESUME_WEAK_NEXT_RE.test(tail)) return { action: 'send', reason: 'partial', why: 'weak-next-step' };
  return { action: 'skip', reason: '', why: 'complete' };
}

/* ============ v1.9.7 通知与免打扰时段（纯函数，便于单测） ============ */

/** 解析 HH:MM 为当天分钟数；非法返回 -1 */
function parseHM(v) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(v == null ? '' : v).trim());
  if (!m) return -1;
  return Number(m[1]) * 60 + Number(m[2]);
}

/**
 * 当前时刻是否处于免打扰时段。
 * 支持跨零点（如 22:00–08:00）；起止相同视为未启用（避免整天静默）；非法时间返回 false。
 */
function inQuietHours(cfg, nowMs) {
  cfg = cfg || {};
  if (cfg.quietEnabled !== true) return false;
  const s = parseHM(cfg.quietStart);
  const e = parseHM(cfg.quietEnd);
  if (s < 0 || e < 0 || s === e) return false;
  const d = new Date(Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now());
  const cur = d.getHours() * 60 + d.getMinutes();
  return s < e ? (cur >= s && cur < e) : (cur >= s || cur < e);
}

/**
 * 通知投递决策：总开关 → 免打扰时段（紧急通知可穿透）→ 是否尝试桌面通知。
 * 返回 { action: 'skip' | 'defer' | 'notify', reason, quiet, desktop }
 *   - skip/disabled：通知总开关关闭，不记录也不弹
 *   - defer/quiet：免打扰时段，不弹桌面通知，仅记入面板（由调用方写入通知列表）
 *   - notify：尝试桌面通知；desktop=false 时仅写入面板（页面通知不可用的降级）
 */
function classifyNotify(cfg, opts) {
  cfg = cfg || {};
  opts = opts || {};
  if (cfg.enabled === false) return { action: 'skip', reason: 'disabled', quiet: false, desktop: false };
  const quiet = inQuietHours(cfg, opts.now);
  const desktopWanted = cfg.desktop !== false && opts.desktop !== false;
  if (quiet && opts.urgent !== true) return { action: 'defer', reason: 'quiet', quiet: true, desktop: false };
  return { action: 'notify', reason: quiet ? 'urgent-quiet' : 'ok', quiet: quiet, desktop: desktopWanted };
}

function ensureDir(dir) {
  try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { /* ignore */ }
}

/** 异步执行外部检测命令（隐藏窗口；失败返回 err，不抛异常） */
function runExecFile(cmd, args, timeout) {
  return new Promise(function (resolve) {
    try {
      execFile(cmd, args, { encoding: 'utf8', timeout: timeout, windowsHide: true }, function (err, stdout) {
        resolve({ err: err, stdout: String(stdout || '') });
      });
    } catch (e) {
      resolve({ err: e, stdout: '' });
    }
  });
}

/**
 * 检测 Windows UAC 提权弹窗（consent.exe）是否正在显示。
 * 只做提示/暂停自动电源，不去点击（安全桌面普通进程无法操作）。
 * 返回 true / false；两条检测命令都不可用时返回 null（不确定，不改变状态）。
 * 先跑较轻量的 tasklist，只有它失败/无输出（如机器繁忙时退出码 5 拒绝访问）才回退 PowerShell，
 * 避免两个重进程同时跑把慢机器拖得更慢；超时放宽到 25 秒以适配高负载机器（实测 tasklist 可达 16 秒）。
 */
async function defaultConsentCheck() {
  if (process.platform !== 'win32') return false;
  const t = await runExecFile('tasklist', ['/FI', 'IMAGENAME eq consent.exe', '/NH', '/FO', 'CSV'], 25000);
  const tout = t.stdout || '';
  if (/consent\.exe/i.test(tout)) return true; // 即使进程被超时终止，已输出的结果仍然有效
  if (tout.trim()) return false; // 有输出且不含 consent.exe（无匹配时 tasklist 可能输出本地化的「没有运行的任务…」并以非 0 退出，同样视为未检测到）
  const p = await runExecFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    '(Get-Process -Name consent -ErrorAction SilentlyContinue | Measure-Object).Count'], 25000);
  const pout = String(p.stdout || '').trim();
  if (/^\d+$/.test(pout)) return parseInt(pout, 10) > 0;
  return null;
}

/* ============ v1.10 自适应轮询周期（纯函数，便于单测与基准） ============
 * 空闲：idleMs（默认 1600ms），连续空闲 ≥4 轮退避到 idleMaxMs（默认 2000ms）；
 * 忙碌（页面任务运行 / 待确认 / 自动化执行）：activeMs（默认 400ms），反应更快。
 * 仅当未显式传入 cycleMs 时启用（测试与调试传 cycleMs 保持固定周期）。
 */
function adaptiveCycleMs(ctx) {
  ctx = ctx || {};
  const clamp = function (v, min, max, dflt) {
    const n = Number(v);
    if (!isFinite(n)) return dflt;
    return Math.min(max, Math.max(min, Math.round(n)));
  };
  const activeMs = clamp(ctx.activeMs, 200, 2000, 400);
  const idleMs = clamp(ctx.idleMs, 800, 4000, 1600);
  const idleMaxMs = Math.max(idleMs, clamp(ctx.idleMaxMs, 800, 6000, 2000));
  if (ctx.busy === true) return activeMs;
  const idleTicks = Math.max(0, Math.floor(Number(ctx.idleTicks) || 0));
  return idleTicks >= 4 ? idleMaxMs : idleMs;
}

/**
 * v2.5.1：跨会话巡检「切回原会话」判定（纯函数）。
 * 旧实现只要 p.chats 里没有「当前页之外的待确认会话」就判定授权已处理，
 * 于是刚打开待确认会话（current === patrolHref、该会话仍待确认）1.5 秒后就被强行切回原会话，
 * 守护来不及识别并点击授权卡片，形成「打开→切回」死循环。
 * 现在只有在「被打开的会话不再待确认」「用户已离开该会话」或「超过最大停留兜底」时才切回。
 */
function patrolShouldReturn(ctx) {
  ctx = ctx || {};
  if (!ctx.patrolOrigin) return false;
  const href = ctx.patrolHref || '';
  const stillPending = !!href && Array.isArray(ctx.chats) &&
    ctx.chats.some(function (c) { return c && c.href === href; });
  const stillOnTarget = !!href && ctx.current === href;
  const elapsed = Number(ctx.elapsedMs) || 0;
  const minStay = Number(ctx.minStayMs) || 1500;
  const maxStay = Number(ctx.maxStayMs) || 60000;
  if (elapsed <= minStay) return false;
  return (!stillPending || !stillOnTarget || elapsed > maxStay);
}

class Daemon {
  constructor(opts) {
    opts = opts || {};
    this.port = Number(opts.port || 9222);
    this.cdpHost = opts.host || process.env.DBFLOW_CDP_HOST || '127.0.0.1';
    this.targetMatch = String(opts.target || '').toLowerCase();
    this.cycleMs = Number(opts.cycleMs || 700);
    // v1.10 自适应轮询：显式传入 cycleMs（测试 / 调试）时保持固定周期；默认按页面状态自适应
    this.adaptivePoll = opts.adaptivePoll !== false && opts.cycleMs === undefined;
    this.pollActiveMs = opts.pollActiveMs;
    this.pollIdleMs = opts.pollIdleMs;
    // v2.5.2：长空闲退避 2000→3000ms（忙碌 400ms、刚转空闲仍 1600ms×4 轮，不影响响应）
    this.pollIdleMaxMs = opts.pollIdleMaxMs !== undefined ? opts.pollIdleMaxMs : 3000;
    this._pollBusy = true;
    this._pollIdleTicks = 0;
    this.logger = typeof opts.logger === 'function'
      ? opts.logger
      : function () { console.log.apply(console, arguments); };

    this.apiPort = Number(opts.apiPort !== undefined ? opts.apiPort : (process.env.DBFLOW_API_PORT || store.load().config.apiPort || 47832));
    this.apiHost = opts.apiHost || process.env.DBFLOW_API_HOST || '127.0.0.1';
    this.apiBase = opts.apiBase || process.env.DBFLOW_API_BASE || ('http://127.0.0.1:' + this.apiPort);
    this.serve = opts.serve !== false;
    this.token = store.token();
    this._adaptState = { lastBrowser: '', lastAt: 0 };
    // v1.10.11：豆包升级或重连后自动跑一次只读适配自检（仅 cli 启动的守护开启；测试默认关闭避免干扰 mock CDP）
    this.adaptSelfCheck = opts.adaptSelfCheck === true;
    this.adaptDelayMs = Number(opts.adaptDelayMs) || 6000;
    this.adaptRetryMs = Number(opts.adaptRetryMs) || 20000;
    // v1.10.14：豆包重启/升级冷启动页面尚未渲染完时，最多静默等待几轮再判定，避免误弹桌面通知
    this.adaptPendingMax = Number(opts.adaptPendingMax) || 3;
    this._adaptCheck = { running: false, tries: 0, browser: '', timer: null };
    // v1.10.15：每 30 分钟写一条守护内存采样到 logs/memory.jsonl，支持 24h 内存稳定性观察
    this.memorySampleMs = Number(opts.memorySampleMs) || memoryLog.DEFAULT_INTERVAL_MS;
    this._lastMemorySampleAt = 0;

    this.conns = new Map(); // targetId -> { cdp, title, url, injected, lastSig, lastSigAt, lastContSig, lastContAt }
    this.stopped = false;
    this.timer = null;
    this.tickBusy = false;
    this.lastPatrolAt = 0;   // v1.8.5 跨会话巡检节流（全局，避免多页面同时切会话）
    // v1.9.4 多会话待确认队列：汇总快照 + 自动切换限频/暂缓审计
    this.pendingQueue = [];
    this.pendingQueueAt = 0;
    this.lastQueueSwitchAt = 0;
    this._queueLastHref = '';     // 上一次自动切到的会话（同会话冷却期内不重复拉回）
    this._queueDeferredAt = 0;
    this.readyAnnounced = false;
    this.downAnnounced = false;

    this.server = null;
    this.engine = new AutomationEngine({ getDaemon: () => this, logger: (m) => this.log(m) });
    this.power = new Power({
      logger: (m) => this.log(m),
      dryRun: process.env.DD_POWER_DRY_RUN === '1',
      force: (store.load().power || {}).forceShutdown !== false,
      onFireResult: (r) => this.onPowerFireResult(r)
    });
    if (store.load().power.preventSleep) {
      // 重启后恢复休眠抑制
      try { this.power.prevent(); } catch (e) { /* ignore */ }
    }

    // 关机增强版：多场景调度状态
    this.pageRunning = false;
    this.pageRunningCount = 0;   // v1.9：所有页面运行任务数之和（替代布尔，避免多任务只算 1 个）
    this.pendingConfirmCount = 0;// v1.9：侧边栏待确认（挂起）任务数
    // v1.9.2：自动化 2.0 事件触发辅助状态
    this._lastDoubaoRunning = null;
    this.lastAccountName = '';
    this._idleSinceTs = 0;
    this._idleEventFired = false;
    this._loginExpired = false;
    this._loginCheckTick = 0;
    // v1.9.5 账号登录态健康：最近一次页面探测结果（status: ok/expired/unknown）
    this.accountHealth = { status: 'unknown', reason: '', evidence: '', uid: '', at: 0, since: 0, lastOkAt: 0, lastExpiredAt: 0, lastRestoredAt: 0 };
    // v1.9.7 通知中心：内存最近 50 条（面板展示 + 未读角标），桌面通知不可用时降级到面板
    this.notices = [];
    this._noticeSeq = 0;
    this._noticeThrottle = {};
    this.notifyDesktopFn = typeof opts.notifyDesktopFn === 'function' ? opts.notifyDesktopFn : null;
    this.idleSince = null;
    this._idleConfirmTicks = 0;  // v1.9：空闲关机二次确认计数
    this.pendingPower = null;
    // v1.8.6：关机结果自检（触发后守护仍在运行 = 关机未生效，需要可观测 + 一次强制重试）
    this.powerVerifyMs = opts.powerVerifyMs !== undefined ? Number(opts.powerVerifyMs) : 90000;
    this._powerVerifiedFireAt = 0;
    this._powerRetryCount = 0;

    // v1.8：Windows UAC 提权弹窗检测（人工介入提醒 + 暂停自动电源动作）
    this.uacPending = false;
    this.uacSince = 0;
    this.uacLastError = '';
    this._lastConsentAt = 0;
    this._nextConsentAt = 0;
    this._consentBusy = false;
    this.consentIntervalMs = opts.consentIntervalMs !== undefined ? Number(opts.consentIntervalMs) : 5000;
    // v2.5.0：空闲时 tasklist 检测退避到 10 秒（忙碌仍 5 秒；手动 /api/uac 强制检测不受影响）
    this.consentIdleIntervalMs = opts.consentIdleIntervalMs !== undefined
      ? Number(opts.consentIdleIntervalMs)
      : (opts.consentIntervalMs !== undefined ? this.consentIntervalMs : Math.max(this.consentIntervalMs, 10000));
    this.consentCheckFn = typeof opts.consentCheckFn === 'function' ? opts.consentCheckFn : defaultConsentCheck;

    // 豆包状态守护（进程被关闭后自动拉起，受配置开关控制）
    this.guard = new DoubaoGuard({
      port: this.port,
      intervalMs: opts.doubaoCheckIntervalMs !== undefined ? opts.doubaoCheckIntervalMs : 5000,
      cooldownMs: opts.doubaoRelaunchCooldownMs !== undefined ? opts.doubaoRelaunchCooldownMs : 15000,
      downThreshold: opts.doubaoDownThreshold,
      isEnabled: function () { return !!store.load().config.autoRestartDoubao; },
      checkFn: opts.doubaoCheckFn || undefined,
      findFn: opts.doubaoFindFn || undefined,
      launchFn: opts.doubaoLaunchFn || undefined,
      logger: (m) => this.log(m),
      onAudit: (entry) => this.audit(entry)
    });

    ensureDir(AUDIT_DIR);
    ensureDir(store.ACCOUNTS_DIR);
    if (store.MIGRATED_FROM_LEGACY) {
      this.log('[数据] 已从旧版数据目录自动迁移到 ' + store.HOME + '（旧目录保留，未删除）');
    }
  }

  log(msg) { this.logger(msg); }

  /* =================== CDP 页面生命周期 =================== */

  /** 低频内存采样（每 30 分钟一条，首次 tick 立即写基线）；失败静默，绝不影响主循环 */
  sampleMemoryOnce(now) {
    try {
      const ts = Number(now) || Date.now();
      const r = memoryLog.maybeSample(store.HOME, {
        pid: process.pid,
        version: VERSION,
        intervalMs: this.memorySampleMs,
        lastAt: this._lastMemorySampleAt,
        now: ts
      });
      if (r) this._lastMemorySampleAt = r.at;
      return r;
    } catch (e) { return null; }
  }

  async tick() {
    if (this.stopped || this.tickBusy) return;
    this.tickBusy = true;
    this.sampleMemoryOnce();
    // v1.8.8：豆包自愈守护必须先于 CDP 连接执行。
    // 旧实现把 guard.tick() 放在 try 末尾、紧跟 await listTargets()，
    // 豆包一崩/CDP 不可达时 listTargets 抛错直接跳到外层 catch，guard 永远执行不到，
    // 导致「豆包死了反而检测不到、不会自动拉起」的死锁。这里提到最前面并独立兜底。
    try {
      const gst = await this.guard.tick();
      // v1.9.2：豆包在线/离线事件触发（仅在状态翻转时发一次）
      if (gst && typeof gst.running === 'boolean') {
        if (this._lastDoubaoRunning === true && gst.running === false) {
          this.engine.emitEvent('doubao-offline').catch(function () {});
        } else if (this._lastDoubaoRunning === false && gst.running === true) {
          this.engine.emitEvent('doubao-online').catch(function () {});
        }
        this._lastDoubaoRunning = gst.running;
      }
    } catch (e) { /* 守护失败不影响主循环 */ }
    try {
      const all = await listTargets(this.port, this.cdpHost);
      const targets = this.targetMatch
        ? all.filter(function (t) {
            return ((t.url || '') + ' ' + (t.title || '')).toLowerCase().includes(this.targetMatch);
          }, this)
        : all;

      for (const [id, conn] of Array.from(this.conns)) {
        if (!targets.some(function (t) { return t.id === id; })) {
          try { conn.cdp.close(); } catch (e) { /* ignore */ }
          this.conns.delete(id);
          this.log('[断开] ' + (conn.title || id));
        }
      }

      const enhance = store.load().enhance || {};
      let pageRunningNow = false;
      let pageRunningCount = 0;
      let pendingConfirmCount = 0;
      let sawPageState = false;
      const pageQueue = [];   // v1.9.4 本轮各页面上报的待确认会话（含所属页面连接）

      for (const t of targets) {
        let conn = this.conns.get(t.id);
        if (!conn) {
          try {
            const cdp = await new CDP(t.webSocketDebuggerUrl).connect();
            conn = { cdp: cdp, title: t.title || t.url || t.id, url: t.url || '', injected: false, lastSig: '', lastSigAt: 0, lastContSig: '', lastContAt: 0, lastResumeSig: '', lastResumeAt: 0, pendingResume: null, patrolOrigin: '', patrolHref: '', patrolAt: 0, lastMissSig: '', lastMissAt: 0, progSig: '', progAt: 0, resyncAt: 0 };
            this.conns.set(t.id, conn);
          } catch (e) {
            continue;
          }
        }
        if (conn.cdp.closed) {
          this.conns.delete(t.id);
          continue;
        }

        try {
          if (!conn.injected) {
            // 页面还在解析、或仍处于导航前的初始 about:blank 时不要注入（注入会被随后提交的文档冲掉）
            const probe = await conn.cdp.evaluate(
              'JSON.stringify({r:document.readyState,h:location.href,b:!!document.body})'
            );
            let pi = null;
            try { pi = JSON.parse(probe); } catch (e) { pi = null; }
            if (!pi || pi.r === 'loading' || !pi.b || /^about:/i.test(pi.h || '')) continue;
            const injRes = await conn.cdp.evaluate(buildInjectScript({ apiBase: this.apiBase, token: this.token }));
            if (injRes === 'need-reload') {
              // 页面里是旧版脚本且没有 teardown 清理接口：刷新一次以加载新版（避免旧监听器/定时器与新实例并存）
              this.log('[注入] 检测到页面旧版脚本（无清理接口），刷新页面后重新注入 v' + VERSION);
              try { await conn.cdp.send('Page.reload', { ignoreCache: false }); } catch (e) { /* ignore */ }
              conn.injected = false;
              continue;
            }
            const ver = await conn.cdp.evaluate('window.__DBFLOW__ ? window.__DBFLOW__.version : null');
            const ping = await conn.cdp.evaluate('window.__DBFLOW__ ? window.__DBFLOW__.ping() : null');
            if (ping === 'pong' && ver === VERSION) {
              conn.injected = true;
              this.log('[注入] ✓ 已为页面装上豆Flow面板 v' + VERSION + ' → ' + conn.title);
              await this.pushThemeTo(conn);
              this.engine.emitEvent('page-ready').catch(function () {});
            } else if (ver) {
              this.log('[注入] 页面脚本版本不匹配（页面 v' + ver + '，期望 v' + VERSION + '），下一轮重试');
            }
            continue;
          }

          // v2.5.2：单次 CDP 往返合并整轮只读轮询（旧页面自动回退逐项调用）
          const patNow = Date.now();
          const doPatrol = enhance.crossChatPatrol !== false && (patNow - (this.lastPatrolAt || 0) >= 4000);
          const rcfg = store.load().resume || {};
          const poll = await this.pollPage(conn, {
            runCount: this.engine && this.engine.running ? this.engine.running.size : 0,
            patrol: doPatrol,
            autoContinue: enhance.autoContinue !== false,
            autoResume: enhance.autoResume !== false,
            confirmResume: !!conn.pendingResume,
            resumeCfg: {
              enabled: true,
              idleSec: rcfg.idleSec || 8,
              maxPerTask: rcfg.maxPerTask || 3,
              skipWords: rcfg.skipWords || ''
            }
          });

          // 增强自动开关：检测到有任务/项目在运行 → 自动全开；结束 → 还原
          const pageTk = poll.tk;
          try {
            if (pageTk && pageTk.changed) {
              this.audit({ type: 'auto-enhance', running: !!pageTk.running, master: !!pageTk.master, page: conn.title });
              this.log(pageTk.running ? '[增强] 检测到任务/项目运行，自动开启全自动放行' : '[增强] 任务/项目已结束，自动还原为之前的设置');
            }
            if (pageTk) {
              sawPageState = true;
              if (pageTk.running) pageRunningNow = true;
              // v1.9：页面任务数（当前会话运行 1 + 侧边栏待确认 N）；与引擎任务分开累加
              if (typeof pageTk.count === 'number' && pageTk.count > 0) pageRunningCount += pageTk.count;
              if (typeof pageTk.pending === 'number' && pageTk.pending > 0) pendingConfirmCount += pageTk.pending;
              // v1.9.4：待确认会话清单 + 策略所需的主开关/忙碌标记
              // v1.9.4 页面进展指纹：文本（剔除计时器）变化即刷新“最后一次有新进展”的时间，供停更自愈判断
              if (typeof pageTk.progress === 'string' && pageTk.progress) {
                if (pageTk.progress !== conn.progSig) { conn.progSig = pageTk.progress; conn.progAt = Date.now(); }
              }
              if (Array.isArray(pageTk.queue) && pageTk.queue.length) {
                for (const q of pageTk.queue) {
                  pageQueue.push({
                    href: q.href, title: q.title || '', since: q.since || 0,
                    waitedMs: Math.max(0, Number(q.waitedMs) || 0), current: !!q.current,
                    master: !!pageTk.master, busy: !!pageTk.queueBusy,
                    pageId: t.id, page: conn.title || '', conn: conn
                  });
                }
              }
            }
          } catch (e) { /* 页面跳转中，下一轮重试 */ }

          // v1.8.5 跨会话待确认巡检：豆包桌面端只渲染当前会话，
          // 侧边栏标了「待确认」的会话里那张授权卡片根本不在 DOM 中，必须主动打开才能放行。
          if (enhance.crossChatPatrol !== false) {
            // v1.10.18：12s 全局节流会让跨会话授权最长多等 12s（用户体感「没自动放行」）；
            // 收窄到 4s，并开启文本兜底节流避免 innerText 高频触发布局。
            // v2.5.2：节流判定提到 pollPage 之前，避免每次轮询问页面。
            {
              const p = poll.patrol;
              if (p && p.enabled) {
                this.lastPatrolAt = patNow;
                let target = null;
                if (p.chats && p.chats.length) {
                  target = p.chats.find(function (c) { return c.href && c.href !== p.current; }) || null;
                }
                if (target) {
                  const opened = await conn.cdp.evaluate(
                    '(function(){var a=window.__DBFLOW__;return !!(a&&a.openPendingChat&&a.openPendingChat(' + JSON.stringify(target.href) + '));})()'
                  );
                  if (opened) {
                    conn.patrolOrigin = p.current;
                    conn.patrolHref = target.href;
                    conn.patrolAt = patNow;
                    this.audit({ type: 'chat-patrol', page: conn.title, chat: String(target.title || '').slice(0, 60), href: target.href, current: p.current });
                    this.log('[跨会话巡检] 发现待确认会话「' + String(target.title || '').slice(0, 40) + '」，已打开以放行授权');
                    continue;  // 页面切换中，下一轮再识别放行
                  }
                } else if (p.expanded) {
                  this.log('[跨会话巡检] 已展开侧边栏项目列表，下一轮查找待确认会话');
                } else if (conn.patrolOrigin && patrolShouldReturn({
                  patrolOrigin: conn.patrolOrigin, patrolHref: conn.patrolHref,
                  chats: p.chats, current: p.current,
                  elapsedMs: patNow - (conn.patrolAt || 0),
                  minStayMs: 1500, maxStayMs: 60000
                })) {
                  const back = await conn.cdp.evaluate(
                    '(function(){var a=window.__DBFLOW__;return !!(a&&a.openPendingChat&&a.openPendingChat(' + JSON.stringify(conn.patrolOrigin) + '));})()'
                  );
                  if (back) {
                    this.log('[跨会话巡检] 授权处理完毕，已切回原会话');
                    conn.patrolOrigin = '';
                    conn.patrolHref = '';
                    conn.patrolAt = 0;
                  }
                }
              }
            }
          }

          // 免打扰：找候选允许按钮（是否放行由总开关/规则/黑名单决定；Windows UAC 弹窗与本工具无关，不阻断自动放行）
          const cand = poll.cand;

          if (cand && cand.gone) {
            conn.injected = false;
            continue;
          }

          // v1.8.5 漏检可观测：页面有授权等待信号与拒绝按钮、但没识别出候选时留证并告警，
          // 不再静默跳过（历史上每次都要靠用户截图才发现新样式）。
          if (!cand) {
            const snap = poll.missed;
            // v1.10.18 去静默：自动还原窗口内 master=false 但页面确有授权等待时同样留证，
            // 只有用户主动关闭总开关（authSignalSnapshot 已判 userOff）才不记漏检。
            if (snap && snap.missed) {
              const msig = String(snap.signal || '').slice(0, 60);
              if (conn.lastMissSig !== msig || Date.now() - (conn.lastMissAt || 0) > 60000) {
                conn.lastMissSig = msig;
                conn.lastMissAt = Date.now();
                this.audit({ type: 'auto-allow-missed', page: conn.title, signal: msig, buttons: (snap.buttons || []).join(' / ').slice(0, 200), master: snap.master, autoPaused: !!snap.autoPaused, blocked: snap.blocked || '' });
                this.log('[授权漏检] 页面有授权等待但未能定位允许按钮（master=' + snap.master + '，观察窗=' + !!snap.autoPaused + '），按钮=' + (snap.buttons || []).join('/').slice(0, 120));
                this.emitNotice({ category: 'missed', text: '页面有授权等待但未识别到允许按钮，请查看审计（' + (snap.signal || '授权信号') + '）', key: 'missed:' + conn.title, throttleMs: 60000 }).catch(function () {});
              }
            }
          }

          if (cand && typeof cand.x === 'number' && typeof cand.y === 'number') {
            const sig = cand.rule + '|' + cand.label + '|' + String(cand.text || '').slice(0, 60);
            const now = Date.now();
            const cooling = conn.lastSig === sig && now - conn.lastSigAt < 1500;
            if (!cooling) {
              conn.lastSig = sig;
              conn.lastSigAt = now;

              const stillThere = async function () {
                try {
                  return !!(await conn.cdp.evaluate(
                    'window.__DBFLOW__ && window.__DBFLOW__.allowCandidateStillThere && window.__DBFLOW__.allowCandidateStillThere(' + JSON.stringify(sig) + ')'
                  ));
                } catch (e) { return false; }
              };

              // 多种点击方式依次尝试，每步后确认弹窗是否真的消失：
              //   页面在后台（hidden / 最小化 / 被其他窗口遮挡）：优先 DOM 直点（坐标鼠标事件可能被丢弃），
              //   页面在前台：优先 CDP 真实鼠标点击；随后 DOM 直点、Ctrl+Enter 快捷键依次兜底。
              const bgPage = !!cand.background;
              const attempts = bgPage ? ['dom', 'mouse', 'ctrl+enter'] : ['mouse', 'dom', 'ctrl+enter'];
              let method = attempts[0];
              let still = true;
              for (let ai = 0; ai < attempts.length; ai++) {
                method = attempts[ai];
                try {
                  if (method === 'mouse') {
                    await conn.cdp.clickAt(cand.x, cand.y);
                  } else if (method === 'dom') {
                    await conn.cdp.evaluate(
                      'window.__DBFLOW__ && window.__DBFLOW__.clickAllowCandidateDom && window.__DBFLOW__.clickAllowCandidateDom(' + JSON.stringify(sig) + ')'
                    );
                  } else {
                    await conn.cdp.pressCtrlEnter();
                  }
                } catch (e) { /* 单种方式失败继续尝试下一种 */ }
                await sleep(method === 'ctrl+enter' ? 240 : 180);
                still = await stillThere();
                if (!still) break;
              }

              if (!still) {
                try {
                  await conn.cdp.evaluate(
                    'window.__DBFLOW__ && window.__DBFLOW__.markAuto(' + JSON.stringify(cand.rule) + ',' + JSON.stringify(cand.text) + ')'
                  );
                } catch (e) { /* 页面可能已经切走，不影响点击 */ }

                store.bumpUsage('autoAllows');
                this.audit({ type: 'auto-allow', rule: cand.rule, label: cand.label, text: cand.text, page: conn.title, method: method, background: bgPage, rescued: !!cand.rescued });
                this.log('[自动允许] 规则=' + cand.rule + ' 按钮「' + cand.label + '」（' + method + (bgPage ? '·后台' : '') + '） 弹窗=' + String(cand.text || '').slice(0, 60));
              } else {
                // 所有方式都点不动：很可能是豆包要求手机端确认（桌面端按钮失效），提示用户
                try {
                  await conn.cdp.evaluate(
                    'window.__DBFLOW__ && window.__DBFLOW__.markAllowFailed && window.__DBFLOW__.markAllowFailed(' + JSON.stringify(String(cand.text || '')) + ',' + JSON.stringify(String(cand.label || '')) + ')'
                  );
                } catch (e) { /* ignore */ }
                this.audit({ type: 'auto-allow-failed', rule: cand.rule, label: cand.label, text: cand.text, page: conn.title, tried: attempts, background: bgPage });
                this.log('[需人工] 授权弹窗自动点击未生效（桌面端可能要求手机端确认） 弹窗=' + String(cand.text || '').slice(0, 60));
                this.emitNotice({ category: 'missed', text: '授权弹窗自动点击未生效（桌面端可能要求手机端确认），请人工处理：' + String(cand.text || '').slice(0, 60), key: 'allow-failed:' + conn.title, throttleMs: 60000 }).catch(function () {});
                // 延长冷却，避免每轮重复尝试/刷日志（~10s 后再试）
                conn.lastSigAt = Date.now() + 8000;
              }
            }
          }

          // v1.9.4 页面停更自愈：豆包桌面端偶发「仍显示运行中，但聊天流不再更新、审批面板挂不出来」，
          // 页面上没有可点的「允许一次」→ 自动重载页面重建会话（服务端任务不中断），恢复授权面板后再自动放行。
          // v1.10 防误触发：页面计时器仍在递增（liveTicking）或当前会话自身并未在运行（currentBusy=false）时不重载。
          if (pageTk && pageTk.running && !cand) {
            const rp = resyncPolicyOf(enhance);
            const nowR = Date.now();
            if (shouldResyncPage({
              running: true, hasCandidate: false, sig: pageTk.progress, lastSig: conn.progSig,
              unchangedMs: nowR - (conn.progAt || nowR), stuckSec: rp.stuckSec, now: nowR,
              lastResyncAt: conn.resyncAt || 0, cooldownSec: rp.cooldownSec,
              liveTicking: pageTk.liveTicking === true, currentBusy: pageTk.currentBusy !== false
            })) {
              conn.resyncAt = nowR;
              const stuckFor = Math.round((nowR - (conn.progAt || nowR)) / 1000);
              this.audit({ type: 'page-resync', page: conn.title, stuckSec: stuckFor });
              this.log('[页面自愈] 聊天区 ' + stuckFor + 's 无更新且没有可点的授权按钮（豆包页面可能停更），已重载页面重建会话');
              try {
                await conn.cdp.evaluate('(function(){setTimeout(function(){try{location.reload();}catch(e){}},80);return true;})()');
              } catch (e) { /* 页面跳转中，忽略 */ }
              conn.injected = false;
              continue;
            }
          }

          // 增强：异常中断自动续接（UAC 不阻断）
          if (enhance.autoContinue) {
            const cc = poll.cc;
            if (cc && typeof cc.x === 'number' && typeof cc.y === 'number') {
              const csig = cc.label + '|' + String(cc.text || '').slice(0, 60);
              const cnow = Date.now();
              if (conn.lastContSig === csig && cnow - conn.lastContAt < 4000) { /* 冷却中 */ }
              else {
                conn.lastContSig = csig;
                conn.lastContAt = cnow;
                const contStillThere = async function () {
                  try {
                    return !!(await conn.cdp.evaluate(
                      'window.__DBFLOW__ && window.__DBFLOW__.continueCandidateStillThere && window.__DBFLOW__.continueCandidateStillThere()'
                    ));
                  } catch (e) { return false; }
                };
                // 后台（非前台/最小化）页面：坐标鼠标点击可能被丢弃，优先 DOM 直点；前台仍先走鼠标点击
                const bgCont = !!cc.background;
                const cAttempts = bgCont ? ['dom', 'mouse'] : ['mouse', 'dom'];
                let cMethod = cAttempts[0];
                let cStill = true;
                for (let ci = 0; ci < cAttempts.length; ci++) {
                  cMethod = cAttempts[ci];
                  try {
                    if (cMethod === 'dom') {
                      await conn.cdp.evaluate(
                        'window.__DBFLOW__ && window.__DBFLOW__.clickContinueCandidateDom && window.__DBFLOW__.clickContinueCandidateDom()'
                      );
                    } else {
                      await conn.cdp.clickAt(cc.x, cc.y);
                    }
                  } catch (e) { /* 单种方式失败继续尝试下一种 */ }
                  await sleep(180);
                  cStill = await contStillThere();
                  if (!cStill) break;
                }
                if (!cStill) {
                  try {
                    await conn.cdp.evaluate('window.__DBFLOW__ && window.__DBFLOW__.markAutoContinue(' + JSON.stringify(cc.text) + ')');
                  } catch (e) { /* ignore */ }
                  store.bumpUsage('autoContinues');
                  this.audit({ type: 'auto-continue', label: cc.label, text: cc.text, page: conn.title, method: cMethod, background: bgCont });
                  this.log('[自动续接] 按钮「' + cc.label + '」（' + cMethod + (bgCont ? '·后台' : '') + '） 上下文=' + String(cc.text || '').slice(0, 60));
                } else {
                  this.audit({ type: 'auto-continue-failed', label: cc.label, text: cc.text, page: conn.title, tried: cAttempts, background: bgCont });
                  this.log('[自动续接] 点击未生效，稍后重试：' + String(cc.text || '').slice(0, 60));
                  conn.lastContAt = Date.now() + 8000;
                }
              }
            }
          }
          // v1.8.3：任务停下自动追问继续（完成一小节就回复 / 手机端误碰停止）
          // 与 UAC 无关，也不受任何「暂停」概念影响；由增强开关 + 免打扰总开关体系控制。
          if (enhance.autoResume) {
            // 1) 先确认上一轮追问是否真的发出去了（页面以真实 user 消息为准，不伪造成功）
            if (conn.pendingResume) {
              const cf = poll.cf;
              if (cf && !cf.pending) {
                const pr = conn.pendingResume;
                conn.pendingResume = null;
                if (cf.ok) {
                  store.bumpUsage('autoResumes');
                  this.audit({ type: 'auto-resume', reason: pr.reason, phrase: String(cf.phrase || '').slice(0, 40), text: String(pr.text || '').slice(0, 60), page: conn.title, count: pr.sends });
                  this.log('[自动追问继续] 原因=' + pr.reason + ' 已发「' + String(cf.phrase || '').slice(0, 30) + '」（第 ' + pr.sends + ' 次） 上下文=' + String(pr.text || '').slice(0, 60));
                } else {
                  this.audit({ type: 'auto-resume-failed', reason: pr.reason, text: String(pr.text || '').slice(0, 60), page: conn.title, error: '发送后未在页面确认' });
                  this.log('[自动追问继续] 发送未生效（页面未出现该消息），稍后重试');
                  conn.lastResumeAt = Date.now() + 12000;
                }
              }
            }
            // 2) 没有待确认的发送时，再找新候选（发起后立即返回，下一轮确认）
            if (!conn.pendingResume) {
              const rc = poll.rc;
              if (rc && rc.skip) {
                // 需真人到现场操作硬件：只记审计与日志，绝不发「继续执行」（否则无限循环）
                this.audit({ type: 'auto-resume-skipped', reason: rc.reason, text: String(rc.text || '').slice(0, 80), page: conn.title });
                this.log('[自动追问继续] 检测到需真人现场操作，本轮跳过追问：' + String(rc.text || '').slice(0, 60));
              } else if (rc && rc.reason) {
                // v1.9.6 追问分诊：已答完 / 在反问用户 / 收尾客套的回复不再自动发「继续执行」
                const rsample = (rc.tail && rc.text && rc.tail !== rc.text)
                  ? (String(rc.text) + ' … ' + String(rc.tail))
                  : String(rc.tail || rc.text || '');
                const cls = classifyResumeReply(rsample, { runEnded: rc.reason !== 'stopped', tail: String(rc.tail || rc.text || ''), fullLength: rc.len });
                if (cls.action !== 'send') {
                  if (conn._resumeSkipSig !== rc.sig) {
                    conn._resumeSkipSig = rc.sig;
                    this.log('[自动追问继续] 回复看起来已答完（' + cls.why + '），不发「继续执行」：' + String(rc.text || '').slice(0, 50));
                  }
                } else {
                  const sendReason = cls.reason || rc.reason;
                  const coolingR = conn.lastResumeSig === rc.sig && Date.now() - conn.lastResumeAt < 20000;
                  if (!coolingR) {
                    conn.lastResumeSig = rc.sig;
                    conn.lastResumeAt = Date.now();
                    const phrase = String(rcfg.phrase || '继续执行');
                    let sr = null;
                    try {
                      sr = await conn.cdp.evaluate(
                        'window.__DBFLOW__.sendResumeMessage(' + JSON.stringify(phrase) + ')'
                      );
                    } catch (e) { /* 页面跳转中，下一轮重试 */ }
                    if (sr && sr.ok) conn.pendingResume = Object.assign({}, rc, { reason: sendReason });
                    else {
                      this.audit({ type: 'auto-resume-failed', reason: sendReason, text: String(rc.text || '').slice(0, 60), page: conn.title, error: (sr && sr.error) || '页面发送异常' });
                      this.log('[自动追问继续] 发送未生效：' + ((sr && sr.error) || '页面异常'));
                      conn.lastResumeAt = Date.now() + 12000;
                    }
                  }
                }
              }
            }
          }
        } catch (e) {
          // 页面跳转 / 销毁 / evaluate 失败，下一轮重试即可
        }
      }

      // v1.9.4 多会话待确认队列：跨页面合并去重；按策略（默认关闭/限频/不打断生成中会话）自动切换
      try {
        this.updatePendingQueue(pageQueue);
        if (sawPageState) await this.maybeQueueSwitch(pageQueue);
      } catch (e) { /* 队列逻辑异常不影响主循环 */ }

      // 页面任务运行状态边沿（关机增强版：页面任务结束 / 新页面任务开始）
      const pageRunningPrev = this.pageRunning;
      if (sawPageState) {
        this.pageRunning = pageRunningNow;
        this.pageRunningCount = pageRunningCount;
        this.pendingConfirmCount = pendingConfirmCount;
      }
      if (!pageRunningPrev && this.pageRunning && this.power.shutdownStatus().scheduled) {
        this.power.cancelShutdown();
        this.audit({ type: 'auto-shutdown-cancelled', reason: 'page-task-start' });
        this.log('[电脑] 检测到页面任务开始运行，已取消自动电源动作倒计时');
      }

      // UAC 人工介入检测（节流；只记录/暂停自动动作，不尝试点击）
      // 不阻塞主循环：慢机器上 tasklist / PowerShell 可能要十几秒，放到后台执行
      try { this.checkUac().catch(function () { /* ignore */ }); } catch (e) { /* ignore */ }

      // 自动化调度
      await this.engine.tick();

      if (pageRunningPrev && !this.pageRunning) {
        const dbPower = store.load().power || {};
        if (dbPower.shutdownAfterPageTasks && this.engine.running.size === 0) {
          this.triggerPower(dbPower.action, 'page-tasks-done');
        }
      }

      // v1.8.6：关机结果自检 —— 能走到这里说明上一次自动关机并没有真的关掉机器
      try { this.checkPowerResult(); } catch (e) { /* 自检失败不影响主循环 */ }

      // 关机增强版：一次性定时 / 每日定时 / 空闲计时 / waitForIdle 延后执行
      this.checkPowerScenarios();

      // v1.9.2：idle 事件（连续空闲 ≥60 秒触发一次）与登录失效巡检（约每 10 秒）
      try {
        const busy = this.engine.running.size > 0 || this.pageRunningCount > 0 || this.pendingConfirmCount > 0 || !!this.pageRunning;
        // v1.10 自适应轮询：按本轮是否忙碌决定下一轮间隔（忙碌 400ms；空闲 1600ms，连续空闲 4 轮后 2000ms）
        this._pollBusy = busy;
        if (busy) this._pollIdleTicks = 0;
        else this._pollIdleTicks = Math.min(1000, (this._pollIdleTicks || 0) + 1);
        if (busy) {
          this._idleSinceTs = 0;
          this._idleEventFired = false;
        } else {
          if (!this._idleSinceTs) this._idleSinceTs = Date.now();
          if (!this._idleEventFired && Date.now() - this._idleSinceTs >= 60000) {
            this._idleEventFired = true;
            this.engine.emitEvent('idle').catch(function () {});
          }
        }
        if (++this._loginCheckTick >= 15) {
          this._loginCheckTick = 0;
          // v1.9.5：页面登录态健康检查（登录失效提示 / 登录页 / 401 迹象 → login-expired；恢复 → login-restored）
          try { await this.checkLoginHealth(); } catch (e2) { /* 登录态检查失败不影响主循环 */ }
        }
      } catch (e) { /* 事件检测失败不影响主循环 */ }

      // v1.8.8：豆包守护已移到 tick 开头（见上），确保 CDP 不可达时仍会执行自愈。

      if (!this.readyAnnounced) {
        this.readyAnnounced = true;
        this.downAnnounced = false;
        this.log('[就绪] 已连接调试端口 ' + this.port + '，发现 ' + targets.length + ' 个页面');
        // v1.10.9：豆包升级后自动记录版本指纹，便于第一时间发现 DOM 适配退化
        this.checkDoubaoVersion().catch(function () {});
      }
    } catch (e) {
      // v1.10.11：CDP 掉线后重置就绪标记——豆包重启/升级回来时重新走「[就绪]」并复检版本与适配
      this.readyAnnounced = false;
      if (!this.downAnnounced) {
        this.downAnnounced = true;
        this.log('[等待] 无法访问调试端口 ' + this.port + '：' + e.message);
      }
      // v1.10：CDP 不可达按空闲处理（降频重试），豆包恢复后由守护自愈与下一轮 tick 接管
      this._pollBusy = false;
      this._pollIdleTicks = Math.min(1000, (this._pollIdleTicks || 0) + 1);
    } finally {
      this.tickBusy = false;
    }
  }

  /** 只读读取 CDP /json/version，版本变化写审计；绝不影响主循环或豆包进程 */
  async checkDoubaoVersion() {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 3000);
    let browser = '';
    try {
      const r = await fetch('http://' + this.cdpHost + ':' + this.port + '/json/version', { signal: ctl.signal });
      if (r.ok) {
        const j = await r.json();
        browser = String(j && j.Browser ? j.Browser : '');
      }
    } catch (e) { /* 忽略，下一轮再试 */ }
    finally { clearTimeout(t); }
    if (!browser) return;
    const chromium = adapt.recordDaemonVersion(browser, undefined, this._adaptState);
    if (chromium) {
      this.audit({ type: 'doubao-version', browser: browser, chromium: chromium });
      this.log('[适配] 检测到豆包 CDP 版本 ' + browser + '，可运行 dbflow adapt 做只读适配自检');
      // v1.10.11：首次连接或版本变化（含豆包升级后重连）自动排一次只读适配自检
      if (this.adaptSelfCheck) this.scheduleAdaptCheck(browser);
    }
  }

  /** v1.10.11：排一次后台适配自检（延迟等待页面稳定）；同一时间只跑一个 */
  scheduleAdaptCheck(browser, delayMs) {
    if (!this.adaptSelfCheck && delayMs === undefined) return false;
    const st = this._adaptCheck || (this._adaptCheck = { running: false, tries: 0, browser: '', timer: null });
    if (st.running) return false;
    st.running = true;
    st.browser = String(browser || '');
    if (delayMs === undefined) st.tries = 0;
    const wait = Number(delayMs) || this.adaptDelayMs;
    st.timer = setTimeout(() => { this.runAdaptSelfCheck().catch(() => {}); }, wait);
    if (st.timer && st.timer.unref) st.timer.unref();
    return true;
  }

  /** 后台执行只读探针并处理结果；任何异常都不影响主循环 */
  async runAdaptSelfCheck() {
    const st = this._adaptCheck;
    if (!st) return null;
    try {
      const report = await adapt.probeAll(this.port);
      return this.handleAdaptReport(report, st.browser);
    } catch (e) {
      st.running = false;
      this.log('[适配] 自动自检异常：' + (e && e.message ? e.message : e));
      return null;
    }
  }

  /**
   * 处理适配自检报告：ok 记审计与日志；未通过（页面可能仍在初始化）先延迟重试一次，
   * 仍不通过则写适配报告 + 审计 + 通知（adapt 事件类别）。返回 { action:'done'|'retry'|'notify', level }。
   */
  handleAdaptReport(report, browser) {
    const st = this._adaptCheck || (this._adaptCheck = { running: false, tries: 0, browser: '', timer: null });
    const sum = (report && report.summary) || {};
    const level = String(sum.level || 'missing');
    const pages = Number(sum.pages || 0);
    const okPages = Number(sum.okPages || 0);
    const br = String(browser || (report && report.browser && report.browser.raw) || st.browser || '');
    const advice = Array.isArray(sum.advice) && sum.advice.length ? String(sum.advice[0]) : '';
    try { adapt.saveReport(report, store.HOME); } catch (e) { /* 报告写入失败不影响判定 */ }
    if (level === 'ok' || level === 'skipped') {
      st.running = false;
      st.tries = 0;
      this.audit({ type: 'doubao-adapt', level: level, browser: br, pages: pages, okPages: okPages });
      this.log(level === 'skipped'
        ? '[适配] 自动自检跳过：当前无对话页（仅后台页/创作页），不判失败也不发通知'
        : '[适配] 自动自检通过：' + br + '（对话页 ' + okPages + '/' + pages + ' 命中）');
      return { action: 'done', level: level, pages: pages, okPages: okPages };
    }
    // v1.10.14：所有已评分对话页都还在「空白/未渲染完成」时属于冷启动等待，不消耗正式失败次数、不记审计、不弹通知
    const coldBlank = pages > 0 && Number(sum.blank || 0) >= pages && okPages === 0;
    if (coldBlank && st.tries < this.adaptPendingMax) {
      st.tries += 1;
      st.running = true;
      st.timer = setTimeout(() => { this.runAdaptSelfCheck().catch(() => {}); }, this.adaptRetryMs);
      if (st.timer && st.timer.unref) st.timer.unref();
      this.log('[适配] 自动自检暂缓（对话页尚未渲染完成，第 ' + st.tries + '/' + this.adaptPendingMax + ' 次等待），' + Math.round(this.adaptRetryMs / 1000) + ' 秒后再查');
      return { action: 'wait', level: level, pages: pages, okPages: okPages };
    }
    if (st.tries < 1) {
      st.tries += 1;
      st.running = true;
      st.timer = setTimeout(() => { this.runAdaptSelfCheck().catch(() => {}); }, this.adaptRetryMs);
      if (st.timer && st.timer.unref) st.timer.unref();
      this.log('[适配] 自动自检暂未通过（' + level + '），' + Math.round(this.adaptRetryMs / 1000) + ' 秒后重试一次');
      return { action: 'retry', level: level, pages: pages, okPages: okPages };
    }
    st.running = false;
    st.tries = 0;
    this.audit({ type: 'doubao-adapt', level: level, browser: br, pages: pages, okPages: okPages });
    this.log('[适配] 自动自检未通过（' + level + '）：请对照 docs/DOUBAO-UPGRADE-PLAYBOOK.md 检查，或双击 Check-Doubao-Adapt.cmd 重跑');
    const text = '豆包 ' + br + ' 适配自检未完全通过（' + level + '）：' + (advice || '请查看适配报告');
    try {
      const r = this.emitNotice({ category: 'adapt', text: text, key: 'adapt:' + br, throttleMs: 6 * 3600 * 1000 });
      if (r && typeof r.catch === 'function') r.catch(() => {});
    } catch (e) { /* 通知失败不影响主循环 */ }
    return { action: 'notify', level: level, pages: pages, okPages: okPages };
  }

  /* =================== 页面 RPC =================== */

  primaryConn() {
    let best = null;
    for (const conn of this.conns.values()) {
      if (!conn.injected) continue;
      if (!best) best = conn;
      const txt = ((conn.url || '') + ' ' + (conn.title || '')).toLowerCase();
      if (this.targetMatch && txt.includes(this.targetMatch)) return conn;
    }
    return best;
  }

  async pageEval(expr) {
    const conn = this.primaryConn();
    if (!conn) throw new Error('没有已注入的页面（先启动/连接豆包客户端）');
    return await conn.cdp.evaluate(expr);
  }

  /**
   * v2.5.2：一次 CDP 往返取得整轮轮询快照（页面侧 pollTick）。
   * 旧注入版本或测试夹具没有 pollTick 时逐项回退，保证行为一致。
   * 返回 { tk, patrol, cand, missed, cc, cf, rc }。
   */
  async pollPage(conn, opts) {
    opts = opts || {};
    const out = { tk: null, patrol: null, cand: null, missed: null, cc: null, cf: null, rc: null };
    const expr = '(function(){var a=window.__DBFLOW__;return a&&a.pollTick?a.pollTick(' + JSON.stringify(opts) + '):null;})()';
    try {
      const snap = await conn.cdp.evaluate(expr);
      if (snap && snap.ok) {
        return {
          tk: snap.enhance || null,
          patrol: snap.patrol || null,
          cand: snap.candidate || null,
          missed: snap.missed || null,
          cc: snap.continue || null,
          cf: snap.resumeConfirm || null,
          rc: snap.resume || null
        };
      }
    } catch (e) { /* 页面跳转中：回退逐项调用，由各分支自行吞掉异常 */ }
    try { out.tk = await conn.cdp.evaluate('(function(){var a=window.__DBFLOW__;return a&&a.autoEnhanceTick?a.autoEnhanceTick(' + Number(opts.runCount) + '):null;})()'); } catch (e) { /* ignore */ }
    if (opts.patrol) {
      try { out.patrol = await conn.cdp.evaluate('(function(){var a=window.__DBFLOW__;return a&&a.findPendingConfirmChats?a.findPendingConfirmChats({throttleDeep:true}):null;})()'); } catch (e) { /* ignore */ }
    }
    try { out.cand = await conn.cdp.evaluate('(function(){var a=window.__DBFLOW__;if(!a)return {gone:true};return a.findAllowCandidate();})()'); } catch (e) { /* ignore */ }
    if (!out.cand) {
      try { out.missed = await conn.cdp.evaluate('(function(){var a=window.__DBFLOW__;return a&&a.authSignalSnapshot?a.authSignalSnapshot():null;})()'); } catch (e) { /* ignore */ }
    }
    if (opts.autoContinue) {
      try { out.cc = await conn.cdp.evaluate('(function(){var a=window.__DBFLOW__;return a&&a.findContinueCandidate?a.findContinueCandidate():null;})()'); } catch (e) { /* ignore */ }
    }
    if (opts.autoResume) {
      if (opts.confirmResume) {
        try { out.cf = await conn.cdp.evaluate('(function(){var a=window.__DBFLOW__;return a&&a.confirmResumeSent?a.confirmResumeSent():null;})()'); } catch (e) { /* ignore */ }
      } else {
        try { out.rc = await conn.cdp.evaluate('(function(){var a=window.__DBFLOW__;return a&&a.findResumeCandidate?a.findResumeCandidate(' + JSON.stringify(opts.resumeCfg) + '):null;})()'); } catch (e) { /* ignore */ }
      }
    }
    return out;
  }

  /** v1.9.7：页面桌面通知（优先）；页面 Notification 不可用/被拒时返回 false，由 emitNotice 降级到面板 */
  async desktopNotify(text) {
    const msg = String(text || '').slice(0, 200);
    if (!msg) return false;
    if (this.notifyDesktopFn) {
      try { return !!(await this.notifyDesktopFn(msg)); } catch (e) { return false; }
    }
    try {
      const r = await this.pageEval('(function(m){try{if(typeof Notification!=="undefined"){var n=null;try{n=new Notification("豆Flow",{body:m});}catch(e){}if(n){setTimeout(function(){try{n.close();}catch(e){}},8000);return true;}}}catch(e){}return false;})(' + JSON.stringify(msg) + ')');
      return r === true || r === 'true';
    } catch (e) {
      return false;
    }
  }

  /**
   * v1.9.7 通知中心统一入口：
   *   - 事件开关细粒度控制（events.login / uac / missed / power / automation）
   *   - 总开关关闭 → 不记录也不弹；免打扰时段 → 不弹桌面通知，仅记入面板（urgent 可穿透）
   *   - 桌面通知失败 → 仍记入面板并返回 desktop=false（悬浮球角标 + 面板提示即降级通道）
   * input: { category, text, urgent?, key?, throttleMs?, desktop?, log? }
   * 返回 { ok, recorded, id?, desktop, quiet, reason, action }
   */
  async emitNotice(input) {
    input = input || {};
    const text = String(input.text == null ? '' : input.text).replace(/\s+/g, ' ').trim().slice(0, 200);
    const category = String(input.category || 'general').slice(0, 30);
    if (!text) return { ok: false, recorded: false, desktop: false, quiet: false, reason: 'empty', action: 'skip' };
    const cfg = store.load().notify || {};
    if (cfg.events && cfg.events[category] === false) {
      return { ok: false, recorded: false, desktop: false, quiet: false, reason: 'event-off', action: 'skip' };
    }
    const now = Number(input.now) || Date.now();
    const key = String(input.key || '');
    const throttleMs = Number(input.throttleMs) || 0;
    if (key && throttleMs > 0) {
      const last = this._noticeThrottle[key] || 0;
      if (now - last < throttleMs) return { ok: true, recorded: false, desktop: false, quiet: false, reason: 'throttled', action: 'skip' };
      this._noticeThrottle[key] = now;
    }
    const dec = classifyNotify(cfg, { now: now, urgent: input.urgent === true, desktop: input.desktop });
    if (dec.action === 'skip') {
      return { ok: false, recorded: false, desktop: false, quiet: false, reason: dec.reason, action: 'skip' };
    }
    let desktop = false;
    if (dec.action === 'notify' && dec.desktop) desktop = await this.desktopNotify(text);
    this._noticeSeq += 1;
    const item = {
      id: 'nt-' + now.toString(36) + '-' + this._noticeSeq,
      at: now, category: category, text: text,
      quiet: dec.action === 'defer', desktop: desktop, read: false
    };
    this.notices.unshift(item);
    if (this.notices.length > 50) this.notices.length = 50;
    if (input.log !== false) {
      const head = dec.action === 'defer' ? '[通知] 免打扰时段，仅记入面板：' : (desktop ? '[通知] 已弹桌面通知：' : '[通知] 桌面通知不可用，已记入面板：');
      this.log(head + text.slice(0, 80));
    }
    return { ok: true, recorded: true, id: item.id, desktop: desktop, quiet: dec.action === 'defer', reason: dec.reason, action: dec.action };
  }

  /** v1.9.7 自动化 notify 步骤：返回结构化结果，便于引擎说明降级/免打扰/关闭原因 */
  async notifyStep(text) {
    const r = await this.emitNotice({ category: 'automation', text: text });
    return {
      ok: !!(r && r.ok), desktop: !!(r && r.desktop), quiet: !!(r && r.quiet),
      reason: (r && r.reason) || 'unknown', action: (r && r.action) || 'skip'
    };
  }

  /** 兼容旧调用：自动化 notify 步骤关心是否真的弹出了桌面通知 */
  async notifyUser(text) {
    const r = await this.notifyStep(text);
    return !!r.desktop;
  }

  /** v1.9.7 通知中心状态（给 /api/state 与面板）：未读数 + 最近 30 条 + 当前是否处于免打扰时段 */
  notifyStatus(now) {
    const cfg = store.load().notify || {};
    const nowMs = Number(now) || Date.now();
    let unread = 0;
    for (let i = 0; i < this.notices.length; i++) if (!this.notices[i].read) unread++;
    return {
      unread: unread,
      items: this.notices.slice(0, 30).map(function (n) { return Object.assign({}, n); }),
      quietActive: inQuietHours(cfg, nowMs),
      quietEnabled: cfg.quietEnabled === true
    };
  }

  /** 标记已读：传 id 只标该条，否则全部已读 */
  markNoticesRead(id) {
    let n = 0;
    this.notices.forEach(function (x) {
      if (!x.read && (!id || x.id === id)) { x.read = true; n++; }
    });
    return n;
  }

  clearNotices() {
    this.notices = [];
    return true;
  }

  async pushTheme() {
    for (const conn of this.conns.values()) {
      if (!conn.injected) continue;
      try { await this.pushThemeTo(conn); } catch (e) { /* ignore */ }
    }
  }

  async pushThemeTo(conn) {
    const theme = store.load().theme;
    const pal = accentPalette(theme.accent);
    const payload = {
      takeOver: !!theme.takeOver,
      mode: theme.mode,
      css: buildThemeCss(theme),
      video: wallpaperPayload(theme),
      accent: pal,
      local: localWallpaperPayload(theme)
    };
    await conn.cdp.evaluate('window.__DBFLOW__ && window.__DBFLOW__.applyTheme(' + JSON.stringify(payload) + ')');
  }

  /* =================== 账号 =================== */

  /**
   * v1.9.5 登录态健康检查：遍历已注入页面调用 probeLoginState()，优先采信明确结果（ok / expired），
   * 全部页面均为 unknown 时才记 unknown（不覆盖此前的失效告警，也不误触发事件）。
   */
  async checkLoginHealth() {
    const now = Date.now();
    const h = this.accountHealth;
    let picked = null;
    let pickedConn = null;
    for (const conn of this.conns.values()) {
      if (!conn.injected) continue;
      let probe = null;
      try {
        probe = await conn.cdp.evaluate('window.__DBFLOW__ && window.__DBFLOW__.probeLoginState ? window.__DBFLOW__.probeLoginState() : null');
      } catch (e) { probe = null; }
      const c = classifyLoginProbe(probe);
      if (c.status === 'ok' || c.status === 'expired') { picked = { c: c, probe: probe }; pickedConn = conn; break; }
      if (!picked) { picked = { c: c, probe: probe }; pickedConn = conn; }
    }
    if (!picked) {
      h.at = now;
      if (h.status === 'unknown') h.reason = 'no-page';
      return h;
    }
    this.applyLoginHealth(picked.c, picked.probe, pickedConn ? pickedConn.title : '');
    return h;
  }

  /**
   * 把一次探测判定应用到 this.accountHealth：
   *   - 首次进入 expired 边沿：写 login-expired 审计 + 触发事件 + 日志（持续失效不重复）
   *   - 从 expired 恢复为 ok：写 login-restored 审计 + 日志
   *   - unknown 不改变状态判定（页面跳转/加载中不误报恢复或失效）
   */
  applyLoginHealth(c, probe, page) {
    c = c || { status: 'unknown', reason: '', evidence: '' };
    const h = this.accountHealth;
    const now = Date.now();
    const prev = h.status;
    const becameExpired = c.status === 'expired' && !this._loginExpired;
    const becameOk = c.status === 'ok' && this._loginExpired;
    if (prev !== c.status) h.since = now;
    h.status = c.status;
    h.at = now;
    h.reason = c.reason || '';
    h.evidence = c.evidence || '';
    if (probe && probe.uid) h.uid = String(probe.uid).slice(0, 60);
    if (c.status === 'ok') h.lastOkAt = now;
    if (c.status === 'expired') h.lastExpiredAt = now;
    if (becameExpired) {
      this._loginExpired = true;
      this.audit({ type: 'login-expired', reason: c.reason || '', evidence: String(c.evidence || '').slice(0, 80), page: page || '' });
      try { this.engine.emitEvent('login-expired').catch(function () {}); } catch (e) { /* ignore */ }
      this.log('[人工介入] 检测到豆包登录态失效（' + (c.reason || 'unknown') + '）：' + (c.evidence || '无附加迹象') + '，需人工重新登录');
      this.emitNotice({ category: 'login', text: '豆包登录态已失效，请重新登录账号（' + (c.reason || '页面探测') + '）', urgent: true }).catch(function () {});
    } else if (becameOk) {
      this._loginExpired = false;
      h.lastRestoredAt = now;
      this.audit({ type: 'login-restored', reason: c.reason || '', page: page || '' });
      this.log('[账号] 登录态已恢复（' + (c.reason || 'ok') + '）');
    }
    return h;
  }

  /**
   * v1.9.5 切换前自动快照：把当前页面登录态保存下来，避免切走后当前账号登录态丢失。
   *   - 当前已激活账号与目标相同：跳过
   *   - 当前登录态已失效：跳过（不把失效态覆盖进快照）
   *   - 当前激活账号存在且 uid 一致（或任一方无 uid）：刷新该账号快照（cookies / storage / uid / updatedAt）
   *   - 当前无激活账号，或页面登录的已不是该激活账号（uid 不一致）：存为「切号前自动快照」（已有则覆盖）
   * 返回 { action: 'skipped' | 'updated' | 'created', name, id }
   */
  async autoSnapshotBeforeSwitch(targetId) {
    const conn = this.primaryConn();
    if (!conn || !this.server) return { action: 'skipped', reason: 'no-page' };
    const list = this.server.loadAccounts();
    const active = list.find(function (a) { return a.active; });
    if (active && active.id === targetId) return { action: 'skipped', reason: 'same-account', name: active.name, id: active.id };
    if (this.accountHealth && this.accountHealth.status === 'expired') return { action: 'skipped', reason: 'expired' };
    const snap = await this.captureAccount(active ? active.name : '切号前自动快照');
    const ts = new Date().toISOString();
    // 当前激活的就是「切号前自动快照」槽位时，直接就地更新该槽位（不因 uid 变化又新建一条同名快照）
    const isAutoSlot = !!(active && active.name === '切号前自动快照');
    if (active && (isAutoSlot || !active.uid || !snap.uid || active.uid === snap.uid)) {
      active.cookies = snap.cookies; active.storage = snap.storage;
      active.uid = snap.uid || active.uid || '';
      active.url = snap.url || active.url || '';
      active.updatedAt = ts; active.autoSnapshotAt = ts;
      this.server.writeAccount(active);
      this.audit({ type: 'account-auto-snapshot', action: 'updated', account: active.name, accountId: active.id });
      this.log('[账号] 切换前已自动快照当前登录态「' + active.name + '」（cookie ' + (snap.cookies || []).length + ' 个）');
      return { action: 'updated', name: active.name, id: active.id };
    }
    const fixed = list.find(function (a) { return a.name === '切号前自动快照'; });
    if (fixed) {
      fixed.cookies = snap.cookies; fixed.storage = snap.storage;
      fixed.uid = snap.uid || fixed.uid || '';
      fixed.url = snap.url || fixed.url || '';
      fixed.updatedAt = ts; fixed.autoSnapshotAt = ts;
      this.server.clearActiveAccount();
      fixed.active = true;
      this.server.writeAccount(fixed);
      this.audit({ type: 'account-auto-snapshot', action: 'updated-auto', account: fixed.name, accountId: fixed.id });
      this.log('[账号] 切换前已自动快照当前登录态「' + fixed.name + '」（覆盖上次自动快照）');
      return { action: 'updated', name: fixed.name, id: fixed.id };
    }
    const created = Object.assign({}, snap, {
      id: 'acc-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
      name: '切号前自动快照', note: '切换账号前自动保存', active: true,
      createdAt: ts, updatedAt: ts, autoSnapshotAt: ts
    });
    this.server.clearActiveAccount();
    this.server.writeAccount(created);
    this.audit({ type: 'account-auto-snapshot', action: 'created', account: created.name, accountId: created.id });
    this.log('[账号] 切换前已自动快照当前登录态「' + created.name + '」');
    return { action: 'created', name: created.name, id: created.id };
  }

  async captureAccount(name) {
    const conn = this.primaryConn();
    if (!conn) throw new Error('没有已注入的页面（先启动/连接豆包客户端）');
    let cookies = [];
    try {
      const r = await conn.cdp.send('Network.getAllCookies');
      cookies = (r && r.cookies) || [];
    } catch (e) { /* 某些环境拿不到 cookie，不影响 storage 快照 */ }

    const raw = await conn.cdp.evaluate(
      '(function(){var o={local:{},session:{}};try{for(var i=0;i<localStorage.length;i++){var k=localStorage.key(i);o.local[k]=localStorage.getItem(k);}}catch(e){}' +
      'try{for(var j=0;j<sessionStorage.length;j++){var k2=sessionStorage.key(j);o.session[k2]=sessionStorage.getItem(k2);}}catch(e){}' +
      'return JSON.stringify(o);})()'
    );
    const storage = JSON.parse(raw || '{"local":{},"session":{}}');
    const existing = this.server ? this.server.loadAccounts() : [];
    const uid = extractAccountUid({ storage: storage, cookies: cookies });
    const createdAt = new Date().toISOString();
    const base = String(name || '').trim() || defaultAccountName(uid, existing, createdAt);
    const acc = {
      id: 'acc-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
      name: base,
      note: '',
      uid: uid,
      createdAt: createdAt,
      url: conn.url,
      cookies: cookies,
      storage: storage,
      active: false
    };
    this.log('[账号] 已备份登录态「' + acc.name + '」' + (uid ? '（uid ' + uid + '）' : '') + '（cookie ' + cookies.length + ' 个，storage ' + Object.keys(storage.local).length + ' 项）');
    return acc;
  }

  async switchAccount(id) {
    const conn = this.primaryConn();
    if (!conn) throw new Error('没有已注入的页面');
    if (!this.server) throw new Error('本地 API 未启动，无法读取账号备份');
    const acc = this.server.loadAccounts().find(function (a) { return a.id === id; });
    if (!acc) throw new Error('账号不存在: ' + id);

    // v1.9.5 切换前自动快照：先把当前登录态存入快照，防止切走后丢失（失败不阻断切换）
    try {
      await this.autoSnapshotBeforeSwitch(id);
    } catch (e) {
      this.log('[账号] 切换前自动快照失败（继续切换）：' + e.message);
    }

    // 1) 恢复 cookie
    try {
      await conn.cdp.send('Network.clearBrowserCookies');
      if (acc.cookies && acc.cookies.length) {
        await conn.cdp.send('Network.setCookies', { cookies: acc.cookies });
      }
    } catch (e) {
      this.log('[账号] 恢复 cookie 失败（可忽略）：' + e.message);
    }

    // 2) 恢复 localStorage / sessionStorage
    const payload = JSON.stringify(acc.storage || { local: {}, session: {} });
    await conn.cdp.evaluate(
      '(function(){var s=' + payload + ';try{localStorage.clear();var l=s.local||{};Object.keys(l).forEach(function(k){localStorage.setItem(k,l[k]);});}catch(e){}' +
      'try{sessionStorage.clear();var ss=s.session||{};Object.keys(ss).forEach(function(k){sessionStorage.setItem(k,ss[k]);});}catch(e){}' +
      'return true;})()'
    );
    this.lastAccountName = acc.name; // v1.9.2：自动化变量 {{account}}
    this.audit({ type: 'account-switch', account: acc.name, accountId: acc.id });
    this.log('[账号] 已切换到「' + acc.name + '」，页面即将重载');
    // 3) 重载页面让新登录态生效
    try { await conn.cdp.evaluate('location.reload(); true'); } catch (e) { /* reload 后 evaluate 可能断开 */ }
    conn.injected = false;
    return { id: acc.id, name: acc.name };
  }

  /**
   * 登录新账号（对齐 WorkDaddy 账号页的「选择登录方式」）：
   *   - fakeExit（假退出·推荐）：先把当前登录态存成快照（避免身份过期），再清空
   *     cookie/localStorage/sessionStorage 并重载到未登录态，用户可在豆包里登录新号；
   *     旧账号随时可从「已备份账号」切回。
   *   - incognito（无痕登录）：不动当前登录态，仅给出引导，让用户在豆包的无痕/新窗口
   *     完成授权后回来点「备份当前账号」收录。
   */
  async loginNewAccount(mode, name) {
    const conn = this.primaryConn();
    if (!conn) throw new Error('没有已注入的页面（先启动/连接豆包客户端）');

    if (mode === 'incognito') {
      this.audit({ type: 'login-mode', mode: 'incognito' });
      this.log('[账号] 无痕登录：当前登录态保持不变，请在无痕/新窗口完成授权后点「备份当前账号」');
      return {
        mode: 'incognito',
        message: '当前账号未退出。请在豆包的无痕窗口或浏览器中完成新账号授权，然后回来点「备份当前账号」收录。'
      };
    }

    // 默认 fakeExit：先备份当前账号，再退出到登录页
    let backup = null;
    try {
      backup = await this.captureAccount(typeof name === 'string' ? name : '');
      if (this.server && backup) {
        this.server.clearActiveAccount();
        backup.active = true;
        this.server.writeAccount(backup);
      }
    } catch (e) {
      this.log('[账号] 假退出前备份失败（继续退出）：' + e.message);
    }

    // 清空登录态并重载，让豆包进入登录页
    try { await conn.cdp.send('Network.clearBrowserCookies'); } catch (e) { /* ignore */ }
    await conn.cdp.evaluate(
      '(function(){try{localStorage.clear();}catch(e){}try{sessionStorage.clear();}catch(e){}return true;})()'
    );
    this.audit({ type: 'login-mode', mode: 'fakeExit', backedUp: !!backup });
    this.log('[账号] 假退出：已备份当前账号并清空登录态，页面即将重载到登录页');
    try { await conn.cdp.evaluate('location.reload(); true'); } catch (e) { /* reload 会断开 evaluate */ }
    conn.injected = false;
    return {
      mode: 'fakeExit',
      backedUp: !!backup,
      account: backup ? { id: backup.id, name: backup.name } : null,
      message: '当前账号已备份（可随时切回），已退出到登录页。请在豆包里登录新账号，登录后点「备份当前账号」收录。'
    };
  }

  /* =================== 会话 =================== */

  async syncSessions() {
    const convs = await this.pageEval('window.__DBFLOW__.listConversations()');
    const list = Array.isArray(convs) ? convs : [];
    const activeAcc = this.server ? this.server.loadAccounts().find(function (a) { return a.active; }) : null;
    let added = 0;
    store.update(function (db) {
      list.forEach(function (c) {
        const existing = db.sessions.find(function (s) { return s.id === c.id; });
        if (existing) {
          existing.title = c.title || existing.title;
          existing.updatedAt = Date.now();
        } else {
          db.sessions.unshift({
            id: c.id, title: c.title || '未命名会话', account: activeAcc ? activeAcc.name : '',
            updatedAt: Date.now(), messages: [], source: 'page'
          });
          added++;
        }
      });
      if (db.sessions.length > 200) db.sessions.length = 200;
    });
    this.log('[会话] 已同步页面会话列表：' + list.length + ' 个（新增 ' + added + '）');
    return { count: list.length, added: added };
  }

  async captureSession(title) {
    const msgs = await this.pageEval('window.__DBFLOW__.getTranscript()');
    const list = Array.isArray(msgs) ? msgs : [];
    const activeAcc = this.server ? this.server.loadAccounts().find(function (a) { return a.active; }) : null;
    const firstUser = list.find(function (m) { return m.role === 'user'; });
    const t = String(title || '').trim() || (firstUser ? firstUser.text.slice(0, 24) : '') || ('对话 ' + new Date().toLocaleTimeString('zh-CN'));
    const ses = {
      id: 'ses-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
      title: t, account: activeAcc ? activeAcc.name : '', updatedAt: Date.now(), messages: list, source: 'capture'
    };
    store.update(function (db) { db.sessions.unshift(ses); if (db.sessions.length > 200) db.sessions.length = 200; });
    this.log('[会话] 已保存当前对话「' + t + '」（' + list.length + ' 条消息）');
    return ses;
  }

  async startNewChatWith(text) {
    return await this.pageEval('window.__DBFLOW__.startNewChatWith(' + JSON.stringify(String(text || '')) + ')');
  }

  async forkSession(messages) {
    const list = Array.isArray(messages) ? messages : [];
    const text = '【会话分支】以下是分叉点之前的对话，请基于它继续：\n' +
      list.map(function (m) { return (m.role === 'assistant' ? '助手' : '我') + '：' + String(m.text || '').slice(0, 500); }).join('\n').slice(0, 2500);
    const r = await this.startNewChatWith(text);
    const ses = {
      id: 'fork-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
      title: '分支 · ' + (list.length ? String(list[list.length - 1].text || '').slice(0, 16) : '会话'),
      account: '', updatedAt: Date.now(), messages: list, source: 'fork'
    };
    store.update(function (db) { db.sessions.unshift(ses); if (db.sessions.length > 200) db.sessions.length = 200; });
    this.audit({ type: 'session-fork', messages: list.length });
    this.log('[会话] 已从第 ' + list.length + ' 条消息处创建分支并发送到新对话');
    return { ok: !!(r && r.ok), session: { id: ses.id, title: ses.title }, result: r };
  }

  /* =================== 休眠 =================== */

  powerAction(action) {
    if (action === 'prevent') {
      const st = this.power.prevent();
      store.update(function (db) { db.power.preventSleep = true; });
      return st;
    }
    if (action === 'allow') {
      const st = this.power.allow();
      store.update(function (db) { db.power.preventSleep = false; });
      return st;
    }
    return this.power.status();
  }

  powerStatus() {
    return this.power.status();
  }

  /** 按当前配置安排一次延时电源动作（已存在倒计时时不重复安排） */
  triggerPower(action, reason, now) {
    if (this.uacPending) {
      this.log('[电脑] 检测到 Windows 管理员授权弹窗（UAC）待人工确认，暂不安排自动电源动作');
      return false;
    }
    const db = store.load();
    const p = db.power || {};
    if (this.power.shutdownStatus().scheduled) return false;
    let delay = Number(p.shutdownDelaySec);
    if (!isFinite(delay) || delay < 0) delay = 60;
    if (delay > 3600) delay = 3600;
    const act = normalizePowerAction(action || p.action);
    this._powerRetryCount = 0;
    this.power.scheduleShutdown(delay, { action: act, reason: reason || '', force: p.forceShutdown !== false });
    this.audit({ type: 'auto-shutdown-scheduled', action: act, reason: reason || '', delaySec: Math.round(delay) });
    this.log('[电脑] 场景「' + (reason || 'manual') + '」已触发：安排 ' + Math.round(delay) + ' 秒后自动' + powerActionLabel(act));
    return true;
  }

  /** 取消已安排/延后的电源动作（手动取消或关闭对应开关时调用） */
  cancelPowerSchedule(reason) {
    this.pendingPower = null;
    const fired = this.power.cancelShutdown();
    if (fired) this.audit({ type: 'shutdown-cancelled', reason: reason || 'manual' });
    return this.powerStatus();
  }

  afterAutomationRun() {
    const db = store.load();
    if (db.power.preventSleep && db.power.autoRestore && this.engine.running.size === 0) {
      this.log('[电脑] 所有自动化任务已结束，自动恢复允许休眠');
      this.powerAction('allow');
    }
    if (db.power.shutdownAfterTasks && this.engine.running.size === 0) {
      this.triggerPower(db.power.action, 'tasks-done');
    }
  }

  /** 新任务开始运行时调用：取消尚未触发的自动电源动作倒计时 */
  onTaskStart() {
    if (this.power.shutdownStatus().scheduled) {
      this.power.cancelShutdown();
      this.audit({ type: 'auto-shutdown-cancelled', reason: 'task-start' });
      this.log('[电脑] 检测到新任务开始运行，已取消自动电源动作倒计时');
    }
  }

  /**
   * 关机增强版多场景调度（每个 tick 调用，也可传 now 单测）：
   *   - 一次性定时 scheduleAt（到时仍有任务且 waitForIdle → 延后到任务结束）
   *   - 每日定时 dailyTime（同一分钟只触发一次；同样受 waitForIdle 控制）
   *   - 无任务空闲 shutdownWhenIdleMinutes 分钟后触发
   *   - 自动化任务结束 / 页面任务结束分别由 afterAutomationRun / tick 边沿触发
   */
  checkPowerScenarios(now) {
    now = now || Date.now();
    if (this.uacPending) return;
    const db = store.load();
    const p = db.power || {};
    // v1.9：用任务"数量"而非布尔判定忙碌。引擎任务 + 页面运行任务 + 侧边栏待确认任务
    // 任何一个 > 0 都算忙，避免"两个任务只算一个"和"漏判导致误关机"。
    const active = this.engine.running.size > 0 || this.pageRunningCount > 0 || this.pendingConfirmCount > 0 || !!this.pageRunning;
    const waitIdle = p.waitForIdle !== false;
    const act = normalizePowerAction(p.action);

    // 1) 延后执行的任务
    if (this.pendingPower) {
      if (active && waitIdle) return;
      const job = this.pendingPower;
      this.pendingPower = null;
      this.log('[电脑] 延后的「' + job.reason + '」场景：任务已空闲，开始执行');
      this.triggerPower(job.action, job.reason, now);
      return;
    }

    // 2) 一次性定时
    if (p.scheduleAt) {
      const target = parseLocalDateTime(p.scheduleAt);
      if (target && now >= target && Number(p.lastScheduleTriggeredAt || 0) !== target) {
        store.update(function (db2) { db2.power.lastScheduleTriggeredAt = target; });
        if (active && waitIdle) {
          this.pendingPower = { action: act, reason: 'schedule-at' };
          this.log('[电脑] 定时场景到点（' + p.scheduleAt + '）但仍有任务在运行，等任务结束后再执行');
        } else {
          this.triggerPower(act, 'schedule-at', now);
        }
        return;
      }
    }

    // 3) 每日定时
    if (p.dailyTime) {
      const hm = localHM(now);
      const day = localDate(now);
      if (hm === p.dailyTime && p.lastDailyDate !== day) {
        store.update(function (db2) { db2.power.lastDailyDate = day; });
        if (active && waitIdle) {
          this.pendingPower = { action: act, reason: 'daily' };
          this.log('[电脑] 每日定时到点（' + p.dailyTime + '）但仍有任务在运行，等任务结束后再执行');
        } else {
          this.triggerPower(act, 'daily', now);
        }
        return;
      }
    }

    // 4) 无任务空闲 N 分钟
    const idleMin = Number(p.shutdownWhenIdleMinutes);
    if (isFinite(idleMin) && idleMin > 0) {
      if (active) {
        // v1.9：一旦变忙，空闲计时和"空闲确认"都清零，杜绝漏判导致的误关机
        this.idleSince = null;
        this._idleConfirmTicks = 0;
      } else {
        if (!this.idleSince) this.idleSince = now;
        if (now - this.idleSince >= idleMin * 60000) {
          // v1.9 二次确认：连续若干个 tick 都判定为空闲才真正安排关机。
          // 页面检测偶发漏判（切会话、渲染卡顿、授权弹窗瞬间）会在后续 tick 被纠正，
          // 这时 active 变 true 会清空确认计数，从而避免误关机。
          this._idleConfirmTicks = (this._idleConfirmTicks || 0) + 1;
          const need = Number(p.idleConfirmTicks) > 0 ? Number(p.idleConfirmTicks) : 6;
          if (this._idleConfirmTicks >= need) {
            this.idleSince = null;
            this._idleConfirmTicks = 0;
            this.audit({ type: 'auto-shutdown-idle-confirmed', idleMin: idleMin, ticks: need,
              pageTasks: this.pageRunningCount, pending: this.pendingConfirmCount });
            this.triggerPower(act, 'idle', now);
          }
        }
      }
    } else {
      this.idleSince = null;
      this._idleConfirmTicks = 0;
    }
  }

  /** shutdown.exe 退出码非 0 时立即留痕（不再静默把「发起」当成「已关机」） */
  onPowerFireResult(r) {
    if (!r || r.ok) return;
    this.audit({
      type: 'auto-shutdown-failed', reason: 'command-error', action: r.action || '',
      mode: r.mode || 'error', code: r.code === undefined ? null : r.code,
      error: String(r.error || '').slice(0, 160)
    });
    let hint = '';
    // v1.8.7：exit 5 = 拒绝访问，历史上是后台进程调 shutdown.exe /t 0（立即关机）被系统所拒。
    // 当前命令已改 /t 8 规避；若仍出现，给出可操作的排查方向而不是一句笼统失败。
    if (r.code === 5) hint = '（拒绝访问：多为后台进程立即关机被系统拒绝；请确认已升级到含 /t 8 修复的版本，并检查安全软件/组策略）';
    this.log('[电脑] 自动电源命令未成功：' + String(r.error || '未知错误').slice(0, 160) + hint);
    this.emitNotice({ category: 'power', text: '自动电源命令未成功：' + String(r.error || '未知错误').slice(0, 100) + hint, key: 'power-fire-fail', throttleMs: 30000 }).catch(function () {});
  }

  /**
   * v1.8.6 关机结果自检：倒计时到点已发起系统动作，但守护进程仍在跑，就说明关机没生效。
   * Windows 上最常见是应用设置了「阻止关机」原因，桌面停在确认界面，shutdown.exe 退出码却是 0。
   * 处理：写审计 + 明确日志（不再静默）→ 以 /f 强制重试一次 → 仍不生效则提示人工检查，避免无限重试。
   */
  checkPowerResult(now) {
    now = now || Date.now();
    const st = this.power.shutdownStatus();
    if (!st.lastFiredAt || st.dryRun || st.lastMode === 'dry-run' || st.lastMode === 'simulated') return false;
    if (this._powerVerifiedFireAt === st.lastFiredAt) return false;
    if (now - st.lastFiredAt < this.powerVerifyMs) return false;
    this._powerVerifiedFireAt = st.lastFiredAt;
    const detail = String(st.lastError || '');
    // 命令报错已由 onPowerFireResult 立即记过审计，这里只补「未生效」日志，避免重复计数
    if (!detail) {
      this.audit({
        type: 'auto-shutdown-failed', reason: st.lastReason || 'unknown', action: st.lastAction || '',
        mode: st.lastMode || '', code: st.lastFireCode === undefined ? null : st.lastFireCode,
        waitedSec: Math.round((now - st.lastFiredAt) / 1000)
      });
    }
    this.log('[电脑] 关机未生效：' + (detail ||
      ('已执行 ' + (st.lastMode || '') + '，' + Math.round((now - st.lastFiredAt) / 1000) + ' 秒后守护仍在运行')) +
      '（动作=' + (st.lastAction || '') + '，场景=' + (st.lastReason || '') + '）');
    this.emitNotice({ category: 'power', text: '自动关机/重启未生效（' + (st.lastAction || '') + '），将强制重试一次，请检查是否有应用阻止关机', key: 'power-verify-fail', throttleMs: 30000 }).catch(function () {});

    // v1.8.7：旧判断 `!st.lastFireForce` 在 forceShutdown 默认开启时恒为 false，重试成死代码。
    // 改为按「本轮是否已重试过」判断，确保未生效时真正补一次强制动作。
    if (this._powerRetryCount < 1) {
      this._powerRetryCount++;
      this.audit({ type: 'auto-shutdown-retry', action: st.lastAction || '', reason: st.lastReason || '', force: true });
      this.log('[电脑] 自动重试一次：以 /f 强制关闭阻止关机的应用（退出码 ' + (st.lastFireCode === undefined ? '?' : st.lastFireCode) + '）');
      this.power.fireShutdown({ force: true, action: st.lastAction, reason: st.lastReason, keepSchedule: true });
      this._powerVerifiedFireAt = 0;  // 让重试产生的 fire 再走一次自检
    } else {
      this.log('[电脑] 仍未生效：请检查是否有应用或系统策略阻止关机（本轮不再自动重试）');
    }
    return true;
  }

  /* =================== 豆包状态守护 =================== */

  doubaoStatus() {
    return this.guard ? this.guard.status() : { autoRestart: false, running: null };
  }

  checkDoubaoStatus(force) {
    if (!this.guard) return Promise.resolve(this.doubaoStatus());
    return this.guard.tick(!!force);
  }

  /** v1.9.1：自愈链路健康自检（mock 演练，不真杀豆包/不影响运行任务），结果记审计 */
  guardSelfTest() {
    const self = this;
    const result = function (r) {
      self.audit({ type: 'guard-selftest', ok: !!r.ok, launched: r.launched || 0, audit: (r.audit || []).join('/') });
      return r;
    };
    if (DoubaoGuard.selfTest) {
      return DoubaoGuard.selfTest().then(result).catch(function (e) {
        const r = { ok: false, error: (e && e.message) ? e.message : String(e), at: Date.now() };
        return result(r);
      });
    }
    return Promise.resolve(result({ ok: false, error: '当前守护版本不支持自检', at: Date.now() }));
  }

  /* =================== UAC 人工介入（v1.8） =================== */

  uacStatus() {
    return {
      pending: !!this.uacPending,
      since: this.uacSince || 0,
      checkedAt: this._lastConsentAt || 0,
      lastError: this.uacLastError || ''
    };
  }

  /** 检测 Windows UAC 弹窗；状态变化时记审计并在弹出时取消/暂停自动电源倒计时 */
  async checkUac(force) {
    const now = Date.now();
    const interval = this._pollBusy ? this.consentIntervalMs : this.consentIdleIntervalMs;
    if (!force && now < this._nextConsentAt) return this.uacStatus();
    if (this._consentBusy) {
      if (!force) return this.uacStatus();
      // 手动检查：若后台正有一次检测在跑，等它结束（最多约 3 秒）后再强制检测一次
      for (let i = 0; i < 60 && this._consentBusy; i++) await sleep(50);
      if (this._consentBusy) return this.uacStatus();
    }
    this._consentBusy = true;
    this._lastConsentAt = now;
    try {
      const r = await this.consentCheckFn();
      if (r === null || r === undefined) {
        this.uacLastError = this.uacPending
          ? 'UAC 检测暂时不可用，暂按上次检测结果'
          : 'UAC 检测不可用（tasklist 与 PowerShell 均失败）';
        return this.uacStatus();
      }
      this.uacLastError = '';
      if (r && !this.uacPending) {
        this.uacPending = true;
        this.uacSince = Date.now();
        this.audit({ type: 'uac-pending', note: '检测到 Windows 管理员授权弹窗（UAC），需人工确认；不会自动点击' });
        this.engine.emitEvent('uac-pending').catch(function () {});
        this.log('[人工介入] 检测到 Windows 管理员授权弹窗（UAC）：请手动确认；已暂停自动电源动作');
        this.emitNotice({ category: 'uac', text: '检测到 Windows 管理员弹窗（UAC），请手动确认（不会自动点击）', urgent: true }).catch(function () {});
        if (this.power.shutdownStatus().scheduled) {
          this.cancelPowerSchedule('uac-pending');
        }
        if (this.pendingPower) this.pendingPower = null;
      } else if (!r && this.uacPending) {
        const dur = this.uacSince ? Math.max(0, Date.now() - this.uacSince) : 0;
        this.uacPending = false;
        this.uacSince = 0;
        this.audit({ type: 'uac-cleared', durationMs: dur });
        this.engine.emitEvent('uac-cleared').catch(function () {});
        this.log('[人工介入] Windows 管理员授权弹窗已关闭（持续 ' + Math.round(dur / 1000) + ' 秒）');
      }
    } catch (e) {
      this.uacLastError = e && e.message ? e.message : String(e);
    } finally {
      this._consentBusy = false;
      // 间隔从本次检测结束算起：慢机器上检测本身要十几秒，避免上一次刚结束又立刻压上下一次；空闲按退避间隔
      this._nextConsentAt = Date.now() + interval;
    }
    return this.uacStatus();
  }


  /* =================== 审计 =================== */

  audit(entry) {
    try {
      ensureDir(AUDIT_DIR);
      // v2.0.0：审计达到 5MB 自动轮转，最多保留 .1/.2/.3 三份历史
      privacy.rotateAuditIfNeeded(store.HOME);
      const file = path.join(AUDIT_DIR, 'no-disturb.jsonl');
      const line = JSON.stringify(Object.assign({ ts: new Date().toISOString() }, entry)) + '\n';
      fs.appendFileSync(file, line, 'utf8');
      // v2.1.0：可选只读回环 Webhook（默认关闭；失败静默、绝不递归写审计）
      if (this.server && typeof this.server.emitWebhook === 'function' && entry && entry.type) {
        Promise.resolve(this.server.emitWebhook(entry.type, entry)).catch(function () { /* ignore */ });
      }
    } catch (e) {
      this.log('[审计] 写入失败：' + e.message);
    }
  }

  /** v2.0.0 令牌轮换后同步到守护与各已注入页面，面板无需重启即恢复鉴权 */
  async onTokenRotated(newToken) {
    this.token = String(newToken || '');
    let synced = 0;
    for (const conn of this.conns.values()) {
      if (!conn.injected || !conn.cdp || conn.cdp.closed) continue;
      try {
        await conn.cdp.evaluate('!!(window.__DBFLOW__ && window.__DBFLOW__.setToken && window.__DBFLOW__.setToken(' + JSON.stringify(this.token) + '))');
        synced++;
      } catch (e) { /* 页面暂不可达，下次注入会取最新 token */ }
    }
    return synced;
  }

  /* =================== 启动/停止 =================== */

  async startServer() {
    if (!this.serve) return null;
    let lastErr = null;
    for (let i = 0; i < 10; i++) {
      const port = this.apiPort + i;
      const srv = new ApiServer({ daemon: this, port: port, host: this.apiHost, logger: (m) => this.log(m) });
      try {
        await srv.start();
        this.server = srv;
        if (port !== this.apiPort) {
          this.log('[API] 端口 ' + this.apiPort + ' 被占用，改用 ' + port);
          this.apiPort = port;
          this.apiBase = 'http://127.0.0.1:' + port;
        }
        store.writeDaemonInfo({
          pid: process.pid,
          apiPort: port,
          cdpPort: this.port,
          startedAt: Date.now()
        });
        return srv;
      } catch (e) {
        lastErr = e;
      }
    }
    this.log('[API] 启动失败：' + (lastErr && lastErr.message));
    return null;
  }

  start() {
    this.stopped = false;
    const loop = () => {
      if (this.stopped) return;
      const next = () => {
        if (this.stopped) return;
        let ms = this.cycleMs;
        if (this.adaptivePoll) {
          ms = adaptiveCycleMs({
            busy: this._pollBusy, idleTicks: this._pollIdleTicks,
            activeMs: this.pollActiveMs, idleMs: this.pollIdleMs, idleMaxMs: this.pollIdleMaxMs
          });
        }
        this.timer = setTimeout(loop, ms);
      };
      this.tick().then(next).catch(next);
    };
    const begin = this.serve && !this.server ? this.startServer() : Promise.resolve(this.server);
    return begin.then(() => { loop(); return this; });
  }

  /** 停止前先让各已注入页面执行 teardown：移除面板 / 定时器 / 监听器 / 注入样式，页面不留外挂痕迹 */
  async teardownPages() {
    const jobs = [];
    for (const conn of this.conns.values()) {
      jobs.push((async () => {
        try {
          if (conn.injected) {
            await conn.cdp.evaluate(
              'window.__DBFLOW__ && typeof window.__DBFLOW__.teardown === "function" ? window.__DBFLOW__.teardown() : null'
            );
            conn.injected = false;
          }
        } catch (e) { /* 页面可能已关闭或跳转，忽略 */ }
      })());
    }
    if (!jobs.length) return;
    await Promise.race([
      Promise.allSettled(jobs),
      new Promise((resolve) => setTimeout(resolve, 800))
    ]);
  }

  /** 优雅退出：先清理页面注入，再关闭连接、API、休眠抑制并删除 daemon.json */
  async stopGraceful() {
    if (this.stopping || this.stopped) return;
    this.stopping = true;
    // v1.10：优雅退出留一行日志，便于事后区分「被正常停止（dbflow stop / 面板停止）」与「被外部结束」
    try { this.log('[退出] 收到停止请求，正在退出守护进程（豆包客户端保持运行）'); } catch (e) { /* ignore */ }
    try { await this.teardownPages(); } catch (e) { /* ignore */ }
    this.stop();
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    for (const conn of this.conns.values()) {
      try { conn.cdp.close(); } catch (e) { /* ignore */ }
    }
    this.conns.clear();
    if (this.server) { try { this.server.stop(); } catch (e) { /* ignore */ } }
    try { this.power.allow(); } catch (e) { /* ignore */ }
    try { this.power.cancelShutdown(); } catch (e) { /* ignore */ }
    store.clearDaemonInfo(process.pid);
  }

  /* =================== v1.9.4 多会话待确认队列 =================== */

  /** 合并各页面上报的待确认会话为只读快照（按 href 去重，等待最久的页面优先） */
  updatePendingQueue(pageQueue) {
    const now = Date.now();
    const seen = {};
    const rows = [];
    const sorted = (pageQueue || []).slice().sort(function (a, b) { return (Number(b.waitedMs) || 0) - (Number(a.waitedMs) || 0); });
    for (const q of sorted) {
      if (!q || !q.href || seen[q.href]) continue;
      seen[q.href] = true;
      rows.push({
        href: q.href, title: String(q.title || '').slice(0, 80),
        since: q.since || now, waitedMs: Math.max(0, now - (q.since || now)),
        current: !!q.current, page: String(q.page || '').slice(0, 80)
      });
    }
    this.pendingQueue = rows.slice(0, 30);
    this.pendingQueueAt = now;
  }

  /**
   * 可选：某个待确认会话连续等待超过设定秒数仍无人处理时自动切过去（默认关闭）。
   * 限频（两次切换至少间隔 minIntervalSec）；免打扰总开关关闭不切；当前会话正在生成/自动化任务运行中绝不切。
   */
  async maybeQueueSwitch(pageQueue) {
    const pol = queuePolicyOf(store.load().enhance);
    if (!pol.auto) return;
    const now = Date.now();
    const rows = (pageQueue || []).map(function (q) {
      return {
        href: q.href, title: q.title || '', waitedMs: Math.max(0, now - (q.since || now)),
        current: !!q.current, master: !!q.master, busy: !!q.busy, conn: q.conn, page: q.page || ''
      };
    });
    const r = pickQueueSwitchCandidate(rows, {
      now: now, lastSwitchAt: this.lastQueueSwitchAt, lastHref: this._queueLastHref || '', auto: pol.auto,
      waitSec: pol.waitSec, minIntervalSec: pol.minIntervalSec
    });
    if (!r.pick) {
      if (r.deferred && now - (this._queueDeferredAt || 0) >= 60000) {
        this._queueDeferredAt = now;
        const w = r.deferred;
        const waitedSec = Math.round((Number(w.waitedMs) || 0) / 1000);
        this.audit({ type: 'queue-switch-deferred', chat: String(w.title || '').slice(0, 60), href: w.href, page: String(w.page || '').slice(0, 80), reason: 'busy', waitedSec: waitedSec });
        this.log('[待确认队列] 「' + String(w.title || w.href).slice(0, 40) + '」已等待 ' + waitedSec + ' 秒，但当前会话正在生成，暂不切换');
      }
      return;
    }
    const pick = r.pick;
    let opened = false;
    try {
      const res = await pick.conn.cdp.evaluate(
        '(function(){var a=window.__DBFLOW__;return !!(a&&a.openPendingChat&&a.openPendingChat(' + JSON.stringify(pick.href) + '));})()'
      );
      opened = res === true || res === 'true';
    } catch (e) { opened = false; }
    if (!opened) return;
    this.lastQueueSwitchAt = now;
    this._queueLastHref = pick.href;
    const waitedSec = Math.round((Number(pick.waitedMs) || 0) / 1000);
    this.audit({ type: 'queue-switch', chat: String(pick.title || '').slice(0, 60), href: pick.href, page: String(pick.page || '').slice(0, 80), waitedSec: waitedSec });
    this.log('[待确认队列] 「' + String(pick.title || pick.href).slice(0, 40) + '」已等待 ' + waitedSec + ' 秒无人处理，已自动切到该会话（限频 ' + pol.minIntervalSec + 's）');
  }

  snapshot() {
    const out = [];
    for (const [id, conn] of this.conns) {
      out.push({ id: id, title: conn.title, url: conn.url, injected: conn.injected });
    }
    return out;
  }
}

module.exports = {
  Daemon: Daemon, DATA_DIR: DATA_DIR, AUDIT_DIR: AUDIT_DIR,
  queuePolicyOf: queuePolicyOf, pickQueueSwitchCandidate: pickQueueSwitchCandidate,
  resyncPolicyOf: resyncPolicyOf, shouldResyncPage: shouldResyncPage,
  adaptiveCycleMs: adaptiveCycleMs,
  patrolShouldReturn: patrolShouldReturn,
  classifyLoginProbe: classifyLoginProbe, classifyResumeReply: classifyResumeReply,
  parseHM: parseHM, inQuietHours: inQuietHours, classifyNotify: classifyNotify
};
