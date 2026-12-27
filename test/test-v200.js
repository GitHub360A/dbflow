'use strict';

/** v2.0.0 隐私与权限中心：清单 / 导出 / 分类清除 / 令牌轮换 / 审计轮转 5MB×3 行为级测试 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const privacy = require('../src/privacy');
const { extractZip } = require('../src/zip');

let passed = 0;
function ok(name) { passed++; console.log('✓ ' + name); }

function makeHome() {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'dbflow-privacy-200-'));
  for (const d of ['accounts', 'audit', 'logs', 'exports']) fs.mkdirSync(path.join(h, d), { recursive: true });
  fs.writeFileSync(path.join(h, 'db.json'), JSON.stringify({ config: { lang: 'zh' }, demo: 1 }) + '\n');
  fs.writeFileSync(path.join(h, 'token.txt'), 'a'.repeat(64) + '\n', { mode: 0o600 });
  fs.writeFileSync(path.join(h, 'accounts', 'acc1.json'), JSON.stringify({ name: '豆包 123', cookie: 'SECRET_COOKIE_200' }));
  fs.writeFileSync(path.join(h, 'audit', 'no-disturb.jsonl'), JSON.stringify({ ts: '2026-12-27T00:00:00Z', type: 'auto-allow', text: 'AUDIT_SECRET_200' }) + '\n');
  fs.writeFileSync(path.join(h, 'logs', 'launcher.log'), 'RUN_LOG_SECRET_200\n');
  fs.writeFileSync(path.join(h, 'logs', 'daemon.lock'), JSON.stringify({ pid: 99999, at: Date.now() }));
  fs.writeFileSync(path.join(h, 'logs', 'daemon.json'), JSON.stringify({ pid: 99999 }));
  fs.writeFileSync(path.join(h, 'logs', 'watchdog.json'), JSON.stringify({ pid: 99998 }));
  fs.writeFileSync(path.join(h, 'exports', 'old.json'), '{}');
  return h;
}

(async function () {
  console.log('\n[A] inventory 只含元信息，不泄露 cookie / 令牌 / 日志正文');
  {
    const h = makeHome();
    try {
      const inv = privacy.inventory(h, '2.0.0');
      assert.strictEqual(inv.version, '2.0.0');
      assert.strictEqual(inv.categories.length, privacy.CATEGORIES.length);
      const byKey = {};
      inv.categories.forEach(c => { byKey[c.key] = c; });
      assert.strictEqual(byKey.accounts.sensitive, true);
      assert.strictEqual(byKey.accounts.files, 1);
      assert.strictEqual(byKey.runtime.protected, true);
      assert.strictEqual(byKey.runtime.files, 3);
      assert(inv.totalBytes > 0);
      const raw = JSON.stringify(inv);
      for (const secret of ['SECRET_COOKIE_200', 'AUDIT_SECRET_200', 'RUN_LOG_SECRET_200', 'a'.repeat(64)]) {
        assert(!raw.includes(secret), '清单不得包含敏感正文: ' + secret);
      }
      ok('inventory 分类/敏感标记/受保护标记齐全且零敏感正文');
    } finally { fs.rmSync(h, { recursive: true, force: true }); }
  }

  console.log('\n[B] exportAll 一键导出 ZIP 与 SHA 一致性');
  {
    const h = makeHome();
    try {
      const r = privacy.exportAll(h, { version: '2.0.0' });
      assert.strictEqual(r.ok, true);
      assert(/^privacy-export-\d{8}-\d{6}\.zip$/.test(r.file));
      assert.strictEqual(r.includeToken, false);
      const buf = fs.readFileSync(r.path);
      assert.strictEqual(buf.length, r.size);
      assert.strictEqual(crypto.createHash('sha256').update(buf).digest('hex'), r.sha256);
      const res = extractZip(buf, path.join(h, '_verify'));
      assert(res.files >= 5, '应包含清单与多类文件');
      const manifest = JSON.parse(fs.readFileSync(path.join(h, '_verify', 'manifest.json'), 'utf8'));
      assert.strictEqual(manifest.includeToken, false);
      assert.strictEqual(manifest.version, '2.0.0');
      assert(manifest.entries.every(e => e.name.indexOf('..') === -1));
      assert(!manifest.entries.some(e => e.name === 'token.txt'), '默认导出不含令牌');
      assert(!manifest.entries.some(e => e.name === 'logs/daemon.lock'), '导出不含单实例锁');
      assert(!manifest.entries.some(e => e.name.indexOf('exports/') === 0), '导出不套娃包含 exports');
      assert(fs.readFileSync(path.join(h, '_verify', 'accounts', 'acc1.json'), 'utf8').includes('SECRET_COOKIE_200'));

      const r2 = privacy.exportAll(h, { version: '2.0.0', includeToken: true });
      assert.strictEqual(r2.includeToken, true);
      const res2 = extractZip(fs.readFileSync(r2.path), path.join(h, '_verify2'));
      assert(res2.names.includes('token.txt'), 'includeToken=true 时包含令牌');
      assert.strictEqual(fs.readFileSync(path.join(h, '_verify2', 'token.txt'), 'utf8').trim(), 'a'.repeat(64));
      ok('exportAll 默认不含令牌/锁/exports 套娃，SHA 与解压一致；includeToken 开关可用');
    } finally { fs.rmSync(h, { recursive: true, force: true }); }
  }

  console.log('\n[C] clearScope 二次确认与运行态保护');
  {
    const h = makeHome();
    try {
      assert.strictEqual(privacy.clearScope(h, 'logs', '').ok, false, '未确认不得清除');
      assert.strictEqual(privacy.clearScope(h, 'logs', 'yes').ok, false, '错误确认词不得清除');
      assert.strictEqual(privacy.clearScope(h, 'bogus', 'CLEAR').ok, false, '未知范围拒绝');

      const r = privacy.clearScope(h, 'logs', 'CLEAR');
      assert.strictEqual(r.ok, true);
      assert(!fs.existsSync(path.join(h, 'logs', 'launcher.log')));
      for (const keep of ['daemon.lock', 'daemon.json', 'watchdog.json']) {
        assert(fs.existsSync(path.join(h, 'logs', keep)), '运行态文件不得删除: ' + keep);
      }
      assert(fs.existsSync(path.join(h, 'token.txt')));
      assert(fs.existsSync(path.join(h, 'db.json')));

      const rAll = privacy.clearScope(h, 'all', 'CLEAR');
      assert.strictEqual(rAll.ok, true);
      assert(!fs.existsSync(path.join(h, 'accounts', 'acc1.json')));
      assert(!fs.existsSync(path.join(h, 'audit', 'no-disturb.jsonl')));
      assert(!fs.existsSync(path.join(h, 'db.json')));
      assert(!fs.existsSync(path.join(h, 'exports', 'old.json')));
      assert(fs.existsSync(path.join(h, 'token.txt')), 'all 不删除 token.txt（应轮换）');
      assert(fs.existsSync(path.join(h, 'logs', 'daemon.lock')), 'all 不删除单实例锁');
      ok('clearScope 强制 CLEAR 确认、分类清除且不触碰锁/心跳/令牌');
    } finally { fs.rmSync(h, { recursive: true, force: true }); }
  }

  console.log('\n[D] rotateToken 0600 与 store 缓存同步');
  {
    const h = makeHome();
    try {
      const r = privacy.rotateToken(h);
      assert.strictEqual(r.token.length, 64);
      assert.notStrictEqual(r.token, 'a'.repeat(64));
      const content = fs.readFileSync(path.join(h, 'token.txt'), 'utf8').trim();
      assert.strictEqual(content, r.token);
      if (process.platform !== 'win32') {
        assert.strictEqual(fs.statSync(path.join(h, 'token.txt')).mode & 0o777, 0o600);
      }

      process.env.DBFLOW_HOME = h;
      const store = require('../src/store');
      const before = store.token();
      const next = store.rotateToken();
      assert.notStrictEqual(next, before);
      assert.strictEqual(store.token(), next, 'store.token() 缓存须同步为新令牌');
      assert.strictEqual(fs.readFileSync(path.join(h, 'token.txt'), 'utf8').trim(), next);
      ok('rotateToken 生成 64 字符十六进制令牌、0600 并刷新 store 缓存');
    } finally { fs.rmSync(h, { recursive: true, force: true }); delete process.env.DBFLOW_HOME; }
  }

  console.log('\n[E] rotateAuditIfNeeded 5MB×3 轮转');
  {
    const h = makeHome();
    try {
      const main = path.join(h, 'audit', 'no-disturb.jsonl');
      assert.strictEqual(privacy.rotateAuditIfNeeded(h).rotated, false, '未达 5MB 不轮转');
      fs.writeFileSync(main, Buffer.alloc(5 * 1024 * 1024 + 10, 0x61));
      const r = privacy.rotateAuditIfNeeded(h);
      assert.strictEqual(r.rotated, true);
      assert(!fs.existsSync(main), '主文件已移走，等待下一条审计新建');
      assert(fs.existsSync(main + '.1.jsonl'));
      // 再连续轮转 4 次，验证最多保留 .1/.2/.3
      for (let i = 0; i < 4; i++) {
        fs.writeFileSync(main, Buffer.alloc(5 * 1024 * 1024 + 10, 0x62));
        privacy.rotateAuditIfNeeded(h);
      }
      const files = fs.readdirSync(path.join(h, 'audit')).sort();
      assert.deepStrictEqual(files, ['no-disturb.jsonl.1.jsonl', 'no-disturb.jsonl.2.jsonl', 'no-disturb.jsonl.3.jsonl']);
      assert.strictEqual(privacy.AUDIT_MAX_BYTES, 5 * 1024 * 1024);
      assert.strictEqual(privacy.AUDIT_KEEP, 3);
      ok('审计 5MB 自动轮转且最多保留 3 份历史');
    } finally { fs.rmSync(h, { recursive: true, force: true }); }
  }

  console.log('\n[F] ApiServer 隐私路由接线（隔离 HOME）');
  {
    const h = makeHome();
    try {
      process.env.DBFLOW_HOME = h;
      delete require.cache[require.resolve('../src/store')];
      delete require.cache[require.resolve('../src/server')];
      const store = require('../src/store');
      const { ApiServer } = require('../src/server');
      const audits = [];
      let syncedToken = '';
      const daemon = {
        audit: (e) => audits.push(e),
        onTokenRotated: async (t) => { syncedToken = t; return 2; },
        snapshot: () => []
      };
      const api = new ApiServer({ daemon: daemon, port: 0 });
      const { EventEmitter } = require('events');
      const call = (method, urlPath, obj) => {
        const res = fakeRes();
        const req = new EventEmitter();
        req.method = method;
        req.url = urlPath;
        req.headers = { 'x-dd-token': store.token() };
        api.handle(req, res);
        if (method === 'POST') {
          setImmediate(() => {
            if (obj !== undefined) req.emit('data', Buffer.from(JSON.stringify(obj)));
            req.emit('end');
          });
        }
        return res.promise;
      };

      const invRes = await call('GET', '/api/privacy/inventory');
      assert.strictEqual(invRes.statusCode, 200);
      assert(invRes.body.includes('"categories"'));

      const expRes = await call('POST', '/api/privacy/export', {});
      assert.strictEqual(expRes.statusCode, 200, expRes.body);
      const exp = JSON.parse(expRes.body);
      assert.strictEqual(exp.includeToken, false);

      const badClear = await call('POST', '/api/privacy/clear', { scope: 'audit' });
      assert.strictEqual(JSON.parse(badClear.body).ok, false);

      const rot = await call('POST', '/api/privacy/rotate-token', {});
      assert.strictEqual(rot.statusCode, 200);
      const rotBody = JSON.parse(rot.body);
      assert.strictEqual(rotBody.syncedPages, 2);
      assert(!rot.body.includes(store.token()), '令牌轮换响应不得含明文令牌');
      assert.strictEqual(syncedToken, store.token());
      assert.strictEqual(audits.filter(a => a.type === 'token-rotated').length, 1);
      assert(!JSON.stringify(audits).includes(store.token()), '审计不得含明文令牌');

      const dl = await call('GET', '/api/privacy/download?file=' + encodeURIComponent(exp.file));
      assert.strictEqual(dl.statusCode, 200);
      assert(Buffer.isBuffer(dl.buffer) && dl.buffer.length === exp.size);
      const dlBad = await call('GET', '/api/privacy/download?file=..%2Fdb.json');
      assert.strictEqual(dlBad.statusCode, 404, '路径穿越下载必须拒绝');
      ok('ApiServer 六个隐私接口接线正确、令牌零明文泄露、下载防穿越');
    } finally { fs.rmSync(h, { recursive: true, force: true }); delete process.env.DBFLOW_HOME; }
  }

  console.log('\n[G] 面板与注入产物接线');
  {
    const core = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', '00-core.js'), 'utf8');
    const render = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', '07-render.js'), 'utf8');
    const events = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', '08-events.js'), 'utf8');
    const panel = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', '06-panel.js'), 'utf8');
    const apiJs = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', '09-api.js'), 'utf8');
    const inject = fs.readFileSync(path.join(__dirname, '..', 'src', 'inject.js'), 'utf8');
    assert(core.includes("privacy: ['隐私', 'Privacy']"));
    assert(core.includes("tabs: ['settings', 'privacy', 'calibrate', 'about']"));
    assert(render.includes('RENDER.privacy'));
    assert(panel.includes('ensurePrivacy'));
    for (const act of ['privacy-reload', 'privacy-export', 'privacy-download', 'privacy-rotate-token', 'privacy-rotate-audit', 'privacy-clear']) {
      assert(events.includes("'" + act + "'"), '事件缺失: ' + act);
    }
    assert(apiJs.includes('setToken: function (t)'));
    assert(inject.includes('RENDER.privacy') === false || inject.includes('__DBFLOW__'));
    assert(inject.includes('setToken: function (t)'));
    assert(inject.includes("'" + require('../package.json').version + "'"));
    ok('系统组隐私标签、清单/导出/清除/轮转与 setToken 全部接线');
  }

  console.log('\n全部通过：' + passed + ' 项 v2.0.0 隐私中心测试');
})().catch(e => { console.error('测试失败:', e); process.exit(1); });

function fakeRes() {
  const r = {
    writableEnded: false,
    statusCode: 200,
    headers: {},
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    end(payload) { this.body = payload; this.buffer = payload; this.writableEnded = true; if (this._resolve) this._resolve(this); }
  };
  r.promise = new Promise(resolve => { r._resolve = resolve; });
  return r;
}
