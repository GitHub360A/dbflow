'use strict';

/**
 * 守护进程单实例锁（v1.10.12）：
 * 开机自启时伴随/看门狗/监督可能同时拉起多个 `dbflow serve`；旧实现各自先做健康探测再监听，
 * 冷启动期间首个实例尚未监听会被误判为「没起来」，第二个实例随后回退到 47833 端口，
 * 造成双守护（重复注入面板、重复放行、心跳/看门狗指向分裂）。
 * 这里用排他创建（'wx'）锁文件在进程启动最早阶段互斥，保证同一数据目录只有一个守护实例。
 *
 * 锁文件：<DATA>/logs/daemon.lock，内容 {"pid":123,"at":毫秒时间戳}
 * - 占用者 PID 仍存活 → 拒绝启动
 * - 占用者已死 / 文件内容损坏且已过 staleMs → 视为陈旧锁，清理后接管
 * - 目录不可写等异常 → 降级为无锁启动（不阻塞主流程）
 */

const fs = require('fs');
const path = require('path');

function pidAlive(pid) {
  pid = Number(pid);
  if (!pid || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return !!(e && e.code === 'EPERM'); }
}

function readLock(file) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const j = JSON.parse(raw);
    return j && typeof j === 'object' ? j : null;
  } catch (e) { return null; }
}

/**
 * 获取守护单实例锁。
 * 成功返回 { ok:true, file, pid, degraded?, release() }；被活进程占用返回 { ok:false, pid, file }。
 * opts: { pid, isAlive(pid), staleMs }（测试可注入）
 */
function acquireLock(file, opts) {
  opts = opts || {};
  const pid = opts.pid !== undefined ? opts.pid : process.pid;
  const isAlive = typeof opts.isAlive === 'function' ? opts.isAlive : pidAlive;
  const staleMs = opts.staleMs !== undefined ? Number(opts.staleMs) : 5000;
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); } catch (e) { /* ignore */ }

  for (let attempt = 0; attempt < 4; attempt++) {
    let fd = null;
    try {
      fd = fs.openSync(file, 'wx');
      fs.writeSync(fd, JSON.stringify({ pid: pid, at: Date.now() }));
      try { fs.closeSync(fd); } catch (e) { /* ignore */ }
      fd = null;
      return {
        ok: true, file: file, pid: pid,
        release: function () { return releaseLock(file, pid); }
      };
    } catch (e) {
      if (fd !== null) { try { fs.closeSync(fd); } catch (x) { /* ignore */ } }
      if (!e || e.code !== 'EEXIST') {
        // 权限/目录不可写等异常：不阻塞启动（降级为无锁）
        return { ok: true, file: '', pid: pid, degraded: true, release: function () { return false; } };
      }
    }
    const cur = readLock(file);
    if (cur && cur.pid && Number(cur.pid) !== Number(pid) && isAlive(cur.pid)) {
      return { ok: false, pid: Number(cur.pid), file: file };
    }
    if (!cur) {
      // 内容为空/损坏：若刚刚创建（可能是另一进程的写入窗口）先视为占用；过旧才当陈旧锁清理
      let age = staleMs + 1;
      try { age = Date.now() - fs.statSync(file).mtimeMs; } catch (e) { continue; }
      if (age < staleMs) return { ok: false, pid: 0, file: file };
    }
    try { fs.unlinkSync(file); } catch (e) { /* 可能已被并发清理 */ }
  }
  return { ok: false, pid: 0, file: file };
}

/** 释放锁：只有锁内 PID 等于传入 PID 时才删除，避免误删新实例的锁 */
function releaseLock(file, pid) {
  try {
    const cur = readLock(file);
    if (cur && cur.pid && Number(cur.pid) !== Number(pid)) return false;
    fs.unlinkSync(file);
    return true;
  } catch (e) { return false; }
}

module.exports = { acquireLock: acquireLock, releaseLock: releaseLock, pidAlive: pidAlive };
