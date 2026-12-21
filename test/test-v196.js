// v1.9.6 自动追问「继续执行」分诊针对性测试：
// 只有明确被停止 / 明确说接下来继续 / 明显写到一半的回复才自动追问；
// 已答完、在反问用户、收尾客套的回复一律跳过（仍自动发送，不增加确认步骤）。
const assert = require('assert');
const { classifyResumeReply } = require('../src/daemon');

let pass = 0;
function ok(name) { pass++; console.log('  ✓ ' + name); }

function expectSend(text, reason, ctx) {
  const r = classifyResumeReply(text, ctx);
  assert(r.action === 'send' && r.reason === reason, '应发送 reason=' + reason + '：' + JSON.stringify(text) + ' → ' + JSON.stringify(r));
}
function expectSkip(text, ctx, why) {
  const r = classifyResumeReply(text, ctx);
  assert(r.action === 'skip', '应跳过：' + JSON.stringify(text) + ' → ' + JSON.stringify(r));
  if (why) assert(r.why === why, '跳过原因应为 ' + why + '：' + JSON.stringify(r));
}

// A. 明确被停止 / 中断 → stopped
expectSend('（生成已停止）正在写入第 3 个文件…', 'stopped');
expectSend('生成已停止，已处理 2 个模块，还剩 1 个。', 'stopped');
expectSend('任务已中断，稍后可从断点恢复。', 'stopped');
ok('A. 明确停止/中断（生成已停止 / 任务已中断）→ 发送 stopped');

// B. 明确说接下来继续 → partial
expectSend('第一部分已完成，接下来我继续处理剩下的数据。', 'partial');
expectSend('好的，接下来继续写第二章。', 'partial');
expectSend('我继续处理剩余 22 个文件。', 'partial');
expectSend('未完待续，马上回来。', 'partial');
expectSend('Configuration saved, continue.'.replace('continue', 'continue'), 'partial');
ok('B. 明确续写（接下来我继续 / 继续处理 / 未完待续 / continue）→ 发送 partial');

// C. 已答完 → 跳过（done / closure）
expectSkip('任务已全部完成，以上就是本次交付的全部内容。', {}, 'done');
expectSkip('总结如下：1. 已修复问题；2. 已补测试。', {}, 'done');
expectSkip('所有改动已完成，完成后测试全部通过。如需调整请随时告诉我。', {}, 'closure');
expectSkip('已修复该问题，如果还需要其他帮助，有问题随时联系我。', {}, 'closure');
expectSkip('我已经把三个文件都改好了，测试也全部通过，结果稳定。', { runEnded: true }, 'complete');
ok('C. 已答完 / 收尾客套（全部完成 / 总结如上 / 如需…随时…）→ 跳过，不再追问');

// D. 在反问用户 → 跳过（ask-user）
expectSkip('需要我继续处理剩下的部分吗？', {}, 'ask-user');
expectSkip('是否继续？请告诉我你的选择。', {}, 'ask-user');
expectSkip('接下来可以有两个方向，你希望我先做哪一个？', {}, 'ask-user');
expectSkip('第一步已改完，是否需要我继续下一步', {}, 'ask-user');
ok('D. 反问/等用户选择（需要我继续吗 / 请告诉我 / 以问号结尾）→ 跳过 ask-user');

// E. 明显写到一半 → cut
expectSkip('说明：系统已升级完成', { runEnded: true }, 'complete'); // 无续写词也无半截符号 → 普通完整句
expectSend('接下来我会修改以下文件：', 'cut');
expectSend('配置如下，', 'cut');
expectSend('代码如下：\n```js\nconst a = 1;', 'cut');
expectSend('安装步骤（', 'cut');
expectSend('正在整理第 2 部分…', 'cut');
ok('E. 半截回复（以冒号/逗号/省略号/左括号结尾或代码块未闭合）→ 发送 cut');

// F. 弱提示词只在任务刚停且回复很短时采信
expectSend('接下来处理第二部分', 'partial', { runEnded: true });
expectSend('第一部分先做到这里', 'partial', { runEnded: true });
expectSkip('接下来处理第二部分', { runEnded: false }, 'complete');
const longWeak = '接下来我们看一下整体架构。' + '这一段是完整的设计说明，已经写清楚了每个模块的职责与边界。'.repeat(12);
assert(longWeak.length > 200, '长文本构造失败');
expectSkip(longWeak, { runEnded: true }, 'complete');
ok('F. 弱提示词（接下来/第一部分）仅在任务刚停且回复 ≤200 字时作为 partial；长回答不追问');

// G. 边界值 / 异常输入
expectSkip('', {}, 'empty');
expectSkip('   \n ', {}, 'empty');
assert(classifyResumeReply(null).action === 'skip' && classifyResumeReply(undefined).action === 'skip' && classifyResumeReply(123).action === 'skip', '非字符串输入应安全跳过');
ok('G. 空文本 / null / 数字等异常输入 → 安全跳过');

console.log('\n通过 ' + pass + ' 项 v1.9.6 针对性测试');
