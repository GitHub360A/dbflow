'use strict';

/**
 * 豆包状态守护：
 *   豆包自动更新后有时会把自己关掉且不再启动。这里定期检查豆包进程是否还在，
 *   若已关闭且用户开启了「豆包关闭时自动开启」开关，则找到客户端路径并以
 *   --remote-debugging-port=<port> 重新拉起，让豆Flow面板可以继续注入。
 *
 * 设计要点：
 *   - 纯逻辑 + 依赖注入，便于单测（checkFn / findFn / launchFn / isEnabled / now）
 *   - 连续 downThreshold 次检测不到才拉起，避免更新瞬间误判
 *   - 拉起失败或仍关闭时按 cooldownMs 冷却重试，不会刷屏/狂启动
 *   - 普通权限拉起（detached spawn），不涉及管理员/UAC
 */

const { spawn, execFile } = require('child_process');
const discover = require('./discover');
const fs = require('fs');

/**
 * v1.10.10：优先用豆包官方外层启动器（<安装目录>\Doubao.exe）并转发 --remote-debugging-port，
 * 与用户桌面快捷方式原先验证可用的启动方式一致；只有外层不存在时才退回 app\Doubao.exe。
 * 实测直接从工具会话启动 app\Doubao.exe 会绕过 launcher，页面可能白屏/StorageService 循环。
 */
function outerLauncherPath(appPath) {
  const p = String(appPath || '');
  const m = p.match(/^(.*)[\\\/]app[\\\/]Doubao\.exe$/i);
  if (!m) return '';
  const sep = p.includes('\\') ? '\\' : '/';
  return m[1] + sep + 'Doubao.exe';
}

function preferLauncherPath(appPath) {
  const p = String(appPath || '');
  const outer = outerLauncherPath(p);
  if (outer && outer !== p) {
    try { if (fs.existsSync(outer)) return outer; } catch (e) { /* ignore */ }
  }
  return p;
}

/**
 * 进程名回退检测（仅当调试端口不可达时使用）。
 * Windows 上优先异步 execFile，避免 tasklist 在隐藏窗口/受限环境卡住时阻塞守护进程事件循环；
 * 其余平台沿用 discover.isProcessRunning（兼容 DOUBAO_CLOSE_ALIAS 测试别名）。
 */
function processRunningFallback() {
  if (process.platform !== 'win32') {
    try { return !!discover.isProcessRunning(); } catch (e) { return false; }
  }
  return new Promise(function (resolve) {
    execFile('tasklist', ['/FI', 'IMAGENAME eq Doubao.exe', '/NH'], { encoding: 'utf8', timeout: 2500, windowsHide: true }, function (err, stdout) {
      if (err && !stdout) return resolve(false);
      resolve(/doubao\.exe/i.test(String(stdout || '')));
    });
  });
}

/**
 * 默认豆包在线检测：
 *   1) 先探测调试端口 /json/version —— 豆包在运行且带着调试端口时必然可达，
 *      不依赖 tasklist/子进程（隐藏窗口、受限环境、安全软件拦截 tasklist 时也准确）；
 *   2) 端口不可达时再回退进程名检测（覆盖用户手动启动、未带调试端口的情况）。
 */
async function defaultCheck(port) {
  try {
    const res = await fetch('http://127.0.0.1:' + port + '/json/version', { signal: AbortSignal.timeout(900) });
    if (res.ok) return true;
  } catch (e) { /* 端口不可达，回退进程检测 */ }
  try { return await processRunningFallback(); } catch (e) { return false; }
}

class DoubaoGuard {
  constructor(opts) {
    opts = opts || {};
    this.port = Number(opts.port || 9222);
    this.intervalMs = opts.intervalMs !== undefined ? Number(opts.intervalMs) : 5000;
    this.downThreshold = opts.downThreshold !== undefined ? Number(opts.downThreshold) : 2;
    this.cooldownMs = opts.cooldownMs !== undefined ? Number(opts.cooldownMs) : 15000;

    this.logger = opts.logger || function () {};
    this.onAudit = opts.onAudit || function () {};
    this.now = opts.now || function () { return Date.now(); };

    this.isEnabled = opts.isEnabled || function () { return false; };
    const checkPort = this.port;
    this.checkFn = opts.checkFn || function () { return defaultCheck(checkPort); };
    this.findFn = opts.findFn || function () { return discover.findApp(); };
    this.launchFn = opts.launchFn || function (appPath, args) {
      return new Promise(function (resolve) {
        let settled = false;
        let fallback = null;
        const done = function (res) {
          if (settled) return;
          settled = true;
          if (fallback) clearTimeout(fallback);
          resolve(res);
        };
        let child;
        try {
          child = spawn(appPath, args, { detached: true, stdio: 'ignore', windowsHide: false });
        } catch (e) {
          return done({ ok: false, error: e && e.message ? e.message : String(e) });
        }
        if (child && typeof child.unref === 'function') child.unref();
        // 必须监听 error：否则 ENOENT/EACCES 会成为未捕获异常，把守护进程带崩
        child.once('error', function (e) { done({ ok: false, error: e && e.message ? e.message : String(e) }); });
        child.once('spawn', function () { done({ ok: true, pid: child.pid }); });
        fallback = setTimeout(function () { done({ ok: true, pid: child && child.pid }); }, 2000);
        if (fallback && typeof fallback.unref === 'function') fallback.unref();
      });
    };

    this.lastCheckAt = 0;
    this.running = null;
    this.lastUpAt = 0;
    this.downCount = 0;
    this.launchCount = 0;
    this.lastLaunchAt = 0;
    this.lastLaunchOk = null;
    this.lastError = '';
    this.launching = false;
  }

  status() {
    return {
      autoRestart: !!this.isEnabled(),
      running: this.running,
      downCount: this.downCount,
      launchCount: this.launchCount,
      lastCheckAt: this.lastCheckAt,
      lastUpAt: this.lastUpAt,
      lastLaunchAt: this.lastLaunchAt,
      lastLaunchOk: this.lastLaunchOk,
      lastError: this.lastError,
      port: this.port,
      intervalMs: this.intervalMs
    };
  }

  /** 检测一次（默认按 intervalMs 节流；force=true 强制立即检测） */
  async tick(force) {
    const now = this.now();
    if (!force && this.lastCheckAt && now - this.lastCheckAt < this.intervalMs) return this.status();
    this.lastCheckAt = now;

    const enabled = !!this.isEnabled();
    let running = false;
    try {
      running = !!(await this.checkFn());
    } catch (e) {
      running = false;
      this.lastError = '检测豆包进程失败：' + (e && e.message ? e.message : e);
    }
    this.running = running;

    if (running) {
      this.downCount = 0;
      this.lastUpAt = now;
      this.lastError = '';
      return this.status();
    }

    this.downCount++;
    if (!enabled) return this.status();
    if (this.launching) return this.status();
    if (this.downCount < this.downThreshold) return this.status();
    if (this.lastLaunchAt && now - this.lastLaunchAt < this.cooldownMs) return this.status();

    this.launching = true;
    try {
      this.lastLaunchAt = now;
      let found = null;
      try { found = await this.findFn(); } catch (e) { found = null; }
      const appPath = found && typeof found === 'object' ? found.path : found;
      if (!appPath) {
        this.lastError = '未找到豆包客户端可执行文件（可在 scripts/doubao-app.txt 指定路径）';
        this.lastLaunchOk = false;
        this.onAudit({ type: 'doubao-auto-restart-failed', reason: 'app-not-found' });
        this.logger('[豆包守护] 检测到豆包已关闭，但' + this.lastError);
        return this.status();
      }

      const args = ['--remote-debugging-port=' + this.port];
      const launchPath = preferLauncherPath(appPath);
      const outerPath = outerLauncherPath(appPath);
      // v1.10.17：外层官方 launcher 缺失、退回内层时留下明确日志与审计字段，便于白屏/StorageService 排障
      const fallbackToInner = !!(outerPath && outerPath !== appPath && launchPath === appPath);
      if (fallbackToInner) {
        this.logger('[豆包守护] 外层官方启动器不存在（' + outerPath + '），回退使用内层路径：' + launchPath);
      }
      try {
        const res = await this.launchFn(launchPath, args);
        if (res && res.ok === false) throw new Error(res.error || '启动失败');
        this.launchCount++;
        this.lastLaunchOk = true;
        this.lastError = '';
        this.onAudit({ type: 'doubao-auto-restart', ok: true, appPath: launchPath, originalPath: appPath, fallbackToInner: fallbackToInner, port: this.port, args: args, pid: (res && res.pid) || 0 });
        this.logger('[豆包守护] 检测到豆包已关闭，已自动开启豆包：' + launchPath + ' --remote-debugging-port=' + this.port);
      } catch (e) {
        this.lastLaunchOk = false;
        this.lastError = '自动开启豆包失败：' + (e && e.message ? e.message : e);
        this.onAudit({ type: 'doubao-auto-restart-failed', reason: 'launch-error', appPath: appPath, fallbackToInner: fallbackToInner, error: this.lastError });
        this.logger('[豆包守护] ' + this.lastError);
      }
    } finally {
      this.launching = false;
    }
    return this.status();
  }

  /**
   * v1.9.1 自愈链路健康自检（只读演练，不真杀豆包 / 不影响运行任务）：
   * 用注入的 mock 构造一个临时实例，模拟 CDP 不可达（checkFn 返回 false），
   * 验证守护在「豆包不可达」路径上仍会走到拉起逻辑——正是 v1.8.8 死锁回归的点。
   * 拉起用 mock launchFn，只记录不真启动，绝对不碰真实豆包进程。
   * 返回 { ok, launched, launchCount, audit, at }。
   */
  static selfTest() {
    let launched = 0;
    const auditEvents = [];
    const g = new DoubaoGuard({
      port: 0,
      checkFn: function () { return Promise.resolve(false); }, // 模拟豆包不可达 / CDP 断开
      findFn: function () { return { path: '<selftest>' }; },
      launchFn: function () { launched++; return Promise.resolve({ ok: true, pid: 0 }); }, // 只记录，不真启动
      isEnabled: function () { return true; },
      downThreshold: 1,
      cooldownMs: 0,
      intervalMs: 0,
      onAudit: function (e) { auditEvents.push(e); },
      logger: function () {}
    });
    return g.tick(true).then(function (st) {
      const relaunched = auditEvents.some(function (e) { return e.type === 'doubao-auto-restart'; });
      return {
        ok: launched > 0 && relaunched,
        launched: launched,
        launchCount: st.launchCount,
        audit: auditEvents.map(function (e) { return e.type; }),
        at: Date.now()
      };
    });
  }
}

module.exports = { DoubaoGuard: DoubaoGuard, preferLauncherPath: preferLauncherPath, outerLauncherPath: outerLauncherPath };
