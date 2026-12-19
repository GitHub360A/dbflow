//go:build windows

// 豆包Daddy 绿色版原生入口（Windows GUI，无控制台窗口）。
//
// 与 WorkDaddy 便携版一致：双击 Start-DoubaoDaddy.cmd（或本 exe）即可，
// 由内置 Node 运行时（scripts/runtime/node/node.exe）在后台拉起守护进程，
// 本进程只负责：单实例锁 → 启动/复用守护进程 → 探测本地 API 健康 → 失败时弹窗；不驻留。
//
// 支持：
//   DoubaoDaddyLauncher.exe                          启动（默认）
//   DoubaoDaddyLauncher.exe --stop-lifecycle --app-dir <dir>  停止当前包对应的守护进程
//   DoubaoDaddyLauncher.exe --version                输出版本号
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
	launcherVersion = "1.7.3"

	createNoWindow       = 0x08000000
	createNewProcessGrp  = 0x00000200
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
	if v := strings.TrimSpace(os.Getenv("DOUBAO_DADDY_HOME")); v != "" {
		return v
	}
	if appData := strings.TrimSpace(os.Getenv("APPDATA")); appData != "" {
		return filepath.Join(appData, "DoubaoDaddy")
	}
	home, _ := os.UserHomeDir()
	return filepath.Join(home, "AppData", "Roaming", "DoubaoDaddy")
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
	return h.App == "doubao-daddy"
}

// daemonRunning 依次探测 daemon.json 里记录的 API 端口与默认端口段。
func daemonRunning(data string) bool {
	ports := []int{}
	if info := readDaemonInfo(data); info != nil {
		ports = append(ports, info.APIPort)
	}
	base := 47832
	if v, err := strconv.Atoi(strings.TrimSpace(os.Getenv("DOUBAO_DADDY_API_PORT"))); err == nil && v > 0 {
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

func acquireMutex(appDir string) (syscall.Handle, bool) {
	h := fnv.New32a()
	_, _ = h.Write([]byte(strings.ToLower(appDir)))
	name := fmt.Sprintf("Local\\DoubaoDaddyLauncher-%08x", h.Sum32())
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

func bundledNode(appDir string) string {
	return filepath.Join(appDir, "scripts", "runtime", "node", "node.exe")
}

func cliScript(appDir string) string {
	return filepath.Join(appDir, "scripts", "bin", "doubao-daddy.js")
}

func startupFailureText(data string, reason string) string {
	tail := tailFile(filepath.Join(data, "logs", "launcher.log"), 1400)
	if tail == "" {
		tail = "（没有更多日志）"
	}
	return "豆包Daddy 启动失败：" + reason +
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
		messageBox("豆包Daddy", "安装文件不完整：找不到内置 Node 运行时（scripts\\runtime\\node\\node.exe）。请重新解压完整压缩包。", mbOK|mbIconError)
		return 4
	}
	if _, err := os.Stat(script); err != nil {
		messageBox("豆包Daddy", "安装文件不完整：找不到 scripts\\bin\\doubao-daddy.js。请重新解压完整压缩包。", mbOK|mbIconError)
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
		messageBox("豆包Daddy", "无法写入日志："+logPath+"\n"+err.Error(), mbOK|mbIconError)
		return 4
	}
	defer logFile.Close()

	logLine(data, "launch appDir=%s dataDir=%s", appDir, data)
	_, _ = logFile.WriteString("\r\n===== " + time.Now().Format("2006-01-02 15:04:05") + " 豆包Daddy 启动 =====\r\n")

	env := append(os.Environ(),
		"DOUBAO_DADDY_HOME="+data,
		"DOUBAO_DADDY_LAUNCHER=1",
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
		messageBox("豆包Daddy", "无法启动内置 Node：\n"+err.Error(), mbOK|mbIconError)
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
			messageBox("豆包Daddy", startupFailureText(data, reason), mbOK|mbIconError)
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
	messageBox("豆包Daddy", startupFailureText(data, "等待本地服务就绪超时（"+strconv.Itoa(startupTimeoutSecond)+" 秒）"), mbOK|mbIconError)
	return 4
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
	ctx, cancel := context.WithTimeout(context.Background(), time.Duration(stopTimeoutSecond)*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, node, script, "stop")
	cmd.Dir = filepath.Join(appDir, "scripts")
	cmd.Env = append(os.Environ(), "DOUBAO_DADDY_HOME="+data)
	cmd.SysProcAttr = &syscall.SysProcAttr{
		HideWindow:    true,
		CreationFlags: createNoWindow,
	}
	out, err := cmd.CombinedOutput()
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
			"version":  launcherVersion,
			"appDir":   appDir,
			"dataDir":  data,
			"node":     bundledNode(appDir),
			"cli":      cliScript(appDir),
		}
		raw, _ := json.Marshal(payload)
		fmt.Println(string(raw))
		return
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
			choice := messageBox("豆包Daddy",
				"豆包已在运行，但豆包Daddy 无法自动关闭它并开启调试端口。\n\n通常是因为豆包以管理员身份运行，或正忙无法退出。\n请先从托盘/菜单手动完全退出豆包，然后点击「重试」。",
				mbRetryCancel|mbIconWarning)
			if choice != idRetry {
				os.Exit(0)
			}
			code = runStart(appDir, data)
			continue
		}
		if code == exitPortNotReady {
			messageBox("豆包Daddy",
				"豆包已启动，但调试端口未能开启。\n\n当前豆包版本可能不支持调试端口。请在豆包完全退出后重试；若仍失败，查看日志：\n"+filepath.Join(data, "logs", "launcher.log"),
				mbOK|mbIconWarning)
			os.Exit(0)
		}
		break
	}
	os.Exit(code)
}
