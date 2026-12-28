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

