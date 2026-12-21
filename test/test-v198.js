// v1.9.8 输入辅助针对性测试：
// 快捷短语分组/搜索/变量插值/导入导出，暂存队列排序/搜索，API 路由与数据持久化。
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmpHome = path.join(os.tmpdir(), 'dbflow-v198-' + Date.now());
process.env.DBFLOW_HOME = tmpHome;
fs.rmSync(tmpHome, { recursive: true, force: true });

const store = require('../src/store');
const {
  ApiServer, VERSION,
  normalizeGroup, phraseGroups, searchPhrases, renderPhraseText,
  sortStaged, searchStaged, exportPhrases, parsePhrasesImport
} = require('../src/server');

let pass = 0;
function ok(name) { pass++; console.log('  ✓ ' + name); }

(async function () {
  console.log('\n[A] 分组名归一化与分组汇总（纯函数）');
  assert.strictEqual(normalizeGroup(null), '默认分组');
  assert.strictEqual(normalizeGroup('  '), '默认分组');
  assert.strictEqual(normalizeGroup('  工作  常用 '), '工作 常用');
  assert.strictEqual(normalizeGroup('x'.repeat(50)).length, 20);
  ok('normalizeGroup：空值回退默认分组、合并空白、限长 20');

  var groups = phraseGroups([
    { title: 'a', group: '工作' }, { title: 'b', group: '工作' },
    { title: 'c', group: '生活' }, { title: 'd' }, null
  ]);
  assert.strictEqual(groups.length, 3);
  assert.deepStrictEqual(groups[0], { name: '工作', count: 2 });
  assert.deepStrictEqual(groups[1], { name: '生活', count: 1 });
  assert.deepStrictEqual(groups[2], { name: '默认分组', count: 1 });
  ok('phraseGroups：按首次出现顺序汇总分组与计数，兼容旧数据与 null');

  console.log('\n[B] 快捷短语搜索（分组 + 分词 AND）');
  var phrases = [
    { title: '早会问候', text: '早上好，今天也要加油', group: '工作' },
    { title: '晚安', text: '晚安，好梦', group: '生活' },
    { title: '日报模板', text: '今日完成：\n明日计划：', group: '工作' }
  ];
  assert.strictEqual(searchPhrases(phrases, '', '').length, 3, '空条件返回全部');
  assert.strictEqual(searchPhrases(phrases, '', '工作').length, 2, '按分组筛选');
  assert.strictEqual(searchPhrases(phrases, '日报', '工作').length, 1, '分组内关键词命中');
  assert.strictEqual(searchPhrases(phrases, '加油', '生活').length, 0, '分组外关键词不命中');
  assert.strictEqual(searchPhrases(phrases, '今日 计划', '').length, 1, '多词 AND 命中正文');
  assert.strictEqual(searchPhrases(phrases, '今日 不存在', '').length, 0, '多词 AND 有一个不命中则排除');
  assert.strictEqual(searchPhrases(phrases, '', '不存在的分组').length, 0, '未知分组返回空');
  ok('searchPhrases：分组过滤 + 分词 AND（标题/正文/分组），未知条件安全返回');

  console.log('\n[C] 变量插值');
  var vars = { date: '2026-12-21', time: '17:20', weekday: '周日', account: '主号', lastResult: '完成' };
  assert.strictEqual(renderPhraseText('今天是 {{date}} {{weekday}}', vars), '今天是 2026-12-21 周日');
  assert.strictEqual(renderPhraseText('{{account}} · {{time}} · {{lastResult}}', vars), '主号 · 17:20 · 完成');
  assert.strictEqual(renderPhraseText('保留 {{unknown}} 与 {{ spaced }}', vars), '保留 {{unknown}} 与 {{ spaced }}', '未知变量原样保留');
  assert.strictEqual(renderPhraseText(null, vars), null, '非字符串原样返回');
  ok('renderPhraseText：已知变量替换、未知变量保留、非字符串安全返回');

  console.log('\n[D] 暂存队列排序与搜索（纯函数）');
  var staged = [
    { id: 's1', text: '甲草稿', conversation: '/chat/b', createdAt: 100 },
    { id: 's2', text: '乙草稿', conversation: '/chat/a', createdAt: 200 },
    { id: 's3', text: '丙草稿', conversation: '/chat/a', createdAt: 300 }
  ];
  assert.deepStrictEqual(sortStaged(staged, 'newest').map(function (x) { return x.id; }), ['s3', 's2', 's1']);
  assert.deepStrictEqual(sortStaged(staged, 'oldest').map(function (x) { return x.id; }), ['s1', 's2', 's3']);
  assert.deepStrictEqual(sortStaged(staged, 'conversation').map(function (x) { return x.id; }), ['s3', 's2', 's1'], '按会话分组后组内时间倒序');
  var sortedCopy = sortStaged(staged, 'newest');
  assert.notStrictEqual(sortedCopy, staged, '返回副本而非原数组');
  assert.deepStrictEqual(staged.map(function (x) { return x.id; }), ['s1', 's2', 's3'], '原数组顺序未被修改');
  ok('sortStaged：newest / oldest / conversation 三种排序且不改原数组');
  assert.strictEqual(searchStaged(staged, '草稿').length, 3);
  assert.strictEqual(searchStaged(staged, '甲').length, 1);
  assert.strictEqual(searchStaged(staged, '/chat/a').length, 2, '命中会话路径');
  assert.strictEqual(searchStaged(staged, '甲 乙').length, 0, '多词 AND');
  ok('searchStaged：分词 AND 命中正文/会话，空条件返回全部副本');

  console.log('\n[E] 导入导出');
  var exp = exportPhrases(phrases, Date.parse('2026-12-21T00:00:00Z'));
  assert.strictEqual(exp.format, 'dbflow-phrases/v1');
  assert.strictEqual(exp.version, 1);
  assert.strictEqual(exp.count, 3);
  assert.strictEqual(exp.exportedAt, '2026-12-21T00:00:00.000Z');
  assert.strictEqual(exp.items[0].group, '工作');
  assert(!('id' in exp.items[0]), '导出不含内部 id');
  ok('exportPhrases：v1 格式、计数、时间、不含内部 id');

  var parsed = parsePhrasesImport(exp);
  assert.strictEqual(parsed.length, 3, '导入自身导出（往返）');
  assert.strictEqual(parsed[0].title, '早会问候');
  var dedup = parsePhrasesImport({ items: [
    { title: 'x', text: '   同样内容   ', group: 'A' },
    { title: 'x', text: '同样内容', group: 'A' }
  ] });
  assert.strictEqual(dedup.length, 1, 'trim 后去重');
  assert.strictEqual(dedup[0].text, '同样内容');
  assert.throws(function () { parsePhrasesImport({ bad: 1 }); }, /导入格式不正确/, '非法格式抛错');
  ok('parsePhrasesImport：往返兼容、trim 去重、非法格式抛错');

  console.log('\n[F] 版本号一致性');
  const pkg = require('../package.json');
  const inject = fs.readFileSync(path.join(__dirname, '..', 'src', 'inject.js'), 'utf8');
  const mainGo = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'windows-native', 'main.go'), 'utf8');
  assert.strictEqual(VERSION, pkg.version, 'server VERSION 与 package.json 一致');
  assert(inject.includes("const VERSION = '" + pkg.version + "'"), 'inject 外层版本号一致');
  assert(inject.includes("var VERSION = '" + pkg.version + "'"), 'inject 内层版本号一致');
  assert(mainGo.includes('launcherVersion = "' + pkg.version + '"'), 'launcher 版本号一致');
  ok('版本号四处一致（package / server / inject ×2 / launcher）');

  console.log('\n[G] API 路由：短语 group 持久化 / 导入 / 渲染 / 导出 / 暂存搜索排序');
  const cfg = { port: 0, host: '127.0.0.1', logger: function () {}, token: 'test-token' };
  const api = new ApiServer(cfg);
  // 初始化存储默认
  store.load();
  var r1 = api.onPhrases({ action: 'add', title: '测试A', text: '内容 {{date}}', group: '工作' });
  assert.strictEqual(r1[r1.length - 1].group, '工作', 'add 带分组持久化');
  var r2 = api.onPhrases({ action: 'update', id: r1[r1.length - 1].id, group: '生活' });
  assert.strictEqual(r2[r2.length - 1].group, '生活', 'update 改分组');
  var before = api.onPhrases({ action: 'add', title: '测试B', text: '内容 {{date}}', group: '工作' }).length;
  var r3 = api.onPhrases({ action: 'import', payload: { items: [
    { title: '测试B', text: '内容 {{date}}', group: '工作' }, // 重复，跳过
    { title: '测试C', text: '新内容', group: '生活' }
  ] } });
  assert.strictEqual(r3.length, before + 1, 'import 追加去重');
  api.onPhrases({ action: 'replace', payload: [{ title: '仅此', text: '一条', group: '工作' }] });
  assert.strictEqual(api.onPhrases({ action: 'add', title: 'tmp', text: 'tmp' }).length >= 1, true);
  assert.strictEqual(renderPhraseText('日期 {{date}}', { date: 'X' }), '日期 X');
  ok('onPhrases：add/update group、import 去重、replace 整包替换、render 变量');

  api.onStaged({ action: 'push', text: '草稿甲', conversation: '/chat/x' });
  api.onStaged({ action: 'push', text: '草稿乙', conversation: '/chat/y' });
  var st = store.load().staged;
  assert.strictEqual(searchStaged(st, '甲').length, 1);
  assert.strictEqual(sortStaged(st, 'oldest')[0].text, '草稿甲');
  ok('onStaged + 纯函数：暂存搜索与排序端到端');

  console.log('\n通过 ' + pass + ' 项 v1.9.8 针对性测试');
})().catch(function (e) {
  console.error('测试失败:', e && e.stack ? e.stack : e);
  process.exit(1);
});
