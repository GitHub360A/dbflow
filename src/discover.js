'use strict';

/** 探测豆包桌面客户端的可执行文件路径（Windows / macOS），并按 PID 精确关闭客户端进程组。 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync, execFile } = require('child_process');

function run(cmd, args, opts) {
  return new Promise(function (resolve) {
    execFile(cmd, args, Object.assign({ timeout: 8000, windowsHide: true }, opts || {}), function (err, stdout) {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, out: String(stdout || '') });
    });
  });
}

function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

function uniq(arr) {
  const seen = new Set();
  const out = [];
  for (const x of arr) {
    if (!x) continue;
    const k = process.platform === 'win32' ? x.toLowerCase() : x;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(x);
  }
  return out;
}

/** 从 DOS 环境或解压目录下 doubao-app.txt 读取用户手动指定的路径 */
function configuredAppPath() {
  if (process.env.DOUBAO_APP) return process.env.DOUBAO_APP.trim();
  // 绿色版：脚本目录（bin/ 的上级 scripts/）或 exe 同级放一个 doubao-app.txt，一行写 DLL 路径
  const tries = [
    path.join(__dirname, '..', 'doubao-app.txt'),
    path.join(__dirname, 'doubao-app.txt'),
    path.join(__dirname, '..', '..', 'doubao-app.txt')
  ];
  for (const f of tries) {
    try {
      const line = fs.readFileSync(f, 'utf8').split(/\r?\n/).map(function (s) { return s.trim(); })
        .find(function (s) { return s && !/^[#;]/.test(s); });
      if (line) return line.replace(/^["']|["']$/g, '');
    } catch (e) { /* ignore */ }
  }
  return '';
}

function candidateApps() {
  const home = os.homedir();
  const out = [];
  const configured = configuredAppPath();
  if (configured) out.push(configured);

  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const roaming = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    const prog = process.env.ProgramFiles || 'C:\\Program Files';
    const prog86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    // 覆盖所有可能的盘符（很多人把豆包装在 D 盘），Program Files / ProgramData / 用户目录都要找
    const driveRoots = [];
    for (const d of ['C', 'D', 'E', 'F', 'G', 'H']) {
      driveRoots.push(d + ':\\Program Files');
      driveRoots.push(d + ':\\Program Files (x86)');
    }
    const roots = [local, prog, prog86, roaming].concat(driveRoots);
    for (const base of roots) {
      // 新版豆包主程序实际在 Application\app\Doubao.exe（多一层 app），务必覆盖
      out.push(path.join(base, 'Doubao', 'Application', 'app', 'Doubao.exe'));
      out.push(path.join(base, 'Doubao', 'Application', 'Doubao.exe'));
      out.push(path.join(base, 'Doubao', 'app', 'Doubao.exe'));
      out.push(path.join(base, 'Doubao', 'Doubao.exe'));
      out.push(path.join(base, 'Programs', 'Doubao', 'Doubao.exe'));
      out.push(path.join(base, 'ByteDance', 'Doubao', 'Doubao.exe'));
      out.push(path.join(base, 'ByteDance', 'Doubao', 'app', 'Doubao.exe'));
    }
  } else if (process.platform === 'darwin') {
    const bases = ['/Applications', path.join(home, 'Applications')];
    for (const base of bases) {
      for (const app of ['Doubao.app', '豆包.app']) {
        out.push(path.join(base, app, 'Contents', 'MacOS', 'Doubao'));
        out.push(path.join(base, app, 'Contents', 'MacOS', '豆包'));
        out.push(path.join(base, app, 'Contents', 'MacOS', app.replace('.app', '')));
      }
    }
  }
  return uniq(out);
}

/** 从运行中的进程反查可执行文件路径（用户装在非默认目录时最有用） */
function runningAppPath() {
  try {
    if (process.platform === 'win32') {
      const r = execFileSync('powershell', [
        '-NoProfile', '-Command',
        'Get-Process Doubao -ErrorAction SilentlyContinue | Where-Object { $_.Path } | Select-Object -First 1 -ExpandProperty Path'
      ], { encoding: 'utf8', timeout: 6000, windowsHide: true }).trim();
      if (r && fs.existsSync(r)) return r;
    } else if (process.platform === 'darwin') {
      const pids = execFileSync('pgrep', ['-f', 'Doubao'], { encoding: 'utf8', timeout: 6000 })
        .trim().split('\n').filter(Boolean);
      for (const pid of pids.slice(0, 3)) {
        try {
          const comm = execFileSync('ps', ['-p', pid, '-o', 'comm='], { encoding: 'utf8', timeout: 4000 }).trim();
          if (comm && fs.existsSync(comm)) return comm;
        } catch (e) { /* ignore */ }
      }
    }
  } catch (e) { /* ignore */ }
  return null;
}

function isProcessRunning() {
  // 测试/自定义场景可用 DOUBAO_CLOSE_ALIAS 指定旧实例的进程标记，识别与关闭保持一致
  const alias = String(process.env.DOUBAO_CLOSE_ALIAS || '').trim();
  if (alias) {
    try {
      execFileSync('pgrep', ['-f', alias], { stdio: 'ignore', timeout: 5000 });
      return true;
    } catch (e) { /* 未匹配到 */ }
  }
  try {
    if (process.platform === 'win32') {
      const r = execFileSync('tasklist', ['/FI', 'IMAGENAME eq Doubao.exe', '/NH'], { encoding: 'utf8', timeout: 6000, windowsHide: true });
      return /doubao\.exe/i.test(r);
    }
    if (process.platform === 'darwin') {
      execFileSync('pgrep', ['-f', 'Doubao'], { stdio: 'ignore', timeout: 5000 });
      return true;
    }
  } catch (e) { /* ignore */ }
  return false;
}

/** 判断一个路径是否像豆包主程序 */
function looksLikeDoubaoExe(p) {
  if (!p || typeof p !== 'string') return false;
  p = p.replace(/^["']|["']$/g, '').trim();
  return /Doubao\.exe$/i.test(p) && !/uninstall|update|repair|proxy|router|host|doctor|daemon/i.test(path.basename(p));
}

/** Windows：从注册表卸载项查安装目录（覆盖自定义目录 / D 盘） */
async function fromRegistry() {
  if (process.platform !== 'win32') return [];
  const found = [];
  const ps = [
    "$paths=@('HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*');",
    "foreach($p in $paths){ Get-ItemProperty $p -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -match '豆包|Doubao' } | ForEach-Object {",
    "  if($_.InstallLocation){ Join-Path $_.InstallLocation 'Doubao.exe' },",
    "  if($_.DisplayIcon){ ($_.DisplayIcon -split ',')[0] },",
    "  if($_.UninstallString){ Join-Path (Split-Path ($_.UninstallString -replace '^\\\"|\\\"$','') -Parent) 'Doubao.exe' }",
    "}}"
  ].join('\n');
  const r = await run('powershell', ['-NoProfile', '-Command', ps]);
  r.out.split(/\r?\n/).forEach(function (line) {
    const p = line.trim();
    if (looksLikeDoubaoExe(p)) found.push(p);
    // InstallLocation 根目录 + app/ 子目录
    if (p && !/\.exe$/i.test(p)) {
      found.push(path.join(p, 'Doubao.exe'));
      found.push(path.join(p, 'app', 'Doubao.exe'));
      found.push(path.join(p, 'Application', 'app', 'Doubao.exe'));
    }
  });
  return found;
}

/** Windows：从开始菜单 / 桌面快捷方式目标查（.lnk） */
async function fromShortcuts() {
  if (process.platform !== 'win32') return [];
  const found = [];
  const ps = [
    "$sh=New-Object -ComObject WScript.Shell;",
    "$dirs=@(\"$env:APPDATA\\Microsoft\\Windows\\Start Menu\\Programs\",\"$env:ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\",\"$env:USERPROFILE\\Desktop\",\"$env:PUBLIC\\Desktop\");",
    "foreach($d in $dirs){ Get-ChildItem $d -Recurse -Filter *.lnk -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '豆包|Doubao' } | ForEach-Object {",
    "  $t=$sh.CreateShortcut($_.FullName).TargetPath; if($t){ $t }",
    "}}"
  ].join('\n');
  const r = await run('powershell', ['-NoProfile', '-Command', ps]);
  r.out.split(/\r?\n/).forEach(function (line) {
    const p = line.trim();
    if (looksLikeDoubaoExe(p)) found.push(p);
  });
  return found;
}

/** Windows：从运行中进程的完整命令行反查真实 exe（最准，含 Application\app 路径） */
async function fromRunningProcess() {
  if (process.platform !== 'win32') return [];
  const found = [];
  const ps = "Get-CimInstance Win32_Process -Filter \"Name='Doubao.exe'\" -ErrorAction SilentlyContinue | ForEach-Object { $_.ExecutablePath }";
  const r = await run('powershell', ['-NoProfile', '-Command', ps]);
  r.out.split(/\r?\n/).forEach(function (line) {
    const p = line.trim();
    if (looksLikeDoubaoExe(p)) found.push(p);
  });
  // 兜底：Get-Process 的 Path（不含子进程的同名 exe）
  const r2 = await run('powershell', [
    '-NoProfile', '-Command',
    "Get-Process Doubao -ErrorAction SilentlyContinue | Where-Object {$_.Path} | ForEach-Object {$_.Path}"
  ]);
  r2.out.split(/\r?\n/).forEach(function (line) {
    const p = line.trim();
    if (looksLikeDoubaoExe(p)) found.push(p);
  });
  return found;
}

/** Windows：在常见安装根目录下浅层递归搜 Doubao.exe（最后兜底） */
async function fromSearch() {
  if (process.platform !== 'win32') return [];
  const found = [];
  const roots = [];
  const local = process.env.LOCALAPPDATA || '';
  if (local) roots.push(path.join(local, 'Doubao'));
  for (const d of ['C', 'D', 'E', 'F']) {
    roots.push(d + ':\\Program Files\\Doubao');
    roots.push(d + ':\\Program Files (x86)\\Doubao');
    roots.push(d + ':\\Doubao');
  }
  const ps = roots.map(function (r) {
    return "Get-ChildItem '$r' -Filter Doubao.exe -Recurse -Depth 3 -ErrorAction SilentlyContinue | Select-Object -First 3 -ExpandProperty FullName";
  }).join(';');
  const out = await run('powershell', ['-NoProfile', '-Command', ps]);
  out.out.split(/\r?\n/).forEach(function (line) {
    const p = line.trim();
    if (looksLikeDoubaoExe(p)) found.push(p);
  });
  return found;
}

/** 同步版：仅用已知候选 + 运行进程（快），返回 { path, from } 或 null */
function findAppSync() {
  const running = runningAppPath();
  if (running) return { path: running, from: '运行中的豆包进程' };
  for (const p of candidateApps()) {
    try {
      if (fs.existsSync(p)) return { path: p, from: '常见安装路径' };
    } catch (e) { /* ignore */ }
  }
  return null;
}

/** 强力异步探测：注册表 + 快捷方式 + 运行进程 + 候选 + 搜索，返回 { path, from } 或 null */
async function findApp() {
  const sync = findAppSync();
  if (sync) return sync;

  const sources = [
    ['运行进程命令行', fromRunningProcess],
    ['注册表', fromRegistry],
    ['快捷方式', fromShortcuts],
    ['目录搜索', fromSearch]
  ];
  for (const [label, fn] of sources) {
    let list = [];
    try { list = await fn(); } catch (e) { /* ignore */ }
    for (const p of list) {
      try {
        if (fs.existsSync(p)) return { path: p, from: label };
      } catch (e) { /* ignore */ }
    }
  }
  return null;
}

/**
 * 枚举正在运行的豆包主进程 PID。
 * 只匹配主程序名（Doubao.exe / Doubao），不误伤名字里只是含 doubao 的其它进程。
 * @returns {Promise<number[]>}
 */
async function appPids() {
  const pids = [];
  if (process.platform === 'win32') {
    const r = await run('powershell', [
      '-NoProfile', '-Command',
      "Get-Process -Name Doubao -ErrorAction SilentlyContinue | Where-Object { $_.Path -like '*Doubao*' } | Select-Object -ExpandProperty Id"
    ]);
    r.out.split(/\r?\n/).forEach(function (line) {
      const n = parseInt(line.trim(), 10);
      if (Number.isInteger(n) && n > 0 && pids.indexOf(n) === -1) pids.push(n);
    });
    if (!pids.length) {
      const t = await run('tasklist', ['/FI', 'IMAGENAME eq Doubao.exe', '/NH']);
      t.out.split(/\r?\n/).forEach(function (line) {
        const m = line.match(/^Doubao\.exe\s+(\d+)/i);
        if (m) pids.push(parseInt(m[1], 10));
      });
    }
  } else if (process.platform === 'darwin') {
    const r = await run('pgrep', ['-x', 'Doubao']);
    r.out.split(/\r?\n/).forEach(function (line) {
      const n = parseInt(line.trim(), 10);
      if (Number.isInteger(n) && n > 0 && pids.indexOf(n) === -1) pids.push(n);
    });
  } else {
    try {
      for (const entry of fs.readdirSync('/proc')) {
        if (!/^\d+$/.test(entry)) continue;
        let cmdline = '';
        try { cmdline = fs.readFileSync('/proc/' + entry + '/cmdline', 'utf8'); } catch (e) { continue; }
        const argv0 = (cmdline.split('\0')[0] || '');
        if (/(^|\/)Doubao(\.exe)?$/i.test(argv0)) pids.push(parseInt(entry, 10));
      }
    } catch (e) { /* ignore */ }
  }
  return pids;
}

/** 等待这些 PID 全部退出 */
async function waitForExit(pids, timeoutMs) {
  const deadline = Date.now() + (timeoutMs || 10000);
  while (Date.now() < deadline) {
    let any = false;
    for (const pid of pids) {
      try { process.kill(pid, 0); any = true; } catch (e) { /* 已退出 */ }
    }
    if (!any) return true;
    await sleep(200);
  }
  return false;
}

/**
 * 关闭所有正在运行的豆包进程：先温和（taskkill 不带 /F / SIGTERM），
 * 超时后强制（taskkill /F / SIGKILL）。CI/模拟环境下若 pid=0 由调用方用别名进程名关闭。
 * @param {object} opts { forceAfterMs, aliasName }
 * @returns {Promise<{ok:boolean, killed:number, usedForce:boolean, reason?:string}>}
 */
async function closeApp(opts) {
  opts = opts || {};
  let pids = await appPids();
  let aliasName = opts.aliasName || '';

  // Linux 上测试用别名进程名（如一个假豆包脚本）时，用 pkill 兜底枚举
  if (!pids.length && aliasName && process.platform !== 'win32') {
    const r = await run('pgrep', ['-f', aliasName]);
    r.out.split(/\r?\n/).forEach(function (line) {
      const n = parseInt(line.trim(), 10);
      if (Number.isInteger(n) && n > 0 && pids.indexOf(n) === -1) pids.push(n);
    });
  }
  if (!pids.length) return { ok: true, killed: 0, usedForce: false };

  // 第一轮：温和退出
  if (process.platform === 'win32') {
    await Promise.all(pids.map(function (pid) { return run('taskkill', ['/PID', String(pid)]); }));
  } else if (process.platform === 'darwin') {
    await run('osascript', ['-e', 'tell application "Doubao" to quit']);
    await Promise.all(pids.map(function (pid) { return run('kill', ['-TERM', String(pid)]); }));
  } else {
    await Promise.all(pids.map(function (pid) { return run('kill', ['-TERM', String(pid)]); }));
    if (aliasName) await run('pkill', ['-TERM', '-f', aliasName]);
  }
  if (await waitForExit(pids, opts.forceAfterMs || 2500)) {
    return { ok: true, killed: pids.length, usedForce: false };
  }

  // 第二轮：强制退出并复验
  if (process.platform === 'win32') {
    await Promise.all(pids.map(function (pid) { return run('taskkill', ['/F', '/PID', String(pid)]); }));
  } else {
    await Promise.all(pids.map(function (pid) { return run('kill', ['-KILL', String(pid)]); }));
    if (aliasName) await run('pkill', ['-9', '-f', aliasName]);
  }
  const gone = await waitForExit(pids, 3000);
  return gone
    ? { ok: true, killed: pids.length, usedForce: true }
    : { ok: false, killed: pids.length, usedForce: true, reason: '无法确认旧豆包进程已退出，请手动关闭后重试' };
}

/** 异步版豆包运行检测：隐藏窗口下同步 tasklist 可能超时误判，先异步 tasklist 再回退 PowerShell */
function isProcessRunningAsync() {
  if (process.platform !== 'win32') {
    try { return Promise.resolve(isProcessRunning()); } catch (e) { return Promise.resolve(false); }
  }
  return new Promise(function (resolve) {
    execFile('tasklist', ['/FI', 'IMAGENAME eq Doubao.exe', '/NH'], { encoding: 'utf8', timeout: 2500, windowsHide: true }, function (err, stdout) {
      if (!err) return resolve(/doubao\.exe/i.test(String(stdout || '')));
      if (err && err.code === 'ETIMEDOUT') {
        execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '(Get-Process -Name Doubao -ErrorAction SilentlyContinue | Measure-Object).Count'], { encoding: 'utf8', timeout: 4000, windowsHide: true }, function (e2, out2) {
          const n = Number(String(out2 || '').trim());
          if (!e2 && isFinite(n)) return resolve(n > 0);
          resolve(null); // 无法确认
        });
        return;
      }
      resolve(false);
    });
  });
}

module.exports = {
  candidateApps: candidateApps,
  runningAppPath: runningAppPath,
  isProcessRunning: isProcessRunning,
  isProcessRunningAsync: isProcessRunningAsync,
  runningPids: appPids,
  closeApp: closeApp,
  findApp: findApp,
  findAppSync: findAppSync
};
