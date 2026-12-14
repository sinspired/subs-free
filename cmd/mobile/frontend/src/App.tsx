// cmd\mobile\frontend\src\App.tsx
import { Fragment } from "preact";
import { useState, useEffect, useRef, useCallback, useMemo } from "preact/hooks";
import { GuiApp } from "../bindings/github.com/sinspired/subs-free/cmd/mobile";
import { md2html } from "./utils/markdown";
import { getThemeTitle, normalizeThemePreference, resolveTheme, ThemeIcon } from "./components/ThemeIcon";
import type { ThemePreference } from "./components/ThemeIcon";

// --- ES2019 Polyfills ---
if (!(String.prototype as any).at) {
  (String.prototype as any).at = function (n: number) {
    n = Math.trunc(n) || 0;
    if (n < 0) n += this.length;
    if (n < 0 || n >= this.length) return undefined;
    return String(this)[n];
  };
}
if (!(Array.prototype as any).at) {
  (Array.prototype as any).at = function (n: number) {
    n = Math.trunc(n) || 0;
    if (n < 0) n += this.length;
    if (n < 0 || n >= this.length) return undefined;
    return this[n];
  };
}

// --- Types ---
interface AppInfo {
  apiKey: string;
  listenPort: string;
  subStorePort: string;
  subStorePath: string;
  singBoxExtraVer: string;
  singBoxLatestVer: string;
  keyIsRandom: boolean;
  isFirstRun: boolean;
  configPath: string;
  pendingInit: boolean;
  initErr: string;
  guiVersion: string;
  coreVersion: string;
}

interface CheckState {
  isChecking: boolean;
  stepName: string;
  available: number;
  progress: number;
  proxyCount: number;
  lastResult: string;
  nextCheckTime?: string;
  nextCheckUnix?: number;
  scheduleMode?: string;
}

interface LastStats {
  time: string;
  duration: string;
  total: string;
  available: string;
  traffic: string;
}

// 更新信息接口
interface UpdateInfo {
  hasUpdate: boolean;
  latestVersion: string;
  currentVersion: string;
  releaseNotes: string;
  downloadURL: string;
  apkNormalUrl?: string;
  apkLiteUrl?: string;
  apkNormalSize?: string;
  apkLiteSize?: string;
  error: string;
  publishDate: string;
  platform: string;
  arch: string;
  filetype: string;
  assetSize: string;
}

export function App() {
  const [themePreference, setThemePreference] = useState<ThemePreference>(() => {
    try { return normalizeThemePreference(localStorage.getItem("scp-theme")); } catch (e) { return "auto"; }
  });
  const themePreferenceRef = useRef<ThemePreference>(themePreference);
  const [theme, setTheme] = useState<"light" | "dark">(() => resolveTheme(themePreference));
  const statusBarReadyRef = useRef(false);

  // 从缓存读取最后一次的有效状态，防止热切回出现内容闪缩
  const [info, setInfo] = useState<AppInfo | null>(() => {
    try {
      const cached = sessionStorage.getItem("scp_info_cache") || localStorage.getItem("scp_info_cache");
      return cached ? JSON.parse(cached) : null;
    } catch {
      return null;
    }
  });

  const [loading, setLoading] = useState(() => {
    try {
      if (sessionStorage.getItem("scp_info_cache")) return false;
      const lastActive = localStorage.getItem("scp_last_active");
      // 如果短时间内切后台再切回来，初步认定为热恢复，初始不显示 loading
      if (lastActive && Date.now() - parseInt(lastActive) < 5 * 60 * 1000) {
        return false;
      }
    } catch { }
    return true;
  });

  const [status, setStatus] = useState<CheckState | null>(null);
  const [lastStats, setLastStats] = useState<LastStats | null>(null);
  const [errMsg, setErrMsg] = useState("");
  const [keyShown, setKeyShown] = useState(false);
  const [actionInFlight, setActionInFlight] = useState(false);
  const [finalizing, setFinalizing] = useState(false);
  // 更新状态管理
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateModalVisible, setUpdateModalVisible] = useState(false);

  // Bottom Sheets 与 Toast
  const [sheetSub, setSheetSub] = useState(false);
  const [sheetPath, setSheetPath] = useState(false);
  const [sheetAbout, setSheetAbout] = useState(false);
  const [toast, setToast] = useState<{ msg: string; type: "info" | "success" | "error"; visible: boolean }>({ msg: "", type: "info", visible: false });

  // 返回键：退出 / 后台运行 选择弹窗
  const [exitDialogVisible, setExitDialogVisible] = useState(false);
  const exitDialogOpenRef = useRef(false);
  exitDialogOpenRef.current = exitDialogVisible;
  // 用户选择退出后置为 true：停止轮询，并且不再因为"切到后台"而重新拉起前台服务
  const exitingRef = useRef(false);

  // 记录当前显示成功对号反馈的按钮 ID
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Sub-Store 容器管理
  const [subStoreUrl, setSubStoreUrl] = useState<string | null>(null);
  const subStoreOpenRef = useRef(false);
  subStoreOpenRef.current = !!subStoreUrl;

  const pathRef = useRef<HTMLSpanElement>(null);
  const initTimerRef = useRef<number>();

  const isCheckingRef = useRef(false);
  // 保持实时同步
  isCheckingRef.current = status?.isChecking || false;

  // 通用震动反馈函数
  const triggerHaptic = useCallback((type: "selection" | "impact" | "notification" = "selection") => {
    try {
      if (typeof (GuiApp as any).HapticFeedback === "function") {
        (GuiApp as any).HapticFeedback(type);
      }
    } catch (e) {
      // 忽略因底层未加载完引起的报错
    }
  }, []);

  // Bottom Sheet 拖拽滑下关闭 Hook
  const bindDrag = useCallback((closeFn: () => void) => ({
    onTouchStart: (e: any) => {
      const touch = e.touches[0];
      e.currentTarget.dataset.startY = String(touch.clientY);
      e.currentTarget.dataset.dragging = "true";
      e.currentTarget.style.transition = "none";
    },
    onTouchMove: (e: any) => {
      if (e.currentTarget.dataset.dragging === "true") {
        const touch = e.touches[0];
        const delta = touch.clientY - parseFloat(e.currentTarget.dataset.startY || "0");

        // 智能判定内部滚动区域：如果触摸在滚动列表内，且列表未置顶，则优先让列表滚动
        const target = e.target as HTMLElement | null;
        const scrollable = target?.closest?.('.sheet-list');
        if (scrollable && scrollable.scrollTop > 0 && delta > 0) {
          return;
        }

        if (delta > 0) {
          // 如果是在非滚动区域拖拽，或者列表已到顶部继续下拉，则拖动整个面板
          // 阻止默认行为以防部分浏览器触发整体页面的下拉刷新橡皮筋效果
          if (e.cancelable && !scrollable) e.preventDefault();
          e.currentTarget.style.transform = `translateY(${delta}px)`;
        }
      }
    },
    onTouchEnd: (e: any) => {
      e.currentTarget.dataset.dragging = "false";
      e.currentTarget.style.transition = "";
      const transformStr = e.currentTarget.style.transform || "";
      e.currentTarget.style.transform = "";
      const match = transformStr.match(/translateY\(([\d.]+)px\)/);
      if (match && parseFloat(match[1]) > 50) {
        closeFn();
      }
    }
  }), []);

  // 弹窗状态管理（支持 JSX 内容与自动倒计时）
  const [countdown, setCountdown] = useState(0);
  const [confirmDialog, setConfirmDialog] = useState<{
    visible: boolean; title: string; content: any; type: "warning" | "danger"; autoConfirm: boolean;
    onConfirm: () => void; onCancel: () => void;
  }>({ visible: false, title: "", content: "", type: "warning", autoConfirm: false, onConfirm: () => { }, onCancel: () => { } });

  // 弹窗倒计时处理 Hook
  useEffect(() => {
    let timer: number;
    if (confirmDialog.visible && confirmDialog.autoConfirm) {
      if (countdown > 0) {
        timer = window.setTimeout(() => setCountdown(c => c - 1), 1000);
      } else {
        // 倒计时结束，静默触发确认
        confirmDialog.onConfirm();
      }
    }
    return () => window.clearTimeout(timer);
  }, [confirmDialog.visible, confirmDialog.autoConfirm, countdown]);

  // 封装 Promise 风格自定义确认弹窗
  const requestConfirm = (title: string, content: any, type: "warning" | "danger" = "warning", autoConfirmSeconds: number = 0): Promise<boolean> => {
    triggerHaptic("notification");
    return new Promise((resolve) => {
      if (autoConfirmSeconds > 0) setCountdown(autoConfirmSeconds);
      setConfirmDialog({
        visible: true, title, content, type, autoConfirm: autoConfirmSeconds > 0,
        onConfirm: () => {
          setConfirmDialog(prev => ({ ...prev, visible: false }));
          setCountdown(0);
          triggerHaptic("impact");
          resolve(true);
        },
        onCancel: () => {
          setConfirmDialog(prev => ({ ...prev, visible: false }));
          setCountdown(0);
          triggerHaptic("selection");
          resolve(false);
        }
      });
    });
  };

  const applyThemePreference = (value: ThemePreference, persist: boolean) => {
    const preference = normalizeThemePreference(value);
    const effectiveTheme = resolveTheme(preference);
    themePreferenceRef.current = preference;
    setThemePreference(preference);
    setTheme(effectiveTheme);
    document.documentElement.setAttribute("data-theme", effectiveTheme);
    document.documentElement.setAttribute("data-theme-preference", preference);
    if (persist) {
      try { localStorage.setItem("scp-theme", preference); } catch (e) { }
    }
    if (statusBarReadyRef.current) {
      try { GuiApp.SetStatusBarAppearance(effectiveTheme === "dark"); } catch (e) { }
    }
  };

  // 初始化与主题和生命周期
  useEffect(() => {
    let initialPreference: ThemePreference = "auto";
    try { initialPreference = normalizeThemePreference(localStorage.getItem("scp-theme")); } catch (e) { }
    applyThemePreference(initialPreference, false);

    const themeMedia = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
    const handleSystemThemeChange = () => {
      if (themePreferenceRef.current === "auto") applyThemePreference("auto", false);
    };
    // addListener 在旧版 Android WebView 中也可用，Lite 构建不依赖较新的 addEventListener。
    if (themeMedia && typeof themeMedia.addListener === "function") {
      themeMedia.addListener(handleSystemThemeChange);
    }

    const syncThemeFromServer = async () => {
      try {
        const raw = await GuiApp.APIProxy("GET", "/admin/theme", "");
        const response = JSON.parse(raw) as { status: number; body: string };
        if (response.status >= 200 && response.status < 300) {
          const data = JSON.parse(response.body || "{}");
          if (data && typeof data.theme === "string") {
            applyThemePreference(normalizeThemePreference(data.theme), true);
          }
        }
      } catch (e) { }
    };

    let interval: number;

    // 安全延迟调用 Android JNI 接口与所有 IPC 请求，防止从后台冷重建 Activity 时由于 Context 未就绪导致底层闪退
    const mountTimeout = setTimeout(() => {
      statusBarReadyRef.current = true;
      try { GuiApp.SetStatusBarAppearance(resolveTheme(themePreferenceRef.current) === "dark"); } catch (e) { }
      try {
        if (!isCheckingRef.current && typeof (GuiApp as any).StopForegroundService === 'function') {
          (GuiApp as any).StopForegroundService();
        }
      } catch (e) { }

      initApp().then(() => syncThemeFromServer()).catch(() => { });
      interval = window.setInterval(pollStatus, 1000);
    }, 600);

    // 核心生命周期管理：根据前后台状态智能切换保活服务
    const handleVisibility = () => {
      // 正在退出：Activity 结束会触发 hidden，不能再重新拉起前台服务
      if (exitingRef.current) return;

      const isHidden = document.visibilityState === "hidden";

      if (isHidden) {
        // 切到后台
        if (isCheckingRef.current) {
          // 如果正在检测中，关闭屏幕常亮省电（服务依然会继续跑）
          try { GuiApp.SetKeepAwake(false); } catch (e) { }
        } else {
          // 如果没有在检测，挂起常规前台服务，保证外部环境能拉取订阅！
          try { (GuiApp as any).StartForegroundService("Subs Free 运行中", "正在后台提供订阅拉取等网络服务"); } catch (e) { }
        }
      } else {
        // 切前台：UI完全静默，底层延迟300ms发起请求，给WebView恢复时间防止IPC报错
        setTimeout(() => {
          pollStatus(true);
          if (isCheckingRef.current) {
            try { GuiApp.SetKeepAwake(true); } catch (e) { }
          } else {
            try { (GuiApp as any).StopForegroundService(); } catch (e) { }
          }
        }, 300);
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      clearTimeout(mountTimeout);
      clearInterval(interval);
      window.clearTimeout(initTimerRef.current);
      document.removeEventListener("visibilitychange", handleVisibility);
      if (themeMedia && typeof themeMedia.removeListener === "function") {
        themeMedia.removeListener(handleSystemThemeChange);
      }
    };
  }, []);

  // 拦截物理返回键 (绝对拦截退出，防止 Android 9 误杀 Activity)
  useEffect(() => {
    // 注入 root 状态
    window.history.pushState({ root: true }, "");

    const handlePopState = (e: PopStateEvent) => {
      // 1. 若订阅管理容器开着，返回键用于关闭容器
      if (subStoreOpenRef.current) {
        setSubStoreUrl(null);
        return;
      }

      // 2. 退到了真正的起点（强制拦截，拒绝销毁界面）
      if (!e.state) {
        window.history.pushState({ root: true }, "");
        if (exitDialogOpenRef.current) {
          // 退出弹窗已经打开时再按返回键 = 取消
          setExitDialogVisible(false);
        } else {
          triggerHaptic("notification");
          setExitDialogVisible(true);
        }
      }
    };

    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  //  返回键弹窗的两个动作
  // 原生能力若由壳工程注入了 window.AppControl 则优先使用（可选，不依赖）。
  const getAppControl = () => (window as any).AppControl as
    | { moveToBackground?: () => void; exitApp?: () => void }
    | undefined;

  // 后台运行：等价于按 Home 键。内核继续运行，切到后台时已有的 visibilitychange
  // 逻辑会自动接管前台服务保活。
  // 纯前端无法让应用回到桌面（WebView 没有对应 API）：壳工程若提供了 window.AppControl 就直接调用，
  // 否则只关闭弹窗并提示手动按 Home 键——应用此时本来就在正常运行，不会受任何影响。
  const handleRunInBackground = () => {
    setExitDialogVisible(false);
    triggerHaptic("selection");
    const ctl = getAppControl();
    if (ctl && typeof ctl.moveToBackground === "function") {
      // 应用此刻仍在前台，先拉起前台服务保活（Android 12+ 只允许在前台启动）。
      // 检测中时服务本来就在运行，不重复启动。
      if (!isCheckingRef.current) {
        try { (GuiApp as any).StartForegroundService("Subs Free 运行中", "正在后台提供订阅拉取等网络服务"); } catch (e) { }
      }
      try { ctl.moveToBackground(); return; } catch (e) { }
    }
    showToast("未检测到原生接口，请按 Home 键切到后台", "info");
  };

  // 退出应用：先关闭后端内核，再结束进程。
  //   1) Go 侧 ShutdownCore：停前台服务 → app.Shutdown()（取消 ctx、停 Sub-Store、关 HTTP）
  //   2) Java 侧 AppControl.exitApp()：finishAndRemoveTask + 结束进程（比 Go 直接 os.Exit 更干净）
  // 壳工程没有 AppControl 时，由 Go 侧 ExitApp 兜底（关内核后 os.Exit）。
  const handleExitApp = async () => {
    setExitDialogVisible(false);
    triggerHaptic("impact");
    exitingRef.current = true;
    showToast("正在关闭内核…", "info");

    const ctl = getAppControl();
    const hasNativeExit = !!ctl && typeof ctl.exitApp === "function";

    try {
      if (hasNativeExit && typeof (GuiApp as any).ShutdownCore === "function") {
        await (GuiApp as any).ShutdownCore();
      } else if (typeof (GuiApp as any).ExitApp === "function") {
        await (GuiApp as any).ExitApp(); // 进程结束，通常不会返回
        return;
      } else if (typeof (GuiApp as any).ShutdownCore === "function") {
        await (GuiApp as any).ShutdownCore();
      }
    } catch (e) { }

    if (hasNativeExit) {
      try { ctl!.exitApp!(); return; } catch (e) { }
    }
    exitingRef.current = false;
    showToast("退出接口不可用：请更新 MainActivity 或重新生成 bindings 后重新构建", "error");
  };

  // 封装打开外部浏览器
  const openExternalBrowser = (url: string) => {
    triggerHaptic("notification");
    try { (GuiApp as any).OpenInBrowser(url); } catch (e) { }
  };

  // 引入更新检查单例 Promise，杜绝时序竞态现象
  const updateCheckPromise = useRef<Promise<UpdateInfo> | null>(null);

  const fetchUpdateSafe = (): Promise<UpdateInfo> => {
    if (!updateCheckPromise.current) {
      updateCheckPromise.current = Promise.resolve((GuiApp as any).GetUpdateInfo()).finally(() => {
        // 请求结束后清理单例，允许下一次全新点击时重新发请求
        updateCheckPromise.current = null;
      });
    }
    return updateCheckPromise.current;
  };

  // 安卓静默更新检测
  useEffect(() => {
    let timer: number;
    const checkSilent = async () => {
      try {
        if (typeof (GuiApp as any).GetUpdateInfo === 'function') {
          const res = await fetchUpdateSafe();
          if (res && res.hasUpdate) {
            setUpdateInfo(res);
          }
        }
      } catch (e) { }
    };
    // 延迟 3 秒检查，不阻塞主流程
    timer = window.setTimeout(checkSilent, 3000);
    return () => clearTimeout(timer);
  }, []);

  //  手动触发更新检查
  const handleCheckUpdate = async () => {
    if (checkingUpdate) return;
    triggerHaptic("selection");

    // 如果静默检测已经发现了新版本，点击时直接展示弹窗，免去多余的网络请求
    if (updateInfo?.hasUpdate) {
      setUpdateModalVisible(true);
      setSheetAbout(false);
      return;
    }

    setCheckingUpdate(true);

    // 防止底层 API 请求和大量 Markdown 渲染阻塞微任务队列导致的 UI 假死
    await new Promise(r => setTimeout(r, 60));

    try {
      // 若此时后台的 checkSilent 正在执行，这里会自动复用它的请求等待其完成
      const res = await fetchUpdateSafe();
      if (res.error) {
        showToast(`检查失败: ${res.error}`, "error");
      } else if (res.hasUpdate) {
        setUpdateInfo(res);
        setUpdateModalVisible(true);
        setSheetAbout(false);
      } else {
        showToast("当前已经是最新版本", "success");
      }
    } catch (e) {
      showToast("检查更新异常", "error");
    } finally {
      setCheckingUpdate(false);
    }
  };

  // Sub-Store 容器管理 (拦截 Android 返回键)
  const handleOpenSubStore = () => {
    triggerHaptic("selection");
    setSubStoreUrl(buildSubStoreUrl().url);
    window.history.pushState({ subStoreOpen: true }, "");
  };

  useEffect(() => {
    const handlePopState = () => {
      // 当系统触发返回手势时，自动销毁 Sub-Store Iframe
      setSubStoreUrl(null);
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  // 主页版本号点击逻辑
  const handleVersionClick = () => {
    if (updateInfo?.hasUpdate) {
      setUpdateModalVisible(true);
    } else {
      openExternalBrowser("https://github.com/sinspired/subs-free");
    }
  };

  const toggleTheme = async () => {
    triggerHaptic("selection");
    const order: ThemePreference[] = ["auto", "light", "dark"];
    const currentIndex = order.indexOf(themePreferenceRef.current);
    const next = order[(currentIndex + 1) % order.length];
    applyThemePreference(next, true);
    try {
      await GuiApp.APIProxy("POST", "/admin/theme", JSON.stringify({ theme: next }));
    } catch (e) { }
  };

  const showToast = (msg: string, type: "info" | "success" | "error" = "info") => {
    setToast({ msg, type, visible: true });
    // 当出现 失败 弹窗时，自动触发 Notification 级别震动
    if (type === "error") {
      triggerHaptic("notification");
    }
    setTimeout(() => setToast(t => ({ ...t, visible: false })), 2000);
  };

  const initApp = async () => {
    try {
      const data = await GuiApp.GetAppInfo();
      if (data && data.apiKey) {
        localStorage.setItem("scp_api_key", data.apiKey);
        sessionStorage.setItem("scp_api_key", data.apiKey);
      }

      if (data.initErr) {
        // Go 后端明确告知初始化失败 (如端口占用)
        setErrMsg(data.initErr);
        setLoading(false);
        return;
      }

      // 后端代码中 pendingInit 表示内核未就绪，强制拦截并转入 loading
      if (data.pendingInit) {
        setLoading(true);
        window.clearTimeout(initTimerRef.current);
        initTimerRef.current = window.setTimeout(initApp, 500);
        return;
      }

      // 成功获取，清除可能残留的界面错误
      setErrMsg("");
      setInfo(data);
      try {
        const infoStr = JSON.stringify(data);
        sessionStorage.setItem("scp_info_cache", infoStr);
        localStorage.setItem("scp_info_cache", infoStr);
        localStorage.setItem("scp_last_active", Date.now().toString());
      } catch { }

      setLoading(false);
      fetchLastCheckStats();
    } catch (err) {
      // 桥接未加载完时静默重试，避免破坏 UI 导致白屏
      window.clearTimeout(initTimerRef.current);
      initTimerRef.current = window.setTimeout(initApp, 1000);
    }
  };

  const sfetch = async (path: string, options: RequestInit = {}, apiKey?: string) => {
    const key = apiKey || info?.apiKey;
    if (!key) return { ok: false, error: "AppInfo not loaded" };
    try {
      const res = await fetch(path, { ...options, headers: { ...options.headers, "X-API-Key": key } });
      const text = await res.text();
      let payload;
      try { payload = JSON.parse(text); } catch { payload = text; }
      return { ok: res.ok, payload };
    } catch (e) {
      return { ok: false, error: e };
    }
  };

  // 通过 Wails 原生绑定（进程内直调 gin 路由）发起请求，完全不经过 WebView 的
  // 网络拦截层，避免 app.go 中 APIProxy 注释所述的安卓端网络时序问题。
  // 用于冷启动阶段等对时序敏感、且不方便做重试兜底的场景（如加载上次检测统计）。
  const apiProxyFetch = async (method: string, path: string, body = "") => {
    try {
      const raw = await GuiApp.APIProxy(method, path, body);
      const res = JSON.parse(raw) as { status: number; body: string };
      let payload: any;
      try { payload = JSON.parse(res.body); } catch { payload = res.body; }
      return { ok: res.status < 300, payload };
    } catch (e) {
      return { ok: false, error: e };
    }
  };

  // 轮询内核检测状态
  const pollStatus = async (isVisibilityResume = false) => {
    // 正在退出：内核已（或即将）关闭，不再发任何 IPC
    if (exitingRef.current) return;
    try {
      const newStatus = await GuiApp.GetCheckState();

      // 探针生效：发现后端传回“内核未就绪”，说明应用经历了深度休眠/热重载，
      // 立马撤销缓存页，执行完整的内核唤醒重连逻辑。
      if (newStatus.stepName === "内核未就绪") {
        setLoading(true);
        initApp();
        return;
      }

      // 处于前台且正常轮询时更新活跃时间
      try { localStorage.setItem("scp_last_active", Date.now().toString()); } catch { }

      if (isVisibilityResume) {
        initApp(); // 若是切回前台事件，静默同步一次 AppInfo 防旧配置
      }

      setStatus(prev => {
        const isHidden = document.visibilityState === "hidden";

        if (!prev?.isChecking && newStatus.isChecking) {
          // 检测开始
          try {
            if (!isHidden) GuiApp.SetKeepAwake(true);
            GuiApp.StartForegroundService("Subs Free 运行中", "正在检测节点，请勿关闭应用");
          } catch (e) { }
        }

        if (prev?.isChecking && !newStatus.isChecking) {
          // 检测结束
          try {
            GuiApp.SetKeepAwake(false); // 结束时一定关掉常亮

            if (isHidden) {
              // ⚠️ 如果是在后台检测结束的，降级为普通供网通知，避免断网！
              GuiApp.StartForegroundService("Subs Free 运行中", "正在后台提供订阅拉取等网络服务");
            } else {
              // 在前台则清理通知
              GuiApp.StopForegroundService();
            }
          } catch (e) { }

          showToast("检测任务已完成", "success");
          setFinalizing(true);
          fetchLastCheckStats().finally(() => setFinalizing(false));
          triggerHaptic("notification")
        }
        return newStatus;
      });
    } catch (e) {
      // IPC 通信异常静默处理
    }
  };

  const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

  const fetchLastCheckStats = async (retries = 3) => {
    for (let attempt = 0; attempt <= retries; attempt++) {
      const data = await apiProxyFetch("GET", "/api/analysis-report");
      if (data.ok && data.payload?.report) {
        applyLastCheckStats(data.payload.report as string);
        return;
      }
      if (attempt < retries) await sleep(800);
    }
  };

  const applyLastCheckStats = (yaml: string) => {
    const duration = yaml.match(/check_duration_raw:\s*(\d+)/)?.[1];
    const total = yaml.match(/check_count_raw:\s*(\d+)/)?.[1];
    const available = yaml.match(/alive_count:\s*(\d+)/)?.[1];
    const traffic = yaml.match(/check_traffic_total:\s*(.+)/)?.[1];
    let time = yaml.match(/check_time_raw:\s*['"]?(.*?)['"]?(?:\n|$)/)?.[1];

    if (time) {
      const d = new Date(time.replace(" ", "T"));
      if (!isNaN(d.getTime())) {
        time = `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
      }
    }
    if (total && available) {
      setLastStats({
        time: time || "-",
        duration: duration ? (parseInt(duration) >= 60 ? `${Math.floor(parseInt(duration) / 60)} 分` : `${duration} 秒`) : "0 秒",
        total: parseInt(total) >= 10000 ? (parseInt(total) / 10000).toFixed(1) + "万" : total,
        available: available,
        traffic: traffic || "-",
      });
    }
  };

  // 检测启动逻辑：预检测网络与电量拦截
  const toggleCheck = async () => {
    if (actionInFlight) return;
    triggerHaptic("impact");

    setActionInFlight(true);
    let shouldContinue = true;

    if (!status?.isChecking) {
      try {
        const withTimeout = (promise: Promise<any>, ms: number) =>
          Promise.race([
            promise,
            new Promise((_, rej) => setTimeout(() => rej(new Error("Native call timeout")), ms))
          ]);

        let isCellular = false;
        let isLowBattery = false;
        let currentBattery = 0;

        const [netRes, pwrRes] = await Promise.allSettled([
          typeof (GuiApp as any).GetNetworkStatus === 'function' ? withTimeout((GuiApp as any).GetNetworkStatus(), 1500) : Promise.resolve(null),
          typeof (GuiApp as any).GetPowerStatus === 'function' ? withTimeout((GuiApp as any).GetPowerStatus(), 1500) : Promise.resolve(null)
        ]);

        if (netRes.status === 'fulfilled' && netRes.value) {
          const net = JSON.parse(netRes.value);
          isCellular = (net.type === 'cellular');
        }

        if (pwrRes.status === 'fulfilled' && pwrRes.value) {
          const pwr = JSON.parse(pwrRes.value);
          currentBattery = Math.round(pwr.level > 1 ? pwr.level : pwr.level * 100);
          isLowBattery = !pwr.charging && (pwr.lowPower || currentBattery <= 20);
        }

        if (isCellular || isLowBattery) {
          let title = "";
          let content: any = null;
          let alertType: "warning" | "danger" = (isCellular && isLowBattery) ? "danger" : "warning";

          // 动态高亮电量数值，颜色跟随当前警告级别 (--warning 或 --danger)
          const batterySpan = (
            <span style={{ color: `var(--${alertType})`, fontWeight: 700, fontFamily: "monospace", fontSize: "14px", margin: "0 2px" }}>
              {currentBattery}%
            </span>
          );

          if (isCellular && isLowBattery) {
            title = "环境提醒";
            content = <Fragment>当前处于移动网络，且设备电量偏低 ({batterySpan})。<br />持续检测会消耗流量，并有设备关机风险。</Fragment>;
          } else if (isCellular) {
            title = "网络提醒";
            content = <Fragment>当前处于移动网络。<br />执行检测将消耗部分数据流量。</Fragment>;
          } else {
            title = "电量提醒";
            content = <Fragment>当前设备电量偏低 ({batterySpan})。<br />耗时的检测可能会导致设备耗尽电量。</Fragment>;
          }

          shouldContinue = await requestConfirm(title, content, alertType, 8);
        }
      } catch (e) {
        shouldContinue = true;
      }
    }

    if (!shouldContinue) {
      setActionInFlight(false);
      return;
    }

    try {
      if (status?.isChecking) {
        showToast("发送停止指令...", "info");
        const res = await sfetch("/api/force-close", { method: "POST" });
        if (res.ok) showToast("已发送停止指令", "success");
      } else {
        showToast("正在启动检测...", "info");
        const res = await sfetch("/api/trigger-check", { method: "POST" });
        if (!res.ok) showToast(`启动检测失败`, "error");
      }
    } finally {
      setActionInFlight(false);
    }
  };

  // API Key 行内编辑逻辑 (保留 YAML 注释)
  // 交互：点击编辑图标 -> 光标聚焦进输入框；内容与原值不同时，编辑图标变为
  // 保存图标；点击保存图标（或 Enter）通过 API 保存；Esc 或失焦（未修改时）取消。
  const [editingKey, setEditingKey] = useState(false);
  const [keyDraft, setKeyDraft] = useState("");
  const [keySaving, setKeySaving] = useState(false);
  const [keySaved, setKeySaved] = useState(false);
  const [justSaved, setJustSaved] = useState(false);

  const keyInputRef = useRef<HTMLInputElement>(null);
  const keySavingRef = useRef(false);
  const wasKeyShownRef = useRef(false);
  const copyTimerRef = useRef<number>();
  const savedTimerRef = useRef<number>();

  const keyChanged = editingKey && keyDraft.trim() !== "" && keyDraft.trim() !== info?.apiKey;

  // 进入编辑模式后，等输入框真正挂载再聚焦并全选，避免手动 setTimeout 猜时序
  useEffect(() => {
    if (editingKey) {
      keyInputRef.current?.focus();
      keyInputRef.current?.select();
    }
  }, [editingKey]);

  useEffect(() => {
    return () => {
      window.clearTimeout(copyTimerRef.current);
      window.clearTimeout(savedTimerRef.current);
    };
  }, []);

  const startEditKey = () => {
    if (!info || keySavingRef.current) return;
    wasKeyShownRef.current = keyShown;
    setKeyDraft(info.apiKey);
    setKeyShown(true); // 编辑时强制明文显示，方便核对
    setEditingKey(true);
  };

  const cancelEditKey = () => {
    if (keySavingRef.current) return;
    setEditingKey(false);
    setKeyDraft(info?.apiKey || "");
    setKeyShown(wasKeyShownRef.current);
  };

  const saveApiKey = async () => {
    if (!info || keySavingRef.current) return;
    const newKey = keyDraft.trim();
    if (!newKey) {
      showToast("API 密钥不能为空", "error");
      keyInputRef.current?.focus();
      return;
    }
    if (newKey === info.apiKey) {
      cancelEditKey();
      return;
    }

    keySavingRef.current = true;
    setKeySaving(true);
    try {
      // 1. 获取原汁原味的配置文件内容（原生桥接读取，避免网络层时序问题）
      const res = await apiProxyFetch("GET", "/api/config");
      if (!res.ok) throw new Error("无法读取底层配置文件");

      let rawYaml = typeof res.payload === 'string' ? res.payload : (res.payload?.config || res.payload?.content || "");
      if (!rawYaml) throw new Error("获取的配置内容为空");

      // 2. 使用正则精准替换 api-key 的值，完美保留文件的注释和缩进。
      const apiKeyLineRe = /^(\s*api-key\s*:\s*)(['"]?)([^'"\r\n#]*?)\2(\s*(?:#.*)?)$/m;
      if (!apiKeyLineRe.test(rawYaml)) {
        throw new Error("未在配置文件中找到 api-key 字段，请手动检查");
      }
      const newYaml = rawYaml.replace(
        apiKeyLineRe,
        (_m: string, prefix: string, quote: string, _old: string, suffix: string) => `${prefix}${quote}${newKey}${quote}${suffix}`
      );

      if (newYaml === rawYaml) {
        throw new Error("api-key 未发生变化，已取消保存");
      }

      // 3. 利用 APIProxy 在进程内无损 POST 回后端
      const payload = JSON.stringify({ content: newYaml });
      const saveRes = await GuiApp.APIProxy("POST", "/api/config", payload);
      const saveObj = JSON.parse(saveRes);

      // 1. 如果写入配置失败，必定进此异常，能到下一步说明内核已经写入文件
      if (saveObj.status >= 300) throw new Error(saveObj.body);

      // 2. 兼容处理：手机端可能由于绑定落后没有 MarkAPIKeyManual 方法
      if (typeof GuiApp.MarkAPIKeyManual === 'function') {
        try { await GuiApp.MarkAPIKeyManual(); } catch (e) { console.warn(e); }
      }

      // 3. 给内核重载配置的时间
      await new Promise(r => setTimeout(r, 600));

      let verifyInfo: AppInfo | null = null;
      try { verifyInfo = await GuiApp.GetAppInfo(); } catch (e) { }

      setInfo(prev => {
        if (!prev) return verifyInfo;
        return { ...prev, apiKey: newKey, keyIsRandom: false };
      });

      localStorage.setItem("scp_api_key", newKey);
      sessionStorage.setItem("scp_api_key", newKey);

      // 编辑成功：恢复为隐藏状态、退出编辑模式，并触发一次短暂的成功动画
      setKeyShown(false);
      setEditingKey(false);
      setJustSaved(true);
      setKeySaved(true);
      window.clearTimeout(savedTimerRef.current);
      savedTimerRef.current = window.setTimeout(() => setJustSaved(false), 900);

      showToast("API 密钥更新成功", "success");
    } catch (err) {
      showToast("更新失败: " + String(err), "error");
    } finally {
      keySavingRef.current = false;
      setKeySaving(false);
    }
  };

  const onKeyEditIconClick = () => {
    if (keySavingRef.current) return;
    triggerHaptic("selection");
    if (!editingKey) return startEditKey();
    if (keyChanged) return saveApiKey();
    cancelEditKey();
  };

  const onKeyInputKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (keyChanged) {
        saveApiKey();
      } else if (keyDraft.trim() === "") {
        showToast("API 密钥不能为空", "error");
      } else {
        cancelEditKey();
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      cancelEditKey();
    }
  };

  // 工具函数
  const copyText = async (text: string, name: string, id?: string) => {
    let success = false;

    // 1. 首选：现代 Web API
    // 优势：在现代手机上触发 OS 级别的原生剪贴板反馈（如 Android 13+ 屏幕左下角的气泡预览）
    if (navigator.clipboard) {
      try {
        await navigator.clipboard.writeText(text);
        success = true;
      } catch (e) {
        console.warn("现代 Clipboard API 失败，准备降级:", e);
      }
    }

    // 2. 兜底一：Wails 原生剪贴板 API
    if (!success) {
      try {
        if (typeof (GuiApp as any).CopyToClipboard === 'function') {
          success = await (GuiApp as any).CopyToClipboard(text);
        }
      } catch (e) {
        console.warn("Wails 原生复制失败:", e);
      }
    }

    // 3. 兜底二：传统 Web API（纯浏览器调试环境时的最终妥协）
    if (!success) {
      try {
        const textArea = document.createElement("textarea");
        textArea.value = text;
        // 绝对隐藏，防止拉起键盘或画面闪烁
        textArea.style.position = "fixed";
        textArea.style.top = "-9999px";
        textArea.style.left = "-9999px";
        textArea.style.opacity = "0";

        document.body.appendChild(textArea);
        textArea.focus();
        textArea.select();

        success = document.execCommand("copy");
        document.body.removeChild(textArea);
      } catch (e) {
        console.warn("传统 execCommand 彻底失败:", e);
      }
    }

    // 统一 UI 反馈
    triggerHaptic("selection");
    if (success) {
      showToast(`已复制 ${name}`, "success");

      // 如果传入了 id，则触发短暂的状态变更
      if (id) {
        setCopiedId(id);
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = window.setTimeout(() => {
          setCopiedId(current => current === id ? null : current);
        }, 1500);
      }
    } else {
      showToast(`复制失败，请尝试手动复制`, "error");
    }

    setSheetSub(false);
    setSheetPath(false);
  };

  // 构建 sub-store 地址
  const buildSubStoreUrl = () => {
    if (!info) return { url: "", subStorePath: "" };
    let path = info.subStorePath || "";
    if (!path.startsWith("/")) path = "/" + path;
    const cleanPort = String(info.subStorePort).trim().replace(/^:/, "");
    const baseUrl = `http://127.0.0.1:${cleanPort}`;
    const lastPath = sessionStorage.getItem("scp_lastSubStorePath");
    const isFirstTime = lastPath === null;
    sessionStorage.setItem("scp_lastSubStorePath", path);
    return {
      url: (isFirstTime || lastPath !== path) ? `${baseUrl}?api=${path}` : baseUrl,
      subStorePath: path,
    };
  };

  const getSubLink = (path: string) => {
    if (!info) return "";
    const basePath = info.subStorePath?.endsWith("/") ? info.subStorePath.slice(0, -1) : (info.subStorePath || "");
    const cleanPath = path.startsWith("/") ? path : `/${path}`;
    const cleanPort = String(info.subStorePort).trim().replace(/^:/, "");
    return `http://127.0.0.1:${cleanPort}${basePath}${cleanPath}`;
  };

  // 路径中段截断省略逻辑
  const infoRef = useRef<AppInfo | null>(null);
  infoRef.current = info;

  const truncatePathEl = (el: HTMLSpanElement) => {
    const path = infoRef.current?.configPath;
    if (!path) return;

    const availW = el.clientWidth;
    if (availW <= 0) return;

    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) { el.textContent = path; return; }

    const style = window.getComputedStyle(el);
    ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;

    if (ctx.measureText(path).width <= availW) { el.textContent = path; return; }

    let lo = 0, hi = path.length;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      const candidate = path.slice(0, Math.ceil(mid / 2)) + "…" + path.slice(-Math.floor(mid / 2));
      if (ctx.measureText(candidate).width <= availW) lo = mid; else hi = mid;
    }
    el.textContent = path.slice(0, Math.ceil(lo / 2)) + "…" + path.slice(-Math.floor(lo / 2));
  };

  // 用回调 ref 代替"仅依赖 info?.configPath 的 useEffect"
  const pathObserverCleanup = useRef<(() => void) | null>(null);
  const attachPathTruncate = useCallback((el: HTMLSpanElement | null) => {
    pathObserverCleanup.current?.();
    pathObserverCleanup.current = null;
    pathRef.current = el;
    if (!el) return;

    truncatePathEl(el);
    // 监听 span 自身可用尺寸的变化
    const ro = new ResizeObserver(() => requestAnimationFrame(() => truncatePathEl(el)));
    ro.observe(el);
    pathObserverCleanup.current = () => ro.disconnect();
  }, []);

  // configPath 内容真正变化时（例如切换配置文件后），元素已挂载，重新截断一次即可
  useEffect(() => {
    if (pathRef.current) truncatePathEl(pathRef.current);
  }, [info?.configPath]);

  useEffect(() => () => pathObserverCleanup.current?.(), []);

  // 用 useMemo 缓存解析结果，避免每次渲染都跑一遍 Markdown 转换
  const parsedReleaseNotes = useMemo(() => {
    if (!updateInfo?.releaseNotes) return "暂无更新日志";
    return md2html(updateInfo.releaseNotes);
  }, [updateInfo?.releaseNotes]);

  const isChecking = status?.isChecking;
  const progressPercent = status?.proxyCount ? (status.progress / status.proxyCount) * 100 : 0;

  // 返回键弹窗 DOM（复用确认弹窗的 modal-* / btn-modal 样式）。
  // 定义在所有提前 return 之前，这样 Loading / 内核启动失败 页面按返回键时同样能弹出。
  const exitDialogEl = (
    <div class={`modal-overlay ${exitDialogVisible ? "active" : ""}`} onClick={() => setExitDialogVisible(false)}>
      <div class="modal-content" onClick={e => e.stopPropagation()}>
        <div class={`modal-icon ${isChecking ? "modal-icon-warning" : "modal-icon-primary"}`}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18.36 6.64a9 9 0 1 1-12.73 0"></path><line x1="12" y1="2" x2="12" y2="12"></line></svg>
        </div>
        <h3 class="modal-title">退出 Subs Free</h3>
        <div class="modal-desc">
          {isChecking ? (
            <Fragment>检测任务正在进行。<br />后台运行将继续检测，退出会中止任务。</Fragment>
          ) : (
            <Fragment>后台运行会保留订阅服务，<br />其他应用仍可拉取订阅。</Fragment>
          )}
        </div>
        <div class="modal-actions">
          <button class="btn-modal btn-primary" onClick={handleRunInBackground}>后台运行</button>
          <button class="btn-modal btn-danger" onClick={handleExitApp}>退出应用</button>
        </div>
      </div>
    </div>
  );

  // 渲染分支：仅在真正的初次/销毁重建加载时显示 Loading 骨架屏
  if (loading) {
    return (
      <div class="m-page flex-center">
        <div class="loading-wrapper">
          <img class="logo-pulse" src="/static/icon/subs-check-pro.svg" alt="logo" />
          <div class="loading-ring"></div>
        </div>
        <p class="loading-text">正在唤醒内核</p>
        {exitDialogEl}
        <div class={`toast toast-${toast.type} ${toast.visible ? "show" : ""}`}>{toast.msg}</div>
      </div>
    );
  }

  if (errMsg) {
    return (
      <div class="m-page flex-center">
        <div class="error-card">
          <div class="error-icon">
            <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="7.86 2 16.14 2 22 7.86 22 16.14 16.14 22 7.86 22 2 16.14 2 7.86 7.86 2"></polygon><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg>
          </div>
          <h3>内核启动失败</h3>
          <p class="error-msg">{errMsg}</p>
          <p class="error-hint">请检查端口是否被占用，或彻底清理后台进程后重试。</p>
        </div>
        {exitDialogEl}
        <div class={`toast toast-${toast.type} ${toast.visible ? "show" : ""}`}>{toast.msg}</div>
      </div>
    );
  }

  return (
    <div class="m-page">
      <header class="m-header">
        <button
          class="icon-btn theme-btn"
          onClick={toggleTheme}
          title={getThemeTitle(themePreference, theme)}
          aria-label={getThemeTitle(themePreference, theme)}
        >
          <ThemeIcon preference={themePreference} />
        </button>
        <div class="logo-box"><img src="/static/icon/subs-check-pro.svg" alt="Logo" /></div>
        <div class="slogan">高性能网络节点检测管理引擎</div>

        <div class="lp-footer">
          {/* 置入 ver-tag (flex) 内部左侧 */}
          <a class={`ver-tag ver-gui ${info?.guiVersion?.includes('-') ? 'pre' : ''} ${updateInfo?.hasUpdate ? 'ver-new' : ''}`} onClick={handleVersionClick}>
            {updateInfo?.hasUpdate && <span class={`update-dot ${info?.guiVersion?.includes('-') ? 'pre' : ''}`}></span>}
            APP&nbsp;{info?.guiVersion || "dev"}
          </a>
          <span class="ver-dot">·</span>
          <a class="ver-tag ver-core" onClick={() => openExternalBrowser("https://github.com/sinspired/subs-check-pro")}>
            内核&nbsp;{info?.coreVersion || "dev"}
          </a>
        </div>
      </header>

      <main class="m-content">
        {/* 状态卡片 */}
        <div class="card status-card">
          <div class="status-header">
            <span class={`label ${isChecking || finalizing ? "checking-label" : ""}`}>{isChecking ? status?.stepName : finalizing ? "整理检测结果" : "运行状态"}</span>
            <div class={`status-badge ${isChecking || finalizing ? "checking" : "idle"}`}>
              <span class="dot"></span>{isChecking ? "检测中" : finalizing ? "整理中" : "空闲"}
            </div>
          </div>
          <div class="status-body">
            {isChecking ? (
              <Fragment>
                <div class="progress-bar"><div class="progress-fill" style={{ width: `${progressPercent}%` }}></div></div>
                <div class="progress-info">
                  <div class="available-wrap">
                    <span class="progress-label">可用：</span><span class="available-pulse">{status?.available || 0}</span>
                  </div>
                  <span class="progress-text">{status?.progress} / {status?.proxyCount}</span>
                </div>
              </Fragment>
            ) : finalizing ? (
              <div class="status-text muted status-finalizing">
                <svg class="icon-spin" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M21 12a9 9 0 1 1-9-9" /></svg>
                正在生成检测报告…
              </div>
            ) : (
              lastStats ? (
                <Fragment>
                  <div class="stats-grid">
                    <div class="stat-item"><span class="val">{lastStats.available}</span><span class="lbl">可用节点</span></div>
                    <div class="stat-item"><span class="val">{lastStats.total}</span><span class="lbl">检测数量</span></div>
                    <div class="stat-item"><span class="val">{lastStats.duration}</span><span class="lbl">检测耗时</span></div>
                    <div class="stat-item"><span class="val">{lastStats.traffic}</span><span class="lbl">消耗流量</span></div>
                  </div>
                  <div class="status-text muted status-footer">
                    最后检测于: {lastStats.time}
                    {status?.nextCheckTime ? ` · 下次检测: ${status.nextCheckTime}` : ""}
                  </div>
                </Fragment>
              ) : (
                <div class="status-text muted">
                  {status?.lastResult || "准备就绪"}
                  {status?.nextCheckTime ? `，定时任务将于 ${status.nextCheckTime} 触发` : ""}
                </div>
              )
            )}
          </div>
        </div>

        {/* 只有当首次运行 OR 密钥随机时，才渲染整个提示容器 */}
        {(info?.isFirstRun || info?.keyIsRandom) && (
          <div className="alert-container">
            {info?.isFirstRun && (
              <div className={`alert alert-success ${(info?.isFirstRun && info?.keyIsRandom) ? "half" : "full"}`}>
                {!keySaved ? "🎉 已创建默认配置文件" : "🎉 密钥已修改，Web 访问请使用新密钥"}
              </div>
            )}
            {info?.keyIsRandom && (
              <div className={`alert alert-warning ${(info?.isFirstRun && info?.keyIsRandom) ? "half" : "full"}`}>
                ⚠️ Web 访问建议固定密钥
              </div>
            )}
          </div>
        )}

        {/* 信息卡片 */}
        <div class="card info-card">
          <div class="info-groups-wrapper">
            <div class="info-group">
              <div class="label-wrap">
                <div class="label">密钥</div>
                {info?.keyIsRandom ? (
                  <div class="alert alert-warning subtle disabled">
                    <svg class="icon-random" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                      <polyline points="16 3 21 3 21 8"></polyline>
                      <line x1="4" y1="20" x2="21" y2="3"></line>
                      <polyline points="21 16 21 21 16 21"></polyline>
                      <line x1="15" y1="15" x2="21" y2="21"></line>
                      <line x1="4" y1="4" x2="9" y2="9"></line>
                    </svg>
                  </div>
                ) : (
                  <div class={`alert alert-success subtle ${justSaved ? "key-alert-pop" : ""}`}>
                    <svg class="icon-check" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                      <polyline points="20 6 9 17 4 12"></polyline>
                    </svg>
                  </div>
                )}
              </div>
              <div class={`key-wrap ${editingKey ? "editing" : ""} ${justSaved ? "just-saved" : ""}`}>
                {editingKey ? (
                  <input
                    ref={keyInputRef}
                    class="key-text key-text-input"
                    type={keyShown ? "text" : "password"}
                    inputmode="latin"
                    value={keyDraft}
                    readOnly={keySaving}
                    onInput={(e: any) => setKeyDraft(e.currentTarget.value)}
                    onKeyDown={onKeyInputKeyDown}
                    onBlur={() => {
                      if (!keySavingRef.current) cancelEditKey();
                    }}
                  />
                ) : (
                  <span
                    class={`key-text ${keyShown ? "" : "blur"}`}
                    onClick={() => { triggerHaptic("selection"); setKeyShown(!keyShown); }}
                  >
                    {info?.apiKey}
                  </span>
                )}

                <button
                  class={`icon-btn ${keyChanged ? "btn-save-active" : editingKey ? "btn-cancel-edit" : ""}`}
                  onMouseDown={(e: any) => e.preventDefault()}
                  onClick={onKeyEditIconClick}
                  disabled={keySaving}
                  title={keySaving ? "正在保存…" : editingKey ? (keyChanged ? "保存" : "取消编辑") : "修改 API 密钥"}
                >
                  {keySaving ? (
                    <svg class="icon-spin" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="2" x2="12" y2="6"></line><line x1="12" y1="18" x2="12" y2="22"></line><line x1="4.93" y1="4.93" x2="7.76" y2="7.76"></line><line x1="16.24" y1="16.24" x2="19.07" y2="19.07"></line><line x1="2" y1="12" x2="6" y2="12"></line><line x1="18" y1="12" x2="22" y2="12"></line><line x1="4.93" y1="19.07" x2="7.76" y2="16.24"></line><line x1="16.24" y1="7.76" x2="19.07" y2="4.93"></line></svg>
                  ) : keyChanged ? (
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"></path><polyline points="17 21 17 13 7 13 7 21"></polyline><polyline points="7 3 7 8 15 8"></polyline></svg>
                  ) : editingKey ? (
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
                  ) : (
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"></path><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path></svg>
                  )}
                </button>

                <button class="icon-btn" onMouseDown={(e: any) => e.preventDefault()} disabled={keySaving} onClick={() => { triggerHaptic("selection"); setKeyShown(!keyShown); }} title="显示/隐藏">
                  {keyShown ? <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" /><circle cx="12" cy="12" r="3" /></svg> : <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" /><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" /><line x1="1" y1="1" x2="23" y2="23" /></svg>}
                </button>
                <button class="icon-btn" onMouseDown={(e: any) => e.preventDefault()} disabled={keySaving} onClick={() => { copyText(editingKey ? keyDraft : info!.apiKey, "API 密钥", "apiKey"); }} title="复制">
                  {copiedId === "apiKey" ? (
                    <svg class="text-success icon-check-pop" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>
                  ) : (
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2" ry="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></svg>
                  )}
                </button>
              </div>
            </div>
            <div class="info-group">
              <div class="label">服务</div>
              <div class="port-badges">
                <span class="port-badge" onClick={() => { triggerHaptic("selection"); window.location.href = "/admin.html"; }}>
                  <span class="port-dot"></span>Web<span class="val">{info?.listenPort}</span>
                </span>
                {info?.subStorePort && <span class="port-badge" onClick={handleOpenSubStore}>
                  <span class="port-dot"></span>Sub<span class="val">{info.subStorePort}</span>
                </span>}
              </div>
            </div>
            <div class="info-group">
              <div class="label">配置</div>
              <div class="cfg-path-row" onClick={() => { triggerHaptic("selection"); setSheetPath(true) }}>
                <span class="cfg-path-text" ref={attachPathTruncate}>{info?.configPath}</span>
              </div>
            </div>
          </div>
        </div>
      </main>

      <footer class="m-footer">
        <div class="quick-actions">
          <button class="btn-quick" onClick={() => { triggerHaptic("notification"); openExternalBrowser(`http://127.0.0.1:${info?.listenPort}`); }} title="在系统浏览器中打开管理面板">
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10" /><line x1="2" y1="12" x2="22" y2="12" /><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" /></svg>
          </button>
          <button class="btn-quick" onClick={() => { triggerHaptic("selection"); window.location.href = "/analysis.html"; }} title="分析报告">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="20" x2="18" y2="10" /><line x1="12" y1="20" x2="12" y2="4" /><line x1="6" y1="20" x2="6" y2="14" /><line x1="2" y1="20" x2="22" y2="20" /></svg>
          </button>
          <button class="btn-quick" onClick={() => { triggerHaptic("selection"); window.location.href = "/files.html"; }} title="内置文件">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" /></svg>
          </button>
          {info?.subStorePort && (
            <Fragment>
              <button class="btn-quick" onClick={handleOpenSubStore} title="订阅管理">
                <svg viewBox="0 0 108 108" fill="currentColor"><path d="M12.6 35C8.2 21.8 21 8.5 34.3 12.5c3.4 1 8.2 4.9 15.2 11.8l10.2 10.3-2.8 2.8-2.8 2.8-10-9.9c-8.2-8.2-10.7-9.9-14.2-9.9-9.2 0-12.5 10.6-5.4 17.4l3.8 3.8-2.8 3-2.8 3-4.2-4.1c-2.3-2.2-4.9-6-5.6-8.4h-.2z" /><path d="M48.1 46.5l-7.4 7.6 3.8 3.8 3.8 3.8-2.8 2.8-2.8 3-6.7-6.8-6.8-6.7 6.4-6.4c3.4-3.4 6.7-6.4 7.2-6.4s2 1.8 5.6 5.2zM59.7 46.5l7.4 7.6-3.8 3.8-3.8 3.8 2.8 2.8 2.8 3 6.7-6.8 6.8-6.7-6.4-6.4c-3.4-3.4-6.7-6.4-7.2-6.4s-2 1.8-5.6 5.2zM24.4 70.4c-4.5 5.2-5 10.8-1.3 14.6 4 4 10.3 3.4 14.8-1.3l3.8-3.8 3 2.8 3 2.8-4.1 4.2c-8 8.2-18.4 8.8-26 1-7.7-7.6-7.4-17.5.9-26l4-4.2 3 2.8 2.8 2.7-3.8 4.4zM83.6 37.6c4.5-5.2 5-10.8 1.3-14.6-4-4-10.3-3.4-14.8 1.3l-3.8 3.8-3-2.8-3-2.8 4.1-4.2c8-8.2 18.4-8.8 26-1 7.7 7.6 7.4 17.5-.9 26l-4 4.2-3-2.8-2.8-2.7 3.8-4.4z" /><path d="M95.4 73c4.4 13.3-8.4 26.5-21.6 22.5-3.4-1-8.2-4.9-15.2-11.8L48.4 73.4l2.8-2.8 2.8-2.8 10 9.9c8.2 8.2 10.7 9.9 14.2 9.9 9.2 0 12.5-10.6 5.4-17.4l-3.8-3.8 2.8-3 2.8-3 4.2 4.1c2.3 2.2 4.9 6 5.6 8.4z" /></svg>
              </button>
              <button class="btn-quick" onClick={() => { triggerHaptic("selection"); setSheetSub(true); }} title="订阅分享">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" /><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" /></svg>
              </button>
            </Fragment>
          )}
        </div>

        <div class="dynamic-footer">
          <button class={`action-fab-small ${isChecking ? "btn-stop" : "btn-play"}`} onClick={toggleCheck}>
            {isChecking ? <svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2" /></svg> : <svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z" /></svg>}
          </button>

          <button class="btn-primary-long" onClick={() => { triggerHaptic("selection"); window.location.href = "/admin.html"; }}>
            <span class="btn-text">管理面板</span>
          </button>

          {/* 右侧：关于按钮*/}
          <button class="action-fab-small btn-about" onClick={() => { triggerHaptic("selection"); setSheetAbout(true); }}>
            <svg class="btn-about-svg" viewBox="0 0 1024 1024" width="24" height="24"><path d="M858.026667 307.2H186.026667c-12.373333 0-22.186667-9.813333-22.186667-22.186667v-23.466666c0-12.373333 9.813333-22.186667 22.186667-22.186667h672c12.373333 0 22.186667 9.813333 22.186666 22.186667v23.466666c0 12.373333-9.813333 22.186667-22.186666 22.186667zM858.026667 546.133333H186.026667c-12.373333 0-22.186667-9.813333-22.186667-22.186666v-23.466667c0-12.373333 9.813333-22.186667 22.186667-22.186667h672c12.373333 0 22.186667 9.813333 22.186666 22.186667v23.466667c0 12.373333-9.813333 22.186667-22.186666 22.186666zM858.026667 785.066667H186.026667c-12.373333 0-22.186667-9.813333-22.186667-22.186667v-23.466667c0-12.373333 9.813333-22.186667 22.186667-22.186666h672c12.373333 0 22.186667 9.813333 22.186666 22.186666v23.466667c0 12.373333-9.813333 22.186667-22.186666 22.186667z" fill="currentColor"></path></svg>
          </button>
        </div>
      </footer>

      {/* --- Bottom Sheets 弹窗群 --- */}
      <div class={`bottom-sheet-overlay ${sheetSub ? "active" : ""}`} onClick={() => setSheetSub(false)}>
        {/* 1. 挂载给 bottom-sheet */}
        <div class="bottom-sheet" onClick={e => e.stopPropagation()} {...bindDrag(() => setSheetSub(false))}>
          {/* 清空 handle 上的绑定 */}
          <div class="sheet-drag-handle"></div>
          <h3 class="sheet-title">订阅链接</h3>
          <p class="sheet-desc">建议在 Subs Free 同局域网代理客户端导入以下链接</p>
          <div class="sheet-list">
            {[
              { title: "通用订阅", url: "/download/sub", icon: <svg class="link-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"></path><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"></path></svg> },
              { title: "v2ray", url: "/download/sub?target=V2Ray", img: "/static/icon/v2ray.svg" },
              { title: "Mihomo", url: "/api/file/mihomo", img: "/static/icon/mihomo.svg" },
              { title: "Shadowrocket", url: "/download/sub?target=ShadowRocket", img: "/static/icon/shadowrocket.svg" },
              { title: `singbox-${info?.singBoxLatestVer}`, url: `/api/file/singbox-${info?.singBoxLatestVer}`, img: "/static/icon/sing-box.svg" },
              { title: `singbox-${info?.singBoxExtraVer}`, url: `/api/file/singbox-${info?.singBoxExtraVer}`, img: "/static/icon/sing-box.svg" },
            ].map(item => (
              <div class="list-item sub-copy" onClick={() => { copyText(getSubLink(item.url), item.title, `sub-${item.title}`); }}>
                {item.img ? <img src={item.img} class="link-icon" /> : item.icon}
                <span class="link-text">{item.title}</span>
                <button class="share-link-btn" onMouseDown={(e: any) => e.preventDefault()} onClick={(e: any) => { e.stopPropagation(); triggerHaptic("selection"); GuiApp.ShareLink(item.title, getSubLink(item.url)); }} title="分享到其他应用">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="5" r="3"></circle><circle cx="6" cy="12" r="3"></circle><circle cx="18" cy="19" r="3"></circle><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"></line><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"></line></svg>
                </button>
                {copiedId === `sub-${item.title}` ? (
                  <svg class="link-copy-icon text-success icon-check-pop" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style={{ opacity: 1 }}><polyline points="20 6 9 17 4 12"></polyline></svg>
                ) : (
                  <svg class="link-copy-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>

      <div class={`bottom-sheet-overlay ${sheetPath ? "active" : ""}`} onClick={() => setSheetPath(false)}>
        {/* 2. 挂载给 bottom-sheet */}
        <div class="bottom-sheet" onClick={e => e.stopPropagation()} {...bindDrag(() => setSheetPath(false))}>
          <div class="sheet-drag-handle"></div>
          <h3 class="sheet-title">配置文件路径</h3>
          <div class="path-full-box"><div class="path-full-text">{info?.configPath}</div></div>
          <button class={`btn-config-copy ${copiedId === "configPath" ? "is-copied" : ""}`} onClick={() => { copyText(info!.configPath, "配置文件路径", "configPath"); }}>
            {copiedId === "configPath" ? (
              <Fragment>
                <svg class="icon-check-pop" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style={{ width: '16px', height: '16px', marginRight: '6px' }}><polyline points="20 6 9 17 4 12"></polyline></svg>
                <span class="btn-text">已复制</span>
              </Fragment>
            ) : (
              <span class="btn-text">复制路径</span>
            )}
          </button>
        </div>
      </div>

      {/*  关于与资源弹窗  */}
      <div class={`bottom-sheet-overlay ${sheetAbout ? "active" : ""}`} onClick={() => setSheetAbout(false)}>
        {/* 3. 挂载给 bottom-sheet */}
        <div class="bottom-sheet" onClick={e => e.stopPropagation()} {...bindDrag(() => setSheetAbout(false))}>
          <div class="sheet-drag-handle"></div>
          <div class="about-header-mobile">
            <img src="/static/icon/subs-check-pro.svg" class="about-logo-mobile" />
            <div class="about-title-mobile">Subs Free</div>
            <div class="about-desc-mobile">基于 Subs Check Pro v3 内核，请及时查看仓库更新软件</div>
          </div>

          <div class="about-links-grid">
            {/* 检查更新按钮 */}
            <button class={`premium-update-btn ${checkingUpdate ? "is-checking" : ""} ${updateInfo?.hasUpdate && !checkingUpdate ? "has-update" : ""}`} onClick={handleCheckUpdate} disabled={checkingUpdate}>
              <div class="pu-icon-wrap">
                {checkingUpdate ? (
                  <svg class="pu-icon icon-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M21 12a9 9 0 1 1-9-9" /></svg>
                ) : updateInfo?.hasUpdate ? (
                  <svg class="pu-icon icon-breath" viewBox="0 0 1024 1024" width="15" height="15"><path d="M520.533 460.8l-179.2 170.667h358.4L520.533 460.8zm-52.906 170.65v204.817H290.133c-122.47 0-221.866-103.766-221.866-231.63 0-105.13 67.003-193.62 158.856-222.344C275.046 267.861 384.65 187.733 512 187.733s236.954 80.128 284.877 194.56C888.73 410.54 955.733 499.49 955.733 604.638c0 127.863-99.396 231.629-221.866 231.629H556.373V631.45" fill="currentColor" /></svg>
                ) : (
                  <svg class="pu-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"></polyline><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"></path></svg>
                )}
              </div>
              <div class="pu-text-content">
                <span class="pu-title">{checkingUpdate ? "检查新版本..." : updateInfo?.hasUpdate ? `发现新版本 ${updateInfo.latestVersion}` : "检查更新"}</span>
                <span class="pu-subtitle">{checkingUpdate ? "正在连接服务器获取最新信息" : updateInfo?.hasUpdate ? "点击查看更新日志与下载详情" : `${info?.guiVersion || "dev"}`}</span>
              </div>
              <div class="pu-action-indicator">
                {updateInfo?.hasUpdate && !checkingUpdate ? (
                  <span class="update-dot"></span>
                ) : (
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"></polyline></svg>
                )}
              </div>
            </button>

            <div class="aw-link-card" onClick={() => { triggerHaptic("selection"); openExternalBrowser("https://proxy.linkpc.dpdns.org/https://t.me/subs_check_pro"); }}>
              <div class="aw-link-icon-wrap">
                <svg class="aw-link-svg" viewBox="0 0 24 24">
                  <path d="M12,2C6.5,2,2,6.5,2,12s4.5,10,10,10s10-4.5,10-10S17.5,2,12,2z M16.9,8.1l-1.7,8.2c-0.1,0.6-0.5,0.7-0.9,0.4l-2.6-2 c-0.6,0.6-1.2,1.1-1.3,1.3c-0.2,0.1-0.3,0.3-0.5,0.3c-0.3,0-0.3-0.2-0.4-0.4l-0.9-3L5.9,12c-0.6-0.2-0.6-0.6,0.1-0.9l10.2-3.9 C16.6,7.1,17.1,7.3,16.9,8.1z M14.5,9l-5.7,3.6l0.9,3l0.2-2l4.9-4.4C15.1,8.9,14.9,8.9,14.5,9z" fill="currentColor" />
                </svg>
              </div>
              <div class="aw-link-body">
                <strong class="aw-link-title">Telegram</strong>
                <span class="aw-link-desc">技术交流 · 异常反馈 · 最新动态</span>
              </div>
              <svg class="aw-link-arrow" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round" stroke-linejoin="round">
                <line x1="7" y1="17" x2="17" y2="7"></line>
                <polyline points="7 7 17 7 17 17"></polyline>
              </svg>
            </div>
            <div class="aw-link-card" onClick={() => { triggerHaptic("selection"); openExternalBrowser("https://github.com/sinspired/subs-free"); }}>
              <div class="aw-link-icon-wrap">
                <svg class="aw-link-svg" width="800px" height="800px" viewBox="0 0 24 24">
                  <path d="M12,2A10,10,0,0,0,8.84,21.5c.5.08.66-.23.66-.5V19.31C6.73,19.91,6.14,18,6.14,18A2.69,2.69,0,0,0,5,16.5c-.91-.62.07-.6.07-.6a2.1,2.1,0,0,1,1.53,1,2.15,2.15,0,0,0,2.91.83,2.16,2.16,0,0,1,.63-1.34C8,16.17,5.62,15.31,5.62,11.5a3.87,3.87,0,0,1,1-2.71,3.58,3.58,0,0,1,.1-2.64s.84-.27,2.75,1a9.63,9.63,0,0,1,5,0c1.91-1.29,2.75-1,2.75-1a3.58,3.58,0,0,1,.1,2.64,3.87,3.87,0,0,1,1,2.71c0,3.82-2.34,4.66-4.57,4.91a2.39,2.39,0,0,1,.69,1.85V21c0,.27.16.59.67.5A10,10,0,0,0,12,2Z" fill="currentColor" />
                </svg>
              </div>
              <div class="aw-link-body">
                <strong class="aw-link-title">客户端</strong>
                <span class="aw-link-desc">Windows、Linux、Mac、Android</span>
              </div>
              <svg class="aw-link-arrow" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round" stroke-linejoin="round">
                <line x1="7" y1="17" x2="17" y2="7"></line>
                <polyline points="7 7 17 7 17 17"></polyline>
              </svg>
            </div>
            <div class="aw-link-card" onClick={() => { triggerHaptic("selection"); openExternalBrowser("https://github.com/sinspired/subs-check-pro"); }}>
              <div class="aw-link-icon-wrap">
                <svg class="aw-link-svg" width="800px" height="800px" viewBox="0 0 24 24">
                  <path d="M12,2A10,10,0,0,0,8.84,21.5c.5.08.66-.23.66-.5V19.31C6.73,19.91,6.14,18,6.14,18A2.69,2.69,0,0,0,5,16.5c-.91-.62.07-.6.07-.6a2.1,2.1,0,0,1,1.53,1,2.15,2.15,0,0,0,2.91.83,2.16,2.16,0,0,1,.63-1.34C8,16.17,5.62,15.31,5.62,11.5a3.87,3.87,0,0,1,1-2.71,3.58,3.58,0,0,1,.1-2.64s.84-.27,2.75,1a9.63,9.63,0,0,1,5,0c1.91-1.29,2.75-1,2.75-1a3.58,3.58,0,0,1,.1,2.64,3.87,3.87,0,0,1,1,2.71c0,3.82-2.34,4.66-4.57,4.91a2.39,2.39,0,0,1,.69,1.85V21c0,.27.16.59.67.5A10,10,0,0,0,12,2Z" fill="currentColor" />
                </svg>
              </div>
              <div class="aw-link-body">
                <strong class="aw-link-title">内核</strong>
                <span class="aw-link-desc">Sub-Check-Pro v3 引擎</span>
              </div>
              <svg class="aw-link-arrow" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round" stroke-linejoin="round">
                <line x1="7" y1="17" x2="17" y2="7"></line>
                <polyline points="7 7 17 7 17 17"></polyline>
              </svg>
            </div>

            {/* 退出应用按钮 */}
            <div class="aw-link-card aw-exit-card" onClick={() => { triggerHaptic("notification"); setSheetAbout(false); setExitDialogVisible(true); }}>
              <div class="aw-link-icon-wrap">
                <svg class="aw-link-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M18.36 6.64a9 9 0 1 1-12.73 0"></path>
                  <line x1="12" y1="2" x2="12" y2="12"></line>
                </svg>
              </div>
              <div class="aw-link-body">
                <strong class="aw-link-title">退出应用</strong>
                <span class="aw-link-desc">后台运行 或 完全关闭内核</span>
              </div>
            </div>
          </div>
          <div class="about-footer-copyright">
            © 2026 Sinspired · GPL-3.0 License
          </div>
        </div>
      </div>

      {/* 下载更新弹窗 */}
      <div class={`modal-overlay ${updateModalVisible ? "active" : ""}`} onClick={() => setUpdateModalVisible(false)}>
        <div class="modal-content update-modal-content" onClick={e => e.stopPropagation()}>
          <div class="modal-icon modal-icon-primary">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" ><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>
          </div>
          <h3 class="modal-title" >发现新版本</h3>
          <div className={`ver-tag ver-gui ver-new-download ${updateInfo?.latestVersion?.includes('-') ? 'pre' : ''}`}>
            {updateInfo?.latestVersion}
          </div>

          <div class="aw-update-details-card">
            <div class="aw-update-meta-header">
              <div class="aw-update-meta-item">
                <span class="aw-update-meta-val">{updateInfo?.publishDate || 'Unknown'}</span>
              </div>

              {updateInfo?.arch && (
                <Fragment>
                  <div class="aw-update-meta-divider" />
                  <div class="aw-update-meta-item">
                    <span class="aw-update-meta-label">ARCH</span>
                    <span class="aw-update-meta-val">{updateInfo.arch}</span>
                  </div>
                </Fragment>
              )}

              {/* 通过 margin-left: auto 将 SIZE 推到最右*/}
              {updateInfo?.apkNormalSize && (
                <div class="aw-update-meta-item" style={{ marginLeft: 'auto' }}>
                  <span class="aw-update-meta-label">SIZE</span>
                  <span class="aw-update-meta-val">{updateInfo.apkNormalSize}</span>
                </div>
              )}
            </div>

            <div class="aw-update-notes"
              dangerouslySetInnerHTML={{
                __html: parsedReleaseNotes
              }}
              onClick={(e) => {
                const target = e.target as HTMLElement;
                const anchor = target.closest('a[href]') as HTMLAnchorElement | null;
                if (anchor) {
                  e.preventDefault();
                  openExternalBrowser(anchor.href);
                }
              }}
            />
          </div>

          <div class="modal-actions">
            <button class="btn-modal cancel" onClick={() => setUpdateModalVisible(false)}>稍后</button>
            <button class="btn-modal btn-primary" onClick={() => {
              triggerHaptic("impact");
              // 正常版读取 apkNormalUrl
              const targetUrl = updateInfo?.apkNormalUrl || updateInfo?.downloadURL || "";
              openExternalBrowser(targetUrl);
              setUpdateModalVisible(false);
            }}>立即下载</button>
          </div>
        </div>
      </div>

      {/* 自定义确认弹窗 DOM */}
      <div class={`modal-overlay ${confirmDialog.visible ? "active" : ""}`} onClick={confirmDialog.onCancel}>
        <div class="modal-content" onClick={e => e.stopPropagation()}>
          <div class={`modal-icon modal-icon-${confirmDialog.type}`}>
            {confirmDialog.type === "danger" ? (
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg>
            ) : (
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>
            )}
          </div>
          <h3 class="modal-title">{confirmDialog.title}</h3>
          <div class="modal-desc">{confirmDialog.content}</div>
          <div class="modal-actions">
            <button class="btn-modal cancel" onClick={confirmDialog.onCancel}>取消</button>

            {/* 倒计时展示 */}
            <button class={`btn-modal confirm btn-${confirmDialog.type}`} onClick={confirmDialog.onConfirm}>
              继续 {confirmDialog.autoConfirm && countdown > 0 ? `(${countdown}s)` : ""}
            </button>
          </div>
        </div>
      </div>

      {/* 返回键：后台运行 / 退出应用 选择弹窗 */}
      {exitDialogEl}

      <div class={`toast toast-${toast.type} ${toast.visible ? "show" : ""}`}>{toast.msg}</div>

      {/* --- Sub-Store 全屏容器 --- */}
      {subStoreUrl && (
        <div class="sub-store-overlay">
          <iframe class="sub-store-iframe" src={subStoreUrl} />
        </div>
      )}
    </div>
  );
}