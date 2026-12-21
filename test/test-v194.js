// v1.9.4 多会话待确认队列 + 会话搜索与导出 针对性测试：
// 队列策略（默认关闭/等待秒数/限频/不打断生成中会话/去重）、旧数据补齐、搜索（标题/正文/标签/账号/多词）、
// 标签收藏编辑、Markdown 单条/批量导出、/api/state 汇总字段。
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmpHome = path.join(os.tmpdir(), 'dbflow-v194-' + Date.now());
process.env.DBFLOW_HOME = tmpHome;
fs.rmSync(tmpHome, { recursive: true, force: true });

const store = require('../src/store');
const { ApiServer } = require('../src/server');
const { queuePolicyOf, pickQueueSwitchCandidate, resyncPolicyOf, shouldResyncPage } = require('../src/daemon');

let pass = 0;
function ok(name) { pass++; console.log('  ✓ ' + name); }

(async function () {
  console.log('\n[A] 默认值 / 旧数据补齐 / 边界');
  let db = store.load();
  assert.strictEqual(db.enhance.pendingQueueAuto, false, '待确认队列自动切换默认必须关闭');
  assert.strictEqual(db.enhance.pendingQueueWaitSec, 20, '默认等待秒数 20');
  assert.strictEqual(db.enhance.pendingQueueMinIntervalSec, 30, '默认最短间隔 30');
  assert.deepStrictEqual(db.sessions, [], '默认无会话');
  ok('默认值：自动切换关闭 / 等待 20s / 间隔 30s');

  // 旧版数据（无新字段、标签缺失/类型错）：载入时补齐并夹紧
  const legacy = {
    enhance: { pendingQueueAuto: 'yes', pendingQueueWaitSec: 1, pendingQueueMinIntervalSec: 99999 },
    sessions: [
      { id: 'old-1', title: '旧会话', updatedAt: 123, messages: [{ role: 'user', text: '旧内容' }] },
      { id: 'old-2', title: '坏标签', tags: 'oops', favorite: 'yes', messages: null }
    ]
  };
  fs.writeFileSync(store.DB_FILE, JSON.stringify(legacy), 'utf8');
  store.reload();
  db = store.load();
  assert.strictEqual(db.enhance.pendingQueueAuto, false, '非布尔 auto 应回退 false');
  assert.strictEqual(db.enhance.pendingQueueWaitSec, 5, '低于下界的等待秒数应夹到 5');
  assert.strictEqual(db.enhance.pendingQueueMinIntervalSec, 3600, '超过上界的间隔应夹到 3600');
  assert(Array.isArray(db.sessions[0].tags) && db.sessions[0].tags.length === 0 && db.sessions[0].favorite === false, '旧会话应补齐 tags/favorite');
  assert.deepStrictEqual(db.sessions[0].messages, [{ role: 'user', text: '旧内容' }], '旧会话正文应保留');
  assert(Array.isArray(db.sessions[1].tags) && db.sessions[1].favorite === false && Array.isArray(db.sessions[1].messages), '损坏字段应修正');
  ok('旧数据补齐：策略字段夹紧；会话 tags/favorite/messages 自动修正且正文不丢');

  console.log('\n[B] 队列自动切换策略（纯函数）');
  assert.deepStrictEqual(queuePolicyOf({}), { auto: false, waitSec: 20, minIntervalSec: 30 }, '空配置策略应为默认');
  const pol = queuePolicyOf({ pendingQueueAuto: true, pendingQueueWaitSec: 9999, pendingQueueMinIntervalSec: 1 });
  assert(pol.auto === true && pol.waitSec === 600 && pol.minIntervalSec === 10, '策略边界应夹紧: ' + JSON.stringify(pol));

  const now = 1000000;
  const rows = [
    { href: '/chat/aaa', title: '等最久但正在生成', waitedMs: 9000, current: false, master: true, busy: true },
    { href: '/chat/bbb', title: '等 6 秒空闲', waitedMs: 6000, current: false, master: true, busy: false },
    { href: '/chat/ccc', title: '当前会话', waitedMs: 9000, current: true, master: true, busy: false },
    { href: '/chat/ddd', title: '总开关关', waitedMs: 9000, current: false, master: false, busy: false },
    { href: '/chat/eee/evil', title: '非法链接', waitedMs: 9000, current: false, master: true, busy: false },
    { href: 'javascript:alert(1)', title: '坏链接', waitedMs: 9000, current: false, master: true, busy: false }
  ];
  let r = pickQueueSwitchCandidate(rows, { now: now, lastSwitchAt: 0, auto: false, waitSec: 5, minIntervalSec: 10 });
  assert(r.pick === null && r.reason === 'off', '自动开关关闭时绝不切: ' + JSON.stringify(r));

  r = pickQueueSwitchCandidate(rows, { now: now, lastSwitchAt: 0, auto: true, waitSec: 5, minIntervalSec: 10 });
  assert(r.pick && r.pick.href === '/chat/bbb' && r.reason === 'ready', '应跳过忙碌/当前/总开关关/非法项，选空闲且等满的: ' + JSON.stringify(r));
  assert(r.deferred && r.deferred.href === '/chat/aaa', '忙碌中的最久等待项应记为 deferred 供提示: ' + JSON.stringify(r.deferred));

  // 同一会话刚切过：间隔已到但仍在冷却期内不重复切，让位给下一条
  r = pickQueueSwitchCandidate(rows, { now: now, lastSwitchAt: now - 15000, lastHref: '/chat/bbb', auto: true, waitSec: 5, minIntervalSec: 10 });
  assert(r.pick === null && r.reason === 'busy', '同一会话冷却期内不重复切（只剩忙碌项则暂缓）: ' + JSON.stringify(r));
  r = pickQueueSwitchCandidate(rows.concat([{ href: '/chat/fff', title: '另一条空闲', waitedMs: 5500, current: false, master: true, busy: false }]),
    { now: now, lastSwitchAt: now - 15000, lastHref: '/chat/bbb', auto: true, waitSec: 5, minIntervalSec: 10 });
  assert(r.pick && r.pick.href === '/chat/fff', '刚切过的会话冷却期内应让位给下一条就绪会话: ' + JSON.stringify(r));
  r = pickQueueSwitchCandidate(rows, { now: now, lastSwitchAt: now - 400000, lastHref: '/chat/bbb', auto: true, waitSec: 5, minIntervalSec: 10 });
  assert(r.pick && r.pick.href === '/chat/bbb', '冷却期满后同一会话可再次切换: ' + JSON.stringify(r));

  r = pickQueueSwitchCandidate(rows, { now: now, lastSwitchAt: now - 3000, auto: true, waitSec: 5, minIntervalSec: 10 });
  assert(r.pick === null && r.reason === 'rate-limited', '间隔未到应限频不切: ' + JSON.stringify(r));

  r = pickQueueSwitchCandidate([rows[0]], { now: now, lastSwitchAt: 0, auto: true, waitSec: 5, minIntervalSec: 10 });
  assert(r.pick === null && r.reason === 'busy' && r.deferred && r.deferred.href === '/chat/aaa', '只有忙碌项时绝不打断生成中会话: ' + JSON.stringify(r));

  r = pickQueueSwitchCandidate([{ href: '/chat/young', title: '刚出现', waitedMs: 2000, current: false, master: true, busy: false }], { now: now, lastSwitchAt: 0, auto: true, waitSec: 5, minIntervalSec: 10 });
  assert(r.pick === null && r.reason === 'waiting', '等待未满设定秒数不应切: ' + JSON.stringify(r));

  r = pickQueueSwitchCandidate([
    { href: '/chat/old', title: '等 8 秒', waitedMs: 8000, current: false, master: true, busy: false },
    { href: '/chat/new', title: '等 5 秒', waitedMs: 5000, current: false, master: true, busy: false }
  ], { now: now, lastSwitchAt: 0, auto: true, waitSec: 5, minIntervalSec: 10 });
  assert(r.pick && r.pick.href === '/chat/old', '同样空闲时优先等最久的: ' + JSON.stringify(r));
  ok('策略纯函数：默认关闭 / 等满才切 / 限频 / 忙碌绝不打断 / 跳过当前与总开关关 / 非法链接 / 最久优先');

  console.log('\n[C] 会话搜索 / 标签 / 收藏 / 导出（ApiServer）');
  const srv = new ApiServer({ port: 0 });
  store.save({
    config: { lang: 'zh', diagnostics: true, apiPort: 47832, autoRestartDoubao: false },
    enhance: { autoContinue: false, autoResume: true, crossChatPatrol: true, sessionFork: false, stagedPrompt: false, quickPhrases: false, autoCopyOnSwitch: false, pendingQueueAuto: false, pendingQueueWaitSec: 20, pendingQueueMinIntervalSec: 30 },
    resume: { phrase: '继续执行', idleSec: 8, maxPerTask: 3, skipWords: '' },
    theme: { takeOver: false, mode: 'system', wallpaper: { type: 'none', value: '' } },
    phrases: [], staged: [], models: [],
    sessions: [
      {
        id: 's1', title: '季度复盘 A', account: '工作号', updatedAt: 1000, favorite: false, tags: ['工作', '复盘'],
        messages: [{ role: 'user', text: '帮我整理季度销售数据' }, { role: 'assistant', text: '这是季度销售汇总，包含华东区数据' }]
      },
      {
        id: 's2', title: '周报生成', account: '私人号', updatedAt: 2000, favorite: true, tags: ['周报'],
        messages: [{ role: 'user', text: '写周报' }, { role: 'assistant', text: '本周完成授权模块' }]
      },
      { id: 's3', title: '旅行规划', account: '', updatedAt: 3000, favorite: false, tags: [], messages: [{ role: 'user', text: '周末去杭州' }] }
    ],
    automations: [],
    usage: { day: store.today(), messages: 0, autoAllows: 0, autoContinues: 0, autoResumes: 0 },
    power: {},
    about: { version: '' }
  });
  // store.save 不经过 mergeDefaults：重新 load 确保归一化
  store.reload();

  let res = await srv.onSessions({ action: 'search', q: '季度' });
  assert(res.total === 1 && res.items[0].id === 's1', '标题/正文含「季度」应命中 s1: ' + JSON.stringify(res.items));
  assert(res.items[0].matchCount === 2 && /季度/.test(res.items[0].snippet), '应返回正文命中数与片段: ' + JSON.stringify(res.items[0]));
  assert(Array.isArray(res.items[0].tags) && res.items[0].tags.length === 2 && res.items[0].favorite === false, '搜索结果应带标签/收藏');

  res = await srv.onSessions({ action: 'search', q: '华东 汇总' });
  assert(res.total === 1 && res.items[0].id === 's1' && res.items[0].matchCount === 1, '多关键词需全部命中同一会话: ' + JSON.stringify(res));
  res = await srv.onSessions({ action: 'search', q: '华东 不存在词' });
  assert(res.total === 0, '多关键词任一不命中则排除');
  res = await srv.onSessions({ action: 'search', q: '授权' });
  assert(res.total === 1 && res.items[0].id === 's2' && res.items[0].snippet.indexOf('授权') !== -1, '正文关键词命中的会话应带片段: ' + JSON.stringify(res.items[0]));
  res = await srv.onSessions({ action: 'search', tag: '周报' });
  assert(res.total === 1 && res.items[0].id === 's2', '按标签筛选: ' + JSON.stringify(res.items));
  res = await srv.onSessions({ action: 'search', favorite: true });
  assert(res.total === 1 && res.items[0].id === 's2', '仅收藏筛选: ' + JSON.stringify(res.items));
  res = await srv.onSessions({ action: 'search', q: '工作号' });
  assert(res.total === 1 && res.items[0].id === 's1' && res.items[0].matchCount === 0, '按账号命中: ' + JSON.stringify(res.items));
  res = await srv.onSessions({ action: 'search', q: '' });
  assert(res.total === 3 && res.items[0].id === 's2' && res.items[1].id === 's3' && res.items[2].id === 's1', '无条件时收藏优先再按时间倒序: ' + res.items.map(function (x) { return x.id; }).join(','));
  res = await srv.onSessions({ action: 'search', q: '季度', limit: 1 });
  assert(res.total === 1 && res.items.length === 1, 'limit 生效');
  ok('搜索：标题/正文/标签/账号、多词 AND、片段与命中数、收藏排序、筛选与分页字段');

  // 标签归一化 / 收藏 / 标题
  res = await srv.onSessions({ action: 'update', id: 's3', tags: ['#工作', '工作', '  复盘  ', '', 'x'.repeat(30), 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'], favorite: true });
  const s3 = res.session;
  assert.deepStrictEqual(s3.tags.slice(0, 2), ['工作', '复盘'], '标签应去 #、去重、去空白: ' + JSON.stringify(s3.tags));
  assert(s3.tags.length === 12 && s3.tags[2].length === 20, '标签应限 12 个、单个 20 字符: ' + JSON.stringify(s3.tags));
  assert(s3.favorite === true, '收藏应更新');
  assert((await srv.onSessions({ action: 'search', tag: '工作' })).total === 2, '标签筛选应覆盖更新后的会话');
  let err = null;
  try { await srv.onSessions({ action: 'update', id: 's3', title: '   ' }); } catch (e) { err = e; }
  assert(err && /标题不能为空/.test(err.message), '空标题应拒绝');
  err = null;
  try { await srv.onSessions({ action: 'update', id: 'nope', favorite: true }); } catch (e) { err = e; }
  assert(err && /会话不存在/.test(err.message), '不存在的会话应拒绝');
  res = await srv.onSessions({ action: 'update', id: 's3', title: '杭州周末行' });
  assert(res.session.title === '杭州周末行' && res.session.tags.length === 12, '标题更新不应清空其他字段');
  ok('编辑：标签归一化（#/空白/去重/限量/限长）、收藏切换、空标题与不存在会话拒绝');

  // Markdown 导出
  let ex = await srv.onSessions({ action: 'export', id: 's1' });
  assert(ex.format === 'dbflow-session/v1' && ex.count === 1 && /^dbflow-session-.*\.md$/.test(ex.filename), '单会话导出格式/文件名: ' + ex.filename);
  assert(/^# 季度复盘 A/.test(ex.markdown), 'Markdown 应以会话标题开头');
  assert(ex.markdown.indexOf('- 标签：工作、复盘') !== -1 && ex.markdown.indexOf('### 1. 我') !== -1 && ex.markdown.indexOf('### 2. 助手') !== -1, 'Markdown 应含元信息与角色标题');
  assert(ex.markdown.indexOf('帮我整理季度销售数据') !== -1 && ex.markdown.indexOf('包含华东区数据') !== -1, 'Markdown 应含全部消息正文');
  assert(ex.markdown.indexOf('undefined') === -1, 'Markdown 不应出现 undefined');
  ex = await srv.onSessions({ action: 'export', q: '周报' });
  assert(ex.format === 'dbflow-session-export/v1' && ex.count === 1 && /^dbflow-sessions-\d{4}-\d{2}-\d{2}\.md$/.test(ex.filename), '批量导出格式/文件名: ' + ex.filename);
  assert(ex.markdown.indexOf('# 豆Flow 会话导出') === 0 && ex.markdown.indexOf('## 周报生成') !== -1 && ex.markdown.indexOf('季度复盘 A') === -1, '批量导出应遵守搜索条件');
  assert(ex.markdown.indexOf('- 筛选条件：关键词「周报」') !== -1, '批量导出应注明筛选条件');
  ex = await srv.onSessions({ action: 'export', favorite: true });
  assert(ex.count === 2, '批量导出应遵守收藏筛选: ' + ex.count);
  ex = await srv.onSessions({ action: 'export' });
  assert(ex.count === 3 && ex.markdown.indexOf('杭州周末行') !== -1, '无条件批量导出全部会话');
  err = null;
  try { await srv.onSessions({ action: 'export', id: 'nope' }); } catch (e) { err = e; }
  assert(err && /会话不存在/.test(err.message), '导出不存在的会话应拒绝');
  ok('导出：单条与批量 Markdown（格式版本/文件名/角色/正文/筛选条件/错误拒绝）');

  // 策略经 /api/enhance 持久化 + 边界
  let enh = srv.onEnhance({ patch: { pendingQueueAuto: true, pendingQueueWaitSec: 1, pendingQueueMinIntervalSec: 99999 } });
  assert(enh.pendingQueueAuto === true && enh.pendingQueueWaitSec === 5 && enh.pendingQueueMinIntervalSec === 3600, '策略应持久化并夹紧: ' + JSON.stringify(enh));
  enh = srv.onEnhance({ patch: { pendingQueueWaitSec: 'abc', pendingQueueMinIntervalSec: null } });
  assert(enh.pendingQueueWaitSec === 5 && enh.pendingQueueMinIntervalSec === 3600, '非法数值不应破坏已保存策略');
  enh = srv.onEnhance({ patch: { pendingQueueAuto: false, pendingQueueWaitSec: 45, pendingQueueMinIntervalSec: 60 } });
  assert(enh.pendingQueueAuto === false && enh.pendingQueueWaitSec === 45 && enh.pendingQueueMinIntervalSec === 60, '策略可关闭与修改: ' + JSON.stringify(enh));
  ok('/api/enhance：pendingQueueAuto / WaitSec / MinIntervalSec 持久化与边界夹紧');

  // /api/state 汇总
  srv.daemon = {
    pendingQueue: [{ href: '/chat/bbb', title: '等 6 秒空闲', since: 900, waitedMs: 6000, current: false, page: '豆包' }],
    pendingQueueAt: 6900,
    engine: { running: new Set() }, pageRunning: false, pageRunningCount: 0, pendingConfirmCount: 1,
    powerStatus: function () { return { prevented: false }; },
    doubaoStatus: function () { return { running: true }; },
    uacStatus: function () { return { pending: false, since: 0, lastError: '' }; },
    snapshot: function () { return []; }
  };
  const st = srv.state();
  assert(st.pendingQueue && st.pendingQueue.items.length === 1 && st.pendingQueue.items[0].href === '/chat/bbb' && st.pendingQueue.updatedAt === 6900, '/api/state 应包含待确认队列快照: ' + JSON.stringify(st.pendingQueue));
  assert(st.sessions.every(function (s) { return Array.isArray(s.tags) && typeof s.favorite === 'boolean' && typeof s.count === 'number'; }), 'state.sessions 应带 tags/favorite/count');
  assert(st.sessionTags.indexOf('工作') !== -1 && st.sessionTags.indexOf('周报') !== -1, 'state.sessionTags 应聚合全部标签: ' + JSON.stringify(st.sessionTags));
  ok('/api/state：pendingQueue 快照 + 会话标签/收藏/标签聚合');

  // 审计汇总计数 queue-switch
  fs.mkdirSync(store.AUDIT_DIR, { recursive: true });
  const auditFile = path.join(store.AUDIT_DIR, 'no-disturb.jsonl');
  fs.writeFileSync(auditFile, [
    JSON.stringify({ ts: new Date().toISOString(), type: 'queue-switch', chat: '等 6 秒空闲', href: '/chat/bbb', waitedSec: 6 }),
    JSON.stringify({ ts: new Date().toISOString(), type: 'queue-switch-deferred', chat: '忙碌会话', reason: 'busy', waitedSec: 9 })
  ].join('\n') + '\n', 'utf8');
  const st2 = srv.state();
  assert(st2.audit.today.queueSwitch === 1, '今日汇总应计入 queue-switch 次数: ' + JSON.stringify(st2.audit.today));
  ok('审计汇总：queue-switch 计入今日自动切换次数');

  console.log('\n[D] 页面停更自愈（授权面板挂不出来时重载会话）');
  // 默认值 + 边界（0=关闭；开启时 60~3600；冷却 60~7200）
  store.save({
    config: { lang: 'zh', diagnostics: true, apiPort: 47832, autoRestartDoubao: false },
    enhance: { autoContinue: false, autoResume: true, crossChatPatrol: true, sessionFork: false, stagedPrompt: false, quickPhrases: false, autoCopyOnSwitch: false },
    resume: { phrase: '继续执行', idleSec: 8, maxPerTask: 3, skipWords: '' },
    theme: { takeOver: false, mode: 'system', wallpaper: { type: 'none', value: '' } },
    phrases: [], staged: [], models: [], sessions: [], automations: [],
    usage: { day: store.today(), messages: 0, autoAllows: 0, autoContinues: 0, autoResumes: 0 },
    power: {}, about: { version: '' }
  });
  store.reload();
  let d2 = store.load();
  assert.strictEqual(d2.enhance.resyncStuckSec, 240, '停更自愈默认 240 秒');
  assert.strictEqual(d2.enhance.resyncCooldownSec, 600, '自愈冷却默认 600 秒');
  fs.writeFileSync(store.DB_FILE, JSON.stringify({ enhance: { resyncStuckSec: 5, resyncCooldownSec: 1 } }), 'utf8');
  store.reload();
  d2 = store.load();
  assert.strictEqual(d2.enhance.resyncStuckSec, 60, '低于 60 的开启值应夹到 60: ' + d2.enhance.resyncStuckSec);
  assert.strictEqual(d2.enhance.resyncCooldownSec, 60, '冷却低于 60 应夹到 60: ' + d2.enhance.resyncCooldownSec);
  fs.writeFileSync(store.DB_FILE, JSON.stringify({ enhance: { resyncStuckSec: 0, resyncCooldownSec: 999999 } }), 'utf8');
  store.reload();
  d2 = store.load();
  assert.strictEqual(d2.enhance.resyncStuckSec, 0, '0 表示关闭且不应被夹紧');
  assert.strictEqual(d2.enhance.resyncCooldownSec, 7200, '冷却超过上界应夹到 7200');
  ok('默认值/边界：240s·600s 默认，0=关闭，开启 60~3600，冷却 60~7200');

  assert.deepStrictEqual(resyncPolicyOf({}), { stuckSec: 240, cooldownSec: 600 }, '空策略默认');
  assert.deepStrictEqual(resyncPolicyOf({ resyncStuckSec: 0 }), { stuckSec: 0, cooldownSec: 600 }, '0 关闭');
  const rp30 = resyncPolicyOf({ resyncStuckSec: 30, resyncCooldownSec: 5 });
  assert(rp30.stuckSec === 60 && rp30.cooldownSec === 60, '策略夹紧: ' + JSON.stringify(rp30));
  const rpBig = resyncPolicyOf({ resyncStuckSec: 99999, resyncCooldownSec: 99999 });
  assert(rpBig.stuckSec === 3600 && rpBig.cooldownSec === 7200, '策略上界: ' + JSON.stringify(rpBig));

  const base = { running: true, hasCandidate: false, sig: '100:1', lastSig: '100:1', unchangedMs: 250000, stuckSec: 240, now: 1000000, lastResyncAt: 0, cooldownSec: 600 };
  assert.strictEqual(shouldResyncPage(base), true, '运行中+无按钮+指纹不变且超时应自愈');
  assert.strictEqual(shouldResyncPage(Object.assign({}, base, { hasCandidate: true })), false, '有候选允许按钮时绝不重载（先放行）');
  assert.strictEqual(shouldResyncPage(Object.assign({}, base, { running: false })), false, '非运行状态不重载');
  assert.strictEqual(shouldResyncPage(Object.assign({}, base, { sig: '101:2' })), false, '指纹变了说明有新进展，不重载');
  assert.strictEqual(shouldResyncPage(Object.assign({}, base, { sig: '' })), false, '取不到指纹（页面结构未知）不重载');
  assert.strictEqual(shouldResyncPage(Object.assign({}, base, { unchangedMs: 239000 })), false, '未满设定秒数不重载');
  assert.strictEqual(shouldResyncPage(Object.assign({}, base, { stuckSec: 0 })), false, '0=关闭');
  assert.strictEqual(shouldResyncPage(Object.assign({}, base, { lastResyncAt: 1000000 - 599000 })), false, '冷却期内不重复重载');
  assert.strictEqual(shouldResyncPage(Object.assign({}, base, { lastResyncAt: 1000000 - 600000 })), true, '冷却期满可再次自愈');
  ok('策略纯函数：仅运行中+无允许按钮+停更超时+冷却外才自愈；有进展/有按钮/关闭/冷却内绝不重载');

  // /api/enhance 持久化与非法值不破坏
  const srv2 = new ApiServer({ port: 0 });
  let e2 = srv2.onEnhance({ patch: { resyncStuckSec: 30, resyncCooldownSec: 10 } });
  assert(e2.resyncStuckSec === 60 && e2.resyncCooldownSec === 60, '过小值应夹紧: ' + JSON.stringify(e2));
  e2 = srv2.onEnhance({ patch: { resyncStuckSec: 'abc', resyncCooldownSec: null } });
  assert(e2.resyncStuckSec === 60 && e2.resyncCooldownSec === 60, '非法数值不应破坏已保存设置: ' + JSON.stringify(e2));
  e2 = srv2.onEnhance({ patch: { resyncStuckSec: 0 } });
  assert(e2.resyncStuckSec === 0, '0 应可关闭自愈');
  e2 = srv2.onEnhance({ patch: { resyncStuckSec: 180 } });
  assert(e2.resyncStuckSec === 180 && e2.resyncCooldownSec === 60, '可修改为 180 且不影响冷却');
  ok('/api/enhance：resyncStuckSec / resyncCooldownSec 持久化、0 关闭与非法值保护');

  // 审计汇总 page-resync
  fs.writeFileSync(auditFile, JSON.stringify({ ts: new Date().toISOString(), type: 'page-resync', page: '电话 - 豆包', stuckSec: 300 }) + '\n', 'utf8');
  const st3 = srv.state();
  assert(st3.audit.today.pageResync === 1, '今日汇总应计入 page-resync 次数: ' + JSON.stringify(st3.audit.today));
  ok('审计汇总：page-resync 计入今日页面自愈次数');

  fs.rmSync(tmpHome, { recursive: true, force: true });
  console.log('\n通过 ' + pass + ' 项 v1.9.4 针对性测试');
})().catch(function (e) {
  console.error('失败：' + (e && e.stack ? e.stack : e));
  process.exit(1);
});
