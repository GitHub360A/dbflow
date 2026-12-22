// v1.10.8 针对性测试：自动追问收口放宽（现场阻塞精确识别 + 进度卡片穿透 + 结尾语境分诊）
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { classifyResumeReply } = require('../src/daemon');

const ROOT = path.resolve(__dirname, '..');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
const inject = read('src/inject.js');
const daemon = read('src/daemon.js');

let pass = 0;
function ok(name) { pass++; console.log('  ✓ ' + name); }

// 从 inject.js 抽出纯页面侧分诊函数，用最小 DOM mock 实测
function loadPageSideHelpers() {
  const start = inject.indexOf('  var RESUME_MANUAL_ACTION_RE =');
  const end = inject.indexOf('  var resumeState = {', start);
  assert(start > 0 && end > start, '找到现场阻塞分诊代码块');
  const block = inject.slice(start, end);
  const mk = (role, text) => ({ getAttribute: k => k === 'data-message-role' ? role : null, classList: { contains: () => false }, closest: () => null, innerText: text, textContent: text });
  const nodes = global.__v1108Nodes || [];
  const doc = { querySelectorAll: () => nodes };
  const fn = new Function('document', block + '\nreturn { isManualHardwareReply, isProgressCard, lastSubstantiveAssistant };');
  return fn(doc);
}

function withNodes(nodes, fn) {
  global.__v1108Nodes = nodes;
  try { return fn(loadPageSideHelpers()); }
  finally { delete global.__v1108Nodes; }
}

// A. 真实审计日志里被误判 skip 的样本，v1.10.8 必须不再判为现场阻塞
const falsePositives = [
  '共用时 19 分 8 秒 梳理问题修复方案 修复记录-启动互不干扰-20261222.md 创建时间：21:29 开工必读.md 创建时间：21:29 查清了：豆包启动会联动 WorkFlow，需真人现场确认授权，先把日志看一遍再继续',
  '共用时 3 分 43 秒 突发关机定位_应知应会-20261221.md 创建时间：08:59 不是硬件问题，也不是断电或蓝屏；原因是 DoubaoDaemon 退出后守护未拉起，接下来继续核对启动项',
  '已处理 38 分 56 秒 正在查找文件内容 "vivo | 未解锁 | 锁屏" in E:\\workbuddy\\ 电话 \\docs\\v3.16.48 - 共享',
  '共用时 1 分 29 秒 可以，但需要先确定你要的是外壳还是信息架构…等你哪次空下来停客户端时一次铺版；或者你现在就想看效果，我可以先在源码里做一份预览版',
  '共用时 14 秒 明白，只做去重，不做还原，也不归类。现在已经是最终状态，我没有再改动：E:\\photos 的目录结构原样未动'
];
withNodes([], h => {
  for (const s of falsePositives) {
    assert.strictEqual(h.isManualHardwareReply(s, ''), false, '不应误判为现场阻塞：' + s.slice(0, 60));
  }
});
ok('A. 5 条真实误判样本（真人/否定句断电/文件名锁屏/等你）不再被一票否决');

// B. 真正要求真人现场物理操作、且阻塞任务继续的回复仍必须跳过
const truePositives = [
  '请手动拔掉电源并按住电源键 10 秒，再上电，然后告诉我结果，我才能继续排查',
  '手机现在锁屏且设备离线，需要你解锁屏幕并重新连接数据线，完成后再告诉我',
  'Please unplug the power cable and hold the reset button, then let me know so I can continue',
  '到现场检查路由器是否断电，恢复供电后再通知我继续'
];
withNodes([], h => {
  for (const s of truePositives) {
    assert.strictEqual(h.isManualHardwareReply(s, ''), true, '应判为现场阻塞：' + s.slice(0, 60));
  }
  assert.strictEqual(h.isManualHardwareReply('重启设备完成，已恢复正常', '刷机'), false, '无自定义关键词时不误拦');
  assert.strictEqual(h.isManualHardwareReply('请确认是否需要刷机', '刷机'), true, '自定义关键词仍生效');
});
ok('B. 真实现场物理阻塞与用户自定义 skipWords 仍被拦截');

// C. 进度卡片穿透：最后一条是「已处理 XX 分 XX 秒 …」时，分诊看上一条实质回复
const progressCard = '已处理 11 分 53 秒 核对部署相关状态 ⑂ 从此分叉';
const substantive = '第一部分已完成，接下来我继续处理剩下的回归测试与发版清单。';
withNodes([
  { getAttribute: k => k === 'data-message-role' ? 'assistant' : null, classList: { contains: () => false }, closest: () => null, innerText: substantive, textContent: substantive },
  { getAttribute: k => k === 'data-message-role' ? 'assistant' : null, classList: { contains: () => false }, closest: () => null, innerText: progressCard, textContent: progressCard }
], h => {
  assert.strictEqual(h.isProgressCard({ role: 'assistant', text: progressCard }), true);
  assert.strictEqual(h.isProgressCard({ role: 'assistant', text: substantive }), false);
  const sub = h.lastSubstantiveAssistant({ role: 'assistant', text: progressCard });
  assert.strictEqual(sub.text, substantive);
});
withNodes([
  { getAttribute: k => k === 'data-message-role' ? 'user' : null, classList: { contains: () => false }, closest: () => null, innerText: '停一下', textContent: '停一下' },
  { getAttribute: k => k === 'data-message-role' ? 'assistant' : null, classList: { contains: () => false }, closest: () => null, innerText: progressCard, textContent: progressCard }
], h => {
  assert.strictEqual(h.lastSubstantiveAssistant({ role: 'assistant', text: progressCard }), null, '遇到用户消息不穿透到上一个任务');
});
ok('C. 新版豆包任务进度卡片可穿透到实质回复，且不会跨用户消息');

// D. daemon 结尾语境分诊：长回复正文里的收尾句不再一票否决，反问仍优先
const longMiddleClosure = '第一部分已经梳理完，接下来我会继续修复启动链路。' + '这一段是完整的分析说明，列出每个模块的边界与取舍。'.repeat(8) + '以上清单已经列全。';
const cls1 = classifyResumeReply(longMiddleClosure, { runEnded: true, tail: longMiddleClosure.slice(-160), fullLength: longMiddleClosure.length });
assert.strictEqual(cls1.action, 'send', '续写意图不应被长文中间/无关的收尾句否决：' + JSON.stringify(cls1));
const cls2 = classifyResumeReply('第一步已完成，接下来我继续写第二章。', { runEnded: true, tail: '第一步已完成，接下来我继续写第二章。', fullLength: 18 });
assert.strictEqual(cls2.action, 'send');
const cls3 = classifyResumeReply('需要我继续处理剩下的部分吗？', { runEnded: true, tail: '需要我继续处理剩下的部分吗？', fullLength: 15 });
assert.strictEqual(cls3.action, 'skip');
assert.strictEqual(cls3.why, 'ask-user');
ok('D. 结尾语境分诊：放宽长回复误杀，反问仍优先跳过');

// E. 安全护栏未放松 + 适配新版豆包
assert(inject.includes('if (resumeState.sends >= maxPerTask) return null;'));
assert(inject.includes('if (sig === resumeState.sentSig) return null;'));
assert(inject.includes('if (getComposerText().trim()) return null;'));
assert(inject.includes('if (probeAuthDialog()) return null;'));
assert(inject.includes('resumeState.manualBlocked = false;\n      resumeState.manualSig = \'\';'), '误判后可自动解锁');
assert(inject.includes('data-testid="chat_input_input"] [contenteditable="true"]'), 'Chromium 147 输入框选择器保留');
assert(inject.includes('conversation-list-v2-status-loading'), 'Chromium 147 侧边栏 loading 选择器保留');
assert(!cliHasCloseApp(), 'src/cli.js 自动恢复链路仍不关豆包');
function cliHasCloseApp() {
  const cli = read('src/cli.js');
  const s = cli.indexOf('async function cmdStart(');
  const e = cli.indexOf('async function cmdAttach(', s);
  return cli.slice(s, e).includes('closeApp(');
}
ok('E. 次数上限/同条只追一次/输入与弹窗护栏、自动解锁与新版 DOM 选择器均在');

console.log('\n通过 ' + pass + ' 项 v1.10.8 针对性测试');
