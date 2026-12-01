// cmd\desktop\main.go
package main

import (
	"embed"
	"log/slog"
	"os"
	"slices"
	"strings"
	"time"

	guiupdater "github.com/sinspired/subs-free/updater"
	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
	"github.com/wailsapp/wails/v3/pkg/services/notifications"
	"github.com/wailsapp/wails/v3/pkg/updater"
)

//go:embed all:frontend/dist
var assets embed.FS

// singleInstanceKey 单实例 IPC 通道加密密钥，保证同一应用不同版本之间的实例可互相通信
var singleInstanceKey = [32]byte{
	0x73, 0x75, 0x62, 0x73, 0x2d, 0x63, 0x68, 0x65,
	0x63, 0x6b, 0x2d, 0x70, 0x72, 0x6f, 0x2d, 0x67,
	0x75, 0x69, 0x2d, 0x73, 0x69, 0x6e, 0x67, 0x6c,
	0x65, 0x2d, 0x69, 0x6e, 0x73, 0x74, 0x61, 0x6e,
}

func main() {
	notifier := notifications.New()
	InitNotifier(notifier)

	// 轻量级初始化（Wails 就绪前）
	coreApp, guiApp := setupApp()
	globalGuiApp = guiApp

	wailsApp := application.New(application.Options{
		Name:        "Subs Free",
		Description: "订阅检测控制面板",
		Services: []application.Service{
			application.NewService(guiApp),
			application.NewService(notifier),
			application.NewService(&Notifier{}),
		},
		Assets: application.AssetOptions{
			Handler: newCombinedAssetHandler(guiApp.GetConfigPath, guiApp.GetListenPort),
		},
		Mac: application.MacOptions{
			ApplicationShouldTerminateAfterLastWindowClosed: false,
		},
		Windows: application.WindowsOptions{
			// 关键配置：允许销毁所有窗口（例如收进托盘时销毁登录窗）而不退出应用
			DisableQuitOnLastWindowClosed: true,
			UseVisualHosting:              true,
		},

		// 第二次启动时：唤醒第一实例
		SingleInstance: &application.SingleInstanceOptions{
			UniqueID:      "com.sinspired.subs_free",
			EncryptionKey: singleInstanceKey,
			OnSecondInstanceLaunch: func(data application.SecondInstanceData) {
				slog.Debug("收到第二实例唤醒", "args", data.Args)
				if slices.Contains(data.Args, "--hidden") {
					return
				}
				guiApp.showActiveWindow()
			},
		},
	})

	// Wails Updater：检查 GitHub Release 更新
	currentVer := strings.TrimPrefix(GuiVersion, "v")
	if currentVer == "" || currentVer == "dev" {
		currentVer = "0.0.0"
	}

	ghProvider := newDynamicGitHubProvider("sinspired/subs-free")
	if err := wailsApp.Updater.Init(updater.Config{
		CurrentVersion: currentVer,
		Providers:      []updater.Provider{ghProvider},
		CheckInterval:  6 * time.Hour,
		Window:         updater.WindowNone, // 不弹窗
	}); err != nil {
		slog.Warn("Updater: Init 失败", "error", err)
	} else {
		slog.Debug("Updater: 已初始化", "currentVersion", currentVer)
	}

	guiApp.updaterApp = wailsApp
	guiApp.autostart = wailsApp.Autostart

	// 解析 --hidden 启动参数（由 Wails AutostartOptions.Arguments 注入）
	startHidden := slices.Contains(os.Args[1:], "--hidden")

	// 仅在「静默自启 且 无端口冲突」时隐藏启动；端口冲突时必须显示主界面处理
	if startHidden && !guiApp.pendingInit {
		windowVisible.Store(false)
		slog.Info("已静默启动到系统托盘", "arg", "--hidden")
	} else {
		guiApp.createMainWindow()
		if startHidden {
			slog.Warn("端口冲突，已跳过静默并显示主界面", "arg", "--hidden")
		}
	}

	// 退出生命周期清理
	wailsApp.OnShutdown(func() {
		slog.Info("Subs Free 正在退出，执行清理工作…")
		if guiApp.IsBackendReady() {
			if err := guiApp.backend.Shutdown(); err != nil {
				slog.Error("关闭应用失败", "error", err)
			}
		}
		slog.Info("Subs Free 已退出")
		sendOSNotification("Subs Free", "应用已关闭")
	})

	onQuit := func() {
		guiApp.quitting.Store(true)
		wailsApp.Quit()
	}
	startSysTray(wailsApp, guiApp, coreApp, onQuit)

	// Wails 就绪后才启动后端
	wailsApp.Event.OnApplicationEvent(events.Common.ApplicationStarted, func(_ *application.ApplicationEvent) {
		InitNotificationHandlers(guiApp)

		appInitOK := startBackend(coreApp)
		slog.Debug("Wails 就绪，后端初始化完成", "appReady", appInitOK)

		if startHidden && guiApp.pendingInit {
			sendPortConflictNotification()
		}

		go guiupdater.CheckUpdateStatus(wailsApp)
	})

	if err := wailsApp.Run(); err != nil {
		slog.Error("Wails 运行失败", "error", err)
		os.Exit(1)
	}
}
