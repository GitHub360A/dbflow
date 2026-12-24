//go:build windows

// 豆Flow（DBFlow）绿色版原生入口（Windows GUI，无控制台窗口）。
//
// 便携版：双击 Start-DBFlow.cmd（或本 exe）即可，
// 由内置 Node 运行时（scripts/runtime/node/dbflow-runtime.exe）在后台拉起守护进程。
// v1.10.3：本进程启动守护后**常驻监督**——独立进程名（不属于 node.exe 清理范围），
// 每 4 秒探测 /api/health，连续 2 次不通就用干净环境重新拉起守护，永不放弃；
// 与 node 看门狗形成不同失效域的双保险，避免「守护与看门狗同时被清掉后无人恢复」。
// v1.10.4：新增**伴随常驻**模式——用户登录时由启动文件夹拉起，发现豆包主进程在、
// 但本地服务与监督都不在时，自动拉起豆Flow 守护；与「启动豆Flow 拉起豆包」构成双向启动。
//
// 支持：
//   DBFlowLauncher.exe                           启动 + 常驻监督（默认）
//   DBFlowLauncher.exe --companion                伴随常驻（豆包启动即拉起豆Flow）
//   DBFlowLauncher.exe --stop-companion           通知伴随常驻退出
//   DBFlowLauncher.exe --stop-lifecycle --app-dir <dir>   暂停伴随并通知监督退出，再停止守护
//   DBFlowLauncher.exe --version                 输出版本号
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"hash/fnv"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unsafe"
)

const (
	launcherVersion = "1.10.14"

	createNoWindow       = 0x08000000
	createNewProcessGrp  = 0x00000200
	detachedProcess      = 0x00000008
	th32csSnapProcess    = 0x00000002
	mbOK                 = 0x00000000
	mbIconError          = 0x00000010
	mbIconWarning        = 0x00000030
	mbRetryCancel        = 0x00000005
	idRetry              = 4
	exitClientRunning    = 10
	exitPortNotReady     = 11
	errorAlreadyExists   = 183
	startupTimeoutSecond = 60
	stopTimeoutSecond    = 20
)

var (
	user32           = syscall.NewLazyDLL("user32.dll")
	kernel32         = syscall.NewLazyDLL("kernel32.dll")
	procMessageBoxW  = user32.NewProc("MessageBoxW")
	procCreateMutexW = kernel32.NewProc("CreateMutexW")
	procCreateToolhelp32Snapshot = kernel32.NewProc("CreateToolhelp32Snapshot")
	procProcess32FirstW          = kernel32.NewProc("Process32FirstW")
	procProcess32NextW           = kernel32.NewProc("Process32NextW")
)

func utf16Ptr(s string) *uint16 {
	p, err := syscall.UTF16PtrFromString(s)
	if err != nil {
		return nil
	}
	return p
}

func messageBox(title, text string, flags uintptr) int {
	r, _, _ := procMessageBoxW.Call(0, uintptr(unsafe.Pointer(utf16Ptr(text))), uintptr(unsafe.Pointer(utf16Ptr(title))), flags)
	return int(r)
}

func hasArg(name string) bool {
	for _, a := range os.Args[1:] {
		if a == name {
			return true
		}
	}
	return false
}

func argValue(name string) string {
	for i := 1; i < len(os.Args); i++ {
		if os.Args[i] == name && i+1 < len(os.Args) {
			return os.Args[i+1]
		}
		if strings.HasPrefix(os.Args[i], name+"=") {
			return strings.TrimPrefix(os.Args[i], name+"=")
		}
	}
	return ""
}

func executableDir() (string, error) {
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	return filepath.Dir(exe), nil
}

func dataDir() string {
	if v := strings.TrimSpace(os.Getenv("DBFLOW_HOME")); v != "" {
		return v
	}
	if appData := strings.TrimSpace(os.Getenv("APPDATA")); appData != "" {
		return filepath.Join(appData, "DBFlow")
	}
	home, _ := os.UserHomeDir()
	return filepath.Join(home, "AppData", "Roaming", "DBFlow")
}

func ensureDir(dir string) {
	_ = os.MkdirAll(dir, 0o755)
}

func logLine(data string, format string, args ...any) {
	ensureDir(filepath.Join(data, "logs"))
	file := filepath.Join(data, "logs", "launcher.log")
	f, err := os.OpenFile(file, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		return
	}
	defer f.Close()
	line := time.Now().Format("2006-01-02 15:04:05") + " " + fmt.Sprintf(format, args...) + "\r\n"
	_, _ = f.WriteString(line)
}

func tailFile(path string, max int) string {
	raw, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	s := string(raw)
	// 只保留尾部，避免弹窗过长
	if len(s) > max {
		s = "…" + s[len(s)-max:]
	}
	return strings.TrimSpace(s)
}

type daemonInfo struct {
	PID     int `json:"pid"`
	APIPort int `json:"apiPort"`
}

func readDaemonInfo(data string) *daemonInfo {
	raw, err := os.ReadFile(filepath.Join(data, "daemon.json"))
	if err != nil {
		return nil
	}
	var info daemonInfo
	if json.Unmarshal(raw, &info) != nil || info.APIPort <= 0 {
		return nil
	}
	return &info
}

func healthOK(port int) bool {
	return healthState(port)
}

// healthState 探测守护进程健康状态。
func healthState(port int) bool {
	client := &http.Client{Timeout: 800 * time.Millisecond}
	resp, err := client.Get("http://127.0.0.1:" + strconv.Itoa(port) + "/api/health")
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return false
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1024))
	if err != nil {
		return false
	}
	var h struct {
		App string `json:"app"`
	}
	if json.Unmarshal(body, &h) != nil {
		return false
	}
	return h.App == "dbflow"
}

// daemonRunning 依次探测 daemon.json 里记录的 API 端口与默认端口段。
func daemonRunning(data string) bool {
	ports := []int{}
	if info := readDaemonInfo(data); info != nil {
		ports = append(ports, info.APIPort)
	}
	base := 47832
	if v, err := strconv.Atoi(strings.TrimSpace(os.Getenv("DBFLOW_API_PORT"))); err == nil && v > 0 {
		base = v
	}
	for i := 0; i < 10; i++ {
		ports = append(ports, base+i)
	}
	for _, p := range ports {
		if healthState(p) {
			return true
		}
	}
	return false
}

func acquireNamedMutex(kind, appDir string) (syscall.Handle, bool) {
	h := fnv.New32a()
	_, _ = h.Write([]byte(strings.ToLower(appDir)))
	name := fmt.Sprintf("Local\\%s-%08x", kind, h.Sum32())
	handle, _, lastErr := procCreateMutexW.Call(0, 0, uintptr(unsafe.Pointer(utf16Ptr(name))))
	if handle == 0 {
		return 0, false
	}
	if lastErr == syscall.Errno(errorAlreadyExists) {
		syscall.CloseHandle(syscall.Handle(handle))
		return 0, true
	}
	return syscall.Handle(handle), false
}

func acquireMutex(appDir string) (syscall.Handle, bool) {
	return acquireNamedMutex("DBFlowLauncher", appDir)
}

// bundledNode：v1.10.3 起内置运行时改名为 dbflow-runtime.exe，
// 使外部脚本常见的 `taskkill /IM node.exe` 之类批量清理不会误杀守护与看门狗；
// 兼容旧包：新文件不存在时回退到 node.exe。
func bundledNode(appDir string) string {
	base := filepath.Join(appDir, "scripts", "runtime", "node")
	preferred := filepath.Join(base, "dbflow-runtime.exe")
	if _, err := os.Stat(preferred); err == nil {
		return preferred
	}
	return filepath.Join(base, "node.exe")
}

// cleanEnv：剔除宿主注入的 Node 调试/启动选项，避免拉起的子进程静默退出。
func cleanEnv(extra ...string) []string {
	blocked := func(s string) bool {
		up := strings.ToUpper(s)
		for _, k := range []string{"NODE_OPTIONS=", "ELECTRON_RUN_AS_NODE=", "NODE_INSPECT", "NODE_REPL_"} {
			if strings.HasPrefix(up, k) {
				return true
			}
		}
		return false
	}
	out := make([]string, 0, len(os.Environ())+len(extra))
	for _, v := range os.Environ() {
		if !blocked(v) {
			out = append(out, v)
		}
	}
	return append(out, extra...)
}

func supervisorStopPath(data string) string {
	return filepath.Join(data, "logs", "supervisor.stop")
}

func supervisorInfoPath(data string) string {
	return filepath.Join(data, "logs", "supervisor.json")
}

func cliScript(appDir string) string {
	return filepath.Join(appDir, "scripts", "bin", "dbflow.js")
}

func startupFailureText(data string, reason string) string {
	tail := tailFile(filepath.Join(data, "logs", "launcher.log"), 1400)
	if tail == "" {
		tail = "（没有更多日志）"
	}
	return "豆Flow 启动失败：" + reason +
		"\n\n常见原因：\n" +
		"  1) 没有找到豆包客户端：已自动查注册表/快捷方式/运行进程仍失败时，请手动指定路径 ——\n" +
		"     在 scripts 文件夹新建 doubao-app.txt，把 Doubao.exe 完整路径贴进去（一行）后重试。\n" +
		"     不知道路径？任务管理器 → 豆包进程 → 右键「打开文件所在的位置」。\n" +
		"     新版豆包常见路径：C:\\Users\\你的用户名\\AppData\\Local\\Doubao\\Application\\app\\Doubao.exe\n" +
		"  2) 豆包旧实例没有完全退出：请从托盘完全退出豆包后重试；\n" +
		"  3) 安全软件拦截了内置 Node 运行时。\n\n" +
		"最近日志：\n" + tail
}

func runStart(appDir, data string) int {
	node := bundledNode(appDir)
	script := cliScript(appDir)
	if _, err := os.Stat(node); err != nil {
		messageBox("豆Flow", "安装文件不完整：找不到内置运行时（scripts\\runtime\\node\\dbflow-runtime.exe）。请重新解压完整压缩包。", mbOK|mbIconError)
		return 4
	}
	if _, err := os.Stat(script); err != nil {
		messageBox("豆Flow", "安装文件不完整：找不到 scripts\\bin\\dbflow.js。请重新解压完整压缩包。", mbOK|mbIconError)
		return 4
	}

	if daemonRunning(data) {
		logLine(data, "already running, skip launch")
		return 0
	}

	ensureDir(filepath.Join(data, "logs"))
	logPath := filepath.Join(data, "logs", "launcher.log")
	logFile, err := os.OpenFile(logPath, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		messageBox("豆Flow", "无法写入日志："+logPath+"\n"+err.Error(), mbOK|mbIconError)
		return 4
	}
	defer logFile.Close()

	logLine(data, "launch appDir=%s dataDir=%s", appDir, data)
	_, _ = logFile.WriteString("\r\n===== " + time.Now().Format("2006-01-02 15:04:05") + " 豆Flow 启动 =====\r\n")

	env := cleanEnv(
		"DBFLOW_HOME="+data,
		"DBFLOW_LAUNCHER=1",
	)

	cmd := exec.Command(node, script, "start")
	cmd.Dir = filepath.Join(appDir, "scripts")
	cmd.Env = env
	cmd.SysProcAttr = &syscall.SysProcAttr{
		HideWindow:    true,
		CreationFlags: createNoWindow | createNewProcessGrp,
	}
	cmd.Stdout = logFile
	cmd.Stderr = logFile
	if err := cmd.Start(); err != nil {
		messageBox("豆Flow", "无法启动内置 Node：\n"+err.Error(), mbOK|mbIconError)
		return 4
	}

	exited := make(chan error, 1)
	go func() { exited <- cmd.Wait() }()

	deadline := time.Now().Add(time.Duration(startupTimeoutSecond) * time.Second)
	for time.Now().Before(deadline) {
		select {
		case err := <-exited:
			// 进程提前退出：可能启动失败，也可能把守护进程交给后台后退出（正常应保持前台）
			if daemonRunning(data) {
				logLine(data, "daemon ready (launcher child exited)")
				return 0
			}
			if err != nil {
				if ee, ok := err.(*exec.ExitError); ok {
					if ee.ExitCode() == exitClientRunning {
						logLine(data, "client running without CDP port, ask user to quit Doubao")
						return exitClientRunning
					}
					if ee.ExitCode() == exitPortNotReady {
						logLine(data, "CDP port not ready after relaunch")
						return exitPortNotReady
					}
				}
			}
			reason := "守护进程提前退出"
			if err != nil {
				reason = "守护进程提前退出：" + err.Error()
			}
			logLine(data, "start failed: %s", reason)
			messageBox("豆Flow", startupFailureText(data, reason), mbOK|mbIconError)
			return 4
		default:
		}
		if daemonRunning(data) {
			logLine(data, "daemon ready")
			return 0
		}
		time.Sleep(400 * time.Millisecond)
	}

	logLine(data, "start timeout after %ds", startupTimeoutSecond)
	messageBox("豆Flow", startupFailureText(data, "等待本地服务就绪超时（"+strconv.Itoa(startupTimeoutSecond)+" 秒）"), mbOK|mbIconError)
	return 4
}

// launchDaemonDetached：监督/伴随专用，用干净环境、隐藏窗口重新拉起守护（不等待、不弹窗）。
// v1.10.5：入口改为 serve —— 只常驻本地 API，绝不关闭或重开豆包；CDP 恢复后守护自动注入。
// 日志句柄直接继承给子进程（不经管道），因此 EPIPE 类管道问题不会重现。
func launchDaemonDetached(appDir, data string) error {
	node := bundledNode(appDir)
	script := cliScript(appDir)
	if _, err := os.Stat(node); err != nil {
		return err
	}
	if _, err := os.Stat(script); err != nil {
		return err
	}
	ensureDir(filepath.Join(data, "logs"))
	logPath := filepath.Join(data, "logs", "launcher.log")
	logFile, err := os.OpenFile(logPath, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		return err
	}
	cmd := exec.Command(node, script, "serve")
	cmd.Dir = filepath.Join(appDir, "scripts")
	// v1.10.12：不再同时传 DBFLOW_LOG_FILE —— stdout/stderr 已直接重定向到同一日志文件，
	// 若再让 Node 端 installLogTee 旁路写一份，每行日志会重复两次（v1.10.11 开机实测确认）。
	cmd.Env = cleanEnv("DBFLOW_HOME="+data, "DBFLOW_LAUNCHER=1")
	cmd.SysProcAttr = &syscall.SysProcAttr{
		HideWindow:    true,
		CreationFlags: createNoWindow | createNewProcessGrp,
	}
	cmd.Stdout = logFile
	cmd.Stderr = logFile
	if err := cmd.Start(); err != nil {
		logFile.Close()
		return err
	}
	_ = cmd.Process.Release()
	logFile.Close()
	return nil
}

// runSupervise：常驻监督（v1.10.3）。与 node 看门狗不同进程名、不同失效域，
// 守护和看门狗被一起清掉时，只有它能把服务拉回来。
func runSupervise(appDir, data string) int {
	ensureDir(filepath.Join(data, "logs"))
	_ = os.Remove(supervisorStopPath(data))
	handle, already := acquireNamedMutex("DBFlowSupervisor", appDir)
	if already {
		return 0
	}
	if handle != 0 {
		defer syscall.CloseHandle(handle)
	}
	info := fmt.Sprintf("{\"pid\":%d,\"at\":%d}", os.Getpid(), time.Now().UnixMilli())
	_ = os.WriteFile(supervisorInfoPath(data), []byte(info), 0o644)
	defer func() { _ = os.Remove(supervisorInfoPath(data)) }()
	logLine(data, "supervisor started pid=%d version=%s", os.Getpid(), launcherVersion)

	stopRequested := func() bool {
		_, err := os.Stat(supervisorStopPath(data))
		return err == nil
	}
	misses := 0
	restarts := 0
	for {
		if stopRequested() {
			_ = os.Remove(supervisorStopPath(data))
			logLine(data, "supervisor stopped by request")
			return 0
		}
		if daemonRunning(data) {
			misses = 0
		} else {
			misses++
			if misses >= 2 {
				restarts++
				logLine(data, "[监督] 本地服务连续 %d 次无响应，正在自动拉起守护进程（第 %d 次）", misses, restarts)
				if err := launchDaemonDetached(appDir, data); err != nil {
					logLine(data, "[监督] 自动拉起失败：%v", err)
				}
				misses = 0
				for i := 0; i < companionReadyWaitTicks && !stopRequested(); i++ {
					time.Sleep(500 * time.Millisecond)
					if daemonRunning(data) {
						logLine(data, "[监督] 守护进程已自动恢复")
						break
					}
				}
			}
		}
		time.Sleep(4 * time.Second)
	}
}

// notifySupervisorStop：正常停止前先让监督者退出，避免它把「正常停止」误判为掉线又拉起来。
func notifySupervisorStop(data string) {
	ensureDir(filepath.Join(data, "logs"))
	_ = os.WriteFile(supervisorStopPath(data), []byte("stop"), 0o644)
	for i := 0; i < 40; i++ {
		if _, err := os.Stat(supervisorInfoPath(data)); os.IsNotExist(err) {
			return
		}
		time.Sleep(200 * time.Millisecond)
	}
}

// ── v1.10.4 伴随常驻：豆包启动即拉起豆Flow ──────────────────────────────
// 只读进程快照枚举（kernel32 Toolhelp32），不注入、不 Hook、不需要管理员权限。
type processEntry32W struct {
	Size            uint32
	CntUsage        uint32
	ProcessID       uint32
	DefaultHeapID   uintptr
	ModuleID        uint32
	CntThreads      uint32
	ParentProcessID uint32
	PriClassBase    int32
	Flags           uint32
	ExeFile         [260]uint16
}

func snapshotProcesses() []processEntry32W {
	h, _, _ := procCreateToolhelp32Snapshot.Call(uintptr(th32csSnapProcess), 0)
	if h == 0 || h == ^uintptr(0) {
		return nil
	}
	defer syscall.CloseHandle(syscall.Handle(h))
	var first processEntry32W
	first.Size = uint32(unsafe.Sizeof(first))
	r, _, _ := procProcess32FirstW.Call(h, uintptr(unsafe.Pointer(&first)))
	if r == 0 {
		return nil
	}
	out := []processEntry32W{first}
	for {
		var next processEntry32W
		next.Size = uint32(unsafe.Sizeof(next))
		r, _, _ := procProcess32NextW.Call(h, uintptr(unsafe.Pointer(&next)))
		if r == 0 {
			break
		}
		out = append(out, next)
		if len(out) > 4096 {
			break
		}
	}
	return out
}

func processEntryName(e processEntry32W) string {
	for i, c := range e.ExeFile {
		if c == 0 {
			return syscall.UTF16ToString(e.ExeFile[:i])
		}
	}
	return syscall.UTF16ToString(e.ExeFile[:])
}

func doubaoProcessAlive() bool {
	for _, e := range snapshotProcesses() {
		if strings.EqualFold(processEntryName(e), "Doubao.exe") {
			return true
		}
	}
	return false
}

func pidAlive(pid int) bool {
	if pid <= 0 {
		return false
	}
	for _, e := range snapshotProcesses() {
		if int(e.ProcessID) == pid {
			return true
		}
	}
	return false
}

func companionInfoPath(data string) string {
	return filepath.Join(data, "logs", "companion.json")
}

func companionStopPath(data string) string {
	return filepath.Join(data, "logs", "companion.stop")
}

func companionPausePath(data string) string {
	return filepath.Join(data, "logs", "companion.pause")
}

func readJSONPid(path string) int {
	raw, err := os.ReadFile(path)
	if err != nil {
		return 0
	}
	var info struct {
		PID int `json:"pid"`
	}
	if json.Unmarshal(raw, &info) != nil {
		return 0
	}
	return info.PID
}

func supervisorAlive(data string) bool {
	return pidAlive(readJSONPid(supervisorInfoPath(data)))
}

func companionAlive(data string) bool {
	return pidAlive(readJSONPid(companionInfoPath(data)))
}

// notifyCompanionPause：正常停止豆Flow 时先让伴随进入暂停，避免它把停止误判为掉线又拉起来。
func notifyCompanionPause(data string) {
	ensureDir(filepath.Join(data, "logs"))
	_ = os.WriteFile(companionPausePath(data), []byte("pause"), 0o644)
}

// spawnCompanionDetached：普通启动成功时顺带补上伴随常驻（互斥保证只有一个）。
func spawnCompanionDetached(appDir, data string) {
	if companionAlive(data) {
		return
	}
	exe := filepath.Join(appDir, "DBFlowLauncher.exe")
	if _, err := os.Stat(exe); err != nil {
		return
	}
	cmd := exec.Command(exe, "--companion")
	cmd.Dir = appDir
	cmd.Env = cleanEnv("DBFLOW_HOME=" + data)
	cmd.SysProcAttr = &syscall.SysProcAttr{
		HideWindow:    true,
		CreationFlags: createNoWindow | createNewProcessGrp | detachedProcess,
	}
	if err := cmd.Start(); err != nil {
		return
	}
	_ = cmd.Process.Release()
	logLine(data, "companion spawned")
}

// companionReadyWaitTicks：拉起守护后的冷启动等待上限（120 × 500ms = 60 秒）。
// v1.10.12：开机冷启动实测可达 40 秒以上（v1.10.11 首次启动 41 秒才监听 47832），
// 旧值 40（20 秒）会在首实例尚未就绪时误判并重复拉起；现延长等待并叠加 Node 单实例锁双保险。
const companionReadyWaitTicks = 120

// runCompanion：伴随常驻。豆包主进程在、本地服务不健康、常驻监督也不在时，拉起守护；
// 暂停标记存在时只维持心跳不拉起，直到用户主动启动一次豆Flow（runStart 会删除该标记）。
func runCompanion(appDir, data string) int {
	ensureDir(filepath.Join(data, "logs"))
	_ = os.Remove(companionStopPath(data))
	handle, already := acquireNamedMutex("DBFlowCompanion", appDir)
	if already {
		return 0
	}
	if handle != 0 {
		defer syscall.CloseHandle(handle)
	}
	defer func() { _ = os.Remove(companionInfoPath(data)) }()
	logLine(data, "companion started pid=%d version=%s", os.Getpid(), launcherVersion)

	misses := 0
	lastLaunch := time.Time{}
	paused := false
	for {
		if _, err := os.Stat(companionStopPath(data)); err == nil {
			_ = os.Remove(companionStopPath(data))
			logLine(data, "companion stopped by request")
			return 0
		}
		_ = os.WriteFile(companionInfoPath(data),
			[]byte(fmt.Sprintf("{\"pid\":%d,\"at\":%d}", os.Getpid(), time.Now().UnixMilli())), 0o644)

		_, pauseErr := os.Stat(companionPausePath(data))
		nowPaused := pauseErr == nil
		if nowPaused != paused {
			paused = nowPaused
			if paused {
				logLine(data, "companion paused by stop request")
			} else {
				logLine(data, "companion resumed")
			}
		}
		if paused || !doubaoProcessAlive() || daemonRunning(data) || supervisorAlive(data) {
			misses = 0
			time.Sleep(3 * time.Second)
			continue
		}
		misses++
		if misses >= 2 && time.Since(lastLaunch) > 20*time.Second {
			lastLaunch = time.Now()
			logLine(data, "[伴随] 豆包已启动且常驻监督不在线，正在自动拉起豆Flow 守护进程")
			if err := launchDaemonDetached(appDir, data); err != nil {
				logLine(data, "[伴随] 自动拉起失败：%v", err)
			}
			recovered := false
			for i := 0; i < companionReadyWaitTicks; i++ {
				time.Sleep(500 * time.Millisecond)
				if daemonRunning(data) {
					logLine(data, "[伴随] 豆Flow 已自动恢复")
					recovered = true
					break
				}
			}
			if !recovered {
				logLine(data, "[伴随] 守护进程冷启动较慢（已等待 %d 秒），继续观察，不重复拉起", companionReadyWaitTicks/2)
			}
			misses = 0
		}
		time.Sleep(3 * time.Second)
	}
}

func notifyCompanionStop(data string) {
	ensureDir(filepath.Join(data, "logs"))
	_ = os.WriteFile(companionStopPath(data), []byte("stop"), 0o644)
	for i := 0; i < 40; i++ {
		if _, err := os.Stat(companionInfoPath(data)); os.IsNotExist(err) {
			return
		}
		time.Sleep(200 * time.Millisecond)
	}
}

func runStop(appDir, data string) int {
	node := bundledNode(appDir)
	script := cliScript(appDir)
	if _, err := os.Stat(node); err != nil {
		return 4
	}
	if _, err := os.Stat(script); err != nil {
		return 4
	}
	logLine(data, "stop requested appDir=%s", appDir)
	notifyCompanionPause(data)
	notifySupervisorStop(data)
	ctx, cancel := context.WithTimeout(context.Background(), time.Duration(stopTimeoutSecond)*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, node, script, "stop")
	cmd.Dir = filepath.Join(appDir, "scripts")
	cmd.Env = append(os.Environ(), "DBFLOW_HOME="+data)
	cmd.SysProcAttr = &syscall.SysProcAttr{
		HideWindow:    true,
		CreationFlags: createNoWindow,
	}
	out, err := cmd.CombinedOutput()
	_ = os.Remove(supervisorStopPath(data))
	logLine(data, "stop result err=%v out=%s", err, strings.TrimSpace(string(out)))
	if err != nil {
		return 4
	}
	return 0
}

func main() {
	appDir, err := executableDir()
	if err != nil {
		os.Exit(4)
	}
	if v := argValue("--app-dir"); v != "" {
		appDir = filepath.Clean(v)
	}
	data := dataDir()

	if hasArg("--version") {
		fmt.Println(launcherVersion)
		return
	}
	if hasArg("--self-test") {
		payload := map[string]any{
			"version":   launcherVersion,
			"appDir":    appDir,
			"dataDir":   data,
			"node":      bundledNode(appDir),
			"cli":       cliScript(appDir),
			"supervise": true,
			"companion": true,
		}
		raw, _ := json.Marshal(payload)
		fmt.Println(string(raw))
		return
	}
	if hasArg("--stop-companion") {
		notifyCompanionStop(data)
		os.Exit(0)
	}
	if hasArg("--companion") {
		os.Exit(runCompanion(appDir, data))
	}
	if hasArg("--stop-lifecycle") {
		// 容错：--app-dir 参数缺失或路径异常时回退到启动器自身所在目录
		if _, e1 := os.Stat(bundledNode(appDir)); e1 != nil {
			if d, err := executableDir(); err == nil {
				appDir = d
			}
		}
		os.Exit(runStop(appDir, data))
	}

	handle, already := acquireMutex(appDir)
	if already {
		os.Exit(0)
	}
	if handle != 0 {
		defer syscall.CloseHandle(handle)
	}
	code := runStart(appDir, data)
	for {
		if code == exitClientRunning {
			choice := messageBox("豆Flow",
				"豆包已在运行，但豆Flow 无法自动关闭它并开启调试端口。\n\n通常是因为豆包以管理员身份运行，或正忙无法退出。\n请先从托盘/菜单手动完全退出豆包，然后点击「重试」。",
				mbRetryCancel|mbIconWarning)
			if choice != idRetry {
				os.Exit(0)
			}
			code = runStart(appDir, data)
			continue
		}
		if code == exitPortNotReady {
			messageBox("豆Flow",
				"豆包已启动，但调试端口未能开启。\n\n当前豆包版本可能不支持调试端口。请在豆包完全退出后重试；若仍失败，查看日志：\n"+filepath.Join(data, "logs", "launcher.log"),
				mbOK|mbIconWarning)
			os.Exit(0)
		}
		break
	}
	if code == 0 {
		_ = os.Remove(companionPausePath(data))
		spawnCompanionDetached(appDir, data)
		code = runSupervise(appDir, data)
	}
	os.Exit(code)
}
