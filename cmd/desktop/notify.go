// Package main: notify.go
package main

import (
	"fmt"
	"log/slog"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"

	"github.com/sinspired/subs-check-pro/v3/utils"
	"github.com/wailsapp/wails/v3/pkg/services/notifications"
)

// ── 通知分类 ID 与交互按钮 ID ────────────────────────────────────────────────
const (
	notifyCatUpdateAvailable = "subs-free-update-available"
	notifyCatUpdateReady     = "subs-free-update-ready"
	notifyCatCheckResult     = "subs-free-check-result"
	notifyCatCheckRunning    = "subs-free-check-running"
	notifyCatSubStoreUpdate  = "subs-free-substore-update"
	notifyCatTrayState       = "subs-free-tray-state"
	notifyCatPortConflict    = "subs-free-port-conflict"

	actionUpdateOpen    = "UPDATE_OPEN"
	actionUpdateSkip    = "UPDATE_SKIP"
	actionUpdateRestart = "UPDATE_RESTART"
	actionOpenAnalysis  = "OPEN_ANALYSIS"
	actionOpenSubLinks  = "OPEN_SUB_LINKS"
	actionOpenLogs      = "OPEN_LOGS"
	actionStopCheck     = "STOP_CHECK"
	actionOpenSubStore  = "OPEN_SUBSTORE"
	actionShowWindow    = "SHOW_WINDOW"
	actionDismiss       = "DISMISS"
)

// ── ThreadID 分组标识（macOS / Linux）──────────────────────────────────────────
const (
	threadUpdate    = "subs-free-update"
	threadCheck     = "subs-free-check"
	threadTray      = "subs-free-tray"
	threadLifecycle = "subs-free-lifecycle"
	threadSettings  = "subs-free-settings"
	threadAlert     = "subs-free-alert"
	threadResources = "subs-free-resources"
)

type Notifier struct{}

// CustomNotificationRequest 供前端或内部构造自定义通知使用。
type CustomNotificationRequest struct {
	ID                string         `json:"id,omitempty"`
	Title             string         `json:"title"`
	Subtitle          string         `json:"subtitle,omitempty"`
	Body              string         `json:"body,omitempty"`
	CategoryID        string         `json:"categoryId,omitempty"`
	ThreadID          string         `json:"threadId,omitempty"`
	Silent            bool           `json:"silent,omitempty"`
	SoundName         string         `json:"soundName,omitempty"`
	InterruptionLevel string         `json:"interruptionLevel,omitempty"`
	DelaySeconds      int            `json:"delaySeconds,omitempty"`
	Data              map[string]any `json:"data,omitempty"`
}

var (
	appNotifier *notifications.NotificationService
	notifyOnce  sync.Once

	notifyHandlersOnce  sync.Once
	notifyHandlersReady atomic.Bool
	notifyAuthMu        sync.Mutex
	notifyAuthorized    bool
	notifyAuthChecked   bool

	notifySeq atomic.Uint64
)

// SendOSNotification 供前端调用的标准系统通知（静音、可点击聚焦窗口）。
func (n *Notifier) SendOSNotification(title, message string) {
	sendCustomNotification(notifications.NotificationOptions{
		Title:    title,
		Body:     message,
		ThreadID: threadSettings,
		Sound:    &notifications.NotificationSound{Silent: true},
	})
}

// SendCustomNotification 供前端按需发送自定义高级通知。
func (n *Notifier) SendCustomNotification(req CustomNotificationRequest) {
	opts := notifications.NotificationOptions{
		ID:                req.ID,
		Title:             req.Title,
		Subtitle:          req.Subtitle,
		Body:              req.Body,
		CategoryID:        req.CategoryID,
		ThreadID:          req.ThreadID,
		Data:              req.Data,
		InterruptionLevel: req.InterruptionLevel,
	}
	if req.Silent || req.SoundName != "" {
		opts.Sound = &notifications.NotificationSound{
			Silent: req.Silent,
			Name:   req.SoundName,
		}
	}
	if req.DelaySeconds > 0 {
		opts.Schedule = &notifications.NotificationSchedule{
			DelaySeconds: req.DelaySeconds,
		}
	}
	sendCustomNotification(opts)
}

// InitNotifier 在 main.go 中初始化一次。
func InitNotifier(n *notifications.NotificationService) {
	notifyOnce.Do(func() {
		appNotifier = n
	})
}

// InitNotificationHandlers 必须在 ApplicationStarted（服务 ServiceStartup 完成）后调用，
// 负责注册交互式通知分类与统一响应路由。
func InitNotificationHandlers(guiApp *GuiApp) {
	if appNotifier == nil {
		return
	}
	notifyHandlersOnce.Do(func() {
		categories := []notifications.NotificationCategory{
			{
				ID: notifyCatUpdateAvailable,
				Actions: []notifications.NotificationAction{
					{ID: actionUpdateOpen, Title: "打开更新"},
					{ID: actionUpdateSkip, Title: "跳过此版本"},
					{ID: actionDismiss, Title: "取消"},
				},
			},
			{
				ID: notifyCatUpdateReady,
				Actions: []notifications.NotificationAction{
					{ID: actionUpdateRestart, Title: "立即重启"},
					{ID: actionDismiss, Title: "稍后"},
				},
			},
			{
				ID: notifyCatCheckResult,
				Actions: []notifications.NotificationAction{
					{ID: actionOpenAnalysis, Title: "查看报告"},
					{ID: actionOpenSubLinks, Title: "订阅链接"},
					{ID: actionDismiss, Title: "关闭"},
				},
			},
			{
				ID: notifyCatCheckRunning,
				Actions: []notifications.NotificationAction{
					{ID: actionOpenLogs, Title: "实时日志"},
					{ID: actionStopCheck, Title: "停止检测", Destructive: true},
				},
			},
			{
				ID: notifyCatSubStoreUpdate,
				Actions: []notifications.NotificationAction{
					{ID: actionOpenSubStore, Title: "打开 Sub-Store"},
					{ID: actionDismiss, Title: "取消"},
				},
			},
			{
				ID: notifyCatTrayState,
				Actions: []notifications.NotificationAction{
					{ID: actionShowWindow, Title: "恢复窗口"},
				},
			},
			{
				ID: notifyCatPortConflict,
				Actions: []notifications.NotificationAction{
					{ID: actionShowWindow, Title: "立即处理"},
				},
			},
		}

		for _, cat := range categories {
			if err := appNotifier.RegisterNotificationCategory(cat); err != nil {
				slog.Warn("注册通知分类失败", "category", cat.ID, "error", err)
			}
		}

		appNotifier.OnNotificationResponse(func(result notifications.NotificationResult) {
			if result.Error != nil {
				slog.Warn("处理通知响应失败", "error", result.Error)
				return
			}
			handleNotificationResponse(guiApp, result.Response)
		})

		notifyHandlersReady.Store(true)

		// 提前检查/请求一次授权，避免首次弹窗时再阻塞
		go ensureNotificationAuthorized()
	})
}

func handleNotificationResponse(guiApp *GuiApp, resp notifications.NotificationResponse) {
	slog.Debug("收到系统通知交互",
		"id", resp.ID,
		"category", resp.CategoryID,
		"action", resp.ActionIdentifier,
	)

	if guiApp == nil {
		return
	}

	switch resp.ActionIdentifier {
	case actionDismiss:
		dismissDeliveredNotification(resp.ID)

	case actionUpdateOpen:
		guiApp.OpenUpdateWindowFromNotification()

	case actionUpdateSkip:
		ver, _ := resp.UserInfo["version"].(string)
		guiApp.SkipUpdateFromNotification(ver)
		dismissDeliveredNotification(resp.ID)

	case actionUpdateRestart:
		guiApp.RestartForUpdateFromNotification()

	case actionOpenAnalysis:
		guiApp.OpenAnalysisWindow()

	case actionOpenSubLinks:
		guiApp.OpenSubLinksWindow()

	case actionOpenLogs:
		guiApp.OpenLogsWindow()

	case actionStopCheck:
		go func() {
			if err := callBackendForceClose(); err != nil {
				slog.Warn("从通知停止检测失败", "error", err)
			} else {
				sendInfoNotification("Subs Free", "已发送停止检测信号\n正在等待结果收集完成", threadCheck, true)
			}
		}()

	case actionOpenSubStore:
		guiApp.OpenSubStoreWindow()

	case actionShowWindow:
		guiApp.showActiveWindow()

	case notifications.DefaultActionIdentifier, "":
		// 用户直接点击了通知横幅本身，按分类或 Data 执行默认跳转
		cat := resp.CategoryID
		if cat == "" && resp.UserInfo != nil {
			cat, _ = resp.UserInfo["category"].(string)
		}
		switch cat {
		case notifyCatUpdateAvailable, notifyCatUpdateReady:
			guiApp.OpenUpdateWindowFromNotification()
		case notifyCatCheckRunning:
			guiApp.OpenLogsWindow()
		case notifyCatSubStoreUpdate:
			guiApp.OpenSubStoreWindow()
		case notifyCatCheckResult:
			guiApp.OpenAnalysisWindow()
		default:
			guiApp.showActiveWindow()
		}
	}
}

func dismissDeliveredNotification(id string) {
	if appNotifier == nil || id == "" {
		return
	}
	_ = appNotifier.RemoveDeliveredNotification(id)
	_ = appNotifier.RemoveNotification(id)
}

func ensureNotificationAuthorized() bool {
	if appNotifier == nil {
		return false
	}

	notifyAuthMu.Lock()
	defer notifyAuthMu.Unlock()

	if notifyAuthChecked && notifyAuthorized {
		return true
	}

	authorized, err := appNotifier.CheckNotificationAuthorization()
	if err != nil {
		slog.Debug("检查通知授权失败", "error", err)
		return false
	}
	if !authorized {
		authorized, err = appNotifier.RequestNotificationAuthorization()
		if err != nil {
			slog.Debug("请求通知授权失败", "error", err)
			return false
		}
	}
	notifyAuthorized = authorized
	notifyAuthChecked = true
	if !authorized {
		slog.Debug("通知授权未通过")
	}
	return authorized
}

func cleanNotificationBody(body string) string {
	return strings.TrimSpace(strings.ReplaceAll(body, "  \n", "\n"))
}

// sendCustomNotification 统一发送入口（异步，失败自动降级并记录 Warn 日志）。
func sendCustomNotification(opts notifications.NotificationOptions) {
	if appNotifier == nil {
		slog.Debug("通知服务未初始化")
		return
	}

	if opts.ID == "" {
		opts.ID = fmt.Sprintf("subs-free-%d", notifySeq.Add(1))
	}
	if strings.TrimSpace(opts.Title) == "" {
		opts.Title = "Subs Free"
	}
	opts.Body = cleanNotificationBody(opts.Body)
	if opts.Data == nil {
		opts.Data = map[string]any{"category": opts.CategoryID}
	}

	// Windows Toast 对部分跨平台扩展字段敏感，裁剪以保证 Toast XML 合法与正文正常显示：
	// - Subtitle：Windows 不支持
	// - ThreadID：在 Windows 上会生成 <header>，部分环境/版本可能导致整条 Toast 退化为空卡片
	// - InterruptionLevel：在 Windows 上映射为 <toast scenario="...">，如 urgent 在 Win10/部分环境会被拒收
	if runtime.GOOS == "windows" {
		opts.Subtitle = ""
		opts.ThreadID = ""
		opts.InterruptionLevel = ""
	}

	go func() {
		if !ensureNotificationAuthorized() {
			return
		}

		if opts.CategoryID != "" && notifyHandlersReady.Load() {
			if err := appNotifier.SendNotificationWithActions(opts); err == nil {
				return
			} else {
				slog.Warn("发送交互式通知失败，降级为普通通知",
					"id", opts.ID,
					"category", opts.CategoryID,
					"error", err,
				)
			}
			opts.CategoryID = ""
		}

		if err := appNotifier.SendNotification(opts); err != nil {
			slog.Warn("系统通知发送失败", "id", opts.ID, "title", opts.Title, "error", err)
		}
	}()
}

// sendOSNotification 保持向后兼容的快捷发送函数。
func sendOSNotification(title, message string) {
	sendCustomNotification(notifications.NotificationOptions{
		Title:    title,
		Body:     message,
		ThreadID: threadLifecycle,
	})
}

// ── 语义化高级通知封装 ────────────────────────────────────────────────────────

func sendInfoNotification(title, body, threadID string, silent bool) {
	var sound *notifications.NotificationSound
	if silent {
		sound = &notifications.NotificationSound{Silent: true}
	}
	sendCustomNotification(notifications.NotificationOptions{
		Title:    title,
		Body:     body,
		ThreadID: threadID,
		Sound:    sound,
	})
}

func sendUpdateAvailableNotification(version string) {
	subtitle := ""
	body := "发现新版本，点击可查看更新详情并安装"
	if version != "" {
		v := strings.TrimPrefix(version, "v")
		subtitle = "版本 v" + v
		body = fmt.Sprintf("发现新版本 v%s，点击即可打开更新窗口", v)
	}
	sendCustomNotification(notifications.NotificationOptions{
		ID:                "subs-free-update-available",
		Title:             "Subs Free 有可用更新",
		Subtitle:          subtitle,
		Body:              body,
		CategoryID:        notifyCatUpdateAvailable,
		ThreadID:          threadUpdate,
		InterruptionLevel: notifications.InterruptionLevelTimeSensitive,
		Data: map[string]any{
			"category": notifyCatUpdateAvailable,
			"version":  strings.TrimPrefix(version, "v"),
		},
	})
}

func sendUpdateReadyNotification(version string) {
	body := "新版本已下载完成，重启应用即可完成更新"
	if version != "" {
		v := strings.TrimPrefix(version, "v")
		body = fmt.Sprintf("v%s 已下载就绪，点击「立即重启」完成更新", v)
	}
	sendCustomNotification(notifications.NotificationOptions{
		ID:                "subs-free-update-ready",
		Title:             "Subs Free 更新就绪",
		Body:              body,
		CategoryID:        notifyCatUpdateReady,
		ThreadID:          threadUpdate,
		InterruptionLevel: notifications.InterruptionLevelTimeSensitive,
		Data: map[string]any{
			"category": notifyCatUpdateReady,
			"version":  strings.TrimPrefix(version, "v"),
		},
	})
}

func sendCheckStartedNotification() {
	sendCustomNotification(notifications.NotificationOptions{
		ID:         "subs-free-check-running",
		Title:      "Subs Free 检测已启动",
		Body:       "正在检测订阅节点，可通过按钮查看实时日志或停止任务",
		CategoryID: notifyCatCheckRunning,
		ThreadID:   threadCheck,
		Sound:      &notifications.NotificationSound{Silent: true},
	})
}

func sendTrayStateNotification(title, body string) {
	sendCustomNotification(notifications.NotificationOptions{
		ID:         "subs-free-tray-state",
		Title:      title,
		Body:       body,
		CategoryID: notifyCatTrayState,
		ThreadID:   threadTray,
		Sound:      &notifications.NotificationSound{Silent: true},
	})
}

func sendPortConflictNotification() {
	sendCustomNotification(notifications.NotificationOptions{
		ID:                "subs-free-port-conflict",
		Title:             "Subs Free 端口冲突",
		Body:              "检测到端口被占用，已打开端口设置界面，请处理后启动服务",
		CategoryID:        notifyCatPortConflict,
		ThreadID:          threadAlert,
		InterruptionLevel: notifications.InterruptionLevelTimeSensitive,
	})
}

// dispatchCoreOSNotification 接收后端 utils 发来的通知事件并映射为交互式桌面通知。
func dispatchCoreOSNotification(kind utils.NotifyKind, title, body, link string) {
	switch kind {
	case utils.NotifyNodeStatus:
		sendCustomNotification(notifications.NotificationOptions{
			Title:      title,
			Body:       body,
			CategoryID: notifyCatCheckResult,
			ThreadID:   threadCheck,
			Data:       map[string]any{"category": notifyCatCheckResult},
		})
	case utils.NotifySubStoreAssetsUpdate:
		sendCustomNotification(notifications.NotificationOptions{
			Title:      title,
			Body:       body,
			CategoryID: notifyCatSubStoreUpdate,
			ThreadID:   threadResources,
			Sound:      &notifications.NotificationSound{Silent: true},
			Data:       map[string]any{"category": notifyCatSubStoreUpdate},
		})
	case utils.NotifyGeoDBUpdate:
		sendCustomNotification(notifications.NotificationOptions{
			Title:    title,
			Body:     body,
			ThreadID: threadResources,
			Sound:    &notifications.NotificationSound{Silent: true},
		})
	default:
		sendCustomNotification(notifications.NotificationOptions{
			Title:    title,
			Body:     body,
			ThreadID: threadLifecycle,
			Data:     map[string]any{"link": link},
		})
	}
}