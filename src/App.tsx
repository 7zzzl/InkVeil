import {
  useCallback,
  useEffect,
  useReducer,
  useRef,
  useState,
} from "react";
import type {
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
} from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { readImage, writeImage } from "@tauri-apps/plugin-clipboard-manager";
import { save } from "@tauri-apps/plugin-dialog";
import {
  disable as disableAutostart,
  enable as enableAutostart,
  isEnabled as isAutostartEnabled,
} from "@tauri-apps/plugin-autostart";
import { writeFile } from "@tauri-apps/plugin-fs";
import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";
import {
  AlertCircle as AlertIcon,
  Check as CheckIcon,
  ChevronRight as ChevronRightIcon,
  ClipboardPaste as ClipboardIcon,
  Copy as CopyIcon,
  Download as DownloadIcon,
  Eraser as EraseIcon,
  Grid3X3 as MosaicIcon,
  History as HistoryIcon,
  Image as ImageIcon,
  Keyboard as KeyboardIcon,
  LoaderCircle,
  Maximize2 as FitIcon,
  Power as PowerIcon,
  Redo2 as RedoIcon,
  ScanLine as ScanIcon,
  Settings as SettingsIcon,
  ShieldCheck as ShieldIcon,
  Sparkles as SmartReplaceIcon,
  Trash2 as TrashIcon,
  Undo2 as UndoIcon,
  X as XIcon,
  type LucideIcon,
} from "lucide-react";
import {
  MAX_ZOOM,
  MIN_ZOOM,
  REDACTION_MODES,
  canvasToPngBlob,
  createPngFileName,
  renderRedactedCanvas,
  type Redaction,
  type RedactionMode,
  type RedactionRuleType,
} from "./redact";
import { runOcr } from "./ocr";
import {
  findSensitiveFindings,
  type SensitiveFinding,
} from "./utils/sensitiveRules";
import {
  DEFAULT_SETTINGS,
  loadSettings,
  saveSettings,
  type AltQMode,
  type AppSettings,
  type HistoryRetention,
} from "./settings";
import {
  LANGUAGE_OPTIONS,
  resolveLanguage,
  translateText,
  useDocumentTranslation,
} from "./i18n";
import {
  clearHistory,
  deleteHistoryEntry,
  loadHistoryEntries,
  readHistoryImage,
  recordHistory,
  type HistoryEntry,
} from "./history";

const HOTKEY_EVENT = "hotkey-triggered";
const SETTINGS_EVENT = "open-settings";
const COPY_HIDE_DELAY_MS = 950;
const NOTICE_DURATION_MS = 3600;
const DRAG_THRESHOLD = 4;
const MIN_REDACTION_SIZE = 2;
const HISTORY_LIMIT = 80;
const FINGERPRINT_SIZE = 64;

const MODE_ICONS: Record<RedactionMode, LucideIcon> = {
  smart_replace: SmartReplaceIcon,
  erase: EraseIcon,
  mosaic: MosaicIcon,
};

const MODE_DESCRIPTIONS: Record<RedactionMode, string> = {
  smart_replace: "原位示例文本替换，贴合原图字体与基线。",
  erase: "采样周围底色覆盖原文字。",
  mosaic: "确定性乱序色块，缩放时纹路稳定。",
};

function ruleTypeForFinding(finding: SensitiveFinding): RedactionRuleType {
  switch (finding.kind) {
    case "url":
      return "url";
    case "api":
      return "api_key";
    case "jwt":
      return "jwt";
    case "email":
      return "email";
    case "phone":
      return "phone";
    case "password":
      return "password";
    case "path":
      return "path_user";
    case "ip":
      return finding.label === "IP/端口" ? "ip_port" : "ip";
    default:
      return "manual";
  }
}

type LoadedImage = {
  bitmap: ImageBitmap;
  width: number;
  height: number;
  pngBytes: Uint8Array;
};

type HistoryViewItem = {
  entry: HistoryEntry;
  thumbnail: string | null;
};

type EmptyReason = "idle" | "no-image" | "permission" | "error";
type BusyState = "idle" | "copying" | "saving";
type ScanState = "idle" | "starting" | "recognizing";
type Point = { x: number; y: number };
type Viewport = { width: number; height: number; dpr: number };
type ImageRect = { x: number; y: number; w: number; h: number };
type ScreenRect = { x: number; y: number; w: number; h: number };
type PendingSelection = ImageRect;
type Notice = { tone: "success" | "error"; message: string };

type DragState =
  | {
      kind: "pan";
      pointerId: number;
      startScreen: Point;
      startPan: Point;
    }
  | {
      kind: "hit";
      pointerId: number;
      id: string;
      startScreen: Point;
      startImage: Point;
    }
  | {
      kind: "select";
      pointerId: number;
      startScreen: Point;
      startImage: Point;
    };

type HistoryState = {
  past: Redaction[][];
  present: Redaction[];
  future: Redaction[][];
};

type HistoryAction =
  | { type: "reset" }
  | { type: "add"; redaction: Redaction }
  | { type: "add-many"; items: Redaction[] }
  | { type: "load-silent"; items: Redaction[] }
  | { type: "delete"; id: string }
  | { type: "clear" }
  | { type: "undo" }
  | { type: "redo" };

const EMPTY_HISTORY: HistoryState = {
  past: [],
  present: [],
  future: [],
};

function redactionHistoryReducer(
  state: HistoryState,
  action: HistoryAction,
): HistoryState {
  switch (action.type) {
    case "reset":
      return EMPTY_HISTORY;
    case "add":
      return {
        past: [...state.past, state.present].slice(-HISTORY_LIMIT),
        present: [...state.present, action.redaction],
        future: [],
      };
    case "add-many":
      if (action.items.length === 0) {
        return state;
      }
      return {
        past: [...state.past, state.present].slice(-HISTORY_LIMIT),
        present: [...state.present, ...action.items],
        future: [],
      };
    case "load-silent":
      return {
        past: action.items.length > 0 ? [[]] : [],
        present: action.items,
        future: [],
      };
    case "delete":
      if (!state.present.some((redaction) => redaction.id === action.id)) {
        return state;
      }
      return {
        past: [...state.past, state.present].slice(-HISTORY_LIMIT),
        present: state.present.filter(
          (redaction) => redaction.id !== action.id,
        ),
        future: [],
      };
    case "clear":
      if (state.present.length === 0) {
        return state;
      }
      return {
        past: [...state.past, state.present].slice(-HISTORY_LIMIT),
        present: [],
        future: [],
      };
    case "undo": {
      const previous = state.past[state.past.length - 1];
      if (!previous) {
        return state;
      }
      return {
        past: state.past.slice(0, -1),
        present: previous,
        future: [state.present, ...state.future].slice(0, HISTORY_LIMIT),
      };
    }
    case "redo": {
      const next = state.future[0];
      if (!next) {
        return state;
      }
      return {
        past: [...state.past, state.present].slice(-HISTORY_LIMIT),
        present: next,
        future: state.future.slice(1),
      };
    }
  }
}

function App() {
  const [appWindow] = useState(() => getCurrentWindow());
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const hideTimerRef = useRef<number | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const readInFlightRef = useRef(false);
  const actionRef = useRef<BusyState>("idle");
  const dragRef = useRef<DragState | null>(null);
  const pendingIdRef = useRef<string | null>(null);
  const spaceDownRef = useRef(false);
  const isFitRef = useRef(true);
  const lastImageRef = useRef<LoadedImage | null>(null);
  const imageRef = useRef<LoadedImage | null>(null);
  const scanRequestRef = useRef(0);
  const settingsRef = useRef<AppSettings>(DEFAULT_SETTINGS);
  const settingsLoadedRef = useRef(false);
  const silentBusyRef = useRef(false);
  const lastSilentOutputRef = useRef<{ hash: string } | null>(null);
  const historyRequestRef = useRef(0);
  const viewRef = useRef<{ zoom: number; pan: Point }>({
    zoom: 1,
    pan: { x: 0, y: 0 },
  });

  const [image, setImage] = useState<LoadedImage | null>(null);
  const [emptyReason, setEmptyReason] = useState<EmptyReason>("idle");
  const [isReading, setIsReading] = useState(false);
  const [busy, setBusy] = useState<BusyState>("idle");
  const [history, dispatch] = useReducer(
    redactionHistoryReducer,
    EMPTY_HISTORY,
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mode, setMode] = useState<RedactionMode>(
    DEFAULT_SETTINGS.silentMode,
  );
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<Point>({ x: 0, y: 0 });
  const [viewport, setViewport] = useState<Viewport>({
    width: 0,
    height: 0,
    dpr: 1,
  });
  const [spaceDown, setSpaceDown] = useState(false);
  const [isPanning, setIsPanning] = useState(false);
  const [pending, setPending] = useState<PendingSelection | null>(null);
  const [composite, setComposite] = useState<HTMLCanvasElement | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [scanState, setScanState] = useState<ScanState>("idle");
  const [scanMessage, setScanMessage] = useState("");
  const [candidates, setCandidates] = useState<SensitiveFinding[]>([]);
  const [hoveredCandidateId, setHoveredCandidateId] = useState<string | null>(
    null,
  );
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [settingsReady, setSettingsReady] = useState(false);
  const language = resolveLanguage(settings.language);
  useDocumentTranslation(language);
  const [silentProcessing, setSilentProcessing] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyItems, setHistoryItems] = useState<HistoryViewItem[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [confirmClearHistory, setConfirmClearHistory] = useState(false);
  const [historyBusyId, setHistoryBusyId] = useState<string | null>(null);

  settingsRef.current = settings;
  const isScanning = scanState !== "idle";
  const redactions = history.present;
  const canUndo = history.past.length > 0;
  const canRedo = history.future.length > 0;
  const selectedRedaction =
    redactions.find((redaction) => redaction.id === selectedId) ?? null;
  const zoomPercent = Math.round(zoom * 100);
  const actionsDisabled =
    isReading || busy !== "idle" || silentProcessing || !settingsReady;
  const readDisabled = actionsDisabled || isScanning;
  const exportDisabled = !image || actionsDisabled || isScanning;
  const panelOpen = settingsOpen || historyOpen;
  const cursor =
    !image
      ? "default"
      : isPanning
        ? "grabbing"
        : spaceDown
          ? "grab"
          : hoveredCandidateId
            ? "pointer"
            : "crosshair";

  imageRef.current = image;
  viewRef.current = { zoom, pan };

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const showNotice = useCallback((next: Notice) => {
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    setNotice(next);
    noticeTimerRef.current = window.setTimeout(() => {
      noticeTimerRef.current = null;
      setNotice(null);
    }, NOTICE_DURATION_MS);
  }, []);

  const updateSettings = useCallback(
    (next: AppSettings) => {
      setSettings(next);
      settingsRef.current = next;
      // The setting is the single source of truth for both the editor default
      // and the silent path. Keep the active toolbar mode in sync immediately.
      setMode(next.silentMode);
      void saveSettings(next).catch((error) => {
        console.error("保存设置失败：", error);
        showNotice({ tone: "error", message: "设置保存失败，请重试。" });
      });
    },
    [showNotice],
  );

  const notifySilent = useCallback(async (body: string) => {
    try {
      let granted = await isPermissionGranted();
      if (!granted) {
        const permission = await requestPermission();
        granted = permission === "granted";
      }
      if (granted) {
        sendNotification({
          title: language === "zh" ? "墨隐 InkVeil" : "InkVeil",
          body: translateText(body, language),
        });
      }
    } catch (error) {
      // A blocked notification must never fail the clipboard workflow.
      console.warn("发送系统通知失败：", error);
    }
  }, [language]);

  const refreshHistory = useCallback(async (withThumbnails = true) => {
    if (!settingsLoadedRef.current) {
      // Never let the default retention policy prune history before the
      // user's persisted settings have been read.
      return;
    }
    const requestId = historyRequestRef.current + 1;
    historyRequestRef.current = requestId;
    if (withThumbnails) {
      setHistoryLoading(true);
    }
    try {
      const entries = await loadHistoryEntries(settingsRef.current);
      if (historyRequestRef.current !== requestId) {
        return;
      }
      if (!withThumbnails) {
        setHistoryItems((previous) =>
          entries.map((entry) => ({
            entry,
            thumbnail:
              previous.find((item) => item.entry.id === entry.id)?.thumbnail ??
              null,
          })),
        );
        setHistoryError("");
        return;
      }
      const thumbnails: HistoryViewItem[] = [];
      for (const entry of entries) {
        let thumbnail: string | null = null;
        try {
          thumbnail = await createHistoryThumbnail(entry);
        } catch (error) {
          console.warn("读取历史缩略图失败：", entry.filename, error);
        }
        if (historyRequestRef.current !== requestId) {
          return;
        }
        thumbnails.push({ entry, thumbnail });
      }
      setHistoryItems(thumbnails);
      setHistoryError("");
    } catch (error) {
      if (historyRequestRef.current !== requestId) {
        return;
      }
      console.error("加载历史记录失败：", error);
      setHistoryError(describeError(error, "历史记录读取失败。"));
    } finally {
      if (historyRequestRef.current === requestId) {
        setHistoryLoading(false);
      }
    }
  }, []);

  const setView = useCallback(
    (nextZoom: number, nextPan: Point, isFit: boolean) => {
      viewRef.current = { zoom: nextZoom, pan: nextPan };
      isFitRef.current = isFit;
      setZoom(nextZoom);
      setPan(nextPan);
    },
    [],
  );

  const scanImage = useCallback(async () => {
    if (!image) {
      showNotice({ tone: "error", message: "请先读取一张截图。" });
      return;
    }
    if (isReading || busy !== "idle" || scanState !== "idle") {
      return;
    }

    const requestId = scanRequestRef.current + 1;
    scanRequestRef.current = requestId;
    setCandidates([]);
    setHoveredCandidateId(null);
    setScanState("starting");
    setScanMessage("正在加载本地识别引擎…");

    try {
      const document = await runOcr(image.bitmap, (message, percent) => {
        if (scanRequestRef.current !== requestId) {
          return;
        }
        setScanState("recognizing");
        setScanMessage(percent === null ? message : `${message} ${percent}%`);
      });
      if (scanRequestRef.current !== requestId) {
        return;
      }
      const findings = findSensitiveFindings(
        document.lines,
        image.width,
        image.height,
      );
      setCandidates(findings);
      setScanState("idle");
      setScanMessage(
        findings.length === 0
          ? "未发现疑似敏感信息。"
          : `发现 ${findings.length} 处疑似敏感信息。点击候选逐条打码，或一键全码。`,
      );
    } catch (error) {
      if (scanRequestRef.current !== requestId) {
        return;
      }
      console.error("敏感信息扫描失败：", error);
      setScanState("idle");
      setCandidates([]);
      setScanMessage("扫描失败，请重试。");
      showNotice({
        tone: "error",
        message: describeError(error, "扫描失败，请重试。"),
      });
    }
  }, [busy, image, isReading, scanState, showNotice]);

  const commitCandidate = useCallback(
    (candidate: SensitiveFinding) => {
      const redaction: Redaction = {
        id: makeRedactionId(),
        x: candidate.bbox.x,
        y: candidate.bbox.y,
        w: candidate.bbox.w,
        h: candidate.bbox.h,
        mode,
        ruleType: ruleTypeForFinding(candidate),
        text: candidate.text,
        source: "ocr",
        lineBbox: candidate.lineBbox,
        lineText: candidate.lineText,
        monospace: candidate.monospace,
        inline: candidate.inline,
      };
      dispatch({ type: "add", redaction });
      const remaining = candidates.filter((item) => item.id !== candidate.id);
      setCandidates(remaining);
      setSelectedId(redaction.id);
      setPending(null);
      setHoveredCandidateId(null);
      setScanMessage(
        remaining.length > 0
          ? `已转为正式打码，剩余 ${remaining.length} 处建议。`
          : "已全部转为正式打码。",
      );
    },
    [candidates, mode],
  );

  const removeCandidate = useCallback(
    (candidateId: string) => {
      const remaining = candidates.filter((item) => item.id !== candidateId);
      if (remaining.length === candidates.length) {
        return;
      }
      setCandidates(remaining);
      setScanMessage(
        remaining.length > 0
          ? `已忽略 1 处建议，剩余 ${remaining.length} 处。`
          : "已清除全部建议。",
      );
      if (hoveredCandidateId === candidateId) {
        setHoveredCandidateId(null);
      }
    },
    [candidates, hoveredCandidateId],
  );

  const commitAllCandidates = useCallback(() => {
    if (candidates.length === 0) {
      return;
    }
    const items: Redaction[] = candidates.map((candidate) => ({
      id: makeRedactionId(),
      x: candidate.bbox.x,
      y: candidate.bbox.y,
      w: candidate.bbox.w,
      h: candidate.bbox.h,
      mode,
      ruleType: ruleTypeForFinding(candidate),
      text: candidate.text,
      source: "ocr",
      lineBbox: candidate.lineBbox,
      lineText: candidate.lineText,
      monospace: candidate.monospace,
      inline: candidate.inline,
    }));
    dispatch({ type: "add-many", items });
    setCandidates([]);
    setSelectedId(null);
    setPending(null);
    setHoveredCandidateId(null);
    setScanMessage(
      `已将 ${items.length} 处建议转为正式打码，可按 Ctrl+Z 一次撤销。`,
    );
  }, [candidates, mode]);

  const clearCandidates = useCallback(() => {
    if (candidates.length === 0) {
      return;
    }
    setCandidates([]);
    setHoveredCandidateId(null);
    setScanMessage("已清除全部建议。");
  }, [candidates.length]);

  const scheduleAutoHide = useCallback(() => {
    clearHideTimer();
    hideTimerRef.current = window.setTimeout(() => {
      hideTimerRef.current = null;
      void appWindow.hide().catch((error) => {
        console.error("自动隐藏窗口失败：", error);
        showNotice({
          tone: "error",
          message: "复制成功，但窗口隐藏失败，请重试。",
        });
      });
    }, COPY_HIDE_DELAY_MS);
  }, [appWindow, clearHideTimer, showNotice]);

  const hideWindow = useCallback(async () => {
    clearHideTimer();
    setNotice(null);
    try {
      await appWindow.hide();
    } catch (error) {
      console.error("隐藏窗口失败：", error);
      showNotice({ tone: "error", message: "无法隐藏窗口，请重试。" });
    }
  }, [appWindow, clearHideTimer, showNotice]);

  const loadClipboard = useCallback(
    async (options?: { preserveSilentCanvas?: boolean }) => {
      clearHideTimer();

      if (
        readInFlightRef.current ||
        actionRef.current !== "idle" ||
        scanState !== "idle" ||
        silentProcessing
      ) {
        return;
      }

      readInFlightRef.current = true;
      setIsReading(true);
      setNotice(null);

      try {
        const nextImage = await readClipboardImage();
        const lastSilentOutput = lastSilentOutputRef.current;
        if (
          options?.preserveSilentCanvas &&
          imageRef.current &&
          lastSilentOutput &&
          fingerprintBitmap(nextImage.bitmap) === lastSilentOutput.hash
        ) {
          // The clipboard still holds the exact output we just produced.
          // Keep the editable original + redaction boxes instead of replacing
          // them with a flat, already-redacted screenshot.
          nextImage.bitmap.close();
          setEmptyReason("idle");
          window.requestAnimationFrame(() => {
            canvasRef.current?.focus({ preventScroll: true });
          });
          return;
        }

        lastSilentOutputRef.current = null;
        dispatch({ type: "reset" });
        setImage(nextImage);
        setSelectedId(null);
        setPending(null);
        setCandidates([]);
        setHoveredCandidateId(null);
        setScanMessage("");
        isFitRef.current = true;
        setEmptyReason("idle");
        window.requestAnimationFrame(() => {
          canvasRef.current?.focus({ preventScroll: true });
        });
      } catch (error) {
        console.error("从剪贴板读取图片失败：", error);
        lastSilentOutputRef.current = null;
        dispatch({ type: "reset" });
        setImage(null);
        setSelectedId(null);
        setPending(null);
        setCandidates([]);
        setHoveredCandidateId(null);
        setScanMessage("");
        setEmptyReason(classifyClipboardError(error));
      } finally {
        readInFlightRef.current = false;
        setIsReading(false);
      }
    },
    [clearHideTimer, scanState, silentProcessing],
  );

  const openEditorAction = useCallback(async () => {
    setSettingsOpen(false);
    setHistoryOpen(false);
    clearHideTimer();
    try {
      await appWindow.show();
      await appWindow.unminimize();
      await appWindow.setFocus();
    } catch (error) {
      console.error("显示编辑窗口失败：", error);
      showNotice({ tone: "error", message: "无法显示窗口，请检查窗口权限。" });
    }
    await loadClipboard({ preserveSilentCanvas: true });
  }, [appWindow, clearHideTimer, loadClipboard, showNotice]);

  const runSilentAction = useCallback(async () => {
    if (silentBusyRef.current || !settingsLoadedRef.current) {
      return;
    }
    silentBusyRef.current = true;
    setSilentProcessing(true);
    let loaded: LoadedImage | null = null;
    let handedOffToCanvas = false;

    try {
      loaded = await readClipboardImage();
      const document = await runOcr(loaded.bitmap);
      const findings = findSensitiveFindings(
        document.lines,
        loaded.width,
        loaded.height,
      );

      if (findings.length === 0) {
        lastSilentOutputRef.current = {
          hash: fingerprintBitmap(loaded.bitmap),
        };
        dispatch({ type: "load-silent", items: [] });
        setImage(loaded);
        handedOffToCanvas = true;
        setSelectedId(null);
        setPending(null);
        setCandidates([]);
        setHoveredCandidateId(null);
        setSettingsOpen(false);
        setHistoryOpen(false);
        isFitRef.current = true;
        setEmptyReason("idle");
        setScanMessage("最近一次静默处理未发现敏感信息，原图已同步到画布。");
        await notifySilent("未发现疑似敏感信息，原图已同步到画布");
        return;
      }

      const silentMode = settingsRef.current.silentMode;
      const redactions: Redaction[] = findings.map((finding) => ({
        id: makeRedactionId(),
        x: finding.bbox.x,
        y: finding.bbox.y,
        w: finding.bbox.w,
        h: finding.bbox.h,
        mode: silentMode,
        ruleType: ruleTypeForFinding(finding),
        text: finding.text,
        source: "ocr",
        lineBbox: finding.lineBbox,
        lineText: finding.lineText,
        monospace: finding.monospace,
        inline: finding.inline,
      }));
      const output = renderRedactedCanvas(loaded.bitmap, redactions);
      const outputHash = fingerprintCanvas(output);
      const pngBlob = await canvasToPngBlob(output);
      const pngBytes = new Uint8Array(await pngBlob.arrayBuffer());
      await writeImage(pngBytes);

      try {
        await recordHistory(
          loaded.pngBytes,
          loaded.width,
          loaded.height,
          findings.length,
          settingsRef.current,
        );
        void refreshHistory(false);
      } catch (error) {
        console.warn("静默处理后记录原图历史失败：", error);
      }

      // Keep the editable original + boxes in the main canvas, not the flat
      // clipboard output. The bitmap ownership moves to React state here.
      lastSilentOutputRef.current = { hash: outputHash };
      dispatch({ type: "load-silent", items: redactions });
      setImage(loaded);
      handedOffToCanvas = true;
      setSelectedId(null);
      setPending(null);
      setCandidates([]);
      setHoveredCandidateId(null);
      setSettingsOpen(false);
      setHistoryOpen(false);
      isFitRef.current = true;
      setEmptyReason("idle");
      setScanMessage(
        `已同步最近一次静默处理结果：${findings.length} 处脱敏，可继续编辑。`,
      );

      const labels = Array.from(
        new Set(findings.map((finding) => finding.label)),
      ).join("、");
      const verb =
        silentMode === "smart_replace"
          ? "智能替换"
          : silentMode === "erase"
            ? "无痕抹除"
            : "马赛克";
      await notifySilent(
        `已${verb} ${findings.length} 处敏感信息（${labels}）并写入剪贴板`,
      );
    } catch (error) {
      console.error("静默处理剪贴板失败：", error);
      const reason = classifyClipboardError(error);
      await notifySilent(
        reason === "no-image"
          ? "剪贴板中没有图片"
          : "静默处理失败，请打开墨隐重试",
      );
    } finally {
      if (!handedOffToCanvas) {
        loaded?.bitmap.close();
      }
      silentBusyRef.current = false;
      setSilentProcessing(false);
    }
  }, [notifySilent, refreshHistory]);

  const handleShortcut = useCallback(
    (action: string) => {
      if (!settingsLoadedRef.current) {
        return;
      }
      const silent =
        action === "primary"
          ? settingsRef.current.altQMode === "silent"
          : settingsRef.current.altQMode === "editor";
      if (silent) {
        void runSilentAction();
      } else {
        void openEditorAction();
      }
    },
    [openEditorAction, runSilentAction],
  );

  const openHistory = useCallback(() => {
    setHistoryOpen(true);
    setSettingsOpen(false);
    setConfirmClearHistory(false);
    setHistoryError("");
    void refreshHistory(true);
  }, [refreshHistory]);

  const openSettings = useCallback(() => {
    setSettingsOpen(true);
    setHistoryOpen(false);
  }, []);

  const loadHistoryItem = useCallback(
    async (entry: HistoryEntry) => {
      if (historyBusyId) {
        return;
      }
      setHistoryBusyId(entry.id);
      try {
        const bytes = await readHistoryImage(entry);
        const bitmap = await createImageBitmap(
          new Blob([new Uint8Array(bytes).buffer], { type: "image/png" }),
        );
        const nextImage: LoadedImage = {
          bitmap,
          width: entry.width,
          height: entry.height,
          pngBytes: bytes,
        };
        clearHideTimer();
        lastSilentOutputRef.current = null;
        scanRequestRef.current += 1;
        setScanState("idle");
        setScanMessage("");
        setCandidates([]);
        setHoveredCandidateId(null);
        dispatch({ type: "reset" });
        setImage(nextImage);
        setSelectedId(null);
        setPending(null);
        setEmptyReason("idle");
        setHistoryOpen(false);
        isFitRef.current = true;
        window.requestAnimationFrame(() => {
          canvasRef.current?.focus({ preventScroll: true });
        });
      } catch (error) {
        console.error("载入历史原图失败：", error);
        showNotice({
          tone: "error",
          message: describeError(error, "历史原图读取失败。"),
        });
      } finally {
        setHistoryBusyId(null);
      }
    },
    [clearHideTimer, historyBusyId, showNotice],
  );

  const removeHistoryItem = useCallback(
    async (id: string) => {
      if (historyBusyId) {
        return;
      }
      setHistoryBusyId(id);
      try {
        await deleteHistoryEntry(id);
        await refreshHistory(true);
      } catch (error) {
        console.error("删除历史记录失败：", error);
        showNotice({
          tone: "error",
          message: describeError(error, "删除历史记录失败。"),
        });
      } finally {
        setHistoryBusyId(null);
      }
    },
    [historyBusyId, refreshHistory, showNotice],
  );

  const clearAllHistory = useCallback(async () => {
    try {
      await clearHistory();
      setConfirmClearHistory(false);
      await refreshHistory(true);
      showNotice({ tone: "success", message: "已清空全部历史记录" });
    } catch (error) {
      console.error("清空历史记录失败：", error);
      showNotice({
        tone: "error",
        message: describeError(error, "清空历史记录失败。"),
      });
    }
  }, [refreshHistory, showNotice]);

  const copyAndClose = useCallback(async () => {
    if (
      !image ||
      pending ||
      readInFlightRef.current ||
      actionRef.current !== "idle" ||
      scanState !== "idle" ||
      silentProcessing ||
      !settingsLoadedRef.current
    ) {
      return;
    }

    actionRef.current = "copying";
    setBusy("copying");
    setNotice(null);
    clearHideTimer();

    try {
      const output = renderRedactedCanvas(image.bitmap, redactions);
      const pngBlob = await canvasToPngBlob(output);
      const pngBytes = new Uint8Array(await pngBlob.arrayBuffer());
      await writeImage(pngBytes);

      try {
        await recordHistory(
          image.pngBytes,
          image.width,
          image.height,
          redactions.length,
          settingsRef.current,
        );
        void refreshHistory(false);
      } catch (error) {
        console.warn("记录原图历史失败：", error);
      }

      showNotice({ tone: "success", message: "已复制" });
      scheduleAutoHide();
    } catch (error) {
      console.error("复制打码图片失败：", error);
      showNotice({
        tone: "error",
        message: describeError(error, "复制失败，请重试。"),
      });
    } finally {
      actionRef.current = "idle";
      setBusy("idle");
    }
  }, [
    clearHideTimer,
    image,
    pending,
    redactions,
    refreshHistory,
    scanState,
    scheduleAutoHide,
    showNotice,
    silentProcessing,
  ]);

  const savePng = useCallback(async () => {
    if (
      !image ||
      pending ||
      readInFlightRef.current ||
      actionRef.current !== "idle" ||
      scanState !== "idle" ||
      silentProcessing ||
      !settingsLoadedRef.current
    ) {
      return;
    }

    actionRef.current = "saving";
    setBusy("saving");
    setNotice(null);

    try {
      const path = await save({
        title: translateText("保存已打码的 PNG", language),
        defaultPath: createPngFileName(),
        filters: [
          { name: translateText("PNG 图片", language), extensions: ["png"] },
        ],
      });

      if (!path) {
        return;
      }

      const output = renderRedactedCanvas(image.bitmap, redactions);
      const pngBlob = await canvasToPngBlob(output);
      const pngBytes = new Uint8Array(await pngBlob.arrayBuffer());
      await writeFile(path, pngBytes);
      showNotice({ tone: "success", message: "已保存 PNG" });
    } catch (error) {
      console.error("保存打码图片失败：", error);
      showNotice({
        tone: "error",
        message: describeError(error, "保存失败，请更换位置后重试。"),
      });
    } finally {
      actionRef.current = "idle";
      setBusy("idle");
    }
  }, [
    image,
    pending,
    redactions,
    scanState,
    showNotice,
    silentProcessing,
  ]);

  const fitView = useCallback(() => {
    if (!image || viewport.width < 1 || viewport.height < 1) {
      return;
    }
    const fit = computeFitView(
      image.width,
      image.height,
      viewport.width,
      viewport.height,
    );
    setView(fit.zoom, fit.pan, true);
  }, [image, setView, viewport.height, viewport.width]);

  const showActualSize = useCallback(() => {
    if (!image || viewport.width < 1 || viewport.height < 1) {
      return;
    }
    setView(
      1,
      centerPan(
        image.width,
        image.height,
        1,
        viewport.width,
        viewport.height,
      ),
      false,
    );
  }, [image, setView, viewport.height, viewport.width]);

  const undo = useCallback(() => {
    dispatch({ type: "undo" });
    setSelectedId(null);
    setPending(null);
  }, []);

  const redo = useCallback(() => {
    dispatch({ type: "redo" });
    setSelectedId(null);
    setPending(null);
  }, []);

  const clearAll = useCallback(() => {
    if (history.present.length === 0) {
      return;
    }
    dispatch({ type: "clear" });
    setSelectedId(null);
    setPending(null);
  }, [history.present.length]);

  const deleteSelected = useCallback(() => {
    if (!selectedId) {
      return;
    }
    dispatch({ type: "delete", id: selectedId });
    setSelectedId(null);
  }, [selectedId]);

  useEffect(() => {
    const element = viewportRef.current;
    if (!element) {
      return;
    }

    const measure = () => {
      const bounds = element.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const next = {
        width: Math.max(1, Math.round(bounds.width)),
        height: Math.max(1, Math.round(bounds.height)),
        dpr,
      };
      setViewport((current) =>
        current.width === next.width &&
        current.height === next.height &&
        current.dpr === next.dpr
          ? current
          : next,
      );
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  useEffect(() => {
    return () => {
      image?.bitmap.close();
    };
  }, [image]);

  useEffect(() => {
    if (!image) {
      lastImageRef.current = null;
      return;
    }
    if (viewport.width < 1 || viewport.height < 1) {
      return;
    }
    if (lastImageRef.current !== image) {
      lastImageRef.current = image;
      isFitRef.current = true;
      setSelectedId(null);
      setPending(null);
    }
    if (!isFitRef.current) {
      return;
    }
    const fit = computeFitView(
      image.width,
      image.height,
      viewport.width,
      viewport.height,
    );
    setView(fit.zoom, fit.pan, true);
  }, [image, setView, viewport]);

  useEffect(() => {
    if (!image) {
      setComposite(null);
      return;
    }

    let cancelled = false;
    const frame = window.requestAnimationFrame(() => {
      try {
        const previewRedactions = pending
          ? [
              ...history.present,
              {
                id: pendingIdRef.current ?? "__pending_preview",
                x: pending.x,
                y: pending.y,
                w: pending.w,
                h: pending.h,
                mode,
                ruleType: "manual" as const,
                source: "manual" as const,
              },
            ]
          : history.present;
        // Rasterize the preview at the display's device-pixel scale. drawScene
        // then blits this canvas 1:1, so replacement text is not resampled a
        // second time by the viewport zoom.
        const previewScale = Math.max(0.25, zoom * viewport.dpr);
        const next = renderRedactedCanvas(image.bitmap, previewRedactions, {
          scale: previewScale,
        });
        if (!cancelled) {
          setComposite(next);
        }
      } catch (error) {
        console.error("合成打码画面失败：", error);
        if (!cancelled) {
          showNotice({ tone: "error", message: "打码渲染失败，请重试。" });
        }
      }
    });

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frame);
    };
  }, [
    history.present,
    image,
    mode,
    pending,
    showNotice,
    viewport.dpr,
    zoom,
  ]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || viewport.width < 1 || viewport.height < 1) {
      return;
    }

    const frame = window.requestAnimationFrame(() => {
      if (!image) {
        clearCanvas(canvas, viewport);
        return;
      }
      drawScene({
        canvas,
        image,
        display: composite ?? image.bitmap,
        redactions,
        candidates,
        selectedId,
        pending,
        zoom,
        pan,
        viewport,
        language,
      });
    });

    return () => window.cancelAnimationFrame(frame);
  }, [
    candidates,
    composite,
    image,
    language,
    pan,
    pending,
    redactions,
    selectedId,
    viewport,
    zoom,
  ]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }

    const onWheel = (event: WheelEvent) => {
      const currentImage = imageRef.current;
      if (!currentImage) {
        return;
      }
      event.preventDefault();

      const bounds = canvas.getBoundingClientRect();
      if (bounds.width < 1 || bounds.height < 1) {
        return;
      }

      const delta =
        event.deltaMode === 1
          ? event.deltaY * 16
          : event.deltaMode === 2
            ? event.deltaY * 100
            : event.deltaY;
      if (delta === 0) {
        return;
      }

      const current = viewRef.current;
      const factor = Math.exp(
        -clamp(delta, -180, 180) * 0.0016,
      );
      const nextZoom = clamp(
        current.zoom * factor,
        MIN_ZOOM,
        MAX_ZOOM,
      );
      if (Math.abs(nextZoom - current.zoom) < 0.001) {
        return;
      }

      const screenX = event.clientX - bounds.left;
      const screenY = event.clientY - bounds.top;
      const ratio = nextZoom / current.zoom;
      const nextPan = clampPanFor(
        {
          x: screenX - (screenX - current.pan.x) * ratio,
          y: screenY - (screenY - current.pan.y) * ratio,
        },
        nextZoom,
        currentImage.width,
        currentImage.height,
        bounds.width,
        bounds.height,
      );

      viewRef.current = { zoom: nextZoom, pan: nextPan };
      isFitRef.current = false;
      setZoom(nextZoom);
      setPan(nextPan);
    };

    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, []);

  useEffect(() => {
    let disposed = false;
    let stopHotkey: (() => void) | undefined;
    let stopSettings: (() => void) | undefined;

    void listen<string>(HOTKEY_EVENT, (event) => {
      if (!disposed) {
        handleShortcut(event.payload || "primary");
      }
    })
      .then((stopListening) => {
        if (disposed) {
          stopListening();
        } else {
          stopHotkey = stopListening;
        }
      })
      .catch((error) => {
        console.error("注册快捷键事件监听失败：", error);
      });

    void listen(SETTINGS_EVENT, () => {
      if (!disposed) {
        setHistoryOpen(false);
        setSettingsOpen(true);
      }
    })
      .then((stopListening) => {
        if (disposed) {
          stopListening();
        } else {
          stopSettings = stopListening;
        }
      })
      .catch((error) => {
        console.error("注册托盘设置事件监听失败：", error);
      });

    return () => {
      disposed = true;
      stopHotkey?.();
      stopSettings?.();
    };
  }, [handleShortcut]);

  useEffect(() => {
    let cancelled = false;
    void loadSettings()
      .then((next) => {
        if (!cancelled) {
          settingsRef.current = next;
          settingsLoadedRef.current = true;
          setSettings(next);
          setMode(next.silentMode);
          setSettingsReady(true);
        }
      })
      .catch((error) => {
        console.error("初始化设置失败：", error);
        if (!cancelled) {
          settingsLoadedRef.current = true;
          setSettingsReady(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const title = language === "zh" ? "墨隐 InkVeil" : "InkVeil";
    void getCurrentWindow()
      .setTitle(title)
      .catch((error) => {
        console.warn("设置窗口标题失败：", error);
      });
  }, [language]);

  useEffect(() => {
    if (!settingsReady) {
      return;
    }
    let cancelled = false;
    void isAutostartEnabled()
      .then((actual) => {
        if (cancelled || actual === settings.autoStart) {
          return;
        }
        return settings.autoStart ? enableAutostart() : disableAutostart();
      })
      .catch((error) => {
        console.warn("同步开机自启动状态失败：", error);
      });
    return () => {
      cancelled = true;
    };
  }, [settings.autoStart, settingsReady]);

  useEffect(() => {
    if (!settingsReady) {
      return;
    }
    void refreshHistory(true);
    const timer = window.setInterval(() => {
      void refreshHistory(false);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [refreshHistory, settings.historyRetention, settingsReady]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (panelOpen) {
        if (event.key === "Escape") {
          event.preventDefault();
          setSettingsOpen(false);
          setHistoryOpen(false);
          setConfirmClearHistory(false);
        }
        return;
      }

      if (isTypingTarget(event.target)) {
        return;
      }

      const modified = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();

      if (modified) {
        if (key === "z") {
          event.preventDefault();
          if (event.shiftKey) {
            redo();
          } else {
            undo();
          }
          return;
        }
        if (key === "y") {
          event.preventDefault();
          redo();
          return;
        }
        if (event.key === "0") {
          event.preventDefault();
          fitView();
          return;
        }
        if (event.key === "1") {
          event.preventDefault();
          showActualSize();
          return;
        }
        return;
      }

      if (event.altKey) {
        return;
      }

      if (key === "s") {
        event.preventDefault();
        void scanImage();
        return;
      }

      if (event.code === "Space" || event.key === " ") {
        if (isInteractiveTarget(event.target)) {
          return;
        }
        event.preventDefault();
        if (!spaceDownRef.current) {
          spaceDownRef.current = true;
          setSpaceDown(true);
        }
        return;
      }

      if (event.key === "Escape") {
        event.preventDefault();
        void hideWindow();
        return;
      }

      if (event.key === "Enter") {
        event.preventDefault();
        void copyAndClose();
        return;
      }

      if (
        event.key === "Delete" ||
        event.key === "Backspace"
      ) {
        if (selectedId) {
          event.preventDefault();
          deleteSelected();
        }
        return;
      }

      const nextMode = REDACTION_MODES.find(
        (item) => item.key === event.key,
      )?.id;
      if (nextMode) {
        event.preventDefault();
        setMode(nextMode);
      }
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === "Space" || event.key === " ") {
        spaceDownRef.current = false;
        setSpaceDown(false);
      }
    };

    const onBlur = () => {
      spaceDownRef.current = false;
      setSpaceDown(false);
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [
    copyAndClose,
    deleteSelected,
    fitView,
    hideWindow,
    panelOpen,
    redo,
    scanImage,
    selectedId,
    showActualSize,
    undo,
  ]);

  useEffect(() => {
    return () => {
      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
      }
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (selectedId && !redactions.some((redaction) => redaction.id === selectedId)) {
      setSelectedId(null);
    }
  }, [redactions, selectedId]);

  const screenPointFromEvent = (
    event: ReactPointerEvent<HTMLCanvasElement>,
  ): { point: Point; bounds: DOMRect } => {
    const bounds = event.currentTarget.getBoundingClientRect();
    return {
      bounds,
      point: {
        x: event.clientX - bounds.left,
        y: event.clientY - bounds.top,
      },
    };
  };

  const imagePointFromScreen = (point: Point): Point => ({
    x: (point.x - pan.x) / zoom,
    y: (point.y - pan.y) / zoom,
  });

  const updatePending = (start: Point, currentScreen: Point) => {
    if (!image) {
      return;
    }
    const current = imagePointFromScreen(currentScreen);
    const left = clamp(Math.min(start.x, current.x), 0, image.width);
    const top = clamp(Math.min(start.y, current.y), 0, image.height);
    const right = clamp(Math.max(start.x, current.x), 0, image.width);
    const bottom = clamp(Math.max(start.y, current.y), 0, image.height);
    setPending({
      x: left,
      y: top,
      w: right - left,
      h: bottom - top,
    });
  };

  const handlePointerDown = (
    event: ReactPointerEvent<HTMLCanvasElement>,
  ) => {
    if (!image || actionsDisabled) {
      return;
    }
    if (event.button !== 0 && event.button !== 1) {
      return;
    }

    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    const { point } = screenPointFromEvent(event);
    const canvas = event.currentTarget;

    if (event.button === 1 || spaceDownRef.current) {
      try {
        canvas.setPointerCapture(event.pointerId);
      } catch {
        // Pointer capture is best-effort; the window-level events still work.
      }
      dragRef.current = {
        kind: "pan",
        pointerId: event.pointerId,
        startScreen: point,
        startPan: pan,
      };
      isFitRef.current = false;
      setIsPanning(true);
      return;
    }

    const imagePoint = imagePointFromScreen(point);
    if (
      imagePoint.x < 0 ||
      imagePoint.y < 0 ||
      imagePoint.x >= image.width ||
      imagePoint.y >= image.height
    ) {
      setSelectedId(null);
      return;
    }

    const candidate = findCandidateAt(candidates, imagePoint);
    if (candidate) {
      commitCandidate(candidate);
      return;
    }

    try {
      canvas.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is best-effort.
    }

    const hit = findRedactionAt(redactions, imagePoint);
    if (hit) {
      dragRef.current = {
        kind: "hit",
        pointerId: event.pointerId,
        id: hit,
        startScreen: point,
        startImage: imagePoint,
      };
    } else {
      pendingIdRef.current = makeRedactionId();
      dragRef.current = {
        kind: "select",
        pointerId: event.pointerId,
        startScreen: point,
        startImage: imagePoint,
      };
      setSelectedId(null);
      setPending(null);
    }
  };

  const handlePointerMove = (
    event: ReactPointerEvent<HTMLCanvasElement>,
  ) => {
    const drag = dragRef.current;
    if (!drag) {
      if (image && candidates.length > 0) {
        const { point } = screenPointFromEvent(event);
        const nextHovered = findCandidateAt(
          candidates,
          imagePointFromScreen(point),
        )?.id ?? null;
        setHoveredCandidateId((current) =>
          current === nextHovered ? current : nextHovered,
        );
      } else {
        setHoveredCandidateId((current) =>
          current === null ? current : null,
        );
      }
      return;
    }

    event.preventDefault();
    const { point, bounds } = screenPointFromEvent(event);

    if (drag.kind === "pan") {
      if (!image) {
        return;
      }
      const nextPan = clampPanFor(
        {
          x: drag.startPan.x + point.x - drag.startScreen.x,
          y: drag.startPan.y + point.y - drag.startScreen.y,
        },
        zoom,
        image.width,
        image.height,
        bounds.width,
        bounds.height,
      );
      viewRef.current = { zoom, pan: nextPan };
      setPan(nextPan);
      return;
    }

    if (drag.kind === "hit") {
      const distance = Math.hypot(
        point.x - drag.startScreen.x,
        point.y - drag.startScreen.y,
      );
      if (distance < DRAG_THRESHOLD) {
        return;
      }
      dragRef.current = {
        kind: "select",
        pointerId: drag.pointerId,
        startScreen: drag.startScreen,
        startImage: drag.startImage,
      };
      setSelectedId(null);
      updatePending(drag.startImage, point);
      return;
    }

    updatePending(drag.startImage, point);
  };

  const releasePointerCapture = (
    canvas: HTMLCanvasElement,
    pointerId: number,
  ) => {
    try {
      if (canvas.hasPointerCapture(pointerId)) {
        canvas.releasePointerCapture(pointerId);
      }
    } catch {
      // Nothing to release.
    }
  };

  const handlePointerUp = (
    event: ReactPointerEvent<HTMLCanvasElement>,
  ) => {
    const drag = dragRef.current;
    if (!drag) {
      return;
    }

    const { point } = screenPointFromEvent(event);
    dragRef.current = null;
    releasePointerCapture(event.currentTarget, event.pointerId);

    if (drag.kind === "pan") {
      setIsPanning(false);
      return;
    }

    setIsPanning(false);

    if (drag.kind === "hit") {
      setSelectedId(drag.id);
      setPending(null);
      return;
    }

    if (!image) {
      setPending(null);
      return;
    }

    const currentImagePoint = imagePointFromScreen(point);
    const raw = makePendingRect(
      drag.startImage,
      currentImagePoint,
      image.width,
      image.height,
    );
    setPending(null);
    const rect = finalizeRedactionRect(raw);
    if (!rect) {
      setSelectedId(null);
      return;
    }

    const redaction: Redaction = {
      id: pendingIdRef.current ?? makeRedactionId(),
      x: rect.x,
      y: rect.y,
      w: rect.w,
      h: rect.h,
      mode,
      ruleType: "manual",
      source: "manual",
    };
    dispatch({ type: "add", redaction });
    setSelectedId(redaction.id);
  };

  const handlePointerCancel = (
    event: ReactPointerEvent<HTMLCanvasElement>,
  ) => {
    const drag = dragRef.current;
    if (!drag) {
      return;
    }
    dragRef.current = null;
    releasePointerCapture(event.currentTarget, drag.pointerId);
    setPending(null);
    setIsPanning(false);
  };

  const handleLostPointerCapture = (
    event: ReactPointerEvent<HTMLCanvasElement>,
  ) => {
    if (!dragRef.current) {
      return;
    }
    dragRef.current = null;
    setPending(null);
    setIsPanning(false);
    releasePointerCapture(event.currentTarget, event.pointerId);
  };

  const handleContextMenu = (
    event: ReactMouseEvent<HTMLCanvasElement>,
  ) => {
    event.preventDefault();
    if (!image) {
      return;
    }
    const bounds = event.currentTarget.getBoundingClientRect();
    const imagePoint = imagePointFromScreen({
      x: event.clientX - bounds.left,
      y: event.clientY - bounds.top,
    });
    const candidate = findCandidateAt(candidates, imagePoint);
    if (candidate) {
      removeCandidate(candidate.id);
      return;
    }
    const hit = findRedactionAt(
      redactions,
      imagePoint,
      Math.ceil(10 / Math.max(0.1, zoom)),
    );
    if (hit) {
      dispatch({ type: "delete", id: hit });
      setSelectedId(null);
      setPending(null);
      setScanMessage("已撤销这一处打码。");
      return;
    }
    if (!canUndo) {
      setScanMessage("没有可撤销的操作。");
      return;
    }
    undo();
    setScanMessage("已撤销上一步操作。");
  };

  return (
    <div
      key={language}
      className="flex h-dvh min-h-0 flex-col overflow-hidden bg-[#F1F5F9] text-slate-900"
    >
      <header className="flex h-[52px] shrink-0 items-center gap-2 border-b border-slate-200 bg-white px-3">
        <div className="flex shrink-0 items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-md bg-slate-900 text-white">
            <ShieldIcon className="h-4 w-4" />
          </div>
          <span className="flex items-baseline gap-1.5 max-[1050px]:hidden">
            <span className="text-[15px] font-bold tracking-[0.06em] text-slate-900">
              {language === "zh" ? "墨隐" : "InkVeil"}
            </span>
            <span className="text-[9px] font-semibold tracking-[0.18em] text-slate-400">
              {language === "zh" ? "INKVEIL" : "PRIVACY"}
            </span>
          </span>
        </div>

        <div className="mx-1 h-6 w-px shrink-0 bg-slate-200 max-[1050px]:hidden" />

        <div
          role="group"
          aria-label="打码模式"
          className="flex shrink-0 items-center gap-1 rounded-xl bg-[#F1F5F9] p-1"
        >
          {REDACTION_MODES.map((item) => {
            const active = mode === item.id;
            const ModeIcon = MODE_ICONS[item.id];
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={active}
                aria-label={`${item.fullLabel}，快捷键 ${item.key}`}
                title={`${item.fullLabel} (${item.key}) · ${item.hint}`}
                onClick={() => setMode(item.id)}
                disabled={actionsDisabled}
                className={`flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-semibold transition-all duration-150 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-600 disabled:opacity-100 ${
                  active
                    ? "bg-white text-slate-900 shadow-[0_1px_3px_rgba(15,23,42,0.12),0_1px_1px_rgba(15,23,42,0.05)] ring-1 ring-slate-200/70"
                    : "text-slate-600 hover:bg-white/70 hover:text-slate-900"
                }`}
              >
                <ModeIcon
                  className={`h-[15px] w-[15px] shrink-0 ${
                    active ? "text-slate-900" : "text-slate-500"
                  }`}
                  strokeWidth={2.1}
                />
                <span className="hidden min-[1280px]:inline">{item.label}</span>
                {active && (
                  <span className="hidden min-[980px]:inline min-[1280px]:hidden">
                    {item.label}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={undo}
            disabled={!canUndo || actionsDisabled}
            title="撤销 (Ctrl+Z)"
            aria-label="撤销"
            className="flex h-8 items-center gap-1.5 rounded px-2 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-100 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-600 disabled:opacity-100"
          >
            <UndoIcon className="h-4 w-4" />
            <span className="max-[1050px]:hidden">撤销</span>
          </button>
          <button
            type="button"
            onClick={redo}
            disabled={!canRedo || actionsDisabled}
            title="重做 (Ctrl+Y)"
            aria-label="重做"
            className="flex h-8 w-8 items-center justify-center rounded text-slate-700 transition-colors hover:bg-slate-100 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-600 disabled:opacity-100"
          >
            <RedoIcon className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={clearAll}
            disabled={redactions.length === 0 || actionsDisabled}
            title="清空全部打码 (可撤销)"
            aria-label="清空全部打码"
            className="flex h-8 items-center gap-1.5 rounded px-2 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-100 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-600 disabled:opacity-100"
          >
            <TrashIcon className="h-4 w-4" />
            <span className="max-[1050px]:hidden">清空</span>
          </button>
        </div>

        <div className="min-w-0 flex-1" />

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => void loadClipboard()}
            disabled={readDisabled}
            title="读取剪贴板中的截图"
            aria-label="读取剪贴板"
            className="flex h-[34px] items-center gap-1.5 rounded-lg border border-slate-300/90 bg-white px-2.5 text-sm font-semibold text-slate-900 shadow-sm transition-all hover:border-slate-400 hover:bg-white hover:shadow disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-600 disabled:opacity-100"
          >
            {isReading ? (
              <LoaderCircle className="h-4 w-4 animate-spin text-slate-800" />
            ) : (
              <ClipboardIcon className="h-4 w-4" />
            )}
            <span
              className={
                language === "zh" ? "max-[980px]:hidden" : "max-[1150px]:hidden"
              }
            >
              {isReading ? "读取中…" : "读取剪贴板"}
            </span>
          </button>

          <button
            type="button"
            onClick={() => void savePng()}
            disabled={exportDisabled}
            title="保存为本地 PNG"
            aria-label="保存 PNG"
            className="flex h-[34px] items-center gap-1.5 rounded-lg border border-slate-300/90 bg-white px-2.5 text-sm font-semibold text-slate-900 shadow-sm transition-all hover:border-slate-400 hover:bg-white hover:shadow disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-600 disabled:opacity-100"
          >
            {busy === "saving" ? (
              <LoaderCircle className="h-4 w-4 animate-spin text-slate-800" />
            ) : (
              <DownloadIcon className="h-4 w-4" />
            )}
            <span
              className={
                language === "zh" ? "max-[980px]:hidden" : "max-[1150px]:hidden"
              }
            >
              {busy === "saving" ? "保存中…" : "保存 PNG"}
            </span>
          </button>

          <button
            type="button"
            onClick={() => void copyAndClose()}
            disabled={exportDisabled}
            title="复制高清打码图并隐藏窗口 (Enter)"
            aria-label="复制并关闭"
            className={`flex h-[34px] items-center gap-1.5 rounded-lg px-3 text-sm font-bold transition-all duration-150 ${
              exportDisabled
                ? "cursor-not-allowed bg-slate-100 text-slate-600"
                : "bg-[#0F172A] text-white shadow-[0_1px_2px_rgba(15,23,42,0.2)] hover:bg-[#1E293B]"
            }`}
          >
            {busy === "copying" ? (
              <LoaderCircle className={`h-4 w-4 animate-spin ${exportDisabled ? "text-slate-600" : "text-white"}`} />
            ) : (
              <CopyIcon className="h-4 w-4" />
            )}
            <span
              className={
                language === "zh" ? "max-[980px]:hidden" : "max-[1150px]:hidden"
              }
            >
              {busy === "copying" ? "复制中…" : "复制并关闭"}
            </span>
            {image && !exportDisabled && (
              <kbd className="hidden h-[18px] min-w-[22px] items-center justify-center rounded-md border border-white/20 bg-white/10 px-1 text-[13px] font-semibold text-white/90 min-[1050px]:flex">
                ↵
              </kbd>
            )}
          </button>

          <div className="mx-0.5 h-6 w-px bg-slate-200" />

          <button
            type="button"
            onClick={openHistory}
            disabled={silentProcessing}
            title="历史记录：重新载入复制过的原图"
            aria-label="历史记录"
            aria-pressed={historyOpen}
            className={`relative flex h-[34px] items-center justify-center gap-1.5 rounded-lg border px-2 text-sm font-semibold shadow-sm transition-all ${
              historyOpen
                ? "border-[#2563EB] bg-[#EFF6FF] text-slate-900"
                : "border-slate-300 bg-white text-slate-900 hover:bg-slate-50"
            } disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-600 disabled:opacity-100`}
          >
            <HistoryIcon className="h-4 w-4" />
            <span className="hidden min-[1060px]:inline">历史</span>
            {historyItems.length > 0 && (
              <span className="absolute -right-1.5 -top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-[#0F172A] px-1 text-[10px] font-bold text-white">
                {historyItems.length}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={openSettings}
            disabled={silentProcessing}
            title="设置"
            aria-label="设置"
            aria-pressed={settingsOpen}
            className={`flex h-[34px] items-center justify-center gap-1.5 rounded-lg border px-2 text-sm font-semibold shadow-sm transition-all ${
              settingsOpen
                ? "border-[#2563EB] bg-[#EFF6FF] text-slate-900"
                : "border-slate-300 bg-white text-slate-900 hover:bg-slate-50"
            } disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-600 disabled:opacity-100`}
          >
            <SettingsIcon className="h-4 w-4" />
            <span className="hidden min-[1060px]:inline">设置</span>
          </button>
        </div>
      </header>

      <section
        aria-label="智能扫描"
        aria-busy={isScanning}
        className="flex min-h-[44px] shrink-0 items-center gap-2 border-b border-slate-200 bg-[#F8FAFC] px-3 py-1.5"
      >
        <button
          type="button"
          onClick={() => void scanImage()}
          disabled={!image || actionsDisabled || isScanning}
          aria-label={isScanning ? "正在扫描敏感信息" : "智能扫描敏感信息"}
          title="扫描截图中的密钥、Token、IP、邮箱、手机号和用户名路径 (S)"
          className={`flex h-8 shrink-0 items-center gap-2 rounded-md px-2.5 text-sm font-bold transition-colors ${
            isScanning
              ? "cursor-wait bg-slate-900 text-white"
              : "bg-slate-900 text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-700 disabled:opacity-100"
          }`}
        >
          {isScanning ? (
            <LoaderCircle className="h-4 w-4 animate-spin text-white" />
          ) : (
            <ScanIcon className="h-4 w-4 text-amber-300" />
          )}
          <span>{isScanning ? "扫描中…" : candidates.length > 0 ? "重新扫描" : "智能扫描"}</span>
          {!isScanning && image && (
            <kbd className="flex h-[18px] items-center rounded border border-white/25 bg-white/15 px-1 text-[12px] font-semibold text-white">
              S
            </kbd>
          )}
        </button>

        <div
          className="min-w-0 flex-1 truncate text-[13px] font-medium text-slate-700"
          aria-live="polite"
          title={scanMessage || undefined}
        >
          {scanMessage ||
            (image
              ? "检测截图中的密钥、Token、IP、邮箱、手机号和用户名路径。"
              : "载入截图后即可检查敏感信息。")}
        </div>

        {candidates.length > 0 && (
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={commitAllCandidates}
              className="flex h-8 items-center gap-1.5 rounded-md bg-[#B91C1C] px-3 text-sm font-bold text-white transition-colors hover:bg-[#991B1B]"
              title="把全部候选框转为当前模式的正式打码，可一次撤销"
            >
              <CheckIcon className="h-4 w-4" />
              <span>
                {language === "zh"
                  ? `一键全码 (${candidates.length})`
                  : `Redact all (${candidates.length})`}
              </span>
            </button>
            <button
              type="button"
              onClick={clearCandidates}
              className="flex h-8 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 text-[13px] font-semibold text-slate-700 transition-colors hover:bg-slate-50"
              title="清除全部候选框"
            >
              <XIcon className="h-3.5 w-3.5" />
              <span>清除建议</span>
            </button>
          </div>
        )}
      </section>

      <main
        className="relative min-h-0 flex-1 bg-[#F1F5F9] p-2"
        aria-busy={isReading || busy !== "idle" || isScanning}
      >
        <div
          ref={viewportRef}
          className="relative h-full w-full overflow-hidden"
        >
          <canvas
            ref={canvasRef}
            tabIndex={0}
            aria-label="剪贴板截图打码画布"
            className="interaction-canvas block h-full w-full select-none touch-none"
            style={{ cursor }}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerCancel}
            onLostPointerCapture={handleLostPointerCapture}
            onPointerLeave={() => setHoveredCandidateId(null)}
            onAuxClick={(event) => event.preventDefault()}
            onContextMenu={handleContextMenu}
          />

          {isScanning && (
            <div
              className="pointer-events-none absolute inset-0 overflow-hidden"
              aria-hidden="true"
            >
              <div className="scan-sweep" />
            </div>
          )}

          {!image && (
            <EmptyState
              isReading={isReading}
              reason={emptyReason}
              disabled={actionsDisabled}
              onRead={() => void loadClipboard()}
            />
          )}

          {selectedRedaction && !pending && (
            <div className="fade-up pointer-events-none absolute bottom-3 left-3 flex items-center gap-2 rounded-xl border border-slate-200/90 bg-white/95 px-2.5 py-1.5 shadow-md backdrop-blur-sm">
              <span className="text-[13px] font-semibold text-slate-900">
                已选中打码框
              </span>
              <kbd className="rounded border border-slate-300 bg-slate-50 px-1.5 py-0.5 text-[12px] font-semibold text-slate-700">
                Delete
              </kbd>
              <span className="text-[12px] font-medium text-slate-700">
                删除
              </span>
            </div>
          )}

          {image && (
            <div className="fade-up absolute bottom-3 right-3 flex items-center gap-1 rounded-xl border border-slate-200/90 bg-white/95 p-1 shadow-md backdrop-blur-sm">
              <span className="px-2 text-sm font-bold text-slate-900">
                {zoomPercent}%
              </span>
              <span className="h-4 w-px bg-slate-200" />
              <button
                type="button"
                onClick={fitView}
                title="适应窗口 (Ctrl+0)"
                aria-label="适应窗口"
                className="flex h-7 items-center gap-1.5 rounded px-2 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-100"
              >
                <FitIcon className="h-4 w-4" />
                <span>适应</span>
                <kbd className="hidden rounded border border-slate-300 bg-slate-50 px-1 text-[12px] font-semibold text-slate-700 min-[880px]:inline">
                  Ctrl 0
                </kbd>
              </button>
              <button
                type="button"
                onClick={showActualSize}
                title="1:1 原图尺寸 (Ctrl+1)"
                aria-label="1:1 原图尺寸"
                className="flex h-7 items-center gap-1.5 rounded px-2 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-100"
              >
                <span>1:1</span>
                <kbd className="hidden rounded border border-slate-300 bg-slate-50 px-1 text-[12px] font-semibold text-slate-700 min-[880px]:inline">
                  Ctrl 1
                </kbd>
              </button>
            </div>
          )}

          {notice && <Toast notice={notice} />}
        </div>
      </main>

      <HistoryDrawer
        open={historyOpen}
        items={historyItems}
        loading={historyLoading}
        error={historyError}
        busyId={historyBusyId}
        confirmClear={confirmClearHistory}
        language={language}
        onClose={() => setHistoryOpen(false)}
        onRefresh={() => void refreshHistory(true)}
        onSelect={(entry) => void loadHistoryItem(entry)}
        onDelete={(id) => void removeHistoryItem(id)}
        onRequestClear={() => setConfirmClearHistory(true)}
        onCancelClear={() => setConfirmClearHistory(false)}
        onClear={() => void clearAllHistory()}
      />

      <SettingsDrawer
        open={settingsOpen}
        settings={settings}
        onChange={updateSettings}
        onClose={() => setSettingsOpen(false)}
      />
    </div>
  );
}

function SideDrawer({
  open,
  title,
  eyebrow,
  eyebrowInline = false,
  surfaceClassName = "bg-white",
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  eyebrow: string;
  eyebrowInline?: boolean;
  surfaceClassName?: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <div
      className={`fixed inset-0 z-40 flex justify-end transition-opacity duration-200 ease-out ${
        open ? "pointer-events-auto opacity-100" : "pointer-events-none opacity-0"
      }`}
      aria-hidden={!open}
    >
      <button
        type="button"
        aria-label="关闭面板"
        onClick={onClose}
        tabIndex={open ? 0 : -1}
        className={`absolute inset-0 cursor-default bg-slate-950/30 transition-opacity duration-200 ease-out ${
          open ? "opacity-100" : "opacity-0"
        }`}
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={title}
        inert={!open}
        className={`relative flex h-full w-full max-w-[384px] flex-col border-l border-slate-200 ${surfaceClassName} shadow-2xl transition-transform duration-200 ease-out ${
          open ? "translate-x-0" : "translate-x-full"
        }`}
      >
        <header className="sticky top-0 z-10 flex shrink-0 items-center justify-between gap-3 border-b border-[#E2E8F0] bg-white px-4 py-3.5">
          {eyebrowInline ? (
            <div className="flex min-w-0 items-center gap-2">
              <h2 className="truncate text-[16px] font-bold text-slate-900">
                {title}
              </h2>
              {eyebrow ? (
                <span className="shrink-0 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
                  {eyebrow}
                </span>
              ) : null}
            </div>
          ) : (
            <div className="min-w-0">
              <div className="text-[12px] font-bold uppercase tracking-[0.16em] text-slate-600">
                {eyebrow}
              </div>
              <h2 className="mt-0.5 truncate text-[18px] font-bold text-slate-900">
                {title}
              </h2>
            </div>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            title="关闭"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-slate-300 bg-white text-slate-700 transition-colors hover:bg-slate-100"
          >
            <XIcon className="h-4 w-4" />
          </button>
        </header>
        <div className="settings-scroll min-h-0 flex-1 overflow-y-auto">
          {children}
        </div>
      </aside>
    </div>
  );
}

function HistoryDrawer({
  open,
  items,
  loading,
  error,
  busyId,
  confirmClear,
  language,
  onClose,
  onRefresh,
  onSelect,
  onDelete,
  onRequestClear,
  onCancelClear,
  onClear,
}: {
  open: boolean;
  items: HistoryViewItem[];
  loading: boolean;
  error: string;
  busyId: string | null;
  confirmClear: boolean;
  language: "zh" | "en";
  onClose: () => void;
  onRefresh: () => void;
  onSelect: (entry: HistoryEntry) => void;
  onDelete: (id: string) => void;
  onRequestClear: () => void;
  onCancelClear: () => void;
  onClear: () => void;
}) {
  return (
    <SideDrawer
      open={open}
      title="历史记录"
      eyebrow="仅保存在本机"
      onClose={onClose}
    >
      <div className="space-y-4 px-5 py-4">
        <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-[13px] leading-5 text-amber-900">
          这里保存的是打码前的原图，可能仍含敏感信息，仅存于本机应用数据目录。
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-semibold text-slate-700">
            {items.length > 0 ? `已保存 ${items.length} 张原图` : "尚未保存原图"}
          </span>
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="flex h-8 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-600"
            title="刷新历史"
          >
            {loading ? <LoaderCircle className="h-4 w-4 animate-spin text-slate-700" /> : <HistoryIcon className="h-3.5 w-3.5" />}
            刷新
          </button>
        </div>

        {error && (
          <div className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-[13px] text-red-800">
            {error}
          </div>
        )}

        {!confirmClear ? (
          <button
            type="button"
            onClick={onRequestClear}
            disabled={items.length === 0 || loading}
            className="flex h-9 w-full items-center justify-center gap-1.5 rounded-md border border-red-300 bg-white text-sm font-bold text-red-700 transition-colors hover:bg-red-50 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-600"
          >
            <TrashIcon className="h-4 w-4" />
            清空全部历史
          </button>
        ) : (
          <div className="rounded-md border border-red-300 bg-red-50 p-3" role="alert">
            <p className="text-sm font-bold text-red-900">
              确定清空全部历史？
            </p>
            <p className="mt-1 text-[13px] leading-5 text-red-800">
              所有本地原图 PNG 和索引会被彻底删除，无法恢复。
            </p>
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                onClick={onClear}
                className="h-8 flex-1 rounded-md bg-[#B91C1C] text-sm font-bold text-white hover:bg-[#991B1B]"
              >
                确认清空
              </button>
              <button
                type="button"
                onClick={onCancelClear}
                className="h-8 flex-1 rounded-md border border-red-300 bg-white text-sm font-bold text-red-800 hover:bg-red-100"
              >
                取消
              </button>
            </div>
          </div>
        )}

        {loading && items.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-12 text-sm font-semibold text-slate-700">
            <LoaderCircle className="h-4 w-4 animate-spin text-slate-700" />
            正在读取历史…
          </div>
        ) : items.length === 0 ? (
          <div className="rounded-md border border-dashed border-slate-300 bg-slate-50 px-4 py-10 text-center">
            <HistoryIcon className="mx-auto h-7 w-7 text-slate-500" />
            <p className="mt-3 text-sm font-bold text-slate-900">
              还没有复制过打码图
            </p>
            <p className="mt-1 text-[13px] leading-5 text-slate-700">
              只有实际复制输出时，才会保存打码前的原图。
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            {items.map(({ entry, thumbnail }) => (
              <div
                key={entry.id}
                className="flex items-stretch gap-1 rounded-lg border border-slate-200 bg-white p-1.5 transition-colors hover:border-slate-300"
              >
                <button
                  type="button"
                  onClick={() => onSelect(entry)}
                  disabled={busyId !== null}
                  className="flex min-w-0 flex-1 items-center gap-2.5 rounded-md p-1 text-left transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
                  title="重新载入这张原图"
                >
                  <span className="flex h-[58px] w-[86px] shrink-0 items-center justify-center overflow-hidden rounded border border-slate-200 bg-slate-100">
                    {thumbnail ? (
                      <img
                        src={thumbnail}
                        alt=""
                        draggable={false}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <HistoryIcon className="h-5 w-5 text-slate-500" />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-bold text-slate-900">
                      {formatHistoryTime(entry.createdAt)}
                    </span>
                    <span className="mt-0.5 block text-[13px] font-medium text-slate-700">
                      {entry.width} × {entry.height} px
                    </span>
                    <span className="mt-0.5 block text-[12px] font-semibold text-slate-600">
                      {language === "zh"
                        ? `上次打码 ${entry.redactedCount} 处`
                        : `Last redacted ${entry.redactedCount} ${
                            entry.redactedCount === 1 ? "item" : "items"
                          }`}
                    </span>
                  </span>
                  <ChevronRightIcon className="h-4 w-4 shrink-0 text-slate-500" />
                </button>
                <button
                  type="button"
                  onClick={() => onDelete(entry.id)}
                  disabled={busyId !== null}
                  aria-label="删除这条历史"
                  title="删除这条历史"
                  className="flex w-8 shrink-0 items-center justify-center rounded-md text-slate-600 transition-colors hover:bg-red-50 hover:text-red-700 disabled:cursor-not-allowed disabled:text-slate-400"
                >
                  {busyId === entry.id ? (
                    <LoaderCircle className="h-4 w-4 animate-spin text-slate-700" />
                  ) : (
                    <TrashIcon className="h-4 w-4" />
                  )}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </SideDrawer>
  );
}

function SettingsDrawer({
  open,
  settings,
  onChange,
  onClose,
}: {
  open: boolean;
  settings: AppSettings;
  onChange: (settings: AppSettings) => void;
  onClose: () => void;
}) {
  const setAltQMode = (altQMode: AltQMode) => {
    onChange({ ...settings, altQMode });
  };
  const setSilentMode = (silentMode: RedactionMode) => {
    onChange({ ...settings, silentMode });
  };
  const setLanguage = (language: AppSettings["language"]) => {
    onChange({ ...settings, language });
  };
  const setRetention = (historyRetention: HistoryRetention) => {
    onChange({ ...settings, historyRetention });
  };
  const [autoStartBusy, setAutoStartBusy] = useState(false);
  const [autoStartError, setAutoStartError] = useState("");
  const toggleAutoStart = async () => {
    if (autoStartBusy) {
      return;
    }
    const next = !settings.autoStart;
    setAutoStartBusy(true);
    setAutoStartError("");
    try {
      if (next) {
        await enableAutostart();
      } else {
        await disableAutostart();
      }
      onChange({ ...settings, autoStart: next });
    } catch (error) {
      console.error("设置开机自启动失败：", error);
      setAutoStartError("设置失败，请检查系统权限后重试。");
    } finally {
      setAutoStartBusy(false);
    }
  };
  const countLimit =
    settings.historyRetention.mode === "count"
      ? settings.historyRetention.limit
      : 10;
  const ageMinutes =
    settings.historyRetention.mode === "age"
      ? settings.historyRetention.minutes
      : 1440;
  const altQAction =
    settings.altQMode === "silent" ? "静默擦除并复制" : "打开编辑窗口";
  const inverseAction =
    settings.altQMode === "silent" ? "打开编辑窗口" : "静默擦除并复制";

  return (
    <SideDrawer
      open={open}
      title="设置"
      eyebrow="自动保存"
      eyebrowInline
      surfaceClassName="bg-[#F1F5F9]"
      onClose={onClose}
    >
      <div className="space-y-5 p-4">
        <section>
          <SettingsSectionLabel icon={KeyboardIcon} title="快捷键行为" />
          <div className="rounded-xl border border-slate-200/90 bg-white p-3.5 shadow-sm">
            <SegmentedControl
              ariaLabel="Alt+Q 快捷键行为"
              value={settings.altQMode}
              options={[
                { value: "silent", label: "静默擦除并复制" },
                { value: "editor", label: "打开编辑窗口" },
              ]}
              onChange={setAltQMode}
            />
            <div className="mt-3 space-y-2 border-t border-slate-100 pt-3">
              <ShortcutRow keys="Alt+Q" action={altQAction} />
              <ShortcutRow keys="Alt+Shift+Q" action={inverseAction} />
            </div>
          </div>
        </section>

        <section>
          <SettingsSectionLabel icon={PowerIcon} title="启动与常驻" />
          <div className="rounded-xl border border-slate-200/90 bg-white p-3.5 shadow-sm">
            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0">
                <p className="text-[13px] font-semibold text-slate-900">
                  开机自启动
                </p>
                <p className="mt-1 text-[12px] leading-5 text-slate-500">
                  登录系统后自动启动墨隐，快捷键随时可用。
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={settings.autoStart}
                aria-label="开机自启动"
                disabled={autoStartBusy}
                onClick={() => void toggleAutoStart()}
                className={`relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:cursor-wait disabled:opacity-60 ${
                  settings.autoStart ? "bg-slate-900" : "bg-slate-300"
                }`}
              >
                <span
                  className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow-sm transition-transform ${
                    settings.autoStart ? "translate-x-5" : "translate-x-0.5"
                  }`}
                />
              </button>
            </div>
            {autoStartError ? (
              <p className="mt-2 text-[12px] font-medium leading-5 text-red-600">
                {autoStartError}
              </p>
            ) : null}
          </div>
        </section>

        <section>
          <SettingsSectionLabel icon={SettingsIcon} title="语言" />
          <div className="rounded-xl border border-slate-200/90 bg-white p-3.5 shadow-sm">
            <SegmentedControl
              ariaLabel="界面语言"
              value={settings.language}
              options={LANGUAGE_OPTIONS}
              onChange={setLanguage}
            />
            <p className="mt-3 text-[13px] leading-5 text-[#334155]">
              默认跟随系统；切换后立即生效。
            </p>
          </div>
        </section>

        <section>
          <SettingsSectionLabel icon={SmartReplaceIcon} title="默认打码方式" />
          <div className="rounded-xl border border-slate-200/90 bg-white p-3.5 shadow-sm">
            <SegmentedControl
              ariaLabel="默认打码方式"
              value={settings.silentMode}
              options={REDACTION_MODES.map((option) => ({
                value: option.id,
                label: option.label,
              }))}
              onChange={setSilentMode}
            />
            <p className="mt-3 text-[13px] leading-5 text-[#334155]">
              {MODE_DESCRIPTIONS[settings.silentMode]}
            </p>
          </div>
        </section>

        <section>
          <SettingsSectionLabel icon={HistoryIcon} title="原图历史与隐私" />
          <div className="rounded-xl border border-slate-200/90 bg-white p-3.5 shadow-sm">
            <SegmentedControl
              ariaLabel="原图历史保留策略"
              value={settings.historyRetention.mode}
              options={[
                { value: "count", label: "按条数" },
                { value: "age", label: "按时间" },
                { value: "forever", label: "不删除" },
              ]}
              onChange={(nextMode) => {
                if (nextMode === "count") {
                  setRetention({ mode: "count", limit: countLimit });
                } else if (nextMode === "age") {
                  setRetention({ mode: "age", minutes: ageMinutes });
                } else {
                  setRetention({ mode: "forever" });
                }
              }}
            />
            <div className="mt-3 border-t border-[#F1F5F9] pt-3">
              {settings.historyRetention.mode === "count" ? (
                <RetentionPills
                  label="保留上限"
                  value={settings.historyRetention.limit}
                  options={[
                    { value: 5, label: "5 条" },
                    { value: 10, label: "10 条" },
                    { value: 20, label: "20 条" },
                    { value: 50, label: "50 条" },
                  ]}
                  onChange={(limit) => setRetention({ mode: "count", limit })}
                />
              ) : null}
              {settings.historyRetention.mode === "age" ? (
                <RetentionPills
                  label="保留时长"
                  value={settings.historyRetention.minutes}
                  options={[
                    { value: 15, label: "15 分" },
                    { value: 60, label: "1 小时" },
                    { value: 1440, label: "24 小时" },
                    { value: 10080, label: "7 天" },
                  ]}
                  onChange={(minutes) => setRetention({ mode: "age", minutes })}
                />
              ) : null}
              {settings.historyRetention.mode === "forever" ? (
                <p className="rounded-lg border border-amber-200 bg-[#FFFBEB] px-3 py-2 text-[13px] font-medium leading-5 text-[#92400E]">
                  原图含未打码敏感信息，仅存本机目录，请谨慎开启
                </p>
              ) : null}
            </div>
          </div>
        </section>

        <p className="px-1 text-[12px] font-medium leading-5 text-slate-600">
          设置会自动保存到本机应用数据目录，不会上传。
        </p>
      </div>
    </SideDrawer>
  );
}

function SettingsSectionLabel({
  icon: Icon,
  title,
}: {
  icon: LucideIcon;
  title: string;
}) {
  return (
    <div className="mb-2 flex items-center gap-1.5 px-0.5 text-[#334155]">
      <Icon className="h-3.5 w-3.5" />
      <h3 className="text-[13px] font-semibold">{title}</h3>
    </div>
  );
}

function SegmentedControl<T extends string | number>({
  value,
  options,
  onChange,
  ariaLabel,
}: {
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange: (value: T) => void;
  ariaLabel: string;
}) {
  return (
    <div
      className="flex gap-1 rounded-lg bg-[#F1F5F9] p-1"
      role="radiogroup"
      aria-label={ariaLabel}
    >
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(option.value)}
            className={`min-w-0 flex-1 rounded-md px-2 py-1.5 text-[14px] font-semibold leading-5 transition-all ${
              selected
                ? "bg-white text-slate-900 shadow-sm ring-1 ring-slate-200"
                : "text-slate-600 hover:bg-white/70 hover:text-slate-900"
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

function ShortcutRow({ keys, action }: { keys: string; action: string }) {
  return (
    <div className="flex items-center justify-between gap-3 text-[14px]">
      <kbd className="rounded-md border border-slate-300 bg-slate-50 px-1.5 py-0.5 font-mono text-[11px] font-bold text-slate-700 shadow-[0_1px_0_rgba(15,23,42,0.08)]">
        {keys}
      </kbd>
      <span className="text-right font-medium text-slate-800">{action}</span>
    </div>
  );
}

function RetentionPills({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: number;
  options: ReadonlyArray<{ value: number; label: string }>;
  onChange: (value: number) => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="text-[13px] font-medium text-[#334155]">{label}</span>
      <div className="flex items-center gap-1">
        {options.map((option) => {
          const selected = option.value === value;
          return (
            <button
              key={option.value}
              type="button"
              aria-pressed={selected}
              onClick={() => onChange(option.value)}
              className={`rounded-full border px-2.5 py-1 text-[13px] font-semibold transition-colors ${
                selected
                  ? "border-[#2563EB] bg-[#EFF6FF] text-[#1D4ED8]"
                  : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
              }`}
            >
              {option.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function formatHistoryTime(createdAt: string): string {
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) {
    return "未知时间";
  }
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

async function createHistoryThumbnail(
  entry: HistoryEntry,
): Promise<string | null> {
  try {
    const bytes = await readHistoryImage(entry);
    const bitmap = await createImageBitmap(
      new Blob([new Uint8Array(bytes).buffer], { type: "image/png" }),
    );
    const scale = Math.min(1, 180 / bitmap.width, 116 / bitmap.height);
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) {
      bitmap.close();
      return null;
    }
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0, width, height);
    const thumbnail = canvas.toDataURL("image/jpeg", 0.84);
    bitmap.close();
    return thumbnail;
  } catch (error) {
    console.warn("生成历史缩略图失败：", entry.filename, error);
    return null;
  }
}

function EmptyState({
  isReading,
  reason,
  disabled,
  onRead,
}: {
  isReading: boolean;
  reason: EmptyReason;
  disabled: boolean;
  onRead: () => void;
}) {
  const presentation = getEmptyPresentation(reason);
  return (
    <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6">
      <div className="pointer-events-auto flex w-full max-w-md flex-col items-center text-center">
        <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-slate-200 bg-white text-slate-900 shadow-sm">
          {isReading ? (
            <LoaderCircle className="h-5 w-5 animate-spin text-slate-800" />
          ) : (
            <ImageIcon className="h-6 w-6" />
          )}
        </div>
        <h1
          className="text-xl font-bold tracking-tight text-slate-900"
          aria-live="polite"
        >
          {isReading ? "正在读取剪贴板…" : presentation.title}
        </h1>
        <p className="mt-2 max-w-sm text-sm leading-6 text-slate-700">
          {isReading
            ? "正在将系统剪贴板中的截图载入画布。"
            : presentation.description}
        </p>
        {!isReading && reason === "idle" && (
          <p className="mt-1 text-[12px] font-medium leading-5 text-slate-700">
            载入后拖拽框选，滚轮缩放，空格拖移。
          </p>
        )}
        <button
          type="button"
          onClick={onRead}
          disabled={disabled}
          className="mt-5 flex h-10 items-center gap-2 rounded-md border border-slate-300 bg-white px-4 text-sm font-bold text-slate-900 shadow-sm transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-600 disabled:opacity-100"
        >
          {isReading ? (
            <LoaderCircle className="h-4 w-4 animate-spin text-slate-800" />
          ) : (
            <ClipboardIcon className="h-4 w-4" />
          )}
          {isReading ? "正在读取…" : "读取剪贴板"}
        </button>
        <p className="mt-3 text-[12px] font-medium text-slate-700">
          Alt+Q 默认动作 · Alt+Shift+Q 反向动作
        </p>
      </div>
    </div>
  );
}

function Toast({ notice }: { notice: Notice }) {
  const success = notice.tone === "success";
  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none absolute left-1/2 top-4 z-20 -translate-x-1/2 toast-pop"
    >
      <div
        className={`flex max-w-[calc(100vw-32px)] items-center gap-2 rounded-md border bg-white px-3.5 py-2.5 shadow-lg ${
          success ? "border-emerald-200" : "border-red-200"
        }`}
      >
        {success ? (
          <CheckIcon className="h-4 w-4 shrink-0 text-emerald-600" />
        ) : (
          <AlertIcon className="h-4 w-4 shrink-0 text-red-600" />
        )}
        <span className="whitespace-nowrap text-sm font-semibold text-slate-900">
          {notice.message}
        </span>
      </div>
    </div>
  );
}

function getEmptyPresentation(reason: EmptyReason): {
  title: string;
  description: string;
} {
  switch (reason) {
    case "no-image":
      return {
        title: "剪贴板里没有图片",
        description: "先复制一张截图，再点击「读取剪贴板」重试。",
      };
    case "permission":
      return {
        title: "无法访问剪贴板",
        description: "请检查系统剪贴板权限后重新读取。",
      };
    case "error":
      return {
        title: "读取剪贴板失败",
        description: "请重新复制截图后再试一次。",
      };
    default:
      return {
        title: "复制一张截图开始",
        description:
          "Alt+Q 按设置执行静默或编辑动作，也可以手动读取。",
      };
  }
}

function drawScene({
  canvas,
  image,
  display,
  redactions,
  candidates,
  selectedId,
  pending,
  zoom,
  pan,
  viewport,
  language,
}: {
  canvas: HTMLCanvasElement;
  image: LoadedImage;
  display: CanvasImageSource;
  redactions: Redaction[];
  candidates: SensitiveFinding[];
  selectedId: string | null;
  pending: PendingSelection | null;
  zoom: number;
  pan: Point;
  viewport: Viewport;
  language: "zh" | "en";
}) {
  const context = prepareCanvas(canvas, viewport);
  if (!context) {
    return;
  }

  const width = image.width * zoom;
  const height = image.height * zoom;
  context.imageSmoothingEnabled = zoom < 1;
  context.imageSmoothingQuality = "high";
  context.save();
  context.shadowColor = "rgba(15, 23, 42, 0.18)";
  context.shadowBlur = 26;
  context.shadowOffsetY = 7;
  context.drawImage(display, pan.x, pan.y, width, height);
  context.restore();

  context.strokeStyle = "rgba(15, 23, 42, 0.08)";
  context.lineWidth = 1;
  context.strokeRect(
    pan.x + 0.5,
    pan.y + 0.5,
    Math.max(0, width - 1),
    Math.max(0, height - 1),
  );

  if (pending && pending.w > 0 && pending.h > 0) {
    const screen = screenRectFor(pending, zoom, pan);
    strokeDraftRect(context, screen);
  }

  if (selectedId) {
    const selected = redactions.find(
      (redaction) => redaction.id === selectedId,
    );
    if (selected) {
      strokeSelectedRect(
        context,
        screenRectFor(selected, zoom, pan),
      );
    }
  }

  drawCandidateOverlays({
    context,
    candidates,
    zoom,
    pan,
    viewport,
    language,
  });
}

function drawCandidateOverlays({
  context,
  candidates,
  zoom,
  pan,
  viewport,
  language,
}: {
  context: CanvasRenderingContext2D;
  candidates: SensitiveFinding[];
  zoom: number;
  pan: Point;
  viewport: Viewport;
  language: "zh" | "en";
}) {
  if (candidates.length === 0) {
    return;
  }

  context.save();
  context.font =
    '600 11px "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';
  context.textBaseline = "alphabetic";
  for (const candidate of candidates) {
    const screen = screenRectFor(candidate.bbox, zoom, pan);
    if (
      screen.x > viewport.width ||
      screen.y > viewport.height ||
      screen.x + screen.w < 0 ||
      screen.y + screen.h < 0
    ) {
      continue;
    }

    const highRisk = candidate.kind === "api" || candidate.kind === "jwt";
    const accent = highRisk ? "#DC2626" : "#D97706";
    const fill = highRisk
      ? "rgba(220, 38, 38, 0.08)"
      : "rgba(217, 119, 6, 0.10)";

    context.save();
    context.fillStyle = fill;
    context.fillRect(
      screen.x,
      screen.y,
      Math.max(1, screen.w),
      Math.max(1, screen.h),
    );
    context.strokeStyle = accent;
    context.lineWidth = 2;
    context.setLineDash([6, 3]);
    context.strokeRect(
      Math.round(screen.x) + 1,
      Math.round(screen.y) + 1,
      Math.max(1, Math.round(screen.w) - 2),
      Math.max(1, Math.round(screen.h) - 2),
    );
    context.setLineDash([]);

    const label = translateText(candidate.label, language);
    const labelWidth = Math.ceil(context.measureText(label).width) + 12;
    const labelHeight = 18;
    const labelX = clamp(
      screen.x,
      2,
      Math.max(2, viewport.width - labelWidth - 2),
    );
    const labelY = clamp(
      screen.y >= labelHeight + 4
        ? screen.y - labelHeight - 2
        : screen.y + 2,
      2,
      Math.max(2, viewport.height - labelHeight - 2),
    );
    context.fillStyle = accent;
    context.beginPath();
    context.roundRect(labelX, labelY, labelWidth, labelHeight, 3);
    context.fill();
    context.fillStyle = "#FFFFFF";
    context.fillText(label, labelX + 6, labelY + 13);
    context.restore();
  }
  context.restore();
}

function strokeDraftRect(
  context: CanvasRenderingContext2D,
  rect: ScreenRect,
) {
  context.save();
  context.setLineDash([6, 4]);
  context.lineWidth = 3;
  context.strokeStyle = "rgba(255, 255, 255, 0.95)";
  context.strokeRect(rect.x, rect.y, rect.w, rect.h);
  context.lineWidth = 1.5;
  context.strokeStyle = "#2563EB";
  context.strokeRect(rect.x, rect.y, rect.w, rect.h);
  context.restore();
}

function strokeSelectedRect(
  context: CanvasRenderingContext2D,
  rect: ScreenRect,
) {
  context.save();
  context.lineWidth = 4;
  context.strokeStyle = "rgba(255, 255, 255, 0.95)";
  context.strokeRect(rect.x, rect.y, rect.w, rect.h);
  context.lineWidth = 2;
  context.strokeStyle = "#2563EB";
  context.strokeRect(rect.x, rect.y, rect.w, rect.h);

  const handles: Point[] = [
    { x: rect.x, y: rect.y },
    { x: rect.x + rect.w, y: rect.y },
    { x: rect.x, y: rect.y + rect.h },
    { x: rect.x + rect.w, y: rect.y + rect.h },
  ];
  for (const handle of handles) {
    context.fillStyle = "#FFFFFF";
    context.fillRect(handle.x - 3, handle.y - 3, 6, 6);
    context.lineWidth = 1.5;
    context.strokeStyle = "#2563EB";
    context.strokeRect(handle.x - 3, handle.y - 3, 6, 6);
  }
  context.restore();
}

function prepareCanvas(
  canvas: HTMLCanvasElement,
  viewport: Viewport,
): CanvasRenderingContext2D | null {
  const width = Math.max(
    1,
    Math.round(viewport.width * viewport.dpr),
  );
  const height = Math.max(
    1,
    Math.round(viewport.height * viewport.dpr),
  );
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }

  const context = canvas.getContext("2d");
  if (!context) {
    return null;
  }
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.setTransform(viewport.dpr, 0, 0, viewport.dpr, 0, 0);
  context.fillStyle = "#F1F5F9";
  context.fillRect(0, 0, viewport.width, viewport.height);
  return context;
}

function clearCanvas(
  canvas: HTMLCanvasElement,
  viewport: Viewport,
) {
  prepareCanvas(canvas, viewport);
}

function screenRectFor(
  rect: ImageRect,
  zoom: number,
  pan: Point,
): ScreenRect {
  return {
    x: pan.x + rect.x * zoom,
    y: pan.y + rect.y * zoom,
    w: rect.w * zoom,
    h: rect.h * zoom,
  };
}

function makePendingRect(
  start: Point,
  end: Point,
  imageWidth: number,
  imageHeight: number,
): PendingSelection {
  const left = clamp(Math.min(start.x, end.x), 0, imageWidth);
  const top = clamp(Math.min(start.y, end.y), 0, imageHeight);
  const right = clamp(Math.max(start.x, end.x), 0, imageWidth);
  const bottom = clamp(
    Math.max(start.y, end.y),
    0,
    imageHeight,
  );
  return {
    x: left,
    y: top,
    w: right - left,
    h: bottom - top,
  };
}

function finalizeRedactionRect(
  raw: PendingSelection,
): ImageRect | null {
  const x = Math.floor(raw.x);
  const y = Math.floor(raw.y);
  const right = Math.ceil(raw.x + raw.w);
  const bottom = Math.ceil(raw.y + raw.h);
  const width = right - x;
  const height = bottom - y;
  if (
    width < MIN_REDACTION_SIZE ||
    height < MIN_REDACTION_SIZE
  ) {
    return null;
  }
  return { x, y, w: width, h: height };
}

function findRedactionAt(
  redactions: Redaction[],
  point: Point,
  padding = 0,
): string | null {
  for (let index = redactions.length - 1; index >= 0; index -= 1) {
    const redaction = redactions[index];
    if (
      point.x >= redaction.x - padding &&
      point.x < redaction.x + redaction.w + padding &&
      point.y >= redaction.y - padding &&
      point.y < redaction.y + redaction.h + padding
    ) {
      return redaction.id;
    }
  }
  return null;
}

function findCandidateAt(
  candidates: SensitiveFinding[],
  point: Point,
): SensitiveFinding | null {
  for (let index = candidates.length - 1; index >= 0; index -= 1) {
    const candidate = candidates[index];
    const box = candidate.bbox;
    if (
      point.x >= box.x &&
      point.x < box.x + box.w &&
      point.y >= box.y &&
      point.y < box.y + box.h
    ) {
      return candidate;
    }
  }
  return null;
}

function computeFitView(
  imageWidth: number,
  imageHeight: number,
  viewportWidth: number,
  viewportHeight: number,
): { zoom: number; pan: Point } {
  const canvasGutter = 34;
  const raw = Math.min(
    1,
    Math.max(1, viewportWidth - canvasGutter * 2) / imageWidth,
    Math.max(1, viewportHeight - canvasGutter * 2) / imageHeight,
  );
  const nextZoom = clamp(raw, MIN_ZOOM, MAX_ZOOM);
  return {
    zoom: nextZoom,
    pan: centerPan(
      imageWidth,
      imageHeight,
      nextZoom,
      viewportWidth,
      viewportHeight,
    ),
  };
}

function centerPan(
  imageWidth: number,
  imageHeight: number,
  zoom: number,
  viewportWidth: number,
  viewportHeight: number,
): Point {
  return {
    x: (viewportWidth - imageWidth * zoom) / 2,
    y: (viewportHeight - imageHeight * zoom) / 2,
  };
}

function clampPanFor(
  pan: Point,
  zoom: number,
  imageWidth: number,
  imageHeight: number,
  viewportWidth: number,
  viewportHeight: number,
): Point {
  const scaledWidth = imageWidth * zoom;
  const scaledHeight = imageHeight * zoom;
  return {
    x:
      scaledWidth <= viewportWidth
        ? (viewportWidth - scaledWidth) / 2
        : clamp(pan.x, viewportWidth - scaledWidth, 0),
    y:
      scaledHeight <= viewportHeight
        ? (viewportHeight - scaledHeight) / 2
        : clamp(pan.y, viewportHeight - scaledHeight, 0),
  };
}

async function readClipboardImage(): Promise<LoadedImage> {
  const clipboardImage = await readImage();

  try {
    const { width, height } = await clipboardImage.size();
    if (width <= 0 || height <= 0) {
      throw new Error("剪贴板图片尺寸无效");
    }

    const rgba = await clipboardImage.rgba();
    const expectedLength = width * height * 4;
    if (rgba.byteLength < expectedLength) {
      throw new Error("剪贴板图片数据不完整");
    }

    const pixels = new Uint8ClampedArray(expectedLength);
    pixels.set(rgba.subarray(0, expectedLength));
    const imageData = new ImageData(pixels, width, height);
    const bitmap = await createImageBitmap(imageData);
    const pngCanvas = document.createElement("canvas");
    pngCanvas.width = width;
    pngCanvas.height = height;
    const pngContext = pngCanvas.getContext("2d");
    if (!pngContext) {
      bitmap.close();
      throw new Error("无法创建图片画布");
    }
    pngContext.putImageData(imageData, 0, 0);
    const pngBlob = await canvasToPngBlob(pngCanvas);
    const pngBytes = new Uint8Array(await pngBlob.arrayBuffer());

    return { bitmap, width, height, pngBytes };
  } finally {
    await clipboardImage.close().catch(() => undefined);
  }
}

function classifyClipboardError(error: unknown): EmptyReason {
  const message = String(error).toLowerCase();
  if (
    message.includes("not allowed") ||
    message.includes("denied") ||
    message.includes("permission") ||
    message.includes("scope") ||
    message.includes("forbidden")
  ) {
    return "permission";
  }
  if (
    message.includes("empty") ||
    message.includes("not available") ||
    message.includes("no image") ||
    message.includes("format") ||
    message.includes("unsupported")
  ) {
    return "no-image";
  }
  return "error";
}

function describeError(error: unknown, fallback: string): string {
  const message = String(error).toLowerCase();
  if (
    message.includes("not allowed") ||
    message.includes("denied") ||
    message.includes("permission") ||
    message.includes("scope") ||
    message.includes("forbidden")
  ) {
    return "操作被系统权限拒绝，请检查权限后重试。";
  }
  if (
    message.includes("disk") ||
    message.includes("space") ||
    message.includes("enospc")
  ) {
    return "磁盘空间不足，请更换保存位置后重试。";
  }
  return fallback;
}

function fingerprintBitmap(bitmap: ImageBitmap): string {
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const context = canvas.getContext("2d");
  if (!context) {
    return `${bitmap.width}x${bitmap.height}:0x0`;
  }
  context.drawImage(bitmap, 0, 0);
  return fingerprintCanvas(canvas);
}

/**
 * A tiny perceptual fingerprint used only to recognize the exact image we just
 * wrote to the clipboard. It tolerates OS-level PNG/DIB re-encoding while
 * remaining sensitive enough for OCR-sized redaction boxes.
 */
function fingerprintCanvas(source: HTMLCanvasElement): string {
  const canvas = document.createElement("canvas");
  canvas.width = FINGERPRINT_SIZE;
  canvas.height = FINGERPRINT_SIZE;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) {
    return `${source.width}x${source.height}:0x0`;
  }
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.fillStyle = "#FFFFFF";
  context.fillRect(0, 0, FINGERPRINT_SIZE, FINGERPRINT_SIZE);
  context.drawImage(source, 0, 0, FINGERPRINT_SIZE, FINGERPRINT_SIZE);
  const pixels = context.getImageData(
    0,
    0,
    FINGERPRINT_SIZE,
    FINGERPRINT_SIZE,
  ).data;

  let hash = 2166136261;
  for (let index = 0; index < pixels.length; index += 4) {
    hash ^= pixels[index] >> 3;
    hash = Math.imul(hash, 16777619);
    hash ^= pixels[index + 1] >> 3;
    hash = Math.imul(hash, 16777619);
    hash ^= pixels[index + 2] >> 3;
    hash = Math.imul(hash, 16777619);
  }
  return `${source.width}x${source.height}:${(hash >>> 0).toString(16)}`;
}

function makeRedactionId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `redaction-${Date.now()}-${Math.random()
      .toString(16)
      .slice(2)}`;
  }
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  return (
    target.isContentEditable ||
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT"
  );
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return false;
  }
  return Boolean(
    target.closest(
      "button, a, input, textarea, select, [contenteditable='true']",
    ),
  );
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}


export default App;
