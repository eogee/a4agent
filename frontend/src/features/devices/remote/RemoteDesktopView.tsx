// 远程桌面工作区（独立窗口）：真实画面（浏览器直连 sidecar + WebCodecs）、输入、控制权与状态覆盖。
// 不嵌入上游控制台、不使用原生弹窗；画面包格式见 airhand-proto/src/media.rs。
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type WheelEvent as ReactWheelEvent } from "react";
import { ClipboardCopy, Expand, Minimize2, Monitor, MousePointerClick, Power, Scaling, Volume2, VolumeX } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useI18n } from "@/i18n";
import { apiSend, ApiError } from "@/lib/api";
import { errorMessage } from "@/lib/errors";
import { cn } from "@/lib/utils";

import type { DeviceEntry } from "../types";
import type { RemoteClipboardState, RemoteConnectResult, RemoteTakeoverResult } from "./apiTypes";
import { readClipboardSyncPref, writeClipboardSyncPref } from "./clipboardPref";
import { remoteErrorText } from "./errors";
import { isModifierCode, shouldSwallowPasteKey, staleModifierCodes, mouseUpEvents } from "./input";
import { buttonName, normalizePoint } from "./media";
import { qualityChanged, resolveCodec, resolveMaxShort, type CodecMode, type QualityTarget, type ResolutionMode } from "./resolution";
import { useRemoteDesktop } from "./useRemoteDesktop";

interface Props {
  device: DeviceEntry;
  session: RemoteConnectResult;
  /** 结束会话后的去向：窗口模式关闭窗口；由页面决定 */
  onExit: () => void;
}

function codeOf(error: unknown): string {
  return error instanceof ApiError ? error.errorCode || "" : "";
}

const FPS_OPTIONS = ["30", "60", "90", "144"];
const BITRATE_PRESETS = ["4000", "8000", "14000", "30000"];

export function RemoteDesktopView({ device, session, onExit }: Props) {
  const { t, fmt } = useI18n();
  const desktop = useRemoteDesktop(device.name);
  const { state, canvasRef, sendQuality } = desktop;
  const contentRef = useRef<HTMLDivElement | null>(null);
  const areaRef = useRef<HTMLDivElement | null>(null);
  const hiddenInputRef = useRef<HTMLTextAreaElement | null>(null);
  // 最近一次物理键按下时刻：区分“物理键带出的字符”（已走 key 事件）与系统面板/IME 直插（无 keydown）
  const lastKeyAt = useRef(0);
  // 已转发给对端的按键/按钮集合：断线、焦点被本地控件接走、指针取消时据此配平释放
  const pressedKeys = useRef<Set<string>>(new Set());
  const pressedButtons = useRef<Set<string>>(new Set());
  // 远端光标用 DOM 光标层本地绘制：形状原样放大（大光标不受浏览器 CSS 光标 32px 上限压缩），
  // 位置零延迟跟随指针；有指针位置后才显示，离开窗口就收起
  const cursorLayerRef = useRef<HTMLImageElement | null>(null);
  const cursorAtRef = useRef<{ x: number; y: number } | null>(null);
  const [cursorOnScreen, setCursorOnScreen] = useState(false);
  const [fitMode, setFitMode] = useState<"contain" | "actual">("contain");
  const [fps, setFps] = useState("60");
  const [bitrate, setBitrate] = useState("14000");
  // 分辨率：自动（直连发原画、中转发 1080p）/ 1080p / 原画（手动选档后本会话固定）
  const [resolution, setResolution] = useState<ResolutionMode>("auto");
  // 编码：自动（现行为，恒发 h264）/ H.264 / H.265 / 文字清晰 4:4:4（手动选档后本会话固定）
  const [codecMode, setCodecMode] = useState<CodecMode>("auto");
  // 最近一次下发的画质目标：sid 就绪（首次/重连）或有效目标变化时才重发
  const lastQuality = useRef<QualityTarget | null>(null);
  // 编码回落提示：encoder 事件序号去重（重建编码器会多次到达），离开 4:4:4 档即重置
  const encoderSeqSeen = useRef(0);
  const codecFallbackNotified = useRef(false);
  // 等待首帧超过 10s：提示对端可能锁屏或休眠（仅界面提示，不改协议）
  const [waitingHint, setWaitingHint] = useState(false);
  // 自定义码率（Mbps，1–50）：预设之外的数值走内联输入
  const [customBitrate, setCustomBitrate] = useState(false);
  const [customMbps, setCustomMbps] = useState("14");
  const [fullscreen, setFullscreen] = useState(false);
  const [releasing, setReleasing] = useState(false);
  const [takingOver, setTakingOver] = useState(false);
  // 剪贴板同步：clipboardMode=browser 表示 sidecar 侧剪贴板组件初始化失败，开关不可用
  const clipboardAvailable = session.clipboardMode !== "browser";
  const [clipboardSync, setClipboardSync] = useState(() => clipboardAvailable && readClipboardSyncPref());
  const [clipboardBusy, setClipboardBusy] = useState(false);
  const syncEnabled = clipboardAvailable && clipboardSync;
  const lastRejected = useRef<string>("");
  // 音频错误轻提示去重：同一错误只弹一次；错误清空（恢复）后重置，允许下次再提示
  const lastAudioNotified = useRef<"" | "init" | "peer">("");
  // 桌面壳（pywebview）内 requestFullscreen 不会放大 WinForms 宿主窗口，
  // 优先走原生窗口全屏桥；浏览器形态仍然回退到 Fullscreen API。
  const nativeFsRef = useRef(false);

  const nativeFullscreenApi = useCallback(() => {
    const api = (
      window as unknown as {
        pywebview?: {
          api?: {
            toggle_fullscreen?: () => Promise<{ ok?: boolean; fullscreen?: boolean }>;
            set_fullscreen?: (on: boolean) => Promise<{ ok?: boolean; fullscreen?: boolean }>;
          };
        };
      }
    ).pywebview?.api;
    return api && typeof api.toggle_fullscreen === "function" ? api : null;
  }, []);

  const exitNativeFullscreen = useCallback(async () => {
    const api = nativeFullscreenApi();
    if (!api?.set_fullscreen) return;
    try {
      await api.set_fullscreen(false);
    } catch {
      // 窗口已销毁等场景忽略
    }
    nativeFsRef.current = false;
    setFullscreen(Boolean(document.fullscreenElement));
    desktop.sendReleaseAll();
  }, [nativeFullscreenApi, desktop]);

  // 挂载即连接（令牌由后端签发，按会话绑定；独立窗口整个生命周期就是一个会话）
  useEffect(() => {
    desktop.connect(session.uiUrl, session.role, session.sessionId ?? "", Boolean(session.officialRelay));
    // 只在挂载时连接一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.uiUrl]);

  // 隐藏输入框是 IME/粘贴的落点：挂载就把焦点交给它（不先点画布也能 Ctrl+V），
  // 点过标题栏按钮/下拉后也回来（onClickCapture），否则本地 paste 事件没有接收者。
  const focusHiddenInput = useCallback(() => {
    hiddenInputRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(focusHiddenInput, 0);
    return () => window.clearTimeout(timer);
  }, [focusHiddenInput]);

  // 远端光标：可见且有形状时绘制自绘光标层，“看到的光标”即注入落点（不随视频里的滞后光标走）
  const cursorVisible = state.phase === "live" && state.cursor.visible && state.cursor.url !== null;

  const placeCursorLayer = useCallback(() => {
    const img = cursorLayerRef.current;
    const at = cursorAtRef.current;
    if (!img || !at) return;
    img.style.transform = `translate3d(${at.x - state.cursor.hotX}px, ${at.y - state.cursor.hotY}px, 0)`;
  }, [state.cursor.hotX, state.cursor.hotY]);

  // 形状/热点/可见性变化后按当前指针位置重新落位（指针不动时形状也可能变）
  useEffect(() => {
    placeCursorLayer();
  }, [placeCursorLayer, cursorVisible, state.cursor.url]);

  const trackCursor = useCallback(
    (event: { clientX: number; clientY: number }) => {
      cursorAtRef.current = { x: event.clientX, y: event.clientY };
      if (!cursorOnScreen) setCursorOnScreen(true);
      placeCursorLayer();
    },
    [cursorOnScreen, placeCursorLayer],
  );

  // 画面尺寸由 CSS 约束：canvas 是替换元素，max-width/max-height 同时生效时保持固有比例。
  // 全屏一律按"适应窗口"铺满整个屏幕（远端桌面含任务栏完整可见），退出后恢复用户选择。
  const contain = fullscreen || fitMode === "contain";
  const canvasStyle = useMemo(() => {
    if (contain) {
      return { maxWidth: "100%", maxHeight: "100%", width: "auto", height: "auto" };
    }
    return {
      width: state.videoSize.width ? `${state.videoSize.width}px` : undefined,
      height: state.videoSize.height ? `${state.videoSize.height}px` : undefined,
      maxWidth: "none",
      maxHeight: "none",
    };
  }, [contain, state.videoSize]);

  // 画质统一下发：sid 就绪（首次/重连）或有效目标变化时才发一次，
  // 避免 stats 每秒刷新时重复下发、也保证顶栏下拉与实际生效的档位一致。
  // 编码档一起下发（自动= h264，与现网行为一致）；顶栏编码名仍以 host 回传的 encoder 事件为准。
  useEffect(() => {
    const sid = state.sid;
    if (sid === null) return;
    const target: QualityTarget = {
      sid,
      fps: Number(fps),
      bitrateKbps: Number(bitrate),
      maxShort: resolveMaxShort(resolution, state.stats?.direct),
      codec: resolveCodec(codecMode),
    };
    if (!qualityChanged(lastQuality.current, target)) return;
    lastQuality.current = target;
    sendQuality(target.fps, target.bitrateKbps, target.maxShort, target.codec);
  }, [state.sid, state.stats?.direct, fps, bitrate, resolution, codecMode, sendQuality]);

  // 降级提示（硬约束）：用户选了「文字清晰 4:4:4」但 host 回传的 Encoder 事件 codec 不是 h264_444
  // （对端 4:4:4 编码器缺失，已回落 H.264）时必须明确提示，禁止静默。
  // 只对「选择之后到达」的 encoder 事件判定（切换档位时已同步到最新序号，历史事件不参与）；
  // encoder 事件在会话中会多次到达（重建编码器），用序号去重避免反复弹；
  // 离开 4:4:4 档或对端恢复 h264_444 后重置，允许下次再提示。
  useEffect(() => {
    if (codecMode !== "h264_444") {
      codecFallbackNotified.current = false;
      encoderSeqSeen.current = state.encoderSeq;
      return;
    }
    if (state.encoderSeq === encoderSeqSeen.current) return;
    encoderSeqSeen.current = state.encoderSeq;
    if (state.encoderCodec === "h264_444") {
      codecFallbackNotified.current = false;
      return;
    }
    if (codecFallbackNotified.current) return;
    codecFallbackNotified.current = true;
    toast(t("对端 4:4:4 编码不可用，已回落 H.264 编码；文字可能仍有彩边"));
    // 回落已发生：下拉框同步切回实际生效的 H.264（"退回到哪里就显示哪里"）；
    // 画质 effect 会随之按 H.264 补发一次设置，host 已是 H.264，不会重建编码器
    setCodecMode("h264");
  }, [codecMode, state.encoderSeq, state.encoderCodec, t]);

  // 等待首帧超过 10s：对端可能已锁屏或休眠（首帧到达或离开等待态即清除）
  useEffect(() => {
    if (state.phase !== "waiting" || state.firstFrame) {
      setWaitingHint(false);
      return;
    }
    const timer = window.setTimeout(() => setWaitingHint(true), 10000);
    return () => window.clearTimeout(timer);
  }, [state.phase, state.firstFrame]);

  const close = useCallback(async () => {
    if (nativeFsRef.current) await exitNativeFullscreen();
    await desktop.disconnect();
    onExit();
  }, [desktop, onExit, exitNativeFullscreen]);

  // 自定义码率：1–50 Mbps 整数，非法值放弃本次输入（下发由画质 effect 统一完成）
  const applyCustomBitrate = useCallback(() => {
    const mbps = Math.round(Number(customMbps));
    if (!Number.isFinite(mbps) || mbps < 1 || mbps > 50) {
      setCustomBitrate(false);
      return;
    }
    setBitrate(String(mbps * 1000));
    setCustomBitrate(false);
  }, [customMbps]);

  const bitrateOptions = useMemo(() => {
    const options = BITRATE_PRESETS.map((value) => ({
      value,
      label: `${Number(value) / 1000} Mbps`,
    }));
    if (!BITRATE_PRESETS.includes(bitrate)) {
      options.push({ value: bitrate, label: `${Number(bitrate) / 1000} Mbps` });
    }
    options.push({ value: "custom", label: t("自定义…") });
    return options;
  }, [bitrate, t]);

  const toggleFullscreen = useCallback(async () => {
    const node = contentRef.current;
    if (!node) return;
    const nativeApi = nativeFullscreenApi();
    if (nativeApi?.toggle_fullscreen) {
      try {
        const result = await nativeApi.toggle_fullscreen();
        if (result?.ok) {
          const active = Boolean(result.fullscreen);
          nativeFsRef.current = active;
          setFullscreen(active);
          if (!active) desktop.sendReleaseAll();
          return;
        }
      } catch {
        // 原生桥失败时回退浏览器全屏
      }
    }
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await node.requestFullscreen();
      }
    } catch {
      // 浏览器拒绝全屏（例如无用户手势）
    }
  }, [desktop, nativeFullscreenApi]);

  useEffect(() => {
    const onChange = () => {
      const active = Boolean(document.fullscreenElement) || nativeFsRef.current;
      setFullscreen(active);
      if (!active) desktop.sendReleaseAll();
    };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, [desktop]);

  // 仅卸载时退出原生全屏：不能并入上面的监听 effect——依赖变化会重跑清理，
  // 把刚切好的全屏立刻退掉（实测全屏按钮"点了没放大"的根因）。
  useEffect(
    () => () => {
      if (nativeFsRef.current) {
        nativeFsRef.current = false;
        void nativeFullscreenApi()?.set_fullscreen?.(false);
      }
    },
    [nativeFullscreenApi],
  );

  // 输入：只有控制者且工作区在前台时发送
  const sendKey = useCallback(
    (code: string, down: boolean) => {
      desktop.sendInput([{ type: "key", code, down }]);
    },
    [desktop],
  );

  // 浏览器漏发修饰键 keyup 时（Alt 窗口菜单、IME 组合中），被控端会一直按着 Alt/Ctrl：
  // 之后按 A 变 Alt+A（微信截图）、Ctrl+A 变 Ctrl+Alt+A（QQ 截图）。用事件自带的修饰键
  // 状态校对本地镜像，把漏掉的抬起补发出去（任何一次按键/点击都会自愈）
  const healStaleModifiers = useCallback(
    (event: { altKey: boolean; ctrlKey: boolean; shiftKey: boolean; metaKey: boolean }) => {
      for (const code of staleModifierCodes(pressedKeys.current, event)) {
        pressedKeys.current.delete(code);
        sendKey(code, false);
      }
    },
    [sendKey],
  );

  useEffect(() => {
    const isFormTarget = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false;
      // 工作区自己的隐藏输入框（IME/粘贴）不算本地输入框：键位照常发往对端
      if (target === hiddenInputRef.current) return false;
      const tag = target.tagName.toLowerCase();
      return tag === "input" || tag === "textarea" || tag === "select" || target.isContentEditable;
    };
    const onKeyDown = (event: KeyboardEvent) => {
      lastKeyAt.current = performance.now();
      if (event.isComposing || isFormTarget(event.target)) return;
      // 剪贴板同步关闭时 Ctrl/Cmd+V、Shift+Insert 不转发：文本由 onPaste 单路发送，
      // 转发物理键会让对端双重粘贴；同步开启则照常转发，由对端剪贴板出内容（决策 D2）
      if (shouldSwallowPasteKey(syncEnabled, event)) return;
      if (event.key === "Escape") {
        // 桌面壳原生全屏下 Esc 先退出全屏（并释放按键），不再直接关闭工作区
        if (nativeFsRef.current) {
          event.preventDefault();
          void exitNativeFullscreen();
          return;
        }
        if (!document.fullscreenElement) {
          event.preventDefault();
          void close();
          return;
        }
      }
      if (["F5", "F11", "F12"].includes(event.key)) return;
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && ["I", "J", "C"].includes(event.key.toUpperCase())) return;
      healStaleModifiers(event);
      event.preventDefault();
      pressedKeys.current.add(event.code);
      sendKey(event.code, true);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      // 修饰键的抬起必须转发：组合输入结束（isComposing）时吞掉会把 Alt/Ctrl 留在对端按着
      if (event.isComposing && !isModifierCode(event.code)) return;
      if (isFormTarget(event.target)) {
        // 焦点被本地表单控件接走时 keyup 会被拦下：此前转发过的按下键无法逐键配平，
        // 整组释放一次，避免对端残留按住状态（与 window blur 的 releaseAll 同一兜底）
        if (pressedKeys.current.delete(event.code)) {
          pressedKeys.current.clear();
          desktop.sendReleaseAll();
        }
        return;
      }
      if (shouldSwallowPasteKey(syncEnabled, event)) return;
      if (["F5", "F11", "F12"].includes(event.key)) return;
      event.preventDefault();
      pressedKeys.current.delete(event.code);
      sendKey(event.code, false);
    };
    // 失焦时清空本地按下镜像（host 侧由 useRemoteDesktop 的 blur/visibilitychange 释放）
    const onBlur = () => {
      pressedKeys.current.clear();
      pressedButtons.current.clear();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [close, sendKey, exitNativeFullscreen, desktop.sendReleaseAll, syncEnabled, healStaleModifiers]);

  // 断线/被对端结束/角色切换：清空本地按下镜像。按键的物理释放由 host 侧兜底
  // （sidecar 在 UI WS 结束时发 ReleaseAll，见 phase6_input_edges.md 第 6 项）
  useEffect(() => {
    pressedKeys.current.clear();
    pressedButtons.current.clear();
  }, [state.connEpoch, state.role]);

  // 输入拒绝提示（人接管时 AI 被拒；查看者输入被拒）
  useEffect(() => {
    if (!state.rejected) return;
    const key = `${state.rejected.code}:${state.rejected.message}`;
    if (lastRejected.current === key) return;
    lastRejected.current = key;
    toast(t(state.rejected.message || remoteErrorText(state.rejected.code)));
  }, [state.rejected, t]);

  // 音频错误轻提示：初始化失败（可重试）与被控端采集失败都用 toast 提示一次，
  // 常驻说明交给按钮 Tooltip；同一错误去重（与编码回落提示同一模式），错误清空后允许再次提示。
  // 不并入 describeError / errorText：那是会话级全屏错误态，音频失败不拆画面管线。
  useEffect(() => {
    const error = state.audioError;
    if (!error) {
      lastAudioNotified.current = "";
      return;
    }
    if (error === "audio-unsupported") return;
    const kind = error === "audio-init-failed" ? "init" : "peer";
    if (lastAudioNotified.current === kind) return;
    lastAudioNotified.current = kind;
    toast(t(kind === "init" ? "音频初始化失败，请重试" : "被控端声音采集失败"));
  }, [state.audioError, t]);

  const point = (event: { clientX: number; clientY: number; currentTarget: HTMLCanvasElement }) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return {
      ...normalizePoint(event.clientX, event.clientY, rect, { x: rect.left, y: rect.top }),
      rect,
    };
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (state.role !== "controller") return;
    const p = point(event);
    desktop.sendMove({ type: "mouseMove", x: p.x, y: p.y, stream: 0 });
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    focusHiddenInput();
    const name = buttonName(event.button);
    if (!name || state.role !== "controller") return;
    // 点击前先自愈漏掉的修饰键抬起：避免 Alt 卡住时单击变成 Alt+单击
    healStaleModifiers(event);
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // 合成事件/已释放的指针拿不到捕获，不影响本次点击下发
    }
    pressedButtons.current.add(name);
    const p = point(event);
    desktop.sendInput([
      { type: "mouseMove", x: p.x, y: p.y, stream: 0 },
      { type: "mouseButton", button: name, down: true },
    ]);
  };

  const releasePressedButtons = useCallback(() => {
    const pressed = pressedButtons.current;
    if (pressed.size === 0) return;
    desktop.sendInput(mouseUpEvents(pressed));
    pressed.clear();
  }, [desktop]);

  const onPointerUp = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const name = buttonName(event.button);
    // 只抬起本画布按下过的按钮；窗口兜底（指针移出画布、capture 失败）见下方 effect
    if (!name || !pressedButtons.current.delete(name)) return;
    // 带上当前位置：拖动后立刻松开时，抬起落在指针真正所在处（不依赖上一帧 move 的落点）
    const p = point(event);
    desktop.sendInput([
      { type: "mouseMove", x: p.x, y: p.y, stream: 0 },
      { type: "mouseButton", button: name, down: false },
    ]);
  };

  // 指针取消 / 捕获丢失 / 在画布外抬起：统一释放已按下按钮，避免对端鼠标“粘住”
  useEffect(() => {
    window.addEventListener("pointerup", releasePressedButtons);
    window.addEventListener("pointercancel", releasePressedButtons);
    return () => {
      window.removeEventListener("pointerup", releasePressedButtons);
      window.removeEventListener("pointercancel", releasePressedButtons);
    };
  }, [releasePressedButtons]);

  const onWheel = (event: ReactWheelEvent<HTMLCanvasElement>) => {
    if (state.role !== "controller") return;
    event.preventDefault();
    const dy = event.deltaY > 0 ? -120 : 120;
    // 带上当前位置：滚轮在被控端作用于光标所在处，不能沿用上一帧 move 的落点
    const p = point(event);
    desktop.sendInput([
      { type: "mouseMove", x: p.x, y: p.y, stream: 0 },
      { type: "wheel", dx: 0, dy },
    ]);
  };

  const takeover = async () => {
    if (state.sid === null) return;
    setTakingOver(true);
    try {
      const result = await apiSend<RemoteTakeoverResult>(
        `/devices/${encodeURIComponent(device.name)}/remote/takeover`,
        "POST",
        { sid: state.sid },
      );
      desktop.reconnect(result);
      toast(t("已接管输入控制"));
    } catch (e) {
      toast(remoteErrorText(codeOf(e), errorMessage(e, fmt)));
    } finally {
      setTakingOver(false);
    }
  };

  const release = async () => {
    if (state.sid === null) return;
    setReleasing(true);
    try {
      const result = await apiSend<{ uiUrl: string; role: "viewer" }>(
        `/devices/${encodeURIComponent(device.name)}/remote/release`,
        "POST",
        { sid: state.sid, sessionId: state.sessionId },
      );
      desktop.reconnect(result);
      toast(t("已释放输入控制"));
    } catch (e) {
      toast(remoteErrorText(codeOf(e), errorMessage(e, fmt)));
    } finally {
      setReleasing(false);
    }
  };

  const retry = () => {
    desktop.connect(session.uiUrl, state.role, state.sessionId, Boolean(session.officialRelay));
  };

  // 会话内切换剪贴板同步：即时调后端，成功才改本地状态；选择同时记进 localStorage
  const toggleClipboard = async () => {
    if (!clipboardAvailable || clipboardBusy || state.sid === null) return;
    const next = !clipboardSync;
    setClipboardBusy(true);
    try {
      const result = await apiSend<RemoteClipboardState>(
        `/devices/${encodeURIComponent(device.name)}/remote/clipboard`,
        "POST",
        { sid: state.sid, enabled: next },
      );
      setClipboardSync(Boolean(result.enabled));
      writeClipboardSyncPref(Boolean(result.enabled));
      toast(result.enabled ? t("已开启剪贴板同步") : t("已关闭剪贴板同步"));
    } catch (e) {
      toast(remoteErrorText(codeOf(e), errorMessage(e, fmt)));
    } finally {
      setClipboardBusy(false);
    }
  };

  const clipboardLabel = t(syncEnabled ? "剪贴板同步：已开启" : "剪贴板同步：已关闭");
  const clipboardTip = clipboardAvailable
    ? fmt("{0}（点击切换）", clipboardLabel)
    : t("剪贴板同步不可用：本机剪贴板组件未能初始化");

  // 声音按钮状态映射（audioState/audioError → 图标/可点/Tooltip）：
  // - on：Volume2，可点（关闭）
  // - off：VolumeX，可点（开启）；audioError=audio-init-failed 时仍可点重试
  // - unavailable：VolumeX，置灰不可点；audioError=audio-unsupported（或初始空串）→ 本机解码不支持，
  //   其他非空原文 → 被控端采集失败（恢复后 audioError 清空自动回到可点）
  const audioOn = state.audioState === "on";
  const audioUnavailable = state.audioState === "unavailable";
  const audioUnsupported =
    audioUnavailable && (state.audioError === "" || state.audioError === "audio-unsupported");
  const audioPeerFailed =
    audioUnavailable && !audioUnsupported && state.audioError !== "audio-init-failed";
  const audioTip = audioUnsupported
    ? t("当前环境不支持音频解码")
    : audioPeerFailed
      ? t("被控端声音采集失败")
      : state.audioError === "audio-init-failed"
        ? t("音频初始化失败，点击重试")
        : audioOn
          ? t("声音已开启（点击关闭）")
          : t("声音已关闭（点击开启）");

  const describeError = (text: string): string => {
    const known: Record<string, string> = {
      "decode-unsupported": "当前浏览器不支持 WebCodecs 解码",
      "session-closed": "会话已结束",
      "capture-failed": "对端屏幕采集失败（正在重试）",
      "missing-permissions": "对端缺少屏幕或输入权限",
      wayland: "对端是 Wayland 桌面，只能采集 X11 程序",
      "ws-closed": "与远程控制服务的连接已断开",
      "official-relay-no-direct": "官方中继仅用于建立连接：双方网络未能建立直连（常见于运营商 CGNAT / 对称 NAT），会话已停止。请在「自定义中继」中填写你的自建中继后重试",
      // 4:4:4 的包按 h264 走同一解码路径，VideoPlayer 探测到 profile 是 4:4:4 时用此码报告
      "codec-unsupported:h264-444": "对端 4:4:4 编码当前解码器不支持，请改用 H.264",
    };
    if (known[text]) return t(known[text]);
    const prefix = "codec-unsupported:";
    if (text.startsWith(prefix)) return fmt("对端编码格式不受支持：{0}", text.slice(prefix.length));
    return t(text);
  };

  const phaseLabel = (() => {
    switch (state.phase) {
      case "connecting":
        return t("正在连接…");
      case "waiting":
        return t("已连接，等待首帧…");
      case "live":
        return state.role === "controller" ? t("控制中") : t("只读观察");
      case "closed":
      case "error":
        return t("已断开");
      default:
        return state.phase;
    }
  })();

  const stats = state.stats;

  return (
    <div
      ref={contentRef}
      // 点任何非输入控件后把焦点还给隐藏输入框：否则 IME 组合与 paste 都没有落点
      onClickCapture={(event) => {
        const target = event.target;
        if (target instanceof HTMLElement) {
          const tag = target.tagName.toLowerCase();
          if (tag === "input" || tag === "textarea" || tag === "select" || target.isContentEditable) return;
        }
        focusHiddenInput();
      }}
      // 光标层跟随整个窗口内的指针（含黑边、顶栏与状态栏），不只画布
      onPointerMove={trackCursor}
      onPointerLeave={() => setCursorOnScreen(false)}
      className={cn(
        "relative flex h-[100dvh] w-screen flex-col gap-0 bg-card p-0 text-foreground",
        cursorVisible && "remote-cursor-none",
      )}
    >
        {fullscreen ? null : (
        <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
          <Monitor className="size-4 text-muted-foreground" aria-hidden />
          <span className="text-sm font-semibold">{device.name}</span>
          <span
            className={cn(
              "rounded px-1.5 py-0.5 text-[11px] font-medium",
              state.phase === "live"
                ? state.role === "controller"
                  ? "bg-emerald-500/15 text-emerald-700"
                  : "bg-sky-500/15 text-sky-700"
                : "bg-muted text-muted-foreground",
            )}
          >
            {phaseLabel}
          </span>
          {state.encoderName ? (
            <span className="text-[11px] text-muted-foreground">{state.encoderName}</span>
          ) : null}
          <span className="flex-1" />
          {state.displays.length > 1 ? (
            <Select
              className="w-36"
              value={String(state.displayIndex)}
              options={state.displays.map((d) => ({
                value: String(d.index),
                label: d.name,
              }))}
              onChange={(value) => desktop.switchDisplay(Number(value))}
            />
          ) : null}
          <Select
            className="w-24"
            value={fps}
            options={FPS_OPTIONS.map((value) => ({ value, label: fmt("{0} 帧", value) }))}
            onChange={setFps}
          />
          {customBitrate ? (
            <span className="flex h-8 items-center gap-1 text-xs text-muted-foreground">
              <Input
                type="number"
                min={1}
                max={50}
                autoFocus
                value={customMbps}
                onChange={(e) => setCustomMbps(e.target.value)}
                onBlur={applyCustomBitrate}
                onKeyDown={(e) => {
                  if (e.key === "Enter") applyCustomBitrate();
                  if (e.key === "Escape") setCustomBitrate(false);
                }}
                className="h-8 w-16 text-center"
                aria-label={t("自定义码率（Mbps）")}
              />
              <span>Mbps</span>
            </span>
          ) : (
            <Select
              className="w-28"
              value={bitrate}
              options={bitrateOptions}
              onChange={(value) => {
                if (value === "custom") {
                  setCustomMbps(String(Math.round(Number(bitrate) / 1000) || 14));
                  setCustomBitrate(true);
                  return;
                }
                setBitrate(value);
              }}
            />
          )}
          <Select
            className="w-24"
            value={resolution}
            options={[
              { value: "auto", label: t("自动") },
              { value: "1080", label: "1080p" },
              { value: "native", label: t("原画") },
            ]}
            // 手动选档后本会话固定，自动规则不再覆盖；重连时按当前值补发一次
            onChange={(value) =>
              setResolution(value === "native" ? "native" : value === "1080" ? "1080" : "auto")
            }
          />
          <Select
            className="w-40"
            value={codecMode}
            options={[
              { value: "auto", label: t("自动") },
              { value: "h264", label: "H.264" },
              { value: "h265", label: "H.265" },
              { value: "h264_444", label: t("文字清晰(4:4:4)") },
            ]}
            // 编码档本会话固定，重连由上面同一个画质 effect 按当前值补发；实际编码以顶栏 encoder 名为准
            onChange={(value) =>
              setCodecMode(
                value === "h264" ? "h264" : value === "h265" ? "h265" : value === "h264_444" ? "h264_444" : "auto",
              )
            }
          />
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => setFitMode((m) => (m === "contain" ? "actual" : "contain"))}
          >
            <Scaling className="mr-1 size-3.5" aria-hidden />
            {fitMode === "contain" ? t("适应窗口") : t("原始比例")}
          </Button>
          <Tooltip>
            <TooltipTrigger asChild>
              <span className={cn("inline-flex", !clipboardAvailable && "cursor-not-allowed")}>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="outline"
                  aria-label={clipboardTip}
                  aria-pressed={syncEnabled}
                  disabled={!clipboardAvailable || clipboardBusy}
                  className={cn(
                    !clipboardAvailable && "pointer-events-none opacity-50",
                    syncEnabled && "border-emerald-500/40 text-emerald-700",
                  )}
                  onClick={() => void toggleClipboard()}
                >
                  <ClipboardCopy className="size-3.5" aria-hidden />
                </Button>
              </span>
            </TooltipTrigger>
            <TooltipContent>{clipboardTip}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <span className={cn("inline-flex", audioUnavailable && "cursor-not-allowed")}>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="outline"
                  aria-label={audioOn ? t("关闭声音") : t("开启声音")}
                  aria-pressed={audioOn}
                  disabled={audioUnavailable}
                  className={cn(audioUnavailable && "pointer-events-none opacity-50")}
                  onClick={() => void desktop.toggleAudio()}
                >
                  {audioOn ? (
                    <Volume2 className="size-4" aria-hidden />
                  ) : (
                    <VolumeX className="size-4" aria-hidden />
                  )}
                </Button>
              </span>
            </TooltipTrigger>
            <TooltipContent>{audioTip}</TooltipContent>
          </Tooltip>
          <Button
            type="button"
            size="icon-xs"
            variant="outline"
            aria-label={fullscreen ? t("退出全屏") : t("全屏")}
            onClick={() => void toggleFullscreen()}
          >
            {fullscreen ? <Minimize2 className="size-3.5" /> : <Expand className="size-3.5" />}
          </Button>
          {state.phase === "live" ? (
            state.role === "controller" ? (
              <Button type="button" size="xs" variant="outline" disabled={releasing} onClick={() => void release()}>
                {releasing ? t("释放中…") : t("释放控制")}
              </Button>
            ) : (
              <Button type="button" size="xs" disabled={takingOver} onClick={() => void takeover()}>
                <MousePointerClick className="mr-1 size-3.5" aria-hidden />
                {takingOver ? t("接管中…") : t("请求控制")}
              </Button>
            )
          ) : null}
          <Button
            type="button"
            size="xs"
            variant="outline"
            className="border-destructive/40 bg-transparent text-destructive hover:bg-destructive/10"
            onClick={() => void close()}
          >
            <Power className="mr-1 size-3.5" aria-hidden />
            {t("断开")}
          </Button>
        </header>
        )}

        <div ref={areaRef} className="relative flex-1 overflow-auto bg-black">
          {/* 适应窗口（含全屏）用确定高度容器让 canvas 的百分比上限可解析，四周留 letterbox 黑边；
              原始比例保持像素尺寸与可滚动，居中用 canvas 的 m-auto（flex center 会把溢出部分裁在不可达的一侧） */}
          <div
            className={cn(
              "flex",
              contain
                ? "h-full w-full items-center justify-center overflow-hidden"
                : "min-h-full min-w-full",
            )}
          >
            <canvas
              ref={canvasRef}
              tabIndex={0}
              style={{
                ...canvasStyle,
                touchAction: "none",
              }}
              className={cn("bg-black outline-none", contain ? "" : "m-auto")}
              onPointerMove={onPointerMove}
              onPointerDown={onPointerDown}
              onPointerUp={onPointerUp}
              onPointerCancel={() => releasePressedButtons()}
              onLostPointerCapture={() => releasePressedButtons()}
              onContextMenu={(e) => e.preventDefault()}
              onWheel={onWheel}
            />
          </div>
          <textarea
            ref={hiddenInputRef}
            aria-label={t("远程键盘输入")}
            tabIndex={-1}
            // 只读：不激活本机输入法（否则打字时本机弹候选字小条）。所有键位（含组合键）
            // 都经 window 的 keydown/keyup 转发给对端，中文输入由被控端 IME 处理——
            // 候选条出现在远程画面里（与 RDP/UU 行为一致）
            readOnly
            className="pointer-events-none absolute top-0 left-0 h-px w-px opacity-0"
            onInput={(e) => {
              // 只读输入框正常不会有输入；保险起见清空
              e.currentTarget.value = "";
            }}
            onBeforeInput={(e) => {
              // 系统 emoji 面板（Win+.）/ IME 直插走 beforeinput(insertText)，不触发 compositionend。
              // 只补发含非 ASCII 码点的插入：纯 ASCII 已由物理键位发出，避免重复上屏；
              // 紧随 keydown 的插入也跳过（那是物理键带出来的字符）。
              const native = e.nativeEvent as InputEvent;
              if (native.inputType !== "insertText" && native.inputType !== "insertReplacementText") return;
              const text = native.data ?? "";
              if (!text || !/[^\x00-\x7f]/.test(text)) return;
              if (performance.now() - lastKeyAt.current < 200) return;
              desktop.sendInput([{ type: "text", text }]);
              e.preventDefault();
            }}
            onCompositionEnd={(e) => {
              if (e.data) desktop.sendInput([{ type: "text", text: e.data }]);
            }}
            onPaste={(e) => {
              // 同步开启：粘贴快捷键已转发给对端，内容由对端剪贴板出，本地不再注入文本（避免双路粘贴）
              if (syncEnabled) {
                e.preventDefault();
                return;
              }
              const text = e.clipboardData.getData("text");
              if (text) {
                desktop.sendInput([{ type: "text", text }]);
                e.preventDefault();
              }
            }}
          />
          {state.phase !== "live" ? (
            <div className="absolute inset-0 flex items-center justify-center bg-black/60">
              <div className="max-w-md rounded-lg border border-border bg-card px-5 py-4 text-center text-foreground shadow-lg">
                <div className="text-sm font-medium">{phaseLabel}</div>
                {state.errorText ? (
                  <p className="mt-1 text-xs break-all text-muted-foreground">{describeError(state.errorText)}</p>
                ) : null}
                {waitingHint && state.phase === "waiting" ? (
                  <p className="mt-1 text-xs text-muted-foreground">
                    {t("对端可能已锁屏或休眠；请唤醒对端后重试")}
                  </p>
                ) : null}
                {state.phase === "error" || state.phase === "closed" ? (
                  <div className="mt-3 flex justify-center gap-2">
                    <Button type="button" size="xs" variant="outline" onClick={retry}>
                      {t("重试")}
                    </Button>
                    <Button type="button" size="xs" variant="outline" onClick={() => void close()}>
                      {t("关闭")}
                    </Button>
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}
          {state.retrying ? (
            <div className="absolute top-2 left-1/2 -translate-x-1/2 rounded bg-warning/90 px-2 py-1 text-[11px] text-black">
              {t("连接中断，正在重连…")}
            </div>
          ) : null}
          {fullscreen ? (
            <button
              type="button"
              onClick={() => void toggleFullscreen()}
              className="absolute top-3 left-1/2 z-20 flex h-8 -translate-x-1/2 items-center gap-1.5 rounded-full border border-white/25 bg-black/45 px-3 text-xs text-white opacity-45 backdrop-blur-sm transition-opacity duration-200 hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none"
            >
              <Minimize2 className="size-3.5" aria-hidden />
              {t("退出全屏")}
            </button>
          ) : null}
        </div>

        {fullscreen ? null : (
        <footer className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border px-3 py-1.5 text-[11px] text-muted-foreground">
          <span>{fmt("帧率 {0} fps", stats ? stats.fps.toFixed(0) : "—")}</span>
          <span>{fmt("码率 {0} kbps", stats ? stats.kbps.toFixed(0) : "—")}</span>
          <span>{fmt("时延 {0} ms", stats?.rttMs != null ? stats.rttMs.toFixed(0) : "—")}</span>
          <span>{stats?.direct ? t("路径：直连") : t("路径：中转")}</span>
          <span>{fmt("已收帧 {0}", stats ? stats.frames : 0)}</span>
          {stats && stats.width ? (
            <span>
              {stats.width}×{stats.height}
            </span>
          ) : null}
          <span className="flex-1" />
          <span>{fmt("设备 {0}", device.name)}</span>
        </footer>
        )}

        {cursorVisible && state.cursor.url ? (
          <img
            ref={cursorLayerRef}
            src={state.cursor.url}
            alt=""
            aria-hidden="true"
            draggable={false}
            className="pointer-events-none fixed top-0 left-0 z-[70] select-none"
            style={{
              display: cursorOnScreen ? "block" : "none",
              width: state.cursor.width || undefined,
              height: state.cursor.height || undefined,
            }}
          />
        ) : null}
    </div>
  );
}
