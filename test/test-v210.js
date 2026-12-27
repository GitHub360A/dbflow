'use strict';

/**
 * v2.1.0 行为级测试：本地 API v2（错误码/限流/OpenAPI/SSE/回环 Webhook）与发布物 Ed25519 签名校验。
 * 运行：node test/test-v210.js
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const v2 = require('../src/api-v2');
const rv = require('../src/release-verify');

let passed = 0;
function ok(name) { passed++; console.log('  ✓ ' + name); }

/** 隔离数据目录加载 store（不触碰真机 %APPDATA%） */
function freshStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbflow-v210-test-'));
  const mod = require('../src/store');
  const prev = process.env.DBFLOW_HOME;
  process.env.DBFLOW_HOME = dir;
  delete require.cache[require.resolve('../src/store')];
  const s = require('../src/store');
  if (prev === undefined) delete process.env.DBFLOW_HOME; else process.env.DBFLOW_HOME = prev;
  return { store: s, dir: dir };
}

/* 1. 统一错误码：兼容旧 error 字符串、附 code/requestId、过滤敏感字段 */
const e401 = v2.apiError('UNAUTHORIZED', undefined, { token: 'SECRET', hint: 'bad' }, 'r1');
assert.strictEqual(e401.status, 401);
assert.strictEqual(e401.body.code, 'UNAUTHORIZED');
assert.strictEqual(e401.body.requestId, 'r1');
assert(e401.body.error.includes('X-DD-Token'));
assert(!JSON.stringify(e401.body).includes('SECRET'));
assert.strictEqual(e401.body.hint, 'bad');
assert.strictEqual(v2.apiError('UNKNOWN_KIND').body.code, 'BAD_REQUEST');
ok('统一错误码：保留旧 error 文案、附 code/requestId 且过滤敏感字段');

/* 2. 滑动窗口限流：窗口内计数、超限返回 retryAfterMs、分 key 独立、过期清理 */
const rl = new v2.RateLimiter({ windowMs: 1000, max: 2 });
assert.deepStrictEqual([rl.check('a', 0).allowed, rl.check('a', 500).allowed], [true, true]);
const blocked = rl.check('a', 700);
assert.strictEqual(blocked.allowed, false);
assert.strictEqual(blocked.retryAfterMs, 300);
assert.strictEqual(rl.check('b', 700).allowed, true);
assert.strictEqual(rl.check('a', 1001).allowed, true);
assert.strictEqual(rl.hits.size, 2);
rl.prune(3000);
assert.strictEqual(rl.hits.size, 0);
assert.deepStrictEqual(v2.normalizeRateLimit({ windowMs: 1, max: 99999 }), { windowMs: 5000, max: 2000 });
ok('请求限流：滑动窗口 / retryAfterMs / 分来源计数 / 过期清理与边界夹紧');

/* 3. OpenAPI 3.0.3 描述：覆盖全部路由、鉴权方案、错误模型、SSE 响应 */
const spec = v2.openapiSpec('2.1.0');
assert.strictEqual(spec.openapi, '3.0.3');
assert.strictEqual(spec.info.version, '2.1.0');
assert(spec.paths['/api/v2/openapi.json'].get);
assert(spec.paths['/api/v2/stream'].get.responses['200'].content['text/event-stream']);
const opIds = [];
for (const p of Object.keys(spec.paths)) {
  for (const m of Object.keys(spec.paths[p])) {
    opIds.push(spec.paths[p][m].operationId);
    assert(spec.paths[p][m].responses['400'], p + ' 应有错误响应描述');
  }
}
assert.strictEqual(new Set(opIds).size, opIds.length, 'operationId 不得重复');
assert(spec.components.securitySchemes.TokenHeader);
assert(spec.components.schemas.Error.properties.code);
assert.deepStrictEqual(spec.paths['/api/health'].get.security, []);
ok('OpenAPI 3.0.3：路由目录、鉴权、SSE 与统一错误模型齐全且无重复 operationId');

/* 4. 回环 Webhook URL 白名单：仅本机 http，拒绝外网/https/短写/凭据 */
assert.strictEqual(v2.isLoopbackHttpUrl('http://127.0.0.1:9999/hook'), true);
assert.strictEqual(v2.isLoopbackHttpUrl('http://localhost/hook'), true);
assert.strictEqual(v2.isLoopbackHttpUrl('http://[::1]:8080/hook'), true);
assert.strictEqual(v2.isLoopbackHttpUrl('http://127.1/hook'), true); // URL 规范化为 127.0.0.1，仍属本机回环
for (const bad of [
  'https://127.0.0.1/hook', 'http://0.0.0.0/hook',
  'http://127.0.0.1.evil.com/hook', 'http://u:p@127.0.0.1/hook',
  'http://example.com/hook', 'file:///etc/passwd', '', null
]) {
  assert.strictEqual(v2.isLoopbackHttpUrl(bad), false, '必须拒绝: ' + bad);
}
const wc = v2.normalizeWebhookConfig({ enabled: true, url: 'http://127.0.0.1:9999/hook', events: ['auto-allow', 'evil'] });
assert.deepStrictEqual(wc.events, ['auto-allow']);
assert.strictEqual(wc.validUrl, true);
ok('回环 Webhook：仅允许 127.0.0.1/localhost/[::1] 的 http，事件白名单过滤');

/* 5. Webhook 载荷脱敏与限深限长 + SSE 帧转义 */
const payload = v2.webhookPayload('auto-allow', {
  label: '允许一次', token: 'TOPSECRET', nested: { cookie: 'SID', text: 'a'.repeat(3000) },
  ok: true
}, '2.1.0', 0);
const txt = JSON.stringify(payload);
assert.strictEqual(payload.schema, 'dbflow-webhook/v1');
assert.strictEqual(payload.event, 'auto-allow');
assert.strictEqual(payload.at, '1970-01-01T00:00:00.000Z');
assert(!txt.includes('TOPSECRET') && !txt.includes('SID'));
assert(payload.data.nested.text.length < 2100);
const frame = v2.sseFrame('snapshot', { line: 'a\nb', ok: 1 }, 7);
assert(frame.startsWith('id: 7\nevent: snapshot\ndata: '));
assert(!frame.split('\n').some(function (l) { return l.startsWith('data: ') && l.includes('\n'); }));
assert.strictEqual(JSON.parse(frame.split('\ndata: ')[1]).line, 'a\nb');
ok('Webhook 载荷脱敏与 SSE 帧：敏感键剔除、长度限制、多行 JSON 安全编码');

/* 6. 旧数据合并：API v2 默认补齐，非回环/未启用 Webhook 强制关闭 */
{
  const f = freshStore();
  try {
    const cfg = f.store.load().config.apiV2;
    assert.strictEqual(cfg.rateLimit.max, 240);
    assert.strictEqual(cfg.webhook.enabled, false);
    assert.strictEqual(cfg.webhook.validUrl, false);
    assert.strictEqual(v2.isLoopbackHttpUrl(cfg.webhook.url), false);
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
}
ok('store 兼容：旧 db.json 自动补齐 API v2 默认配置且 Webhook 默认关闭');

/* 7. Ed25519 签名与验签：签名解析 / SHA 一致 / 篡改与错误公钥检出 / 历史公钥兼容 */
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbflow-v210-sig-'));
  try {
    fs.mkdirSync(path.join(dir, 'release'), { recursive: true });
    const zip = rv.zipPath(dir, '2.1.0');
    const sums = path.join(dir, 'release', 'SHA256SUMS');
    const buf = Buffer.from('dbflow release fixture v2.1.0');
    fs.writeFileSync(zip, buf);
    const sha = crypto.createHash('sha256').update(buf).digest('hex');
    fs.writeFileSync(sums, sha + '  DBFlow-Portable-2.1.0.zip\n');
    const kp = crypto.generateKeyPairSync('ed25519');
    const priv = kp.privateKey.export({ type: 'pkcs8', format: 'pem' });
    const pub = kp.publicKey.export({ type: 'spki', format: 'pem' });
    const fp = rv.keyFingerprint(pub);
    const sigTxt = rv.sigTextOf(buf, priv, pub);
    fs.writeFileSync(rv.pubkeyPath(dir), pub);
    fs.mkdirSync(rv.trustedKeysDir(dir), { recursive: true });
    fs.writeFileSync(path.join(rv.trustedKeysDir(dir), fp + '.pem'), pub);
    fs.writeFileSync(rv.sigPath(dir, '2.1.0'), sigTxt);
    const parsed = rv.parseSig(sigTxt);
    assert.strictEqual(parsed.ok, true);
    assert.strictEqual(parsed.sha256, sha);
    assert.strictEqual(parsed.keyfp, fp);
    assert.strictEqual(rv.checkSumLine(fs.readFileSync(sums, 'utf8'), '2.1.0', sha).ok, true);
    assert.strictEqual(rv.verifyRelease({ baseDir: dir, version: '2.1.0' }).ok, true);

    // 篡改包体：SHA256SUMS 与 Ed25519 都应失败
    fs.appendFileSync(zip, 'tamper');
    const bad = rv.verifyRelease({ baseDir: dir, version: '2.1.0' });
    assert.strictEqual(bad.ok, false);
    assert(bad.error.includes('SHA256SUMS') && bad.error.includes('Ed25519'));

    // 换当前公钥但保留历史公钥：老版本仍可验签
    fs.writeFileSync(zip, buf);
    const kp2 = crypto.generateKeyPairSync('ed25519');
    fs.writeFileSync(rv.pubkeyPath(dir), kp2.publicKey.export({ type: 'spki', format: 'pem' }));
    const rot = rv.verifyRelease({ baseDir: dir, version: '2.1.0' });
    assert.strictEqual(rot.ok, true);
    assert(rot.checks.some(function (c) { return c.name === 'Ed25519 签名验证' && c.ok && c.detail.includes(fp); }));

    // 签名格式非法
    assert.strictEqual(rv.parseSig('BAD\nsignature: xxx').ok, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
ok('发布物签名：SHA256SUMS + Ed25519 验签、篡改检出、公钥轮换历史兼容');

console.log('\n全部通过 ✓（共 ' + passed + ' 项）');
