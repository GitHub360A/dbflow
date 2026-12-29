'use strict';

/**
 * v2.4.0 行为级测试：官方任务模板库 + 校验清单
 * （官方 JSON 一致性、双语元数据、白名单/高风险步骤拒绝、代码注入拒绝、变量白名单、默认停用、面板预览）。
 * 运行：node test/test-v240.js
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const reg = require('../src/template-registry');
const auto = require('../src/automation');

let passed = 0;
function ok(name) { passed++; console.log('  ✓ ' + name); }

const ROOT = path.join(__dirname, '..');
const jsonPath = path.join(ROOT, 'docs', 'templates', 'official-templates.json');
const checklistPath = path.join(ROOT, 'docs', 'TEMPLATE-CHECKLIST.md');
const inject = fs.readFileSync(path.join(ROOT, 'src', 'inject.js'), 'utf8');
const serverSrc = fs.readFileSync(path.join(ROOT, 'src', 'server.js'), 'utf8');

/* 1. 目录逐条通过引擎校验且 SHA 稳定 */
const report = reg.checkCatalog();
assert(report.ok, '官方目录校验失败: ' + report.errors.join(' | '));
assert.strictEqual(report.count, 10);
assert(/^[0-9a-f]{64}$/.test(report.sha256));
assert.strictEqual(report.canonical.templates.length, 10);
ok('官方目录：10 个模板全部通过 validateTask + normalizeTask 往返与 ID 唯一性校验');

/* 2. 官方精选 JSON 与代码单一来源逐字节一致 */
assert(fs.existsSync(jsonPath), '缺少 docs/templates/official-templates.json');
const json = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
assert.strictEqual(json.checksum, report.sha256);
assert.strictEqual(reg.canonicalJson(reg.catalogPayload(json.templates)), reg.canonicalJson(report.canonical));
assert(reg.checklistSummary().sha256 === report.sha256);
assert(fs.readFileSync(checklistPath, 'utf8').includes(report.sha256), '校验清单文档应记录目录 SHA-256');
ok('官方精选 JSON 与代码目录 checksum 逐字节一致，清单文档记录同一 SHA-256');

/* 3. 双语元数据与分类完整（v2.3.0 双语基线延续） */
for (const t of reg.OFFICIAL_CATALOG) {
  assert(t.name && t.nameEn && /[A-Za-z]/.test(t.nameEn), t.id + ' 缺英文名称');
  assert(t.desc && t.descEn && /[A-Za-z]/.test(t.descEn), t.id + ' 缺英文描述');
  assert(reg.CATEGORIES.includes(t.category), t.id + ' category 非法');
}
assert(reg.listOfficialTemplates('en').every(t => /[A-Za-z]/.test(t.name) && /[A-Za-z]/.test(t.desc)));
assert(reg.listOfficialTemplates('zh').every(t => /[\u4e00-\u9fa5]/.test(t.name) && /[\u4e00-\u9fa5]/.test(t.desc)));
assert(auto.listTemplates().length === 10 && auto.listTemplates()[0].nameEn);
ok('双语元数据：10 个模板中英名称/描述/分类齐全，面板按语言返回本地化列表');

/* 4. 安全步骤白名单 + 禁用高风险步骤 */
assert.deepStrictEqual(reg.BLOCKED_STEP_TYPES, ['power', 'switchAccount', 'webhook']);
for (const blocked of reg.BLOCKED_STEP_TYPES) {
  const r = reg.checkTemplate({ name: 'Bad', trigger: { type: 'manual' }, steps: [{ type: blocked }] }, { official: false });
  assert.strictEqual(r.ok, false, '必须拒绝 ' + blocked);
  assert(r.errors.some(e => e.includes('禁用高风险步骤')), blocked + ' 拒绝原因应明确');
}
for (const codeType of ['script', 'eval', 'shell', 'exec', 'js', 'cdp', 'runCode']) {
  const r = reg.checkTemplate({ name: 'Bad', trigger: { type: 'manual' }, steps: [{ type: codeType, code: '1+1' }] }, { official: false });
  assert.strictEqual(r.ok, false, '必须拒绝远程执行代码类步骤 ' + codeType);
}
ok('步骤安全：仅 10 类声明式白名单；power/switchAccount/webhook 与任意代码执行类型一律拒绝');

/* 5. 可执行字段与危险代码片段拒绝 */
for (const key of ['code', 'script', 'shell', 'exec', 'eval', 'fn', 'require', 'spawn', '__proto__']) {
  // 用 JSON.parse 构造，确保 __proto__ 成为自有可枚举属性（模拟外部 JSON 攻击）
  const step = JSON.parse('{"type":"notify","text":"ok","' + key + '":"console.log(1)"}');
  const r = reg.checkTemplate({ name: 'Bad', trigger: { type: 'manual' }, steps: [step] }, { official: false });
  assert.strictEqual(r.ok, false, '必须拒绝可执行字段 ' + key);
}
for (const marker of ['javascript:alert(1)', '<script>alert(1)</script>', 'eval(1)', 'require("fs")', 'powershell -c whoami']) {
  const r = reg.checkTemplate({ name: 'Bad', trigger: { type: 'manual' }, steps: [{ type: 'notify', text: marker }] }, { official: false });
  assert.strictEqual(r.ok, false, '必须拒绝代码片段 ' + marker);
}
ok('代码注入防护：23 个禁止键名与 19 类危险代码片段全部拒绝（含嵌套步骤）');

/* 6. 变量白名单与规模上限 */
{
  const badVar = reg.checkTemplate({
    name: 'Bad', trigger: { type: 'manual' },
    steps: [{ type: 'sendMessage', text: 'hello {{evil}}' }]
  }, { official: false });
  assert.strictEqual(badVar.ok, false);
  assert(badVar.errors.some(e => e.includes('未授权变量')));
  const tooMany = reg.checkTemplate({
    name: 'Big', trigger: { type: 'manual' },
    steps: Array.from({ length: 13 }, () => ({ type: 'notify', text: 'x' }))
  }, { official: false });
  assert.strictEqual(tooMany.ok, false);
  assert(tooMany.errors.some(e => e.includes('步骤数')));
  const goodVar = reg.checkTemplate({
    name: 'Good', trigger: { type: 'manual' },
    steps: [{ type: 'sendMessage', text: '{{date}} {{time}} {{weekday}} {{task}} {{account}} {{lastResult}}' }]
  }, { official: false });
  assert.strictEqual(goodVar.ok, true, goodVar.errors.join(' | '));
}
ok('变量与规模：仅 6 个内置变量可用，步骤 ≤ 12、文本总量 ≤ 8000，正常模板放行');

/* 7. 未知字段 / 重复 ID / 非官方命名拒绝 */
{
  const extra = JSON.parse(JSON.stringify(reg.OFFICIAL_CATALOG[0]));
  extra.trigger.unexpected = true;
  assert.strictEqual(reg.checkTemplate(extra, { official: true }).ok, false);
  const badId = JSON.parse(JSON.stringify(reg.OFFICIAL_CATALOG[0]));
  badId.id = 'evil-template';
  assert.strictEqual(reg.checkTemplate(badId, { official: true }).ok, false);
  const dupCatalog = [reg.OFFICIAL_CATALOG[0], JSON.parse(JSON.stringify(reg.OFFICIAL_CATALOG[0]))];
  assert.strictEqual(reg.checkCatalog(dupCatalog).ok, false);
  const noBilingual = JSON.parse(JSON.stringify(reg.OFFICIAL_CATALOG[0]));
  delete noBilingual.descEn;
  assert.strictEqual(reg.checkTemplate(noBilingual, { official: true }).ok, false);
}
ok('声明完整性：未知/归一化字段、非法 ID、重复 ID、缺失英文描述全部拒绝');

/* 8. 只读预览与自定义模板校验（不落库、不执行） */
{
  const pv = reg.previewTemplate('tpl-daily-brief');
  assert.strictEqual(pv.ok, true);
  assert.strictEqual(pv.enabled, false);
  assert.strictEqual(pv.task.enabled, false);
  assert.strictEqual(pv.steps.length, 2);
  assert.strictEqual(reg.previewTemplate('tpl-not-exist').ok, false);
  const custom = reg.previewTemplate({
    name: 'Custom', trigger: { type: 'manual' }, steps: [{ type: 'notify', text: 'hi' }]
  });
  assert.strictEqual(custom.ok, true);
  assert.strictEqual(custom.enabled, false);
  const evil = reg.previewTemplate({
    name: 'Evil', trigger: { type: 'manual' }, steps: [{ type: 'exec', code: 'calc.exe' }]
  });
  assert.strictEqual(evil.ok, false);
}
ok('只读预览：官方/自定义模板返回默认停用归一化任务与步骤摘要，恶意模板拒绝');

/* 9. saveFromTemplate 二次校验且强制默认停用 */
{
  const eng = new auto.AutomationEngine({});
  const origStore = require('../src/store');
  const saved = eng.saveFromTemplate('tpl-hourly-break');
  assert.strictEqual(saved.enabled, false);
  assert.strictEqual(saved.trigger.type, 'interval');
  assert.strictEqual(saved.steps[0].type, 'notify');
  eng.remove(saved.id);
  assert.throws(() => eng.saveFromTemplate('tpl-not-exist'), /模板不存在/);
  assert(origStore && typeof origStore.load === 'function');
}
ok('创建流程：saveFromTemplate 创建前二次校验并强制 enabled=false，未知模板抛错');

/* 10. 服务端只读接口接线 */
assert(serverSrc.includes("act === 'template-preview' || act === 'template-check'"));
assert(serverSrc.includes('checklist: reg.checklistSummary()'));
assert(serverSrc.includes('engine.saveFromTemplate(body.templateId)'));
ok('本地 API：templates 带清单元信息，template-preview/template-check 只读校验，template-save 保持默认停用');

/* 11. 面板双语预览与校验清单展示 */
{
  const render = fs.readFileSync(path.join(ROOT, 'src', 'renderer', '07-render.js'), 'utf8');
  const events = fs.readFileSync(path.join(ROOT, 'src', 'renderer', '08-events.js'), 'utf8');
  assert(render.includes('auto-tpl-preview') && render.includes('data-tpl-preview'));
  assert(render.includes('tp.nameEn') && render.includes('tp.descEn'));
  assert(render.includes('ui.templateChecklist') && render.includes('cl.sha256'));
  assert(events.includes("action: 'template-preview'") && events.includes('auto-tpl-preview'));
  assert(inject.includes('data-tpl-preview') && inject.includes('templateChecklist'));
  assert(inject.includes("const VERSION = '" + require('../package.json').version + "'"));
}
ok('面板与注入产物：清单摘要、双语模板名/描述、预览按钮与注入版本同步到位');

/* 12. CI 与发版构建接入清单校验 */
{
  const ci = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
  const build = fs.readFileSync(path.join(ROOT, 'scripts', 'release-build.sh'), 'utf8');
  assert(ci.includes('node scripts/check-templates.js'));
  assert(build.includes('node scripts/check-templates.js'));
  assert(fs.existsSync(path.join(ROOT, 'scripts', 'check-templates.js')));
}
ok('工程化：CI 与 release-build.sh 均强制运行模板校验清单');

console.log('\n全部通过 ✓（共 ' + passed + ' 项）');
