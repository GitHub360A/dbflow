'use strict';

/**
 * 阻止休眠（对应 WorkDaddy 的「电脑」页）：
 *   Windows : 调 PowerShell 的 SetThreadExecutionState（常驻循环，kill 即恢复）
 *   macOS   : caffeinate -d -i
 *   Linux   : systemd-inhibit --what=idle:sleep（没有 systemd-inhibit 时标记为 simulated）
 */

const { spawn, spawnSync } = require('child_process');

function hasCmd(name) {
  try {
    const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', [name], { stdio: 'ignore' });
    return r.status === 0;
  } catch (e) {
    return false;
  }
}

class Power {
  constructor(opts) {
    opts = opts || {};
    this.logger = opts.logger || function () {};
    this.dryRun = opts.dryRun !== undefined ? !!opts.dryRun : process.env.DD_POWER_DRY_RUN === '1';
    this.child = null;
    this.mode = 'none';
    this.startedAt = 0;
    // 自动关机（任务完成后倒计时关机）
    this.shutdownTimer = null;
    this.shutdownAt = 0;
    this.shutdownDelaySec = 0;
    this.lastShutdownAt = 0;
    this.lastShutdownMode = '';
  }

  status() {
    return {
      prevented: !!this.child,
      mode: this.mode,
      startedAt: this.startedAt,
      platform: process.platform,
      shutdown: this.shutdownStatus()
    };
  }

  shutdownStatus() {
    return {
      scheduled: !!this.shutdownTimer,
      at: this.shutdownAt,
      delaySec: this.shutdownDelaySec,
      dryRun: this.dryRun,
      lastFiredAt: this.lastShutdownAt,
      lastMode: this.lastShutdownMode
    };
  }

  /** 安排延时关机（0~3600 秒）；重复调用会重置倒计时 */
  scheduleShutdown(delaySec) {
    this.cancelShutdown();
    let d = Number(delaySec);
    if (!isFinite(d) || d < 0) d = 0;
    if (d > 3600) d = 3600;
    this.shutdownDelaySec = Math.round(d);
    this.shutdownAt = Date.now() + this.shutdownDelaySec * 1000;
    this.shutdownTimer = setTimeout(() => {
      this.shutdownTimer = null;
      this.shutdownAt = 0;
      this.fireShutdown();
    }, this.shutdownDelaySec * 1000);
    if (this.shutdownTimer && typeof this.shutdownTimer.unref === 'function') this.shutdownTimer.unref();
    this.logger('[电脑] 已安排自动关机：' + this.shutdownDelaySec + ' 秒后执行（可在「电脑」页取消）');
    return this.shutdownStatus();
  }

  cancelShutdown() {
    if (this.shutdownTimer) {
      clearTimeout(this.shutdownTimer);
      this.shutdownTimer = null;
      this.shutdownAt = 0;
      this.logger('[电脑] 已取消自动关机');
      return true;
    }
    this.shutdownAt = 0;
    return false;
  }

  /** 真正执行系统关机（干跑 / 无可用命令时降级为模拟） */
  fireShutdown() {
    this.lastShutdownAt = Date.now();
    if (this.dryRun) {
      this.lastShutdownMode = 'dry-run';
      this.logger('[电脑] （演练模式 DD_POWER_DRY_RUN）自动关机已触发，未真正执行');
      return { ok: true, mode: 'dry-run' };
    }
    const plat = process.platform;
    let cmd = '';
    let args = [];
    if (plat === 'win32') {
      cmd = 'shutdown';
      args = ['/s', '/t', '0', '/c', 'DoubaoDaddy: automation tasks finished'];
    } else if (plat === 'darwin') {
      cmd = 'osascript';
      args = ['-e', 'tell application "System Events" to shut down'];
    } else {
      if (hasCmd('systemctl')) { cmd = 'systemctl'; args = ['poweroff']; }
      else if (hasCmd('shutdown')) { cmd = 'shutdown'; args = ['-h', 'now']; }
    }
    if (!cmd) {
      this.lastShutdownMode = 'simulated';
      this.logger('[电脑] 当前环境不支持关机命令，已记录自动关机（模拟）');
      return { ok: false, mode: 'simulated' };
    }
    try {
      const c = spawn(cmd, args, { stdio: 'ignore', detached: plat !== 'win32' });
      if (c && typeof c.unref === 'function') c.unref();
      this.lastShutdownMode = cmd;
      this.logger('[电脑] 已执行系统关机（' + cmd + '）');
      return { ok: true, mode: cmd };
    } catch (e) {
      this.lastShutdownMode = 'error';
      this.logger('[电脑] 关机命令执行失败：' + e.message);
      return { ok: false, mode: 'error', error: e.message };
    }
  }

  prevent() {
    if (this.child) return this.status();
    const plat = process.platform;
    let cmd = '';
    let args = [];
    if (plat === 'darwin') {
      if (hasCmd('caffeinate')) { cmd = 'caffeinate'; args = ['-d', '-i']; this.mode = 'caffeinate'; }
    } else if (plat === 'win32') {
      // Electron/Node 自带 Powershell 调用；脚本循环调用 SetThreadExecutionState 每 50s 续一次
      cmd = 'powershell.exe';
      args = ['-NoProfile', '-Command',
        '$sig="[DllImport(\\"kernel32.dll\\")] public static extern uint SetThreadExecutionState(uint f);";' +
        '$t=Add-Type -MemberDefinition $sig -Name DD -Namespace Win32 -PassThru;' +
        'while($true){[void]$t::SetThreadExecutionState(0x80000003);Start-Sleep -Seconds 50}'];
      this.mode = 'setthreadexecutionstate';
    } else {
      if (hasCmd('systemd-inhibit')) {
        cmd = 'systemd-inhibit';
        args = ['--what=idle:sleep', '--who=DoubaoDaddy', '--why=AI task running', '--mode=block', 'sleep', 'infinity'];
        this.mode = 'systemd-inhibit';
      }
    }
    if (!cmd) {
      // 容器/无桌面环境：记录意图，不真正阻塞
      this.mode = 'simulated';
      this.startedAt = Date.now();
      this.logger('[电脑] 当前环境不支持休眠抑制命令，已切换为模拟状态');
      return this.status();
    }
    try {
      this.child = spawn(cmd, args, { stdio: 'ignore' });
      this.child.on('exit', () => { this.child = null; this.mode = 'none'; this.startedAt = 0; });
      this.child.on('error', () => { this.child = null; this.mode = 'simulated'; });
      this.startedAt = Date.now();
      this.logger('[电脑] 已阻止休眠（' + this.mode + '）');
    } catch (e) {
      this.child = null;
      this.mode = 'simulated';
      this.startedAt = Date.now();
    }
    return this.status();
  }

  allow() {
    if (this.child) {
      try { this.child.kill('SIGTERM'); } catch (e) { /* ignore */ }
      this.child = null;
      this.logger('[电脑] 已恢复允许休眠');
    }
    this.mode = 'none';
    this.startedAt = 0;
    return this.status();
  }
}

module.exports = { Power: Power };
