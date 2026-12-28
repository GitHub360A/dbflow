'use strict';

/**
 * 本地 API v2 纯逻辑（零第三方依赖、仅回环 127.0.0.1）：
 *   - 统一错误码（向后兼容旧版 { error: '中文说明' }，同时附 code / requestId）
 *   - 请求限流（滑动窗口，仅作用于写接口，保护本机守护不被异常高频请求打满）
 *   - OpenAPI 3.0.3 机器可读描述（GET /api/v2/openapi.json）
 *   - SSE 事件帧（GET /api/v2/stream）
 *   - 只读回环 Webhook（仅 http://127.0.0.1|localhost|[::1]，默认关闭，载荷脱敏）
 *
 * 安全边界：绝不外发到非回环地址、绝不携带令牌/cookie/账号正文。
 */

const ERROR_CODES = Object.freeze({
  BAD_REQUEST: { status: 400, code: 'BAD_REQUEST', message: '请求参数不合法' },
  UNAUTHORIZED: { status: 401, code: 'UNAUTHORIZED', message: '未授权：缺少或错误的 X-DD-Token' },
  FORBIDDEN: { status: 403, code: 'FORBIDDEN', message: '请求被拒绝' },
  NOT_FOUND: { status: 404, code: 'NOT_FOUND', message: '接口不存在' },
  METHOD_NOT_ALLOWED: { status: 405, code: 'METHOD_NOT_ALLOWED', message: '方法不支持' },
  PAYLOAD_TOO_LARGE: { status: 413, code: 'PAYLOAD_TOO_LARGE', message: '请求体过大' },
  RATE_LIMITED: { status: 429, code: 'RATE_LIMITED', message: '请求过于频繁，请稍后重试' },
  INTERNAL_ERROR: { status: 500, code: 'INTERNAL_ERROR', message: '本地服务内部错误' }
});

function apiError(key, message, extra, requestId) {
  const def = ERROR_CODES[key] || ERROR_CODES.BAD_REQUEST;
  const out = {
    error: message || def.message,
    code: def.code
  };
  if (requestId) out.requestId = String(requestId);
  if (extra && typeof extra === 'object') {
    for (const k of Object.keys(extra)) {
      if (/token|password|secret|cookie|authorization/i.test(k)) continue;
      out[k] = extra[k];
    }
  }
  return { status: def.status, body: out };
}

/** 滑动窗口限流器：按 key 记录时间戳，超限返回 retryAfterMs（毫秒） */
class RateLimiter {
  constructor(opts) {
    opts = opts || {};
    this.windowMs = Math.max(1000, Math.min(600000, Number(opts.windowMs) || 60000));
    this.max = Math.max(1, Math.min(5000, Number(opts.max) || 240));
    this.hits = new Map();
    this.lastPrune = 0;
  }

  check(key, nowMs) {
    const now = Number.isFinite(nowMs) ? nowMs : Date.now();
    const k = String(key == null ? 'loopback' : key);
    if (now - this.lastPrune > this.windowMs) this.prune(now);
    let arr = this.hits.get(k);
    if (!arr) { arr = []; this.hits.set(k, arr); }
    while (arr.length && arr[0] <= now - this.windowMs) arr.shift();
    if (arr.length >= this.max) {
      const retryAfterMs = Math.max(1, arr[0] + this.windowMs - now);
      return { allowed: false, limit: this.max, remaining: 0, retryAfterMs, resetAt: arr[0] + this.windowMs };
    }
    arr.push(now);
    return { allowed: true, limit: this.max, remaining: this.max - arr.length, retryAfterMs: 0, resetAt: arr[0] + this.windowMs };
  }

  prune(nowMs) {
    const now = Number.isFinite(nowMs) ? nowMs : Date.now();
    for (const [k, arr] of this.hits) {
      while (arr.length && arr[0] <= now - this.windowMs) arr.shift();
      if (!arr.length) this.hits.delete(k);
    }
    this.lastPrune = now;
  }

  clear() { this.hits.clear(); this.lastPrune = 0; }
}

function normalizeRateLimit(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const windowMs = Math.max(5000, Math.min(600000, Number.isFinite(Number(r.windowMs)) ? Math.floor(Number(r.windowMs)) : 60000));
  const max = Math.max(10, Math.min(2000, Number.isFinite(Number(r.max)) ? Math.floor(Number(r.max)) : 240));
  return { windowMs, max };
}

/** 严格只允许本机回环 HTTP（禁 https/file/非回环域名/凭据/0.0.0.0/短写 IP） */
function isLoopbackHttpUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return false;
  let u;
  try { u = new URL(value.trim()); } catch (e) { return false; }
  if (u.protocol !== 'http:') return false;
  if (u.username || u.password) return false;
  const h = String(u.hostname || '').toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '[::1]';
}

const WEBHOOK_EVENTS = Object.freeze([
  'auto-allow', 'auto-allow-missed', 'auto-allow-failed',
  'login-expired', 'login-restored', 'doubao-adapt', 'notice'
]);

function normalizeWebhookConfig(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const url = typeof r.url === 'string' ? r.url.trim().slice(0, 500) : '';
  const events = Array.isArray(r.events)
    ? Array.from(new Set(r.events.filter(function (e) { return WEBHOOK_EVENTS.indexOf(e) >= 0; })))
    : ['auto-allow', 'auto-allow-missed', 'auto-allow-failed'];
  return {
    enabled: r.enabled === true,
    url: url,
    events: events.length ? events : ['auto-allow'],
    validUrl: isLoopbackHttpUrl(url)
  };
}

const SENSITIVE_KEY = /token|password|secret|cookie|authorization|credential/i;

/** 载荷脱敏 + 限深限长，防止 Webhook 把本机敏感正文带出进程 */
function sanitizeValue(value, depth) {
  const d = Number(depth) || 0;
  if (d > 4) return '[truncated]';
  if (value == null) return value;
  if (typeof value === 'string') return value.length > 2000 ? value.slice(0, 2000) + '…' : value;
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.slice(0, 30).map(function (v) { return sanitizeValue(v, d + 1); });
  if (typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value).slice(0, 40)) {
      if (SENSITIVE_KEY.test(k)) continue;
      out[k] = sanitizeValue(value[k], d + 1);
    }
    return out;
  }
  return String(value).slice(0, 200);
}

function webhookPayload(event, data, version, nowMs) {
  return {
    schema: 'dbflow-webhook/v1',
    event: String(event || ''),
    at: new Date(Number.isFinite(nowMs) ? nowMs : Date.now()).toISOString(),
    version: String(version || ''),
    data: sanitizeValue(data || {}, 0)
  };
}

/** SSE 帧：data 为 JSON 字符串，多行自动安全转义（JSON.stringify 已转义 \n） */
function sseFrame(event, data, id) {
  const lines = [];
  if (id != null) lines.push('id: ' + String(id).replace(/[\r\n]/g, ''));
  lines.push('event: ' + String(event || 'message').replace(/[\r\n]/g, ''));
  lines.push('data: ' + (typeof data === 'string' ? data : JSON.stringify(data === undefined ? {} : data)).replace(/\r?\n/g, '\\n'));
  return lines.join('\n') + '\n\n';
}

/** API 路由目录（单一来源，供 OpenAPI 生成与文档校对） */
const ROUTES = Object.freeze([
  { method: 'get', path: '/api/health', summary: '守护健康探测（无需令牌）', group: 'system' },
  { method: 'get', path: '/api/v2/openapi.json', summary: '获取 OpenAPI 3.0 描述', group: 'v2' },
  { method: 'get', path: '/api/v2/stream', summary: 'SSE 事件流（状态摘要与心跳）', group: 'v2' },
  { method: 'get', path: '/api/state', summary: '读取完整面板状态', group: 'state' },
  { method: 'get', path: '/api/config', summary: '读取配置', group: 'state' },
  { method: 'post', path: '/api/config', summary: '更新配置（含 v2 限流与回环 Webhook）', group: 'state' },
  { method: 'get', path: '/api/audit', summary: '读取审计日志（limit / type）', group: 'state' },
  { method: 'get', path: '/api/calibrate', summary: '读取 DOM 选择器校准状态', group: 'state' },
  { method: 'post', path: '/api/enhance', summary: '更新增强开关与参数', group: 'state' },
  { method: 'post', path: '/api/notify', summary: '通知中心配置/测试/已读/清空', group: 'state' },
  { method: 'post', path: '/api/theme', summary: '主题与壁纸设置（外观/强调色/预设/URL/本地文件元信息）', group: 'state' },
  { method: 'post', path: '/api/phrases', summary: '快捷短语增删改导入', group: 'input' },
  { method: 'post', path: '/api/phrases/render', summary: '短语变量插值（只读）', group: 'input' },
  { method: 'post', path: '/api/phrases/export', summary: '导出短语 JSON', group: 'input' },
  { method: 'post', path: '/api/staged', summary: '暂存提示词队列', group: 'input' },
  { method: 'post', path: '/api/accounts', summary: '账号快照与切换', group: 'assets' },
  { method: 'post', path: '/api/accounts/export', summary: '导出账号包', group: 'assets' },
  { method: 'post', path: '/api/accounts/import', summary: '导入账号包', group: 'assets' },
  { method: 'post', path: '/api/sessions', summary: '会话搜索/更新/导出', group: 'assets' },
  { method: 'post', path: '/api/models', summary: '模型标签/主备/降级决策', group: 'assets' },
  { method: 'post', path: '/api/automations', summary: '自动化任务管理与运行', group: 'assets' },
  { method: 'post', path: '/api/power', summary: '电源动作与定时关机', group: 'system' },
  { method: 'post', path: '/api/doubao', summary: '豆包状态检查与自愈链路自检', group: 'system' },
  { method: 'get', path: '/api/privacy/inventory', summary: '本机数据清单（元信息）', group: 'privacy' },
  { method: 'post', path: '/api/privacy/export', summary: '生成隐私导出 ZIP', group: 'privacy' },
  { method: 'get', path: '/api/privacy/download', summary: '下载隐私导出 ZIP', group: 'privacy' },
  { method: 'post', path: '/api/privacy/clear', summary: '分类清除（需 confirm=CLEAR）', group: 'privacy' },
  { method: 'post', path: '/api/privacy/rotate-token', summary: '轮换本地令牌并同步页面', group: 'privacy' },
  { method: 'post', path: '/api/privacy/rotate-audit', summary: '手动轮转审计日志', group: 'privacy' },
  { method: 'post', path: '/api/about', summary: '关于与版本信息', group: 'system' },
  { method: 'post', path: '/api/uac', summary: 'UAC 提示状态', group: 'system' },
  { method: 'post', path: '/api/update', summary: '检查/下载/暂存升级包', group: 'system' },
  { method: 'post', path: '/api/events', summary: '触发自动化事件', group: 'assets' },
  { method: 'post', path: '/api/shutdown', summary: '优雅停止本地守护（不关豆包）', group: 'system' }
]);

function openapiSpec(version) {
  const paths = {};
  for (const r of ROUTES) {
    if (!paths[r.path]) paths[r.path] = {};
    paths[r.path][r.method] = {
      tags: [r.group],
      summary: r.summary,
      operationId: r.method + '_' + r.path.replace(/[^A-Za-z0-9]+/g, '_'),
      security: r.path === '/api/health' ? [] : [{ TokenHeader: [] }],
      responses: {
        '200': { description: '成功', content: { 'application/json': { schema: { type: 'object' } } } },
        '400': { description: '参数错误', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
        '401': { description: '未授权', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
        '429': { description: '触发限流', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } }
      }
    };
    if (r.method === 'post' && r.path !== '/api/shutdown') {
      paths[r.path][r.method].requestBody = {
        required: false,
        content: { 'application/json': { schema: { type: 'object', additionalProperties: true } } }
      };
    }
  }
  // SSE 响应覆盖默认 JSON 描述
  paths['/api/v2/stream'].get.responses['200'] = {
    description: 'SSE 事件流（text/event-stream）：hello / snapshot / heartbeat',
    content: { 'text/event-stream': { schema: { type: 'string' } } }
  };
  paths['/api/v2/openapi.json'].get.responses['200'].content['application/json'].schema = { type: 'object' };
  return {
    openapi: '3.0.3',
    info: {
      title: 'DBFlow 本地 API',
      version: String(version || '2.1.0'),
      description: '仅监听 127.0.0.1 的本机控制台接口；所有接口（/api/health 除外）要求 X-DD-Token 头。Webhook 仅允许本机回环 HTTP 且默认关闭。'
    },
    servers: [{ url: 'http://127.0.0.1:47832' }],
    tags: Array.from(new Set(ROUTES.map(function (r) { return r.group; }))).sort().map(function (t) { return { name: t }; }),
    components: {
      securitySchemes: {
        TokenHeader: { type: 'apiKey', in: 'header', name: 'X-DD-Token', description: '本机 token.txt 中的令牌' }
      },
      schemas: {
        Error: {
          type: 'object',
          required: ['error', 'code'],
          properties: {
            error: { type: 'string', description: '中文错误说明（兼容旧版）' },
            code: { type: 'string', description: '稳定机器错误码' },
            requestId: { type: 'string', description: '请求追踪 ID' },
            retryAfterMs: { type: 'integer', description: '限流剩余毫秒数（仅 429）' }
          }
        }
      }
    },
    paths: paths
  };
}

module.exports = {
  ERROR_CODES, apiError, RateLimiter, normalizeRateLimit,
  isLoopbackHttpUrl, WEBHOOK_EVENTS, normalizeWebhookConfig,
  sanitizeValue, webhookPayload, sseFrame, ROUTES, openapiSpec
};
