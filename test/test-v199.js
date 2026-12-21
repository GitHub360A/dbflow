// v1.9.9 模型标签与主备降级针对性测试：
// 标签解析/归一化/汇总/筛选、模型名匹配、主备降级决策（基于页面扫描，不伪造 API）、
// API 路由 add/tags/backup/decide 与数据持久化、版本号四处一致。
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmpHome = path.join(os.tmpdir(), 'dbflow-v199-' + Date.now());
process.env.DBFLOW_HOME = tmpHome;
fs.rmSync(tmpHome, { recursive: true, force: true });

const store = require('../src/store');
const {
  ApiServer, VERSION,
  normalizeModelTag, parseModelTags, modelTagList, filterModelsByTag,
  normModelName, matchAvailable, fallbackDecision,
  renderPhraseText, builtinPhraseVars
} = require('../src/server');

let pass = 0;
function ok(name) { pass++; console.log('  ✓ ' + name); }

(async function () {
  console.log('\n[A] 标签归一化与解析');
  assert.strictEqual(normalizeModelTag('  #通用  '), '通用');
  assert.strictEqual(normalizeModelTag('###推理'), '推理');
  assert.strictEqual(normalizeModelTag(null), '');
  assert.strictEqual(normalizeModelTag('x'.repeat(30)).length, 12);
  ok('normalizeModelTag：去空白与前置 #、限长 12、空返回空串');

  assert.deepStrictEqual(parseModelTags('通用, 推理，长文本  通用'), ['通用', '推理', '长文本']);
  assert.deepStrictEqual(parseModelTags(['通用', '推理', '通用']), ['通用', '推理']);
  assert.deepStrictEqual(parseModelTags('a,b,c,d,e,f,g,h'), ['a', 'b', 'c', 'd', 'e', 'f'], '最多 6 个');
  assert.deepStrictEqual(parseModelTags(null), []);
  ok('parseModelTags：逗号/空格分词、去重、限 6 个、兼容数组');

  console.log('\n[B] 标签汇总与筛选');
  var models = [
    { id: 'm1', name: 'A', tags: ['通用', '推理'] },
    { id: 'm2', name: 'B', tags: ['推理'] },
    { id: 'm3', name: 'C', tags: [] },
    { id: 'm4', name: 'D', tags: '通用,极速' }
  ];
  var tags = modelTagList(models);
  assert.deepStrictEqual(tags, [{ name: '通用', count: 2 }, { name: '推理', count: 2 }, { name: '极速', count: 1 }]);
  ok('modelTagList：按首次出现顺序汇总计数，兼容字符串 tags');
  assert.deepStrictEqual(filterModelsByTag(models, '推理').map(function (m) { return m.id; }), ['m1', 'm2']);
  assert.strictEqual(filterModelsByTag(models, '').length, 4, '空标签返回全部副本');
  assert.deepStrictEqual(filterModelsByTag(models, '极速').map(function (m) { return m.id; }), ['m4']);
  assert.notStrictEqual(filterModelsByTag(models, ''), models, '返回副本');
  ok('filterModelsByTag：命中任一标签、空条件返回全部副本');

  console.log('\n[C] 模型名匹配（页面扫描结果）');
  assert.strictEqual(normModelName('豆包 Seed 1.6-深度思考'), '豆包seed16深度思考');
  assert.strictEqual(normModelName('v2.0 Flash'), '20flash');
  ok('normModelName：去空格/符号/前缀 v、小写');
  assert.strictEqual(matchAvailable({ name: '豆包 Seed 1.6' }, ['豆包Seed1.6']), true, '空格差异可匹配');
  assert.strictEqual(matchAvailable({ name: 'Seed 1.6 Flash' }, ['seed1.6flash版']), true, '前缀包含可匹配');
  assert.strictEqual(matchAvailable({ name: 'A' }, ['Alpha', 'Beta']), false, '短名仅精确匹配，不误判');
  assert.strictEqual(matchAvailable({ name: '不存在' }, ['Alpha']), false);
  ok('matchAvailable：归一化相等/前缀命中、短名防误判、未命中返回 false');

  console.log('\n[D] 主备降级决策（不伪造探测）');
  var list = [
    { id: 'p', name: '主模型', primary: true, enabled: true, backupOrder: 0 },
    { id: 'b2', name: '备用二', primary: false, enabled: true, backupOrder: 2 },
    { id: 'b1', name: '备用一', primary: false, enabled: true, backupOrder: 1 },
    { id: 'off', name: '停用模型', primary: false, enabled: false, backupOrder: 3 }
  ];
  var d1 = fallbackDecision(list, ['主模型', '备用一', '备用二']);
  assert.strictEqual(d1.primaryAvailable, true);
  assert.strictEqual(d1.chosen.id, 'p', '主用可用时首选主用');
  assert.strictEqual(d1.degraded, false);
  assert.deepStrictEqual(d1.chain.map(function (x) { return x.id; }), ['p', 'b1', 'b2', 'off'], '按主用→备用序号排序');
  ok('fallbackDecision：主用可用时选主用、链按备用序号排序');

  var d2 = fallbackDecision(list, ['备用一', '备用二']);
  assert.strictEqual(d2.primaryAvailable, false);
  assert.strictEqual(d2.chosen.id, 'b1', '主用不可用时按备用顺序降级');
  assert.strictEqual(d2.degraded, true);
  assert(d2.reason.indexOf('降级') >= 0, '如实说明降级');
  ok('fallbackDecision：主用不可用按备用顺序降级且说明原因');

  var d3 = fallbackDecision(list, []);
  assert.strictEqual(d3.chosen, null, '无扫描结果不选任何模型');
  assert(d3.reason.indexOf('未扫描到') >= 0);
  ok('fallbackDecision：页面未扫描到模型时如实说明、不选模型');

  var d4 = fallbackDecision(list, ['完全无关']);
  assert.strictEqual(d4.chosen, null, '无匹配不伪造可用');
  assert(d4.reason.indexOf('未匹配') >= 0);
  ok('fallbackDecision：可用列表无匹配时不伪造、如实提示校准');

  var d5 = fallbackDecision([], ['任意']);
  assert(d5.reason.indexOf('清单为空') >= 0);
  ok('fallbackDecision：空清单如实说明');

  console.log('\n[E] 版本号一致性');
  const pkg = require('../package.json');
  const inject = fs.readFileSync(path.join(__dirname, '..', 'src', 'inject.js'), 'utf8');
  const mainGo = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'windows-native', 'main.go'), 'utf8');
  assert.strictEqual(VERSION, pkg.version, 'server VERSION 与 package.json 一致');
  assert(inject.includes("const VERSION = '" + pkg.version + "'"), 'inject 外层版本号一致');
  assert(inject.includes("var VERSION = '" + pkg.version + "'"), 'inject 内层版本号一致');
  assert(mainGo.includes('launcherVersion = "' + pkg.version + '"'), 'launcher 版本号一致');
  ok('版本号四处一致（package / server / inject ×2 / launcher）');

  console.log('\n[F] API 路由：add/tags/backup/decide 数据层');
  const fakeDaemon = { pageEval: async function (expr) { return ['备用一', '无关模型']; } };
  const cfg = { port: 0, host: '127.0.0.1', logger: function () {}, token: 'test-token', daemon: fakeDaemon };
  const api = new ApiServer(cfg);
  store.load();
  var r1 = await api.onModels({ action: 'add', name: '测试模型X', tags: '工作, 推理, 工作', backupOrder: 2 });
  var added = r1[r1.length - 1];
  assert.deepStrictEqual(added.tags, ['工作', '推理'], 'add 带标签去重持久化');
  assert.strictEqual(added.backupOrder, 2, 'add 带备用序号');
  ok('onModels add：tags 去重 + backupOrder 持久化');

  var r2 = await api.onModels({ action: 'update', id: added.id, tags: '新标签', backupOrder: 99 });
  var updated = r2.find(function (m) { return m.id === added.id; });
  assert.deepStrictEqual(updated.tags, ['新标签'], 'update 改标签');
  assert.strictEqual(updated.backupOrder, 99, 'update 夹紧上限 99');
  ok('onModels update：tags / backupOrder 更新与夹紧');

  var r3 = await api.onModels({ action: 'backup', id: added.id, order: 1 });
  var b = r3.find(function (m) { return m.id === added.id; });
  assert.strictEqual(b.backupOrder, 1);
  assert.strictEqual(b.primary, false, '设备用后取消主用');
  ok('onModels backup：设置备用序号并取消主用');

  var decided = await api.onModels({ action: 'decide' });
  assert(Array.isArray(decided.chain), 'decide 返回决策链');
  assert.strictEqual(decided.chosen, null, '页面扫描结果无清单模型时不伪造可用');
  ok('onModels decide：基于页面扫描结果决策、不伪造');

  // v1.9.10：未设置备用顺序时的降级措辞（真机实测发现）与内置短语变量兜底
  var d6 = fallbackDecision([
    { id: 'p', name: '主模型', primary: true, enabled: true },
    { id: 'o', name: '可选模型', primary: false, enabled: true }
  ], ['可选模型']);
  assert.strictEqual(d6.chosen.id, 'o');
  assert(d6.degraded === true);
  assert(d6.reason.indexOf('未设置备用顺序') >= 0, '无备用序号时不应声称按备用顺序: ' + d6.reason);
  ok('fallbackDecision：无备用顺序时如实说明暂用页面可用模型');

  var bv = builtinPhraseVars(new Date(2026, 11, 21, 9, 5, 0), '账号 2');
  assert.strictEqual(bv.date, '2026-12-21');
  assert.strictEqual(bv.time, '09:05');
  assert.strictEqual(bv.weekday, '周一');
  assert.strictEqual(bv.account, '账号 2');
  var merged = Object.assign({}, bv, { extra: 'X' });
  assert.strictEqual(renderPhraseText('{{date}} {{time}} {{weekday}} {{account}} {{extra}} {{nope}}', merged), '2026-12-21 09:05 周一 账号 2 X {{nope}}');
  ok('builtinPhraseVars + renderPhraseText：内置变量自动填充、调用方覆盖、未知保留');

  console.log('\n通过 ' + pass + ' 项 v1.9.9 针对性测试');
})().catch(function (e) {
  console.error('测试失败:', e && e.stack ? e.stack : e);
  process.exit(1);
});
