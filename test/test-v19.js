// v1.9 针对性回归测试：任务计数数量化 + 空闲关机防误判 + 明显开关/提醒
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
let pass = 0;
function ok(name) { pass++; console.log('  ✓ ' + name); }

const inject = read('src/inject.js');
const daemon = read('src/daemon.js');
const server = read('src/server.js');
const store = read('src/store.js');

console.log('\n[1] 任务计数：布尔 → 数量');
assert(inject.includes('function countRunningTasks()'), '页面侧应有 countRunningTasks');
assert(inject.includes('function pageRunSignal()'), '应抽出 pageRunSignal 避免重复计数');
assert(inject.includes('countRunningTasks: countRunningTasks'), '应导出 countRunningTasks');
assert(/pageRunningCount[^\n]*pending|pending[^\n]*pageRunningCount|current \+ pending|active \+ pending/.test(inject), '计数应含当前会话+待确认');
ok('页面侧多任务计数函数与导出');

assert(/pageRunningCount/.test(daemon), 'daemon 应维护 pageRunningCount');
assert(/pendingConfirmCount/.test(daemon), 'daemon 应维护 pendingConfirmCount');
assert(/readyConfirmedTicks|idleConfirmTicks/.test(daemon), '应有空闲二次确认计数');
ok('daemon 数量化状态与二次确认');

assert(/pageRunningCount|totalTasks/.test(server), 'server state 应暴露任务数量');
assert(/pageRunningCount/.test(inject), '面板 taskCount 应使用数量字段');
ok('server/面板 传递并显示真实数量');

console.log('\n[2] 空闲关机防误判');
// active 判定必须包含数量字段
const activeLine = daemon.split('\n').find(l => l.includes('const active =') && l.includes('engine.running.size'));
assert(activeLine && /pageRunningCount/.test(activeLine) && /pendingConfirmCount/.test(activeLine), 'active 判定应含任务数量与待确认');
ok('active 判定纳入任务数量与待确认');
// 变忙时清空确认计数
assert(/this\.idleSince = null;[\s\S]{0,80}_idleConfirmTicks = 0/.test(daemon), '变忙应重置空闲计时与确认');
ok('变忙重置空闲确认，杜绝漏判关机');
// 默认值
assert(/idleConfirmTicks:\s*6/.test(store), 'store 应有 idleConfirmTicks 默认值');
ok('store 空闲确认默认值');

console.log('\n[3] 明显开关与关机提醒');
assert(inject.includes('pc-idle-enable'), '应有 pc-idle-enable 开关');
assert(inject.includes('dd-power-alert'), '应有倒计时醒目提醒样式');
assert(inject.includes('dd-alert-cancel'), '应有提醒条上的取消按钮');
assert(inject.includes('dd-card-warn'), '应有空闲关机开启的醒目卡片');
assert(inject.includes('home-cancel-power'), '提醒条取消应走已有 cancel 动作');
ok('开关 + 顶部提醒 + 取消按钮 + 醒目卡片');

console.log('\n通过 ' + pass + ' 项 v1.9 针对性回归检查');
