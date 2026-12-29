'use strict';
/**
 * v2.5.0 针对性测试：守护空闲 CPU 优化
 *   1) 账号快照按 stat 指纹缓存 + 写路径清缓存 + 返回浅拷贝
 *   2) 审计尾部按 stat 指纹缓存 + 追加失效 + 损坏行容错
 *   3) UAC 检测空闲退避（忙碌 5s / 空闲 10s，强制检测不受节流）
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dbflow-v250-'));
process.env.DBFLOW_HOME = TMP;

const { ApiServer } = require('../src/server');
const { Daemon } = require('../src/daemon');
const store = require('../src/store');

const ROOT = path.resolve(__dirname, '..');
let pass = 0;
function ok(name) { pass++; console.log('✓ ' + name); }

function writeJson(p, obj) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(obj, null, 2), 'utf8');
}

(async function () {
  assert.strictEqual(store.HOME, TMP, '测试须在隔离数据目录运行');
  fs.mkdirSync(path.join(TMP, 'accounts'), { recursive: true });
  fs.mkdirSync(path.join(TMP, 'audit'), { recursive: true });

  console.log('\n[A] loadAccounts：stat 指纹缓存与失效');
  const accFile = path.join(TMP, 'accounts', 'acc-a.json');
  const big = { id: 'acc-a', name: '豆包 111', createdAt: '2026-12-01T00:00:00.000Z', cookies: [] };
  for (let i = 0; i < 400; i++) big['pad_' + i] = 'x'.repeat(120); // ~50KB 模拟大快照
  writeJson(accFile, big);
  const srv = new ApiServer({});
  assert.strictEqual(srv.loadAccounts().length, 1);
  assert(srv._accountsCache && srv._accountsCache.key.includes('acc-a.json:'), '首次读取应写入指纹缓存');
  const key1 = srv._accountsCache.key;
  // 文件内容未变时，缓存命中（stat 指纹相同）
  assert.strictEqual(srv.loadAccounts()[0].id, 'acc-a');
  assert.strictEqual(srv._accountsCache.key, key1);
  // 调用方改动返回对象/数组，不得污染缓存
  const returned = srv.loadAccounts();
  returned[0].name = '被外部篡改';
  returned.push({ id: 'fake' });
  assert.strictEqual(srv.loadAccounts()[0].name, '豆包 111', '缓存对象不应被外部修改污染');
  assert.strictEqual(srv.loadAccounts().length, 1, '缓存数组不应被外部 push 污染');
  // 磁盘变化（size 变化）后自动失效
  writeJson(accFile, Object.assign({}, big, { name: '豆包 222', extra: 'y'.repeat(300) }));
  assert.strictEqual(srv.loadAccounts()[0].name, '豆包 222', '账号文件变化后应重新解析');
  // writeAccount 写盘后清缓存（即使 size/mtime 未变也能读到新内容）
  srv.writeAccount({ id: 'acc-a', name: '豆包 333', createdAt: '2026-12-01T00:00:00.000Z' });
  assert.strictEqual(srv._accountsCache, null, 'writeAccount 应清缓存');
  assert.strictEqual(srv.loadAccounts()[0].name, '豆包 333');
  ok('loadAccounts 6 项：指纹缓存、浅拷贝隔离、磁盘变化失效、写路径清缓存');

  console.log('\n[B] _auditTail / auditSummary：指纹缓存与追加失效');
  const auditFile = path.join(TMP, 'audit', 'no-disturb.jsonl');
  fs.writeFileSync(auditFile, [
    JSON.stringify({ ts: new Date().toISOString(), type: 'auto-allow', rule: 'r1' }),
    '{坏行',
    JSON.stringify({ ts: new Date().toISOString(), type: 'auto-allow-failed', rule: 'r2' })
  ].join('\n') + '\n', 'utf8');
  const tail1 = srv._auditTail(512 * 1024);
  assert.strictEqual(tail1.length, 2, '损坏行应跳过');
  assert.strictEqual(srv._auditTail(512 * 1024).length, 2);
  assert(srv._auditTailCache.has(512 * 1024), '应缓存 512KB 尾部解析结果');
  const sum1 = srv.auditSummary();
  assert(sum1.today && sum1.today.autoAllow === 1 && sum1.today.autoAllowFailed === 1, '审计摘要统计应正确: ' + JSON.stringify(sum1.today));
  fs.appendFileSync(auditFile, JSON.stringify({ ts: new Date().toISOString(), type: 'auto-allow', rule: 'r3' }) + '\n', 'utf8');
  assert.strictEqual(srv._auditTail(512 * 1024).length, 3, '审计追加后应失效重读');
  assert.strictEqual(srv.auditSummary().today.autoAllow, 2, '追加后审计摘要应更新');
  assert.strictEqual(srv._auditTail(1024 * 1024).length, 3, '不同 maxBytes 缓存互不干扰');
  ok('_auditTail / auditSummary 5 项：损坏行容错、指纹缓存、追加失效、多尺寸独立、摘要统计');

  console.log('\n[C] Daemon UAC 检测空闲退避');
  assert(fs.readFileSync(path.join(ROOT, 'src', 'daemon.js'), 'utf8').includes('consentIdleIntervalMs'));
  let calls = 0;
  const d = new Daemon({
    port: 19222, apiPort: 19232, serve: false, cycleMs: 1000,
    consentCheckFn: async function () { calls++; return false; }
  });
  assert.strictEqual(d.consentIntervalMs, 5000, '忙碌间隔保持 5s');
  assert.strictEqual(d.consentIdleIntervalMs, 10000, '默认空闲退避 10s');
  d._pollBusy = true;
  await d.checkUac();
  assert.strictEqual(calls, 1);
  const busyInterval = d._nextConsentAt - d._lastConsentAt;
  assert(busyInterval >= 4990 && busyInterval <= 5100, '忙碌后应排 5s: ' + busyInterval);
  d._pollBusy = false;
  d._nextConsentAt = 0;
  await d.checkUac();
  assert.strictEqual(calls, 2);
  const idleInterval = d._nextConsentAt - d._lastConsentAt;
  assert(idleInterval >= 9990 && idleInterval <= 10100, '空闲后应排 10s: ' + idleInterval);
  // 节流生效：未到时间不重复调用
  await d.checkUac();
  assert.strictEqual(calls, 2, '节流期内不应重复检测');
  // 强制检测绕过节流
  await d.checkUac(true);
  assert.strictEqual(calls, 3, 'force=true 应绕过节流');
  const d2 = new Daemon({ serve: false, cycleMs: 1000, consentIntervalMs: 2000, consentCheckFn: async () => false });
  assert.strictEqual(d2.consentIdleIntervalMs, 2000, '显式传 consentIntervalMs 时保持测试确定性');
  ok('UAC 退避 7 项：忙碌 5s / 空闲 10s / 节流 / 强制检测 / 显式覆盖兼容');

  console.log('\n合计 ' + pass + ' 项通过');
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { /* ignore */ }
})().catch(function (e) {
  console.error('✗ ' + (e && e.stack ? e.stack : e));
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e2) { /* ignore */ }
  process.exit(1);
});
