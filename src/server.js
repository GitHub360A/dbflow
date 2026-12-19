'use strict';

/**
 * 本地 HTTP API（默认 127.0.0.1:47832），面板通过它读写设置/账号/会话/模型/自动化等。
 * 所有接口要求 X-DD-Token 头（令牌在 ~/.doubao-daddy/token.txt，注入页面时带给面板）。
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./store');
const security = require('./security');
const { MODES, WALLPAPER_PRESETS } = require('./theme');
const { normalizePowerAction } = require('./power');
const pkg = require('../package.json');

const VERSION = pkg.version;

/* ============ 在线更新检查 ============
 * 从发布页的 version.json 拉取最新版本信息。
 * 可用 DD_UPDATE_URL 环境变量覆盖（便于测试 / 自建发布源）。
 * 失败一律回退为「已是最新」，绝不阻断面板其它功能。
 */
const UPDATE_MANIFEST_URL = process.env.DD_UPDATE_URL ||
  'https://doubao-daddy-release.app.workbuddy.host/version.json?sharecode=EUEJPZPSTN';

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
    createdAt: a.createdAt, active: !!a.active, cookieCount: (a.cookies || []).length
  };
}

class ApiServer {
  constructor(opts) {
    opts = opts || {};
    this.daemon = opts.daemon;
    this.port = Number(opts.port || store.load().config.apiPort || 47832);
    this.host = opts.host || '127.0.0.1';
    this.logger = opts.logger || function () {};
    this.server = null;
  }

  state() {
    const db = store.load();
    const accounts = this.listAccounts();
    return {
      version: VERSION,
      config: db.config,
      enhance: db.enhance,
      theme: db.theme,
      themeMeta: { modes: MODES, presets: WALLPAPER_PRESETS },
      phrases: db.phrases,
      staged: db.staged,
      accounts: accounts.map(accountSummary),
      models: db.models,
      sessions: db.sessions.map(function (s) {
        return { id: s.id, title: s.title, account: s.account || '', updatedAt: s.updatedAt, count: (s.messages || []).length };
      }),
      automations: db.automations,
      runtime: {
        runningTasks: (this.daemon && this.daemon.engine) ? this.daemon.engine.running.size : 0,
        pageRunning: !!(this.daemon && this.daemon.pageRunning)
      },
      power: Object.assign({}, db.power, this.daemon ? this.daemon.powerStatus() : { prevented: false }),
      doubao: this.daemon && this.daemon.doubaoStatus
        ? this.daemon.doubaoStatus()
        : { autoRestart: !!(db.config && db.config.autoRestartDoubao), running: null },
      usage: db.usage,
      pages: this.daemon ? this.daemon.snapshot() : [],
      about: {
        version: VERSION, home: store.HOME, auditDir: store.AUDIT_DIR,
        node: process.version, platform: process.platform
      }
    };
  }

  listAccounts() {
    return this.loadAccounts();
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

    const send = function (code, obj) {
      res.statusCode = code;
      res.end(JSON.stringify(obj));
    };

    if (p === '/api/health') {
      return send(200, {
        ok: true,
        app: 'doubao-daddy',
        version: VERSION
      });
    }

    if (!tokenEquals(req.headers['x-dd-token'], store.token())) {
      return send(401, { error: '未授权：缺少或错误的 X-DD-Token' });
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

    const run = async function () {
      try {
        if (req.method === 'GET' && p === '/api/state') {
          return send(200, self.state());
        }
        if (req.method !== 'POST') return send(405, { error: '方法不支持' });
        const body = await readBody(req);

        if (p === '/api/config') return send(200, self.onConfig(body));
        if (p === '/api/enhance') return send(200, self.onEnhance(body));
        if (p === '/api/theme') return send(200, await self.onTheme(body));
        if (p === '/api/phrases') return send(200, self.onPhrases(body));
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
        if (p === '/api/about') return send(200, await self.onAbout(body));
        if (p === '/api/events') {
          const n = self.daemon ? await self.daemon.engine.emitEvent(String(body.name || '')) : 0;
          return send(200, { triggered: n });
        }
        return send(404, { error: '接口不存在: ' + p });
      } catch (e) {
        send(400, { error: e.message || String(e) });
      }
    };
    run();
  }

  onConfig(body) {
    return store.update(function (db) {
      if (body.lang === 'zh' || body.lang === 'en') db.config.lang = body.lang;
      if (typeof body.diagnostics === 'boolean') db.config.diagnostics = body.diagnostics;
      if (typeof body.autoRestartDoubao === 'boolean') db.config.autoRestartDoubao = body.autoRestartDoubao;
      return db.config;
    });
  }

  /** 豆包状态检查 / 自动开启开关 */
  async onDoubao(body) {
    body = body || {};
    if (typeof body.autoRestart === 'boolean') {
      store.update(function (db) { db.config.autoRestartDoubao = body.autoRestart; });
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
      ['autoContinue', 'sessionFork', 'stagedPrompt', 'quickPhrases', 'autoCopyOnSwitch'].forEach(function (k) {
        if (typeof patch[k] === 'boolean') db.enhance[k] = patch[k];
      });
      return db.enhance;
    });
  }

  async onTheme(body) {
    const db = store.update(function (db) {
      if (typeof body.takeOver === 'boolean') db.theme.takeOver = body.takeOver;
      if (body.mode && MODES[body.mode]) db.theme.mode = body.mode;
      if (body.wallpaper && typeof body.wallpaper === 'object') {
        db.theme.wallpaper = { type: String(body.wallpaper.type || 'none'), value: String(body.wallpaper.value || '') };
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
        db.phrases.push({ id: 'ph-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), title: String(body.title || text.slice(0, 12)), text: text.slice(0, 500) });
      } else if (act === 'update') {
        const item = db.phrases.find(function (x) { return x.id === body.id; });
        if (!item) throw new Error('短语不存在');
        if (body.text != null) item.text = String(body.text).slice(0, 500);
        if (body.title != null) item.title = String(body.title).slice(0, 30);
      } else if (act === 'delete') {
        db.phrases = db.phrases.filter(function (x) { return x.id !== body.id; });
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

  loadAccounts() {
    store.ensure(store.ACCOUNTS_DIR);
    const out = [];
    let files = [];
    try { files = fs.readdirSync(store.ACCOUNTS_DIR).filter(function (f) { return /\.json$/.test(f); }); } catch (e) { /* ignore */ }
    files.forEach(function (f) {
      try {
        const a = JSON.parse(fs.readFileSync(path.join(store.ACCOUNTS_DIR, f), 'utf8'));
        if (a && a.id) out.push(a);
      } catch (e) { /* skip 损坏文件 */ }
    });
    out.sort(function (a, b) { return (b.createdAt || '').localeCompare(a.createdAt || ''); });
    return out;
  }

  writeAccount(a) {
    store.ensure(store.ACCOUNTS_DIR);
    const f = path.join(store.ACCOUNTS_DIR, encodeURIComponent(a.id) + '.json');
    fs.writeFileSync(f, JSON.stringify(a, null, 2), { mode: 0o600 });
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
    throw new Error('未知操作: ' + act);
  }

  onAccountsExport(body) {
    const list = this.loadAccounts();
    if (!list.length) throw new Error('还没有备份任何账号');
    return security.encryptJSON({ format: 'doubao-daddy-accounts/v1', accounts: list }, String(body.password || ''));
  }

  onAccountsImport(body) {
    let blob = body.blob;
    if (typeof blob === 'string') {
      try { blob = JSON.parse(blob); } catch (e) { throw new Error('导入内容不是合法 JSON'); }
    }
    const data = security.decryptJSON(blob, String(body.password || ''));
    const accounts = Array.isArray(data.accounts) ? data.accounts : [];
    let added = 0;
    accounts.forEach(function (a) {
      if (!a || !a.id) return;
      this.writeAccount(a);
      added++;
    }, this);
    return { imported: added, accounts: this.loadAccounts().map(accountSummary) };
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
    throw new Error('未知操作: ' + act);
  }

  async onModels(body) {
    const act = body.action || 'list';
    if (act === 'add') {
      const name = String(body.name || '').trim();
      if (!name) throw new Error('模型名不能为空');
      return store.update(function (db) {
        if (db.models.some(function (m) { return m.name === name; })) throw new Error('模型已存在');
        db.models.push({ id: 'model-' + Date.now().toString(36), name: name.slice(0, 40), enabled: true, primary: false, note: String(body.note || '') });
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
        return db.models;
      });
    }
    if (act === 'test') {
      if (!this.daemon) throw new Error('守护进程未连接');
      const m = store.load().models.find(function (x) { return x.id === body.id; });
      if (!m) throw new Error('模型不存在');
      const r = await this.daemon.pageEval('window.__DOUBAO_DADDY__ ? window.__DOUBAO_DADDY__.switchModel(' + JSON.stringify(m.name) + ') : null');
      return { ok: !!(r && r.ok), detail: r || { ok: false, error: '页面未注入' } };
    }
    if (act === 'scan') {
      if (!this.daemon) throw new Error('守护进程未连接');
      const r = await this.daemon.pageEval('window.__DOUBAO_DADDY__ ? window.__DOUBAO_DADDY__.scanModels() : []');
      const found = Array.isArray(r) ? r : [];
      let added = 0;
      store.update(function (db) {
        found.forEach(function (name) {
          if (!name) return;
          if (db.models.some(function (m) { return m.name === name || m.name.indexOf(name) === 0; })) return;
          db.models.push({ id: 'model-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 4), name: String(name).slice(0, 40), enabled: true, primary: false, note: '来自页面' });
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
    if (act === 'export') {
      if (body.zip) {
        const buf = engine.exportZipBuffer(body.ids);
        return { filename: 'doubao-daddy-tasks.zip', base64: buf.toString('base64') };
      }
      return { filename: 'doubao-daddy-tasks.json', json: engine.exportBundle(body.ids) };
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
      this.daemon.power.scheduleShutdown(delay, { action: act, reason: reason });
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
    return this.state().power;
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
        var ctl = new AbortController();
        var timer = setTimeout(function () { ctl.abort(); }, 8000);
        var res;
        try {
          res = await fetch(UPDATE_MANIFEST_URL, {
            signal: ctl.signal,
            headers: { 'Accept': 'application/json', 'Cache-Control': 'no-cache' }
          });
        } finally { clearTimeout(timer); }
        if (!res || !res.ok) throw new Error('HTTP ' + (res && res.status));
        var bodyText = await res.text();
        if (bodyText.length > 256 * 1024) throw new Error('更新清单过大');
        var info = JSON.parse(bodyText);
        var latest = String(info.version || info.latest || VERSION).replace(/^v/i, '');
        var available = compareVersions(latest, VERSION) > 0;
        var downloadUrl = String(info.downloadUrl || '').trim();
        if (downloadUrl && !/^https:\/\//i.test(downloadUrl)) downloadUrl = '';
        return {
          current: VERSION,
          latest: latest,
          updateAvailable: available,
          note: info.note || info.notes || '',
          downloadUrl: downloadUrl,
          sha256: info.sha256 || '',
          size: info.size || 0,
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
    if (this.server) {
      try { this.server.close(); } catch (e) { /* ignore */ }
      this.server = null;
    }
  }
}

module.exports = { ApiServer: ApiServer, VERSION: VERSION };
