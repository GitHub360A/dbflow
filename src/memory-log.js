'use strict';

/**
 * 守护长期内存采样（v1.10.15）：
 *   - 每 30 分钟写一条 {ts,pid,version,rssMB,heapUsedMB,heapTotalMB} 到 logs/memory.jsonl
 *   - 保留最近 36 小时（72 条），用于验收「连续运行 24h 内存无持续增长」
 *   - 只读/只写本机数据目录，不上传、不弹通知、不影响主循环
 */

const fs = require('fs');
const path = require('path');

const DEFAULT_INTERVAL_MS = 30 * 60 * 1000;
const DEFAULT_MAX_LINES = 72; // 36 小时

function mb(n) { return Math.round((Number(n) || 0) / (1024 * 1024) * 100) / 100; }

function logPath(home) {
  return path.join(home || process.env.DBFLOW_HOME, 'logs', 'memory.jsonl');
}

function makeRecord(meta) {
  const m = meta && meta.mem ? meta.mem : (typeof process.memoryUsage === 'function' ? process.memoryUsage() : {});
  const now = Number(meta && meta.now) || Date.now();
  return {
    ts: new Date(now).toISOString(),
    pid: Number(meta && meta.pid) || process.pid,
    version: String((meta && meta.version) || ''),
    rssMB: mb(m.rss),
    heapUsedMB: mb(m.heapUsed),
    heapTotalMB: mb(m.heapTotal)
  };
}

function readRecords(home) {
  const p = logPath(home);
  if (!fs.existsSync(p)) return [];
  let lines;
  try { lines = fs.readFileSync(p, 'utf8').split('\n'); } catch (e) { return []; }
  const out = [];
  for (const line of lines) {
    if (!line || !line.trim()) continue;
    try {
      const r = JSON.parse(line);
      if (r && typeof r.ts === 'string' && typeof r.rssMB === 'number') out.push(r);
    } catch (e) { /* 跳过损坏行 */ }
  }
  return out;
}

function trimFile(p, maxLines) {
  const records = readRecords(path.dirname(path.dirname(p)));
  const keep = records.slice(-maxLines);
  const tmp = p + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, keep.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  fs.renameSync(tmp, p);
  return keep.length;
}

/** 写一条采样并轮转；返回写入的记录 */
function appendSample(home, meta) {
  const maxLines = Number(meta && meta.maxLines) || DEFAULT_MAX_LINES;
  const rec = makeRecord(meta);
  const p = logPath(home);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.appendFileSync(p, JSON.stringify(rec) + '\n', 'utf8');
  try { trimFile(p, maxLines); } catch (e) { /* 轮转失败不影响本次采样 */ }
  return rec;
}

/** 按间隔节流采样；返回 { record, at } 或 null */
function maybeSample(home, opts) {
  opts = opts || {};
  const now = Number(opts.now) || Date.now();
  const intervalMs = Number(opts.intervalMs) || DEFAULT_INTERVAL_MS;
  const lastAt = Number(opts.lastAt) || 0;
  if (lastAt && now - lastAt < intervalMs) return null;
  const record = appendSample(home, Object.assign({}, opts, { now: now }));
  return { record: record, at: now };
}

/** 汇总最近记录，便于 24h 观察与诊断 */
function summarize(home) {
  const rows = readRecords(home);
  if (!rows.length) return { count: 0 };
  const first = rows[0], last = rows[rows.length - 1];
  let minRss = Infinity, maxRss = -Infinity, maxHeap = -Infinity;
  for (const r of rows) {
    if (r.rssMB < minRss) minRss = r.rssMB;
    if (r.rssMB > maxRss) maxRss = r.rssMB;
    if (typeof r.heapUsedMB === 'number' && r.heapUsedMB > maxHeap) maxHeap = r.heapUsedMB;
  }
  return {
    count: rows.length,
    firstTs: first.ts, lastTs: last.ts,
    firstRssMB: first.rssMB, lastRssMB: last.rssMB,
    minRssMB: minRss, maxRssMB: maxRss,
    driftMB: Math.round((last.rssMB - first.rssMB) * 100) / 100,
    maxHeapUsedMB: maxHeap === -Infinity ? null : maxHeap
  };
}

module.exports = {
  DEFAULT_INTERVAL_MS: DEFAULT_INTERVAL_MS,
  DEFAULT_MAX_LINES: DEFAULT_MAX_LINES,
  logPath: logPath,
  makeRecord: makeRecord,
  readRecords: readRecords,
  appendSample: appendSample,
  maybeSample: maybeSample,
  summarize: summarize
};
