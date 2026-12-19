'use strict';

/**
 * 电源控制（对应 WorkDaddy 的「电脑」页）：
 *   阻止休眠：
 *     Windows : 调 PowerShell 的 SetThreadExecutionState（常驻循环，kill 即恢复）
 *     macOS   : caffeinate -d -i
 *     Linux   : systemd-inhibit --what=idle:sleep（没有 systemd-inhibit 时标记为 simulated）
 *   关机增强版：支持多种到点动作（关机 / 重启 / 睡眠 / 休眠 / 锁屏）+ 延时倒计时；
 *              触发场景由守护进程统一调度（任务结束、空闲、定时），本模块负责执行与状态。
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

const POWER_ACTIONS = ['shutdown', 'restart', 'sleep', 'hibernate', 'lock'];

function normalizePowerAction(action) {
  const a = String(action || '').toLowerCase();
  return POWER_ACTIONS.indexOf(a) !== -1 ? a : 'shutdown';
}

function powerActionLabel(action) {
  return {
    shutdown: '关机',
    restart: '重启',
    sleep: '睡眠',
    hibernate: '休眠',
    lock: '锁屏'
  }[normalizePowerAction(action)];
}

/** 按平台生成系统动作命令；找不到可用命令返回 null（由调用方降级为 simulated） */
function buildPowerCommand(action, platform) {
  action = normalizePowerAction(action);
  const plat = platform || process.platform;
  if (plat === 'win32') {
    if (action === 'shutdown') return { cmd: 'shutdown', args: ['/s', '/t', '0', '/c', 'DoubaoDaddy: auto power action'] };
    if (action === 'restart') return { cmd: 'shutdown', args: ['/r', '/t', '0', '/c', 'DoubaoDaddy: auto power action'] };
    if (action === 'sleep') {
      // 用 PowerShell Application.SetSuspendState('Suspend')：避免 rundll32 powrprof 在开启休眠的机器上变成休眠
      return { cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState('Suspend', $false, $false)"] };
    }
    if (action === 'hibernate') return { cmd: 'shutdown', args: ['/h'] };
    if (action === 'lock') return { cmd: 'rundll32.exe', args: ['user32.dll,LockWorkStation'] };
  }
  if (plat === 'darwin') {
    if (action === 'shutdown') return { cmd: 'osascript', args: ['-e', 'tell application "System Events" to shut down'] };
    if (action === 'restart') return { cmd: 'osascript', args: ['-e', 'tell application "System Events" to restart'] };
    if (action === 'sleep' || action === 'hibernate') return { cmd: 'pmset', args: ['sleepnow'] };
    if (action === 'lock') return { cmd: 'osascript', args: ['-e', 'tell application "System Events" to keystroke "q" using {control down, command down}'] };
  }
  if (action === 'shutdown') {
    if (hasCmd('systemctl')) return { cmd: 'systemctl', args: ['poweroff'] };
    if (hasCmd('shutdown')) return { cmd: 'shutdown', args: ['-h', 'now'] };
  }
  if (action === 'restart') {
    if (hasCmd('systemctl')) return { cmd: 'systemctl', args: ['reboot'] };
    if (hasCmd('shutdown')) return { cmd: 'shutdown', args: ['-r', 'now'] };
  }
  if (action === 'sleep') {
    if (hasCmd('systemctl')) return { cmd: 'systemctl', args: ['suspend'] };
    if (hasCmd('pm-suspend')) return { cmd: 'pm-suspend', args: [] };
  }
  if (action === 'hibernate') {
    if (hasCmd('systemctl')) return { cmd: 'systemctl', args: ['hibernate'] };
  }
  if (action === 'lock') {
    if (hasCmd('loginctl')) return { cmd: 'loginctl', args: ['lock-session'] };
    if (hasCmd('xdg-screensaver')) return { cmd: 'xdg-screensaver', args: ['lock'] };
  }
  return null;
}

class Power {
  constructor(opts) {
    opts = opts || {};
    this.logger = opts.logger || function () {};
    this.dryRun = opts.dryRun !== undefined ? !!opts.dryRun : process.env.DD_POWER_DRY_RUN === '1';
    this.child = null;
    this.mode = 'none';
    this.startedAt = 0;
    // 自动电源动作（任务结束 / 空闲 / 定时触发的倒计时）
    this.shutdownTimer = null;
    this.shutdownAt = 0;
    this.shutdownDelaySec = 0;
    this.scheduledAction = 'shutdown';
    this.scheduledReason = '';
    this.lastShutdownAt = 0;
    this.lastShutdownMode = '';
    this.lastAction = '';
    this.lastReason = '';
    this.lastError = '';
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
      action: this.scheduledAction || 'shutdown',
      reason: this.scheduledReason || '',
      dryRun: this.dryRun,
      lastFiredAt: this.lastShutdownAt,
      lastMode: this.lastShutdownMode,
      lastAction: this.lastAction,
      lastReason: this.lastReason,
      lastError: this.lastError
    };
  }

  /** 安排延时电源动作（0~3600 秒）；重复调用会重置倒计时。opts: { action, reason } */
  scheduleShutdown(delaySec, opts) {
    opts = opts || {};
    this.cancelShutdown();
    let d = Number(delaySec);
    if (!isFinite(d) || d < 0) d = 0;
    if (d > 3600) d = 3600;
    this.shutdownDelaySec = Math.round(d);
    this.scheduledAction = normalizePowerAction(opts.action);
    this.scheduledReason = String(opts.reason || '');
    this.shutdownAt = Date.now() + this.shutdownDelaySec * 1000;
    this.shutdownTimer = setTimeout(() => {
      this.shutdownTimer = null;
      this.shutdownAt = 0;
      this.fireShutdown();
    }, this.shutdownDelaySec * 1000);
    if (this.shutdownTimer && typeof this.shutdownTimer.unref === 'function') this.shutdownTimer.unref();
    this.logger('[电脑] 已安排自动' + powerActionLabel(this.scheduledAction) + '：' + this.shutdownDelaySec + ' 秒后执行' +
      (this.scheduledReason ? '（场景：' + this.scheduledReason + '）' : '') + '（可在「电脑」页取消）');
    return this.shutdownStatus();
  }

  cancelShutdown() {
    if (this.shutdownTimer) {
      clearTimeout(this.shutdownTimer);
      this.shutdownTimer = null;
      this.shutdownAt = 0;
      this.logger('[电脑] 已取消自动' + powerActionLabel(this.scheduledAction));
      return true;
    }
    this.shutdownAt = 0;
    return false;
  }

  /** 真正执行系统动作（干跑 / 无可用命令时降级为模拟） */
  fireShutdown() {
    const action = normalizePowerAction(this.scheduledAction);
    const reason = this.scheduledReason || '';
    this.lastShutdownAt = Date.now();
    this.lastAction = action;
    this.lastReason = reason;
    this.scheduledAction = 'shutdown';
    this.scheduledReason = '';
    const label = powerActionLabel(action);
    if (this.dryRun) {
      this.lastShutdownMode = 'dry-run';
      this.logger('[电脑] （演练模式 DD_POWER_DRY_RUN）自动' + label + '已触发，未真正执行');
      return { ok: true, mode: 'dry-run', action: action, reason: reason };
    }
    const built = buildPowerCommand(action);
    if (!built) {
      this.lastShutdownMode = 'simulated';
      this.logger('[电脑] 当前环境不支持' + label + '命令，已记录自动' + label + '（模拟）');
      return { ok: false, mode: 'simulated', action: action, reason: reason };
    }
    const self = this;
    const onSpawnError = function (e) {
      // 命令不存在或无权限时 spawn 会异步触发 error，不监听会成为未捕获异常导致进程退出
      self.lastShutdownMode = 'error';
      self.lastError = label + '命令执行失败：' + (e && e.message ? e.message : String(e));
      self.logger('[电脑] ' + self.lastError);
    };
    try {
      const c = spawn(built.cmd, built.args, { stdio: 'ignore', detached: process.platform !== 'win32' });
      if (c && typeof c.on === 'function') c.on('error', onSpawnError);
      if (c && typeof c.unref === 'function') c.unref();
      this.lastShutdownMode = built.cmd;
      this.lastError = '';
      this.logger('[电脑] 已执行系统' + label + '（' + built.cmd + '）');
      return { ok: true, mode: built.cmd, action: action, reason: reason };
    } catch (e) {
      this.lastShutdownMode = 'error';
      this.lastError = label + '命令执行失败：' + (e && e.message ? e.message : String(e));
      this.logger('[电脑] ' + this.lastError);
      return { ok: false, mode: 'error', action: action, reason: reason, error: e.message };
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

module.exports = {
  Power: Power,
  POWER_ACTIONS: POWER_ACTIONS,
  normalizePowerAction: normalizePowerAction,
  powerActionLabel: powerActionLabel,
  buildPowerCommand: buildPowerCommand
};
