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

