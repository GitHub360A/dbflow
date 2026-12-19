'use strict';

/**
 * 豆包状态守护：
 *   豆包自动更新后有时会把自己关掉且不再启动。这里定期检查豆包进程是否还在，
 *   若已关闭且用户开启了「豆包关闭时自动开启」开关，则找到客户端路径并以
 *   --remote-debugging-port=<port> 重新拉起，让豆包Daddy面板可以继续注入。
 *
 * 设计要点：
 *   - 纯逻辑 + 依赖注入，便于单测（checkFn / findFn / launchFn / isEnabled / now）
 *   - 连续 downThreshold 次检测不到才拉起，避免更新瞬间误判
 *   - 拉起失败或仍关闭时按 cooldownMs 冷却重试，不会刷屏/狂启动
 *   - 普通权限拉起（detached spawn），不涉及管理员/UAC
 */

const { spawn } = require('child_process');
const discover = require('./discover');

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
    this.checkFn = opts.checkFn || function () { return discover.isProcessRunning(); };
    this.findFn = opts.findFn || function () { return discover.findApp(); };
    this.launchFn = opts.launchFn || function (appPath, args) {
      const child = spawn(appPath, args, {
        detached: true,
        stdio: 'ignore',
        windowsHide: false
      });
      if (child && typeof child.unref === 'function') child.unref();
      return { ok: true, pid: child && child.pid };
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
      try {
        const res = await this.launchFn(appPath, args);
        if (res && res.ok === false) throw new Error(res.error || '启动失败');
        this.launchCount++;
        this.lastLaunchOk = true;
        this.lastError = '';
        this.onAudit({ type: 'doubao-auto-restart', ok: true, appPath: appPath, port: this.port, args: args, pid: (res && res.pid) || 0 });
        this.logger('[豆包守护] 检测到豆包已关闭，已自动开启豆包：' + appPath + ' --remote-debugging-port=' + this.port);
      } catch (e) {
        this.lastLaunchOk = false;
        this.lastError = '自动开启豆包失败：' + (e && e.message ? e.message : e);
        this.onAudit({ type: 'doubao-auto-restart-failed', reason: 'launch-error', appPath: appPath, error: this.lastError });
        this.logger('[豆包守护] ' + this.lastError);
      }
    } finally {
      this.launching = false;
    }
    return this.status();
  }
}

module.exports = { DoubaoGuard: DoubaoGuard };
