#!/usr/bin/env node
'use strict';
/**
 * 官方任务模板库校验清单（离线可执行）。
 * 用法：
 *   node scripts/check-templates.js           # 校验代码目录 + docs/templates/official-templates.json 一致性
 *   node scripts/check-templates.js --write   # 由 src/template-registry.js 生成官方 JSON
 *   node scripts/check-templates.js --print   # 打印校验清单明细
 */
const fs = require('fs');
const path = require('path');
const reg = require('../src/template-registry');

const JSON_PATH = path.join(__dirname, '..', 'docs', 'templates', 'official-templates.json');
const writeMode = process.argv.includes('--write');
const printMode = process.argv.includes('--print');

const report = reg.checkCatalog();
const cl = reg.checklistSummary();

function line(ok, label, extra) {
  console.log((ok ? '✓ ' : '✗ ') + label + (extra ? ' — ' + extra : ''));
  return ok;
}

let allOk = true;
allOk = line(report.ok, '目录逐条引擎校验（validateTask + normalizeTask 往返一致）', report.count + ' 个模板') && allOk;
allOk = line(report.errors.length === 0, 'ID 唯一性与命名规范', report.errors.length ? report.errors.join(' | ') : '10/10') && allOk;
allOk = line(cl.safeStepTypes.length === 10, '声明式安全步骤白名单', cl.safeStepTypes.join('/')) && allOk;
allOk = line(cl.blockedStepTypes.join('/') === 'power/switchAccount/webhook', '禁用高风险步骤（电源/硬编码账号/远程 webhook）') && allOk;
allOk = line(cl.defaultDisabled === true, '默认停用（创建后 enabled=false）') && allOk;
allOk = line(cl.allowedVars.length === 6, '变量白名单', cl.allowedVars.join(' ')) && allOk;
allOk = line(reg.OFFICIAL_CATALOG.every(function (t) { return t.name && t.nameEn && t.desc && t.descEn; }), '中英双语元数据齐全') && allOk;

if (writeMode) {
  fs.mkdirSync(path.dirname(JSON_PATH), { recursive: true });
  const payload = Object.assign({}, report.canonical, { checksum: report.sha256 });
  fs.writeFileSync(JSON_PATH, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  console.log('已生成 ' + path.relative(process.cwd(), JSON_PATH) + ' (checksum ' + report.sha256 + ')');
} else if (fs.existsSync(JSON_PATH)) {
  let parsed = null;
  try { parsed = JSON.parse(fs.readFileSync(JSON_PATH, 'utf8')); } catch (e) { /* handled below */ }
  const jsonOk = !!(parsed && parsed.checksum === report.sha256 &&
    reg.canonicalJson(reg.catalogPayload(parsed.templates)) === reg.canonicalJson(report.canonical));
  allOk = line(jsonOk, '官方精选 JSON 与代码目录逐字节一致（SHA-256）',
    jsonOk ? report.sha256.slice(0, 16) + '…' : '不一致，请运行 node scripts/check-templates.js --write') && allOk;
} else {
  allOk = line(false, '缺少官方精选 JSON：' + path.relative(process.cwd(), JSON_PATH)) && allOk;
}

if (printMode) {
  console.log('\n校验清单 v' + cl.version + ' / ' + cl.schema);
  console.log('模板列表：');
  report.results.forEach(function (r) { console.log('  ' + (r.ok ? '✓' : '✗') + ' ' + r.id + (r.errors.length ? ' :: ' + r.errors.join('；') : '')); });
  console.log('禁止字段：' + cl.forbiddenKeys.join(', '));
  console.log('禁止代码片段：' + cl.codeMarkers.join(', '));
  console.log('上限：步骤 ≤ ' + cl.maxSteps + '、模板文本总量 ≤ ' + cl.maxTotalText + ' 字符');
}

if (!allOk) {
  console.error('模板校验清单未通过');
  process.exit(1);
}
console.log('模板校验清单全部通过（' + report.count + ' 项模板 · SHA ' + report.sha256 + '）');
