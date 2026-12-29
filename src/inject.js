'use strict';

/**
 * 页面侧注入脚本（通过 CDP Runtime.evaluate 注入豆包页面）。
 *
 * 重要：pageSide 函数体不能引用 Node 侧的任何变量；配置只能从参数 cfg 拿。
 * 源码结构（v1.10.13）：pageSide 函数体在 src/renderer/*.js（按文件名排序无依赖拼接），本模板只保留外壳；
 * 修改分片后运行 node scripts/build-inject.js（或 npm run build:inject）重新生成 src/inject.js，勿直接改生成物。
 * 它是豆Flow在页面里的全部运行时：
 *  1. 右下角机器人按钮（状态徽标）+ 五组导航面板（首页/运行/资产/自动化/系统，保留经典九标签回退）
 *  2. 授权弹窗识别 + 免打扰规则匹配 + 放行黑名单（真正的点击由守护进程 Input.dispatchMouseEvent 完成）
 *  3. 主题接管（六种外观 + 壁纸）
 *  4. 输入框增强：暂存提示词 / 快捷短语
 *  5. 异常中断自动续接候选、会话分叉按钮、会话/对话读取、模型读取与切换
 *  6. 首页状态台 / 审计中心 / DOM 校准中心 / 更新下载校验与暂存（v1.8）
 */

const VERSION = '2.5.2';

function pageSide(cfg) {
  cfg = cfg || {};
  var VERSION = '2.5.2';
  if (window.__DBFLOW__) {
    if (window.__DBFLOW__.version === VERSION) return 'already-injected';
    if (typeof window.__DBFLOW__.teardown === 'function') {
      try { window.__DBFLOW__.teardown(); } catch (e) { /* ignore */ }
      try { delete window.__DBFLOW__; } catch (e2) { window.__DBFLOW__ = null; }
    } else {
      // 旧版（≤v1.7.0）没有 teardown，无法清掉旧闭包里的定时器/监听器：
      // 交给守护进程刷新页面后再注入，避免新旧两套运行时并存。
      return 'need-reload';
    }
  }
  var API_BASE = cfg.apiBase || 'http://127.0.0.1:47832';
  var TOKEN = cfg.token || '';
  var STORE_KEY = 'dbflow_state_v1';
  var SIZE_KEY = 'dbflow_panel_size_v1';
  var CFG_VERSION = 3; // 版本 3 起：任务/项目运行时自动开启增强（待命 → 运行中全开 → 结束还原），也支持手动开启
  var MAX_LOGS = 60;
  var disposed = false;
  var intervals = [];

  /* ============ 免打扰状态（localStorage 持久化） ============
   * 默认「待命」：没有任务/项目运行时不主动放行。
   * - 有任务或项目在运行时（页面出现「停止生成/停止回答」等运行信号，或外挂自动化任务在跑）
   *   且 autoOnRun 开启 → 自动全开总开关 + 5 条规则，结束后还原（autoArmed=true 时才自动还原）。
   * - 用户手动开启 → 一直保持开启，任务结束也不会被关掉。
   * - 老版本配置迁移为新的待命默认值，保留历史放行次数。
   */

  var state = {
    master: false,
    rules: { outsideWrite: false, commands: false, bulkDelete: false, systemTools: false, autoApprove: false },
    autoOnRun: true,   // 有任务/项目在运行时自动开启增强
    running: false,    // 最近一次检测到的任务/项目运行状态（不持久化）
    autoArmed: false,  // 当前的全开是否由「运行中自动开启」触发（结束时要还原）
    userOff: false,    // 用户手动关闭过总开关：本会话内不再自动全开（不持久化）
    prev: null,        // 自动开启前的快照 { master, rules }
    stats: { autoAllowed: 0, lastAutoAt: 0, lastAutoText: '' },
    logs: [],
    block: []          // 放行黑名单：弹窗上下文包含这些关键词时绝不自动允许（单独存 localStorage）
  };
  var logSeq = 0;

  /* ---- 面板外观 / 布局偏好（localStorage，独立于免打扰状态） ---- */
  function loadUiPrefs() {
    var s = null;
    try { s = JSON.parse(localStorage.getItem(UI_KEY) || 'null'); } catch (e) { s = null; }
    if (!s || typeof s !== 'object') return;
    if (s.classic === true) ui.classic = true;
    if (s.appearance === 'system' || s.appearance === 'light' || s.appearance === 'dark') ui.appearance = s.appearance;
    if (s.fontScale === 0 || s.fontScale === 1 || s.fontScale === 2) ui.fontScale = s.fontScale;
    if (s.density === 'compact' || s.density === 'comfortable') ui.density = s.density;
  }
  function saveUiPrefs() {
    try {
      localStorage.setItem(UI_KEY, JSON.stringify({
        classic: !!ui.classic, appearance: ui.appearance, fontScale: ui.fontScale, density: ui.density
      }));
    } catch (e) { /* ignore */ }
  }
  function loadBlock() {
    try {
      var a = JSON.parse(localStorage.getItem(BLOCK_KEY) || '[]');
      if (Array.isArray(a)) {
        state.block = a.filter(function (x) { return typeof x === 'string' && x.trim(); })
          .map(function (x) { return x.trim().slice(0, 40); }).slice(0, MAX_BLOCK);
      }
    } catch (e) { state.block = []; }
  }
  function persistBlock() {
    try { localStorage.setItem(BLOCK_KEY, JSON.stringify(state.block.slice(0, MAX_BLOCK))); } catch (e) { /* ignore */ }
  }

  // 页面出现这些按钮文案即视为「任务/项目运行中」（豆包生成中 / 执行任务 / Agent 运行）
  // 独立停止词（停止/终止/暂停/stop...）或「停止/取消 + 运行类词」才算；
  // 裸「取消」「确定」绝不算（否则普通弹窗的取消按钮会误触发自动放行）。
  var STOP_RUN_RE = /^(停止|终止|暂停|中止|stop|abort|interrupt)(生成|回答|响应|输出|任务|运行|执行|操作|思考|推理|会话|对话)?$/i;
  var STOP_WITH_RUN_RE = /^(取消生成|取消任务|取消运行|取消执行|generating|running)$/i;
  var RUNNING_WORD_RE = /(生成中|回答中|运行中|执行中|思考中|推理中|processing|generating|streaming)/i;

  var DIALOG_HINT = /(授权|权限|允许|访问|同意|确认|是否|运行|执行|工具|命令|写入|读取|删除|继续|本次|始终|危险|风险|批准|准许|信任|需要|申请|请求|调用|使用|敏感|操作|安全|剪贴板|麦克风|摄像头|位置|通知|文件|文件夹|桌面|下载|permission|allow|authorize|confirm|access|clipboard|microphone|camera|location)/i;
  // 强授权语义：只有命中这些词才把弹窗视为「需要放行」，避免把「选择登录方式/是否确定」之类普通确认框误触发
  var AUTH_INTENT_RE = /(授权|权限|允许|访问|同意|批准|准许|写入|读取|删除|执行|运行|调用|使用|敏感|危险|风险|剪贴板|麦克风|摄像头|位置|通知|permission|allow|authorize|grant|access|clipboard|microphone|camera|location)/i;
  // 授权问句：卡片头部的「是否允许…？」。用于确认这个容器确实是一张待确认卡，而不是普通页面文本
  var AUTH_QUESTION_RE = /(是否|请|需要|确认|同意|授权|允许|权限|permission|allow|authorize)[^。！!\n]{0,180}[?？]/i;
  var KEYWORDS = {
    outsideWrite: ['文件', '文件夹', '目录', '磁盘', '写入', '保存', '下载', '桌面', '文档', '读取', '上传', 'file', 'path'],
    commands: ['命令', '终端', '执行', '运行', '脚本', '程序', 'shell', 'bash', 'powershell', 'cmd'],
    bulkDelete: ['删除', '清理', '回收站', '移除', '批量', '清空', 'delete'],
    systemTools: ['系统设置', '系统工具', '管理员', '注册表', '服务', '计划任务', 'wsl', 'sudo', '权限']
  };
  // 越靠前优先级越高；涵盖豆包/WorkBuddy 类工具常见的所有「同意」文案
  var ALLOW_LABELS = [
    '始终允许', '总是允许', '全部允许', '允许全部', '允许一次', '本次允许', '允许本次',
    '仅此一次', '仅允许一次', '允许并继续', '允许并运行', '允许访问', '确认授权', '同意授权',
    '授权并继续', '继续并允许', '批准', '准许', '信任并继续', '允许并访问', '同意并使用',
    '继续使用', '确认继续', '我知道了', '好的', '确定', '允许', '同意', '授权', '确认', '继续', '运行', '执行',
    'ok', 'yes', 'allow', 'allow always', 'allow once', 'continue', 'confirm', 'approve', 'grant', 'run'
  ];
  var ALLOW_PREFIX = /^(允许|同意|授权|确认|继续|运行|执行|批准|准许|始终|总是|信任)/;
  var DENY_RE = /(拒绝|不同意|不允许|取消|暂不|稍后|关闭|禁止|deny|cancel|reject)/;

  var RULE_DEFS = [
    { key: 'outsideWrite', label: '沙箱外写文件免确认', labelEn: 'File read/write auto-allow', desc: '文件读写 / 保存 / 下载类页面授权弹窗自动允许', descEn: 'Auto-allow page dialogs about reading/writing/saving files' },
    { key: 'commands', label: '常用命令免确认', labelEn: 'Command auto-allow', desc: '执行命令 / 运行程序类页面弹窗自动允许', descEn: 'Auto-allow page dialogs about running commands or programs' },
    { key: 'bulkDelete', label: '大批量删除免确认', labelEn: 'Bulk delete auto-allow', desc: '删除 / 清理 / 回收站类页面弹窗自动允许', descEn: 'Auto-allow page dialogs about deleting or cleaning files' },
    { key: 'systemTools', label: '系统级工具放行', labelEn: 'System tools auto-allow', desc: '仅限页面内的系统设置 / 管理员类授权卡片；不处理 Windows UAC 管理员弹窗', descEn: 'Page-level system/admin permission cards only; does NOT handle Windows UAC prompts' },
    { key: 'autoApprove', label: '弹窗自动点「允许」', labelEn: 'Auto-click Allow on page dialogs', desc: '页面内授权弹窗兜底；仅作用于豆包页面 DOM，不处理 Windows UAC 管理员弹窗', descEn: 'Fallback for page permission dialogs only; does NOT handle Windows UAC prompts' }
  ];

  /* ============ 导航 / 审计 / 校准 / 外观（v1.8） ============ */

  var UI_KEY = 'dbflow_ui_v1';
  var BLOCK_KEY = 'dbflow_block_v1';
  var MAX_BLOCK = 50;

  // 五组导航（每组下是叶子标签；首页只有一张状态台）
  var NAV_GROUPS = [
    { key: 'home', zh: '首页', en: 'Home', tabs: ['home'] },
    { key: 'run', zh: '运行', en: 'Run', tabs: ['enhance', 'computer', 'audit'] },
    { key: 'assets', zh: '资产', en: 'Assets', tabs: ['accounts', 'sessions', 'models', 'theme'] },
    { key: 'automation', zh: '自动化', en: 'Automation', tabs: ['automations'] },
    { key: 'system', zh: '系统', en: 'System', tabs: ['settings', 'privacy', 'calibrate', 'about'] }
  ];
  var TAB_LABELS = {
    home: ['首页', 'Home'], enhance: ['授权', 'Auth'], computer: ['电脑', 'Power'], audit: ['审计', 'Audit'],
    accounts: ['账号', 'Accounts'], sessions: ['会话', 'Sessions'], models: ['模型', 'Models'], theme: ['主题', 'Theme'],
    automations: ['自动化', 'Automation'], settings: ['设置', 'Settings'], privacy: ['隐私', 'Privacy'], calibrate: ['校准', 'Calibrate'], about: ['关于', 'About']
  };
  // 经典九标签（v1.7 及之前布局，设置里可一键切回）
  var CLASSIC_TABS = [
    { key: 'enhance', zh: '增强', en: 'Enhance' },
    { key: 'accounts', zh: '账号', en: 'Accounts' },
    { key: 'theme', zh: '主题', en: 'Theme' },
    { key: 'sessions', zh: '会话', en: 'Sessions' },
    { key: 'models', zh: '模型', en: 'Models' },
    { key: 'automations', zh: '自动化', en: 'Automation' },
    { key: 'computer', zh: '电脑', en: 'Computer' },
    { key: 'about', zh: '关于', en: 'About' },
    { key: 'settings', zh: '设置', en: 'Settings' }
  ];
  function groupOf(tab) {
    for (var i = 0; i < NAV_GROUPS.length; i++) if (NAV_GROUPS[i].tabs.indexOf(tab) !== -1) return NAV_GROUPS[i].key;
    return 'home';
  }
  function isValidTab(tab) { return Object.prototype.hasOwnProperty.call(TAB_LABELS, tab); }

  var AUDIT_TYPES = {
    'auto-allow': ['自动放行', 'Auto-allow'],
    'auto-allow-failed': ['放行失败', 'Allow failed'],
    'auto-allow-missed': ['授权漏检', 'Authorization missed'],
    'chat-patrol': ['跨会话巡检', 'Cross-chat patrol'],
    'queue-switch': ['待确认队列切换', 'Queue switch'],
    'queue-switch-deferred': ['待确认队列暂缓', 'Queue switch deferred'],
    'page-resync': ['页面停更自愈', 'Page resync'],
    'auto-continue': ['自动续接', 'Auto-continue'],
    'auto-continue-failed': ['续接失败', 'Continue failed'],
    'auto-resume': ['自动追问继续', 'Auto-resume'],
    'auto-resume-failed': ['追问失败', 'Resume failed'],
    'auto-resume-skipped': ['等待真人现场操作', 'Waiting on-site action'],
    'auto-shutdown-failed': ['关机未生效', 'Power failed'],
    'auto-shutdown-retry': ['强制重试关机', 'Forced retry'],
    'uac-pending': ['UAC 待确认', 'UAC pending'],
    'uac-cleared': ['UAC 已解除', 'UAC cleared'],
    'panic-pause': ['紧急暂停', 'Emergency paused'],
    'panic-resume': ['恢复运行', 'Resumed'],
    'auto-enhance': ['自动增强', 'Auto-enhance'],
    'auto-shutdown-scheduled': ['安排电源动作', 'Power scheduled'],
    'auto-shutdown-idle-confirmed': ['空闲关机已确认', 'Idle power confirmed'],
    'auto-shutdown-cancelled': ['取消自动电源', 'Auto power cancelled'],
    'shutdown-cancelled': ['取消电源倒计时', 'Power cancelled'],
    'shutdown-now': ['立即电源动作', 'Power now'],
    'account-switch': ['切换账号', 'Account switch'],
    'login-mode': ['登录方式', 'Login mode'],
    'session-fork': ['会话分叉', 'Session fork'],
    'doubao-auto-restart': ['豆包自动拉起', 'Doubao relaunched'],
    'doubao-auto-restart-failed': ['豆包拉起失败', 'Doubao relaunch failed'],
    'guard-selftest': ['自愈链路自检', 'Healing self-check'],
    'doubao-adapt': ['豆包升级适配', 'Doubao upgrade adapt'],
    'login-expired': ['登录失效', 'Login expired'],
    'login-restored': ['登录已恢复', 'Login restored'],
    'account-auto-snapshot': ['切号前自动快照', 'Auto snapshot before switch'],
    'update-verified': ['更新包校验通过', 'Update verified'],
    'update-staged': ['更新已暂存', 'Update staged']
  };
  var AUDIT_FILTERS = [
    { type: '', zh: '全部', en: 'All' },
    { type: 'auto-allow', zh: '放行', en: 'Allowed' },
    { type: 'auto-allow-failed', zh: '放行失败', en: 'Allow failed' },
    { type: 'auto-allow-missed', zh: '授权漏检', en: 'Missed' },
    { type: 'chat-patrol', zh: '跨会话巡检', en: 'Chat patrol' },
    { type: 'queue-switch', zh: '队列切换', en: 'Queue switch' },
    { type: 'auto-continue', zh: '续接', en: 'Continue' },
    { type: 'auto-resume', zh: '追问继续', en: 'Resume' },
    { type: 'auto-resume-skipped', zh: '现场待办', en: 'On-site' },
    { type: 'auto-continue-failed', zh: '续接失败', en: 'Continue failed' },
    { type: 'auto-shutdown-failed', zh: '关机未生效', en: 'Power failed' },
    { type: 'doubao-auto-restart', zh: '豆包自愈', en: 'Doubao healed' },
    { type: 'guard-selftest', zh: '自愈自检', en: 'Healing test' },
    { type: 'uac-pending', zh: 'UAC', en: 'UAC' },
    { type: 'login-expired', zh: '登录失效', en: 'Login expired' }
  ];
  function auditTypeLabel(t) {
    var d = AUDIT_TYPES[t];
    return d ? L(d[0], d[1]) : String(t || '');
  }

  /** 选择器登记表：校准中心逐项检查当前页面命中情况；optional=按需出现，缺席不算失败 */
  var SEL_DEFS = [
    { key: 'composer', zh: '输入框', en: 'Composer', sel: '[data-testid="chat_input_input"] [contenteditable="true"], [data-testid="chat_input_input"][contenteditable="true"], textarea, [contenteditable="true"]' },
    { key: 'sendButton', zh: '发送按钮', en: 'Send button', sel: '[data-testid="chat_input_send_button"]' },
    { key: 'modelTrigger', zh: '模型选择入口', en: 'Model trigger', sel: '[data-testid="chat_input_action_model"]' },
    { key: 'modeButton', zh: '模式切换按钮', en: 'Mode button', sel: '[data-testid="chat_input_action_mode"]' },
    { key: 'newChat', zh: '新对话按钮', en: 'New chat', sel: '[data-testid="create_conversation_button"]' },
    { key: 'conversationList', zh: '会话列表', en: 'Conversation list', sel: '[data-testid="conversation-list-v2-item"], [data-conversation-id]' },
    { key: 'transcript', zh: '对话消息', en: 'Transcript', sel: '[data-message-role]' },
    { key: 'modelMenu', zh: '模型下拉菜单', en: 'Model menu', sel: '[role="menu"]', optional: true },
    { key: 'modelOptions', zh: '模型选项', en: 'Model options', sel: '[data-model-name], [role="option"]', optional: true },
    { key: 'runningBreak', zh: '运行中停止按钮', en: 'Running break button', sel: '[data-testid="chat_input_local_break_button"]', optional: true },
    { key: 'interruptBox', zh: '中断续接提示', en: 'Interrupt box', sel: '[data-interrupted], .interrupted, .stream-error', optional: true },
    { key: 'authDialog', zh: '授权弹窗容器', en: 'Permission dialog', sel: '[role="dialog"], [role="alertdialog"]', optional: true }
  ];

  /* ============ 面板运行时状态 ============ */

  var remote = null;
  var remoteError = '';
  var ui = {
    tab: 'home', lang: 'zh', toastTimer: null, busy: false, updateInfo: null,
    classic: false, appearance: 'system', fontScale: 1, density: 'comfortable',
    audit: { items: [], type: '', loading: false, error: '', fetchedAt: 0 },
    privacy: { data: null, loading: false, error: '', fetchedAt: 0, lastExport: null },
    calibrate: null, calibrating: false, calibrateError: '',
    sesSearch: { q: '', tag: '', favOnly: false, active: false, items: [], total: 0, error: '', loading: false },
    lastAllowSeen: 0, fabFlashTimer: null
  };
  var dom = {};

  /* ============ 样式 ============ */

  var CSS_TEXT = [
    ':host{all:initial;--dd-bg:#161b24;--dd-bg2:#1c2230;--dd-bg3:#1a202c;--dd-in:#121720;--dd-line:#2a3240;--dd-line2:#232b39;--dd-hover:#232b39;--dd-track:#39414f;--dd-txt:#e6e9ef;--dd-txt2:#c9d3e3;--dd-mut:#8b95a7;--dd-dim:#7f8b9e;--dd-accent:#ff5a5f;--dd-accent2:#ff8a5b;--dd-ok:#2ecc71;--dd-ok-t:#5fe08f;--dd-ok-bg:rgba(46,204,113,.16);--dd-warn:#ffb27a;--dd-warn-t:#ffbf8a;--dd-warn-bg:rgba(255,178,122,.14);--dd-err:#ff8a8f;--dd-err-t:#ff9a9e;--dd-err-bg:rgba(255,90,95,.15);--dd-info:#4aa8ff;--dd-info-bg:rgba(74,168,255,.08);--dd-focus:#8ab4ff;--dd-shadow:0 16px 44px rgba(0,0,0,.55);--dd-fs:12px;--dd-rowpad:7px;--dd-cardpad:10px;--dd-fab-shadow:0 6px 18px rgba(255,90,95,.45);}',
    ':host(.dd-light){--dd-bg:#ffffff;--dd-bg2:#f4f6f9;--dd-bg3:#eef1f5;--dd-in:#ffffff;--dd-line:#d3dbe6;--dd-line2:#e5eaf1;--dd-hover:#e9eef5;--dd-track:#b9c4d3;--dd-txt:#18202c;--dd-txt2:#2e3846;--dd-mut:#556175;--dd-dim:#647086;--dd-accent:#d9383d;--dd-accent2:#d9662f;--dd-ok:#1c8a4b;--dd-ok-t:#146c39;--dd-ok-bg:rgba(28,138,75,.12);--dd-warn:#9a5b00;--dd-warn-t:#8a5200;--dd-warn-bg:rgba(154,91,0,.12);--dd-err:#c22b30;--dd-err-t:#b02429;--dd-err-bg:rgba(194,43,48,.10);--dd-info:#1a65c9;--dd-info-bg:rgba(26,101,201,.07);--dd-focus:#1a65c9;--dd-shadow:0 16px 44px rgba(15,23,42,.22);--dd-fab-shadow:0 6px 18px rgba(217,56,61,.35);}',
    ':host(.dd-fs-s){--dd-fs:11px;}',
    ':host(.dd-fs-l){--dd-fs:13.5px;}',
    ':host(.dd-density-compact){--dd-rowpad:4px;--dd-cardpad:7px;}',
    '.dd-wrap{display:flex;flex-direction:column;align-items:flex-end;gap:10px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;font-size:var(--dd-fs);line-height:1.5;color:var(--dd-txt);}',
    '.dd-panel{position:relative;box-sizing:border-box;display:none;width:344px;max-height:min(620px,calc(100vh - 120px));background:var(--dd-bg);border:1px solid var(--dd-line);border-radius:14px;box-shadow:var(--dd-shadow);overflow:hidden;text-align:left;flex-direction:column;color:var(--dd-txt);}',
    '.dd-panel.open{display:flex;}',
    '.dd-resize{position:absolute;left:0;top:0;width:18px;height:18px;cursor:nwse-resize;z-index:7;touch-action:none;opacity:.5;background:linear-gradient(135deg,transparent 46%,var(--dd-dim) 46%,var(--dd-dim) 58%,transparent 58%,transparent 66%,var(--dd-dim) 66%,var(--dd-dim) 78%,transparent 78%);border-top-left-radius:12px;}',
    '.dd-panel:hover .dd-resize{opacity:1;}',
    '.dd-edge-l{position:absolute;left:0;top:18px;bottom:18px;width:5px;cursor:ew-resize;z-index:6;touch-action:none;}',
    '.dd-edge-t{position:absolute;left:18px;right:18px;top:0;height:5px;cursor:ns-resize;z-index:6;touch-action:none;}',
    'html.dd-resizing,html.dd-resizing *{user-select:none!important;cursor:inherit!important;}',
    '.dd-head{display:flex;align-items:center;gap:6px;padding:9px 10px;background:var(--dd-bg2);border-bottom:1px solid var(--dd-line);flex:none;}',
    '.dd-title{display:flex;align-items:center;gap:5px;flex:none;}',
    '.dd-name{font-size:1.08em;font-weight:700;color:var(--dd-txt);}',
    '.dd-badge{font-size:.79em;color:var(--dd-err-t);background:var(--dd-err-bg);padding:1px 6px;border-radius:20px;}',
    '.dd-pills{display:flex;align-items:center;gap:4px;flex:1;min-width:0;justify-content:flex-end;overflow:hidden;}',
    '.dd-pill{display:inline-flex;align-items:center;gap:3px;font-size:.79em;padding:1px 5px;border-radius:20px;background:var(--dd-hover);color:var(--dd-mut);white-space:nowrap;line-height:1.5;}',
    '.dd-dot{width:6px;height:6px;border-radius:50%;background:var(--dd-dim);flex:none;}',
    '.dd-pill.ok{background:var(--dd-ok-bg);color:var(--dd-ok-t);} .dd-pill.ok .dd-dot{background:var(--dd-ok);}',
    '.dd-pill.warn{background:var(--dd-warn-bg);color:var(--dd-warn-t);} .dd-pill.warn .dd-dot{background:var(--dd-warn);}',
    '.dd-pill.err{background:var(--dd-err-bg);color:var(--dd-err-t);} .dd-pill.err .dd-dot{background:var(--dd-err);}',
    '.dd-hbtns{display:flex;align-items:center;gap:2px;flex:none;}',
    '.dd-hbtn{border:none;background:transparent;color:var(--dd-mut);font-size:.95em;cursor:pointer;padding:2px 5px;border-radius:6px;line-height:1.4;font-family:inherit;}',
    '.dd-hbtn:hover{background:var(--dd-hover);color:var(--dd-txt);}',
    '.dd-hbtn:focus-visible,.dd-btn:focus-visible,.dd-tab:focus-visible,.dd-subtab:focus-visible,.dd-chip:focus-visible,.dd-fab:focus-visible,.dd-inp:focus-visible,.dd-alert-cancel:focus-visible,.dd-resize:focus-visible,.dd-login-card button:focus-visible,.dd-login-card input:focus-visible,.dd-sw:focus-within .dd-track{outline:2px solid var(--dd-focus);outline-offset:2px;}',
    '.dd-alert{display:none;align-items:center;gap:6px;padding:6px 10px;font-size:.86em;line-height:1.45;border-bottom:1px solid var(--dd-line);flex:none;}',
    '.dd-alert.show{display:flex;}',
    '.dd-alert.warn{background:var(--dd-warn-bg);color:var(--dd-warn-t);}',
    '.dd-alert.err{background:var(--dd-err-bg);color:var(--dd-err-t);}',
    '.dd-alert-txt{flex:1;min-width:0;}',
    '.dd-power-alert{font-weight:600;box-shadow:inset 0 0 0 1px var(--dd-err-t);}',
    '.dd-alert-pulse{color:var(--dd-err-t);animation:ddPowerPulse 1s ease-in-out infinite;}',
    '@keyframes ddPowerPulse{0%,100%{opacity:1;}50%{opacity:.35;}}',
    '.dd-alert-cancel{border:1px solid currentColor;background:transparent;color:inherit;border-radius:6px;padding:2px 8px;cursor:pointer;font-size:.9em;font-weight:600;white-space:nowrap;}',
    '.dd-alert-cancel:hover{background:var(--dd-err-t);color:var(--dd-err-bg);}',
    '.dd-tabs{display:flex;gap:2px;padding:5px 8px;background:var(--dd-bg3);border-bottom:1px solid var(--dd-line);overflow-x:auto;flex:none;scrollbar-width:none;}',
    '.dd-tabs::-webkit-scrollbar{display:none;}',
    '.dd-tab{border:none;background:transparent;color:var(--dd-mut);font-size:.96em;padding:4px 8px;border-radius:8px;cursor:pointer;white-space:nowrap;font-family:inherit;}',
    '.dd-tab:hover{color:var(--dd-txt);background:var(--dd-hover);}',
    '.dd-tab.on{color:var(--dd-accent-fg,#fff);background:linear-gradient(135deg,var(--dd-accent),var(--dd-accent2));font-weight:600;}',
    '.dd-subtabs{display:none;gap:4px;padding:5px 10px;background:var(--dd-bg);border-bottom:1px solid var(--dd-line2);flex-wrap:wrap;flex:none;}',
    '.dd-subtabs.show{display:flex;}',
    '.dd-subtab{border:1px solid var(--dd-line);background:var(--dd-in);color:var(--dd-txt2);font-size:.88em;padding:2px 9px;border-radius:12px;cursor:pointer;font-family:inherit;white-space:nowrap;}',
    '.dd-subtab:hover{border-color:var(--dd-mut);}',
    '.dd-subtab.on{background:var(--dd-accent);border-color:transparent;color:var(--dd-accent-fg,#fff);font-weight:600;}',
    '.dd-body{padding:var(--dd-cardpad);overflow-y:auto;overflow-x:hidden;flex:1;min-height:160px;}',
    '.dd-card{margin:0 0 10px;padding:var(--dd-cardpad);background:var(--dd-bg2);border:1px solid var(--dd-line);border-radius:10px;}',
    '.dd-card-warn{border-color:var(--dd-warn-t);background:var(--dd-warn-bg);}',
    '.dd-tag-warn{display:inline-block;font-size:.82em;font-weight:600;color:var(--dd-warn-t);border:1px solid var(--dd-warn-t);border-radius:5px;padding:0 6px;margin-left:4px;}',
    '.dd-tag-off{display:inline-block;font-size:.82em;font-weight:600;color:var(--dd-dim);border:1px solid var(--dd-line);border-radius:5px;padding:0 6px;margin-left:4px;}',
    '.dd-master{display:flex;align-items:center;justify-content:space-between;gap:10px;background:linear-gradient(135deg,rgba(255,90,95,.16),rgba(74,168,255,.06));border-color:rgba(255,90,95,.3);}',
    '.dd-row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:var(--dd-rowpad) 0;border-bottom:1px solid var(--dd-line2);}',
    '.dd-row:last-child{border-bottom:none;}',
    '.dd-col{min-width:0;flex:1;}',
    '.dd-label{font-size:1em;font-weight:600;color:var(--dd-txt);}',
    '.dd-desc{font-size:.875em;color:var(--dd-mut);margin-top:2px;word-break:break-word;}',
    '.dd-sw{position:relative;width:36px;height:21px;flex:none;display:inline-block;cursor:pointer;}',
    '.dd-sw input{position:absolute;inset:0;opacity:0;margin:0;cursor:pointer;z-index:2;}',
    '.dd-track{position:absolute;inset:0;background:var(--dd-track);border-radius:20px;transition:.2s;}',
    '.dd-track::after{content:"";position:absolute;width:15px;height:15px;left:3px;top:3px;border-radius:50%;background:#fff;transition:.2s;}',
    '.dd-sw input:checked+.dd-track{background:linear-gradient(135deg,#1f9e55,#187a42);}',
    '.dd-sw input:checked+.dd-track::after{transform:translateX(15px);}',
    '.dd-btnrow{display:flex;gap:8px;margin:8px 0 0;flex-wrap:wrap;}',
    '.dd-btn{border:1px solid var(--dd-line);background:var(--dd-bg2);color:var(--dd-txt);border-radius:8px;padding:7px 9px;font-size:.96em;cursor:pointer;font-family:inherit;}',
    '.dd-btn:hover{border-color:var(--dd-mut);background:var(--dd-hover);}',
    '.dd-btn:disabled{opacity:.45;cursor:not-allowed;}',
    '.dd-btnrow .dd-btn{flex:1;}',
    '.dd-primary{background:linear-gradient(135deg,var(--dd-accent),var(--dd-accent2));border-color:transparent;color:var(--dd-accent-fg,#fff);}',
    '.dd-danger{color:var(--dd-err-t);border-color:var(--dd-err-bg);}',
    '.dd-sm{flex:none;padding:3px 8px;font-size:.875em;border-radius:6px;}',
    '.dd-stats{font-size:.92em;color:var(--dd-mut);margin:2px 0 6px;}',
    '.dd-logs{max-height:120px;overflow:auto;font-size:.875em;margin-top:4px;}',
    '.dd-litem{display:flex;gap:6px;padding:1px 0;}',
    '.dd-time{color:var(--dd-dim);flex:none;font-family:ui-monospace,Menlo,Consolas,monospace;}',
    '.dd-msg{color:var(--dd-txt2);word-break:break-all;}',
    '.dd-litem.dd-auto .dd-msg{color:var(--dd-ok-t);}',
    '.dd-litem.dd-info .dd-msg{color:var(--dd-mut);}',
    '.dd-empty{color:var(--dd-dim);font-size:.92em;padding:4px 0;}',
    '.dd-fab{position:relative;width:46px;height:46px;border-radius:50%;border:none;cursor:grab;touch-action:none;user-select:none;-webkit-user-select:none;background:linear-gradient(135deg,var(--dd-accent),var(--dd-accent2));box-shadow:var(--dd-fab-shadow);display:flex;align-items:center;justify-content:center;padding:0;transition:background .2s,box-shadow .2s;}',
    '.dd-wrap.dd-fab-dragging .dd-fab{cursor:grabbing;transition:none;}',
    '.dd-fab-dot{position:absolute;right:1px;bottom:1px;width:10px;height:10px;border-radius:50%;background:var(--dd-dim);border:2px solid var(--dd-bg);box-sizing:border-box;}',
    '.dd-fab-badge{display:none;position:absolute;right:-3px;top:-3px;min-width:16px;height:16px;line-height:16px;border-radius:9px;background:var(--dd-warn);color:#2a1a00;font-size:10px;font-weight:800;text-align:center;padding:0 3px;box-sizing:border-box;}',
    '.dd-fab-n{display:none;position:absolute;left:-3px;top:-3px;min-width:16px;height:16px;line-height:16px;border-radius:9px;background:var(--dd-accent);color:var(--dd-accent-fg,#fff);font-size:10px;font-weight:800;text-align:center;padding:0 3px;box-sizing:border-box;}',
    '.dd-fab.has-notice .dd-fab-n{display:block;}',
    '.dd-fab.run .dd-fab-dot{background:var(--dd-ok);animation:ddPulse 1.4s ease-out infinite;}',
    '.dd-fab.warn .dd-fab-dot{background:var(--dd-warn);}',
    '.dd-fab.warn .dd-fab-badge{display:block;}',
    '.dd-fab.offline .dd-fab-dot{background:var(--dd-err);}',
    '.dd-fab.offline{background:linear-gradient(135deg,#7a8798,#5c6779);}',
    '.dd-fab.allow{animation:ddFlash .9s ease-out 1;}',
    '@keyframes ddPulse{0%{box-shadow:0 0 0 0 rgba(46,204,113,.55);}100%{box-shadow:0 0 0 8px rgba(46,204,113,0);}}',
    '@keyframes ddFlash{0%{box-shadow:0 0 0 0 rgba(46,204,113,.65),var(--dd-fab-shadow);}100%{box-shadow:0 0 0 14px rgba(46,204,113,0),var(--dd-fab-shadow);}}',
    '.dd-wrap.dd-active .dd-fab{box-shadow:0 0 0 3px var(--dd-ok-bg),var(--dd-fab-shadow);}',
    '.dd-toast-stack{position:absolute;right:10px;top:44px;z-index:9;display:flex;flex-direction:column;align-items:flex-end;gap:6px;max-width:min(260px,calc(100% - 20px));pointer-events:none;}',
    '.dd-toast{background:var(--dd-bg3);border:1px solid var(--dd-line);color:var(--dd-txt);font-size:.92em;padding:6px 10px;border-radius:8px;line-height:1.45;word-break:break-word;box-shadow:var(--dd-shadow);pointer-events:auto;animation:ddToastIn .18s ease-out;}',
    '@keyframes ddToastIn{from{opacity:0;transform:translateY(-4px);}to{opacity:1;transform:none;}}',
    '@media (prefers-reduced-motion:reduce){.dd-toast,.dd-fab.allow,.dd-alert-pulse,.dd-fab.run .dd-fab-dot{animation:none!important;}.dd-track,.dd-track::after,.dd-fab,.dd-toast{transition:none!important;}}',
    '.dd-sec{font-size:.92em;color:var(--dd-mut);margin:10px 0 6px;font-weight:600;letter-spacing:.3px;}',
    '.dd-sec:first-child{margin-top:0;}',
    '.dd-inp{width:100%;box-sizing:border-box;background:var(--dd-in);border:1px solid var(--dd-line);color:var(--dd-txt);border-radius:7px;padding:6px 8px;font-size:.96em;font-family:inherit;outline:none;margin-top:5px;}',
    '.dd-inp:focus{border-color:var(--dd-accent2);}',
    '.dd-item{display:flex;align-items:center;gap:8px;padding:7px 8px;background:var(--dd-in);border:1px solid var(--dd-line2);border-radius:8px;margin-bottom:6px;}',
    '.dd-item .dd-col{min-width:0;}',
    '.dd-item-title{font-size:.96em;font-weight:600;color:var(--dd-txt);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
    '.dd-item-sub{font-size:.83em;color:var(--dd-mut);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
    '.dd-tag{display:inline-block;font-size:.79em;padding:0 5px;border-radius:4px;background:var(--dd-hover);color:var(--dd-mut);margin-left:4px;font-weight:400;}',
    '.dd-tag.on{background:var(--dd-ok-bg);color:var(--dd-ok-t);}',
    '.dd-tag.warn{background:var(--dd-err-bg);color:var(--dd-err-t);}',
    '.dd-tag.hit{background:var(--dd-ok-bg);color:var(--dd-ok-t);}',
    '.dd-tag.miss{background:var(--dd-err-bg);color:var(--dd-err-t);}',
    '.dd-tag.idle{background:var(--dd-hover);color:var(--dd-mut);}',
    '.dd-item-acts{display:flex;gap:4px;flex:none;flex-wrap:wrap;}',
    '.dd-chips{display:flex;flex-wrap:wrap;gap:6px;}',
    '.dd-chip{border:1px solid var(--dd-line);background:var(--dd-in);color:var(--dd-txt2);border-radius:16px;padding:4px 10px;font-size:.92em;cursor:pointer;font-family:inherit;}',
    '.dd-chip.on{background:linear-gradient(135deg,var(--dd-accent),var(--dd-accent2));color:var(--dd-accent-fg,#fff);border-color:transparent;}',
    '.dd-inline{display:flex;gap:6px;align-items:center;margin-top:6px;}',
    '.dd-inline .dd-btn{flex:none;}',
    '.dd-note{font-size:.875em;color:var(--dd-mut);background:var(--dd-info-bg);border:1px solid rgba(74,168,255,.15);border-radius:8px;padding:6px 8px;margin:6px 0;}',
    '.dd-pre{font-size:.83em;color:var(--dd-mut);background:var(--dd-in);border:1px solid var(--dd-line2);border-radius:6px;padding:5px 7px;margin-top:5px;white-space:pre-wrap;word-break:break-all;max-height:90px;overflow:auto;}',
    '.dd-err{font-size:.875em;color:var(--dd-err-t);margin-bottom:6px;}',
    '.dd-update{margin-top:10px;padding:9px 11px;border-radius:9px;border:1px solid var(--dd-line);}',
    '.dd-update-t{font-size:.96em;font-weight:600;color:var(--dd-txt);}',
    '.dd-update-d{font-size:.875em;color:var(--dd-mut);margin-top:3px;line-height:1.5;word-break:break-word;}',
    '.dd-has-update{border-color:rgba(255,90,95,.4);background:linear-gradient(135deg,rgba(255,90,95,.12),rgba(74,168,255,.05));}',
    '.dd-has-update .dd-update-t{color:var(--dd-err-t);}',
    '.dd-no-update{border-color:rgba(46,204,113,.3);background:var(--dd-ok-bg);}',
    '.dd-no-update .dd-update-t{color:var(--dd-ok-t);}',
    '.dd-update-fail{border-color:var(--dd-line);background:var(--dd-hover);}',
    '.dd-update-fail .dd-update-t{color:var(--dd-mut);}',
    '.dd-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:10px;}',
    '.dd-scard{box-sizing:border-box;min-width:0;padding:8px 9px;background:var(--dd-bg2);border:1px solid var(--dd-line);border-radius:10px;}',
    '.dd-scard-t{font-size:.82em;color:var(--dd-mut);}',
    '.dd-scard-v{font-size:1.12em;font-weight:700;margin-top:3px;line-height:1.35;word-break:break-word;color:var(--dd-txt);}',
    '.dd-scard-d{font-size:.8em;color:var(--dd-mut);margin-top:2px;line-height:1.45;word-break:break-word;}',
    '.dd-scard-v.ok{color:var(--dd-ok-t);} .dd-scard-v.warn{color:var(--dd-warn-t);} .dd-scard-v.err{color:var(--dd-err-t);} .dd-scard-v.muted{color:var(--dd-mut);}',
    '.dd-event{display:flex;gap:6px;font-size:.82em;padding:2px 0;min-width:0;}',
    '.dd-event-t{color:var(--dd-dim);flex:none;font-family:ui-monospace,Menlo,Consolas,monospace;}',
    '.dd-event-x{color:var(--dd-txt2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;}',
    '.dd-audit-item{padding:6px 0;border-bottom:1px solid var(--dd-line2);font-size:.86em;}',
    '.dd-audit-item:last-child{border-bottom:none;}',
    '.dd-audit-top{display:flex;gap:6px;align-items:center;flex-wrap:wrap;}',
    '.dd-audit-type{font-weight:600;color:var(--dd-txt);}',
    '.dd-audit-text{color:var(--dd-txt2);margin-top:2px;word-break:break-word;}',
    '.dd-audit-meta{color:var(--dd-mut);font-size:.9em;margin-top:1px;word-break:break-all;}',
    '.dd-cal-item{display:flex;align-items:flex-start;gap:6px;padding:5px 0;border-bottom:1px solid var(--dd-line2);font-size:.88em;}',
    '.dd-cal-item:last-child{border-bottom:none;}',
    '.dd-cal-item .dd-col{min-width:0;flex:1;}',
    '.dd-cal-k{font-weight:600;color:var(--dd-txt);}',
    '.dd-cal-s{font-size:.86em;color:var(--dd-mut);word-break:break-all;margin-top:1px;}'
  ].join('\n');

  var PAGE_STYLE = [
    'html.dd-theme #dbflow-wallpaper{position:fixed;inset:0;width:100vw;height:100vh;object-fit:cover;z-index:0;pointer-events:none;display:block;}',
    '.dd-fork-btn{margin-left:6px;font-size:10px;padding:1px 7px;border-radius:5px;border:1px solid #3c4759;background:#1c2230;color:#9fb0c8;cursor:pointer;}',
    '.dd-fork-btn:hover{color:#fff;border-color:#ff8a5b;}'
  ].join('\n');

  /* ============ 持久化 ============ */

  function load() {
    var s = null;
    try { s = JSON.parse(localStorage.getItem(STORE_KEY) || 'null'); } catch (e) { s = null; }
    // 首次运行：把默认的全自动配置落盘
    if (!s || typeof s !== 'object') { persist(); return; }
    // 老版本配置（无版本号）或版本升级：迁移为「待命 + 运行中自动开启」，保留历史放行次数
    if (s.cfgVersion !== CFG_VERSION) {
      if (typeof s.autoAllowed === 'number') state.stats.autoAllowed = s.autoAllowed;
      state.master = false;
      Object.keys(state.rules).forEach(function (k) { state.rules[k] = false; });
      state.autoOnRun = true;
      state.autoArmed = false;
      state.prev = null;
      persist();
      return;
    }
    // 恢复配置（含自动开启状态；若上次停在自动开启状态，重新加载后由下一轮 tick 决定继续或还原）
    if (typeof s.master === 'boolean') state.master = s.master;
    if (s.rules) Object.keys(state.rules).forEach(function (k) {
      if (typeof s.rules[k] === 'boolean') state.rules[k] = s.rules[k];
    });
    if (typeof s.autoOnRun === 'boolean') state.autoOnRun = s.autoOnRun;
    if (typeof s.autoArmed === 'boolean') state.autoArmed = s.autoArmed;
    if (s.prev && typeof s.prev === 'object') {
      state.prev = { master: !!s.prev.master, rules: {} };
      Object.keys(state.rules).forEach(function (k) { state.prev.rules[k] = !!(s.prev.rules && s.prev.rules[k]); });
    }
    if (typeof s.autoAllowed === 'number') state.stats.autoAllowed = s.autoAllowed;
  }

  function persist() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({
        cfgVersion: CFG_VERSION, master: state.master, rules: state.rules,
        autoOnRun: state.autoOnRun, autoArmed: state.autoArmed, prev: state.prev,
        autoAllowed: state.stats.autoAllowed
      }));
    } catch (e) { /* ignore */ }
  }

  /* ============ 面板尺寸持久化 ============ */

  function loadPanelSize() {
    try {
      var s = JSON.parse(localStorage.getItem(SIZE_KEY) || 'null');
      if (s && typeof s.w === 'number' && typeof s.h === 'number') return s;
    } catch (e) { /* ignore */ }
    return null;
  }
  function savePanelSize(w, h) {
    try { localStorage.setItem(SIZE_KEY, JSON.stringify({ w: Math.round(w), h: Math.round(h) })); } catch (e) { /* ignore */ }
  }
  function applyPanelSize(w, h) {
    if (!dom.panel) return;
    // 限制在合理范围：宽 300~min(720, 视口-36)，高 260~视口-100
    var maxW = Math.max(300, Math.min(860, (window.innerWidth || 1200) - 36));
    var maxH = Math.max(260, (window.innerHeight || 800) - 100);
    var nw = Math.max(300, Math.min(maxW, w));
    var nh = Math.max(260, Math.min(maxH, h));
    dom.panel.style.width = nw + 'px';
    dom.panel.style.height = nh + 'px';
    dom.panel.style.maxHeight = 'none';
    try { if (typeof placePanel === 'function') placePanel(); } catch (e) { /* ignore */ }
  }

  /* ============ 工具 ============ */

  function mk(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function pad2(n) { return n < 10 ? '0' + n : '' + n; }
  function fmtTime(ts) {
    var d = new Date(ts);
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  }
  function fmtDate(ts) {
    var d = new Date(ts);
    return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function addLog(kind, msg) {
    state.logs.push({ id: ++logSeq, t: Date.now(), kind: kind || 'info', msg: String(msg) });
    if (state.logs.length > MAX_LOGS) state.logs.shift();
    if (dom.logsEl) renderLocalLogs();
  }

  /** v2.3.0：右上可叠加 toast（最多 3 条，2.6s 自动移除，aria-live 播报） */
  function toast(msg) {
    if (!dom.toastStack) return;
    var item = mk('div', 'dd-toast', String(msg == null ? '' : msg));
    dom.toastStack.appendChild(item);
    var items = dom.toastStack.children;
    while (items.length > 3) dom.toastStack.removeChild(items[0]);
    setTimeout(function () {
      try { if (item.parentNode === dom.toastStack) dom.toastStack.removeChild(item); } catch (e) { /* ignore */ }
    }, 2600);
  }

  /** v2.3.0：为动态渲染的控件补齐 ARIA 语义（名称随当前语言自动同步） */
  function a11yAnnotate(root) {
    if (!root || !root.querySelectorAll) return;
    var sws = root.querySelectorAll('.dd-sw input[type="checkbox"]');
    for (var i = 0; i < sws.length; i++) {
      var inp = sws[i];
      inp.setAttribute('role', 'switch');
      inp.setAttribute('aria-checked', inp.checked ? 'true' : 'false');
      var row = inp.closest ? (inp.closest('.dd-row') || inp.closest('.dd-card')) : null;
      var lb = row && row.querySelector('.dd-label');
      if (lb && (lb.textContent || '').trim()) inp.setAttribute('aria-label', (lb.textContent || '').trim());
    }
    var btns = root.querySelectorAll('button');
    for (var j = 0; j < btns.length; j++) {
      var b = btns[j];
      if (!b.getAttribute('aria-label')) {
        var t = b.getAttribute('title') || (b.textContent || '').trim() || b.getAttribute('data-act') || '';
        if (t) b.setAttribute('aria-label', t);
      }
      if (b.classList.contains('dd-chip') && b.hasAttribute('data-act')) {
        b.setAttribute('aria-pressed', b.classList.contains('on') ? 'true' : 'false');
      }
    }
    var fields = root.querySelectorAll('input:not([type="checkbox"]):not([type="radio"]), select, textarea');
    for (var k = 0; k < fields.length; k++) {
      var f = fields[k];
      if (f.getAttribute('aria-label') || f.getAttribute('aria-labelledby')) continue;
      var par = f.closest ? (f.closest('.dd-row') || f.closest('.dd-card') || f.closest('label')) : null;
      var fl = par && par.querySelector('.dd-label');
      var fn = fl ? (fl.textContent || '').trim().replace(/[:：]\s*$/, '') : (f.getAttribute('placeholder') || f.getAttribute('id') || '');
      if (fn) f.setAttribute('aria-label', fn);
    }
  }

  /* ============ 本地 API 客户端 ============ */

  function api(method, path, body) {
    var opts = { method: method, headers: { 'X-DD-Token': TOKEN } };
    if (body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    return fetch(API_BASE + path, opts).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
        return data;
      });
    });
  }

  function loadRemote(silent) {
    return api('GET', '/api/state').then(function (data) {
      remote = data;
      remoteError = '';
      var prevLang = ui.lang;
      if (data.config && data.config.lang) ui.lang = data.config.lang;
      var langChanged = prevLang !== ui.lang;
      var aa = (data.usage && Number(data.usage.autoAllows)) || 0;
      if (ui.lastAllowSeen && aa > ui.lastAllowSeen) flashFab();
      ui.lastAllowSeen = aa;
      try { renderHead(); } catch (e) { /* ignore */ }
      if (!silent || langChanged) {
        try { renderTabs(); } catch (e2) { /* ignore */ }
        if (langChanged && typeof renderActive === 'function') {
          try { renderActive(); } catch (e3) { /* ignore */ }
        }
      }
      return data;
    }).catch(function (e) {
      remoteError = e.message || String(e);
      try { renderHead(); renderFab(); } catch (e2) { /* ignore */ }
      throw e;
    });
  }

  /* ============ 页面侧 DOM 工具 ============ */

  function isVisible(e) {
    if (!e || !e.isConnected) return false;
    var r = e.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    var s = getComputedStyle(e);
    if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0') return false;
    return true;
  }
  function labelOf(e) { return (e.innerText || e.textContent || '').replace(/\s+/g, ''); }

  // 真实豆包（v2.40.x）输入框：div[data-testid="chat_input_input"] 内的 tiptap ProseMirror contenteditable
  var COMPOSER_SELECTORS = [
    '[data-testid="chat_input_input"] [contenteditable="true"]',
    '[data-testid="chat_input_input"][contenteditable="true"]',
    'textarea', '[contenteditable="true"]', 'input[type="text"]'
  ];
  function findComposer() {
    for (var i = 0; i < COMPOSER_SELECTORS.length; i++) {
      var list = document.querySelectorAll(COMPOSER_SELECTORS[i]);
      for (var j = 0; j < list.length; j++) {
        if (list[j].closest('#dbflow-host')) continue;
        if (isVisible(list[j])) return list[j];
      }
    }
    return null;
  }

  function getComposerText() {
    var c = findComposer();
    if (!c) return '';
    return c.tagName === 'TEXTAREA' || c.tagName === 'INPUT' ? c.value : (c.innerText || '');
  }

  function setComposerText(text) {
    var c = findComposer();
    if (!c) return false;
    text = String(text == null ? '' : text);
    if (c.tagName === 'TEXTAREA' || c.tagName === 'INPUT') {
      var proto = c.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      var desc = Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc && desc.set) desc.set.call(c, text); else c.value = text;
      c.dispatchEvent(new Event('input', { bubbles: true }));
      c.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      c.focus();
      try {
        var range = document.createRange();
        range.selectNodeContents(c);
        var sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        if (!document.execCommand('insertText', false, text)) c.textContent = text;
      } catch (e) { c.textContent = text; }
      c.dispatchEvent(new Event('input', { bubbles: true }));
    }
    return true;
  }

  function clearComposer() {
    var c = findComposer();
    if (!c) return false;
    if (c.tagName === 'TEXTAREA' || c.tagName === 'INPUT') {
      var proto = c.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      var desc = Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc && desc.set) desc.set.call(c, ''); else c.value = '';
      c.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
      c.textContent = '';
      c.dispatchEvent(new Event('input', { bubbles: true }));
    }
    return true;
  }

  /**
   * 真实豆包（v2.40.x）发送按钮：[data-testid="chat_input_send_button"]（aria-label=发送）。
   * 输入框为空时按钮尺寸 0×0 且 disabled；输入文字后才变成 36×36 可点击。
   */
  function findSendButton() {
    var real = document.querySelector('[data-testid="chat_input_send_button"]');
    if (real && !real.closest('#dbflow-host') && isVisible(real) &&
        !real.disabled && real.getAttribute('aria-disabled') !== 'true') return real;
    var btns = document.querySelectorAll('button, [role="button"]');
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      if (b.closest('#dbflow-host')) continue;
      if (b.disabled || b.getAttribute('aria-disabled') === 'true') continue;
      if (!isVisible(b)) continue;
      var t = labelOf(b);
      if (/^(发送|send)$/i.test(t) || /^(发送|send)$/i.test(b.getAttribute('aria-label') || '')) return b;
    }
    return null;
  }

  function pressEnterToSend(c) {
    try {
      c.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
      c.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
    } catch (e) { /* ignore */ }
  }

  function sendMessage(text) {
    if (!setComposerText(text)) return { ok: false, error: '找不到输入框' };
    var btn = findSendButton();
    if (btn) { btn.click(); return { ok: true, via: 'button' }; }
    var c = findComposer();
    // 真实豆包：ProseMirror 收到文字后 React 才异步渲染出发送按钮（[data-testid="chat_input"] 存在即走等待逻辑）
    if (document.querySelector('[data-testid="chat_input"], [data-testid="chat_input_send_button"]')) {
      return new Promise(function (resolve) {
        var tries = 0;
        var timer = setInterval(function () {
          tries++;
          var b = findSendButton();
          if (b) {
            clearInterval(timer);
            b.click();
            resolve({ ok: true, via: 'button', waitedMs: tries * 80 });
            return;
          }
          if (tries >= 15) {
            clearInterval(timer);
            var cc = findComposer();
            if (cc) { pressEnterToSend(cc); resolve({ ok: true, via: 'enter' }); }
            else resolve({ ok: false, error: '找不到发送按钮' });
          }
        }, 80);
      });
    }
    if (c) {
      pressEnterToSend(c);
      return { ok: true, via: 'enter' };
    }
    return { ok: false, error: '找不到发送按钮' };
  }

  /** 真实豆包会话列表项（v2.40.x）：[data-testid="conversation-list-v2-item"][data-conversation-id]，
   *  标题有多个可见/隐藏重复 span（内层真实标题 + aria-hidden 的滚动副本），innerText 首行即干净标题。 */
  function conversationTitleOf(n) {
    var firstLine = '';
    try {
      firstLine = String(n.innerText || '').split('\n').map(function (x) { return x.trim(); }).filter(Boolean)[0] || '';
    } catch (e) { /* ignore */ }
    firstLine = firstLine.replace(/\s*(待确认|运行中|已完成|生成中|进行中)\s*$/, '').trim();
    if (firstLine) return firstLine;
    // 兜底：取可见的、aria-hidden 不为 true 的叶子 span 文本
    var spans = n.querySelectorAll('span');
    var best = '';
    for (var i = 0; i < spans.length; i++) {
      var s = spans[i];
      if (s.children.length) continue;
      if (s.getAttribute('aria-hidden') === 'true') continue;
      if (!isVisible(s)) continue;
      var t = (s.textContent || '').trim();
      if (t && !best) best = t;
    }
    return best.replace(/\s*(待确认|运行中|已完成|生成中|进行中)\s*$/, '').trim();
  }

  function listConversations() {
    var out = [];
    var seen = {};
    var nodes = document.querySelectorAll('[data-testid="conversation-list-v2-item"], [data-conversation-id], [data-conv-id], .conversation-item, nav [role="listitem"]');
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (n.closest('#dbflow-host')) continue;
      var id = n.getAttribute('data-conv-id') || n.getAttribute('data-conversation-id') || n.getAttribute('data-id') || '';
      if (!id) {
        var a = n.querySelector && n.querySelector('a[id^="conversation_"]');
        if (a) id = a.id.replace(/^conversation_/, '');
      }
      var realItem = n.getAttribute('data-testid') === 'conversation-list-v2-item' || n.hasAttribute('data-conversation-id');
      var title = realItem ? conversationTitleOf(n) : (n.getAttribute('data-conv-title') || n.textContent || '').trim().replace(/\s+/g, ' ');
      if (!title) continue;
      if (!id) id = 'conv-' + title.slice(0, 12);
      if (seen[id]) continue;
      seen[id] = 1;
      out.push({ id: id, title: title.slice(0, 80) });
    }
    return out;
  }

  function getTranscript() {
    var out = [];
    var nodes = document.querySelectorAll('[data-message-role], .message-item');
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (n.closest('#dbflow-host')) continue;
      var role = n.getAttribute('data-message-role') || (n.classList.contains('assistant') ? 'assistant' : 'user');
      var text = (n.innerText || n.textContent || '').trim();
      if (text) out.push({ role: role, text: text.slice(0, 4000) });
    }
    return out;
  }

  /* ---------- 模型选择：兼容模拟页（[data-model-trigger]）与真实豆包 v2.40.x（Radix 下拉） ---------- */

  function normModel(s) { return String(s || '').replace(/[\s·•]+/g, '').toLowerCase(); }

  /** 合成完整鼠标指针序列（真实豆包 Radix 下拉只响应 pointerdown，单靠 el.click() 打不开） */
  function realPointerClick(el) {
    var r = el.getBoundingClientRect();
    var base = {
      bubbles: true, cancelable: true, view: window,
      clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
      button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse', isPrimary: true
    };
    try { el.dispatchEvent(new PointerEvent('pointerdown', base)); } catch (e) { /* ignore */ }
    el.dispatchEvent(new MouseEvent('mousedown', base));
    try { el.dispatchEvent(new PointerEvent('pointerup', base)); } catch (e) { /* ignore */ }
    el.dispatchEvent(new MouseEvent('mouseup', base));
    el.dispatchEvent(new MouseEvent('click', base));
  }

  /** 展开中的模型菜单项（真实豆包：role=menu 内 role=menuitem[data-slot=dropdown-menu-item]，排除子菜单入口） */
  function visibleModelMenuItems() {
    var menus = document.querySelectorAll('[role="menu"]');
    var out = [];
    for (var i = 0; i < menus.length; i++) {
      var m = menus[i];
      if (m.closest('#dbflow-host')) continue;
      if (!isVisible(m)) continue;
      var items = m.querySelectorAll('[role="menuitem"], [role="option"]');
      for (var j = 0; j < items.length; j++) {
        var it = items[j];
        if (it.getAttribute('data-slot') === 'dropdown-menu-sub-trigger') continue;
        if (it.getAttribute('aria-haspopup') === 'menu') continue; // 「推理强度 自动」等二级入口不是模型
        if (isVisible(it)) out.push(it);
      }
    }
    return out;
  }

  /** 模型项显示名：真实豆包把名字放在 div.w-max.whitespace-nowrap，右侧是「限时优惠 0.05x / 更新」徽标 */
  function modelMenuItemName(it) {
    if (!it || it.nodeType !== 1) return '';
    var el = it.querySelector && it.querySelector('.w-max.whitespace-nowrap');
    if (el && (el.textContent || '').trim()) return el.textContent.trim();
    var named = it.getAttribute('data-model-name') || it.getAttribute('data-model');
    if (named) return named;
    var t = (it.innerText || it.textContent || '').replace(/\s+/g, ' ').trim();
    return t.replace(/\s+[\d.]+\s*x\s*$/i, '').replace(/\s+\d{2,4}\s*更新\s*$/i, '').replace(/\s*(限时优惠|更新)\s*$/, '').trim();
  }

  function readModelMenuNames() {
    var items = visibleModelMenuItems();
    var out = [];
    for (var i = 0; i < items.length; i++) {
      var n = modelMenuItemName(items[i]);
      if (n && out.indexOf(n) === -1) out.push(n);
    }
    return out;
  }

  function closeRealMenu() {
    try {
      var items = visibleModelMenuItems();
      var ev = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true });
      if (items[0]) items[0].dispatchEvent(ev);
      document.dispatchEvent(ev);
    } catch (e) { /* ignore */ }
    try {
      var bd = document.body || document.documentElement;
      var base = { bubbles: true, cancelable: true, clientX: 5, clientY: 400, button: 0 };
      try { bd.dispatchEvent(new PointerEvent('pointerdown', base)); } catch (e) { bd.dispatchEvent(new MouseEvent('pointerdown', base)); }
      bd.dispatchEvent(new MouseEvent('mousedown', base));
    } catch (e) { /* ignore */ }
  }

  function scanModels() {
    // 1) 已展开的真实豆包菜单
    var fromMenu = readModelMenuNames();
    if (fromMenu.length) return fromMenu;
    // 2) 旧式 / 模拟页：静态 DOM 列表（[data-model-name]）
    var out = [];
    var seen = {};
    var nodes = document.querySelectorAll('[data-model-name], [role="option"][data-model]');
    for (var i = 0; i < nodes.length; i++) {
      var n = modelMenuItemName(nodes[i]);
      if (n && !seen[n]) { seen[n] = 1; out.push(n); }
    }
    if (out.length) return out;
    // 3) 真实豆包：临时展开模型下拉读取后关闭（异步）
    var realTrigger = document.querySelector('[data-testid="chat_input_action_model"]');
    if (realTrigger) {
      return new Promise(function (resolve) {
        var start = Date.now();
        realPointerClick(realTrigger);
        var timer = setInterval(function () {
          var names = readModelMenuNames();
          if (names.length) {
            clearInterval(timer);
            closeRealMenu();
            resolve(names);
            return;
          }
          if (Date.now() - start > 1600) {
            clearInterval(timer);
            closeRealMenu();
            var t = (realTrigger.innerText || '').replace(/\s+/g, ' ').trim();
            resolve(t ? [t] : []);
          }
        }, 80);
      });
    }
    var sel = document.querySelector('[data-model-trigger], [class*="model-switch"]');
    if (sel) out.push((sel.textContent || '').trim());
    return out;
  }

  function switchModelReal(trigger, name, want) {
    return new Promise(function (resolve) {
      var start = Date.now();
      var done = false;
      function finish(r) { if (!done) { done = true; resolve(r); } }
      function pickFromMenu() {
        var items = visibleModelMenuItems();
        if (!items.length) return false;
        var names = items.map(modelMenuItemName);
        var exact = null, fuzzy = null;
        for (var i = 0; i < items.length; i++) {
          var nm = normModel(modelMenuItemName(items[i]));
          if (!nm) continue;
          if (nm === want && !exact) exact = items[i];
          else if (!fuzzy && (nm.indexOf(want) !== -1 || want.indexOf(nm) !== -1)) fuzzy = items[i];
        }
        var hit = exact || fuzzy;
        if (!hit) {
          closeRealMenu();
          finish({ ok: false, error: '模型列表里没有「' + name + '」', found: names });
          return true;
        }
        if (hit.getAttribute('data-model-selected') === 'true') {
          closeRealMenu();
          finish({ ok: true, already: true, picked: modelMenuItemName(hit) });
          return true;
        }
        var picked = modelMenuItemName(hit);
        realPointerClick(hit);
        setTimeout(function () {
          finish({ ok: true, picked: picked, trigger: (trigger.innerText || '').replace(/\s+/g, ' ').trim() });
        }, 260);
        return true;
      }
      if (pickFromMenu()) return;
      realPointerClick(trigger);
      var timer = setInterval(function () {
        if (pickFromMenu()) { clearInterval(timer); return; }
        if (Date.now() - start > 1800) {
          clearInterval(timer);
          closeRealMenu();
          finish({ ok: false, error: '模型菜单没有展开（真实豆包需按实际 DOM 校准）', found: readModelMenuNames() });
        }
      }, 80);
    });
  }

  function switchModel(name) {
    if (!name) return { ok: false, error: '缺少模型名' };
    var want = normModel(name);
    var realTrigger = document.querySelector('[data-testid="chat_input_action_model"]');
    if (realTrigger) return switchModelReal(realTrigger, name, want);
    var trigger = document.querySelector('[data-model-trigger]');
    if (!trigger) return { ok: false, error: '页面上没有模型选择器（真实豆包需按实际 DOM 校准）', found: scanModels() };
    if (normModel(labelOf(trigger)).indexOf(want) !== -1) return { ok: true, already: true };
    trigger.click();
    var nodes = document.querySelectorAll('[data-model-name], [role="option"]');
    var names = [];
    var exact = null;
    for (var i = 0; i < nodes.length; i++) {
      var label = modelMenuItemName(nodes[i]);
      names.push(label);
      if (normModel(label) === want && !exact) exact = nodes[i];
    }
    if (exact) { exact.click(); return { ok: true, picked: modelMenuItemName(exact) }; }
    for (var j = 0; j < nodes.length; j++) {
      var lb = modelMenuItemName(nodes[j]);
      if (normModel(lb).indexOf(want) !== -1 || want.indexOf(normModel(lb)) !== -1) {
        nodes[j].click();
        return { ok: true, picked: lb };
      }
    }
    return { ok: false, error: '模型列表里没有「' + name + '」', found: names };
  }

  /** 真实豆包「新对话」按钮文案带快捷键后缀（如「新对话 Ctrl Shift K」），剥掉快捷键后再匹配 */
  function isNewChatLabel(raw) {
    var lb = String(raw || '').replace(/\s+/g, '');
    return /^(新对话|新建对话|开启新对话|新建会话|newchat)(ctrl|control|command|cmd|shift|alt|option|win|⌃|⌘|⇧|⌥|[+]|[a-z0-9])*$/i.test(lb);
  }

  function findNewChatButton() {
    // 真实豆包 v2.40.x：data-testid="create_conversation_button" 内 role="button"
    var pref = document.querySelector('[data-testid="create_conversation_button"] [role="button"]') ||
      document.querySelector('[data-testid="create_conversation_button"]');
    if (pref && !pref.closest('#dbflow-host') && isVisible(pref)) return pref;
    var btns = document.querySelectorAll('button, [role="button"], a');
    for (var i = 0; i < btns.length; i++) {
      if (btns[i].closest('#dbflow-host')) continue;
      if (!isVisible(btns[i])) continue;
      if (isNewChatLabel(labelOf(btns[i]))) return btns[i];
    }
    return null;
  }

  function startNewChatWith(text) {
    var newBtn = findNewChatButton();
    if (newBtn) newBtn.click();
    return new Promise(function (resolve) {
      setTimeout(function () {
        Promise.resolve(sendMessage(text)).then(function (r) {
          resolve(r && r.ok ? { ok: true } : (r || { ok: false, error: '发送失败' }));
        });
      }, 160);
    });
  }

  /* ============ 授权弹窗识别（免打扰） ============ */

  // 当前候选按钮的 DOM 引用（不参与跨进程序列化，仅供点击后确认弹窗是否真的消失）
  var lastCandEl = null;
  var lastCandSig = '';
  var lastContEl = null;

  function isOurPanelNode(el) {
    var n = el;
    while (n) {
      if (n === host || (n.id && n.id === 'dbflow-host')) return true;
      n = n.getRootNode ? n.getRootNode().host : null;
    }
    return false;
  }

  /** 收集页面里所有可点击按钮，穿透 Shadow DOM（豆包/Electron 常用 shadow root 封装弹窗） */
  function collectClickables() {
    var out = [];
    var seen = [];
    function walk(root, depth) {
      if (!root || !root.querySelectorAll || depth > 6) return;
      var nodes;
      try { nodes = root.querySelectorAll('button, [role="button"], [role="menuitem"], [class*="btn"], [class*="button"]'); }
      catch (e) { return; }
      for (var i = 0; i < nodes.length; i++) {
        var n = nodes[i];
        if (seen.indexOf(n) !== -1) continue;
        seen.push(n);
        out.push(n);
      }
      // 递归进入所有 shadow root
      var all;
      try { all = root.querySelectorAll('*'); } catch (e) { all = []; }
      for (var j = 0; j < all.length; j++) {
        if (all[j].shadowRoot && seen.indexOf(all[j]) === -1) {
          seen.push(all[j]);
          walk(all[j].shadowRoot, depth + 1);
        }
      }
    }
    walk(document, 0);
    return out;
  }

  /* ============ v1.8.5 授权放行根治：跨会话巡检 / 通用兜底 / 漏检可观测 ============ */

  // 豆包桌面端侧边栏给「有待确认授权」的会话挂的徽标（实测 data-testid）
  var PENDING_BADGE_SEL = '[data-testid="conversation-list-v2-status-pending-confirmation"]';
  // 授权等待信号：只认真正的授权语义，避免普通确认框/侧边栏文字误报
  var AUTH_SIGNAL_RE = /(正在请求.{0,10}授权|等待.{0,6}确认|待确认|是否允许|需要.{0,6}授权|请求.{0,6}授权|授权中|(permission|authorize|allow)[^?？]{0,20}[?？])/i;
  var GENERIC_SKIP_RE = /(拒绝|不同意|不允许|取消|稍后|暂不|关闭|复制|详情|查看|展开|更多|帮助|反馈|deny|reject|cancel|copy|detail|more)/i;

  function currentChatHref() {
    try {
      var m = String(location.href).match(/\/chat\/([a-z0-9_-]+)/i);
      if (m) return '/chat/' + m[1];
    } catch (e) { /* ignore */ }
    return '';
  }

  /**
   * 扫描侧边栏「待确认」会话。豆包桌面端同一时刻只渲染当前会话，
   * 其它会话里的授权卡片不会出现在 DOM 里 —— 这是「授权没自动放行」反复出现的根因。
   * 侧边栏默认折叠项目列表，首次扫描会点「展开更多项目」，下一轮再取徽标。
   */
  var _lastPendingDeepAt = 0;
  var _lastPendingExpandAt = 0;

  /** v1.10.17：向上找会话容器上的 data-conversation-id / data-chat-id（部分版本无 <a href>） */
  function findConversationContainer(node) {
    var cur = node;
    for (var d = 0; cur && d < 8 && cur !== document.body && cur !== document.documentElement; d++) {
      var id = cur.getAttribute && (cur.getAttribute('data-conversation-id') || cur.getAttribute('data-chat-id'));
      if (id && /^[a-z0-9_-]{1,64}$/i.test(id)) return { id: id, node: cur };
      cur = cur.parentElement;
    }
    return null;
  }

  /** 侧边栏「待确认」会话 DOM 扫描（不看总开关；expand 时折叠列表会点一次「展开更多项目」） */
  function scanPendingChatsDom(opts) {
    opts = opts || {};
    var out = { chats: [], expanded: false, current: currentChatHref() };
    var marks = [];
    try { marks = Array.prototype.slice.call(document.querySelectorAll(PENDING_BADGE_SEL)); } catch (e) { marks = []; }
    if (!marks.length) {
      // 版本差异兜底：文本恰为「待确认」且位于会话链接内的小徽标
      // throttleDeep：高频轮询时最多 5 秒做一次文本兜底（innerText 触发布局，避免每轮扫描全部节点）
      var nowDeep = Date.now();
      if (!opts.throttleDeep || nowDeep - _lastPendingDeepAt >= 5000) {
        _lastPendingDeepAt = nowDeep;
        var els = document.querySelectorAll('div, span');
        for (var i = 0; i < els.length && marks.length < 12; i++) {
          var d = els[i];
          if ((d.innerText || '').trim() !== '待确认' || !isVisible(d)) continue;
          if ((d.closest && d.closest('a[href*="/chat/"]')) || findConversationContainer(d)) marks.push(d);
        }
      }
    }
    var seen = {};
    for (var j = 0; j < marks.length; j++) {
      var mark = marks[j];
      var a = mark.closest ? mark.closest('a[href*="/chat/"]') : null;
      var href = '', labelNode = null;
      if (a) {
        href = a.getAttribute('href') || '';
        labelNode = a;
      } else {
        var conv = findConversationContainer(mark);
        if (conv) { href = '/chat/' + conv.id; labelNode = conv.node; }
      }
      if (!href || !/^\/chat\/[a-z0-9_-]{1,64}$/i.test(href) || seen[href]) continue;
      seen[href] = true;
      out.chats.push({
        href: href,
        title: ((labelNode && (labelNode.innerText || labelNode.textContent)) || '').replace(/\s+/g, ' ').replace(/待确认/g, '').trim().slice(0, 80)
      });
    }
    if (!out.chats.length && opts.expand !== false && Date.now() - _lastPendingExpandAt >= 3000) {
      var bs = document.querySelectorAll('button');
      for (var k = 0; k < bs.length; k++) {
        var t = (bs[k].innerText || '').trim();
        if (!/展开更多项目|展开更多|显示更多|查看更多项目/.test(t)) continue;
        _lastPendingExpandAt = Date.now();
        try { realPointerClick(bs[k]); out.expanded = true; }
        catch (e) { try { bs[k].click(); out.expanded = true; } catch (e2) { /* ignore */ } }
        break;
      }
    }
    return out;
  }

  function findPendingConfirmChats(opts) {
    opts = opts || {};
    var enabled = !!state.master;   // 自动行为统一由免打扰总开关控制
    if (!enabled) return { chats: [], expanded: false, current: currentChatHref(), enabled: false };
    var raw = scanPendingChatsDom(opts);
    return { chats: raw.chats, expanded: raw.expanded, current: raw.current, enabled: true };
  }

  /* ============ v1.9.4 多会话待确认队列 ============
   * 侧边栏里挂「待确认」徽标的会话（可能不在当前打开的会话里）：记录首次发现时间 → 已等待时长，
   * 供首页/运行页列出并点击「前往」；自动切换由守护进程按策略执行（默认关闭、限频、不打断生成中会话）。 */
  var pendingQueueSeen = {};           // href -> { since, title }
  var pendingQueueLastExpandAt = 0;

  function scanPendingQueue(opts) {
    opts = opts || {};
    var now = Date.now();
    var expand = !!opts.expand && now - pendingQueueLastExpandAt > 8000;
    var raw = scanPendingChatsDom({ expand: expand, throttleDeep: !!opts.throttleDeep });
    if (raw.expanded) pendingQueueLastExpandAt = now;
    var nextSeen = {};
    var items = [];
    for (var i = 0; i < raw.chats.length; i++) {
      var c = raw.chats[i];
      var prev = pendingQueueSeen[c.href];
      var since = prev ? prev.since : now;
      nextSeen[c.href] = { since: since, title: c.title };
      items.push({
        href: c.href, title: c.title, since: since,
        waitedMs: Math.max(0, now - since),
        current: !!raw.current && c.href === raw.current
      });
    }
    pendingQueueSeen = nextSeen;
    // 等待最久的排前面（先处理等得最久的）
    items.sort(function (a, b) { return b.waitedMs - a.waitedMs; });
    var busy = typeof opts.busy === 'boolean' ? opts.busy : (pageRunSignal() > 0);
    return { items: items, count: items.length, current: raw.current, busy: busy, enabled: !!state.master, at: now };
  }

  /** 真实点击侧边栏里的会话链接（等价用户手动打开），只允许站内会话路径 */
  function openPendingChat(href) {
    var h = String(href || '');
    if (!/^\/chat\/[a-z0-9_-]+$/i.test(h)) return false;
    var as = document.querySelectorAll('a[href]');
    for (var i = 0; i < as.length; i++) {
      if (as[i].getAttribute('href') !== h || !isVisible(as[i])) continue;
      try { realPointerClick(as[i]); } catch (e) { try { as[i].click(); } catch (e2) { return false; } }
      return true;
    }
    // v1.10.17：无 <a href> 的会话列表按 data-conversation-id / data-chat-id 点击容器兜底
    var id = h.slice('/chat/'.length);
    var nodes = document.querySelectorAll('[data-conversation-id], [data-chat-id]');
    for (var j = 0; j < nodes.length; j++) {
      var n = nodes[j];
      var nid = n.getAttribute('data-conversation-id') || n.getAttribute('data-chat-id');
      if (nid !== id || !isVisible(n)) continue;
      try { realPointerClick(n); } catch (e3) { try { n.click(); } catch (e4) { return false; } }
      return true;
    }
    return false;
  }

  /**
   * 通用结构化兜底：不依赖按钮文案白名单、弹窗 role / fixed 定位 / 类名 / 文本长度上限。
   * 只认「授权等待信号 + 成对按钮（一个拒绝 + 一个非拒绝）的紧凑卡片」，
   * 兜住豆包换文案、换 DOM、把整篇脚本塞进卡片等各类新样式。
   */
  function genericAuthCandidate() {
    var btns = collectClickables();
    var deny = null;
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      if (isOurPanelNode(b) || !isVisible(b)) continue;
      var lb = labelOf(b);
      if (!lb || lb.length > 20) continue;
      if (/^(拒绝|不同意|不允许|取消|稍后|暂不|deny|reject|cancel)/i.test(normLabel(stripShortcutHint(lb)))) { deny = b; break; }
    }
    if (!deny) return null;
    var node = deny.parentElement, ctx = null;
    for (var d = 0; d < 8 && node && node !== document.body && node !== document.documentElement; d++) {
      var tx = (node.innerText || node.textContent || '').trim();
      var cnt = 99;
      try { cnt = node.querySelectorAll('button, [role="button"]').length; } catch (e) { /* ignore */ }
      // v1.10.18：长脚本确认卡正文可达上万字符、容器内消息操作按钮也更多，
      // 旧上限 3000 字符 / 8 按钮会让整张卡被跳过 → 静默漏放行。
      if (tx.length >= 12 && AUTH_SIGNAL_RE.test(tx.slice(0, 20000)) && cnt >= 2 && cnt <= 12) { ctx = { node: node, text: tx }; break; }
      node = node.parentElement;
    }
    if (!ctx || isBlockedText(ctx.text)) return null;
    var inner = [];
    try { inner = Array.prototype.slice.call(ctx.node.querySelectorAll('button, [role="button"]')); } catch (e) { /* ignore */ }
    var best = null, bestScore = 0;
    for (var j = 0; j < inner.length; j++) {
      var c = inner[j];
      if (c === deny || !isVisible(c) || isOurPanelNode(c)) continue;
      var cl = labelOf(c);
      if (!cl || cl.length > 26 || GENERIC_SKIP_RE.test(cl)) continue;
      // 白命中的允许文案优先；否则按「最后一个非拒绝按钮」给兜底分（豆包卡片左拒绝右允许）
      var sc = allowLabelScore(cl) || (1 + j / 100);
      if (sc > bestScore) { bestScore = sc; best = c; }
    }
    if (!best) return null;
    var r = best.getBoundingClientRect();
    return {
      _el: best, rule: 'autoApprove', label: labelOf(best), generic: true,
      text: ctx.text.replace(/\s+/g, ' ').slice(0, 120),
      x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2)
    };
  }

  /** 漏检快照：有一张「授权信号 + 拒绝按钮」的紧凑卡片、但识别不出允许按钮时才算漏检 */
  function authSignalSnapshot() {
    var btns = collectClickables(), labels = [], deny = null, allow = null;
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      if (isOurPanelNode(b) || !isVisible(b)) continue;
      var lb = labelOf(b);
      if (!lb || lb.length > 20) continue;
      if (labels.length < 24) labels.push(lb);
      if (!deny && /^(拒绝|不同意|不允许|deny|reject)/i.test(normLabel(stripShortcutHint(lb)))) deny = b;
      if (!allow && allowLabelScore(lb) > 0 && !isBlockedText(lb)) allow = b;
    }
    var out = { signal: '', buttons: labels, hasDeny: !!deny, hasAllow: !!allow, missed: false, blocked: '', master: !!state.master };
    if (!deny) return out;
    // 只认「含拒绝按钮的紧凑卡片」里的授权信号，避免页面历史文本/黑名单/普通确认框误报
    var node = deny.parentElement, ctx = null;
    for (var d = 0; d < 8 && node && node !== document.body && node !== document.documentElement; d++) {
      var tx = (node.innerText || node.textContent || '').trim();
      var cnt = 99;
      try { cnt = node.querySelectorAll('button, [role="button"]').length; } catch (e) { /* ignore */ }
      if (tx.length >= 12 && AUTH_SIGNAL_RE.test(tx.slice(0, 20000)) && cnt >= 2 && cnt <= 12) { ctx = tx; break; }
      node = node.parentElement;
    }
    if (!ctx) return out;
    var flat = ctx.replace(/\s+/g, ' ');
    var m = flat.slice(0, 20000).match(AUTH_SIGNAL_RE);
    out.signal = m ? flat.slice(Math.max(0, m.index - 40), m.index + 160) : '';
    out.blocked = isBlockedText(ctx);
    // v1.10.18 去静默：总开关处于自动还原窗口时也要把漏检留证，只有用户主动关闭才算「不该放行」
    out.master = !!state.master;
    out.autoPaused = !!state.autoPaused;
    out.missed = !!(m && !out.blocked && !state.userOff && !allow);
    return out;
  }

  function dialogContext(btn) {
    // 下拉菜单项（如授权模式菜单里的「全部允许」、模型菜单）绝不是授权弹窗的确认按钮，
    // 避免用户打开菜单时被误当成 allow 候选自动点击。
    try {
      if (btn && btn.closest && btn.closest('[role="menu"], [role="listbox"], [role="menubar"]')) return null;
    } catch (e) { /* ignore */ }
    var node = btn;
    var inlineCtx = null;
    for (var i = 0; i < 12 && node && node !== document.body && node !== document.documentElement; i++) {
      var text = (node.innerText || node.textContent || '').trim();
      // 上限放宽到 20000：豆包会把整篇脚本/Markdown 文档塞进确认卡（实测 4576 字符，
      // 旧上限 4000 会让整张卡片被跳过，找不到「允许一次」按钮的上下文 → 不自动放行）。
      // 安全性由「紧凑卡片」约束保证：授权问句必须在容器文本开头、且容器内按钮数 1..8。
      if (text.length > 0 && text.length <= 20000 && DIALOG_HINT.test(text)) {
        var role = (node.getAttribute && node.getAttribute('role')) || '';
        var ariaModal = node.getAttribute && node.getAttribute('aria-modal') === 'true';
        var cls = typeof node.className === 'string' ? node.className : '';
        var cs = getComputedStyle(node);
        var topLayer = false;
        try { topLayer = !!node.matches(':modal'); } catch (e) { /* ignore */ }
        var floating = (cs.position === 'fixed' || cs.position === 'absolute') &&
          (parseInt(cs.zIndex || '0', 10) >= 10 || topLayer);
        var namedDialog = /dialog|modal|confirm|permission|alert|popup|overlay|auth|grant|mask|message-box/i.test(role + ' ' + cls);
        if (role === 'dialog' || role === 'alertdialog' || ariaModal || topLayer || floating || namedDialog) {
          return { node: node, text: text };
        }
        // 内联确认卡片（豆包桌面版把「终端」确认卡直接嵌在对话流里：无 dialog role、
        // 不是 fixed 弹层、类名是 CSS Modules 哈希）——取最靠近按钮的、带授权语义的祖先作为上下文。
        // 约束：必须是「问句在卡片头部 + 紧凑卡片」（少量按钮），避免把整页布局容器里的
        // 普通按钮误当弹窗按钮。超长卡片（整篇脚本/文档，可达数千至上万字符）不再因长度被排除：
        // 只取开头 1200 字符判断问句，上下文文本仍保留全文，便于黑名单命中正文里的关键词。
        // v1.10.18：与 genericAuthCandidate 对齐（问句窗口 3000 / 按钮上限 12），
        // 长脚本卡片带消息操作按钮时也能识别为授权上下文；授权语义与黑名单约束不变。
        if (!inlineCtx && text.length >= 16 && AUTH_INTENT_RE.test(text) &&
            AUTH_QUESTION_RE.test(text.slice(0, 3000))) {
          var innerBtn = 0;
          try { innerBtn = node.querySelectorAll('button, [role="button"]').length; } catch (e) { innerBtn = 99; }
          if (innerBtn >= 1 && innerBtn <= 12) inlineCtx = { node: node, text: text };
        }
      }
      node = node.parentElement || (node.getRootNode && node.getRootNode().host);
    }
    return inlineCtx;
  }

  function matchRule(text) {
    var t = String(text || '');
    if (state.rules.autoApprove) return 'autoApprove';
    var keys = Object.keys(KEYWORDS);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (!state.rules[k]) continue;
      var kws = KEYWORDS[k];
      for (var j = 0; j < kws.length; j++) if (t.indexOf(kws[j]) !== -1) return k;
    }
    return null;
  }

  /** 放行黑名单：弹窗上下文命中任一关键词即绝不自动允许（不区分大小写）；返回命中的关键词或 '' */
  function isBlockedText(text) {
    if (!state.block || !state.block.length) return '';
    var t = String(text || '').toLowerCase();
    for (var i = 0; i < state.block.length; i++) {
      var b = String(state.block[i] || '').toLowerCase();
      if (b && t.indexOf(b) !== -1) return state.block[i];
    }
    return '';
  }

  function normLabel(s) {
    return String(s || '').replace(/[\s:：·…]/g, '').toLowerCase();
  }

  /**
   * 去掉按钮文案里的快捷键后缀，例如：
   *   「允许一次 Ctrl+Enter」→「允许一次」
   *   「拒绝 esc」→「拒绝」
   * 真实豆包/Electron 弹窗常在按钮上直接展示快捷键，必须剥掉后再匹配。
   */
  function stripShortcutHint(s) {
    return String(s || '')
      .replace(/[（(]?\s*(ctrl|control|command|cmd|alt|shift|option|⌘|⌥|⇧)?\s*\+\s*(enter|return|space|tab|esc|escape|[a-z0-9])\s*[)）]?/gi, '')
      .replace(/[（(]?\s*(enter|return|esc|escape|tab|space)\s*[)）]?/gi, '')
      .replace(/[\s·•]/g, '');
  }

  /** 计算某个按钮文案作为「允许」按钮的置信分；0 表示不是允许类按钮 */
  function allowLabelScore(label) {
    if (!label || label.length > 26) return 0;
    var raw = String(label);
    if (DENY_RE.test(normLabel(raw))) return 0;
    var clean = stripShortcutHint(raw) || raw;
    var nl = normLabel(clean);
    if (!nl || DENY_RE.test(nl)) return 0;
    var score = 0;
    for (var j = 0; j < ALLOW_LABELS.length; j++) {
      if (nl === normLabel(ALLOW_LABELS[j])) { score = 200 - j; break; }
    }
    // 「始终是允许的」「点击允许访问」这类短语，命中开头的关键字也算
    if (!score && ALLOW_PREFIX.test(clean) && clean.length <= 14) score = 20;
    return score;
  }

  /**
   * 不受 master 开关限制地探测页面上是否存在「授权弹窗」。
   * 用于 detectRunning：只要出现等待确认的授权弹窗，就视为有任务需要放行。
   * 返回 { label, text, x, y } 或 null。
   */
  function probeAuthDialog() {
    var btns = collectClickables();
    var best = null;
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      if (isOurPanelNode(b)) continue;
      if (!isVisible(b)) continue;
      var label = labelOf(b);
      var score = allowLabelScore(label);
      if (!score) continue;
      var ctx = dialogContext(b);
      if (!ctx) continue;
      // 必须是「授权语义」弹窗，避免把「选择登录方式/是否确定」之类普通确认框误判为需要放行
      if (!AUTH_INTENT_RE.test(ctx.text)) continue;
      if (isBlockedText(ctx.text)) continue; // 黑名单：不视为可自动放行的弹窗
      if (!best || score > best.score) {
        var r = b.getBoundingClientRect();
        best = {
          score: score, rule: 'autoApprove', label: label,
          text: ctx.text.replace(/\s+/g, ' ').slice(0, 120),
          x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2)
        };
      }
    }
    if (best) delete best.score;
    if (!best) {
      // 严格识别无结果时走通用结构化兜底（换文案/换 DOM/超长正文仍能识别）
      var gp = genericAuthCandidate();
      if (gp) { delete gp._el; best = gp; }
    }
    return best;
  }

  /** 不依赖总开关的纯识别：供自动还原观察窗内的放行救援复用 */
  function findAllowCandidateRaw() {
    var btns = collectClickables();
    var best = null;
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      if (isOurPanelNode(b)) continue;
      if (!isVisible(b)) continue;
      var label = labelOf(b);
      var score = allowLabelScore(label);
      if (!score) continue;
      var ctx = dialogContext(b);
      if (!ctx) continue;
      if (isBlockedText(ctx.text) || isBlockedText(label)) continue; // 黑名单：绝不自动允许
      var rule = matchRule(ctx.text);
      if (!rule) continue;
      if (!best || score > best.score) {
        var r = b.getBoundingClientRect();
        best = {
          _el: b,
          score: score, rule: rule, label: label,
          text: ctx.text.replace(/\s+/g, ' ').slice(0, 120),
          x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2)
        };
      }
    }
    if (!best) {
      var g = genericAuthCandidate();
      if (g) { delete g.generic; best = g; }   // 保留 _el 供 DOM 兜底点击使用
    }
    if (best) {
      lastCandEl = best._el || null;
      lastCandSig = best.rule + '|' + best.label + '|' + String(best.text || '').slice(0, 60);
      delete best._el;
      delete best.score;
      // 页面处于后台标签 / 窗口最小化（hidden）时，CDP 坐标鼠标点击可能被浏览器丢弃，
      // 由守护进程优先走 DOM 直点，保证非前台也能自动放行。
      best.background = (typeof document !== 'undefined' && document.visibilityState === 'hidden');
    }
    return best;
  }

  /**
   * v1.10.18 放行真空根治：
   * 自动增强还原为「待命」后的 15 秒观察窗内，若页面又出现授权卡片（运行信号抖动导致的假结束），
   * 立即恢复全开并放行，同时记 autoRescues；用户手动关闭总开关（userOff）时绝不救回。
   */
  function findAllowCandidate() {
    if (state.master) return findAllowCandidateRaw();
    if (!state.autoPaused || state.userOff || !state.autoOnRun) return null;
    var rescue = findAllowCandidateRaw();
    if (!rescue) return null;
    setAllRules(true);
    state.autoArmed = true;
    state.prev = { master: false, rules: {} };
    state.autoPaused = false;
    state.pausedAt = 0;
    state.idleTicks = 0;
    state.stats.autoRescues = (state.stats.autoRescues || 0) + 1;
    addLog('info', '自动还原观察窗内检测到授权弹窗：已救回放行');
    rescue.rescued = true;
    return rescue;
  }

  /** 上一次找到的候选允许按钮是否还在页面上（用于验证某次点击是否真的生效） */
  function allowCandidateStillThere(sig) {
    // sig 是守护进程本轮候选的签名。页面侧任何一次 findAllowCandidate()（诊断、探测、下一轮轮询）
    // 都会刷新 lastCandEl；传入 sig 后先按签名重新定位，避免点到另一张卡片。
    if (sig && lastCandSig !== sig) findAllowCandidate();
    var el = lastCandEl;
    if (el && el.isConnected && (!sig || lastCandSig === sig)) {
      try { if (isVisible(el)) return true; } catch (e) { /* ignore */ }
    }
    // 点击可能触发框架重渲染换了节点：重新探测一次，只有「同一张卡片的同一候选」才算还在。
    // 否则连续出现两张授权卡片时，重扫会把 lastCandEl 换成新卡片的按钮，
    // 让本次点击流程的 DOM 兜底误点新卡片、且新卡片不会被记审计。
    var wantSig = sig || lastCandSig;
    var again = findAllowCandidate();
    if (!again || lastCandSig !== wantSig) {
      lastCandEl = el;
      lastCandSig = wantSig;
      return false;
    }
    return true;
  }

  /**
   * 直接对按钮派发完整 DOM 点击事件（不依赖坐标/命中测试）。
   * 用于桌面端「鼠标点不动」或存在透明遮挡层、CDP 坐标点击落空的情况。
   */
  function clickAllowCandidateDom(sig) {
    if (sig && lastCandSig !== sig) findAllowCandidate();
    if (sig && lastCandSig !== sig) return false;
    var el = lastCandEl;
    if (!el || !el.isConnected) return false;
    try { if (el.scrollIntoView) el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (e) { /* ignore */ }
    try { if (el.focus) el.focus(); } catch (e) { /* ignore */ }
    try { realPointerClick(el); return true; } catch (e) { /* ignore */ }
    try { el.click(); return true; } catch (e) { /* ignore */ }
    return false;
  }

  /** 三种点击方式都失败时调用：记录告警并提示用户（可能是豆包要求手机端确认） */
  function markAllowFailed(text, label) {
    state.stats.allowStuck = (state.stats.allowStuck || 0) + 1;
    state.stats.lastAllowStuckAt = Date.now();
    addLog('warn', '授权弹窗自动点击未生效（可能需手机端确认）：' + String(text || '').slice(0, 60));
    try { toast(L('⚠ 桌面端未响应，请用手机豆包确认授权', '⚠ Desktop did not respond — confirm authorization in mobile Doubao')); } catch (e) { /* ignore */ }
    persist();
    return true;
  }

  /* ============ 运行中自动开启增强（有任务/项目在跑 → 全开；结束 → 还原） ============ */

  function isAllOn() {
    return state.master && Object.keys(state.rules).every(function (k) { return state.rules[k]; });
  }

  function setAllRules(on) {
    state.master = !!on;
    Object.keys(state.rules).forEach(function (k) { state.rules[k] = !!on; });
  }

  /**
   * 判断当前是否有任务/项目在运行，或存在等待授权的弹窗。
   * extRunningTasks：守护进程实时传入的自动化运行数。
   *
   * 关键：豆包在请求工具授权时往往会先停掉生成流（「停止生成」按钮消失），
   * 此时不能再只依赖停止按钮，否则会死锁。因此把「检测到授权弹窗」也视为
   * 需要放行的运行信号——这是本次修复的核心。
   */
  /**
   * 页面自身的运行信号（0/1，不含引擎任务数）：
   * 停止/取消按钮、生成标记、授权待确认弹窗任一出现即视为当前会话有任务在跑。
   * v1.9：从 detectRunning 抽出，供 countRunningTasks 复用，避免与引擎任务数重复计数。
   */
  /**
   * 真机任务运行中（v1.9.6）：最后一条助手消息里的「已处理 X 分 Y 秒」每秒递增；
   * 长任务 / 工具执行等待段停止按钮可能被豆包隐藏，计时递增即说明任务仍在跑。
   * 只在“递增”时刷新时间戳，任务结束后计时停住，6 秒后自动失效。
   */
  /* v1.10.1：解析「已处理 X 小时 Y 分 Z 秒」/「已处理 Y 分 Z 秒」/「已处理 Z 秒」等全部计时写法（真机超过 1 小时后
     会变成「X 小时 Y 分 Z 秒」，旧正则只认「Y 分 Z 秒」→ 长任务被误判停更）。返回秒数，未命中返回 -1。 */
  function parseElapsedSec(text) {
    var m = /已处理\s*((?:\d+\s*(?:小时|时|分钟|分|秒)\s*)+)/.exec(String(text || ''));
    if (!m) return -1;
    var total = 0, hit = false, re = /(\d+)\s*(小时|时|分钟|分|秒)/g, pm;
    while ((pm = re.exec(m[1]))) {
      hit = true;
      var v = Number(pm[1]), u = pm[2];
      if (u === '小时' || u === '时') total += v * 3600;
      else if (u === '分' || u === '分钟') total += v * 60;
      else total += v;
    }
    return hit ? total : -1;
  }
  var _liveTimerSec = -1;
  var _liveTimerAt = 0;
  function liveElapsedTicking() {
    var now = Date.now();
    var sec = -1;
    try {
      var nodes = document.querySelectorAll('[data-message-role], .message-item');
      for (var i = nodes.length - 1; i >= 0; i--) {
        var n = nodes[i];
        if (n.closest && n.closest('#dbflow-host')) continue;
        var role = n.getAttribute('data-message-role') || (n.classList && n.classList.contains('assistant') ? 'assistant' : 'user');
        if (role !== 'assistant') continue;
        var t = String(n.innerText || n.textContent || '');
        sec = parseElapsedSec(t);
        break;
      }
    } catch (e) { sec = -1; }
    if (sec >= 0) {
      if (_liveTimerSec >= 0 && sec > _liveTimerSec) _liveTimerAt = now;
      _liveTimerSec = sec;
    } else {
      _liveTimerSec = -1;
      _liveTimerAt = 0;
    }
    return _liveTimerAt > 0 && now - _liveTimerAt < 6000;
  }

  function pageRunSignal() {
    var btns = document.querySelectorAll('button, [role="button"], [aria-label]');
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      if (b.closest && b.closest('#dbflow-host')) continue;
      if (!isVisible(b)) continue;
      var label = labelOf(b) || String(b.getAttribute('aria-label') || '').replace(/\s+/g, '');
      if (label && label.length <= 14 && (STOP_RUN_RE.test(label) || STOP_WITH_RUN_RE.test(label))) return 1;
    }
    // v1.9.6：侧边栏会话项的「生成中/执行中」旋转指示器（真机长任务段停止按钮会隐藏）
    var marks = document.querySelectorAll('[aria-busy="true"], [data-running="true"], [data-streaming="true"], [data-testid="chat_input_local_break_button"], [data-testid="conversation-list-v2-status-loading"], [class*="generating"], [class*="streaming"]');
    for (var j = 0; j < marks.length; j++) {
      if (marks[j].closest && marks[j].closest('#dbflow-host')) continue;
      if (isVisible(marks[j])) return 1;
    }
    if (liveElapsedTicking()) return 1;
    if (probeAuthDialog()) return 1;
    return 0;
  }

  function detectRunning(extRunningTasks) {
    // 1) 外挂自身的自动化任务引擎在跑
    if (typeof extRunningTasks === 'number' && extRunningTasks > 0) return true;
    if (remote && remote.runtime && Number(remote.runtime.runningTasks) > 0) return true;
    // 2) 页面运行信号：停止按钮 / 生成标记 / 授权待确认弹窗
    return pageRunSignal() > 0;
  }

  /**
   * v1.9：统计页面侧运行任务数。原 detectRunning 只返回布尔，导致
   *  ① 开两个任务只显示一个；② 漏判时把"有任务"误判为"空闲"而触发关机。
   * 计数 = 当前会话运行信号(0/1) + 侧边栏其它会话的待确认任务数（挂起等待授权的任务）。
   * 引擎任务数由守护进程单独累加，这里不计入，避免重复。
   */
  /** 侧边栏里正在生成/执行的会话数（v1.9.6：真机长任务段停止按钮隐藏，以 loading 指示器为准） */
  function sidebarLoadingCount() {
    var n = 0, seen = {};
    try {
      var marks = document.querySelectorAll('[data-testid="conversation-list-v2-status-loading"]');
      for (var i = 0; i < marks.length; i++) {
        var el = marks[i];
        if (el.closest && el.closest('#dbflow-host')) continue;
        if (!isVisible(el)) continue;
        var item = el.closest ? (el.closest('[data-testid="conversation-list-v2-item"]') || el.closest('[data-conversation-id]')) : null;
        var id = item ? (item.getAttribute('data-conversation-id') || '') : '';
        if (id) { if (seen[id]) continue; seen[id] = 1; }
        n++;
      }
    } catch (e) { /* ignore */ }
    return n;
  }

  function countRunningTasks() {
    var current = pageRunSignal();
    var loading = sidebarLoadingCount();
    var active = Math.max(current, loading);
    var pending = 0;
    try {
      var marks = document.querySelectorAll(PENDING_BADGE_SEL);
      var hrefs = {};
      for (var i = 0; i < marks.length; i++) {
        var a = marks[i].closest ? marks[i].closest('a[href*="/chat/"]') : null;
        if (!a) continue;
        var href = a.getAttribute('href') || '';
        if (!href || hrefs[href]) continue;
        hrefs[href] = 1; pending++;
      }
    } catch (e) { /* ignore */ }
    return { count: active + pending, current: active, pending: pending, loading: loading };
  }

  /**
   * v1.10：当前会话自身是否在运行（停更自愈判断用，区分「别的会话在跑、当前页其实空闲」）。
   * 依据：① 当前会话计时递增中；② 页面内授权弹窗可见；③ 侧边栏 loading 指示器属于当前会话；
   *      ④ 主区域可见停止按钮 / 生成中标记（不含侧边栏）。
   */
  function currentChatBusy(ticking) {
    if (ticking === true) return true;
    try { if (probeAuthDialog()) return true; } catch (e) { /* ignore */ }
    var href = '';
    try { href = currentChatHref(); } catch (e) { href = ''; }
    try {
      var marks = document.querySelectorAll('[data-testid="conversation-list-v2-status-loading"]');
      for (var i = 0; i < marks.length; i++) {
        var el = marks[i];
        if (el.closest && el.closest('#dbflow-host')) continue;
        if (!isVisible(el)) continue;
        var a = el.closest ? el.closest('a[href*="/chat/"]') : null;
        var item = el.closest ? (el.closest('[data-testid="conversation-list-v2-item"]') || el.closest('[data-conversation-id]')) : null;
        var h = a ? String(a.getAttribute('href') || '') : '';
        var id = item ? String(item.getAttribute('data-conversation-id') || '') : '';
        if (href && ((h && h.indexOf(href) >= 0) || (id && href.indexOf(id) >= 0))) return true;
        if (!href && !h && !id) return true; // 拿不到任何标识时按旧行为保守处理
      }
    } catch (e) { /* ignore */ }
    try {
      var btns = document.querySelectorAll('button, [role="button"], [aria-label]');
      for (var b = 0; b < btns.length; b++) {
        var btn = btns[b];
        if (btn.closest && (btn.closest('#dbflow-host') || btn.closest('aside'))) continue;
        if (!isVisible(btn)) continue;
        var label = labelOf(btn) || String(btn.getAttribute('aria-label') || '').replace(/\s+/g, '');
        if (label && label.length <= 14 && (STOP_RUN_RE.test(label) || STOP_WITH_RUN_RE.test(label))) return true;
      }
      var mm = document.querySelectorAll('[aria-busy="true"], [data-running="true"], [data-streaming="true"], [data-testid="chat_input_local_break_button"], [class*="generating"], [class*="streaming"]');
      for (var j = 0; j < mm.length; j++) {
        var m = mm[j];
        if (m.closest && (m.closest('#dbflow-host') || m.closest('aside'))) continue;
        if (isVisible(m)) return true;
      }
    } catch (e) { /* ignore */ }
    return false;
  }

  /** 用户手动改动总开关/规则时调用：此后不再由自动逻辑接管 */
  function manualOverride() {
    state.autoArmed = false;
    state.prev = null;
    state.autoPaused = false;
    state.pausedAt = 0;
    state.idleTicks = 0;
  }

  /** 用户手动关闭总开关：记住抑制状态，直到用户再次手动开启（授权弹窗不会把它偷偷打开） */
  function markUserOff(off) {
    state.userOff = !!off;
    if (off) {
      state.autoArmed = false;
      state.prev = null;
      state.autoPaused = false;
      state.pausedAt = 0;
    }
  }

  /**
   * 本地模式健康检查（真实豆包 v2.40.x，只读不改豆包存储/事件）：
   * 豆包前端从服务端 actionbar_brief_list 取模式选单；该接口报错（日志 code 710010202）且会话处于
   * 「待确认」时，豆包自己会执行 actionbar_menu_item_empty_clear 清空本地模式配置。
   * 本函数只读取当前模式按钮文案、mode_select_value 缓存与待确认会话数，供 diagnose()/排查使用。
   */
  function localModeHealth() {
    var modeBtn = document.querySelector('[data-testid="chat_input_action_mode"]');
    var modeLabel = modeBtn ? (modeBtn.innerText || modeBtn.textContent || '').replace(/\s+/g, ' ').trim() : '';
    var msValue = null;
    try { msValue = localStorage.getItem('mode_select_value'); } catch (e) { /* ignore */ }
    var pending = 0;
    var convItems = document.querySelectorAll('[data-testid="conversation-list-v2-item"]');
    for (var i = 0; i < convItems.length; i++) {
      var t = '';
      try { t = convItems[i].innerText || ''; } catch (e) { t = ''; }
      if (/待确认/.test(t)) pending++;
    }
    return {
      hasModeButton: !!modeBtn,
      modeLabel: modeLabel,
      modeSelectValue: msValue,
      pendingConfirmChats: pending,
      likelyClearedByDoubao: !modeBtn && pending > 0,
      note: !modeBtn ? '当前页面没有模式切换按钮：豆包可能因待确认卡片或 actionbar 接口异常清空了本地模式配置，请先处理待确认卡片（允许/拒绝）或新建会话后再切换' : ''
    };
  }

  /**
   * 诊断：返回当前放行状态与页面上所有候选按钮的识别情况，便于真实环境校准。
   * 用户可把输出贴回给我，我据此调整关键词/容器判定。
   */
  function diagnose() {
    var scanned = [];
    var btns = collectClickables();
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      if (isOurPanelNode(b)) continue;
      var label = labelOf(b);
      if (!label) continue;
      var ctx = dialogContext(b);
      scanned.push({
        label: label.slice(0, 30),
        visible: isVisible(b),
        allowScore: allowLabelScore(label),
        inDialog: !!ctx,
        dialogText: ctx ? ctx.text.replace(/\s+/g, ' ').slice(0, 80) : ''
      });
    }
    return {
      version: VERSION,
      master: state.master,
      autoOnRun: state.autoOnRun,
      running: state.running,
      autoArmed: state.autoArmed,
      autoPaused: !!state.autoPaused,
      idleTicks: state.idleTicks || 0,
      autoRescues: state.stats.autoRescues || 0,
      rules: JSON.parse(JSON.stringify(state.rules)),
      probe: probeAuthDialog(),
      localMode: localModeHealth(),
      pendingChats: findPendingConfirmChats({ expand: false }),
      authSignal: authSignalSnapshot(),
      candStillThere: (function () { try { return allowCandidateStillThere(); } catch (e) { return false; } })(),
      allowStuck: state.stats.allowStuck || 0,
      resume: getResumeState(),
      block: state.block.slice(),
      uacPending: uacInfo().pending,
      scanned: scanned.slice(0, 40),
      scannedCount: scanned.length,
      login: probeLoginState(),
      recentLogs: state.logs.slice(-12)
    };
  }

  /* ============ v1.9.5 账号登录态健康检查（页面侧探测 + 401 迹象观察） ============ */

  /**
   * 观察页面 fetch / XHR 的 401 响应（豆包接口在登录态失效时通常返回 401）。
   * 只记录最近 6 条 { at, url }，不拦截、不修改任何请求或响应；包装只安装一次（跨注入复用）。
   * 这是页面内 JS 层面的响应观察，不做进程级/系统级 Hook。
   */
  function installAuthHintHook() {
    try {
      if (window.__dbflow_auth_hook__) return;
      window.__dbflow_auth_hook__ = true;
      if (!Array.isArray(window.__dbflow_auth_hints__)) window.__dbflow_auth_hints__ = [];
      var record = function (url) {
        try {
          var arr = window.__dbflow_auth_hints__ || [];
          arr.push({ at: Date.now(), url: String(url || '').split('?')[0].slice(0, 160) });
          while (arr.length > 6) arr.shift();
          window.__dbflow_auth_hints__ = arr;
        } catch (e) { /* ignore */ }
      };
      if (typeof window.fetch === 'function') {
        var origFetch = window.fetch;
        window.fetch = function () {
          var p = origFetch.apply(this, arguments);
          try {
            if (p && typeof p.then === 'function') {
              p.then(function (res) {
                try { if (res && res.status === 401) record(res.url); } catch (e) { /* ignore */ }
              }, function () { /* ignore */ });
            }
          } catch (e) { /* ignore */ }
          return p;
        };
      }
      if (typeof XMLHttpRequest !== 'undefined' && XMLHttpRequest.prototype) {
        var origOpen = XMLHttpRequest.prototype.open;
        var origSend = XMLHttpRequest.prototype.send;
        XMLHttpRequest.prototype.open = function (method, url) {
          try { this.__ddUrl = String(url || ''); } catch (e) { /* ignore */ }
          return origOpen.apply(this, arguments);
        };
        XMLHttpRequest.prototype.send = function () {
          try {
            var xhr = this;
            xhr.addEventListener('load', function () {
              try { if (xhr.status === 401) record(xhr.responseURL || xhr.__ddUrl || ''); } catch (e) { /* ignore */ }
            });
          } catch (e) { /* ignore */ }
          return origSend.apply(this, arguments);
        };
      }
    } catch (e) { /* 观察器安装失败不影响页面 */ }
  }

  /** 最近 windowMs 内记录到的 401 迹象（无则 null） */
  function recent401Hint(windowMs) {
    try {
      var arr = Array.isArray(window.__dbflow_auth_hints__) ? window.__dbflow_auth_hints__ : [];
      var cutoff = Date.now() - (windowMs || 180000);
      for (var i = arr.length - 1; i >= 0; i--) {
        if (arr[i] && arr[i].at >= cutoff) return arr[i];
      }
    } catch (e) { /* ignore */ }
    return null;
  }

  var LOGIN_LOST_RE = /(登录已失效|登录状态已失效|登录已过期|请重新登录|重新登录|登录失效)/;
  var LOGIN_PAGE_RE = /(扫码登录|验证码登录|手机号登录|密码登录|一键登录|其他登录方式|登录\/注册|登录或注册)/;

  /**
   * 探测当前页面登录态：{ state: 'ok' | 'expired' | 'unknown', reason, evidence, uid, url, at }
   *   - expired：页面弹出「登录已失效/请重新登录」提示；或打开的是登录页（路径/登录表单）且没有聊天输入框；
   *              或页面无聊天输入框且最近 3 分钟内豆包接口返回过 401
   *   - ok：已进入豆包主界面（能找到聊天输入框）；此时若有 401 记录只作为 evidence 提示，不误判
   *   - unknown：页面结构未知（如后台页面 / 尚未加载完成）
   * 只读取 DOM / localStorage 与观察到的响应状态，不发起任何网络请求。
   */
  function probeLoginState() {
    var out = {
      state: 'unknown', reason: 'no-signal', evidence: '',
      uid: '', url: String(location.href || '').split('?')[0].slice(0, 120), at: Date.now()
    };
    try {
      var els = document.querySelectorAll('[role="dialog"],[role="alertdialog"],[class*="login"],[class*="Login"]');
      for (var i = 0; i < els.length; i++) {
        var e = els[i];
        if (e.closest && e.closest('#dbflow-host')) continue;
        var t = String(e.innerText || e.textContent || '');
        if (t.length > 800) continue;
        if (LOGIN_LOST_RE.test(t)) {
          out.state = 'expired';
          out.reason = 'login-lost-dialog';
          out.evidence = t.replace(/\s+/g, ' ').trim().slice(0, 80);
          return out;
        }
      }
    } catch (e) { /* ignore */ }

    try {
      var cand = ['flow_tea_user_id', 'uid', 'user_id', 'userId', 'doubao_uid'];
      for (var c = 0; c < cand.length; c++) {
        try {
          var v = localStorage.getItem(cand[c]);
          if (v && v.length <= 40) { out.uid = v; break; }
        } catch (e2) { /* ignore */ }
      }
    } catch (e) { /* ignore */ }

    var composer = null;
    try { composer = findComposer(); } catch (e) { composer = null; }
    var path = '';
    try { path = String(location.pathname || ''); } catch (e) { /* ignore */ }
    var bodyText = '';
    try { bodyText = String((document.body && document.body.innerText) || ''); } catch (e) { /* ignore */ }

    if (!composer && /^\/(login|passport|signin|sso|account\/login)/i.test(path)) {
      out.state = 'expired'; out.reason = 'login-page-url';
      out.evidence = ('login page ' + path).slice(0, 80);
      return out;
    }
    if (!composer && LOGIN_PAGE_RE.test(bodyText.slice(0, 20000))) {
      out.state = 'expired'; out.reason = 'login-page-form';
      out.evidence = bodyText.replace(/\s+/g, ' ').trim().slice(0, 80);
      return out;
    }
    var hint = recent401Hint(180000);
    if (composer) {
      out.state = 'ok'; out.reason = 'composer-visible';
      if (hint) { out.evidence = ('401 ' + String(hint.url || '')).trim().slice(0, 100); out.reason = 'composer-visible-401'; }
      return out;
    }
    if (hint) {
      out.state = 'expired'; out.reason = 'http-401';
      out.evidence = ('401 ' + String(hint.url || '')).trim().slice(0, 100);
      return out;
    }
    return out;
  }

  /**
   * 每次轮询调用：状态迁移时自动开关增强。
   * 返回 { running, changed, master, autoArmed }
   */
  /**
   * v1.9.4 页面进展指纹（停更自愈用）：消息区文本剔除「已处理 X 分 Y 秒 / 共用时 X 分 Y 秒」计时器后的长度+哈希。
   * 正常运行时每出现新步骤、新消息、新审批面板指纹都会变；豆包桌面端偶发「仍显示运行中，但聊天流不再更新、
   * 授权审批面板也挂不出来」时指纹长时间不变 —— 守护进程据此重载页面重建会话。
   */
  function pageProgressSig() {
    var sc = null;
    try { sc = document.querySelector('[class*="v_list_scroller"]') || document.querySelector('[data-testid="message-list"]') || document.getElementById('transcript'); } catch (e) { sc = null; }
    if (!sc) return '';
    var txt = '';
    try { txt = String(sc.textContent || ''); } catch (e) { txt = ''; }
    // v1.10.11：剔除豆Flow自己注入的分叉按钮文字（避免按钮异步出现/消失让进展指纹抖动）
    txt = txt.replace(/⑂\s*从此分叉/g, '');
    // v1.10.1：把「已处理/共用时/用时」后面的完整计时串（含「X 小时 Y 分 Z 秒」）整体归一，避免小时数残留或秒数未剔除
    txt = txt.replace(/(已处理|共用时|用时)\s*\d+\s*(?:小时|时|分钟|分|秒)(?:\s*\d+\s*(?:分钟|分|秒))?(?:\s*\d+\s*秒)?/g, '$1#').replace(/\s+/g, ' ');
    var h = 5381;
    for (var i = 0; i < txt.length; i++) h = ((h << 5) + h + txt.charCodeAt(i)) >>> 0;
    return txt.length + ':' + h;
  }

  function autoEnhanceTick(extRunningTasks) {
    var r = detectRunning(extRunningTasks);
    var changed = false;
    var cnt = countRunningTasks();
    // v1.9.4：每轮顺带产出待确认队列快照（供守护进程汇总到 /api/state 与策略判断）；
    // 自动化任务运行中同样视为忙碌 —— 自动切换绝不打断正在生成的会话或正在执行的任务
    var q = scanPendingQueue({ expand: false, throttleDeep: true, busy: pageRunSignal() > 0 || (typeof extRunningTasks === 'number' && extRunningTasks > 0) });
    var ticking = liveElapsedTicking();
    var base = { master: state.master, autoArmed: state.autoArmed, autoPaused: !!state.autoPaused, count: cnt.count, pending: cnt.pending, queue: q.items.slice(0, 20), queueBusy: q.busy, progress: pageProgressSig(), liveTicking: ticking, currentBusy: currentChatBusy(ticking) };
    // v1.10.18：自动还原观察窗（15s）到期自动关闭；窗内若又冒出授权弹窗由 findAllowCandidate 救回放行
    if (state.autoPaused && Date.now() - (state.pausedAt || 0) > 15000) {
      state.autoPaused = false;
      state.pausedAt = 0;
    }
    // v1.10.18 结束滞回：连续 3 轮（约 1.2~1.5s）无运行信号才认定任务结束。
    // 真机长任务工具等待段会出现 2 秒级「停止按钮消失 + 计时停住 + 授权卡尚未渲染」抖动，
    // 旧实现立刻还原 master=false，随后弹出的授权卡片被静默漏放。
    if (!r && state.running) {
      state.idleTicks = (state.idleTicks || 0) + 1;
      if (state.idleTicks < 3) {
        return Object.assign({ running: true, changed: false, holding: true }, base);
      }
    } else if (r) {
      state.idleTicks = 0;
    }
    if (r === state.running) return Object.assign({ running: r, changed: false }, base);
    state.running = r;
    if (r) {
      // 开始运行：自动开关开启、用户未手动关闭、且当前不是全开 → 快照当前设置并全开
      if (state.autoOnRun && !state.userOff && !isAllOn()) {
        state.prev = { master: state.master, rules: {} };
        Object.keys(state.rules).forEach(function (k) { state.prev.rules[k] = state.rules[k]; });
        setAllRules(true);
        state.autoArmed = true;
        state.autoPaused = false;
        state.pausedAt = 0;
        addLog('info', '检测到任务/项目开始运行：已自动开启增强（全自动放行）');
        changed = true;
      }
    } else if (state.autoArmed) {
      // 运行结束且当前全开是自动触发的 → 还原到自动开启前的设置（默认全关）
      var pv = state.prev || { master: false, rules: {} };
      state.master = !!pv.master;
      Object.keys(state.rules).forEach(function (k) { state.rules[k] = !!(pv.rules && pv.rules[k]); });
      state.autoArmed = false;
      state.autoPaused = true;       // v1.10.18：进入放行救援观察窗（非用户手动关闭）
      state.pausedAt = Date.now();
      state.prev = null;
      addLog('info', '任务/项目已结束：已自动还原增强设置');
      changed = true;
    }
    if (changed) {
      persist();
      syncLocalDom();
      if (panel && panel.classList.contains('open') && ui.tab === 'enhance') {
        try { renderActive(); } catch (e) { /* ignore */ }
      }
    }
    // v1.10.18：base 在函数入口构造，状态翻转后必须刷新再返回，
    // 否则守护审计与待确认队列策略拿到的是上一轮的 master（长期误显示 running=true master=false）。
    base.master = state.master;
    base.autoArmed = state.autoArmed;
    base.autoPaused = !!state.autoPaused;
    return Object.assign({ running: r, changed: changed }, base);
  }

  function markAuto(rule, text) {
    state.stats.autoAllowed++;
    state.stats.lastAutoAt = Date.now();
    state.stats.lastAutoText = String(text || '').slice(0, 80);
    addLog('auto', '⚡ 自动放行 [' + rule + ']：' + state.stats.lastAutoText);
    persist();
    syncLocal();
    return true;
  }

  /** 异常中断续接：找「继续生成 / 重试」按钮（带中断/错误上下文） */
  function findContinueCandidate() {
    var btns = document.querySelectorAll('button, [role="button"]');
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      if (b.closest('#dbflow-host')) continue;
      if (!isVisible(b)) continue;
      var label = labelOf(b);
      if (!/^(继续|继续生成|重试|重新生成|Continue)$/i.test(label)) continue;
      var r = b.getBoundingClientRect();
      var ctxEl = b.closest('[data-interrupted], .interrupted, .stream-error, [data-error]');
      var text = '';
      if (ctxEl) text = (ctxEl.innerText || '').replace(/\s+/g, ' ').slice(0, 120);
      else {
        var p = b.parentElement;
        if (p) text = (p.innerText || '').replace(/\s+/g, ' ').slice(0, 120);
      }
      if (/interrupted|stream-error|data-error/.test('') && !ctxEl) {
        // 无上下文标记时，只接受「继续生成/重试」文案本身，避免误点普通按钮
      }
      lastContEl = b;
      return {
        label: label, text: text || label,
        background: (typeof document !== 'undefined' && document.visibilityState === 'hidden'),
        x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2)
      };
    }
    return null;
  }

  /** 上一次找到的「继续生成」按钮是否还在页面上（用于验证点击是否真的生效） */
  function continueCandidateStillThere() {
    var el = lastContEl;
    if (el && el.isConnected) {
      try { if (isVisible(el)) return true; } catch (e) { /* ignore */ }
    }
    return !!findContinueCandidate();
  }

  /**
   * 直接对「继续生成 / 重试」按钮派发 DOM 点击事件（不依赖坐标与窗口焦点）。
   * 用于页面在后台（非前台/被遮挡/最小化）时 CDP 坐标点击不生效的兜底。
   */
  function clickContinueCandidateDom() {
    var el = lastContEl;
    if (!el || !el.isConnected) return false;
    try { if (el.scrollIntoView) el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (e) { /* ignore */ }
    try { if (el.focus) el.focus(); } catch (e) { /* ignore */ }
    try { realPointerClick(el); return true; } catch (e) { /* ignore */ }
    try { el.click(); return true; } catch (e) { /* ignore */ }
    return false;
  }

  function markAutoContinue(text) {
    addLog('auto', '↻ 自动续接：' + String(text || '').slice(0, 60));
    return true;
  }

  /* ============ v1.8.3 任务停下自动追问继续执行 ============
   * 场景：豆包完成一小节就回复用户（一回复就停了）、或手机端误碰停止生成，
   * 页面上没有「继续生成 / 重试」按钮，只能由我们发一句「继续执行」把任务接起来。
   * 只在「任务窗口」内工作：最近 TASK_WINDOW_MS 内检测到过运行信号，
   * 且自动行为被允许（任务/项目运行时自动开启，或手动开启总开关；手动关闭则停用）。
   * 多重护栏防止把普通聊天变成无限追问：回复静止 / 未完成语义 / 同条只追一次 /
   * 单轮任务次数上限 / 发送后冷却 / 用户正在输入或存在弹窗时不动。
   */
  var TASK_WINDOW_MS = 180000;
  var RESUME_STOP_RE = /(已停止|停止生成|生成已停止|任务已停止|用户中止|已中断|中断了|取消生成|stopped|interrupted|cancelled|canceled)/i;
  var RESUME_PENDING_RE = /(接下来|下一步|下面继续|我继续|继续完成|稍后继续|未完待续|需要我继续|是否继续|要我继续|第一部分|这一节|本节|先做|我将继续|继续处理|继续执行|continue)/i;
  var RESUME_DONE_RE = /(全部完成|已完成全部|已全部完成|任务完成|完成啦|以上就是|总结如下|到此结束|已经全部|all done|completed)/i;
  // v1.10.8：只认「明确要求真人做物理/设备操作，且该操作阻塞任务继续」的回复。
  // 旧版用「真人/断电/锁屏/等你」等孤立词一票否决并锁定整轮，长任务总结、文件名、
  // 否定句（「不是断电或蓝屏」）都会误伤，导致需要继续执行的任务不再追问。
  var RESUME_MANUAL_ACTION_RE = /(断电|上电|拔(掉|下|出)?\s*(电源|数据线|充电线|USB|网线)|插(上|回|入)?\s*(电源|数据线|充电线|USB|网线)|长按\s*(电源|开机|复位|音量)\s*键|按(一下|下)?\s*(电源|开机|复位)\s*键|手动\s*(开机|关机|重启|断电|上电|解锁|插拔|操作)|解锁\s*(手机|屏幕|屏锁|设备)|(打开|解开)\s*(手机|屏幕)\s*锁|到\s*现场\s*(操作|处理|确认|断电|上电|重启|检查)|人工\s*(现场)?\s*(操作|干预|处理|确认)|(重启|恢复)\s*(路由器|光猫|设备|手机)|重新\s*(插拔|连接)\s*(电源|数据线|USB|网线)|(开启|打开)\s*(WiFi|Wi-Fi|无线网|WLAN|蓝牙)|重新\s*连接\s*(WiFi|Wi-Fi|设备|ADB)|设备\s*(离线|掉线|未连接|无响应|不可达))/i;
  var RESUME_MANUAL_BLOCK_RE = /(无法继续|不能继续|才(能|会)继续|再(继续|告诉我|通知我|回复|试)|之后(再|继续)|完成后(再|告诉|通知)|等你(处理|操作|确认|完成后|弄好)|请(你|先|手动|到现场)|需要(你|真人|人工)|必须由|阻塞|卡在|停在这里|连不上|连接不上|连接不到|let me know|then (tell|notify)|so i can continue|unable to continue|can'?t continue|cannot continue)/i;
  var RESUME_MANUAL_EN_RE = /(power (off|on|cycle)|unplug|replug|hold (the )?(power|reset) button|unlock (the )?(phone|screen|device)|screen is locked|enable (wifi|wi-fi)|on[- ]?site (action|intervention)|manual(ly)? (power|restart|unplug|unlock|intervention))/i;
  var RESUME_MANUAL_NEG_RE = /(不是|并非|无需|不需要|不用|未发现|排除|没有|非硬件|已经解决|已恢复)/i;

  /** 是否属于「等真人现场操作」的回复；custom 为增强页里用户补充的逗号分隔关键词 */
  function isManualHardwareReply(text, custom) {
    var raw = String(text || '');
    // 忽略引号内引用与文件名（如搜索词 "vivo | 未解锁 | 锁屏"、日志文件名）
    var t = raw.replace(/[「『"“][^」』"”]{0,120}[」』"”]/g, ' ')
      .replace(/\b[\w\\/.:一-龥-]+\.(md|txt|zip|json|js|csv|log|png|jpg|docx?|xlsx?)\b/gi, ' ');
    var m = RESUME_MANUAL_ACTION_RE.exec(t);
    if (m && RESUME_MANUAL_BLOCK_RE.test(t)) {
      // 动作词附近若是否定语境（「不是断电或蓝屏」），不算现场阻塞
      var before = t.slice(Math.max(0, m.index - 16), m.index);
      var after = t.slice(m.index + m[0].length, m.index + m[0].length + 16);
      if (!RESUME_MANUAL_NEG_RE.test(before) && !RESUME_MANUAL_NEG_RE.test(after)) return true;
    }
    if (RESUME_MANUAL_EN_RE.test(t) && RESUME_MANUAL_BLOCK_RE.test(t)) return true;
    var words = String(custom || '').split(/[,，;；\n]/);
    for (var i = 0; i < words.length; i++) {
      var w = words[i].trim();
      if (w && raw.toLowerCase().indexOf(w.toLowerCase()) !== -1) return true;
    }
    return false;
  }

  /** 任务进度卡片（「已处理 11 分 53 秒 核对部署相关状态 ⑂ 从此分叉」），不是实质回复正文 */
  function isProgressCard(m) {
    if (!m || m.role !== 'assistant') return false;
    var t = String(m.text || '').replace(/⑂\s*从此分叉/g, '').replace(/\s+/g, ' ').trim();
    return /^(已处理|共用时|已用时|处理中)\s*\d+\s*(小时|分钟|分|秒|时)/.test(t) && t.length <= 90;
  }

  /** 穿透进度卡片，取最近一条有正文的助手回复；遇到用户消息则停止（新任务无更早回复） */
  function lastSubstantiveAssistant(latest) {
    if (!isProgressCard(latest)) return latest;
    var nodes = document.querySelectorAll('[data-message-role], .message-item');
    for (var i = nodes.length - 1; i >= 0; i--) {
      var n = nodes[i];
      if (n.closest && n.closest('#dbflow-host')) continue;
      var role = n.getAttribute('data-message-role') || (n.classList && n.classList.contains('assistant') ? 'assistant' : 'user');
      if (role !== 'assistant') break;
      var text = String(n.innerText || n.textContent || '').replace(/⑂\s*从此分叉/g, '').replace(/\s+/g, ' ').trim();
      if (!text) continue;
      if (!isProgressCard({ role: role, text: text })) return { role: role, text: text };
    }
    return null;
  }
  var resumeState = {
    lastRunning: false, activeUntil: 0, fellAt: 0,
    sends: 0, sig: '', sigSince: 0, sentSig: '', lastSendAt: 0,
    pendingPhrase: '', pendingAt: 0,
    manualBlocked: false, manualSig: ''
  };

  function lastTranscriptMessage() {
    var nodes = document.querySelectorAll('[data-message-role], .message-item');
    for (var i = nodes.length - 1; i >= 0; i--) {
      var n = nodes[i];
      if (n.closest && n.closest('#dbflow-host')) continue;
      var role = n.getAttribute('data-message-role') || (n.classList && n.classList.contains('assistant') ? 'assistant' : 'user');
      // v1.9.6：剔除我们注入的分叉按钮文案，避免污染回复结尾判断（问号/半截符号等）
      var text = String(n.innerText || n.textContent || '').replace(/⑂\s*从此分叉/g, '').replace(/\s+/g, ' ').trim();
      if (!text) continue;
      return { role: role, text: text };
    }
    return null;
  }

  function messageSig(m) {
    if (!m) return '';
    return m.role + '|' + m.text.length + '|' + m.text.slice(0, 120) + '|' + m.text.slice(-120);
  }

  function resumeAllowed() {
    // 用户手动关闭总开关后不再自动追问；任务运行时自动开启或手动开启时允许
    return !state.userOff && (!!state.autoOnRun || !!state.master);
  }

  /** 守护进程每轮调用：判断此刻是否需要代发一句「继续执行」。返回候选或 null */
  function findResumeCandidate(cfg) {
    cfg = cfg || {};
    var now = Date.now();
    var running = detectRunning();
    if (running) {
      if (!resumeState.lastRunning && now - resumeState.lastSendAt > 30000) {
        resumeState.sends = 0;        // 新一轮任务开始，重置追问次数
        resumeState.sentSig = '';
      }
      resumeState.lastRunning = true;
      resumeState.activeUntil = now + TASK_WINDOW_MS;
      resumeState.sigSince = 0;
      resumeState.manualBlocked = false;   // 新一轮任务开始，解除上一轮的现场等待锁定
      resumeState.manualSig = '';
      return null;
    }
    if (resumeState.lastRunning) { resumeState.fellAt = now; resumeState.lastRunning = false; }

    var idleMs = Math.min(60000, Math.max(2000, Number(cfg.idleSec || 8) * 1000));
    var maxPerTask = Math.min(10, Math.max(1, Number(cfg.maxPerTask) || 3));
    if (!cfg.enabled || !resumeAllowed()) return null;
    if (now > resumeState.activeUntil) return null;           // 不在任务窗口

    // ★ 需真人到现场操作硬件：立即锁定本轮任务，绝不追问「继续执行」，避免无限循环。
    //   返回一次 skip 供守护进程写「等待真人现场操作」审计；之后静默，直到用户发新消息
    //   或新一轮任务运行信号出现才解除锁定。
    var mLatest = lastTranscriptMessage();
    var mSub = mLatest && mLatest.role === 'assistant' ? lastSubstantiveAssistant(mLatest) : null;
    if (mLatest && mLatest.role === 'user') {
      resumeState.manualBlocked = false;   // 用户自己回复了（例如现场操作完成）
      resumeState.manualSig = '';
    } else if (mLatest && mLatest.role === 'assistant' && isManualHardwareReply(mSub ? mSub.text : mLatest.text, cfg.skipWords)) {
      var mSig = messageSig(mLatest);
      if (!resumeState.manualBlocked || resumeState.manualSig !== mSig) {
        resumeState.manualBlocked = true;
        resumeState.manualSig = mSig;
        return { skip: true, reason: 'manual-hardware', text: (mSub ? mSub.text : mLatest.text).slice(0, 160), sig: mSig, sends: resumeState.sends };
      }
      return null;
    } else if (resumeState.manualBlocked) {
      // v1.10.8：旧版误判会锁死整轮；新回复已不是现场阻塞时自动解锁
      resumeState.manualBlocked = false;
      resumeState.manualSig = '';
    }

    if (getComposerText().trim()) return null;                // 用户正在输入
    if (probeAuthDialog()) return null;                       // 有弹窗先交给自动放行
    if (findContinueCandidate()) return null;                 // 交给「异常中断自动续接」
    if (resumeState.sends >= maxPerTask) return null;
    if (now - resumeState.lastSendAt < idleMs * 2) return null;

    var last = lastSubstantiveAssistant(lastTranscriptMessage());
    if (!last || last.role !== 'assistant') return null;      // 最近一条实质回复必须是助手消息
    var sig = messageSig(last);
    if (sig !== resumeState.sig) { resumeState.sig = sig; resumeState.sigSince = now; return null; }
    if (!resumeState.sigSince || now - resumeState.sigSince < idleMs) return null;  // 回复静止一段时间
    if (sig === resumeState.sentSig) return null;            // 同一条回复只追问一次

    var text = last.text;
    var reason = '';
    if (RESUME_STOP_RE.test(text)) reason = 'stopped';
    else if (RESUME_PENDING_RE.test(text)) reason = 'partial';
    else if (now - resumeState.fellAt < 90000 && !RESUME_DONE_RE.test(text)) reason = 'run-ended';
    if (!reason) return null;
    return {
      reason: reason, text: text.slice(0, 160), tail: text.slice(-160), len: text.length, sig: sig,
      sends: resumeState.sends + 1, idleSec: idleMs / 1000
    };
  }

  /**
   * 发起追问：复用输入框/发送按钮的真实交互，立即返回（不把守护进程卡在 awaitPromise 上）。
   * 真实豆包里 sendMessage 可能返回 Promise 等发送按钮出现，这里让它在后台自行完成。
   */
  function sendResumeMessage(phrase) {
    var text = String(phrase || '').trim() || '继续执行';
    try {
      var r = sendMessage(text);
      if (r && typeof r.then === 'function') r.catch(function () {});
    } catch (e) {
      return { ok: false, error: (e && e.message) ? e.message : '发送异常' };
    }
    resumeState.pendingPhrase = text;
    resumeState.pendingAt = Date.now();
    return { ok: true, started: true };
  }

  /** 下一轮由守护进程确认：页面里真的出现了这条 user 消息才算成功（不伪造结果） */
  function confirmResumeSent() {
    if (!resumeState.pendingPhrase) return null;
    var m = lastTranscriptMessage();
    var confirmed = !!(m && m.role === 'user' && m.text.indexOf(resumeState.pendingPhrase) !== -1);
    var expired = Date.now() - resumeState.pendingAt > 6000;
    if (!confirmed && !expired) return { pending: true };
    var out = { ok: confirmed, phrase: resumeState.pendingPhrase, expired: expired };
    if (confirmed) {
      resumeState.sentSig = resumeState.sig || '';
      resumeState.sends++;
      resumeState.lastSendAt = Date.now();
      resumeState.sigSince = 0;
      addLog('auto', '↻ 自动追问继续：已发送「' + resumeState.pendingPhrase.slice(0, 30) + '」');
    }
    resumeState.pendingPhrase = '';
    return out;
  }

  function getResumeState() {
    return {
      lastRunning: resumeState.lastRunning, activeUntil: resumeState.activeUntil,
      fellAt: resumeState.fellAt, sends: resumeState.sends, sig: resumeState.sig,
      sentSig: resumeState.sentSig, lastSendAt: resumeState.lastSendAt,
      manualBlocked: resumeState.manualBlocked, manualSig: resumeState.manualSig,
      allowed: resumeAllowed(), taskWindow: Date.now() <= resumeState.activeUntil
    };
  }

  /* ============ 主题接管（v2.2.0：强调色 + 本地壁纸 IndexedDB + 视频隐藏暂停） ============ */

  var WALL_DB = 'dbflow-media';
  var WALL_STORE = 'wallpapers';
  var localWallSeq = 0;
  var localWallUrl = null;
  var localWallStyleEl = null;
  var wallpaperVisHooked = false;

  function ensurePageStyle() {
    if (document.getElementById('dbflow-page-style')) return;
    var s = document.createElement('style');
    s.id = 'dbflow-page-style';
    s.textContent = PAGE_STYLE;
    (document.head || document.documentElement).appendChild(s);
  }

  /* ---- 页面 IndexedDB（只存壁纸二进制，不写入 db.json、不上传） ---- */
  function idbOpenWall() {
    return new Promise(function (resolve, reject) {
      try {
        if (!window.indexedDB) return reject(new Error('IndexedDB unavailable'));
        var req = indexedDB.open(WALL_DB, 1);
        req.onupgradeneeded = function () {
          var db = req.result;
          if (!db.objectStoreNames.contains(WALL_STORE)) db.createObjectStore(WALL_STORE, { keyPath: 'id' });
        };
        req.onsuccess = function () { resolve(req.result); };
        req.onerror = function () { reject(req.error || new Error('IndexedDB open failed')); };
      } catch (e) { reject(e); }
    });
  }

  function idbWallOp(mode, fn) {
    return idbOpenWall().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(WALL_STORE, mode);
        var store = tx.objectStore(WALL_STORE);
        var out;
        try { out = fn(store); } catch (e) { try { db.close(); } catch (e2) { /* ignore */ } reject(e); return; }
        tx.oncomplete = function () { try { db.close(); } catch (e3) { /* ignore */ } resolve(out && typeof out === 'object' && 'result' in out ? out.result : out); };
        tx.onerror = function () { try { db.close(); } catch (e4) { /* ignore */ } reject(tx.error || new Error('IndexedDB tx failed')); };
        tx.onabort = function () { try { db.close(); } catch (e5) { /* ignore */ } reject(tx.error || new Error('IndexedDB tx aborted')); };
      });
    });
  }
  function idbWallGet(id) {
    return idbWallOp('readonly', function (st) { return st.get(id); }).then(function (r) { return r || null; });
  }
  function idbWallPut(rec) { return idbWallOp('readwrite', function (st) { return st.put(rec); }); }
  function idbWallClear() { return idbWallOp('readwrite', function (st) { return st.clear(); }).then(function () { return true; }); }

  function dataUrlToBlob(dataUrl) {
    var s = String(dataUrl || '');
    var m = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+)?(;base64)?,/i.exec(s);
    if (!m) throw new Error('无效的 data URL');
    var body = s.slice(m[0].length);
    var mime = m[1] || 'application/octet-stream';
    if (m[2]) {
      var bin = atob(body);
      var arr = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      return new Blob([arr], { type: mime });
    }
    return new Blob([decodeURIComponent(body)], { type: mime });
  }

  function loadImageFromBlob(blob) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(blob);
      var img = new Image();
      img.onload = function () { resolve({ img: img, url: url }); };
      img.onerror = function () { try { URL.revokeObjectURL(url); } catch (e) { /* ignore */ } reject(new Error('图片解码失败')); };
      img.src = url;
    });
  }

  function canvasToBlob(canvas, type, quality) {
    return new Promise(function (resolve) {
      try {
        if (canvas.toBlob) canvas.toBlob(function (b) { resolve(b || null); }, type, quality);
        else resolve(null);
      } catch (e) { resolve(null); }
    });
  }

  /** 压缩图片：最长边默认 1920px，JPEG 0.82（超 2.5MB 再降到 0.68）；透明区域垫白底 */
  function compressWallpaperBlob(blob, opts) {
    opts = opts || {};
    var maxSide = opts.maxSide || 1920;
    var maxBytes = opts.maxBytes || 2.5 * 1024 * 1024;
    return loadImageFromBlob(blob).then(function (x) {
      try {
        var img = x.img;
        var w = img.naturalWidth || img.width || 1;
        var h = img.naturalHeight || img.height || 1;
        var scale = Math.min(1, maxSide / Math.max(w, h));
        var cw = Math.max(1, Math.round(w * scale));
        var ch = Math.max(1, Math.round(h * scale));
        var canvas = document.createElement('canvas');
        canvas.width = cw; canvas.height = ch;
        var ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('canvas unavailable');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, cw, ch);
        ctx.drawImage(img, 0, 0, cw, ch);
        return canvasToBlob(canvas, 'image/jpeg', 0.82).then(function (out) {
          if (!out) throw new Error('图片压缩失败');
          if (out.size > maxBytes) return canvasToBlob(canvas, 'image/jpeg', 0.68).then(function (o2) { return o2 || out; });
          return out;
        }).then(function (body) { return { blob: body, width: cw, height: ch }; });
      } finally { try { URL.revokeObjectURL(x.url); } catch (e) { /* ignore */ } }
    });
  }

  function newWallId() {
    return 'w-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }

  /* ---- 强调色：写入面板宿主 CSS 变量（面板与页面主题相互独立） ---- */
  function setAccentVars(pal) {
    try {
      var el = (typeof host !== 'undefined' && host) ? host : null;
      if (!el) return;
      if (pal && pal.accent) {
        el.style.setProperty('--dd-accent', pal.accent);
        el.style.setProperty('--dd-accent2', pal.accent2 || pal.accent);
        el.style.setProperty('--dd-accent-fg', pal.accentFg || '#ffffff');
        el.style.setProperty('--dd-fab-shadow', '0 6px 18px ' + (pal.shadow || 'rgba(0,0,0,.35)'));
      } else {
        el.style.removeProperty('--dd-accent');
        el.style.removeProperty('--dd-accent2');
        el.style.removeProperty('--dd-accent-fg');
        el.style.removeProperty('--dd-fab-shadow');
      }
    } catch (e) { /* ignore */ }
  }

  /* ---- 壁纸视频（URL / 本地）：隐藏窗口或最小化时暂停，可见时恢复 ---- */
  function syncWallpaperVideo() {
    var v = document.getElementById('dbflow-wallpaper');
    if (!v || v.tagName !== 'VIDEO') return;
    try {
      if (document.hidden) { v.pause(); return; }
      var p = v.play();
      if (p && typeof p.catch === 'function') p.catch(function () { /* ignore */ });
    } catch (e) { /* ignore */ }
  }
  function ensureWallpaperVisibility() {
    if (wallpaperVisHooked) return;
    wallpaperVisHooked = true;
    try { document.addEventListener('visibilitychange', syncWallpaperVideo); } catch (e) { /* ignore */ }
  }
  function ensureWallpaperVideo(src, isLocal) {
    var el = document.getElementById('dbflow-wallpaper');
    if (!el || el.tagName !== 'VIDEO') {
      if (el) el.remove();
      el = document.createElement('video');
      el.id = 'dbflow-wallpaper';
      el.autoplay = true;
      el.muted = true;
      el.loop = true;
      el.setAttribute('muted', '');
      el.setAttribute('playsinline', '');
      (document.body || document.documentElement).appendChild(el);
    }
    if (src && el.getAttribute('src') !== src) el.setAttribute('src', src);
    if (isLocal) el.setAttribute('data-local', '1'); else el.removeAttribute('data-local');
    syncWallpaperVideo();
    return el;
  }

  function clearLocalWallpaperDom() {
    localWallSeq++;
    if (localWallStyleEl) { try { localWallStyleEl.remove(); } catch (e) { /* ignore */ } localWallStyleEl = null; }
    if (localWallUrl) { try { URL.revokeObjectURL(localWallUrl); } catch (e) { /* ignore */ } localWallUrl = null; }
    var v = document.getElementById('dbflow-wallpaper');
    if (v && v.getAttribute && v.getAttribute('data-local') === '1') { try { v.pause(); } catch (e) { /* ignore */ } v.remove(); }
  }

  function applyLocalWallpaper(local) {
    var seq = ++localWallSeq;
    if (!local || !local.id) { clearLocalWallpaperDom(); return; }
    idbWallGet(local.id).then(function (rec) {
      if (seq !== localWallSeq) return;
      if (!rec || !rec.blob) return;
      var kind = rec.kind === 'video' ? 'video' : 'image';
      var url = URL.createObjectURL(rec.blob);
      if (localWallUrl) { try { URL.revokeObjectURL(localWallUrl); } catch (e) { /* ignore */ } }
      localWallUrl = url;
      if (kind === 'video') {
        if (localWallStyleEl) { localWallStyleEl.remove(); localWallStyleEl = null; }
        ensureWallpaperVideo(url, true);
      } else {
        var v = document.getElementById('dbflow-wallpaper');
        if (v && v.getAttribute('data-local') === '1') { try { v.pause(); } catch (e) { /* ignore */ } v.remove(); }
        if (!localWallStyleEl) {
          localWallStyleEl = document.createElement('style');
          localWallStyleEl.id = 'dbflow-theme-local';
          (document.head || document.documentElement).appendChild(localWallStyleEl);
        }
        localWallStyleEl.textContent = 'html.dd-theme,html.dd-theme body{background-image:url("' + url.replace(/"/g, '\\"') + '") !important;background-size:cover !important;background-position:center !important;background-attachment:fixed !important;}';
      }
    }).catch(function () { /* IndexedDB 不可用或记录缺失：静默回退无壁纸 */ });
  }

  function applyTheme(payload) {
    payload = payload || {};
    ensurePageStyle();
    ensureWallpaperVisibility();
    var styleEl = document.getElementById('dbflow-theme');
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = 'dbflow-theme';
      (document.head || document.documentElement).appendChild(styleEl);
    }
    styleEl.textContent = payload.css || '';
    if (payload.takeOver) document.documentElement.classList.add('dd-theme');
    else document.documentElement.classList.remove('dd-theme');
    setAccentVars(payload.accent || null);

    var old = document.getElementById('dbflow-wallpaper');
    if (payload.video && payload.video.value) {
      clearLocalWallpaperDom();
      ensureWallpaperVideo(payload.video.value, false);
    } else if (payload.local && payload.local.id && payload.takeOver !== false) {
      if (old && old.getAttribute('data-local') !== '1') old.remove();
      applyLocalWallpaper(payload.local);
    } else {
      clearLocalWallpaperDom();
      var stale = document.getElementById('dbflow-wallpaper');
      if (stale) stale.remove();
    }
    return true;
  }

  /* ---- v2.2.0 本地壁纸保存：压缩 → IndexedDB → 只把元信息提交给守护 ---- */
  function putLocalWallpaper(blob, kind, name, meta) {
    kind = kind === 'video' ? 'video' : 'image';
    var id = newWallId();
    var rec = {
      id: id, kind: kind, name: String(name || '').slice(0, 80), bytes: blob.size,
      width: (meta && meta.width) || 0, height: (meta && meta.height) || 0,
      createdAt: Date.now(), blob: blob
    };
    return idbWallClear().then(function () { return idbWallPut(rec); }).then(function () {
      return api('POST', '/api/theme', {
        takeOver: true,
        wallpaper: { type: 'local', value: id, kind: kind, name: rec.name, bytes: rec.bytes, width: rec.width, height: rec.height }
      });
    }).then(function (theme) {
      if (remote) remote.theme = theme;
      return { id: id, kind: kind, bytes: rec.bytes, width: rec.width, height: rec.height };
    });
  }

  function saveLocalWallpaperFile(file) {
    if (!file) return Promise.reject(new Error(L('请选择图片或视频文件', 'Choose an image or video file')));
    var isVideo = /^video\//i.test(file.type || '') || /\.(mp4|webm|mov|m4v)$/i.test(file.name || '');
    if (isVideo) {
      if (file.size > 24 * 1024 * 1024) return Promise.reject(new Error(L('视频文件请控制在 24MB 以内', 'Keep videos under 24MB')));
      return putLocalWallpaper(file, 'video', file.name || 'wallpaper.mp4', {});
    }
    if (!/^image\//i.test(file.type || '')) return Promise.reject(new Error(L('仅支持图片或视频文件', 'Images or videos only')));
    return compressWallpaperBlob(file).then(function (out) {
      return putLocalWallpaper(out.blob, 'image', file.name || 'wallpaper.jpg', { width: out.width, height: out.height });
    });
  }

  function saveLocalWallpaperDataUrl(dataUrl, kind, name) {
    var blob = dataUrlToBlob(dataUrl);
    kind = kind === 'video' ? 'video' : 'image';
    if (kind === 'image') {
      return compressWallpaperBlob(blob).then(function (out) {
        return putLocalWallpaper(out.blob, 'image', name || 'wallpaper.jpg', { width: out.width, height: out.height });
      });
    }
    return putLocalWallpaper(blob, 'video', name || 'wallpaper.mp4', {});
  }

  function clearLocalWallpaper() {
    return idbWallClear().catch(function () { /* ignore */ }).then(function () {
      return api('POST', '/api/theme', { wallpaper: { type: 'none', value: '' } });
    });
  }

  /* ============ v1.9.8 输入辅助：页面侧分组/搜索/排序/变量渲染/导入导出工具 ============
   * 与 server.js 同名纯函数等价；页面脚本不能 require Node 模块，故在此实现。
   */
  var phraseUI = { group: '', q: '', stagedMode: 'newest', stagedQ: '' };

  function pgNormalizeGroup(g) {
    var s = String(g == null ? '' : g).trim().replace(/\s+/g, ' ').slice(0, 20);
    return s || L('默认分组', 'Default group');
  }
  function pgPhraseGroups(phrases) {
    var order = [], counts = {};
    (Array.isArray(phrases) ? phrases : []).forEach(function (p) {
      if (!p || typeof p !== 'object') return;
      var g = pgNormalizeGroup(p.group);
      if (!(g in counts)) { counts[g] = 0; order.push(g); }
      counts[g]++;
    });
    return order.map(function (g) { return { name: g, count: counts[g] }; });
  }
  function pgSearchPhrases(phrases, q, group) {
    var tokens = String(q || '').trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
    var g = group ? pgNormalizeGroup(group) : '';
    return (Array.isArray(phrases) ? phrases : []).filter(function (p) {
      if (!p || typeof p !== 'object') return false;
      if (g && pgNormalizeGroup(p.group) !== g) return false;
      if (!tokens.length) return true;
      var hay = [p.title || '', p.text || '', pgNormalizeGroup(p.group)].join(' ').toLowerCase();
      return tokens.every(function (t) { return hay.indexOf(t) >= 0; });
    });
  }
  function pgRenderPhraseText(text, vars) {
    if (typeof text !== 'string') return text;
    return text.replace(/\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g, function (all, k) {
      return (vars && Object.prototype.hasOwnProperty.call(vars, k)) ? String(vars[k]) : all;
    });
  }
  function pgBuildPhraseVars() {
    var d = new Date();
    var p2 = function (n) { return n < 10 ? '0' + n : '' + n; };
    var wd = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    var acc = ((remote && remote.accounts) || []).find(function (a) { return a && a.active; });
    return {
      date: d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()),
      time: p2(d.getHours()) + ':' + p2(d.getMinutes()),
      weekday: wd[d.getDay()],
      account: acc ? (acc.name || '') : '',
      lastResult: ''
    };
  }
  function pgSortStaged(items, mode) {
    var arr = (Array.isArray(items) ? items : []).slice();
    var m = mode || 'newest';
    arr.sort(function (a, b) {
      if (m === 'oldest') return (a.createdAt || 0) - (b.createdAt || 0);
      if (m === 'conversation') {
        var ca = String(a.conversation || ''), cb = String(b.conversation || '');
        if (ca !== cb) return ca.localeCompare(cb);
        return (b.createdAt || 0) - (a.createdAt || 0);
      }
      return (b.createdAt || 0) - (a.createdAt || 0);
    });
    return arr;
  }
  function pgSearchStaged(items, q) {
    var tokens = String(q || '').trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
    if (!tokens.length) return Array.isArray(items) ? items.slice() : [];
    return (Array.isArray(items) ? items : []).filter(function (s) {
      if (!s || typeof s !== 'object') return false;
      var hay = [s.text || '', s.conversation || ''].join(' ').toLowerCase();
      return tokens.every(function (t) { return hay.indexOf(t) >= 0; });
    });
  }
  function pgDownloadJson(name, obj) {
    try {
      var blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url; a.download = name; document.body.appendChild(a); a.click();
      setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 1000);
      return true;
    } catch (e) { return false; }
  }

  /* ============ v1.9.9 模型标签：页面侧标签解析/汇总/筛选（等价 server.js）============ */
  var modelUI = { tag: '', decision: null, editId: '' };

  function pgNormalizeModelTag(t) {
    return String(t == null ? '' : t).trim().replace(/^#+/, '').replace(/\s+/g, ' ').slice(0, 12);
  }
  function pgParseModelTags(input) {
    var parts = Array.isArray(input) ? input.slice() : String(input == null ? '' : input).split(/[,，\s]+/);
    var out = [], seen = {};
    for (var i = 0; i < parts.length && out.length < 6; i++) {
      var tag = pgNormalizeModelTag(parts[i]);
      if (tag && !seen[tag]) { seen[tag] = 1; out.push(tag); }
    }
    return out;
  }
  function pgModelTagList(models) {
    var order = [], counts = {};
    (Array.isArray(models) ? models : []).forEach(function (m) {
      if (!m || typeof m !== 'object') return;
      var tags = Array.isArray(m.tags) ? m.tags : pgParseModelTags(m.tags || '');
      tags.forEach(function (t) {
        var tag = pgNormalizeModelTag(t);
        if (!tag) return;
        if (!(tag in counts)) { counts[tag] = 0; order.push(tag); }
        counts[tag]++;
      });
    });
    return order.map(function (t) { return { name: t, count: counts[t] }; });
  }
  function pgFilterModelsByTag(models, tag) {
    var t = pgNormalizeModelTag(tag);
    var arr = Array.isArray(models) ? models.slice() : [];
    if (!t) return arr;
    return arr.filter(function (m) {
      var tags = (m && Array.isArray(m.tags)) ? m.tags : pgParseModelTags(m && m.tags);
      return tags.some(function (x) { return pgNormalizeModelTag(x) === t; });
    });
  }

  /* ============ 增强：输入框按钮（暂存 / 快捷短语）+ 分叉按钮 ============ */

  var composerBar = null;

  function enhanceComposer() {
    if (!remote) return;
    var on = remote.enhance && (remote.enhance.stagedPrompt || remote.enhance.quickPhrases);
    var composer = findComposer();
    if (!on || !composer) {
      if (composerBar) { composerBar.remove(); composerBar = null; }
      return;
    }
    if (composerBar && composerBar.isConnected) return;
    var bar = document.createElement('div');
    bar.id = 'dbflow-composer-bar';
    bar.style.cssText = 'position:fixed;z-index:2147483646;display:flex;gap:6px;font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;';
    if (remote.enhance.stagedPrompt) {
      var b1 = document.createElement('button');
      b1.textContent = L('暂存', 'Stage');
      b1.title = L('把当前草稿暂存到待发送队列', 'Stage the current draft into the send queue');
      b1.setAttribute('aria-label', b1.title);
      b1.style.cssText = 'font-size:11px;padding:3px 9px;border-radius:7px;border:1px solid #3c4759;background:#1c2230;color:#c9d3e3;cursor:pointer;';
      b1.addEventListener('click', function () {
        var text = getComposerText().trim();
        if (!text) { toast(L('草稿为空，无需暂存', 'Draft is empty')); return; }
        api('POST', '/api/staged', { action: 'push', text: text, conversation: location.pathname }).then(function () {
          clearComposer();
          toast(L('已暂存 ', 'Staged ') + text.length + L(' 字，可在面板「增强」里发送', ' chars — send from the Auth panel'));
          loadRemote(true).then(function () { if (ui.tab === 'enhance') renderActive(); }).catch(function () {});
        }).catch(function (e) { toast(L('暂存失败：', 'Stage failed: ') + e.message); });
      });
      bar.appendChild(b1);
    }
    if (remote.enhance.quickPhrases) {
      var b2 = document.createElement('button');
      b2.textContent = L('快捷语', 'Phrases');
      b2.setAttribute('aria-label', L('快捷短语菜单', 'Quick phrases menu'));
      b2.style.cssText = 'font-size:11px;padding:3px 9px;border-radius:7px;border:1px solid #3c4759;background:#1c2230;color:#c9d3e3;cursor:pointer;';
      b2.addEventListener('click', function (e) {
        e.stopPropagation();
        showPhraseMenu(b2);
      });
      bar.appendChild(b2);
    }
    (document.body || document.documentElement).appendChild(bar);
    composerBar = bar;
    positionComposerBar();
  }

  function positionComposerBar() {
    if (!composerBar) return;
    var c = findComposer();
    if (!c) { composerBar.style.display = 'none'; return; }
    var r = c.getBoundingClientRect();
    composerBar.style.display = 'flex';
    composerBar.style.left = Math.max(8, r.left - 4) + 'px';
    composerBar.style.top = Math.max(8, r.top - 30) + 'px';
  }

  var phraseMenu = null;
  function showPhraseMenu(anchor) {
    if (phraseMenu) { phraseMenu.remove(); phraseMenu = null; return; }
    var phrases = (remote && remote.phrases) || [];
    var menu = document.createElement('div');
    menu.id = 'dbflow-phrase-menu';
    menu.style.cssText = 'position:fixed;z-index:2147483647;background:#161b24;border:1px solid #2a3240;border-radius:10px;padding:6px;min-width:180px;max-width:260px;max-height:220px;overflow:auto;box-shadow:0 12px 34px rgba(0,0,0,.5);font-family:-apple-system,"PingFang SC",sans-serif;';
    var r = anchor.getBoundingClientRect();
    menu.style.left = Math.max(8, r.left) + 'px';
    menu.style.top = Math.max(8, r.top - 8) + 'px';
    menu.style.transform = 'translateY(-100%)';
    if (!phrases.length) {
      var empty = document.createElement('div');
      empty.textContent = L('还没有快捷短语，去面板「增强」添加', 'No quick phrases yet — add them in the Auth panel');
      empty.style.cssText = 'font-size:11px;color:#8b95a7;padding:6px 8px;';
      menu.appendChild(empty);
    }
    phrases.forEach(function (p) {
      var item = document.createElement('button');
      item.textContent = p.title || p.text;
      item.title = p.text;
      item.style.cssText = 'display:block;width:100%;text-align:left;border:none;background:transparent;color:#e6e9ef;font-size:11.5px;padding:6px 8px;border-radius:7px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-family:inherit;';
      item.addEventListener('mouseenter', function () { item.style.background = '#232b39'; });
      item.addEventListener('mouseleave', function () { item.style.background = 'transparent'; });
      item.addEventListener('click', function () {
        var cur = getComposerText();
        // v1.9.8：插入前渲染变量（日期/时间/星期/账号）；未知变量原样保留
        var rendered = pgRenderPhraseText(p.text, pgBuildPhraseVars());
        setComposerText(rendered + (cur ? '\n' + cur : ''));
        menu.remove(); phraseMenu = null;
        var c = findComposer(); if (c) c.focus();
      });
      menu.appendChild(item);
    });
    document.body.appendChild(menu);
    phraseMenu = menu;
    setTimeout(function () {
      var off = function (ev) { if (menu && !menu.contains(ev.target)) { menu.remove(); phraseMenu = null; document.removeEventListener('mousedown', off, true); } };
      document.addEventListener('mousedown', off, true);
    }, 0);
  }

  /** 在助手消息上加「分叉」按钮（增强页 sessionFork 开启时） */
  function enhanceForkButtons() {
    if (!remote || !remote.enhance || !remote.enhance.sessionFork) return;
    ensurePageStyle();
    var nodes = document.querySelectorAll('[data-message-role="assistant"]');
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (n.querySelector('.dd-fork-btn')) continue;
      (function (node) {
        var btn = document.createElement('button');
        btn.className = 'dd-fork-btn';
        btn.textContent = L('⑂ 从此分叉', '⑂ Fork here');
        btn.title = L('复制到这条回复为止的对话，在新会话里继续', 'Copy the conversation up to this reply into a new chat');
        btn.setAttribute('aria-label', btn.title);
        btn.addEventListener('click', function (e) {
          e.stopPropagation();
          var all = getTranscript();
          var idx = -1;
          var allNodes = Array.prototype.slice.call(document.querySelectorAll('[data-message-role], .message-item'));
          var pos = allNodes.indexOf(node);
          var seen = 0;
          var collected = [];
          for (var k = 0; k < allNodes.length; k++) {
            if (allNodes[k].closest('#dbflow-host')) continue;
            collected.push({ role: allNodes[k].getAttribute('data-message-role') || 'user', text: (allNodes[k].innerText || '').trim() });
            if (k === pos) break;
          }
          api('POST', '/api/sessions', { action: 'fork', messages: collected }).then(function () {
            toast(L('已在新会话中分叉（保留到该回复为止的内容）', 'Forked into a new chat (up to this reply)'));
          }).catch(function (err) { toast(L('分叉失败：', 'Fork failed: ') + err.message); });
        });
        node.appendChild(btn);
      })(n);
    }
  }

  /* ============ 面板 UI ============ */

  function L(zh, en) { return ui.lang === 'en' ? en : zh; }

  var host = document.createElement('div');
  host.id = 'dbflow-host';
  host.setAttribute('data-dbflow', '1');
  host.setAttribute('role', 'region');
  host.setAttribute('aria-label', L('豆Flow 控制面板', 'DBFlow control panel'));
  host.style.cssText = 'position:fixed;right:18px;bottom:18px;z-index:2147483647;';

  var shadow = host.attachShadow({ mode: 'open' });
  var styleEl = document.createElement('style');
  styleEl.textContent = CSS_TEXT;
  shadow.appendChild(styleEl);

  var wrap = mk('div', 'dd-wrap');
  var panel = mk('div', 'dd-panel');
  panel.id = 'dbflow-panel';
  panel.setAttribute('role', 'region');
  panel.setAttribute('aria-label', L('豆Flow 面板', 'DBFlow panel'));

  var head = mk('div', 'dd-head');
  var titleBox = mk('div', 'dd-title');
  titleBox.appendChild(mk('span', 'dd-name', '豆Flow'));
  var verBadge = mk('span', 'dd-badge', 'v' + VERSION);
  titleBox.appendChild(verBadge);
  var headPills = mk('div', 'dd-pills');
  headPills.setAttribute('data-el', 'pills');
  var hbtns = mk('div', 'dd-hbtns');
  var closeBtn = mk('button', 'dd-hbtn dd-close', '✕');
  closeBtn.setAttribute('title', L('收起面板 (Esc)', 'Close panel (Esc)'));
  closeBtn.setAttribute('aria-label', L('收起面板', 'Close panel'));
  hbtns.appendChild(closeBtn);
  head.appendChild(titleBox);
  head.appendChild(headPills);
  head.appendChild(hbtns);
  panel.appendChild(head);

  // 顶部提示条（UAC 待人工确认 / 离线）
  var alertBar = mk('div', 'dd-alert');
  alertBar.setAttribute('data-el', 'alert');
  alertBar.setAttribute('role', 'status');
  panel.appendChild(alertBar);

  var tabBar = mk('div', 'dd-tabs');
  tabBar.setAttribute('role', 'tablist');
  tabBar.setAttribute('aria-label', L('功能分组', 'Feature groups'));
  panel.appendChild(tabBar);

  var subBar = mk('div', 'dd-subtabs');
  subBar.setAttribute('role', 'tablist');
  subBar.setAttribute('aria-label', L('分组页面', 'Group pages'));
  panel.appendChild(subBar);

  var body = mk('div', 'dd-body');
  body.id = 'dbflow-body';
  body.setAttribute('role', 'tabpanel');
  body.setAttribute('aria-label', L('面板内容', 'Panel content'));
  panel.appendChild(body);

  var toastStack = mk('div', 'dd-toast-stack');
  toastStack.setAttribute('role', 'status');
  toastStack.setAttribute('aria-live', 'polite');
  toastStack.setAttribute('aria-relevant', 'additions');
  panel.appendChild(toastStack);
  dom.headPills = headPills;
  dom.alertBar = alertBar;
  dom.subBar = subBar;
  dom.toastStack = toastStack;

  // 「选择登录方式」对话框（对齐 WorkDaddy），默认隐藏
  var loginModal = mk('div', 'dd-login-modal');
  loginModal.setAttribute('role', 'dialog');
  loginModal.setAttribute('aria-modal', 'true');
  loginModal.setAttribute('aria-labelledby', 'dd-login-title');
  loginModal.style.cssText = 'display:none;position:fixed;inset:0;z-index:2147483000;align-items:center;justify-content:center;background:rgba(0,0,0,.5);padding:16px;';
  loginModal.innerHTML =
    '<div class="dd-login-card" role="document" style="width:100%;max-width:320px;background:#1c2230;border:1px solid #3a4354;border-radius:14px;padding:18px 18px 14px;box-shadow:0 18px 50px rgba(0,0,0,.6);">' +
      '<div id="dd-login-title" style="font-size:14px;font-weight:700;color:#e6e9ef;margin-bottom:12px">' + L('选择登录方式', 'Choose sign-in mode') + '</div>' +
      '<label style="display:flex;gap:10px;align-items:flex-start;padding:10px;border:1px solid #3a4354;border-radius:10px;margin-bottom:8px;cursor:pointer">' +
        '<input type="radio" name="dd-login-mode" value="fakeExit" checked style="margin-top:3px">' +
        '<span style="display:block"><b style="font-size:12.5px;color:#e6e9ef">' + L('假退出（推荐）', 'Soft exit (recommended)') + '</b>' +
        '<small style="display:block;color:#8b95a7;font-size:11px;line-height:1.5;margin-top:3px">' + L('不让当前账号登录身份过期：先备份当前登录态，再退出到登录页登录新账号，之后可随时切回旧账号。', 'Backs up the current session first so it never expires, then signs out to the login page. You can switch back anytime.') + '</small></span>' +
      '</label>' +
      '<label style="display:flex;gap:10px;align-items:flex-start;padding:10px;border:1px solid #2a3240;border-radius:10px;margin-bottom:14px;cursor:pointer">' +
        '<input type="radio" name="dd-login-mode" value="incognito" style="margin-top:3px">' +
        '<span style="display:block"><b style="font-size:12.5px;color:#e6e9ef">' + L('无痕登录', 'Incognito sign-in') + '</b>' +
        '<small style="display:block;color:#8b95a7;font-size:11px;line-height:1.5;margin-top:3px">' + L('不退出当前账号：在无痕窗口完成新账号授权后，回来点「备份当前账号」收录即可。', 'Keeps the current account signed in. Authorize the new account in a private window, then come back and back it up.') + '</small></span>' +
      '</label>' +
      '<div style="display:flex;justify-content:flex-end;gap:8px">' +
        '<button class="dd-btn dd-sm" data-act="login-cancel">' + L('取消', 'Cancel') + '</button>' +
        '<button class="dd-btn dd-sm dd-primary" data-act="login-confirm">' + L('确定', 'OK') + '</button>' +
      '</div>' +
    '</div>';
  shadow.appendChild(loginModal);
  dom.loginModal = loginModal;
  a11yAnnotate(loginModal);

  var lastModalFocus = null;
  function openLoginModal() {
    lastModalFocus = document.activeElement;
    loginModal.style.display = 'flex';
    var first = loginModal.querySelector('input[name="dd-login-mode"]');
    try { if (first && first.focus) first.focus(); } catch (e) { /* ignore */ }
  }
  function closeLoginModal() {
    loginModal.style.display = 'none';
    try { if (lastModalFocus && lastModalFocus.focus) lastModalFocus.focus(); } catch (e) { /* ignore */ }
  }

  // 缩放控件：左上角斜向手柄 + 左边缘 + 上边缘（面板贴右下角，向左上扩展）
  var resizeHandle = mk('div', 'dd-resize');
  resizeHandle.setAttribute('title', L('拖动调整面板大小', 'Drag to resize panel'));
  resizeHandle.setAttribute('role', 'separator');
  resizeHandle.setAttribute('aria-label', L('调整面板大小', 'Resize panel'));
  var edgeL = mk('div', 'dd-edge-l');
  edgeL.setAttribute('role', 'separator');
  edgeL.setAttribute('aria-label', L('调整面板宽度', 'Resize panel width'));
  var edgeT = mk('div', 'dd-edge-t');
  edgeT.setAttribute('role', 'separator');
  edgeT.setAttribute('aria-label', L('调整面板高度', 'Resize panel height'));
  panel.appendChild(resizeHandle);
  panel.appendChild(edgeL);
  panel.appendChild(edgeT);
  dom.panel = panel;
  // 恢复上次保存的尺寸
  var savedSize = loadPanelSize();
  if (savedSize) applyPanelSize(savedSize.w, savedSize.h);
  try {
    var cachedUpdate = JSON.parse(localStorage.getItem('dbflow_update_info') || 'null');
    if (cachedUpdate && cachedUpdate.checkedAt) ui.updateInfo = cachedUpdate;
  } catch (e) { /* ignore */ }

  var fab = mk('button', 'dd-fab');
  fab.setAttribute('title', L('豆Flow · 点击展开面板（按住可拖动）', 'DBFlow · click to open panel (hold to drag)'));
  fab.setAttribute('aria-label', L('豆Flow 面板', 'DBFlow panel'));
  fab.setAttribute('aria-expanded', 'false');
  fab.setAttribute('aria-controls', 'dbflow-panel');
  fab.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="8" width="16" height="11" rx="3"/><path d="M12 4v4M8 13h.01M16 13h.01"/></svg>' +
    '<span class="dd-fab-dot"></span><span class="dd-fab-badge">!</span><span class="dd-fab-n">0</span>';
  dom.fab = fab;

  wrap.appendChild(panel);
  wrap.appendChild(fab);
  shadow.appendChild(wrap);

  loginModal.addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('[data-act]') : null;
    if (!b) {
      if (e.target === loginModal) closeLoginModal();
      return;
    }
    var act = b.getAttribute('data-act');
    if (act === 'login-cancel') { closeLoginModal(); return; }
    if (act === 'login-confirm') {
      var picked = loginModal.querySelector('input[name="dd-login-mode"]:checked');
      var mode = picked ? picked.value : 'fakeExit';
      closeLoginModal();
      var nm2 = (body.querySelector('#dd-acc-name') || {}).value || '';
      api('POST', '/api/accounts', { action: 'login', mode: mode, name: nm2.trim() || undefined })
        .then(function (r) {
          toast(r.message || L('已切换登录方式', 'Sign-in mode applied'));
          setTimeout(loadRemote, 400);
        })
        .catch(function (err) { toast(L('失败：', 'Failed: ') + (err && err.message ? err.message : err)); });
      return;
    }
  });

  tabBar.addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('.dd-tab') : null;
    if (!b) return;
    var g = b.getAttribute('data-group');
    var t = b.getAttribute('data-tab');
    if (g) {
      var gg = null;
      for (var i = 0; i < NAV_GROUPS.length; i++) if (NAV_GROUPS[i].key === g) gg = NAV_GROUPS[i];
      if (!gg) return;
      t = groupOf(ui.tab) === g ? ui.tab : gg.tabs[0];
    }
    if (!t) return;
    ui.tab = t;
    renderTabs();
    renderHead();
    if (!remote) {
      loadRemote().then(function () { renderHead(); renderActive(); }).catch(function () { renderHead(); renderActive(); });
    } else renderActive();
  });

  subBar.addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('.dd-subtab') : null;
    if (!b) return;
    var t = b.getAttribute('data-tab');
    if (!t) return;
    ui.tab = t;
    renderTabs();
    renderHead();
    if (!remote) {
      loadRemote().then(function () { renderHead(); renderActive(); }).catch(function () { renderHead(); renderActive(); });
    } else renderActive();
  });

  /* ---------- 悬浮球可拖动（v1.10 位置记忆 + 还原；面板越界自动夹紧在视口内） ---------- */
  var FAB_MARGIN = 6;
  var FAB_DEFAULT_RIGHT = 18, FAB_DEFAULT_BOTTOM = 18;
  var FAB_POS_KEY = 'dbflow_fab_pos_v1';
  var fabDrag = null;
  var fabDraggedAt = 0;
  function fabViewport() { return { w: window.innerWidth || 0, h: window.innerHeight || 0 }; }
  function clampFabPos(pos) {
    var vp = fabViewport();
    var r = Math.round(Number(pos && pos.right));
    var b = Math.round(Number(pos && pos.bottom));
    if (!isFinite(r) || !isFinite(b)) return { right: FAB_DEFAULT_RIGHT, bottom: FAB_DEFAULT_BOTTOM };
    var size = (fab && fab.offsetWidth) || 46;
    var maxR = Math.max(FAB_MARGIN, vp.w - size - FAB_MARGIN);
    var maxB = Math.max(FAB_MARGIN, vp.h - size - FAB_MARGIN);
    return { right: Math.max(FAB_MARGIN, Math.min(maxR, r)), bottom: Math.max(FAB_MARGIN, Math.min(maxB, b)) };
  }
  function loadFabPos() {
    try {
      var raw = localStorage.getItem(FAB_POS_KEY);
      if (!raw) return null;
      var p = JSON.parse(raw);
      return (p && typeof p === 'object') ? p : null;
    } catch (e) { return null; }
  }
  function saveFabPos(pos) {
    try {
      if (pos) localStorage.setItem(FAB_POS_KEY, JSON.stringify(pos));
      else localStorage.removeItem(FAB_POS_KEY);
    } catch (e) { /* ignore */ }
  }
  function applyFabPos() {
    var saved = loadFabPos();
    if (saved) {
      var p = clampFabPos(saved);
      host.style.right = p.right + 'px';
      host.style.bottom = p.bottom + 'px';
    } else {
      host.style.right = FAB_DEFAULT_RIGHT + 'px';
      host.style.bottom = FAB_DEFAULT_BOTTOM + 'px';
    }
    host.style.left = '';
    host.style.top = '';
  }
  function resetPanelPlacement() {
    if (!panel) return;
    panel.style.position = '';
    panel.style.left = '';
    panel.style.top = '';
    panel.style.right = '';
    panel.style.bottom = '';
  }
  /** 面板默认在球上方并右对齐（flex 布局）；球被拖到靠上/靠左时越界改为 fixed 定位并夹紧在视口内 */
  function placePanel() {
    if (!panel || !panel.classList.contains('open')) { resetPanelPlacement(); return; }
    resetPanelPlacement();
    var pr = panel.getBoundingClientRect();
    var fr = fab.getBoundingClientRect();
    var vp = fabViewport(), m = 8, gap = 10;
    if (pr.top >= m && pr.left >= m && pr.right <= vp.w - m) return;
    var w = pr.width, h = pr.height;
    var top = fr.top - gap - h;
    if (top < m) top = fr.bottom + gap;                         // 上方放不下 → 放到球下方
    if (top + h > vp.h - m) top = Math.max(m, vp.h - m - h);    // 下方也放不下 → 夹在视口内
    var left = fr.right - w;
    if (left < m) left = Math.max(m, Math.min(fr.left, vp.w - m - w));
    if (left + w > vp.w - m) left = Math.max(m, vp.w - m - w);
    panel.style.position = 'fixed';
    panel.style.left = Math.round(left) + 'px';
    panel.style.top = Math.round(top) + 'px';
    panel.style.right = 'auto';
    panel.style.bottom = 'auto';
  }
  function resetFabPos() {
    saveFabPos(null);
    applyFabPos();
    if (panel.classList.contains('open')) placePanel();
  }
  function getFabPos() {
    var saved = loadFabPos();
    return { custom: !!saved, saved: saved || null, right: host.style.right, bottom: host.style.bottom };
  }
  function onFabPointerDown(e) {
    if (!e) return;
    if (e.pointerType === 'mouse' && typeof e.button === 'number' && e.button !== 0) return;
    var r = fab.getBoundingClientRect();
    fabDrag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, dx: e.clientX - r.left, dy: e.clientY - r.top, moved: false };
    try { if (fab.setPointerCapture && e.pointerId !== undefined) fab.setPointerCapture(e.pointerId); } catch (e2) { /* 合成事件无捕获 */ }
  }
  function onFabPointerMove(e) {
    if (!fabDrag || !e) return;
    if (fabDrag.id !== undefined && e.pointerId !== undefined && e.pointerId !== fabDrag.id) return;
    var mx = e.clientX - fabDrag.sx, my = e.clientY - fabDrag.sy;
    if (!fabDrag.moved && Math.abs(mx) + Math.abs(my) < 5) return;
    if (!fabDrag.moved) { fabDrag.moved = true; wrap.classList.add('dd-fab-dragging'); }
    var vp = fabViewport(), size = fab.offsetWidth || 46, m = FAB_MARGIN;
    var left = Math.max(m, Math.min(Math.max(m, vp.w - size - m), e.clientX - fabDrag.dx));
    var top = Math.max(m, Math.min(Math.max(m, vp.h - size - m), e.clientY - fabDrag.dy));
    host.style.left = '';
    host.style.top = '';
    host.style.right = Math.round(vp.w - (left + size)) + 'px';
    host.style.bottom = Math.round(vp.h - (top + size)) + 'px';
    if (panel.classList.contains('open')) placePanel();
  }
  function endFabDrag() {
    if (!fabDrag) return;
    var moved = fabDrag.moved;
    fabDrag = null;
    wrap.classList.remove('dd-fab-dragging');
    if (!moved) return;
    fabDraggedAt = Date.now();
    try {
      var r = fab.getBoundingClientRect(), vp = fabViewport();
      saveFabPos(clampFabPos({ right: vp.w - r.right, bottom: vp.h - r.bottom }));
      applyFabPos();
    } catch (e2) { /* ignore */ }
    if (panel.classList.contains('open')) placePanel();
  }
  fab.addEventListener('pointerdown', onFabPointerDown);
  document.addEventListener('pointermove', onFabPointerMove, true);
  document.addEventListener('pointerup', endFabDrag, true);
  document.addEventListener('pointercancel', endFabDrag, true);
  applyFabPos();

  function closePanel() {
    if (!panel.classList.contains('open')) return false;
    panel.classList.remove('open');
    fab.setAttribute('aria-expanded', 'false');
    resetPanelPlacement();
    try { if (fab.focus) fab.focus(); } catch (e) { /* ignore */ }
    return true;
  }
  function openPanel() {
    panel.classList.add('open');
    fab.setAttribute('aria-expanded', 'true');
    placePanel();
    loadRemote(true).then(function () { renderHead(); renderTabs(); renderActive(); placePanel(); }).catch(function () { renderHead(); renderTabs(); renderActive(); placePanel(); });
    api('POST', '/api/events', { name: 'panel-open' }).catch(function () {});
  }
  fab.addEventListener('click', function () {
    if (Date.now() - fabDraggedAt < 350) return; // 拖动松手不当作点击
    if (panel.classList.contains('open')) closePanel();
    else openPanel();
  });
  closeBtn.addEventListener('click', closePanel);

  // Esc 优先关闭登录对话框，其次收起面板（焦点归还悬浮球）
  function onDocKeydown(e) {
    if (disposed) return;
    if (e.key !== 'Escape' && e.keyCode !== 27) return;
    if (dom.loginModal && dom.loginModal.style.display !== 'none' && dom.loginModal.style.display !== '') {
      closeLoginModal();
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (closePanel()) {
      e.preventDefault();
      e.stopPropagation();
    }
  }
  document.addEventListener('keydown', onDocKeydown, true);

  /* ---------- 面板拖拽缩放 ----------
   * 面板锚定在视口右下角：向左拖 = 变宽，向上拖 = 变高。
   * 用 pointer 事件统一鼠标 / 触摸；拖动时禁止选中文本，松手后持久化尺寸。
   */
  function beginResize(mode, e) {
    if (!dom.panel) return;
    e.preventDefault();
    e.stopPropagation();
    var rect = dom.panel.getBoundingClientRect();
    var startX = e.clientX, startY = e.clientY;
    var startW = rect.width, startH = rect.height;
    var curW = startW, curH = startH;
    document.documentElement.classList.add('dd-resizing');
    function onMove(ev) {
      var dx = ev.clientX - startX; // 向左为负
      var dy = ev.clientY - startY; // 向上为负
      if (mode === 'corner' || mode === 'left') curW = startW - dx;
      if (mode === 'corner' || mode === 'top') curH = startH - dy;
      applyPanelSize(curW, curH);
    }
    function onUp() {
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
      document.removeEventListener('pointercancel', onUp);
      document.documentElement.classList.remove('dd-resizing');
      var finalRect = dom.panel.getBoundingClientRect();
      savePanelSize(finalRect.width, finalRect.height);
    }
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
    document.addEventListener('pointercancel', onUp);
  }
  resizeHandle.addEventListener('pointerdown', function (e) { beginResize('corner', e); });
  edgeL.addEventListener('pointerdown', function (e) { beginResize('left', e); });
  edgeT.addEventListener('pointerdown', function (e) { beginResize('top', e); });

  /* ---------- 状态推导 / 头部 / 徽标 / 外观 ---------- */

  function taskCount() {
    var rt = (remote && remote.runtime) || {};
    var page = Number(rt.pageRunningCount);
    // 兼容旧守护进程：没有 pageRunningCount 字段时退回旧的布尔口径
    if (!isFinite(page) || page < 0) page = rt.pageRunning ? 1 : 0;
    return (Number(rt.runningTasks) || 0) + page;
  }
  function uacInfo() {
    var u = (remote && (remote.uac || remote.manualPending)) || null;
    if (!u) return { pending: false, since: 0, lastError: '' };
    return { pending: !!(u.pending || u.uac), since: u.since || 0, lastError: u.lastError || '' };
  }
  function isOnline() { return !!(remote && !remoteError); }
  function autoModeInfo() {
    if (uacInfo().pending) return { key: 'manual', zh: '待人工确认', en: 'Needs manual confirm', cls: 'warn' };
    var r = state.rules;
    var allOn = state.master && Object.keys(r).every(function (k) { return r[k]; });
    if (allOn && state.autoArmed) return { key: 'running', zh: '运行中自动全开', en: 'Auto full-on (running)', cls: 'ok' };
    if (allOn) return { key: 'manual-on', zh: '已手动开启', en: 'Manually on', cls: 'ok' };
    if (state.master) return { key: 'partial', zh: '部分规则开启', en: 'Partial rules on', cls: 'ok' };
    if (state.autoOnRun) return { key: 'standby', zh: '待命中', en: 'Standby', cls: 'ok' };
    return { key: 'off', zh: '已关闭', en: 'Off', cls: 'muted' };
  }
  function flashFab() {
    var f = dom.fab;
    if (!f) return;
    f.classList.remove('allow');
    void f.offsetWidth;
    f.classList.add('allow');
    clearTimeout(ui.fabFlashTimer);
    ui.fabFlashTimer = setTimeout(function () { try { f.classList.remove('allow'); } catch (e) { /* ignore */ } }, 950);
  }

  function applyUiPrefs() {
    if (!host) return;
    var light = ui.appearance === 'light';
    if (ui.appearance === 'system') {
      try { light = !window.matchMedia('(prefers-color-scheme: dark)').matches; } catch (e) { light = false; }
    }
    host.classList.toggle('dd-light', !!light);
    host.classList.remove('dd-fs-s', 'dd-fs-m', 'dd-fs-l', 'dd-density-compact', 'dd-density-comfortable');
    host.classList.add(ui.fontScale === 0 ? 'dd-fs-s' : (ui.fontScale === 2 ? 'dd-fs-l' : 'dd-fs-m'));
    host.classList.add(ui.density === 'compact' ? 'dd-density-compact' : 'dd-density-comfortable');
  }

  function renderHead() {
    if (!dom.headPills) return;
    var uac = uacInfo();
    var tasks = taskCount();
    var unreadNotices = Number((remote && remote.notifications && remote.notifications.unread) || 0);
    var dg = (remote && remote.doubao) || {};
    var online = isOnline();
    var pills = '';
    pills += '<span class="dd-pill ' + (online ? 'ok' : 'err') + '" title="' + esc(L('守护进程 ' + (online ? '在线' : '离线'), 'Daemon ' + (online ? 'online' : 'offline'))) + '"><span class="dd-dot"></span>' + L('守护', 'Daemon') + '</span>';
    var dgCls = dg.running === true ? 'ok' : (dg.running === false ? 'err' : '');
    var dgTitle = dg.running === true ? L('豆包运行中', 'Doubao running') : (dg.running === false ? L('豆包未运行', 'Doubao not running') : L('豆包状态未知', 'Doubao status unknown'));
    pills += '<span class="dd-pill ' + dgCls + '" title="' + esc(dgTitle) + '"><span class="dd-dot"></span>' + L('豆包', 'Doubao') + '</span>';
    if (uac.pending) {
      pills += '<span class="dd-pill warn" title="' + esc(L('请手动确认 Windows 管理员弹窗（UAC）', 'Please confirm the Windows UAC prompt manually')) + '"><span class="dd-dot"></span>UAC!</span>';
    } else if (tasks > 0) {
      pills += '<span class="dd-pill ok" title="' + esc(L('任务运行中 ×' + tasks, 'Tasks running ×' + tasks)) + '"><span class="dd-dot"></span>' + L('任务×', 'Task×') + tasks + '</span>';
    } else {
      pills += '<span class="dd-pill" title="' + esc(L('当前没有运行中的任务', 'No running tasks')) + '"><span class="dd-dot"></span>' + L('待命', 'Idle') + '</span>';
    }
    dom.headPills.innerHTML = pills;

    // 首次检测到 UAC 待确认时提示一次（面板开着才弹 toast）
    if (uac.pending && !ui._uacWasPending) {
      ui._uacWasPending = true;
      if (panel.classList.contains('open')) toast(L('检测到 Windows 管理员弹窗（UAC），请手动确认！', 'Windows UAC prompt detected — please confirm manually!'));
    } else if (!uac.pending) {
      ui._uacWasPending = false;
    }

    // 顶部提示条
    var alertHtml = '';
    var cls = '';
    var sd = (remote && remote.power && remote.power.shutdown) || {};
    if (!online) {
      alertHtml = L('本地服务未连接：', 'Local API offline: ') + esc(remoteError || '');
      cls = 'err';
    } else if (sd.scheduled) {
      // v1.9：关机/重启倒计时醒目提醒——常驻顶部，带剩余秒数与一键取消，避免"不知不觉被关机"
      var left = Math.max(0, Math.ceil(((sd.at || 0) - Date.now()) / 1000));
      var pAct = sd.action || 'shutdown';
      var pActZh = { shutdown: '关机', restart: '重启', sleep: '睡眠', hibernate: '休眠', lock: '锁屏' }[pAct] || pAct;
      var pActEn = { shutdown: 'shut down', restart: 'restart', sleep: 'sleep', hibernate: 'hibernate', lock: 'lock' }[pAct] || pAct;
      var pReasonZh = { idle: '空闲超时', 'schedule-at': '定时', daily: '每日定时', 'tasks-done': '任务结束', 'page-tasks-done': '页面任务结束', manual: '手动' }[sd.reason] || sd.reason || '';
      var pReasonEn = { idle: 'idle timeout', 'schedule-at': 'scheduled', daily: 'daily schedule', 'tasks-done': 'tasks finished', 'page-tasks-done': 'page task finished', manual: 'manual' }[sd.reason] || sd.reason || '';
      alertHtml = '<b class="dd-alert-pulse">⏻</b> ' + L('将在 ', 'Will ') + '<b>' + left + L(' 秒后', 's, ') + L(pActZh, pActEn) + '</b>' +
        (pReasonZh ? L('（', ' (') + esc(L(pReasonZh, pReasonEn)) + L('）', ')') : '') + ' · ' +
        '<button class="dd-alert-cancel" data-act="home-cancel-power">' + L('立即取消', 'Cancel now') + '</button>';
      cls = 'err';
    } else if (uac.pending) {
      alertHtml = L('检测到 Windows 管理员弹窗（UAC），请手动点「是」；不影响自动授权，已暂停关机倒计时。', 'Windows UAC prompt detected: please click Yes manually; auto-allow keeps running and power countdown is paused.');
      cls = 'warn';
    } else if (unreadNotices > 0) {
      alertHtml = L('有 ', 'You have ') + unreadNotices + L(' 条未读通知', ' unread notification(s)') + ' · ' +
        '<button class="dd-alert-cancel" data-act="notify-read-all">' + L('全部已读', 'Mark all read') + '</button>';
      cls = 'warn';
    }
    if (dom.alertBar) {
      dom.alertBar.className = 'dd-alert' + (alertHtml ? ' show ' + cls : '') + (sd.scheduled ? ' dd-power-alert' : '');
      dom.alertBar.innerHTML = alertHtml ? '<span class="dd-alert-txt">' + alertHtml + '</span>' : '';
    }
    renderFab();
  }

  function renderFab() {
    var f = dom.fab;
    if (!f) return;
    var uac = uacInfo();
    var tasks = taskCount();
    var online = isOnline();
    var unread = Number((remote && remote.notifications && remote.notifications.unread) || 0);
    f.classList.toggle('offline', !online);
    f.classList.toggle('run', online && tasks > 0 && !uac.pending);
    f.classList.toggle('warn', online && uac.pending);
    // v1.9.7：通知降级通道——未读通知在悬浮球左上角显示数量角标
    f.classList.toggle('has-notice', online && unread > 0);
    var nb = f.querySelector ? f.querySelector('.dd-fab-n') : null;
    if (nb) nb.textContent = unread > 99 ? '99+' : String(unread);
    var tip = L('豆Flow · 点击展开面板', 'DBFlow · click to open panel');
    if (!online) tip = L('豆Flow · 本地服务离线', 'DBFlow · local API offline');
    else if (uac.pending) tip = L('豆Flow · 请手动确认 Windows 管理员弹窗（UAC）', 'DBFlow · please confirm the Windows UAC prompt manually');
    else if (tasks > 0) tip = L('豆Flow · 任务运行中 ×' + tasks, 'DBFlow · ' + tasks + ' task(s) running');
    else if (unread > 0) tip = L('豆Flow · ' + unread + ' 条未读通知', 'DBFlow · ' + unread + ' unread notification(s)');
    else if (state.running || state.master) tip = L('豆Flow · 增强运行中', 'DBFlow · enhancement active');
    if (unread > 0 && tip.indexOf(L('未读', 'unread')) === -1 && online) tip += L(' · ' + unread + ' 条未读通知', ' · ' + unread + ' unread');
    f.setAttribute('title', tip);
    wrap.classList.toggle('dd-active', online && (uac.pending || tasks > 0 || !!state.master || unread > 0));
  }

  /** 静态容器/控件的无障碍名称随语言同步（v2.3.0） */
  function syncStaticAria() {
    host.setAttribute('aria-label', L('豆Flow 控制面板', 'DBFlow control panel'));
    panel.setAttribute('aria-label', L('豆Flow 面板', 'DBFlow panel'));
    tabBar.setAttribute('aria-label', L('功能分组', 'Feature groups'));
    if (subBar) subBar.setAttribute('aria-label', L('分组页面', 'Group pages'));
    if (body) body.setAttribute('aria-label', L('面板内容', 'Panel content'));
    if (closeBtn) {
      closeBtn.setAttribute('title', L('收起面板 (Esc)', 'Close panel (Esc)'));
      closeBtn.setAttribute('aria-label', L('收起面板', 'Close panel'));
    }
    if (fab) fab.setAttribute('aria-label', L('豆Flow 面板', 'DBFlow panel'));
    if (resizeHandle) resizeHandle.setAttribute('aria-label', L('调整面板大小', 'Resize panel'));
    if (edgeL) edgeL.setAttribute('aria-label', L('调整面板宽度', 'Resize panel width'));
    if (edgeT) edgeT.setAttribute('aria-label', L('调整面板高度', 'Resize panel height'));
    var loginTitle = dom.loginModal && dom.loginModal.querySelector('#dd-login-title');
    if (loginTitle) loginTitle.textContent = L('选择登录方式', 'Choose sign-in mode');
  }

  function renderTabs() {
    if (!tabBar) return;
    syncStaticAria();
    if (ui.classic) {
      tabBar.innerHTML = CLASSIC_TABS.map(function (t) {
        return '<button class="dd-tab' + (ui.tab === t.key ? ' on' : '') + '" role="tab" aria-selected="' + (ui.tab === t.key ? 'true' : 'false') + '" aria-controls="dbflow-body" data-tab="' + t.key + '">' + (ui.lang === 'en' ? t.en : t.zh) + '</button>';
      }).join('');
      if (subBar) { subBar.innerHTML = ''; subBar.classList.remove('show'); }
      a11yAnnotate(tabBar);
      return;
    }
    var curG = groupOf(ui.tab);
    tabBar.innerHTML = NAV_GROUPS.map(function (g) {
      return '<button class="dd-tab' + (curG === g.key ? ' on' : '') + '" role="tab" aria-selected="' + (curG === g.key ? 'true' : 'false') + '" aria-controls="dbflow-body" data-group="' + g.key + '">' + (ui.lang === 'en' ? g.en : g.zh) + '</button>';
    }).join('');
    var grp = null;
    for (var i = 0; i < NAV_GROUPS.length; i++) if (NAV_GROUPS[i].key === curG) grp = NAV_GROUPS[i];
    var leaves = (grp && grp.tabs) || [];
    if (subBar) {
      if (leaves.length > 1) {
        subBar.classList.add('show');
        subBar.innerHTML = leaves.map(function (k) {
          var lb = TAB_LABELS[k] || [k, k];
          return '<button class="dd-subtab' + (ui.tab === k ? ' on' : '') + '" role="tab" aria-selected="' + (ui.tab === k ? 'true' : 'false') + '" aria-controls="dbflow-body" data-tab="' + k + '">' + (ui.lang === 'en' ? lb[1] : lb[0]) + '</button>';
        }).join('');
      } else {
        subBar.classList.remove('show');
        subBar.innerHTML = '';
      }
    }
    a11yAnnotate(tabBar);
    if (subBar) a11yAnnotate(subBar);
  }

  function renderActive() {
    if (!body) return;
    if (remoteError && !remote) {
      body.innerHTML = '<div class="dd-err">' + L('本地服务未连接：', 'Local API offline: ') + esc(remoteError) + '</div>' +
        '<div class="dd-desc">' + L('确认已运行 ', 'Make sure ') + '<code>dbflow start/attach</code>' + L('，本地 API ', ' is running; local API ') + esc(API_BASE) + '</div>' +
        '<div class="dd-btnrow"><button class="dd-btn dd-primary" data-act="reload">' + L('重试连接', 'Retry connection') + '</button></div>';
      a11yAnnotate(body);
      bindDelegates();
      return;
    }
    if (!remote) { body.innerHTML = '<div class="dd-empty">' + L('加载中…', 'Loading…') + '</div>'; return; }
    var fn = RENDER[ui.tab] || RENDER.home;
    body.innerHTML = fn();
    a11yAnnotate(body);
    bindDelegates();
    if (ui.tab === 'enhance') { syncLocalDom(); renderLocalLogs(); }
    if (ui.tab === 'audit') ensureAudit();
    if (ui.tab === 'privacy') ensurePrivacy();
    if (ui.tab === 'calibrate') ensureCalibrate();
    renderHead();
  }

  /** v2.0.0 隐私中心：读取本机保存内容清单（只含元信息，不含敏感正文） */
  function ensurePrivacy(force) {
    var p = ui.privacy;
    if (p.loading) return;
    if (!force && p.fetchedAt && Date.now() - p.fetchedAt < 3000) return;
    p.loading = true;
    p.error = '';
    api('GET', '/api/privacy/inventory').then(function (r) {
      p.loading = false;
      p.data = r || null;
      p.fetchedAt = Date.now();
      if (ui.tab === 'privacy') renderActive();
    }).catch(function (e) {
      p.loading = false;
      p.error = (e && e.message) ? e.message : String(e);
      p.fetchedAt = Date.now();
      if (ui.tab === 'privacy') renderActive();
    });
  }

  /** 审计中心：按当前筛选读取最近事件（同一时间只发一个请求，短时间不重复拉取） */
  function ensureAudit(force) {
    var a = ui.audit;
    if (a.loading) return;
    if (!force && a.fetchedAt && Date.now() - a.fetchedAt < 3000) return;
    a.loading = true;
    a.error = '';
    var q = '/api/audit?limit=200' + (a.type ? '&type=' + encodeURIComponent(a.type) : '');
    api('GET', q).then(function (r) {
      a.loading = false;
      a.items = (r && r.items) || [];
      a.fetchedAt = Date.now();
      a.error = '';
      if (ui.tab === 'audit') renderActive();
    }).catch(function (e) {
      a.loading = false;
      a.error = (e && e.message) ? e.message : String(e);
      a.fetchedAt = Date.now();
      if (ui.tab === 'audit') renderActive();
    });
  }

  /** 校准中心：调用 /api/calibrate（守护进程让每个已注入页面执行 calibrate()） */
  function ensureCalibrate(force) {
    if (ui.calibrating) return;
    if (!force && ui.calibrate && Date.now() - ui.calibrate.at < 5000) return;
    ui.calibrating = true;
    ui.calibrateError = '';
    api('GET', '/api/calibrate').then(function (r) {
      ui.calibrating = false;
      r = r || {};
      r.at = Date.now();
      ui.calibrate = r;
      if (ui.tab === 'calibrate') renderActive();
    }).catch(function (e) {
      ui.calibrating = false;
      ui.calibrateError = (e && e.message) ? e.message : String(e);
      ui.calibrate = { ok: false, error: ui.calibrateError, at: Date.now(), pages: [] };
      if (ui.tab === 'calibrate') renderActive();
    });
  }

  function bindDelegates() {
    if (body.__ddBound) return;
    body.__ddBound = true;
    body.addEventListener('click', onBodyClick);
    body.addEventListener('change', onBodyChange);
    if (dom.alertBar) dom.alertBar.addEventListener('click', onBodyClick);
  }

  function sw(act, checked, attrs) {
    return '<label class="dd-sw"><input type="checkbox" data-act="' + act + '"' + (attrs || '') + (checked ? ' checked' : '') + '><span class="dd-track"></span></label>';
  }

  /* ---------- 各标签渲染 ---------- */

  function triggerSummary(t) {
    var tr = (t && t.trigger) || {};
    if (tr.type === 'manual') return L('手动', 'Manual');
    if (tr.type === 'interval') return L('每 ', 'Every ') + (tr.minutes || 30) + L(' 分钟', ' min');
    if (tr.type === 'daily') return L('每天 ', 'Daily ') + (tr.time || '');
    if (tr.type === 'weekly') return L('每周 ', 'Weekly ') + ((tr.days || []).join(',')) + ' ' + (tr.time || '');
    if (tr.type === 'monthly') return L('每月 ', 'Monthly ') + (tr.day || 1) + L(' 日 ', ' ') + (tr.time || '');
    if (tr.type === 'event') return L('事件 ', 'Event ') + (tr.event || '');
    return tr.type;
  }

  var RENDER = {};

  function fmtBytes(n) {
    n = Number(n) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1024 / 1024).toFixed(2) + ' MB';
  }

  function auditItemHtml(e) {
    e = e || {};
    var ts = e.ts ? new Date(e.ts) : null;
    var t = ts && !isNaN(ts.getTime()) ? fmtDate(ts.getTime()) : '';
    var warn = /failed$/.test(e.type) || e.type === 'panic-pause' || e.type === 'uac-pending' || e.type === 'login-expired';
    var good = /^auto-(allow|continue)$/.test(e.type) || /^update-/.test(e.type) || e.type === 'panic-resume' || e.type === 'uac-cleared' || e.type === 'login-restored' || e.type === 'account-auto-snapshot';
    var tagCls = warn ? 'warn' : (good ? 'on' : '');
    // v1.9.1 U3：审计可解释——中文可读标签，回答"为什么放行/为什么没点"
    var methodLabel = { dom: L('页面直点', 'DOM click'), mouse: L('鼠标点击', 'Mouse click'), key: L('键盘回车', 'Enter key') };
    var meta = [];
    if (e.rule) meta.push(L('命中规则', 'Rule') + '=' + e.rule);
    if (e.label) meta.push(L('按钮', 'Button') + '「' + e.label + '」');
    if (e.method) meta.push(L('点击方式', 'Method') + '=' + (methodLabel[e.method] || e.method));
    if (e.background) meta.push(L('后台页面', 'Background'));
    if (e.page) meta.push(L('页面', 'Page') + '=' + e.page);
    if (e.reason) meta.push(L('原因', 'Reason') + '=' + e.reason);
    if (e.error) meta.push(L('错误', 'Error') + '=' + String(e.error).slice(0, 80));
    if (e.tried) meta.push(L('已尝试', 'Tried') + '=' + e.tried + L(' 种方式', ' ways'));
    if (e.buttons) meta.push(L('候选按钮', 'Buttons') + '=' + String(e.buttons).slice(0, 120));
    if (e.signal) meta.push(L('页面信号', 'Signal') + '=' + String(e.signal).slice(0, 80));
    if (e.durationMs !== undefined) meta.push(L('耗时', 'Duration') + '=' + e.durationMs + 'ms');
    var body = '';
    if (e.text) body = '<div class="dd-audit-text">' + esc(String(e.text).slice(0, 160)) + '</div>';
    else if (e.note) body = '<div class="dd-audit-text">' + esc(String(e.note).slice(0, 160)) + '</div>';
    return '<div class="dd-audit-item" data-audit-type="' + esc(e.type || '') + '"><div class="dd-audit-top"><span class="dd-time">' + esc(t) + '</span>' +
      '<span class="dd-audit-type">' + esc(auditTypeLabel(e.type)) + '</span>' +
      (tagCls ? '<span class="dd-tag ' + tagCls + '">' + esc(String(e.type || '')) + '</span>' : '') + '</div>' +
      body + (meta.length ? '<div class="dd-audit-meta">' + esc(meta.join(' · ')) + '</div>' : '') + '</div>';
  }

  function homeEventLine(e) {
    e = e || {};
    var ts = e.ts ? new Date(e.ts) : null;
    var t = ts && !isNaN(ts.getTime()) ? fmtTime(ts.getTime()) : '';
    var txt = auditTypeLabel(e.type);
    if (e.rule) txt += ' ' + e.rule;
    if (e.label) txt += ' [' + e.label + ']';
    if (e.method) txt += ' ' + e.method;
    if (e.text) txt += ' · ' + String(e.text).slice(0, 40);
    return '<div class="dd-event"><span class="dd-event-t">' + esc(t) + '</span><span class="dd-event-x">' + esc(txt) + '</span></div>';
  }

  function nextPlanText() {
    var list = (remote && remote.automations) || [];
    var enabled = list.filter(function (t) { return t && t.enabled; });
    var next = 0;
    enabled.forEach(function (t) { if (t.nextRunAt && t.nextRunAt > Date.now() && (!next || t.nextRunAt < next)) next = t.nextRunAt; });
    if (next) return L('下次触发 ', 'Next run ') + fmtDate(next);
    return L('暂无计划触发', 'No scheduled run');
  }

  RENDER.home = function () {
    var mode = autoModeInfo();
    var uac = uacInfo();
    var usage = remote.usage || {};
    var today = (remote.audit && remote.audit.today) || {};
    var recent = (remote.audit && remote.audit.recent) || [];
    var list = remote.automations || [];
    var enabled = list.filter(function (t) { return t && t.enabled; }).length;
    var failed = (Number(today.autoAllowFailed) || 0) + (Number(today.autoContinueFailed) || 0) + (Number(today.autoResumeFailed) || 0) + (Number(today.autoAllowMissed) || 0) + (Number(today.autoShutdownFailed) || 0);
    var pw = remote.power || {};
    var sd = pw.shutdown || {};
    var h = '';

    h += '<div class="dd-grid" data-el="home-cards">';
    // 1) 自动授权
    h += '<div class="dd-scard" data-home="auto"><div class="dd-scard-t">' + L('自动授权', 'Auto-allow') + '</div>' +
      '<div class="dd-scard-v ' + mode.cls + '" data-k="auto-state">' + L(mode.zh, mode.en) + '</div>' +
      '<div class="dd-scard-d" data-k="auto-today">' + L('今日放行 ', 'Allowed today ') + (Number(usage.autoAllows) || 0) + L(' · 续接 ', ' · continued ') + (Number(usage.autoContinues) || 0) + L(' · 追问 ', ' · resumed ') + (Number(usage.autoResumes) || 0) + L(' · 现场待办 ', ' · on-site ') + (Number(today.autoResumeSkipped) || 0) + L(' · 漏检 ', ' · missed ') + (Number(today.autoAllowMissed) || 0) + L(' · 巡检 ', ' · patrol ') + (Number(today.chatPatrol) || 0) + L(' · 关机未生效 ', ' · power failed ') + (Number(today.autoShutdownFailed) || 0) + '</div></div>';
    // 2) 人工待确认
    var uacVal = uac.pending ? L('UAC · 1 项', 'UAC · 1 item') : L('0 项', '0 items');
    var uacDesc = uac.pending ? L('请手动确认 Windows 管理员弹窗', 'Please confirm the Windows UAC prompt manually')
      : L('无 Windows UAC / 手机确认待处理', 'No pending Windows UAC / phone confirmation');
    if (uac.lastError) uacDesc += ' · ' + uac.lastError;
    h += '<div class="dd-scard" data-home="manual"><div class="dd-scard-t">' + L('人工待确认', 'Needs manual') + '</div>' +
      '<div class="dd-scard-v ' + (uac.pending ? 'warn' : 'ok') + '" data-k="manual-count">' + uacVal + '</div>' +
      '<div class="dd-scard-d" data-k="manual-desc">' + esc(uacDesc) + '</div></div>';
    // 3) 今日防护
    h += '<div class="dd-scard" data-home="guard"><div class="dd-scard-t">' + L('今日防护', 'Today guard') + '</div>' +
      '<div class="dd-scard-v ok" data-k="guard-allow">' + L('放行 ', 'Allowed ') + (Number(usage.autoAllows) || 0) + '</div>' +
      '<div class="dd-scard-d" data-k="guard-detail">' + L('续接 ', 'Continued ') + (Number(usage.autoContinues) || 0) + L(' · 失败 ', ' · failed ') + failed + '</div></div>';
    // 4) 自动化与关机（v1.9：显示空闲关机状态 + 真实任务数）
    var planDesc = nextPlanText();
    var idleM = Number(pw.shutdownWhenIdleMinutes) || 0;
    planDesc += idleM > 0 ? ' · ' + L('空闲关机 ', 'idle power ') + idleM + 'min' : ' · ' + L('空闲关机关', 'idle off');
    if (sd.scheduled) {
      var left = Math.max(0, Math.ceil(((sd.at || 0) - Date.now()) / 1000));
      planDesc += ' · ⏻ ' + L('关机倒计时 ', 'power in ') + left + 's';
    }
    h += '<div class="dd-scard" data-home="automation"><div class="dd-scard-t">' + L('自动化', 'Automation') + '</div>' +
      '<div class="dd-scard-v ' + (enabled > 0 ? 'ok' : 'muted') + '" data-k="auto-count">' + L('启用 ', 'Enabled ') + enabled + '/' + list.length + '</div>' +
      '<div class="dd-scard-d" data-k="auto-next">' + esc(planDesc) + '</div></div>';
    // 5) 豆包健康（v1.9.1 R1）：豆包进程在线/离线、累计自愈次数、上次拉起结果、最近检测时间
    var dg = remote.doubao || {};
    var dgRunning = dg.running === true ? L('运行中', 'Running') : (dg.running === false ? L('未运行', 'Offline') : L('未知', 'Unknown'));
    var dgCls = dg.running === true ? 'ok' : (dg.running === false ? 'err' : 'muted');
    var dgDesc = '';
    if (dg.lastCheckAt) dgDesc += L('检测 ', 'check ') + fmtTime(dg.lastCheckAt);
    if (dg.launchCount) dgDesc += ' · ' + L('自愈 ', 'healed ') + dg.launchCount + L(' 次', '×');
    if (dg.lastLaunchAt) {
      dgDesc += ' · ' + L('上次拉起 ', 'last ') + fmtTime(dg.lastLaunchAt) + (dg.lastLaunchOk === false ? L('（失败）', ' (failed)') : L('（成功）', ' (ok)'));
    }
    if (dg.autoRestart === false) dgDesc += ' · ' + L('自动拉起关', 'auto-launch off');
    if (dg.lastError) dgDesc += ' · ' + String(dg.lastError).slice(0, 30);
    h += '<div class="dd-scard" data-home="doubao"><div class="dd-scard-t">' + L('豆包健康', 'Doubao health') + '</div>' +
      '<div class="dd-scard-v ' + dgCls + '" data-k="doubao-state">' + dgRunning + '</div>' +
      '<div class="dd-scard-d" data-k="doubao-detail">' + esc(dgDesc || L('尚未检测', 'Not checked yet')) + '</div></div>';
    // 6) 账号登录态健康（v1.9.5）：已登录 / 登录已失效（失效提示、登录页、401 迹象）/ 待检测 + 检测时间
    var ah = remote.accountHealth || {};
    var ahStatus = ah.status || 'unknown';
    var ahTxt = ahStatus === 'ok' ? L('已登录', 'Signed in') : (ahStatus === 'expired' ? L('登录已失效', 'Login expired') : L('待检测', 'Unknown'));
    var ahCls = ahStatus === 'ok' ? 'ok' : (ahStatus === 'expired' ? 'err' : 'muted');
    var ahDesc = '';
    if (ah.at) ahDesc += L('检测 ', 'checked ') + fmtTime(ah.at);
    if (ah.reason) ahDesc += (ahDesc ? ' · ' : '') + String(ah.reason);
    if (ah.evidence && ahStatus !== 'ok') ahDesc += ' · ' + String(ah.evidence).slice(0, 36);
    if (ah.uid) ahDesc += ' · ' + L('用户 ID ', 'ID ') + String(ah.uid).slice(0, 40);
    if (ahStatus === 'expired') ahDesc += ' · ' + L('请重新登录豆包', 're-login needed');
    h += '<div class="dd-scard" data-home="account"><div class="dd-scard-t">' + L('账号健康', 'Account health') + '</div>' +
      '<div class="dd-scard-v ' + ahCls + '" data-k="account-state">' + ahTxt + '</div>' +
      '<div class="dd-scard-d" data-k="account-detail">' + esc(ahDesc || L('尚未检测', 'Not checked yet')) + '</div></div>';
    h += '</div>';

    // v1.9.7 通知中心：未读 / 免打扰时段状态 + 最近 2 条通知（面板提示；桌面通知失败时的降级通道）
    var ntf = remote.notify || {};
    var nts = remote.notifications || {};
    var nUnread = Number(nts.unread) || 0;
    var nItems = nts.items || [];
    var nDesc;
    if (ntf.enabled === false) nDesc = L('通知总开关已关闭：不弹桌面通知也不记录。', 'Notifications are off: no desktop alerts and nothing recorded.');
    else if (nts.quietActive) nDesc = L('当前处于免打扰时段：只记入面板，不弹桌面通知（UAC / 登录失效等紧急提醒除外）。', 'Quiet hours active: recorded here only, no desktop popup (except urgent UAC / login alerts).');
    else nDesc = L('桌面通知优先；不可用时降级为悬浮球角标与这里的面板提示。', 'Desktop notifications first; falls back to the floating badge and this panel list.');
    h += '<div class="dd-card" data-el="home-notify">' +
      '<div class="dd-row"><div class="dd-col">' +
      '<div class="dd-label">' + L('通知中心', 'Notifications') + (nUnread > 0 ? ' · ' + L('未读 ', 'unread ') + nUnread : '') + (ntf.enabled === false ? ' · ' + L('已关闭', 'off') : '') + '</div>' +
      '<div class="dd-desc">' + nDesc + '</div></div>' +
      '<div class="dd-item-acts">' + (nUnread > 0 ? '<button class="dd-btn dd-sm" data-act="notify-read-all">' + L('全部已读', 'Mark read') + '</button>' : '') +
      '<button class="dd-btn dd-sm" data-act="home-notify">' + L('通知设置', 'Settings') + '</button></div></div>';
    if (nItems.length) {
      nItems.slice(0, 2).forEach(function (n) {
        h += '<div class="dd-item" data-notify-id="' + esc(n.id) + '"><div class="dd-col"><div class="dd-item-title">' + esc(String(n.text || '').slice(0, 90)) + '</div>' +
          '<div class="dd-item-sub">' + fmtTime(n.at) + (n.quiet ? ' · ' + L('免打扰时段', 'quiet hours') : (n.desktop ? ' · ' + L('桌面通知', 'desktop') : ' · ' + L('面板通知', 'panel'))) + (n.read ? ' · ' + L('已读', 'read') : '') + '</div></div></div>';
      });
    } else {
      h += '<div class="dd-empty">' + L('暂无通知', 'No notifications') + '</div>';
    }
    h += '</div>';

    // v1.9.4 多会话待确认队列：列出侧边栏里等授权的会话（可能不在当前会话），一键前往；自动切换策略在「运行」页
    var pq = scanPendingQueue({ expand: true });
    h += '<div class="dd-card" data-el="home-pending-queue"><div class="dd-row"><div class="dd-col">' +
      '<div class="dd-label">' + L('待确认会话队列', 'Pending-confirm queue') + ' · ' + pq.count + '</div>' +
      '<div class="dd-desc">' + (pq.count
        ? L('有会话在等授权（可能不在当前打开的会话里），点「前往」切过去处理；等待最久的排前面。', 'Chats waiting for authorization (maybe not the open one). Click Open to jump; longest waiting first.')
        : L('侧边栏当前没有标记「待确认」的会话。', 'No sidebar chats flagged pending-confirmation.')) + '</div></div>' +
      (pq.count ? '<button class="dd-btn dd-sm" data-act="queue-settings">' + L('切换设置', 'Switch policy') + '</button>' : '') +
      '</div>';
    pq.items.forEach(function (q) {
      var waitTxt = Math.round(q.waitedMs / 1000) + 's';
      h += '<div class="dd-item" data-queue-href="' + esc(q.href) + '"><div class="dd-col">' +
        '<div class="dd-item-title">' + esc(q.title || q.href) + (q.current ? ' <span class="dd-tag on">' + L('当前会话', 'current') + '</span>' : '') + '</div>' +
        '<div class="dd-item-sub">' + L('已等待 ', 'Waiting ') + waitTxt + ' · ' + esc(q.href) + '</div></div>' +
        '<div class="dd-item-acts">' + (q.current ? '' : '<button class="dd-btn dd-sm dd-primary" data-act="queue-jump" data-href="' + esc(q.href) + '">' + L('前往', 'Open') + '</button>') + '</div></div>';
    });
    h += '</div>';

    // v1.9.4：会话资产快捷入口（全文搜索 / 标签 / 收藏 / Markdown 导出）
    var sesTotal = (remote.sessions || []).length;
    h += '<div class="dd-card" data-el="home-sessions"><div class="dd-row"><div class="dd-col">' +
      '<div class="dd-label">' + L('会话资产', 'Sessions') + ' · ' + sesTotal + '</div>' +
      '<div class="dd-desc">' + L('已保存的对话支持全文搜索、标签、收藏与 Markdown 导出。', 'Saved chats support full-text search, tags, favorites and Markdown export.') + '</div></div>' +
      '<button class="dd-btn dd-sm" data-act="home-sessions">' + L('打开会话', 'Open sessions') + '</button></div></div>';

    // v1.9.1 R3：异常聚合告警条——最近 30 分钟内的失败/漏检/未生效事件，一键直达审计
    var issues = (remote.audit && remote.audit.issues) || [];
    var issueCounts = (remote.audit && remote.audit.issueCounts) || {};
    var winMin = (remote.audit && remote.audit.windowMin) || 30;
    if (issues.length) {
      var issueParts = [];
      var issueLabel = {
        'auto-allow-failed': L('放行失败', 'Allow failed'), 'auto-allow-missed': L('授权漏检', 'Missed'),
        'auto-continue-failed': L('续接失败', 'Continue failed'), 'auto-resume-failed': L('追问失败', 'Resume failed'),
        'auto-shutdown-failed': L('关机未生效', 'Power failed'), 'doubao-auto-restart-failed': L('豆包拉起失败', 'Relaunch failed'),
        'guard-selftest': L('自愈自检失败', 'Self-check failed'), 'uac-pending': L('UAC 待确认', 'UAC pending'),
        'login-expired': L('登录失效', 'Login expired')
      };
      Object.keys(issueCounts).forEach(function (k) { issueParts.push((issueLabel[k] || k) + ' ×' + issueCounts[k]); });
      h += '<div class="dd-card dd-card-warn" data-el="home-issue-alert"><div class="dd-row"><div class="dd-col">' +
        '<div class="dd-label">⚠ ' + L('最近 ', 'Last ') + winMin + L(' 分钟有 ', ' min: ') + issues.length + L(' 项异常', ' issues') + '</div>' +
        '<div class="dd-desc">' + esc(issueParts.join(' · ')) + '</div>' +
        '</div><button class="dd-btn dd-sm dd-danger" data-act="home-audit-issue">' + L('查看审计', 'View audit') + '</button></div></div>';
    }

    // v1.9：空闲关机醒目状态条（开启时黄底常驻，一眼可见"这台机器会自动关机"）
    if (idleM > 0) {
      h += '<div class="dd-card dd-card-warn" data-el="home-idle-notice"><div class="dd-row"><div class="dd-col">' +
        '<div class="dd-label">⏻ ' + L('空闲自动关机已开启', 'Idle auto power is ON') + ' · ' + idleM + L(' 分钟', ' min') + '</div>' +
        '<div class="dd-desc">' + L('连续空闲且多次确认无任务后自动关机/重启；随时可在「电脑」页关闭或点顶部横幅取消倒计时', 'Runs after confirmed idle; turn off in Computer tab or cancel via the top banner') + '</div>' +
        '</div></div></div>';
    }

    // 快捷操作
    h += '<div class="dd-note" data-el="home-quick">' + L('快捷操作：', 'Quick actions: ');
    var actBtn = function (act, label, cls) { return '<button class="dd-btn dd-sm ' + (cls || '') + '" data-act="' + act + '">' + label + '</button>'; };
    h += actBtn('home-toggle-auto', (state.master ? L('关闭自动授权', 'Disable auto-allow') : L('开启自动授权', 'Enable auto-allow')), 'dd-primary') + ' ';
    if (sd.scheduled) h += actBtn('home-cancel-power', L('取消关机倒计时', 'Cancel power countdown'), 'dd-danger') + ' ';
    h += actBtn('home-audit', L('审计', 'Audit')) + ' ' + actBtn('home-calibrate', L('自检', 'Self-check')) + ' ' +
      actBtn('home-guard-selftest', L('自愈自检', 'Healing test')) + ' ' + actBtn('home-notify', L('通知设置', 'Notifications')) + '</div>';

    // 最近事件
    h += '<div class="dd-sec">' + L('最近事件', 'Recent events') + '</div>';
    h += '<div class="dd-card" data-el="home-recent"' + (recent.length ? '' : '') + '>';
    if (!recent.length) h += '<div class="dd-empty">' + L('暂无事件记录', 'No events yet') + '</div>';
    else recent.forEach(function (e) { h += homeEventLine(e); });
    h += '</div>';

    // 底部提示（状态检测与 UAC 说明）
    h += '<div class="dd-btnrow"><button class="dd-btn" data-act="uac-check">' + L('立即检查 UAC 状态', 'Check UAC status now') + '</button></div>';
    h += '<div class="dd-note">' + L('UAC（Windows 管理员弹窗）位于系统安全桌面，本工具只检测并提醒、暂停关机倒计时，不会也无法自动点击。', 'Windows UAC runs on the secure desktop: this tool only detects/reminds and pauses power countdown; it never clicks UAC.') + '</div>';
    return h;
  };

  RENDER.audit = function () {
    var a = ui.audit;
    var h = '';
    h += '<div class="dd-chips" style="margin-bottom:8px">';
    AUDIT_FILTERS.forEach(function (f) {
      h += '<button class="dd-chip' + (a.type === f.type ? ' on' : '') + '" data-act="audit-filter" data-type="' + f.type + '">' + L(f.zh, f.en) + '</button>';
    });
    h += '</div>';
    h += '<div class="dd-btnrow"><button class="dd-btn" data-act="audit-reload">' + L('刷新', 'Refresh') + '</button>' +
      '<button class="dd-btn" data-act="audit-export">' + L('导出当前列表', 'Export list') + '</button></div>';
    h += '<div class="dd-sec">' + L('审计事件', 'Audit events') + (a.items.length ? ' (' + a.items.length + ')' : '') + '</div>';
    h += '<div class="dd-card" data-el="audit-list">';
    if (a.error) {
      h += '<div class="dd-err">' + L('读取审计失败：', 'Failed to read audit: ') + esc(a.error) + '</div>' +
        '<div class="dd-btnrow"><button class="dd-btn dd-sm" data-act="audit-reload">' + L('重试', 'Retry') + '</button></div>';
    } else if (a.loading && !a.items.length) {
      h += '<div class="dd-empty">' + L('加载中…', 'Loading…') + '</div>';
    } else if (!a.items.length) {
      h += '<div class="dd-empty">' + L('暂无审计事件。自动放行、自动续接、UAC 与更新校验都会记录在这里。', 'No audit events yet. Auto-allow, auto-continue, UAC and update checks are recorded here.') + '</div>';
    } else {
      a.items.forEach(function (e) { h += auditItemHtml(e); });
    }
    h += '</div>';
    h += '<div class="dd-note">' + L('来源：数据目录 audit/no-disturb.jsonl 尾部最近 200 条（新→旧）；每条含规则、按钮文案、点击方式（dom/mouse/key）与是否后台页面。导出仅含审计元数据。', 'Source: tail of audit/no-disturb.jsonl (latest 200, newest first) with rule, label, method (dom/mouse/key) and background flag.') + '</div>';
    return h;
  };

  RENDER.calibrate = function () {
    var c = ui.calibrate;
    var h = '';
    h += '<div class="dd-btnrow"><button class="dd-btn dd-primary" data-act="cal-reload"' + (ui.calibrating ? ' disabled' : '') + '>' + L('重新校准当前页面', 'Recalibrate pages') + '</button>' +
      '<button class="dd-btn" data-act="cal-copy">' + L('复制诊断包', 'Copy diagnostics') + '</button></div>';
    h += '<div class="dd-note">' + L('校准逐项检查页面 DOM 选择器是否命中（豆包升级改版后先看这里）。诊断包只含选择器命中情况与页面标题，不含账号或对话内容。', 'Checks whether DOM selectors hit on this page. Diagnostics contain selector hits and page title only — no account or chat content.') + '</div>';
    if (ui.calibrating && !c) h += '<div class="dd-empty">' + L('校准中…', 'Calibrating…') + '</div>';
    if (!c) return h;
    if (c.error) { h += '<div class="dd-err">' + esc(c.error) + '</div>'; return h; }
    var pages = c.pages || [];
    if (!pages.length) h += '<div class="dd-empty">' + L('当前没有已注入的页面。', 'No injected page.') + '</div>';
    pages.forEach(function (p) {
      h += '<div class="dd-sec">' + esc(String(p.title || p.url || p.id || L('页面', 'Page')).slice(0, 40)) + ' · ' + (p.okCount || 0) + '/' + (p.total || 0) + '</div>';
      if (p.error) { h += '<div class="dd-card"><div class="dd-err">' + esc(p.error) + '</div></div>'; return; }
      h += '<div class="dd-card">';
      (p.items || []).forEach(function (it) {
        var st = it.state || (it.ok ? 'hit' : (it.optional ? 'idle' : 'miss'));
        var tag = st === 'hit' ? ['hit', L('命中', 'hit')] : (st === 'idle' ? ['idle', L('按需未出现', 'idle')] : ['miss', L('未命中', 'miss')]);
        h += '<div class="dd-cal-item" data-cal-key="' + esc(it.key || '') + '" data-cal-state="' + esc(st) + '"><span class="dd-tag ' + tag[0] + '" style="margin-left:0;flex:none">' + tag[1] + '</span><div class="dd-col"><div class="dd-cal-k">' + esc(it.label || it.key) + (it.count > 1 ? ' ×' + it.count : '') + '</div>' +
          (it.sample ? '<div class="dd-cal-s">' + esc(it.sample) + '</div>' : '') + '</div></div>';
      });
      h += '</div>';
    });
    h += '<div class="dd-note">' + L('「按需未出现」表示该元素只在特定状态出现（运行中 / 弹窗 / 菜单展开），平时缺席属正常。', '"Idle" selectors only exist in certain states (running / dialog / menu open); absent is normal.') + '</div>';
    return h;
  };

  RENDER.enhance = function () {
    var e = remote.enhance || {};
    var r = state.rules;
    var allOn = state.master && Object.keys(r).every(function (k) { return r[k]; });
    var h = '';
    var bannerText, bannerColor, bannerBorder;
    if (uacInfo().pending) {
      bannerText = L('▲ 检测到 Windows 管理员弹窗（UAC）：请手动确认；不影响自动授权，已暂停关机倒计时。', '▲ Windows UAC prompt detected: please confirm manually; auto-allow keeps running and power countdown is paused.');
      bannerColor = '#ffb27a'; bannerBorder = 'rgba(255,178,122,.45)';
    } else if (allOn && state.autoArmed) {
      bannerText = L('● 任务/项目运行中：已自动开启全自动，授权弹窗将自动点「允许」，无需手动操作。', '● Task/project running: full auto enabled automatically, permission dialogs are auto-approved.');
      bannerColor = '#7fe0a6'; bannerBorder = 'rgba(46,204,113,.35)';
    } else if (allOn) {
      bannerText = L('● 全自动已手动开启：授权弹窗将自动点「允许」，无需手动操作。', '● Full auto enabled manually: permission dialogs are auto-approved.');
      bannerColor = '#7fe0a6'; bannerBorder = 'rgba(46,204,113,.35)';
    } else if (state.autoOnRun) {
      bannerText = L('○ 待命中：有任务或项目在运行时将自动开启全自动；平时也可以点下方开关手动开启。', '○ Standby: full auto turns on automatically when a task/project runs; you can also enable it manually below.');
      bannerColor = '#8ab4ff'; bannerBorder = 'rgba(138,180,255,.25)';
    } else {
      bannerText = L('○ 增强已关闭：自动开启已停用，授权弹窗需手动确认。', '○ Enhance is off: permission dialogs need manual confirmation.');
      bannerColor = '#ffb27a'; bannerBorder = 'rgba(255,178,122,.3)';
    }
    h += '<div class="dd-note" data-el="enhance-banner" style="border-color:' + bannerBorder + ';color:' + bannerColor + '">' + bannerText + '</div>';
    h += '<div class="dd-card"><div class="dd-row"><div class="dd-col"><div class="dd-label">' + L('任务/项目运行时自动开启', 'Auto-enable when task/project runs') + '</div><div class="dd-desc">' + L('检测到有任务或项目在运行时自动全开以下规则，结束后还原；平时也可手动开启', 'Auto-enable all rules while a task/project is running, restore when finished') + '</div></div>' + sw('nd-auto', state.autoOnRun) + '</div></div>';
    h += '<div class="dd-card dd-master"><div class="dd-col"><div class="dd-label">' + L('免打扰模式', 'No-disturb mode') + '</div><div class="dd-desc">' + L('总开关：手动开启后一直生效，也受运行自动开启控制', 'Master switch: manual ON stays on; also toggled by auto-run mode') + '</div></div>' +
      sw('nd-master', state.master) + '</div>';

    h += '<div class="dd-card">';
    RULE_DEFS.forEach(function (d) {
      h += '<div class="dd-row"><div class="dd-col"><div class="dd-label">' + L(d.label, d.labelEn || d.key) + '</div><div class="dd-desc">' + L(d.desc, d.descEn || d.key) + '</div></div>' + sw('nd-rule', r[d.key], ' data-rule="' + d.key + '"') + '</div>';
    });
    h += '<div class="dd-btnrow"><button class="dd-btn dd-primary" data-act="nd-all">' + (state.master && Object.keys(r).every(function (k) { return r[k]; }) ? L('全部关闭', 'Disable all') : L('全部开启', 'Enable all')) + '</button>' +
      '<button class="dd-btn" data-act="nd-clear">' + L('清空记录', 'Clear logs') + '</button></div>';
    h += '<div class="dd-stats" data-el="stats">' + L('已自动放行 ', 'Auto-allowed ') + state.stats.autoAllowed + L(' 次', '') + '</div>';
    h += '<div class="dd-logs" data-el="logs"></div>';
    h += '</div>';

    // 放行黑名单（绝不自动允许）
    h += '<div class="dd-sec">' + L('放行黑名单（绝不自动允许）', 'Never auto-allow list') + '</div>';
    h += '<div class="dd-card" data-el="blocklist">';
    h += '<div class="dd-desc">' + L('弹窗上下文包含以下任一关键词时，即使规则命中或总开关开启也不会自动点「允许」（不区分大小写）。', 'If the dialog text contains any keyword below, it is never auto-approved even when rules or master are on (case-insensitive).') + '</div>';
    if (!state.block.length) h += '<div class="dd-empty">' + L('暂无黑名单关键词', 'No blocked keywords yet') + '</div>';
    state.block.forEach(function (b, i) {
      h += '<div class="dd-item" style="margin-top:6px"><div class="dd-col"><div class="dd-item-sub" style="color:var(--dd-txt2)">' + esc(b) + '</div></div>' +
        '<div class="dd-item-acts"><button class="dd-btn dd-sm dd-danger" data-act="block-del" data-idx="' + i + '" aria-label="' + esc(L('移除黑名单关键词', 'Remove keyword')) + '">✕</button></div></div>';
    });
    h += '<div class="dd-inline"><input class="dd-inp" id="dd-block-input" placeholder="' + L('例如：手机确认 / 支付 / 转账', 'e.g. phone confirm / payment') + '" style="margin-top:0"><button class="dd-btn dd-sm dd-primary" data-act="block-add">' + L('添加', 'Add') + '</button></div>';
    h += '</div>';

    h += '<div class="dd-sec">' + L('其他增强', 'More') + '</div>';
    h += '<div class="dd-card">';
    var rows = [
      ['autoContinue', L('异常中断自动续接', 'Auto-continue interrupted reply'), L('检测到「继续生成/重试」按钮时自动点击（由守护进程执行）', 'Auto-click Continue/Retry when reply is interrupted')],
      ['autoResume', L('任务停下自动追问继续', 'Auto-resume stopped task'), L('完成一小节就回复、或手机端误碰停止时自动发一句「继续执行」；需真人现场操作硬件时不会追问', 'Send a "keep going" message when a task stops; never when a human on-site action is required')],
      ['crossChatPatrol', L('跨会话待确认巡检', 'Cross-chat pending patrol'), L('侧边栏有「待确认」会话时自动点开该会话并放行授权卡片，处理完切回；解决卡片藏在未打开会话里导致的漏放行', 'Auto-open sidebar chats flagged pending-confirmation, allow their auth card, then return')],
      ['sessionFork', L('会话分支按钮', 'Fork button on replies'), L('在每条助手回复旁加「从此分叉」，复制到该回复并开新会话', 'Add a Fork button on each assistant reply')],
      ['stagedPrompt', L('暂存提示词', 'Staged prompts'), L('输入框旁加「暂存」按钮，草稿进待发送队列', 'Stage composer drafts into a queue')],
      ['quickPhrases', L('快捷短语', 'Quick phrases'), L('输入框旁加「快捷语」菜单，一键插入常用语', 'Quick-insert saved phrases next to composer')],
      ['autoCopyOnSwitch', L('切换账号时复制会话', 'Copy sessions on account switch'), L('切换账号后自动把关键会话接续到新账号', 'Continue key sessions after switching account')]
    ];
    rows.forEach(function (row) {
      h += '<div class="dd-row"><div class="dd-col"><div class="dd-label">' + row[1] + '</div><div class="dd-desc">' + row[2] + '</div></div>' +
        sw('enh-toggle', !!e[row[0]], ' data-key="' + row[0] + '"') + '</div>';
    });
    h += '</div>';

    // v1.9.4 多会话待确认队列：清单 + 自动切换策略（默认关闭；等待秒数；最短切换间隔；不打断生成中会话）
    var pqE = scanPendingQueue({ expand: true });
    var qWait = Number(e.pendingQueueWaitSec) || 20;
    var qIntv = Number(e.pendingQueueMinIntervalSec) || 30;
    h += '<div class="dd-sec">' + L('待确认会话队列', 'Pending-confirm queue') + ' (' + pqE.count + ')</div>';
    h += '<div class="dd-card" data-el="queue-config">';
    h += '<div class="dd-desc">' + L('侧边栏里标「待确认」的会话会列在这里。打开自动切换后，某会话连续等待超过设定秒数仍无人处理才自动切过去（默认关闭；两次切换至少间隔设定秒数；当前会话正在生成或自动化任务运行中绝不切换）。', 'Chats flagged pending-confirmation in the sidebar are listed here. With auto-switch on, a chat is opened only after waiting longer than the set seconds (off by default, rate-limited, and never while the current chat is generating or a task is running).') + '</div>';
    if (pqE.count) {
      pqE.items.forEach(function (q) {
        var waitTxt = Math.round(q.waitedMs / 1000) + 's';
        h += '<div class="dd-item" data-queue-href="' + esc(q.href) + '"><div class="dd-col"><div class="dd-item-title">' + esc(q.title || q.href) + (q.current ? ' <span class="dd-tag on">' + L('当前会话', 'current') + '</span>' : '') + '</div>' +
          '<div class="dd-item-sub">' + L('已等待 ', 'Waiting ') + waitTxt + ' · ' + esc(q.href) + '</div></div>' +
          '<div class="dd-item-acts">' + (q.current ? '' : '<button class="dd-btn dd-sm dd-primary" data-act="queue-jump" data-href="' + esc(q.href) + '">' + L('前往', 'Open') + '</button>') + '</div></div>';
      });
    } else {
      h += '<div class="dd-empty">' + L('当前没有待确认会话', 'No pending-confirm chats now') + '</div>';
    }
    h += '<div class="dd-row"><div class="dd-col"><div class="dd-label">' + L('连续等待后自动切换会话', 'Auto-switch after waiting') + '</div><div class="dd-desc">' + L('默认关闭；仅在免打扰总开关开启、且当前会话空闲时生效', 'Off by default; only when the master switch is on and the current chat is idle') + '</div></div>' +
      sw('enh-toggle', !!e.pendingQueueAuto, ' data-key="pendingQueueAuto"') + '</div>';
    h += '<div class="dd-inline" style="margin-top:6px"><span class="dd-desc" style="flex:1">' + L('等待秒数 / 最短切换间隔秒', 'Wait sec / min interval sec') + '</span>' +
      '<input class="dd-inp" id="dd-queue-wait" type="number" min="5" max="600" value="' + qWait + '" style="width:64px;margin-top:0">' +
      '<input class="dd-inp" id="dd-queue-interval" type="number" min="10" max="3600" value="' + qIntv + '" style="width:64px;margin-top:0">' +
      '<button class="dd-btn dd-sm dd-primary" data-act="queue-save">' + L('保存', 'Save') + '</button></div>';
    h += '<div class="dd-stats" data-el="queue-state">' + L('今日自动切换 ', 'Switched today ') + (Number(((remote.audit || {}).today || {}).queueSwitch) || 0) + L(' 次', '') + ' · ' + L('策略：', 'policy: ') + (e.pendingQueueAuto ? L('开启', 'on') : L('关闭', 'off')) + '</div>';
    h += '</div>';

    // v1.9.4 页面停更自愈：豆包桌面端偶发「仍显示运行中，但聊天流停更、授权审批面板挂不出来」→ 自动重载页面重建会话
    var rsSec = e.resyncStuckSec === undefined ? 240 : Number(e.resyncStuckSec);
    if (!(rsSec >= 0)) rsSec = 240;
    h += '<div class="dd-card" data-el="resync-config" style="margin-top:8px">';
    h += '<div class="dd-row"><div class="dd-col"><div class="dd-label">' + L('页面停更自愈（重载会话）', 'Reload page when chat stalls') + '</div><div class="dd-desc">' + L('运行中但聊天区超过设定秒数没有任何更新、且页面上没有可点的授权按钮时，自动重载豆包页面重建会话（0=关闭，建议 180~300 秒）。用于豆包桌面端不再挂载「允许一次/拒绝」审批面板导致授权卡死的自愈。', 'Reload the Doubao page when the chat shows running but nothing updates for the set seconds and no allow button is present (0 = off, 180-300s recommended). Recovers when the desktop client stops mounting approval panels.') + '</div></div>' +
      '<input class="dd-inp" id="dd-resync-sec" type="number" min="0" max="3600" value="' + rsSec + '" style="width:70px;margin-top:0">' +
      '<button class="dd-btn dd-sm dd-primary" data-act="resync-save">' + L('保存', 'Save') + '</button></div>';
    h += '<div class="dd-stats" data-el="resync-state">' + L('今日页面自愈 ', 'Page resyncs today ') + (Number(((remote.audit || {}).today || {}).pageResync) || 0) + L(' 次', '') + (rsSec > 0 ? '' : ' · ' + L('已关闭', 'off')) + '</div>';
    h += '</div>';

    // v1.8.3 自动追问继续的参数（与开关同走 /api/enhance，本地保存）
    var rs = remote.resume || { phrase: '继续执行', idleSec: 8, maxPerTask: 3, skipWords: '' };
    h += '<div class="dd-sec">' + L('自动追问继续 · 设置', 'Auto-resume · settings') + '</div>';
    h += '<div class="dd-card" data-el="resume-config">';
    h += '<div class="dd-desc">' + L('豆包一回复就停、或被手机端误碰停止时，等回复静止后由守护进程代发下面这句话；仅在本轮任务窗口内、且免打扰总开关允许时生效，单轮最多追问指定次数，同一条回复只追问一次。', 'When a reply stops a task, the daemon sends the phrase below after the reply goes idle; only inside the current task window and while the master switch allows it, with a per-task cap and one send per reply.') + '</div>';
    h += '<div class="dd-desc" style="margin-top:6px">' + L('⛔ 回复要求真人到现场断电/上电、解锁屏锁、开 WiFi、连上离线设备等时不追问，本轮任务暂停追问直到你发新消息，避免无限循环；可在下方补充关键词。', '⛔ No auto-resume when a reply asks for on-site hardware work (power cycle, unlock screen, enable WiFi, reconnect an offline device). Paused until you send a new message; add custom keywords below.') + '</div>';
    h += '<div class="dd-inline"><input class="dd-inp" id="dd-resume-phrase" value="' + esc(rs.phrase) + '" placeholder="' + L('继续执行的短语', 'Resume phrase') + '" style="margin-top:0"><button class="dd-btn dd-sm dd-primary" data-act="resume-save">' + L('保存', 'Save') + '</button></div>';
    h += '<div class="dd-inline" style="margin-top:6px"><span class="dd-desc" style="flex:1">' + L('静止秒数 / 单轮上限', 'Idle seconds / cap') + '</span>' +
      '<input class="dd-inp" id="dd-resume-idle" type="number" min="2" max="60" value="' + Number(rs.idleSec || 8) + '" style="width:62px;margin-top:0">' +
      '<input class="dd-inp" id="dd-resume-max" type="number" min="1" max="10" value="' + Number(rs.maxPerTask || 3) + '" style="width:62px;margin-top:0"></div>';
    h += '<div class="dd-inline" style="margin-top:6px"><input class="dd-inp" id="dd-resume-skip" value="' + esc(String(rs.skipWords || '')) + '" placeholder="' + L('现场待办关键词（逗号分隔，可留空）', 'On-site action keywords (comma separated)') + '" style="margin-top:0"></div>';
    h += '<div class="dd-stats" data-el="resume-state">' + L('本轮已追问 ', 'Sent this task ') + (Number((remote.usage || {}).autoResumes) || 0) + L(' 次（今日）', ' times (today)') + '</div>';
    h += '</div>';

    // v1.9.8 暂存队列：排序 + 搜索 + 发送/删除 + 清空 + 导出
    var stagedAll = remote.staged || [];
    var stagedView = pgSortStaged(pgSearchStaged(stagedAll, phraseUI.stagedQ), phraseUI.stagedMode);
    h += '<div class="dd-sec">' + L('暂存提示词队列', 'Staged prompts') + ' (' + stagedAll.length + ')</div>';
    h += '<div class="dd-card" data-el="staged-tools">';
    h += '<div class="dd-inline"><input class="dd-inp" id="dd-staged-q" value="' + esc(phraseUI.stagedQ) + '" placeholder="' + L('搜索暂存（正文/会话）', 'Search drafts') + '" style="margin-top:0;flex:1">' +
      '<select class="dd-inp" id="dd-staged-sort" style="margin-top:0;width:auto">' +
      '<option value="newest"' + (phraseUI.stagedMode === 'newest' ? ' selected' : '') + '>' + L('最新优先', 'Newest') + '</option>' +
      '<option value="oldest"' + (phraseUI.stagedMode === 'oldest' ? ' selected' : '') + '>' + L('最早优先', 'Oldest') + '</option>' +
      '<option value="conversation"' + (phraseUI.stagedMode === 'conversation' ? ' selected' : '') + '>' + L('按会话', 'By chat') + '</option></select>' +
      '<button class="dd-btn dd-sm" data-act="staged-clear">' + L('清空', 'Clear') + '</button></div>';
    if (!stagedView.length) h += '<div class="dd-empty">' + L('暂无暂存草稿', 'No staged drafts') + '</div>';
    stagedView.forEach(function (st) {
      h += '<div class="dd-item"><div class="dd-col"><div class="dd-item-sub">' + fmtDate(st.createdAt) + ' · ' + esc(String(st.conversation || '').slice(0, 24)) + '</div><div class="dd-item-title">' + esc(String(st.text || '').slice(0, 80)) + '</div></div>' +
        '<div class="dd-item-acts"><button class="dd-btn dd-sm dd-primary" data-act="staged-send" data-id="' + esc(st.id) + '">' + L('发送', 'Send') + '</button>' +
        '<button class="dd-btn dd-sm" data-act="staged-del" data-id="' + esc(st.id) + '">✕</button></div></div>';
    });
    h += '</div>';

    // v1.9.8 快捷短语：分组 chips + 搜索 + 变量渲染说明 + 导入导出 + 带分组新增
    var phrasesAll = remote.phrases || [];
    var groups = pgPhraseGroups(phrasesAll);
    var phraseView = pgSearchPhrases(phrasesAll, phraseUI.q, phraseUI.group);
    h += '<div class="dd-sec">' + L('快捷短语', 'Quick phrases') + ' (' + phrasesAll.length + ')</div>';
    h += '<div class="dd-card" data-el="phrase-tools">';
    h += '<div class="dd-inline"><button class="dd-btn dd-sm' + (phraseUI.group === '' ? ' dd-primary' : '') + '" data-act="phrase-group" data-group="">' + L('全部', 'All') + '</button>';
    groups.forEach(function (g) {
      h += '<button class="dd-btn dd-sm' + (phraseUI.group === g.name ? ' dd-primary' : '') + '" data-act="phrase-group" data-group="' + esc(g.name) + '">' + esc(g.name) + ' (' + g.count + ')</button>';
    });
    h += '</div>';
    h += '<div class="dd-inline" style="margin-top:6px"><input class="dd-inp" id="dd-phrase-q" value="' + esc(phraseUI.q) + '" placeholder="' + L('搜索短语（标题/正文/分组）', 'Search phrases') + '" style="margin-top:0;flex:1"></div>';
    if (!phraseView.length) h += '<div class="dd-empty">' + L('暂无快捷短语', 'No quick phrases') + '</div>';
    phraseView.forEach(function (p) {
      h += '<div class="dd-item"><div class="dd-col"><div class="dd-item-title">' + esc(p.title || p.text) + ' <span class="dd-tag">' + esc(pgNormalizeGroup(p.group)) + '</span></div><div class="dd-item-sub">' + esc(p.text) + '</div></div>' +
        '<div class="dd-item-acts"><button class="dd-btn dd-sm" data-act="phrase-use" data-id="' + esc(p.id) + '">' + L('插入', 'Insert') + '</button>' +
        '<button class="dd-btn dd-sm" data-act="phrase-del" data-id="' + esc(p.id) + '">✕</button></div></div>';
    });
    h += '<div class="dd-inline" style="margin-top:6px"><input class="dd-inp" id="dd-phrase-title" placeholder="' + L('标题（可留空）', 'Title (optional)') + '" style="margin-top:0;width:96px">' +
      '<input class="dd-inp" id="dd-phrase-group-input" value="' + esc(phraseUI.group && phraseUI.group !== '' ? phraseUI.group : '') + '" placeholder="' + L('分组', 'Group') + '" style="margin-top:0;width:80px"></div>';
    h += '<div class="dd-inline" style="margin-top:6px"><input class="dd-inp" id="dd-phrase-input" placeholder="' + L('输入常用语，支持 {{date}} {{time}} {{weekday}} {{account}} 变量', 'Phrase text, supports variables') + '" style="margin-top:0;flex:1"><button class="dd-btn dd-sm dd-primary" data-act="phrase-add">' + L('添加', 'Add') + '</button></div>';
    h += '<div class="dd-inline" style="margin-top:6px"><button class="dd-btn dd-sm" data-act="phrase-export">' + L('导出 JSON', 'Export JSON') + '</button>' +
      '<label class="dd-btn dd-sm" style="cursor:pointer">' + L('导入 JSON', 'Import JSON') + '<input type="file" accept=".json,application/json" id="dd-phrase-import-file" style="display:none" data-act="phrase-import"></label></div>';
    h += '<div class="dd-desc" style="margin-top:6px">' + L('变量在插入输入框时按当前日期/时间/星期与启用账号自动替换；未知变量原样保留。导入支持本工具导出的 dbflow-phrases/v1 格式或短语数组，重复条目自动跳过。', 'Variables are replaced with current date/time/weekday and active account on insert; unknown variables stay as-is. Import accepts this tool\'s dbflow-phrases/v1 export or a plain array; duplicates are skipped.') + '</div>';
    h += '</div>';
    return h;
  };

  RENDER.accounts = function () {
    var list = remote.accounts || [];
    var u = remote.usage || {};
    var h = '';
    // v1.9.5 登录态健康卡（页面登录标识 / 登录页 / 401 迹象 → 失效提示；可立即检查）
    var ah = remote.accountHealth || {};
    var ahStatus = ah.status || 'unknown';
    var ahTxt = ahStatus === 'ok' ? L('登录态正常', 'Signed in') : (ahStatus === 'expired' ? L('登录已失效', 'Login expired') : L('待检测', 'Unknown'));
    var ahCls = ahStatus === 'ok' ? 'on' : (ahStatus === 'expired' ? 'warn' : '');
    var ahDesc = '';
    if (ah.at) ahDesc += L('上次检测 ', 'checked ') + fmtTime(ah.at);
    if (ah.reason) ahDesc += (ahDesc ? ' · ' : '') + String(ah.reason);
    if (ah.evidence) ahDesc += ' · ' + String(ah.evidence).slice(0, 50);
    if (ahStatus === 'expired') ahDesc += L('（请在豆包里重新登录）', ' (please sign in again in Doubao)');
    h += '<div class="dd-card" data-el="acc-health"><div class="dd-row"><div class="dd-col">' +
      '<div class="dd-label">' + L('登录态健康', 'Login health') + ' <span class="dd-tag ' + ahCls + '" data-el="acc-health-tag">' + ahTxt + '</span></div>' +
      '<div class="dd-desc" data-el="acc-health-desc">' + esc(ahDesc || L('尚未检测', 'Not checked yet')) + '</div></div>' +
      '<button class="dd-btn dd-sm" data-act="acc-health">' + L('立即检查', 'Check now') + '</button></div></div>';
    h += '<div class="dd-note">' + L('豆包适配：账号 = 本机豆包登录态快照（cookie + localStorage；默认按豆包用户 ID 命名，可用「改名」设备注）。豆包没有公开的积分/签到接口，这里展示本机今日用量统计。', 'Doubao adaptation: an account = local login snapshot (cookies + localStorage; named by Doubao user ID by default, use Rename for a custom label). Doubao has no public credits API; local daily usage is shown instead.') + '</div>';
    h += '<div class="dd-stats">' + L('本机今日：消息 ', 'Today: messages ') + (u.messages || 0) + L(' 条 · 自动放行 ', ' · auto-allowed ') + (u.autoAllows || 0) + L(' · 自动续接 ', ' · auto-continue ') + (u.autoContinues || 0) + '</div>';
    h += '<div class="dd-inline"><input class="dd-inp" id="dd-acc-name" placeholder="' + L('账号备注，如工作号/私人号（不填则用豆包用户 ID）', 'Account label e.g. Work / Personal (blank = Doubao user ID)') + '" style="margin-top:0"><button class="dd-btn dd-sm dd-primary" data-act="acc-capture">' + L('备份当前账号', 'Backup current') + '</button></div>';
    h += '<div class="dd-inline" style="margin-top:6px"><button class="dd-btn dd-sm" data-act="acc-login" style="width:100%">＋ ' + L('登录新账号（选择登录方式）', 'Log in another account (choose mode)') + '</button></div>';
    h += '<div class="dd-note">' + L('切换账号前会自动保存当前登录态快照（不覆盖失效态；若当前页登录的不是已备份账号，则另存为「切号前自动快照」）。', 'The current login state is snapshotted automatically before switching (expired state is never snapshotted; a different account on the page is saved as a pre-switch snapshot).') + '</div>';

    h += '<div class="dd-sec">' + L('已备份账号', 'Saved accounts') + ' (' + list.length + ')</div>';
    if (!list.length) h += '<div class="dd-empty">' + L('还没有备份，点上面的「备份当前账号」', 'No accounts backed up yet') + '</div>';
    list.forEach(function (a) {
      h += '<div class="dd-item"><div class="dd-col"><div class="dd-item-title">' + esc(a.name) + (a.active ? '<span class="dd-tag on">' + L('当前', 'active') + '</span>' : '') + '</div>' +
        '<div class="dd-item-sub">' + fmtDate(a.createdAt) + ' · cookie ' + (a.cookieCount || 0) + (a.uid ? ' · ' + L('用户 ID ', 'ID ') + esc(String(a.uid).slice(0, 24)) : ' · ' + L('未识别用户 ID', 'no user ID')) + (a.autoSnapshotAt ? ' · ' + L('切号前自动快照 ', 'auto snapshot ') + fmtTime(a.autoSnapshotAt) : '') + (a.note ? ' · ' + esc(a.note) : '') + '</div></div>' +
        '<div class="dd-item-acts"><button class="dd-btn dd-sm" data-act="acc-switch" data-id="' + esc(a.id) + '">' + L('切换', 'Switch') + '</button>' +
        '<button class="dd-btn dd-sm" data-act="acc-rename" data-id="' + esc(a.id) + '">' + L('改名', 'Rename') + '</button>' +
        '<button class="dd-btn dd-sm dd-danger" data-act="acc-del" data-id="' + esc(a.id) + '">✕</button></div></div>';
    });

    h += '<div class="dd-sec">' + L('账号导入导出（加密）', 'Import / export (encrypted)') + '</div>';
    h += '<div class="dd-inline"><input class="dd-inp" id="dd-acc-pwd" type="password" placeholder="' + L('导出/导入密码', 'Password') + '" style="margin-top:0"><button class="dd-btn dd-sm" data-act="acc-export">' + L('导出', 'Export') + '</button></div>';
    h += '<div class="dd-inline"><input class="dd-inp" id="dd-acc-file" type="file" accept=".json,application/json" style="margin-top:0;font-size:10px"><button class="dd-btn dd-sm" data-act="acc-import">' + L('导入', 'Import') + '</button></div>';
    return h;
  };

  RENDER.theme = function () {
    var th = remote.theme || {};
    var meta = remote.themeMeta || { modes: {}, presets: {}, accents: {} };
    var modes = [
      ['system', '跟随系统', 'System'], ['light', '浅色', 'Light'], ['dark', '深色', 'Dark'],
      ['green', '护眼绿', 'Green'], ['purple', '赛博紫', 'Purple'], ['glass', '毛玻璃', 'Glass']
    ];
    var w = th.wallpaper || { type: 'none', value: '' };
    var accents = meta.accents || {};
    var h = '';
    h += '<div class="dd-card dd-master"><div class="dd-col"><div class="dd-label">' + L('接管主题', 'Take over theme') + '</div><div class="dd-desc">' + L('关闭后恢复豆包原生外观', 'Turn off to restore native look') + '</div></div>' + sw('th-takeover', !!th.takeOver) + '</div>';
    h += '<div class="dd-sec">' + L('外观', 'Appearance') + '</div><div class="dd-chips">';
    modes.forEach(function (m) {
      h += '<button class="dd-chip' + (th.mode === m[0] ? ' on' : '') + '" data-act="th-mode" data-mode="' + m[0] + '">' + L(m[1], m[2]) + '</button>';
    });
    h += '</div>';

    // v2.2.0 自定义强调色（面板强调色 + 页面选中文字，自动计算对比前景色）
    h += '<div class="dd-sec">' + L('强调色', 'Accent color') + '</div><div class="dd-chips" data-el="accent-chips">';
    h += '<button class="dd-chip' + (!th.accent ? ' on' : '') + '" data-act="th-accent" data-value="">' + L('默认', 'Default') + '</button>';
    Object.keys(accents).forEach(function (k) {
      var a = accents[k] || {};
      var val = String(a.value || '');
      h += '<button class="dd-chip' + (th.accent === val ? ' on' : '') + '" data-act="th-accent" data-value="' + esc(val) + '" style="border-left:3px solid ' + esc(val) + '">' + esc(L(a.label || k, a.labelEn || a.label || k)) + '</button>';
    });
    h += '</div>';
    h += '<div class="dd-inline" style="margin-top:6px"><input class="dd-inp" id="dd-accent-hex" placeholder="#3b82f6" maxlength="7" value="' + esc(th.accent || '') + '" style="margin-top:0"><button class="dd-btn dd-sm" data-act="th-accent-custom">' + L('应用自定义', 'Apply custom') + '</button></div>';
    h += '<div class="dd-note">' + L('强调色只作用于豆Flow 面板的主色/悬浮球与页面选中文字，不覆盖豆包原生按钮；非法颜色会被拒绝。', 'Accent only tints the DBFlow panel, floating button and text selection — it never overrides Doubao native buttons. Invalid colors are rejected.') + '</div>';

    // v2.2.0 面板外观独立于页面主题
    h += '<div class="dd-sec">' + L('面板外观（独立于页面主题）', 'Panel appearance (independent from page theme)') + '</div><div class="dd-chips">';
    [['system', '跟随系统', 'System'], ['light', '浅色', 'Light'], ['dark', '深色', 'Dark']].forEach(function (m) {
      h += '<button class="dd-chip' + (ui.appearance === m[0] ? ' on' : '') + '" data-act="ui-appearance" data-v="' + m[0] + '">' + L(m[1], m[2]) + '</button>';
    });
    h += '</div><div class="dd-note">' + L('面板外观只影响豆Flow 面板，不随上方页面主题切换；页面接管主题时面板保持你自己的选择。', 'Panel appearance only affects the DBFlow panel and does not follow the page theme above.') + '</div>';

    h += '<div class="dd-sec">' + L('壁纸 · 预设', 'Wallpaper · presets') + '</div><div class="dd-chips">';
    h += '<button class="dd-chip' + (w.type === 'none' ? ' on' : '') + '" data-act="th-wp" data-type="none" data-value="">' + L('无', 'None') + '</button>';
    Object.keys(meta.presets || {}).forEach(function (k) {
      h += '<button class="dd-chip' + (w.type === 'preset' && w.value === k ? ' on' : '') + '" data-act="th-wp" data-type="preset" data-value="' + k + '">' + esc(L(meta.presets[k].label, meta.presets[k].labelEn || meta.presets[k].label)) + '</button>';
    });
    h += '</div>';
    h += '<div class="dd-sec">' + L('壁纸 · 图片 / 视频 URL', 'Wallpaper · image / video URL') + '</div>';
    h += '<div class="dd-inline"><input class="dd-inp" id="dd-wp-url" placeholder="https://…jpg / .mp4" value="' + esc(w.type === 'image' || w.type === 'video' ? w.value : '') + '" style="margin-top:0"></div>';
    h += '<div class="dd-btnrow"><button class="dd-btn" data-act="th-wp-img">' + L('设为图片壁纸', 'Use image') + '</button><button class="dd-btn" data-act="th-wp-video">' + L('设为视频壁纸', 'Use video') + '</button></div>';

    // v2.2.0 本地壁纸文件（压缩后存页面 IndexedDB，不写入 db.json、不上传）
    h += '<div class="dd-sec">' + L('壁纸 · 本地文件', 'Wallpaper · local file') + '</div>';
    if (w.type === 'local') {
      var wdesc = [];
      wdesc.push(w.kind === 'video' ? L('视频', 'Video') : L('图片', 'Image'));
      if (w.bytes) wdesc.push(fmtBytes(w.bytes));
      if (w.width && w.height) wdesc.push(w.width + '×' + w.height);
      wdesc.push(L('存于本机 IndexedDB', 'stored in local IndexedDB'));
      h += '<div class="dd-card" data-el="wp-local"><div class="dd-col"><div class="dd-label">' + esc(w.name || w.value || '') + ' <span class="dd-tag on">' + (w.kind === 'video' ? L('视频', 'Video') : L('图片', 'Image')) + '</span></div><div class="dd-desc">' + esc(wdesc.join(' · ')) + '</div></div>' +
        '<button class="dd-btn dd-sm dd-danger" data-act="th-wp-local-clear">' + L('移除', 'Remove') + '</button></div>';
    }
    h += '<div class="dd-inline"><input class="dd-inp" id="dd-wp-file" type="file" accept="image/*,video/*" style="margin-top:0;font-size:10px"><button class="dd-btn dd-sm" data-act="th-wp-local">' + L('设为壁纸', 'Use file') + '</button></div>';
    h += '<div class="dd-note">' + L('本地图片自动压缩（最长边 1920px、JPEG）后存入豆包页面 IndexedDB，不写入 db.json、不上传；视频原样存入（建议 ≤ 24MB）。窗口隐藏/最小化时视频壁纸会自动暂停。', 'Local images are compressed (max edge 1920px, JPEG) and stored in the page IndexedDB — never in db.json, never uploaded. Videos are stored as-is (≤ 24MB recommended) and pause automatically when the window is hidden or minimized.') + '</div>';

    h += '<div class="dd-note">' + L('毛玻璃会加背景模糊；视频壁纸静音循环播放。真实豆包页面升级后如遮挡异常，可点「接管主题」关掉即可恢复。', 'Glass adds backdrop blur; video wallpaper loops muted. Toggle off to restore native UI.') + '</div>';
    return h;
  };

  RENDER.sessions = function () {
    var list = remote.sessions || [];
    var ss = ui.sesSearch;
    var h = '';
    h += '<div class="dd-btnrow"><button class="dd-btn dd-primary" data-act="ses-sync">' + L('从页面同步会话列表', 'Sync from page') + '</button><button class="dd-btn" data-act="ses-capture">' + L('保存当前对话', 'Save current chat') + '</button><button class="dd-btn" data-act="ses-export-all">' + L('导出 Markdown', 'Export MD') + '</button></div>';
    // v1.9.4 全文搜索（标题 / 对话正文 / 标签）+ 标签/收藏筛选
    h += '<div class="dd-inline" style="margin-top:8px"><input class="dd-inp" id="dd-ses-search" value="' + esc(ss.q) + '" placeholder="' + L('搜索标题 / 对话正文 / 标签…', 'Search title / messages / tags…') + '" style="margin-top:0">' +
      '<button class="dd-btn dd-sm dd-primary" data-act="ses-search">' + L('搜索', 'Search') + '</button>' +
      (ss.active ? '<button class="dd-btn dd-sm" data-act="ses-search-clear">' + L('清除', 'Clear') + '</button>' : '') + '</div>';
    var allTags = Array.isArray(remote.sessionTags) ? remote.sessionTags : [];
    if (allTags.length || ss.favOnly || ss.tag) {
      h += '<div class="dd-chips" data-el="ses-filters" style="margin-top:6px">';
      h += '<button class="dd-chip' + (!ss.tag && !ss.favOnly ? ' on' : '') + '" data-act="ses-filter" data-tag="" data-fav="0">' + L('全部', 'All') + '</button>';
      h += '<button class="dd-chip' + (ss.favOnly ? ' on' : '') + '" data-act="ses-filter" data-tag="' + esc(ss.tag) + '" data-fav="' + (ss.favOnly ? '0' : '1') + '">★ ' + L('收藏', 'Favorites') + '</button>';
      allTags.forEach(function (t) {
        h += '<button class="dd-chip' + (ss.tag === t ? ' on' : '') + '" data-act="ses-filter" data-tag="' + esc(t) + '" data-fav="' + (ss.favOnly ? '1' : '0') + '">#' + esc(t) + '</button>';
      });
      h += '</div>';
    }
    var items = ss.active ? (ss.items || []) : list;
    h += '<div class="dd-sec">' + (ss.active ? (L('搜索结果', 'Search results') + ' (' + (ss.total || 0) + ')') : (L('已保存会话', 'Saved sessions') + ' (' + list.length + ')')) + '</div>';
    if (ss.error) h += '<div class="dd-err">' + esc(ss.error) + '</div>';
    if (!items.length) h += '<div class="dd-empty">' + (ss.active ? L('没有匹配的会话。可换关键词，或清除筛选。', 'No matching sessions.') : L('暂无会话。点「从页面同步」抓取侧边栏会话列表。', 'No sessions yet.')) + '</div>';
    items.forEach(function (s) {
      var tags = Array.isArray(s.tags) ? s.tags : [];
      h += '<div class="dd-item" data-ses-id="' + esc(s.id) + '" data-ses-fav="' + (s.favorite ? '1' : '0') + '" data-ses-title="' + esc(String(s.title || '').toLowerCase()) + '"><div class="dd-col"><div class="dd-item-title">' +
        (s.favorite ? '<span class="dd-tag on">★</span> ' : '') + esc(s.title) +
        (tags.length ? ' ' + tags.map(function (t) { return '<span class="dd-tag">' + esc(t) + '</span>'; }).join(' ') : '') + '</div>' +
        '<div class="dd-item-sub">' + fmtDate(s.updatedAt) + ' · ' + (s.count || 0) + L(' 条消息', ' msgs') + (s.account ? ' · ' + esc(s.account) : '') + (s.matchCount ? ' · ' + L('正文命中 ', 'hits ') + s.matchCount : '') + '</div>' +
        (s.snippet ? '<div class="dd-item-sub" data-el="ses-snippet">' + esc(s.snippet) + '</div>' : '') + '</div>' +
        '<div class="dd-item-acts"><button class="dd-btn dd-sm dd-primary" data-act="ses-continue" data-id="' + esc(s.id) + '">' + L('接续', 'Continue') + '</button>' +
        '<button class="dd-btn dd-sm" data-act="ses-export" data-id="' + esc(s.id) + '">' + L('导出 MD', 'Export MD') + '</button>' +
        '<button class="dd-btn dd-sm" data-act="ses-fav" data-id="' + esc(s.id) + '" title="' + esc(L('收藏 / 取消收藏', 'Toggle favorite')) + '">' + (s.favorite ? '★' : '☆') + '</button>' +
        '<button class="dd-btn dd-sm" data-act="ses-tag" data-id="' + esc(s.id) + '" title="' + esc(L('编辑标签', 'Edit tags')) + '">' + L('标签', 'Tags') + '</button>' +
        '<button class="dd-btn dd-sm dd-danger" data-act="ses-del" data-id="' + esc(s.id) + '">✕</button></div></div>';
    });
    h += '<div class="dd-note">' + L('会话按豆包页面 DOM 抓取；搜索覆盖已保存会话的标题、消息正文、标签与账号（不区分大小写，空格分词需全部命中）；「导出 MD」生成 Markdown 文件，「标签」用逗号分隔；「接续」会打开新对话并把已保存的对话内容作为引用前缀发送。', 'Sessions are scraped from the Doubao page DOM; search covers title, message text, tags and account (case-insensitive, all words must match). Export MD writes a Markdown file; Tags are comma separated; Continue opens a new chat with saved transcript as prefix.') + '</div>';
    return h;
  };

  RENDER.models = function () {
    var all = remote.models || [];
    var h = '';
    h += '<div class="dd-btnrow"><button class="dd-btn" data-act="mdl-scan">' + L('从页面读取模型', 'Scan page models') + '</button>' +
      '<button class="dd-btn dd-primary" data-act="mdl-decide">' + L('降级检查', 'Check fallback') + '</button></div>';

    // v1.9.9 降级决策结果面板（仅依据页面扫描，不调官方 API）；v1.9.10 只展开主用/备用/最终选中，其余折叠计数
    if (modelUI.decision) {
      var d = modelUI.decision;
      var keyChain = (d.chain || []).filter(function (x) {
        return x.role === 'primary' || /^backup-/.test(String(x.role || '')) || (d.chosen && x.id === d.chosen.id);
      });
      var restCnt = (d.chain || []).length - keyChain.length;
      h += '<div class="dd-note" style="border-left:3px solid var(--dd-accent);padding-left:8px">' +
        '<b>' + L('降级检查', 'Fallback check') + '</b> · ' + esc(d.reason || '') +
        '<div style="margin-top:4px">' + keyChain.map(function (x) {
          var mark = x.available ? '✓' : '✗';
          return '<span class="dd-tag ' + (x.available ? 'on' : 'warn') + '" style="margin-right:4px">' + mark + ' ' + esc(x.name) + '（' + esc(x.role) + '）</span>';
        }).join('') + '</div>' +
        (restCnt > 0 ? '<div class="dd-item-sub" style="margin-top:4px">' + esc(L('另有 ' + restCnt + ' 个未设主用/备用的模型未展开', restCnt + ' other models (no primary/backup) not shown')) + '</div>' : '') +
        '</div>';
    }

    // 标签筛选 chips（全部 + 各标签带计数）；v1.9.10 无标签时也显示入口提示，避免功能不可见
    var tagList = pgModelTagList(all);
    if (tagList.length) {
      h += '<div class="dd-inline" style="margin-top:8px"><button class="dd-btn dd-sm' + (modelUI.tag === '' ? ' dd-primary' : '') + '" data-act="mdl-tag" data-tag="">' + L('全部', 'All') + '</button>';
      tagList.forEach(function (t) {
        h += '<button class="dd-btn dd-sm' + (modelUI.tag === t.name ? ' dd-primary' : '') + '" data-act="mdl-tag" data-tag="' + esc(t.name) + '">' + esc(t.name) + ' (' + t.count + ')</button>';
      });
      h += '</div>';
    } else {
      h += '<div class="dd-item-sub" style="margin-top:6px">' + esc(L('标签筛选：暂无标签（在模型条目点「标签」添加）', 'Tag filter: no tags yet (click "Tags" on a model to add)')) + '</div>';
    }

    h += '<div class="dd-inline"><input class="dd-inp" id="dd-mdl-name" placeholder="' + L('添加模型名…', 'Add model name…') + '" style="margin-top:0;flex:1">' +
      '<input class="dd-inp" id="dd-mdl-tags" placeholder="' + L('标签（逗号分隔）', 'Tags (comma sep)') + '" style="margin-top:0;width:120px">' +
      '<button class="dd-btn dd-sm dd-primary" data-act="mdl-add">' + L('添加', 'Add') + '</button></div>';

    var list = pgFilterModelsByTag(all, modelUI.tag);
    h += '<div class="dd-sec">' + L('模型与备选', 'Models & backups') + ' (' + list.length + (modelUI.tag ? ' / ' + all.length : '') + ')</div>';
    list.forEach(function (m) {
      var bo = Number(m.backupOrder || 0) || 0;
      var tagHtml = (Array.isArray(m.tags) ? m.tags : pgParseModelTags(m.tags || '')).map(function (t) {
        return '<span class="dd-tag">' + esc(pgNormalizeModelTag(t)) + '</span>';
      }).join('');
      h += '<div class="dd-item"><div class="dd-col"><div class="dd-item-title">' + esc(m.name) +
        (m.primary ? '<span class="dd-tag on">' + L('主用', 'primary') + '</span>' : '') +
        (bo ? '<span class="dd-tag">' + L('备用', 'backup') + ' ' + bo + '</span>' : '') +
        (!m.enabled ? '<span class="dd-tag warn">' + L('已停用', 'off') + '</span>' : '') + '</div>' +
        '<div class="dd-item-sub">' + tagHtml + ' ' + esc(m.note || m.id) + '</div></div>' +
        '<div class="dd-item-acts"><button class="dd-btn dd-sm" data-act="mdl-primary" data-id="' + esc(m.id) + '">' + L('主用', 'Primary') + '</button>' +
        '<button class="dd-btn dd-sm" data-act="mdl-backup" data-id="' + esc(m.id) + '">' + L('设备用', 'Set backup') + '</button>' +
        '<button class="dd-btn dd-sm" data-act="mdl-tags" data-id="' + esc(m.id) + '">' + L('标签', 'Tags') + '</button>' +
        '<button class="dd-btn dd-sm" data-act="mdl-test" data-id="' + esc(m.id) + '">' + L('测试', 'Test') + '</button>' +
        '<button class="dd-btn dd-sm" data-act="mdl-toggle" data-id="' + esc(m.id) + '">' + (m.enabled ? L('停用', 'Disable') : L('启用', 'Enable')) + '</button>' +
        '<button class="dd-btn dd-sm" data-act="mdl-copy" data-id="' + esc(m.id) + '">' + L('复制', 'Copy') + '</button>' +
        '<button class="dd-btn dd-sm dd-danger" data-act="mdl-del" data-id="' + esc(m.id) + '">✕</button></div></div>';
      if (modelUI.editId === m.id) {
        h += '<div class="dd-inline" style="margin-top:-2px;margin-bottom:6px"><input class="dd-inp" id="dd-mdl-tags-edit" value="' + esc((Array.isArray(m.tags) ? m.tags : pgParseModelTags(m.tags || '')).join(', ')) + '" placeholder="' + L('标签（逗号分隔，最多 6 个）', 'Tags (comma sep, max 6)') + '" style="margin-top:0;flex:1"><button class="dd-btn dd-sm dd-primary" data-act="mdl-tags-save" data-id="' + esc(m.id) + '">' + L('保存标签', 'Save tags') + '</button><button class="dd-btn dd-sm" data-act="mdl-tags-cancel">' + L('取消', 'Cancel') + '</button></div>';
      }
    });
    h += '<div class="dd-note">' + L('「标签」逗号分隔、最多 6 个；「设备用」按顺序编号（重复序号自动交换）。「降级检查」只依据「从页面读取模型」扫描到的名称判断可用性，不调用官方 API、不伪造探测；匹配不到会如实提示。', 'Tags are comma-separated (max 6); "Set backup" assigns an order (duplicate orders swap). "Check fallback" judges availability only from names scanned via "Scan page models"; it never calls an official API or fakes detection, and reports honestly when nothing matches.') + '</div>';
    return h;
  };

  RENDER.automations = function () {
    var list = remote.automations || [];
    var h = '';
    h += '<div class="dd-btnrow"><button class="dd-btn dd-primary" data-act="auto-new">' + L('＋ 新建任务', '+ New task') + '</button>' +
      '<button class="dd-btn" data-act="auto-tpl">' + L('模板库', 'Templates') + '</button>' +
      '<button class="dd-btn" data-act="auto-export">' + L('导出', 'Export') + '</button>' +
      '<button class="dd-btn" data-act="auto-import">' + L('导入', 'Import') + '</button></div>';
    h += '<input class="dd-inp" id="dd-auto-file" type="file" accept=".json,application/json" style="display:none">';
    h += '<div class="dd-inline"><input class="dd-inp" id="dd-auto-repo" placeholder="' + L('发现任务：GitHub / Gitee 仓库地址', 'Discover: GitHub / Gitee repo URL') + '" style="margin-top:0"><button class="dd-btn dd-sm" data-act="auto-discover">' + L('发现', 'Find') + '</button></div>';

    if (ui.autoTpl) {
      var tpls = ui.templates || [];
      var cl = ui.templateChecklist || null;
      h += '<div class="dd-card" data-el="auto-templates"><div class="dd-label">' + L('任务模板库（官方精选校验 · 默认停用）', 'Task templates (official verified · created disabled)') + '</div>';
      if (cl) h += '<div class="dd-desc">' + L('校验清单', 'Checklist') + ' v' + esc(cl.version) + ' · ' + cl.count + L(' 个模板', ' templates') +
        ' · ' + L('仅白名单安全步骤', 'allowlisted safe steps only') + ' · SHA ' + esc(String(cl.sha256 || '').slice(0, 12)) + '</div>';
      if (!tpls.length) h += '<div class="dd-desc">' + L('正在加载模板…', 'Loading templates…') + '</div>';
      tpls.forEach(function (tp) {
        var name = ui.lang === 'en' && tp.nameEn ? tp.nameEn : tp.name;
        var desc = ui.lang === 'en' && tp.descEn ? tp.descEn : tp.desc;
        h += '<div class="dd-row"><div class="dd-col"><div class="dd-label">' + esc(name) +
          (tp.verified ? ' <span class="dd-tag on">' + L('已校验', 'Verified') + '</span>' : '') + '</div>' +
          '<div class="dd-desc">' + esc(desc) + '</div></div>' +
          '<div class="dd-item-acts"><button class="dd-btn dd-sm" data-act="auto-tpl-preview" data-id="' + esc(tp.id) + '">' + L('预览', 'Preview') + '</button>' +
          '<button class="dd-btn dd-sm dd-primary" data-act="auto-tpl-use" data-id="' + esc(tp.id) + '">' + L('使用', 'Use') + '</button></div></div>' +
          '<div class="dd-pre" data-tpl-preview="' + esc(tp.id) + '" style="display:none"></div>';
      });
      h += '<div class="dd-note">' + L('官方模板不含远程代码、系统电源、硬编码账号切换或外部 webhook 步骤；导入仍预览且默认停用。', 'Official templates contain no remote code, power control, hardcoded account switch, or external webhook steps; imports still require preview and stay disabled by default.') + '</div>';
      h += '</div>';
    }

    if (!list.length) h += '<div class="dd-empty">' + L('暂无自动化任务。可以新建，或从公开仓库发现导入。', 'No automation tasks yet.') + '</div>';
    list.forEach(function (t) {
      h += '<div class="dd-item" style="align-items:flex-start;flex-wrap:wrap">' +
        sw('auto-toggle', t.enabled, ' data-id="' + esc(t.id) + '"') +
        '<div class="dd-col"><div class="dd-item-title">' + esc(t.name) + (t.enabled ? '<span class="dd-tag on">' + L('启用', 'on') + '</span>' : '') + '</div>' +
        '<div class="dd-item-sub">' + esc(triggerSummary(t)) + ' · ' + (t.steps || []).length + L(' 步', ' steps') + (t.lastResult ? ' · ' + esc(t.lastResult.slice(0, 40)) : '') + '</div>' +
        '<div class="dd-item-acts" style="margin-top:5px"><button class="dd-btn dd-sm dd-primary" data-act="auto-run" data-id="' + esc(t.id) + '">' + L('运行', 'Run') + '</button>' +
        '<button class="dd-btn dd-sm" data-act="auto-dry" data-id="' + esc(t.id) + '">' + L('预览', 'Preview') + '</button>' +
        '<button class="dd-btn dd-sm" data-act="auto-logs" data-id="' + esc(t.id) + '">' + L('日志', 'Logs') + '</button>' +
        '<button class="dd-btn dd-sm dd-danger" data-act="auto-del" data-id="' + esc(t.id) + '">✕</button></div>' +
        '<div class="dd-pre" data-dry-for="' + esc(t.id) + '" style="display:none"></div>' +
        '<div class="dd-pre" data-logs-for="' + esc(t.id) + '" style="display:none">' + ((t.logs || []).slice(-6).map(function (lg) {
          return (lg.ok ? '✓ ' : '✗ ') + fmtDate(lg.t) + ' ' + esc(lg.msg.slice(0, 140));
        }).join('\n') || L('暂无运行日志', 'No logs')) + '</div></div></div>';
    });

    h += '<div class="dd-note">' + L('触发：手动 / 间隔 / 每日 / 每周 / 每月 / 事件（panel-open、page-ready、account-switch、uac-pending、uac-cleared、doubao-offline、doubao-online、login-expired、idle）；定时可设错过补偿（skip / run-once）。步骤：免打扰、发送消息、切换账号、备份账号、切主题、同步会话、休眠控制、等待、等待条件 waitFor、条件分支 condition、通知、webhook（仅 https）。变量：{{date}} {{time}} {{weekday}} {{task}} {{account}} {{lastResult}}；任务可设总超时、重试与出错策略。', 'Triggers: manual/interval/daily/weekly/monthly/event. Steps: ..., waitFor, condition, notify, webhook (https only). Variables: {{date}} {{time}} {{weekday}} {{task}} {{account}} {{lastResult}}. Task-level timeout, retry and onError are supported.') + '</div>';
    return h;
  };

  RENDER.computer = function () {
    var p = remote.power || {};
    var sd = p.shutdown || {};
    var curAct = p.action || 'shutdown';
    var ACTS = [['shutdown', '关机', 'Shutdown'], ['restart', '重启', 'Restart'], ['sleep', '睡眠', 'Sleep'], ['hibernate', '休眠', 'Hibernate'], ['lock', '锁屏', 'Lock']];
    function actLabel(a) {
      for (var i = 0; i < ACTS.length; i++) if (ACTS[i][0] === a) return L(ACTS[i][1], ACTS[i][2]);
      return L('关机', 'Shutdown');
    }
    var h = '';
    h += '<div class="dd-card dd-master"><div class="dd-col"><div class="dd-label">' + L('阻止电脑休眠', 'Prevent sleep') + '</div><div class="dd-desc">' + L('睡前挂任务用；对应 WorkDaddy 的休眠模式', 'Keep machine awake while tasks run') + '</div></div>' +
      sw('pc-prevent', p.prevented || p.preventSleep) + '</div>';
    h += '<div class="dd-stats">' + L('状态：', 'Status: ') + (p.prevented ? L('已阻止休眠', 'sleep prevented') : L('允许休眠', 'sleep allowed')) + (p.mode ? ' · ' + esc(p.mode) : '') + '</div>';
    h += '<div class="dd-card"><div class="dd-row"><div class="dd-col"><div class="dd-label">' + L('所有任务结束后自动恢复允许休眠', 'Auto-restore sleep after tasks') + '</div><div class="dd-desc">' + L('关闭后需手动点上面的开关恢复', 'Otherwise restore manually') + '</div></div>' + sw('pc-auto', !!p.autoRestore) + '</div></div>';

    // 关机增强版：动作 + 多场景
    var delayOpts = [0, 30, 60, 300];
    var curDelay = Number(p.shutdownDelaySec);
    if (delayOpts.indexOf(curDelay) === -1) { delayOpts.push(curDelay); delayOpts.sort(function (a, b) { return a - b; }); }
    h += '<div class="dd-sec">' + L('电源动作（关机增强版）', 'Power action (enhanced)') + '</div>';
    h += '<div class="dd-card">';
    h += '<div class="dd-row"><div class="dd-col"><div class="dd-label">' + L('到点执行的动作', 'Action at trigger') + '</div><div class="dd-desc">' + L('任务结束 / 空闲 / 定时到点后执行，支持关机、重启、睡眠、休眠、锁屏', 'Run after tasks finish / idle / scheduled: shutdown, restart, sleep, hibernate or lock') + '</div></div>' +
      '<select class="dd-inp" data-act="pc-power-action" style="width:118px;margin-top:0;flex:none">' +
      ACTS.map(function (a) {
        return '<option value="' + a[0] + '"' + (a[0] === curAct ? ' selected' : '') + '>' + L(a[1], a[2]) + '</option>';
      }).join('') + '</select></div>';
    h += '<div class="dd-row"><div class="dd-col"><div class="dd-label">' + L('倒计时延迟', 'Countdown delay') + '</div><div class="dd-desc">' + L('开始前留给你取消的时间', 'Time to cancel before action') + '</div></div>' +
      '<select class="dd-inp" data-act="pc-shutdown-delay" style="width:112px;margin-top:0;flex:none">' +
      delayOpts.map(function (v) {
        return '<option value="' + v + '"' + (v === curDelay ? ' selected' : '') + '>' + (v === 0 ? L('立即（0 秒）', '0s') : v + ' ' + L('秒', 's')) + '</option>';
      }).join('') + '</select></div>';
    h += '<div class="dd-row"><div class="dd-col"><div class="dd-label">' + L('强制关闭阻止关机的应用', 'Force-close apps blocking shutdown') + '</div><div class="dd-desc">' + L('关机/重启命令带 /f；关闭后若有应用阻止关机，桌面会停在确认界面而不关机（不生效时会自动强制重试一次并留痕）', 'Adds /f to shutdown/restart; off may leave Windows waiting for confirmation. Failed actions are retried once and logged.') + '</div></div>' + sw('pc-force-shutdown', p.forceShutdown !== false) + '</div>';
    h += '</div>';

    // 场景 1：自动化任务全部结束
    h += '<div class="dd-card"><div class="dd-row"><div class="dd-col"><div class="dd-label">' + L('场景 1 · 自动化任务全部结束后', '1 · After automation tasks finish') + '</div><div class="dd-desc">' + L('所有自动化任务跑完，且没有新任务开始时执行', 'After all automation tasks finish') + '</div></div>' + sw('pc-shutdown', !!p.shutdownAfterTasks) + '</div></div>';

    // 场景 2：豆包页面任务/项目运行结束
    h += '<div class="dd-card"><div class="dd-row"><div class="dd-col"><div class="dd-label">' + L('场景 2 · 豆包页面任务/项目运行结束后', '2 · After Doubao page task/project ends') + '</div><div class="dd-desc">' + L('页面上的生成/任务从运行中变为结束（停止按钮或授权弹窗消失）时执行', 'When page generation/task stops running') + '</div></div>' + sw('pc-shutdown-page', !!p.shutdownAfterPageTasks) + '</div></div>';

    // 场景 3：无任务空闲 N 分钟（v1.9：加醒目开关 + 状态，避免"不知不觉被关机"）
    var idleMin = Number(p.shutdownWhenIdleMinutes) || 0;
    var idleOn = idleMin > 0;
    h += '<div class="dd-card' + (idleOn ? ' dd-card-warn' : '') + '"><div class="dd-row"><div class="dd-col"><div class="dd-label">' +
      L('场景 3 · 无任务空闲自动关机', '3 · Auto power after idle') +
      (idleOn ? ' <span class="dd-tag-warn">' + L('已开启', 'ON') + ' · ' + idleMin + L(' 分钟', ' min') + '</span>' : ' <span class="dd-tag-off">' + L('已关闭', 'OFF') + '</span>') +
      '</div><div class="dd-desc">' + L('开关开启后，连续空闲 N 分钟且多次确认无任务才执行；切走会话、授权待确认、页面任务都不会误判为空闲', 'When on: runs only after N minutes of confirmed idle; pending authorizations and page tasks never count as idle') + '</div></div>' +
      sw('pc-idle-enable', idleOn) + '</div>' +
      '<div class="dd-row"><div class="dd-col"><div class="dd-desc">' + L('空闲分钟数（0=关闭）', 'Idle minutes (0=off)') + '</div></div>' +
      '<input type="number" min="0" max="1440" step="1" class="dd-inp" data-act="pc-idle-minutes" value="' + esc(String(idleMin)) + '" style="width:74px;margin-top:0;flex:none">' +
      '</div></div>';

    // 场景 4/5：一次性定时 + 每日定时 + waitForIdle
    h += '<div class="dd-card">';
    h += '<div class="dd-row"><div class="dd-col"><div class="dd-label">' + L('场景 4 · 一次性定时', '4 · One-time schedule') + '</div><div class="dd-desc">' + L('到点执行；清空可取消', 'Run at this date & time; clear to cancel') + '</div></div>' +
      '<input type="datetime-local" class="dd-inp" data-act="pc-schedule-at" value="' + esc(String(p.scheduleAt || '')) + '" style="width:188px;margin-top:0;flex:none"></div>';
    h += '<div class="dd-row"><div class="dd-col"><div class="dd-label">' + L('场景 5 · 每日定时', '5 · Daily schedule') + '</div><div class="dd-desc">' + L('每天到这个时间执行；清空可取消', 'Run at this time every day; clear to cancel') + '</div></div>' +
      '<input type="time" class="dd-inp" data-act="pc-daily-time" value="' + esc(String(p.dailyTime || '')) + '" style="width:112px;margin-top:0;flex:none"></div>';
    h += '<div class="dd-row"><div class="dd-col"><div class="dd-label">' + L('到时仍有任务时，等任务结束后再执行', 'Wait for running tasks to finish') + '</div><div class="dd-desc">' + L('关闭则到点立即执行（若已有任务可手动取消）', 'Off: run at scheduled time even if tasks are running') + '</div></div>' + sw('pc-wait-idle', p.waitForIdle !== false) + '</div>';
    h += '</div>';

    h += '<div class="dd-btnrow"><button class="dd-btn" data-act="pc-shutdown-now">' + L('立即开始', 'Start now: ') + actLabel(curAct) + L('倒计时', ' countdown') + '</button></div>';
    if (sd.scheduled) {
      var left = Math.max(0, Math.ceil(((sd.at || 0) - Date.now()) / 1000));
      var sdAct = sd.action || 'shutdown';
      var reasonMap = {
        'tasks-done': ['自动化任务结束', 'automation tasks finished'],
        'page-tasks-done': ['页面任务结束', 'page task finished'],
        'idle': ['空闲超时', 'idle timeout'],
        'schedule-at': ['一次性定时', 'one-time schedule'],
        'daily': ['每日定时', 'daily schedule'],
        'manual': ['手动触发', 'manual']
      };
      var rn = reasonMap[sd.reason] ? L(reasonMap[sd.reason][0], reasonMap[sd.reason][1]) : (sd.reason || '');
      h += '<div class="dd-update dd-has-update"><div class="dd-update-t">⏻ ' + L('自动', 'Auto ') + actLabel(sdAct) + L('已进入倒计时', ' countdown running') + '</div>' +
        '<div class="dd-update-d">' + L('剩余约 ', 'about ') + left + L(' 秒', ' s') + (rn ? ' · ' + L('场景：', 'reason: ') + esc(rn) : '') + (sd.dryRun ? ' · ' + L('演练模式，不会真的执行', 'dry-run, will not really run') : '') + '</div>' +
        '<div class="dd-btnrow"><button class="dd-btn dd-danger" data-act="pc-shutdown-cancel">' + L('取消倒计时', 'Cancel countdown') + '</button></div></div>';
    }

    // v1.8.6：最近一次电源动作结果（守护仍在运行 = 上次关机没生效，明确告警而非静默）
    if (sd.lastFiredAt && !sd.scheduled && !sd.dryRun && sd.lastMode !== 'dry-run' && sd.lastMode !== 'simulated') {
      var fireAgo = Math.max(0, Math.round((Date.now() - sd.lastFiredAt) / 1000));
      h += '<div class="dd-update dd-has-update"><div class="dd-update-t">⚠ ' +
        (sd.lastError ? L('上次电源命令报错', 'Last power command failed') : L('上次电源动作未关机', 'Last power action did not shut down')) + '</div>' +
        '<div class="dd-update-d">' + esc(String(sd.lastError || L('已执行系统动作，但守护仍在运行：可能被应用或系统策略阻止；已尝试一次 /f 强制重试', 'System action fired but daemon still runs: likely blocked by an app or policy; one /f retry was attempted')).slice(0, 220)) +
        ' · ' + fireAgo + L(' 秒前', 's ago') + (sd.lastFireForce ? ' · /f' : '') +
        (sd.lastFireCode !== null && sd.lastFireCode !== undefined ? ' · ' + L('退出码 ', 'exit ') + esc(String(sd.lastFireCode)) : '') + '</div></div>';
    }

    // 豆包状态监测 + 自动开启豆包
    var dg = remote.doubao || {};
    var autoDg = !!(remote.config && remote.config.autoRestartDoubao);
    h += '<div class="dd-sec">' + L('豆包状态监测', 'Doubao status monitor') + '</div>';
    h += '<div class="dd-card">';
    h += '<div class="dd-row"><div class="dd-col"><div class="dd-label">' + L('检测到豆包关闭时自动开启豆包', 'Auto-launch Doubao when it is closed') + '</div><div class="dd-desc">' + L('豆包自动更新后有时会退出且不再启动；开启后会定期检查豆包进程，关闭时自动用调试端口重新拉起', 'Checks Doubao process periodically; relaunches with debug port if closed') + '</div></div>' + sw('pc-doubao-auto', autoDg) + '</div>';
    var dgState = (dg.running === null || dg.running === undefined)
      ? L('尚未检测', 'not checked yet')
      : (dg.running ? L('运行中', 'running') : L('未运行', 'not running'));
    h += '<div class="dd-stats">' + L('豆包进程：', 'Doubao process: ') + dgState +
      (dg.lastCheckAt ? ' · ' + L('最近检测 ', 'checked ') + fmtTime(dg.lastCheckAt) : '') +
      (dg.launchCount ? ' · ' + L('累计自动开启 ', 'auto-launched ') + dg.launchCount + L(' 次', '×') : '') +
      (dg.lastLaunchAt ? ' · ' + L('上次拉起 ', 'last launch ') + fmtTime(dg.lastLaunchAt) + (dg.lastLaunchOk === false ? ' ' + L('（失败）', '(failed)') : '') : '') +
      '</div>';
    if (dg.lastError) h += '<div class="dd-stats" style="color:#ef4444">' + esc(dg.lastError) + '</div>';
    h += '<div class="dd-btnrow"><button class="dd-btn" data-act="pc-doubao-check">' + L('立即检查豆包状态', 'Check Doubao status now') + '</button></div>';
    h += '</div>';

    h += '<div class="dd-note">' + L('休眠抑制：Windows 用 SetThreadExecutionState 循环，macOS 用 caffeinate，Linux 用 systemd-inhibit。电源动作使用系统命令（关机/重启/睡眠/休眠/锁屏），倒计时期间新任务启动会自动取消；演练模式 DD_POWER_DRY_RUN=1 只记录不执行。豆包自动开启使用普通权限拉起客户端并带调试端口。', 'Sleep prevention uses OS APIs. Power actions use OS commands; starting a new task cancels a pending countdown; DD_POWER_DRY_RUN=1 records only. Auto-launch starts Doubao with the debug port under normal privileges.') + '</div>';
    return h;
  };

  RENDER.about = function () {
    var a = remote.about || {};
    var h = '';
    h += '<div class="dd-card"><div class="dd-row"><div class="dd-col"><div class="dd-label">豆Flow</div><div class="dd-desc">v' + esc(a.version || VERSION) + ' · ' + L('豆包桌面端自动化控制台（DBFlow · CDP 注入，不改安装包）', 'DBFlow desktop automation console via CDP') + '</div></div></div>';
    h += '<div class="dd-row"><div class="dd-col"><div class="dd-label">' + L('数据目录', 'Data dir') + '</div><div class="dd-desc">' + esc(a.home || '') + '</div></div></div>';
    h += '<div class="dd-row"><div class="dd-col"><div class="dd-label">' + L('审计日志', 'Audit logs') + '</div><div class="dd-desc">' + esc(a.auditDir || '') + '</div></div></div>';
    h += '<div class="dd-row"><div class="dd-col"><div class="dd-label">' + L('运行环境', 'Runtime') + '</div><div class="dd-desc">' + esc(a.platform || '') + ' · Node ' + esc(a.node || '') + '</div></div></div>';
    h += '<div class="dd-row"><div class="dd-col"><div class="dd-label">' + L('发送错误诊断', 'Diagnostics') + '</div><div class="dd-desc">' + L('仅本机日志，不上传（未接入远程上报）', 'Local-only logs, no remote upload') + '</div></div>' + sw('ab-diag', !!(remote.config && remote.config.diagnostics)) + '</div></div>';
    h += '<div class="dd-btnrow"><button class="dd-btn dd-primary" data-act="about-check">' + L('检查更新', 'Check update') + '</button><button class="dd-btn" data-act="about-refresh">' + L('刷新状态', 'Refresh') + '</button></div>';
    var u = ui.updateInfo;
    if (u && u.checkedAt) {
      if (u.failed) {
        h += '<div class="dd-update dd-update-fail"><div class="dd-update-t">! ' + L('检查更新失败', 'Update check failed') + '</div>' +
          '<div class="dd-update-d">' + esc(u.note || '') + '</div></div>';
      } else if (u.updateAvailable) {
        h += '<div class="dd-update dd-has-update"><div class="dd-update-t">' + L('发现新版本', 'New version available') + ' v' + esc(u.latest) + ' 🎉</div>' +
          '<div class="dd-update-d">' + (u.note ? esc(u.note) + '<br>' : '') + L('当前版本', 'Current') + ' v' + esc(u.current) + '</div>' +
          '<div class="dd-btnrow"><button class="dd-btn dd-primary" data-act="about-download">' + L('前往下载', 'Download') + '</button></div></div>';
      } else {
        h += '<div class="dd-update dd-no-update"><div class="dd-update-t">✓ ' + L('已是最新版本', 'You are up to date') + ' v' + esc(u.current || u.latest) + '</div>' +
          '<div class="dd-update-d">' + (u.note ? esc(u.note) : L('检查于', 'Checked at') + ' ' + esc(u.checkedAt)) + '</div></div>';
      }
    }
    // 更新包下载校验与暂存（不静默安装、不覆盖运行中目录）
    var up = (a.update || {});
    h += '<div class="dd-sec">' + L('更新包下载与暂存（不静默安装）', 'Update download & staging (no silent install)') + '</div>';
    h += '<div class="dd-card" data-el="update-panel">';
    if (u && u.checkedAt && u.updateAvailable) {
      h += '<div class="dd-update-d">' + L('发现 v', 'Found v') + esc(u.latest) + L('：可先下载到数据目录并校验大小与 SHA-256，再解压到新目录；不会覆盖正在运行的版本。', ': download to the data dir, verify size & SHA-256, then extract into a new folder; the running version is never overwritten.') + '</div>';
      h += '<div class="dd-btnrow"><button class="dd-btn dd-primary" data-act="upd-download">' + L('下载并校验 v', 'Download & verify v') + esc(u.latest) + '</button></div>';
    } else if (!up.lastDownload) {
      h += '<div class="dd-empty">' + L('先点上方「检查更新」发现新版本后，可在这里下载并校验。', 'Check for updates first, then download and verify here.') + '</div>';
    }
    if (up.lastDownload) {
      h += '<div class="dd-stats">' + L('已下载：', 'Downloaded: ') + 'v' + esc(up.lastDownload.version) + ' · ' + fmtBytes(up.lastDownload.size) + ' · ' + L('校验通过 ', 'verified ') + esc(fmtDate(Date.parse(up.lastDownload.verifiedAt) || Date.now())) + '</div>';
      h += '<div class="dd-pre">sha256 ' + esc(up.lastDownload.sha256) + '</div>';
    }
    if (up.staged) {
      h += '<div class="dd-update dd-no-update"><div class="dd-update-t">✓ ' + L('已暂存 v', 'Staged v') + esc(up.staged.version) + '</div>' +
        '<div class="dd-update-d">' + esc(fmtDate(Date.parse(up.staged.stagedAt) || Date.now())) + ' · ' + (up.staged.files || 0) + L(' 个文件 · ', ' files · ') + fmtBytes(up.staged.bytes) + '<br>' + esc(up.staged.dir || '') + '</div>' +
        '<div class="dd-update-d">' + L('请先停止当前版本（Stop-DBFlow.cmd），再运行上面新目录里的 Start-DBFlow.cmd；账号与数据保留在数据目录。', 'Stop the current version first (Stop-DBFlow.cmd), then run Start-DBFlow.cmd in the new folder above; accounts and data stay in the data dir.') + '</div></div>';
    }
    if (up.lastDownload) {
      h += '<div class="dd-btnrow"><button class="dd-btn" data-act="upd-stage">' + L('校验并解压暂存', 'Verify & extract to staging') + '</button>' +
        '<button class="dd-btn" data-act="upd-download">' + L('重新下载', 'Download again') + '</button></div>';
    }
    h += '</div>';
    h += '<div class="dd-note">' + L('更新安全：仅允许 https 下载链接（本地测试源除外）；下载后校验大小与 SHA-256，暂存解压前再校验一次；拒绝 ZIP 路径穿越、符号链接与超大包；不会静默安装或覆盖运行中目录。', 'Update safety: https-only links (except local test source); size & SHA-256 checked on download and again before extraction; ZIP path traversal, symlinks and oversized archives rejected; no silent install or overwrite.') + '</div>';
    h += '<div class="dd-note">' + L('关于 Windows UAC：管理员授权弹窗在系统安全桌面，本工具无法自动点击，只做检测提醒并暂停关机倒计时；不影响豆包页面内的自动授权与自动续接。', 'About Windows UAC: admin prompts live on the secure desktop; this tool never clicks them, only detects/reminds and pauses power countdown, without affecting in-page auto-allow or auto-continue.') + '</div>';
    h += '<div class="dd-note">' + L('参考 WorkDaddy 的开源实现与功能布局；豆包官方无隶属关系。', 'Inspired by WorkDaddy; not affiliated with Doubao.') + '</div>';
    return h;
  };

  RENDER.privacy = function () {
    var p = ui.privacy || {};
    var inv = p.data || {};
    var cats = inv.categories || [];
    function fbytes(n) {
      n = Number(n) || 0;
      if (n < 1024) return n + ' B';
      if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
      return (n / 1024 / 1024).toFixed(2) + ' MB';
    }
    var h = '';
    h += '<div class="dd-sec">' + L('本机数据清单', 'Local data inventory') + '</div>';
    h += '<div class="dd-card"><div class="dd-desc">' +
      L('以下数据全部保存在本机 <code>' + esc(String(inv.home || '')) + '</code>，不上传云端。账号快照、审计与运行日志可能包含敏感内容，请仅在本机保管。',
        'Everything below stays on this machine at <code>' + esc(String(inv.home || '')) + '</code> and is never uploaded. Account snapshots, audit and runtime logs may contain sensitive data.') +
      '</div><div class="dd-stats">' + L('合计 ', 'Total ') + fbytes(inv.totalBytes) + ' · ' + L('更新于 ', 'Updated ') + fmtDate(inv.generatedAt) + '</div>';
    if (p.error) h += '<div class="dd-item" style="color:var(--dd-err-t)">' + esc(p.error) + '</div>';
    if (!cats.length && !p.loading) h += '<div class="dd-empty">' + L('暂无清单数据，点「刷新清单」重试', 'No inventory yet; click Refresh') + '</div>';
    cats.forEach(function (c) {
      h += '<div class="dd-row"><div class="dd-col"><div class="dd-label">' +
        L(c.zh, c.en) + (c.sensitive ? ' <span style="color:var(--dd-warn-t);font-size:.86em">' + L('· 敏感', '· sensitive') + '</span>' : '') +
        (c.protected ? ' <span style="color:var(--dd-ok-t);font-size:.86em">' + L('· 受保护', '· protected') + '</span>' : '') +
        '</div><div class="dd-desc">' + esc(c.path) + ' · ' + c.files + L(' 个文件', ' files') +
        (c.modifiedAt ? ' · ' + fmtDate(c.modifiedAt) : '') + '</div></div><span class="dd-badge">' + fbytes(c.bytes) + '</span></div>';
    });
    h += '<div class="dd-btnrow"><button class="dd-btn dd-sm" data-act="privacy-reload">' + L('刷新清单', 'Refresh') + '</button>' +
      '<button class="dd-btn dd-sm dd-primary" data-act="privacy-export">' + L('一键导出 ZIP', 'Export ZIP') + '</button></div>';
    h += '<label class="dd-row" style="cursor:pointer"><input type="checkbox" id="dd-priv-token">' +
      '<span class="dd-desc">' + L('导出时包含本地 API 令牌明文（默认关闭，含令牌的压缩包请勿外传）', 'Include local API token in export (off by default; never share such archives)') + '</span></label>';
    var le = p.lastExport;
    if (le && le.file) {
      h += '<div class="dd-stats">' + L('最近导出：', 'Latest: ') + esc(le.file) + ' · ' + fbytes(le.size) +
        ' · ' + le.entries + L(' 项', ' entries') + ' <button class="dd-btn dd-sm" data-act="privacy-download" data-file="' + esc(le.file) + '">' + L('下载', 'Download') + '</button></div>';
    }
    h += '</div>';
    h += '<div class="dd-sec">' + L('令牌与审计维护', 'Token & audit maintenance') + '</div>';
    h += '<div class="dd-card"><div class="dd-desc">' +
      L('轮换令牌会立即作废旧令牌并同步到已注入面板；审计达到 5MB 时自动轮转，最多保留 3 份历史（.1/.2/.3）。',
        'Rotating the token immediately revokes the old one and syncs open panels. Audit logs rotate automatically at 5MB, keeping up to 3 archives (.1/.2/.3).') +
      '</div><div class="dd-btnrow"><button class="dd-btn dd-sm" data-act="privacy-rotate-token">' + L('轮换本地令牌', 'Rotate token') + '</button>' +
      '<button class="dd-btn dd-sm" data-act="privacy-rotate-audit">' + L('立即轮转审计', 'Rotate audit now') + '</button></div></div>';
    h += '<div class="dd-sec">' + L('一键清除', 'Clear local data') + '</div>';
    h += '<div class="dd-card"><div class="dd-desc" style="color:var(--dd-warn-t)">' +
      L('危险操作：按范围删除本机数据，不可恢复。单实例锁、守护/伴随心跳与本地令牌文件受保护，不会被清除；不会停止守护或关闭豆包。',
        'Danger: deletes local data irreversibly. The instance lock, daemon/companion heartbeats and token file are protected; the daemon and Doubao are never stopped.') +
      '</div><div class="dd-inline" style="margin-top:6px"><select class="dd-inp" id="dd-priv-scope" style="margin-top:0">' +
      [['audit', L('审计日志', 'Audit logs')], ['logs', L('运行日志', 'Runtime logs')], ['accounts', L('账号快照', 'Account snapshots')],
        ['settings', L('设置与增强', 'Settings')], ['exports', L('导出文件', 'Exports')], ['all', L('全部可清除数据', 'All clearable data')]]
        .map(function (o) { return '<option value="' + o[0] + '">' + o[1] + '</option>'; }).join('') +
      '</select><button class="dd-btn dd-sm" data-act="privacy-clear">' + L('清除', 'Clear') + '</button></div>' +
      '<input class="dd-inp" id="dd-priv-confirm" placeholder="' + L('输入 CLEAR 以确认', 'Type CLEAR to confirm') + '" style="margin-top:6px"></div>';
    return h;
  };

  RENDER.settings = function () {
    var c = remote.config || {};
    var h = '';
    h += '<div class="dd-sec">' + L('面板外观', 'Panel appearance') + '</div>';
    h += '<div class="dd-chips">';
    [['system', '跟随系统', 'System'], ['light', '浅色', 'Light'], ['dark', '深色', 'Dark']].forEach(function (m) {
      h += '<button class="dd-chip' + (ui.appearance === m[0] ? ' on' : '') + '" data-act="ui-appearance" data-v="' + m[0] + '">' + L(m[1], m[2]) + '</button>';
    });
    h += '</div>';
    h += '<div class="dd-sec">' + L('字号', 'Font size') + '</div><div class="dd-chips">';
    [[0, '小', 'Small'], [1, '中', 'Medium'], [2, '大', 'Large']].forEach(function (m) {
      h += '<button class="dd-chip' + (ui.fontScale === m[0] ? ' on' : '') + '" data-act="ui-fs" data-v="' + m[0] + '">' + L(m[1], m[2]) + '</button>';
    });
    h += '</div>';
    h += '<div class="dd-sec">' + L('密度', 'Density') + '</div><div class="dd-chips">';
    [['comfortable', '舒适', 'Comfortable'], ['compact', '紧凑', 'Compact']].forEach(function (m) {
      h += '<button class="dd-chip' + (ui.density === m[0] ? ' on' : '') + '" data-act="ui-density" data-v="' + m[0] + '">' + L(m[1], m[2]) + '</button>';
    });
    h += '</div>';
    h += '<div class="dd-sec">' + L('导航布局', 'Navigation') + '</div>';
    h += '<div class="dd-card"><div class="dd-row"><div class="dd-col"><div class="dd-label">' + L('经典九标签导航', 'Classic 9-tab navigation') + '</div><div class="dd-desc">' + L('回退到 v1.7 的九标签布局；关闭则使用五组导航（首页 / 运行 / 资产 / 自动化 / 系统）', 'Fall back to the v1.7 nine-tab layout; off uses 5 groups (Home / Run / Assets / Automation / System)') + '</div></div>' + sw('ui-classic', !!ui.classic) + '</div></div>';
    h += '<div class="dd-sec">' + L('悬浮球位置', 'Floating button') + '</div>';
    h += '<div class="dd-card"><div class="dd-row"><div class="dd-col"><div class="dd-label">' + L('移动悬浮球', 'Move the floating button') + '</div><div class="dd-desc">' + L('按住悬浮球可拖到任意位置，位置会记住（面板会自动避开屏幕边缘）；这里可还原到默认右下角。', 'Drag the floating button anywhere; its position is remembered and the panel stays inside the window. Reset it to the default bottom-right corner here.') + '</div></div><button class="dd-btn dd-sm" data-act="fab-reset">' + L('还原位置', 'Reset') + '</button></div></div>';
    h += '<div class="dd-sec">' + L('语言', 'Language') + '</div>';
    h += '<div class="dd-chips"><button class="dd-chip' + (ui.lang !== 'en' ? ' on' : '') + '" data-act="set-lang" data-lang="zh">中文</button><button class="dd-chip' + (ui.lang === 'en' ? ' on' : '') + '" data-act="set-lang" data-lang="en">English</button></div>';
    h += '<div class="dd-sec">' + L('通知与免打扰时段', 'Notifications & quiet hours') + '</div>';
    var ncfg = remote.notify || {};
    var nst = remote.notifications || {};
    var nev = ncfg.events || {};
    h += '<div class="dd-card" data-el="notify-config">';
    h += '<div class="dd-desc">' + L('优先用页面桌面通知提醒；不可用时自动降级为悬浮球角标与面板通知列表，不阻塞任何流程。免打扰时段内只记入面板、不弹桌面通知（UAC / 登录失效等紧急提醒仍会提示）。', 'Uses page desktop notifications first; when unavailable it falls back to the floating badge and this panel list. During quiet hours notices are recorded here only — urgent UAC / login alerts still notify.') + '</div>';
    h += '<div class="dd-row"><div class="dd-col"><div class="dd-label">' + L('通知总开关', 'Notifications') + '</div><div class="dd-desc">' + L('关闭后不弹桌面通知，也不记录面板通知（事件审计不受影响）', 'Off: no desktop popups and no panel notices (audit log is unaffected)') + '</div></div>' +
      sw('notify-toggle', ncfg.enabled !== false, ' data-key="enabled"') + '</div>';
    h += '<div class="dd-row"><div class="dd-col"><div class="dd-label">' + L('桌面通知', 'Desktop notifications') + '</div><div class="dd-desc">' + L('尝试调用页面 Notification；关闭或不可用则只记入面板', 'Try the page Notification API; off or unavailable falls back to the panel') + '</div></div>' +
      sw('notify-toggle', ncfg.desktop !== false, ' data-key="desktop"') + '</div>';
    h += '<div class="dd-row"><div class="dd-col"><div class="dd-label">' + L('免打扰时段', 'Quiet hours') + '</div><div class="dd-desc">' + L('时段内静音桌面通知，仅记入面板（支持跨零点，起止相同视为不生效）', 'Silence desktop popups during this window, record to the panel only (cross-midnight ok; equal start/end = off)') + '</div></div>' +
      sw('notify-toggle', !!ncfg.quietEnabled, ' data-key="quietEnabled"') + '</div>';
    h += '<div class="dd-inline" style="margin-top:6px"><span class="dd-desc" style="flex:1">' + L('开始 / 结束（HH:MM）', 'Start / end (HH:MM)') + '</span>' +
      '<input class="dd-inp" id="dd-notify-qs" type="time" value="' + esc(String(ncfg.quietStart || '22:00')) + '" style="width:104px;margin-top:0">' +
      '<input class="dd-inp" id="dd-notify-qe" type="time" value="' + esc(String(ncfg.quietEnd || '08:00')) + '" style="width:104px;margin-top:0">' +
      '<button class="dd-btn dd-sm dd-primary" data-act="notify-save">' + L('保存', 'Save') + '</button></div>';
    h += '<div class="dd-row" style="margin-top:8px"><div class="dd-col"><div class="dd-label">' + L('通知事件', 'Events') + '</div><div class="dd-desc">' + L('选择哪些事件产生通知', 'Choose which events notify') + '</div></div></div>';
    [
      ['login', '登录失效', 'Login expired'],
      ['uac', 'UAC 待人工确认', 'UAC pending'],
      ['missed', '授权漏检 / 放行失败', 'Auth missed / failed'],
      ['power', '关机未生效', 'Power failed'],
      ['automation', '自动化失败与 notify 步骤', 'Automation failures & notify step'],
      ['adapt', '豆包升级适配异常', 'Doubao upgrade adapt issue']
    ].forEach(function (ev) {
      h += '<div class="dd-row"><div class="dd-col"><div class="dd-label">' + L(ev[1], ev[2]) + '</div></div>' +
        sw('notify-event', nev[ev[0]] !== false, ' data-cat="' + ev[0] + '"') + '</div>';
    });
    h += '<div class="dd-inline" style="margin-top:6px"><input class="dd-inp" id="dd-notify-test" placeholder="' + L('测试通知内容（留空用默认）', 'Test notification text (optional)') + '" style="margin-top:0">' +
      '<button class="dd-btn dd-sm dd-primary" data-act="notify-test">' + L('发送测试通知', 'Send test') + '</button></div>';
    h += '<div class="dd-btnrow"><button class="dd-btn dd-sm" data-act="notify-read-all">' + L('全部已读', 'Mark all read') + '</button>' +
      '<button class="dd-btn dd-sm" data-act="notify-clear">' + L('清空通知', 'Clear') + '</button></div>';
    h += '<div class="dd-stats" data-el="notify-state">' + L('未读 ', 'unread ') + (Number(nst.unread) || 0) + ' · ' +
      (nst.quietActive ? L('免打扰时段生效中', 'quiet hours active') : L('当前未在免打扰时段', 'not in quiet hours')) +
      (ncfg.enabled === false ? ' · ' + L('通知已关闭', 'notifications off') : '') + '</div>';
    var nList = nst.items || [];
    if (!nList.length) h += '<div class="dd-empty">' + L('暂无通知记录', 'No notifications yet') + '</div>';
    nList.slice(0, 12).forEach(function (n) {
      h += '<div class="dd-item" data-notify-id="' + esc(n.id) + '"><div class="dd-col"><div class="dd-item-title">' + esc(String(n.text || '').slice(0, 120)) + '</div>' +
        '<div class="dd-item-sub">' + fmtDate(n.at) + ' · ' + (n.quiet ? L('免打扰时段', 'quiet hours') : (n.desktop ? L('桌面通知', 'desktop') : L('面板通知', 'panel'))) + (n.read ? ' · ' + L('已读', 'read') : '') + '</div></div>' +
        (n.read ? '' : '<div class="dd-item-acts"><button class="dd-btn dd-sm" data-act="notify-read" data-id="' + esc(n.id) + '">' + L('已读', 'Read') + '</button></div>') + '</div>';
    });
    h += '</div>';
    h += '<div class="dd-sec">' + L('本地接口', 'Local API') + '</div><div class="dd-pre">' + esc(API_BASE) + '</div>';
    h += '<div class="dd-sec">' + L('诊断', 'Diagnostics') + '</div>';
    h += '<div class="dd-card"><div class="dd-row"><div class="dd-col"><div class="dd-label">' + L('记录本机诊断日志', 'Local diagnostics') + '</div><div class="dd-desc">' + L('只写本地文件，默认开启', 'Local files only, on by default') + '</div></div>' + sw('set-diag', c.diagnostics !== false) + '</div></div>';
    h += '<div class="dd-btnrow"><button class="dd-btn" data-act="reload">' + L('重新连接本地服务', 'Reconnect') + '</button></div>';
    h += '<div class="dd-note">' + L('说明：本工具不会自动点击 Windows UAC 管理员弹窗，也不会提权；UAC 期间只提醒并暂停关机倒计时，不影响自动授权。', 'Note: this tool never clicks Windows UAC prompts and never elevates; during UAC it only reminds and pauses power countdown, without affecting auto-allow.') + '</div>';
    return h;
  };

  /* ---------- 本地（免打扰）DOM 同步 ---------- */

  function syncLocalDom() {
    var els = body.querySelectorAll('[data-act]');
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (el.getAttribute('data-act') === 'nd-master') el.checked = state.master;
      else if (el.getAttribute('data-act') === 'nd-auto') el.checked = !!state.autoOnRun;
      else if (el.getAttribute('data-act') === 'nd-rule') el.checked = !!state.rules[el.getAttribute('data-rule')];
    }
    if (dom.logsEl) renderLocalLogs();
  }

  function renderLocalLogs() {
    var box = body.querySelector('[data-el="logs"]');
    if (!box) return;
    dom.logsEl = box;
    var list = state.logs.slice(-12);
    if (!list.length) { box.innerHTML = '<div class="dd-empty">' + L('暂无记录', 'No logs') + '</div>'; return; }
    box.innerHTML = list.map(function (item) {
      return '<div class="dd-litem dd-' + esc(item.kind || 'info') + '"><span class="dd-time">' + fmtTime(item.t) + '</span><span class="dd-msg">' + esc(item.msg) + '</span></div>';
    }).join('');
    box.scrollTop = box.scrollHeight;
  }

  /* ---------- 交互 ---------- */

  function refresh(keepTab) {
    return loadRemote(true).then(function () { renderTabs(); renderActive(); applyEnhanceSideEffects(); try { placePanel(); } catch (e) { /* ignore */ } }).catch(function (e) { toast(L('刷新失败：', 'Refresh failed: ') + e.message); });
  }

  /** v1.9.4 会话全文搜索：无关键词/筛选时回到全部列表；否则请求服务端搜索并重绘会话页 */
  function runSessionSearch() {
    var ss = ui.sesSearch;
    ss.error = '';
    var active = !!(ss.q || ss.tag || ss.favOnly);
    if (!active) {
      ss.active = false; ss.items = []; ss.total = 0; ss.loading = false;
      if (ui.tab === 'sessions') renderActive();
      return Promise.resolve(null);
    }
    ss.loading = true;
    return api('POST', '/api/sessions', { action: 'search', q: ss.q, tag: ss.tag, favorite: ss.favOnly, limit: 200 }).then(function (r) {
      ss.loading = false;
      ss.active = true;
      ss.items = r.items || [];
      ss.total = Number(r.total) || 0;
      if (remote && Array.isArray(r.tags)) remote.sessionTags = r.tags;
      if (ui.tab === 'sessions') renderActive();
      return r;
    }).catch(function (e) {
      ss.loading = false;
      ss.error = e && e.message ? e.message : String(e);
      if (ui.tab === 'sessions') renderActive();
      throw e;
    });
  }

  function sessionById(id) {
    var fromList = (remote && (remote.sessions || []).find(function (x) { return x.id === id; })) || null;
    if (fromList) return fromList;
    return (ui.sesSearch.items || []).find(function (x) { return x.id === id; }) || null;
  }

  function onBodyChange(e) {
    var el = e.target;
    if (!el || !el.getAttribute) return;
    var act = el.getAttribute('data-act');
    if (act === 'nd-master') {
      manualOverride();
      state.master = !!el.checked; markUserOff(!state.master); persist(); addLog('info', '免打扰模式已' + (state.master ? '手动开启' : '手动关闭')); syncLocalDom();
    } else if (act === 'nd-auto') {
      state.autoOnRun = !!el.checked;
      if (!state.autoOnRun && state.autoArmed) {
        var pv0 = state.prev || { master: false, rules: {} };
        state.master = !!pv0.master;
        Object.keys(state.rules).forEach(function (k) { state.rules[k] = !!(pv0.rules && pv0.rules[k]); });
        state.autoArmed = false; state.prev = null;
        addLog('info', '已停用「运行自动开启」，并还原为之前的设置');
      } else if (state.autoOnRun) {
        state.running = false; // 立刻重新检测：若正有任务在运行会马上生效
        addLog('info', '已启用「任务/项目运行时自动开启」');
      } else {
        addLog('info', '已停用「任务/项目运行时自动开启」');
      }
      persist(); syncLocalDom();
    } else if (act === 'nd-rule') {
      manualOverride();
      var k = el.getAttribute('data-rule');
      state.rules[k] = !!el.checked;
      if (el.checked) { state.master = true; markUserOff(false); }
      persist(); addLog('info', '规则「' + k + '」已' + (el.checked ? '开启' : '关闭')); syncLocalDom();
    } else if (act === 'enh-toggle') {
      var key = el.getAttribute('data-key');
      var patch = {}; patch[key] = !!el.checked;
      api('POST', '/api/enhance', { patch: patch }).then(function () { refresh(); }).catch(function (err) { toast(err.message); });
    } else if (act === 'notify-toggle') {
      var nk = el.getAttribute('data-key');
      var np = {}; np[nk] = !!el.checked;
      api('POST', '/api/notify', { action: 'config', patch: np }).then(function () { refresh(); }).catch(function (err) { toast(err.message); });
    } else if (act === 'notify-event') {
      var nec = el.getAttribute('data-cat');
      var nevPatch = {}; nevPatch[nec] = !!el.checked;
      api('POST', '/api/notify', { action: 'config', patch: { events: nevPatch } }).then(function () { refresh(); }).catch(function (err) { toast(err.message); });
    } else if (act === 'th-takeover') {
      api('POST', '/api/theme', { takeOver: !!el.checked }).then(function () { refresh(); }).catch(function (err) { toast(err.message); });
    } else if (act === 'pc-prevent') {
      api('POST', '/api/power', { action: el.checked ? 'prevent' : 'allow' }).then(function () { refresh(); }).catch(function (err) { toast(err.message); });
    } else if (act === 'pc-auto') {
      api('POST', '/api/power', { autoRestore: !!el.checked }).then(function () { refresh(); }).catch(function (err) { toast(err.message); });
    } else if (act === 'pc-shutdown') {
      api('POST', '/api/power', { shutdownAfterTasks: !!el.checked }).then(function () { refresh(); }).catch(function (err) { toast(err.message); });
    } else if (act === 'pc-shutdown-delay') {
      api('POST', '/api/power', { shutdownDelaySec: Number(el.value) }).then(function () { refresh(); }).catch(function (err) { toast(err.message); });
    } else if (act === 'pc-power-action') {
      api('POST', '/api/power', { powerAction: el.value }).then(function () { refresh(); }).catch(function (err) { toast(err.message); });
    } else if (act === 'pc-shutdown-page') {
      api('POST', '/api/power', { shutdownAfterPageTasks: !!el.checked }).then(function () { refresh(); }).catch(function (err) { toast(err.message); });
    } else if (act === 'pc-idle-enable') {
      var on = !!el.checked;
      var mins = on ? (Number(localStorage.getItem('dd-idle-last-min')) || 5) : 0;
      api('POST', '/api/power', { shutdownWhenIdleMinutes: mins }).then(function () {
        toast(on ? L('已开启空闲自动关机（' + mins + ' 分钟）', 'Idle auto power ON (' + mins + ' min)') : L('已关闭空闲自动关机', 'Idle auto power OFF'));
        refresh();
      }).catch(function (err) { toast(err.message); });
    } else if (act === 'pc-idle-minutes') {
      var im = Number(el.value) || 0;
      if (im > 0) { try { localStorage.setItem('dd-idle-last-min', String(im)); } catch (e) {} }
      api('POST', '/api/power', { shutdownWhenIdleMinutes: im }).then(function () { refresh(); }).catch(function (err) { toast(err.message); });
    } else if (act === 'pc-schedule-at') {
      api('POST', '/api/power', { scheduleAt: el.value || '' }).then(function () { refresh(); }).catch(function (err) { toast(err.message); });
    } else if (act === 'pc-daily-time') {
      api('POST', '/api/power', { dailyTime: el.value || '' }).then(function () { refresh(); }).catch(function (err) { toast(err.message); });
    } else if (act === 'pc-wait-idle') {
      api('POST', '/api/power', { waitForIdle: !!el.checked }).then(function () { refresh(); }).catch(function (err) { toast(err.message); });
    } else if (act === 'pc-force-shutdown') {
      api('POST', '/api/power', { forceShutdown: !!el.checked }).then(function () { refresh(); }).catch(function (err) { toast(err.message); });
    } else if (act === 'pc-doubao-auto') {
      api('POST', '/api/doubao', { autoRestart: !!el.checked }).then(function () { refresh(); }).catch(function (err) { toast(err.message); });
    } else if (act === 'auto-toggle') {
      api('POST', '/api/automations', { action: 'toggle', id: el.getAttribute('data-id'), enabled: !!el.checked }).then(function () { refresh(); }).catch(function (err) { toast(err.message); });
    } else if (act === 'ab-diag' || act === 'set-diag') {
      api('POST', '/api/config', { diagnostics: !!el.checked }).then(function () { refresh(); }).catch(function (err) { toast(err.message); });
    } else if (act === 'ui-classic') {
      ui.classic = !!el.checked;
      saveUiPrefs();
      if (ui.classic && ['home', 'audit', 'calibrate'].indexOf(ui.tab) !== -1) {
        ui.tab = ui.tab === 'calibrate' ? 'settings' : 'enhance';
      }
      if (!ui.classic && !isValidTab(ui.tab)) ui.tab = 'home';
      renderTabs();
      renderHead();
      renderActive();
      toast(ui.classic ? L('已切换为经典九标签导航', 'Classic 9-tab navigation enabled') : L('已切换为五组导航', '5-group navigation enabled'));
    }
  }

  function downloadFile(filename, content, mime) {
    var blob = content instanceof Blob ? content : new Blob([content], { type: mime || 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  }

  function base64ToBlob(b64, mime) {
    var bin = atob(b64);
    var arr = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return new Blob([arr], { type: mime || 'application/zip' });
  }

  function onBodyClick(e) {
    var el = e.target.closest ? e.target.closest('[data-act]') : null;
    if (!el || el.tagName === 'INPUT') return;
    var act = el.getAttribute('data-act');
    var id = el.getAttribute('data-id');
    var done = function (msg) { if (msg) toast(msg); refresh(); };
    var fail = function (err) { toast(L('失败：', 'Failed: ') + (err && err.message ? err.message : err)); };

    if (act === 'reload') { loadRemote().then(function () { renderTabs(); renderActive(); }).catch(function () {}); return; }
    if (act === 'home-toggle-auto') {
      var allOnNow = state.master && Object.keys(state.rules).every(function (k) { return state.rules[k]; });
      manualOverride();
      state.master = !allOnNow;
      Object.keys(state.rules).forEach(function (k) { state.rules[k] = !allOnNow; });
      markUserOff(allOnNow);
      persist();
      addLog('info', allOnNow ? '已关闭自动授权' : '已开启自动授权');
      renderActive();
      return;
    }
    if (act === 'home-cancel-power') { api('POST', '/api/power', { action: 'shutdown-cancel' }).then(function () { done(L('已取消关机倒计时', 'Power countdown cancelled')); }).catch(fail); return; }
    if (act === 'home-audit') { ui.tab = 'audit'; renderTabs(); renderHead(); renderActive(); return; }
    if (act === 'home-audit-issue') {
      // v1.9.1 R3：从异常告警条直达审计，优先筛到最近一条异常类型
      var issues = (remote && remote.audit && remote.audit.issues) || [];
      var firstType = issues.length ? issues[0].type : '';
      ui.audit = ui.audit || {};
      ui.audit.type = firstType || '';
      ui.tab = 'audit';
      renderTabs(); renderHead(); renderActive();
      ensureAudit(true);
      return;
    }
    if (act === 'home-calibrate') { ui.tab = 'calibrate'; renderTabs(); renderHead(); renderActive(); return; }
    if (act === 'home-guard-selftest') {
      // v1.9.1 R2：自愈链路自检（只读演练，不真杀豆包/不影响运行任务）
      var btn = body.querySelector('[data-act="home-guard-selftest"]');
      if (btn) { btn.disabled = true; btn.textContent = L('自检中…', 'Testing…'); }
      api('POST', '/api/doubao', { action: 'selftest' }).then(function (r) {
        if (r && r.ok && r.ok !== true && r.launched !== 1) {
          toast(L('自检未通过：自愈链路异常，请看审计', 'Self-check failed: healing link abnormal, see audit'));
        } else if (r && r.launched === 1) {
          toast(L('✓ 自愈自检通过：断连时守护能正常拉起（mock 演练，未动豆包）', '✓ Self-check passed: guard relaunches on disconnect (mock, Doubao untouched)'));
        } else {
          toast(L('自检结果：', 'Self-check: ') + JSON.stringify(r).slice(0, 120));
        }
        refresh();
      }).catch(function (err) {
        toast(L('自检请求失败：', 'Self-check request failed: ') + err.message);
        refresh();
      });
      return;
    }
    if (act === 'uac-check') {
      api('POST', '/api/uac', { action: 'check' }).then(function (r) {
        toast(r && r.pending ? L('检测到 UAC 弹窗，请手动确认', 'UAC prompt detected — confirm manually') : L('当前未检测到 UAC 弹窗', 'No UAC prompt detected'));
        refresh();
      }).catch(fail);
      return;
    }
    if (act === 'block-add') {
      var binp = body.querySelector('#dd-block-input');
      var btxt = binp ? String(binp.value || '').trim().slice(0, 40) : '';
      if (!btxt) { toast(L('请输入黑名单关键词', 'Enter a keyword')); return; }
      if (state.block.indexOf(btxt) !== -1) { toast(L('该关键词已在黑名单中', 'Keyword already listed')); return; }
      if (state.block.length >= MAX_BLOCK) { toast(L('黑名单已达上限（' + MAX_BLOCK + ' 条）', 'Blocklist limit reached (' + MAX_BLOCK + ')')); return; }
      state.block.push(btxt);
      persistBlock();
      addLog('info', '已添加放行黑名单：' + btxt);
      renderActive();
      toast(L('已加入黑名单：命中该关键词的弹窗绝不自动允许', 'Added to never-auto-allow list'));
      return;
    }
    if (act === 'block-del') {
      var bidx = Number(el.getAttribute('data-idx'));
      if (bidx >= 0 && bidx < state.block.length) {
        var removed = state.block.splice(bidx, 1)[0];
        persistBlock();
        addLog('info', '已移除放行黑名单：' + removed);
        renderActive();
      }
      return;
    }
    if (act === 'audit-filter') {
      ui.audit.type = el.getAttribute('data-type') || '';
      ui.audit.fetchedAt = 0;
      ui.audit.items = [];
      renderActive();
      return;
    }
    if (act === 'audit-reload') { ui.audit.fetchedAt = 0; renderActive(); return; }
    if (act === 'audit-export') {
      downloadFile('dbflow-audit-' + new Date().toISOString().slice(0, 10) + '.json', JSON.stringify({ exportedAt: new Date().toISOString(), type: ui.audit.type || 'all', count: ui.audit.items.length, items: ui.audit.items }, null, 2));
      toast(L('已导出审计列表（仅元数据）', 'Audit list exported (metadata only)'));
      return;
    }
    if (act === 'cal-reload') { if (ui.calibrating) return; ui.calibrate = null; ui.calibrateError = ''; renderActive(); return; }
    if (act === 'cal-copy') {
      var pack = JSON.stringify({
        app: 'dbflow', product: 'DBFlow', version: VERSION,
        checkedAt: (ui.calibrate && ui.calibrate.checkedAt) || new Date().toISOString(),
        pages: ((ui.calibrate && ui.calibrate.pages) || []).map(function (p) {
          return { title: p.title, url: p.url, okCount: p.okCount, total: p.total, items: p.items };
        })
      }, null, 2);
      var okCopy = function () { toast(L('诊断包已复制到剪贴板（不含账号/对话）', 'Diagnostics copied (no account/chat data)')); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(pack).then(okCopy).catch(function () { toast(L('复制失败，请检查剪贴板权限', 'Copy failed')); });
      else toast(L('当前环境不支持剪贴板', 'Clipboard unavailable'));
      return;
    }
    if (act === 'ui-appearance') { ui.appearance = el.getAttribute('data-v') || 'system'; saveUiPrefs(); applyUiPrefs(); renderActive(); return; }
    if (act === 'ui-fs') { ui.fontScale = Number(el.getAttribute('data-v')) || 0; saveUiPrefs(); applyUiPrefs(); renderActive(); return; }
    if (act === 'ui-density') { ui.density = el.getAttribute('data-v') === 'compact' ? 'compact' : 'comfortable'; saveUiPrefs(); applyUiPrefs(); renderActive(); return; }
    if (act === 'fab-reset') { resetFabPos(); renderActive(); toast(L('已还原悬浮球位置', 'Floating button position reset')); return; }
    if (act === 'upd-download') {
      el.disabled = true; el.textContent = L('下载校验中…', 'Downloading…');
      api('POST', '/api/update', { action: 'download' }).then(function (r) {
        toast(L('已下载并校验 v', 'Downloaded & verified v') + (r.version || '') + ' · ' + fmtBytes(r.size));
        refresh();
      }).catch(function (err) { el.disabled = false; fail(err); });
      return;
    }
    if (act === 'upd-stage') {
      el.disabled = true; el.textContent = L('解压暂存中…', 'Extracting…');
      api('POST', '/api/update', { action: 'stage' }).then(function (r) {
        toast(L('已校验并解压到暂存目录（', 'Verified & extracted to staging (') + (r.files || 0) + L(' 个文件）', ' files)'));
        refresh();
      }).catch(function (err) { el.disabled = false; fail(err); });
      return;
    }
    if (act === 'nd-all') {
      var allOn = state.master && Object.keys(state.rules).every(function (k) { return state.rules[k]; });
      manualOverride();
      state.master = !allOn;
      Object.keys(state.rules).forEach(function (k) { state.rules[k] = !allOn; });
      markUserOff(allOn);  // allOn=true 表示这次操作是「关闭全部」
      persist(); addLog('info', allOn ? '已关闭全部免打扰规则' : '已手动开启全部免打扰规则'); syncLocalDom();
      var btn = body.querySelector('[data-act="nd-all"]'); if (btn) btn.textContent = allOn ? L('全部开启', 'Enable all') : L('全部关闭', 'Disable all');
      return;
    }
    if (act === 'nd-clear') { state.logs = []; renderLocalLogs(); return; }
    if (act === 'resume-save') {
      var rp = String((body.querySelector('#dd-resume-phrase') || {}).value || '').trim().slice(0, 200) || '继续执行';
      var ri = Number((body.querySelector('#dd-resume-idle') || {}).value || 0);
      var rm = Number((body.querySelector('#dd-resume-max') || {}).value || 0);
      var rSkip = body.querySelector('#dd-resume-skip');
      var patchR = { resumePhrase: rp, resumeSkipWords: rSkip ? String(rSkip.value || '').trim().slice(0, 500) : '' };
      if (ri >= 2) patchR.resumeIdle = ri;
      if (rm >= 1) patchR.resumeMax = rm;
      api('POST', '/api/enhance', { patch: patchR }).then(function () { done(L('已保存追问设置', 'Auto-resume settings saved')); }).catch(fail);
      return;
    }

    if (act === 'staged-send') {
      var st = (remote.staged || []).find(function (x) { return x.id === id; });
      if (!st) return;
      Promise.resolve(sendMessage(st.text)).then(function (r) {
        if (!r || !r.ok) { toast(L('发送失败：', 'Send failed: ') + ((r && r.error) || L('未知原因', 'Unknown reason'))); return; }
        api('POST', '/api/staged', { action: 'delete', id: id }).then(function () { done(L('已发送并移出暂存队列', 'Sent and removed from queue')); }).catch(fail);
      }).catch(fail);
      return;
    }
    if (act === 'staged-del') { api('POST', '/api/staged', { action: 'delete', id: id }).then(function () { done(); }).catch(fail); return; }
    if (act === 'staged-clear') {
      api('POST', '/api/staged', { action: 'clear' }).then(function () { done(L('已清空暂存队列', 'Staged queue cleared')); }).catch(fail);
      return;
    }
    if (act === 'phrase-group') {
      phraseUI.group = el.getAttribute('data-group') || '';
      renderActive();
      return;
    }
    if (act === 'phrase-export') {
      api('POST', '/api/phrases/export', {}).then(function (r) {
        var okDl = pgDownloadJson('dbflow-phrases-' + new Date().toISOString().slice(0, 10) + '.json', r);
        toast(okDl ? L('已导出 JSON', 'JSON exported') : L('导出失败', 'Export failed'));
      }).catch(fail);
      return;
    }
    if (act === 'phrase-add') {
      var inp = body.querySelector('#dd-phrase-input');
      var titleInp = body.querySelector('#dd-phrase-title');
      var groupInp = body.querySelector('#dd-phrase-group-input');
      var txt = inp ? inp.value.trim() : '';
      if (!txt) return toast(L('请输入短语内容', 'Enter phrase content'));
      var payload = { action: 'add', text: txt };
      if (titleInp && titleInp.value.trim()) payload.title = titleInp.value.trim();
      if (groupInp && groupInp.value.trim()) payload.group = groupInp.value.trim();
      else if (phraseUI.group) payload.group = phraseUI.group;
      api('POST', '/api/phrases', payload).then(function () { done(L('已添加快捷短语', 'Quick phrase added')); }).catch(fail);
      return;
    }
    if (act === 'phrase-del') { api('POST', '/api/phrases', { action: 'delete', id: id }).then(function () { done(); }).catch(fail); return; }
    if (act === 'phrase-use') {
      var p = (remote.phrases || []).find(function (x) { return x.id === id; });
      if (!p) return;
      var cur = getComposerText();
      // v1.9.8：插入前渲染变量（用户从增强页点「插入」也走同一逻辑）
      var rendered = pgRenderPhraseText(p.text, pgBuildPhraseVars());
      setComposerText(rendered + (cur ? '\n' + cur : ''));
      el.textContent = '✓'; toast(L('已插入输入框', 'Inserted into input'));
      return;
    }

    if (act === 'acc-login') {
      if (dom.loginModal) openLoginModal();
      return;
    }
    if (act === 'acc-capture') {
      var nm = (body.querySelector('#dd-acc-name') || {}).value || '';
      api('POST', '/api/accounts', { action: 'capture', name: nm.trim() || undefined }).then(function (r) { done(L('已备份账号：', 'Account backed up: ') + (r.account && r.account.name)); }).catch(fail);
      return;
    }
    if (act === 'acc-switch') {
      api('POST', '/api/accounts', { action: 'switch', id: id }).then(function (r) { done(L('已切换账号：', 'Switched to account: ') + (r.account && r.account.name)); }).catch(fail);
      return;
    }
    if (act === 'acc-health') {
      api('POST', '/api/accounts', { action: 'health' }).then(function (r) {
        var rs = r.accountHealth || {};
        toast(rs.status === 'ok' ? L('登录态正常', 'Signed in') : (rs.status === 'expired' ? L('登录态已失效，请重新登录豆包', 'Login expired, please sign in again') : L('无法判断登录态（页面未就绪）', 'Cannot determine login state')));
        refresh();
      }).catch(fail);
      return;
    }
    if (act === 'acc-rename') {
      var a = (remote.accounts || []).find(function (x) { return x.id === id; });
      var name = prompt(L('新的账号备注名', 'New account label'), a ? a.name : '');
      if (!name) return;
      api('POST', '/api/accounts', { action: 'rename', id: id, name: name.trim() }).then(function () { done(L('已改名', 'Renamed')); }).catch(fail);
      return;
    }
    if (act === 'acc-del') {
      if (!confirm(L('删除这个账号备份？（不影响当前登录）', 'Delete this account backup? (current sign-in is unaffected)'))) return;
      api('POST', '/api/accounts', { action: 'delete', id: id }).then(function () { done(L('已删除备份', 'Backup deleted')); }).catch(fail);
      return;
    }
    if (act === 'acc-export') {
      var pwd = (body.querySelector('#dd-acc-pwd') || {}).value || '';
      if (pwd.length < 4) return toast(L('导出密码至少 4 位', 'Export password needs at least 4 characters'));
      api('POST', '/api/accounts/export', { password: pwd }).then(function (blob) {
        downloadFile('dbflow-accounts-' + new Date().toISOString().slice(0, 10) + '.json', JSON.stringify(blob, null, 2));
        toast(L('账号已加密导出', 'Accounts exported encrypted'));
      }).catch(fail);
      return;
    }
    if (act === 'acc-import') {
      var finput = body.querySelector('#dd-acc-file');
      var pwd2 = (body.querySelector('#dd-acc-pwd') || {}).value || '';
      var file = finput && finput.files && finput.files[0];
      if (!file) return toast(L('先选择导出的 JSON 文件', 'Choose the exported JSON file first'));
      file.text().then(function (txt) {
        api('POST', '/api/accounts/import', { blob: txt, password: pwd2 }).then(function (r) { done(L('已导入 ', 'Imported ') + r.imported + L(' 个账号', ' account(s)')); }).catch(fail);
      });
      return;
    }

    if (act === 'th-mode') { api('POST', '/api/theme', { mode: el.getAttribute('data-mode'), takeOver: true }).then(function () { done(); }).catch(fail); return; }
    if (act === 'th-accent') {
      var accVal = el.getAttribute('data-value') || '';
      api('POST', '/api/theme', { accent: accVal }).then(function () { done(accVal ? L('强调色已应用', 'Accent applied') : L('已恢复默认强调色', 'Default accent restored')); }).catch(fail);
      return;
    }
    if (act === 'th-accent-custom') {
      var hexIn = (body.querySelector('#dd-accent-hex') || {}).value || '';
      var hexVal = String(hexIn).trim();
      if (hexVal && !/^#?[0-9a-fA-F]{3}$|^#?[0-9a-fA-F]{6}$/.test(hexVal)) return toast(L('请输入 #RRGGBB 或 #RGB 格式的颜色', 'Use #RRGGBB or #RGB format'));
      api('POST', '/api/theme', { accent: hexVal }).then(function () { done(hexVal ? L('强调色已应用', 'Accent applied') : L('已恢复默认强调色', 'Default accent restored')); }).catch(fail);
      return;
    }
    if (act === 'th-wp') {
      idbWallClear().catch(function () { /* ignore */ });
      api('POST', '/api/theme', { wallpaper: { type: el.getAttribute('data-type'), value: el.getAttribute('data-value') } }).then(function () { done(); }).catch(fail);
      return;
    }
    if (act === 'th-wp-img' || act === 'th-wp-video') {
      var u = (body.querySelector('#dd-wp-url') || {}).value || '';
      if (!u.trim()) return toast(L('请输入图片或视频 URL', 'Enter an image or video URL'));
      idbWallClear().catch(function () { /* ignore */ });
      api('POST', '/api/theme', { wallpaper: { type: act === 'th-wp-video' ? 'video' : 'image', value: u.trim() }, takeOver: true }).then(function () { done(L('壁纸已应用', 'Wallpaper applied')); }).catch(fail);
      return;
    }
    if (act === 'th-wp-local') {
      var wfIn = body.querySelector('#dd-wp-file');
      var wf = wfIn && wfIn.files && wfIn.files[0];
      if (!wf) return toast(L('请先选择图片或视频文件', 'Choose an image or video file first'));
      saveLocalWallpaperFile(wf).then(function () { done(L('本地壁纸已应用', 'Local wallpaper applied')); }).catch(function (err) { toast(L('失败：', 'Failed: ') + (err && err.message ? err.message : err)); });
      return;
    }
    if (act === 'th-wp-local-clear') {
      idbWallClear().catch(function () { /* ignore */ }).then(function () {
        return api('POST', '/api/theme', { wallpaper: { type: 'none', value: '' } });
      }).then(function () { done(L('已移除本地壁纸', 'Local wallpaper removed')); }).catch(fail);
      return;
    }

    if (act === 'notify-save') {
      var qsIn = body.querySelector('#dd-notify-qs');
      var qeIn = body.querySelector('#dd-notify-qe');
      var qs = qsIn ? String(qsIn.value || '').trim() : '';
      var qe = qeIn ? String(qeIn.value || '').trim() : '';
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(qs) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(qe)) {
        toast(L('时间格式应为 HH:MM（例如 22:00 / 08:00）', 'Use HH:MM, e.g. 22:00 / 08:00'));
        return;
      }
      api('POST', '/api/notify', { action: 'config', patch: { quietStart: qs, quietEnd: qe } }).then(function () {
        toast(L('已保存免打扰时段', 'Quiet hours saved'));
        refresh();
      }).catch(fail);
      return;
    }
    if (act === 'notify-test') {
      var nInp = body.querySelector('#dd-notify-test');
      var nTxt = nInp ? String(nInp.value || '').trim() : '';
      api('POST', '/api/notify', { action: 'test', text: nTxt }).then(function (r) {
        if (r && r.reason === 'disabled') toast(L('通知总开关已关闭，未发送', 'Notifications are off — not sent'));
        else if (r && r.reason === 'event-off') toast(L('「自动化」通知事件已关闭，未发送', 'Automation event alerts are off — not sent'));
        else if (r && r.quiet) toast(L('免打扰时段生效中：仅记入面板，不弹桌面通知', 'Quiet hours active: recorded in panel only'));
        else if (r && r.desktop) toast(L('已发送桌面通知', 'Desktop notification sent'));
        else toast(L('桌面通知不可用：已降级记入面板与悬浮球角标', 'Desktop unavailable: fell back to panel + fab badge'));
        refresh();
      }).catch(fail);
      return;
    }
    if (act === 'notify-read') {
      api('POST', '/api/notify', { action: 'read', id: id }).then(function () { refresh(); }).catch(fail);
      return;
    }
    if (act === 'notify-read-all') {
      api('POST', '/api/notify', { action: 'read' }).then(function () { toast(L('通知已全部标为已读', 'All notifications marked read')); refresh(); }).catch(fail);
      return;
    }
    if (act === 'notify-clear') {
      api('POST', '/api/notify', { action: 'clear' }).then(function () { toast(L('通知列表已清空', 'Notifications cleared')); refresh(); }).catch(fail);
      return;
    }
    if (act === 'home-notify') { ui.tab = 'settings'; renderTabs(); renderHead(); renderActive(); return; }
    if (act === 'queue-jump') {
      var qh = el.getAttribute('data-href') || '';
      if (openPendingChat(qh)) {
        toast(L('已切换到待确认会话', 'Switched to the pending chat'));
        refresh();
      } else {
        toast(L('未找到该会话的侧边栏入口（可能已处理或列表已折叠）', 'Sidebar entry not found (maybe handled or collapsed)'));
      }
      return;
    }
    if (act === 'queue-settings') { ui.tab = 'enhance'; renderTabs(); renderHead(); renderActive(); return; }
    if (act === 'home-sessions') { ui.tab = 'sessions'; renderTabs(); renderHead(); renderActive(); return; }
    // v2.0.0 隐私与权限中心
    if (act === 'privacy-reload') { ui.privacy.fetchedAt = 0; ui.privacy.data = null; ui.privacy.error = ''; ensurePrivacy(true); renderActive(); return; }
    if (act === 'privacy-export') {
      var tk = body.querySelector('#dd-priv-token');
      api('POST', '/api/privacy/export', { includeToken: !!(tk && tk.checked) }).then(function (r) {
        ui.privacy.lastExport = r;
        toast(L('已导出 ', 'Exported ') + r.entries + L(' 项到本机 exports 目录', ' items to local exports'));
        ui.privacy.fetchedAt = 0; ensurePrivacy(true); renderActive();
      }).catch(fail);
      return;
    }
    if (act === 'privacy-download') {
      var fn = el.getAttribute('data-file') || ((ui.privacy.lastExport || {}).file || '');
      fetch(API_BASE + '/api/privacy/download?file=' + encodeURIComponent(fn), { headers: { 'X-DD-Token': TOKEN } })
        .then(function (res) { if (!res.ok) throw new Error('HTTP ' + res.status); return res.blob(); })
        .then(function (blob) {
          var u = URL.createObjectURL(blob);
          var a = document.createElement('a'); a.href = u; a.download = fn;
          document.body.appendChild(a); a.click(); a.remove();
          setTimeout(function () { URL.revokeObjectURL(u); }, 3000);
        }).catch(fail);
      return;
    }
    if (act === 'privacy-rotate-token') {
      api('POST', '/api/privacy/rotate-token', {}).then(function (r) {
        toast(L('令牌已轮换并同步 ', 'Token rotated, synced to ') + (r.syncedPages || 0) + L(' 个页面', ' pages'));
      }).catch(fail);
      return;
    }
    if (act === 'privacy-rotate-audit') {
      api('POST', '/api/privacy/rotate-audit', {}).then(function (r) {
        toast(r.rotated ? L('审计已轮转（5MB×3）', 'Audit rotated (5MB×3)') : L('未达到 5MB，无需轮转', 'Under 5MB, no rotation needed'));
        ui.privacy.fetchedAt = 0; ensurePrivacy(true); renderActive();
      }).catch(fail);
      return;
    }
    if (act === 'privacy-clear') {
      var sc = body.querySelector('#dd-priv-scope');
      var cf = body.querySelector('#dd-priv-confirm');
      var scope = sc ? sc.value : '';
      api('POST', '/api/privacy/clear', { scope: scope, confirm: cf ? cf.value.trim() : '' }).then(function (r) {
        toast(L('已清除 ', 'Cleared ') + r.removed + L(' 个文件（', ' files (') + r.bytes + L(' 字节）', ' bytes)'));
        if (ui.privacy.lastExport && (scope === 'exports' || scope === 'all')) ui.privacy.lastExport = null;
        ui.privacy.fetchedAt = 0; ensurePrivacy(true); renderActive();
      }).catch(fail);
      return;
    }
    if (act === 'queue-save') {
      var wIn = body.querySelector('#dd-queue-wait');
      var iIn = body.querySelector('#dd-queue-interval');
      var wv = Number(wIn ? wIn.value : NaN);
      var iv = Number(iIn ? iIn.value : NaN);
      api('POST', '/api/enhance', { patch: { pendingQueueWaitSec: isFinite(wv) ? wv : 20, pendingQueueMinIntervalSec: isFinite(iv) ? iv : 30 } }).then(function () { toast(L('已保存队列设置', 'Queue settings saved')); refresh(); }).catch(fail);
      return;
    }
    if (act === 'resync-save') {
      var rsin = body.querySelector('#dd-resync-sec');
      var rsv = Number(rsin ? rsin.value : NaN);
      api('POST', '/api/enhance', { patch: { resyncStuckSec: isFinite(rsv) ? rsv : 240 } }).then(function () { toast(L('已保存自愈设置', 'Resync setting saved')); refresh(); }).catch(fail);
      return;
    }
    if (act === 'ses-sync') { api('POST', '/api/sessions', { action: 'sync' }).then(function (r) { done(L('已同步 ', 'Synced ') + (r.count || 0) + L(' 个会话', ' conversation(s)')); }).catch(fail); return; }
    if (act === 'ses-capture') { api('POST', '/api/sessions', { action: 'capture' }).then(function () { done(L('已保存当前对话', 'Current chat saved')); }).catch(fail); return; }
    if (act === 'ses-continue') { api('POST', '/api/sessions', { action: 'startNew', id: id }).then(function () { done(L('已在新对话中接续', 'Continued in a new chat')); }).catch(fail); return; }
    // v1.9.4 会话资产：全文搜索 / 标签 / 收藏 / Markdown 导出
    if (act === 'ses-search') {
      var sInp = body.querySelector('#dd-ses-search');
      ui.sesSearch.q = sInp ? sInp.value.trim() : '';
      runSessionSearch().then(function (r) {
        if (r) toast(ui.sesSearch.active ? (L('命中 ', 'Matched ') + ui.sesSearch.total + L(' 个会话', ' sessions')) : L('已清除搜索', 'Search cleared'));
      }).catch(fail);
      return;
    }
    if (act === 'ses-search-clear') {
      ui.sesSearch = { q: '', tag: '', favOnly: false, active: false, items: [], total: 0, error: '', loading: false };
      renderActive();
      return;
    }
    if (act === 'ses-filter') {
      ui.sesSearch.tag = el.getAttribute('data-tag') || '';
      ui.sesSearch.favOnly = el.getAttribute('data-fav') === '1';
      var qInp = body.querySelector('#dd-ses-search');
      if (qInp) ui.sesSearch.q = qInp.value.trim();
      runSessionSearch().catch(function () {});
      return;
    }
    if (act === 'ses-fav') {
      var favS = sessionById(id);
      if (!favS) return;
      api('POST', '/api/sessions', { action: 'update', id: id, favorite: !favS.favorite }).then(function (r) {
        if (remote) { remote.sessions = r.sessions || remote.sessions; remote.sessionTags = r.tags || remote.sessionTags; }
        toast(favS.favorite ? L('已取消收藏', 'Removed from favorites') : L('已收藏', 'Added to favorites'));
        if (ui.sesSearch.active) {
          runSessionSearch().then(function () { if (ui.tab === 'sessions') renderActive(); }).catch(function () { if (ui.tab === 'sessions') renderActive(); });
          return;
        }
        refresh().then(function () { if (ui.tab === 'sessions') renderActive(); }).catch(function () {});
      }).catch(fail);
      return;
    }
    if (act === 'ses-tag') {
      var tagS = sessionById(id);
      if (!tagS) return;
      var tagInput = prompt(L('标签（逗号分隔，最多 12 个）', 'Tags (comma separated, up to 12)'), (tagS.tags || []).join(', '));
      if (tagInput === null) return;
      var tagList = String(tagInput).split(/[,，]/).map(function (x) { return x.trim(); }).filter(Boolean);
      api('POST', '/api/sessions', { action: 'update', id: id, tags: tagList }).then(function (r) {
        if (remote) { remote.sessions = r.sessions || remote.sessions; remote.sessionTags = r.tags || remote.sessionTags; }
        toast(L('标签已保存', 'Tags saved'));
        if (ui.sesSearch.active) {
          runSessionSearch().then(function () { if (ui.tab === 'sessions') renderActive(); }).catch(function () { if (ui.tab === 'sessions') renderActive(); });
          return;
        }
        refresh().then(function () { if (ui.tab === 'sessions') renderActive(); }).catch(function () {});
      }).catch(fail);
      return;
    }
    if (act === 'ses-export') {
      api('POST', '/api/sessions', { action: 'export', id: id }).then(function (r) {
        downloadFile(r.filename || 'dbflow-session.md', r.markdown || '', 'text/markdown;charset=utf-8');
        toast(L('已导出 Markdown（会话：', 'Exported Markdown (chat: ') + (r.count || 1) + '）');
      }).catch(fail);
      return;
    }
    if (act === 'ses-export-all') {
      var fQ = ui.sesSearch.active ? ui.sesSearch.q : '';
      var fTag = ui.sesSearch.active ? ui.sesSearch.tag : '';
      var fFav = ui.sesSearch.active ? ui.sesSearch.favOnly : false;
      api('POST', '/api/sessions', { action: 'export', q: fQ, tag: fTag, favorite: fFav }).then(function (r) {
        downloadFile(r.filename || 'dbflow-sessions.md', r.markdown || '', 'text/markdown;charset=utf-8');
        toast(L('已导出 ', 'Exported ') + (r.count || 0) + L(' 个会话（Markdown）', ' session(s) as Markdown'));
      }).catch(fail);
      return;
    }
    if (act === 'ses-del') {
      if (typeof window.confirm === 'function' && !window.confirm(L('删除这个已保存会话？（不影响豆包里的对话）', 'Delete this saved session? (Doubao chat is untouched)'))) return;
      api('POST', '/api/sessions', { action: 'delete', id: id }).then(function (r) {
        if (remote) remote.sessions = r.sessions || remote.sessions;
        toast(L('已删除', 'Deleted'));
        if (ui.sesSearch.active) {
          runSessionSearch().then(function () { if (ui.tab === 'sessions') renderActive(); }).catch(function () { if (ui.tab === 'sessions') renderActive(); });
          return;
        }
        refresh().then(function () { if (ui.tab === 'sessions') renderActive(); }).catch(function () {});
      }).catch(fail);
      return;
    }

    if (act === 'mdl-add') {
      var mn = (body.querySelector('#dd-mdl-name') || {}).value || '';
      var mt = (body.querySelector('#dd-mdl-tags') || {}).value || '';
      if (!mn.trim()) return toast(L('请输入模型名', 'Enter a model name'));
      api('POST', '/api/models', { action: 'add', name: mn.trim(), tags: mt }).then(function () { done(L('已添加模型', 'Model added')); }).catch(fail);
      return;
    }
    if (act === 'mdl-scan') { api('POST', '/api/models', { action: 'scan' }).then(function (r) { done(L('页面读到 ', 'Found ') + (r.found || []).length + L(' 个模型，新增 ', ' model(s) on page, added ') + r.added); }).catch(fail); return; }
    if (act === 'mdl-decide') {
      el.disabled = true;
      api('POST', '/api/models', { action: 'decide' }).then(function (r) {
        el.disabled = false;
        modelUI.decision = r;
        toast((r && r.reason) || L('降级检查完成', 'Fallback check complete'));
        renderActive();
      }).catch(function (err) { el.disabled = false; fail(err); });
      return;
    }
    if (act === 'mdl-tag') { modelUI.tag = el.getAttribute('data-tag') || ''; renderActive(); return; }
    if (act === 'mdl-tags') { modelUI.editId = (modelUI.editId === id ? '' : id); renderActive(); return; }
    if (act === 'mdl-tags-save') {
      var te = body.querySelector('#dd-mdl-tags-edit');
      var tagsVal = te ? te.value : '';
      api('POST', '/api/models', { action: 'update', id: id, tags: tagsVal }).then(function () { modelUI.editId = ''; done(L('已保存标签', 'Tags saved')); }).catch(fail);
      return;
    }
    if (act === 'mdl-tags-cancel') { modelUI.editId = ''; renderActive(); return; }
    if (act === 'mdl-primary') { api('POST', '/api/models', { action: 'primary', id: id }).then(function () { done(L('已设为主用模型', 'Set as primary model')); }).catch(fail); return; }
    if (act === 'mdl-backup') {
      var maxOrder = (remote.models || []).reduce(function (mx, m) { return Math.max(mx, Number(m && m.backupOrder) || 0); }, 0);
      api('POST', '/api/models', { action: 'backup', id: id, order: Math.min(99, maxOrder + 1) }).then(function () { done(L('已设为备用 ', 'Set as backup #') + Math.min(99, maxOrder + 1)); }).catch(fail);
      return;
    }
    if (act === 'mdl-toggle') { api('POST', '/api/models', { action: 'toggle', id: id }).then(function () { done(); }).catch(fail); return; }
    if (act === 'mdl-copy') { api('POST', '/api/models', { action: 'copy', id: id }).then(function () { done(L('已复制模型', 'Model copied')); }).catch(fail); return; }
    if (act === 'mdl-del') { api('POST', '/api/models', { action: 'delete', id: id }).then(function () { done(L('已删除', 'Deleted')); }).catch(fail); return; }
    if (act === 'mdl-test') {
      el.disabled = true;
      api('POST', '/api/models', { action: 'test', id: id }).then(function (r) {
        el.disabled = false;
        toast(r.ok ? L('✓ 页面模型选择器已切到该模型', '✓ Page model selector switched') : '✗ ' + ((r.detail && r.detail.error) || L('未匹配到模型', 'Model not matched')));
        refresh();
      }).catch(function (err) { el.disabled = false; fail(err); });
      return;
    }

    if (act === 'auto-new') { openTaskForm(); return; }
    if (act === 'auto-tpl') {
      ui.autoTpl = !ui.autoTpl;
      if (ui.autoTpl) {
        api('POST', '/api/automations', { action: 'templates' }).then(function (r) {
          ui.templates = r.templates || [];
          ui.templateChecklist = r.checklist || null;
          renderActive();
        }).catch(function (err) { fail(err); renderActive(); });
      } else renderActive();
      return;
    }
    if (act === 'auto-tpl-preview') {
      api('POST', '/api/automations', { action: 'template-preview', templateId: id }).then(function (r) {
        var pv = r.preview || {};
        var box = body.querySelector('[data-tpl-preview="' + id + '"]');
        if (box) {
          box.style.display = 'block';
          var lines = (pv.steps || []).map(function (s, i) {
            return (i + 1) + '. ' + s.type + (s.detail ? ' — ' + String(s.detail).slice(0, 80) : '');
          });
          box.textContent = (pv.ok ? L('✓ 校验通过 · 创建后默认停用', '✓ Verified · created disabled') : ('✗ ' + (pv.errors || []).join('；'))) +
            (lines.length ? '\n' + lines.join('\n') : '');
        }
        toast(pv.ok ? L('模板预览已生成', 'Template preview ready') : L('模板校验未通过', 'Template check failed'));
      }).catch(fail);
      return;
    }
    if (act === 'auto-tpl-use') {
      el.disabled = true;
      api('POST', '/api/automations', { action: 'template-save', templateId: id }).then(function () {
        toast(L('已从模板创建（默认停用，可在列表里启用）', 'Created from template (disabled by default)'));
        refresh();
      }).catch(function (err) { el.disabled = false; fail(err); });
      return;
    }
    if (act === 'auto-dry') {
      api('POST', '/api/automations', { action: 'dryrun', id: id }).then(function (r) {
        var box = body.querySelector('[data-dry-for="' + id + '"]');
        if (box) { box.style.display = 'block'; box.textContent = r.ok ? r.plan.join('\n') : ('✗ ' + (r.errors || []).join('；')); }
        toast(r.ok ? L('预览已生成', 'Preview ready') : L('任务校验失败', 'Invalid task'));
      }).catch(fail);
      return;
    }
    if (act === 'auto-del') { api('POST', '/api/automations', { action: 'delete', id: id }).then(function () { done(L('已删除任务', 'Task deleted')); }).catch(fail); return; }
    if (act === 'auto-run') {
      el.disabled = true; el.textContent = '…';
      api('POST', '/api/automations', { action: 'run', id: id }).then(function (r) { toast(r.ok ? L('✓ 任务完成', '✓ Task completed') : L('✗ 任务失败，看日志', '✗ Task failed — see logs')); refresh(); }).catch(function (err) { fail(err); refresh(); });
      return;
    }
    if (act === 'auto-logs') {
      var box = body.querySelector('[data-logs-for="' + id + '"]');
      if (box) box.style.display = box.style.display === 'none' ? 'block' : 'none';
      return;
    }
    if (act === 'auto-discover') {
      var repo = (body.querySelector('#dd-auto-repo') || {}).value || '';
      if (!repo.trim()) return toast(L('请输入仓库地址', 'Enter repository URL'));
      el.disabled = true;
      api('POST', '/api/automations', { action: 'discover', repo: repo.trim() }).then(function (r) {
        done(L('发现 ', 'Found ') + r.found + L(' 个任务，导入 ', ' task(s), imported ') + r.report.added.length + L(' 个（其余跳过：', ' (skipped: ') + r.report.skipped.length + L('）', ')'));
      }).catch(function (err) { el.disabled = false; fail(err); });
      return;
    }
    if (act === 'auto-export') {
      api('POST', '/api/automations', { action: 'export', zip: false }).then(function (r) {
        downloadFile(r.filename, JSON.stringify(r.json, null, 2));
        toast(L('已导出任务 JSON', 'Tasks JSON exported'));
      }).catch(fail);
      return;
    }
    if (act === 'auto-import') {
      var f = body.querySelector('#dd-auto-file');
      if (f) f.click();
      return;
    }

    if (act === 'about-check') {
      var btn = el.closest('button');
      if (btn) { btn.disabled = true; btn.textContent = L('检查中…', 'Checking…'); }
      toast(L('正在检查更新…', 'Checking for updates…'));
      api('POST', '/api/about', { action: 'check-update' }).then(function (r) {
        ui.updateInfo = r;
        try { localStorage.setItem('dbflow_update_info', JSON.stringify(r)); } catch (e) {}
        renderActive();
        toast(r.failed ? (L('检查更新失败', 'Update check failed') + '：' + (r.note || '')) : (r.updateAvailable ? (L('发现新版本', 'New version') + ' ' + r.latest) : (L('已是最新', 'Up to date') + ' v' + (r.current || r.latest))));
      }).catch(function (err) {
        if (btn) { btn.disabled = false; btn.textContent = L('检查更新', 'Check update'); }
        fail(err);
      });
      return;
    }
    if (act === 'pc-shutdown-now') {
      api('POST', '/api/power', { action: 'shutdown-now' }).then(function () {
        toast(L('已开始关机倒计时', 'Shutdown countdown started'));
        refresh();
      }).catch(fail);
      return;
    }
    if (act === 'pc-shutdown-cancel') {
      api('POST', '/api/power', { action: 'shutdown-cancel' }).then(function () {
        toast(L('已取消自动电源动作', 'Power action cancelled'));
        refresh();
      }).catch(fail);
      return;
    }
    if (act === 'pc-doubao-check') {
      api('POST', '/api/doubao', { action: 'check' }).then(function (r) {
        toast(r && r.running ? L('豆包正在运行', 'Doubao is running') : L('豆包未运行', 'Doubao is not running'));
        refresh();
      }).catch(fail);
      return;
    }
    if (act === 'about-download') {
      var u = ui.updateInfo || {};
      var url = String(u.downloadUrl || '').trim();
      if (/^https:\/\//i.test(url)) { window.open(url, '_blank', 'noopener'); toast(L('已打开发布页', 'Opening download page')); }
      else if (url) toast(L('下载链接不是 https 地址，已阻止打开', 'Download URL is not https; blocked'));
      else toast(L('下载链接未配置，请访问发布页', 'Download link unavailable'));
      return;
    }
    if (act === 'about-refresh') { refresh(); return; }

    if (act === 'set-lang') {
      var lang = el.getAttribute('data-lang');
      api('POST', '/api/config', { lang: lang }).then(function () { ui.lang = lang; refresh(); }).catch(fail);
      return;
    }
  }

  // 文件选择（自动化导入）
  body.addEventListener('change', function (e) {
    var t = e.target;
    if (t && t.id === 'dd-auto-file' && t.files && t.files[0]) {
      t.files[0].text().then(function (txt) {
        return api('POST', '/api/automations', { action: 'import-preview', payload: txt }).then(function (pv) {
          var p = pv.preview || { add: [], invalid: [], duplicates: [] };
          var skipN = (p.invalid || []).length + (p.duplicates || []).length;
          if (!p.add.length) {
            toast(L('没有可导入任务（无效 ', 'Nothing to import: invalid ') + (p.invalid || []).length + L('，重复 ', ', duplicate ') + (p.duplicates || []).length + '）');
            return null;
          }
          var msg = L('将导入 ' + p.add.length + ' 个任务（默认停用），跳过 ' + skipN + ' 个。确定导入？', 'Import ' + p.add.length + ' task(s) (disabled), skip ' + skipN + '?');
          if (typeof window.confirm === 'function' && !window.confirm(msg)) return null;
          return api('POST', '/api/automations', { action: 'import', payload: txt }).then(function (r) {
            toast(L('导入 ' + r.report.added.length + ' 个，跳过 ', 'Imported ' + r.report.added.length + ', skipped ') + r.report.skipped.length);
            refresh();
          });
        });
      }).catch(function (err) { toast(L('导入失败：', 'Import failed: ') + err.message); });
    }
  });

  // v1.9.4 会话全文搜索 + v1.9.8 输入辅助搜索：在搜索框按回车直接搜索（不依赖点按钮）
  body.addEventListener('keydown', function (e) {
    var t = e.target;
    if (e.key === 'Enter' && t && t.id === 'dd-ses-search') {
      e.preventDefault();
      ui.sesSearch.q = String(t.value || '').trim();
      runSessionSearch().catch(function (err) { toast(L('搜索失败：', 'Search failed: ') + (err && err.message ? err.message : err)); });
    } else if (e.key === 'Enter' && t && t.id === 'dd-phrase-q') {
      e.preventDefault();
      phraseUI.q = String(t.value || '').trim();
      renderActive();
    } else if (e.key === 'Enter' && t && t.id === 'dd-staged-q') {
      e.preventDefault();
      phraseUI.stagedQ = String(t.value || '').trim();
      renderActive();
    }
  });
  // v1.9.8 暂存排序下拉切换
  body.addEventListener('change', function (e) {
    var t = e.target;
    if (t && t.id === 'dd-staged-sort') {
      phraseUI.stagedMode = String(t.value || 'newest');
      renderActive();
    } else if (t && t.id === 'dd-phrase-import-file' && t.files && t.files[0]) {
      var file = t.files[0];
      if (file.size > 2 * 1024 * 1024) { toast(L('文件过大（上限 2MB）', 'File too large (2MB limit)')); return; }
      var reader = new FileReader();
      reader.onload = function () {
        var payload = String(reader.result || '');
        api('POST', '/api/phrases', { action: 'import', payload: payload }).then(function () {
          toast(L('已导入快捷短语（重复项已跳过）', 'Phrases imported (duplicates skipped)'));
          refresh();
        }).catch(function (err) { toast(L('导入失败：', 'Import failed: ') + err.message); });
      };
      reader.onerror = function () { toast(L('读取文件失败', 'Failed to read file')); };
      reader.readAsText(file);
      t.value = '';
    }
  });

  /** 新建自动化任务：用 prompt 收集（保持单文件紧凑） */
  function openTaskForm() {
    var name = prompt(L('任务名称', 'Task name'), L('每日自动任务', 'Daily automation'));
    if (!name) return;
    var trigRaw = prompt(L('触发方式：manual / interval / daily / weekly / monthly / event', 'Trigger: manual / interval / daily / weekly / monthly / event'), 'manual');
    if (!trigRaw) return;
    var trigger = { type: trigRaw.trim() };
    if (trigger.type === 'interval') {
      var mins = prompt(L('间隔分钟数（1-1440）', 'Interval in minutes (1-1440)'), '60');
      trigger.minutes = Number(mins) || 60;
    } else if (trigger.type === 'daily' || trigger.type === 'weekly' || trigger.type === 'monthly') {
      trigger.time = prompt(L('时间 HH:MM', 'Time HH:MM'), '09:00') || '09:00';
      if (trigger.type === 'weekly') trigger.days = (prompt(L('星期几（0-6，逗号分隔，0=周日）', 'Weekdays (0-6, comma-separated, 0=Sunday)'), '1,3,5') || '1').split(',').map(Number);
      if (trigger.type === 'monthly') trigger.day = Number(prompt(L('每月几号（1-31）', 'Day of month (1-31)'), '1')) || 1;
    } else if (trigger.type === 'event') {
      trigger.event = prompt(L('事件名：panel-open / page-ready / account-switch', 'Event: panel-open / page-ready / account-switch'), 'panel-open') || 'panel-open';
    }
    var stepRaw = prompt(L('步骤类型：noDisturb / sendMessage / captureAccount / applyTheme / notify / wait', 'Step: noDisturb / sendMessage / captureAccount / applyTheme / notify / wait'), 'noDisturb');
    if (!stepRaw) return;
    var step = { type: stepRaw.trim() };
    if (step.type === 'sendMessage') step.text = prompt(L('要发送的消息', 'Message to send'), '') || '';
    if (step.type === 'noDisturb') step.rule = prompt(L('开启哪条规则（留空=仅总开关）', 'Rule to enable (blank = master only)'), 'autoApprove') || '';
    if (step.type === 'notify') step.text = prompt(L('通知内容', 'Notification text'), '') || '';
    if (step.type === 'wait') step.ms = Number(prompt(L('等待毫秒', 'Wait in milliseconds'), '1000')) || 1000;
    api('POST', '/api/automations', { action: 'save', task: { name: name.trim(), trigger: trigger, steps: [step] } }).then(function () {
      toast(L('任务已创建（默认停用，可在列表里打开开关）', 'Task created (disabled by default; enable it in the list)'));
      refresh();
    }).catch(function (err) { toast(L('创建失败：', 'Create failed: ') + err.message); });
  }

  /* ---------- 页面侧增强的副作用（每次刷新/定时调用） ---------- */

  function applyEnhanceSideEffects() {
    if (disposed) return;
    enhanceComposer();
    enhanceForkButtons();
  }

  function onWindowResize() {
    if (disposed) return;
    positionComposerBar();
    try { applyFabPos(); if (panel.classList.contains('open')) placePanel(); } catch (e) { /* ignore */ }
  }
  function onDocScroll() { if (!disposed) positionComposerBar(); }

  /* ---------- 页面侧增强的副作用（v1.10：DOM 变化事件驱动 + 去抖，低频心跳兜底） ----------
   * 旧实现固定 1200ms 轮询 DOM；现改为 MutationObserver（childList 子树）去抖 220ms 触发，
   * 页面无变化时只保留 2000ms 兜底心跳（应对观察器不可用、或框架异步渲染晚于变更回调）。 */
  var sideTimer = null;
  var sideObserver = null;
  function runSideEffects() {
    if (disposed) return;
    try { enhanceComposer(); positionComposerBar(); enhanceForkButtons(); } catch (e) { /* ignore */ }
  }
  function scheduleSideEffects() {
    if (disposed || sideTimer) return;
    sideTimer = setTimeout(function () { sideTimer = null; runSideEffects(); }, 220);
  }
  function onSideVisibility() { if (!disposed && document.visibilityState === 'visible') scheduleSideEffects(); }
  function startSideEffects() {
    try {
      if (typeof MutationObserver !== 'undefined' && document.body) {
        sideObserver = new MutationObserver(function (list) {
          for (var i = 0; i < list.length; i++) {
            var t = list[i].target;
            if (t && t.closest && t.closest('#dbflow-host')) continue;
            scheduleSideEffects();
            return;
          }
        });
        sideObserver.observe(document.body, { childList: true, subtree: true });
      }
    } catch (e) { sideObserver = null; }
    intervals.push(setInterval(runSideEffects, 2000));
    try { document.addEventListener('visibilitychange', onSideVisibility); } catch (e) { /* ignore */ }
    runSideEffects();
  }
  startSideEffects();
  window.addEventListener('resize', onWindowResize);
  document.addEventListener('scroll', onDocScroll, true);

  /* ---------- DOM 校准（选择器登记表命中检查；不含账号/会话内容） ---------- */

  function sampleNode(el) {
    if (!el) return '';
    var tag = String(el.tagName || '').toLowerCase();
    var id = el.id ? '#' + el.id : '';
    var cls = '';
    try {
      if (typeof el.className === 'string' && el.className.trim()) cls = '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.');
    } catch (e) { /* ignore */ }
    var txt = '';
    try { txt = String(el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 40); } catch (e) { txt = ''; }
    return (tag + id + cls).slice(0, 60) + (txt ? ' · ' + txt : '');
  }

  function calibrate() {
    var items = [];
    var okCount = 0;
    for (var i = 0; i < SEL_DEFS.length; i++) {
      var d = SEL_DEFS[i];
      var nodes = [];
      try { nodes = document.querySelectorAll(d.sel); } catch (e) { nodes = []; }
      var visible = [];
      for (var j = 0; j < nodes.length; j++) {
        var n = nodes[j];
        if (n.closest && n.closest('#dbflow-host')) continue;
        try { if (isVisible(n)) visible.push(n); } catch (e2) { /* ignore */ }
      }
      var count = visible.length;
      var st = count > 0 ? 'hit' : (d.optional ? 'idle' : 'miss');
      if (count > 0 || d.optional) okCount++;
      items.push({
        key: d.key, label: L(d.zh, d.en), selector: d.sel, optional: !!d.optional,
        count: count, state: st, ok: (count > 0 || !!d.optional),
        sample: count > 0 ? sampleNode(visible[0]) : ''
      });
    }
    return {
      version: VERSION, checkedAt: new Date().toISOString(),
      items: items, okCount: okCount, total: items.length,
      url: String(location.href || '').slice(0, 200), title: String(document.title || '').slice(0, 80)
    };
  }

  /**
   * v2.5.2：单次 CDP 往返合并整轮只读轮询。
   * 旧实现守护每 2 秒对每个页面发起 4~6 次 Runtime.evaluate（autoEnhanceTick / 跨会话巡检 /
   * 授权候选 / 漏检快照 / 自动续接 / 自动追问），协议序列化与上下文切换占空闲 CPU 的主要部分。
   * 这里按原有顺序同步执行并收集快照，任一项异常单独吞掉不影响其余项；守护在缺少 pollTick 的
   * 旧页面/测试夹具上自动回退逐项调用，行为完全保持一致。
   */
  function pollTick(opts) {
    if (disposed || !window.__DBFLOW__) return null;
    opts = opts || {};
    var out = {
      ok: true, version: VERSION,
      enhance: null, patrol: null, candidate: null, missed: null,
      continue: null, resumeConfirm: null, resume: null
    };
    try { out.enhance = autoEnhanceTick(Number(opts.runCount) || 0); } catch (e) { /* 页面跳转中 */ }
    if (opts.patrol) {
      try { out.patrol = findPendingConfirmChats({ throttleDeep: true }); } catch (e) { /* ignore */ }
    }
    try { out.candidate = findAllowCandidate(); } catch (e) { /* ignore */ }
    if (!out.candidate) {
      try { out.missed = authSignalSnapshot(); } catch (e) { /* ignore */ }
    }
    if (opts.autoContinue) {
      try { out.continue = findContinueCandidate(); } catch (e) { /* ignore */ }
    }
    if (opts.autoResume) {
      if (opts.confirmResume) {
        try { out.resumeConfirm = confirmResumeSent(); } catch (e) { /* ignore */ }
      } else {
        try { out.resume = findResumeCandidate(opts.resumeCfg); } catch (e) { /* ignore */ }
      }
    }
    return out;
  }

  /* ============ 对外 API ============ */

  window.__DBFLOW__ = {
    version: VERSION,
    ping: function () { return 'pong'; },
    /** v2.0.0 令牌轮换后由守护通过 CDP 调用，立即同步面板请求头（不返回明文到页面外） */
    setToken: function (t) { TOKEN = String(t || ''); return !!TOKEN; },
    teardown: function () {
      if (disposed) return true;
      disposed = true;
      try { clearTimeout(ui.toastTimer); } catch (e) { /* ignore */ }
      try { if (dom.toastStack) { dom.toastStack.innerHTML = ''; dom.toastStack = null; } } catch (e) { /* ignore */ }
      try { clearTimeout(ui.fabFlashTimer); } catch (e) { /* ignore */ }
      for (var i = 0; i < intervals.length; i++) {
        try { clearInterval(intervals[i]); } catch (e) { /* ignore */ }
      }
      intervals.length = 0;
      try { if (sideTimer) { clearTimeout(sideTimer); sideTimer = null; } } catch (e) { /* ignore */ }
      try { if (sideObserver) { sideObserver.disconnect(); sideObserver = null; } } catch (e) { /* ignore */ }
      try { document.removeEventListener('visibilitychange', onSideVisibility); } catch (e) { /* ignore */ }
      try { fab.removeEventListener('pointerdown', onFabPointerDown); } catch (e) { /* ignore */ }
      try { document.removeEventListener('pointermove', onFabPointerMove, true); } catch (e) { /* ignore */ }
      try { document.removeEventListener('pointerup', endFabDrag, true); } catch (e) { /* ignore */ }
      try { document.removeEventListener('pointercancel', endFabDrag, true); } catch (e) { /* ignore */ }
      try { window.removeEventListener('resize', onWindowResize); } catch (e) { /* ignore */ }
      try { document.removeEventListener('scroll', onDocScroll, true); } catch (e) { /* ignore */ }
      try { document.removeEventListener('keydown', onDocKeydown, true); } catch (e) { /* ignore */ }
      try { if (mqDark) { if (mqDark.removeEventListener) mqDark.removeEventListener('change', onSchemeChange); else if (mqDark.removeListener) mqDark.removeListener(onSchemeChange); } } catch (e) { /* ignore */ }
      try { if (phraseMenu) { phraseMenu.remove(); phraseMenu = null; } } catch (e) { /* ignore */ }
      try { if (composerBar) { composerBar.remove(); composerBar = null; } } catch (e) { /* ignore */ }
      try { var pm = document.getElementById('dbflow-phrase-menu'); if (pm) pm.remove(); } catch (e) { /* ignore */ }
      try {
        var fbs = document.querySelectorAll('.dd-fork-btn');
        for (var j = 0; j < fbs.length; j++) fbs[j].remove();
      } catch (e) { /* ignore */ }
      try { clearLocalWallpaperDom(); } catch (e) { /* ignore */ }
      try { document.removeEventListener('visibilitychange', syncWallpaperVideo); } catch (e) { /* ignore */ }
      try { var thl = document.getElementById('dbflow-theme-local'); if (thl) thl.remove(); } catch (e) { /* ignore */ }
      try { setAccentVars(null); } catch (e) { /* ignore */ }
      try { var pgs = document.getElementById('dbflow-page-style'); if (pgs) pgs.remove(); } catch (e) { /* ignore */ }
      try { var ths = document.getElementById('dbflow-theme'); if (ths) ths.remove(); } catch (e) { /* ignore */ }
      try { var wps = document.getElementById('dbflow-wallpaper'); if (wps) wps.remove(); } catch (e) { /* ignore */ }
      try { document.documentElement.classList.remove('dd-theme'); } catch (e) { /* ignore */ }
      try { document.documentElement.classList.remove('dd-resizing'); } catch (e) { /* ignore */ }
      try { host.remove(); } catch (e) { /* ignore */ }
      try { delete window.__DBFLOW__; } catch (e) { window.__DBFLOW__ = null; }
      return true;
    },
    getState: function () {
      return JSON.parse(JSON.stringify({
        version: VERSION, master: state.master, rules: state.rules, stats: state.stats, logs: state.logs.slice(-40),
        autoOnRun: state.autoOnRun, running: state.running, autoArmed: state.autoArmed,
        autoPaused: !!state.autoPaused, idleTicks: state.idleTicks || 0, autoRescues: state.stats.autoRescues || 0,
        tab: ui.tab, lang: ui.lang, enhanced: !!(remote && remote.enhance),
        block: state.block.slice(), uacPending: uacInfo().pending,
        classic: !!ui.classic, group: groupOf(ui.tab), appearance: ui.appearance,
        fontScale: ui.fontScale, density: ui.density
      }));
    },
    getBlock: function () { return state.block.slice(); },
    setBlock: function (list) {
      if (!Array.isArray(list)) return state.block.slice();
      var seen = {};
      state.block = [];
      for (var i = 0; i < list.length && state.block.length < MAX_BLOCK; i++) {
        var t = String(list[i] == null ? '' : list[i]).trim().slice(0, 40);
        if (!t || seen[t.toLowerCase()]) continue;
        seen[t.toLowerCase()] = true;
        state.block.push(t);
      }
      persistBlock();
      if (ui.tab === 'enhance' && body && remote) { try { renderActive(); } catch (e) { /* ignore */ } }
      return state.block.slice();
    },
    addBlock: function (text) {
      var t = String(text == null ? '' : text).trim().slice(0, 40);
      if (!t) return state.block.slice();
      if (!state.block.some(function (x) { return x.toLowerCase() === t.toLowerCase(); }) && state.block.length < MAX_BLOCK) {
        state.block.push(t);
        persistBlock();
        if (ui.tab === 'enhance' && body && remote) { try { renderActive(); } catch (e) { /* ignore */ } }
      }
      return state.block.slice();
    },
    removeBlock: function (text) {
      var t = String(text == null ? '' : text).trim().toLowerCase();
      state.block = state.block.filter(function (x) { return x.toLowerCase() !== t; });
      persistBlock();
      if (ui.tab === 'enhance' && body && remote) { try { renderActive(); } catch (e) { /* ignore */ } }
      return state.block.slice();
    },
    isBlocked: isBlockedText,
    calibrate: calibrate,
    setMaster: function (v) {
      manualOverride();
      state.master = !!v;
      markUserOff(!v);  // 手动关闭 → 本会话不再被弹窗自动打开
      persist(); syncLocalDom();
      return state.master;
    },
    setRule: function (k, v) {
      if (!(k in state.rules)) return false;
      manualOverride();
      state.rules[k] = !!v;
      if (v) { state.master = true; markUserOff(false); }
      persist(); syncLocalDom();
      return state.rules[k];
    },
    setAll: function (v) {
      manualOverride();
      var on = !!v;
      state.master = on;
      Object.keys(state.rules).forEach(function (k) { state.rules[k] = on; });
      markUserOff(!on);
      persist(); syncLocalDom();
      return on;
    },
    setAutoOnRun: function (v) {
      state.autoOnRun = !!v;
      if (state.autoOnRun) state.running = false;
      persist(); syncLocalDom();
      return state.autoOnRun;
    },
    detectRunning: detectRunning,
    countRunningTasks: countRunningTasks,
    autoEnhanceTick: autoEnhanceTick,
    pollTick: pollTick,
    isAllOn: isAllOn,
    findAllowCandidate: findAllowCandidate,
    probeAuthDialog: probeAuthDialog,
    findPendingConfirmChats: findPendingConfirmChats,
    getPendingQueue: scanPendingQueue,
    openPendingChat: openPendingChat,
    currentChatHref: currentChatHref,
    genericAuthCandidate: genericAuthCandidate,
    authSignalSnapshot: authSignalSnapshot,
    allowCandidateStillThere: allowCandidateStillThere,
    clickAllowCandidateDom: clickAllowCandidateDom,
    markAllowFailed: markAllowFailed,
    diagnose: diagnose,
    probeLoginState: probeLoginState,
    localModeHealth: localModeHealth,
    markAuto: markAuto,
    findContinueCandidate: findContinueCandidate,
    continueCandidateStillThere: continueCandidateStillThere,
    clickContinueCandidateDom: clickContinueCandidateDom,
    markAutoContinue: markAutoContinue,
    findResumeCandidate: findResumeCandidate,
    sendResumeMessage: sendResumeMessage,
    confirmResumeSent: confirmResumeSent,
    getResumeState: getResumeState,
    openPanel: function () { openPanel(); return true; },
    closePanel: function () { closePanel(); return true; },
    getFabPos: function () { return getFabPos(); },
    resetFabPos: function () { resetFabPos(); return getFabPos(); },
    getPanel: function () {
      var tabs = [];
      var groups = [];
      var btns = tabBar.querySelectorAll('.dd-tab');
      for (var i = 0; i < btns.length; i++) {
        if (btns[i].getAttribute('data-group')) groups.push(btns[i].textContent);
        else tabs.push(btns[i].textContent);
      }
      if (!ui.classic) {
        tabs = [];
        var subs = subBar.querySelectorAll('.dd-subtab');
        for (var j = 0; j < subs.length; j++) tabs.push(subs[j].textContent);
        if (!tabs.length) {
          var lb = TAB_LABELS[ui.tab] || [ui.tab, ui.tab];
          tabs.push(ui.lang === 'en' ? lb[1] : lb[0]);
        }
      }
      return {
        open: panel.classList.contains('open'), tab: ui.tab, group: groupOf(ui.tab),
        tabs: tabs, groups: groups, classic: !!ui.classic, html: body.innerHTML.length
      };
    },
    getPanelSize: function () {
      var r = dom.panel.getBoundingClientRect();
      return { w: Math.round(r.width), h: Math.round(r.height), saved: loadPanelSize() };
    },
    setPanelSize: function (w, h) { applyPanelSize(w, h); var r = dom.panel.getBoundingClientRect(); savePanelSize(r.width, r.height); return { w: Math.round(r.width), h: Math.round(r.height) }; },
    setTab: function (name) {
      if (!isValidTab(name)) return Promise.resolve(false);
      ui.tab = name;
      if (ui.classic && ['home', 'audit', 'calibrate'].indexOf(name) !== -1) ui.classic = false;
      renderTabs();
      return loadRemote(true).then(function () { renderHead(); renderActive(); return true; }).catch(function () { renderHead(); renderActive(); return false; });
    },
    refresh: refresh,
    applyTheme: applyTheme,
    // v2.2.0 本地壁纸（供面板事件与测试使用；二进制只存页面 IndexedDB，不写入 db.json）
    saveLocalWallpaperDataUrl: saveLocalWallpaperDataUrl,
    saveLocalWallpaperFile: saveLocalWallpaperFile,
    clearLocalWallpaper: clearLocalWallpaper,
    getLocalWallpaperRecord: function (id) {
      return idbWallGet(id).then(function (r) {
        return r ? { id: r.id, kind: r.kind, name: r.name, bytes: r.bytes, width: r.width, height: r.height } : null;
      });
    },
    listConversations: listConversations,
    getTranscript: getTranscript,
    getComposerText: getComposerText,
    setComposerText: setComposerText,
    clearComposer: clearComposer,
    sendMessage: sendMessage,
    startNewChatWith: startNewChatWith,
    scanModels: scanModels,
    switchModel: switchModel,
    // 供守护进程 / 测试调用：模拟点击面板里的按钮
    clickAct: function (act, dataId) {
      var sel = '[data-act="' + act + '"]' + (dataId ? '[data-id="' + dataId + '"]' : '');
      var el = body.querySelector(sel);
      if (!el) return false;
      el.click();
      return true;
    }
  };

  installAuthHintHook();
  loadUiPrefs();
  loadBlock();
  applyUiPrefs();
  var mqDark = null;
  try { mqDark = window.matchMedia('(prefers-color-scheme: dark)'); } catch (e) { mqDark = null; }
  function onSchemeChange() { if (!disposed && ui.appearance === 'system') applyUiPrefs(); }
  if (mqDark) {
    try {
      if (mqDark.addEventListener) mqDark.addEventListener('change', onSchemeChange);
      else if (mqDark.addListener) mqDark.addListener(onSchemeChange);
    } catch (e) { /* ignore */ }
  }
  load();
  ensurePageStyle();
  (document.documentElement || document.body).appendChild(host);
  renderTabs();
  renderHead();
  renderFab();

  // 首次自动拉取远程状态（面板未打开也保持 remote 同步，供输入框增强等使用）
  function initialSync() {
    if (disposed) return;
    loadRemote(true).then(function () {
      if (disposed) return;
      applyEnhanceSideEffects();
      if (panel.classList.contains('open')) { renderTabs(); renderActive(); }
    }).catch(function () {});
  }
  initialSync();
  intervals.push(setInterval(function () { if (!disposed) initialSync(); }, 5000));

  return 'injected';
}

function buildInjectScript(cfg) {
  return '(' + pageSide.toString() + ')(' + JSON.stringify(cfg || {}) + ')';
}

module.exports = { VERSION: VERSION, buildInjectScript: buildInjectScript, pageSideSource: pageSide.toString() };
