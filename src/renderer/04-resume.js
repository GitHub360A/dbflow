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

