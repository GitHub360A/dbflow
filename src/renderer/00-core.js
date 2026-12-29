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

