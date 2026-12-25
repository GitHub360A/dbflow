'use strict';
// v1.10.15：守护长期内存采样（logs/memory.jsonl，每 30 分钟一条，保留 36 小时）
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const tmpHome = path.join(os.tmpdir(), 'dbflow-v11015-' + Date.now());
process.env.DBFLOW_HOME = tmpHome;
fs.rmSync(tmpHome, { recursive: true, force: true });

const memoryLog = require('../src/memory-log');
const { Daemon } = require('../src/daemon');
const { VERSION } = require('../src/inject');

let passed = 0;
function ok(name) { passed++; console.log('  ✓ ' + name); }

(async function () {
  console.log('\n[A] memory-log 写入、节流、轮转、损坏行容错与汇总');
  {
    const p = memoryLog.logPath(tmpHome);
    assert(!fs.existsSync(p), '初始无采样文件');

    const t0 = Date.parse('2026-12-24T06:00:00.000Z');
    const rec = memoryLog.appendSample(tmpHome, {
      pid: 4242, version: '1.10.15', now: t0,
      mem: { rss: 80 * 1024 * 1024, heapUsed: 30 * 1024 * 1024, heapTotal: 50 * 1024 * 1024 }
    });
    assert.strictEqual(rec.ts, '2026-12-24T06:00:00.000Z');
    assert.strictEqual(rec.pid, 4242);
    assert.strictEqual(rec.version, '1.10.15');
    assert.strictEqual(rec.rssMB, 80);
    assert.strictEqual(rec.heapUsedMB, 30);
    assert.strictEqual(rec.heapTotalMB, 50);
    assert(fs.existsSync(p), '写入 logs/memory.jsonl');

    const throttled = memoryLog.maybeSample(tmpHome, { now: t0 + 29 * 60 * 1000, lastAt: t0 });
    assert.strictEqual(throttled, null, '间隔不足 30 分钟不应写入');
    assert.strictEqual(memoryLog.readRecords(tmpHome).length, 1);

    const second = memoryLog.maybeSample(tmpHome, {
      now: t0 + 30 * 60 * 1000, lastAt: t0,
      pid: 4242, version: '1.10.15',
      mem: { rss: 88 * 1024 * 1024, heapUsed: 34 * 1024 * 1024, heapTotal: 52 * 1024 * 1024 }
    });
    assert(second && second.record.rssMB === 88, '到间隔后写入第二条');
    assert.strictEqual(memoryLog.readRecords(tmpHome).length, 2);

    const sum = memoryLog.summarize(tmpHome);
    assert.strictEqual(sum.count, 2);
    assert.strictEqual(sum.firstRssMB, 80);
    assert.strictEqual(sum.lastRssMB, 88);
    assert.strictEqual(sum.driftMB, 8);
    assert.strictEqual(sum.maxRssMB, 88);
    assert.strictEqual(sum.maxHeapUsedMB, 34);
    ok('字段、30 分钟节流与 24h 汇总漂移计算正确');

    // 损坏行容错 + 超过 72 条自动轮转
    fs.appendFileSync(p, '{bad json\n', 'utf8');
    assert.strictEqual(memoryLog.readRecords(tmpHome).length, 2, '跳过损坏行');
    for (let i = 0; i < 80; i++) {
      memoryLog.appendSample(tmpHome, {
        now: t0 + (i + 2) * 60 * 1000, pid: 4242, version: '1.10.15',
        mem: { rss: (80 + (i % 5)) * 1024 * 1024, heapUsed: 30 * 1024 * 1024 }
      });
    }
    const rows = memoryLog.readRecords(tmpHome);
    assert.strictEqual(rows.length, memoryLog.DEFAULT_MAX_LINES, '最多保留 72 条（36 小时）');
    assert(rows.every(r => r.version === '1.10.15' && typeof r.rssMB === 'number'), '轮转后无损坏行');
    ok('损坏行容错与 72 条轮转正常');
  }

  console.log('\n[B] Daemon 首次 tick 写基线 + 节流');
  {
    fs.rmSync(memoryLog.logPath(tmpHome), { force: true });
    const d = new Daemon({ port: 49992, apiPort: 49992, serve: false, logger: () => {} });
    d.guard.tick = async () => ({ running: true });
    await d.tick();
    const rows = memoryLog.readRecords(tmpHome);
    assert.strictEqual(rows.length, 1, '首次 tick 应写一条基线（轮转后重新计数）');
    assert.strictEqual(rows[0].version, VERSION, '记录当前版本');
    assert.strictEqual(rows[0].pid, process.pid);
    assert(rows[0].rssMB > 0, 'RSS 应大于 0');
    assert.strictEqual(d._lastMemorySampleAt > 0, true, '记录上次采样时间');

    const second = d.sampleMemoryOnce(d._lastMemorySampleAt + 1000);
    assert.strictEqual(second, null, '30 分钟内重复调用不写');
    assert.strictEqual(memoryLog.readRecords(tmpHome).length, 1);

    const third = d.sampleMemoryOnce(d._lastMemorySampleAt + d.memorySampleMs);
    assert(third && third.record.version === VERSION, '到间隔后写第二条');
    assert.strictEqual(memoryLog.readRecords(tmpHome).length, 2);
    ok('守护首次 tick 写基线并遵守 30 分钟节流');
  }

  console.log('\n[C] 与源码接线一致性');
  {
    const dSrc = fs.readFileSync(path.join(ROOT, 'src', 'daemon.js'), 'utf8');
    assert(dSrc.includes("const memoryLog = require('./memory-log');"), '守护引入 memory-log');
    assert(dSrc.includes('this.sampleMemoryOnce();'), 'tick 开头调用采样');
    const pkg = require('../package.json');
    assert(/^\d+\.\d+\.\d+$/.test(pkg.version), 'package.json 版本号合法');
    ok('守护接线与版本一致');
  }

  fs.rmSync(tmpHome, { recursive: true, force: true });
  console.log('\n全部 ' + passed + ' 项通过');
})().catch(e => { console.error(e); process.exit(1); });
