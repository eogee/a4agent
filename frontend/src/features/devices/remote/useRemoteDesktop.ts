// 远程桌面的会话编排：WS（浏览器直连 sidecar）、媒体包 → 解码、确认、输入、状态。
// 视频与输入不经后端（契约 DD-3）；控制权由后端签发的令牌与会话号绑定（DD-2）。

import { useCallback, useEffect, useRef, useState } from "react";

import { apiSend } from "@/lib/api";

import type { RemoteStats, RemoteTakeoverResult } from "./apiTypes";
import { readAudioEnabled, writeAudioEnabled } from "./audioPref";
import { AudioOutput, AudioStream, opusSupported, type AudioEnableResult } from "./audioStream";
import { AvSync } from "./avSync";
import { remoteErrorText } from "./errors";
import { parseMediaPacket, resolveCursor, type CursorShape, type RemoteCursor, type VideoPacket } from "./media";
import { nextNoDirectStreak, shouldAbortOfficialRelay } from "./relayGuard";
import { VideoPlayer } from "./VideoPlayer";

export type DesktopPhase = "connecting" | "waiting" | "live" | "closed" | "error";

export interface DesktopState {
  phase: DesktopPhase;
  sid: number | null;
  role: "viewer" | "controller";
  sessionId: string;
  firstFrame: boolean;
  stats: RemoteStats | null;
  displays: Array<{ index: number; name: string; width: number; height: number }>;
  displayIndex: number;
  encoderName: string;
  /** host 回传的实际编码（EncoderInfo.codec），"实际编码"的唯一真源 */
  encoderCodec: string;
  /** encoder 事件序号：每次事件自增，供界面只对"选择之后"的事件做回落判定 */
  encoderSeq: number;
  /** 远端光标：形状 + 可见性（位置由本地 DOM 光标层绘制） */
  cursor: RemoteCursor;
  errorText: string;
  rejected: { code: string; message: string } | null;
  retrying: boolean;
  videoSize: { width: number; height: number };
  // 连接代际：每次断线/被对端结束自增，供界面清空本地按下状态（输入边界 G4/G6）
  connEpoch: number;
  /** 声音开关（协调者定的契约）：unavailable = 本机解不了 Opus，或对端采集失败 */
  audioState: "off" | "on" | "unavailable";
  /** 声音相关的错误原文（对端采集失败的经历；空串 = 无），供界面提示 */
  audioError: string;
  /** 音画偏移统计：声音比画面晚多少毫秒（正数 = 声音晚）；没开声音 / 还没测到时为 null */
  avSkewMs: number | null;
}

const initialState: DesktopState = {
  phase: "connecting",
  sid: null,
  role: "viewer",
  sessionId: "",
  firstFrame: false,
  stats: null,
  displays: [],
  displayIndex: 0,
  encoderName: "",
  encoderCodec: "",
  encoderSeq: 0,
  cursor: { visible: false, url: null, width: 0, height: 0, hotX: 0, hotY: 0 },
  errorText: "",
  rejected: null,
  retrying: false,
  videoSize: { width: 0, height: 0 },
  connEpoch: 0,
  audioState: "off",
  audioError: "",
  avSkewMs: null,
};

interface Conn {
  url: string;
  role: "viewer" | "controller";
  sessionId: string;
  /** 官方默认中继：只做信令；连续多秒未直连即中止，避免占官方带宽、避免差体验 */
  officialRelay?: boolean;
}

export function useRemoteDesktop(deviceName: string) {
  const [state, setState] = useState<DesktopState>(initialState);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const connRef = useRef<Conn | null>(null);
  const sidRef = useRef<number | null>(null);
  const roleRef = useRef<"viewer" | "controller">("viewer");
  const playerRef = useRef<VideoPlayer | null>(null);
  const cursorSlots = useRef<Map<number, CursorShape>>(new Map());
  const retryRef = useRef(0);
  const genRef = useRef(0);
  const closedByUser = useRef(false);
  const pendingMove = useRef<unknown[] | null>(null);
  const rafRef = useRef<number | null>(null);
  // 官方中继护栏：连续多少个 stats 样本未走直连（1/s），≥3 即中止会话
  const noDirectStats = useRef(0);
  // 声音：解码在途（AudioStream）、单个 AudioWorkletNode 的输出（AudioOutput）、音画偏移统计
  const audioStreamRef = useRef<AudioStream | null>(null);
  const audioOutputRef = useRef<AudioOutput | null>(null);
  const audioOnRef = useRef(false);
  // 开启流程进行中（等 worklet 加载）：忽略重复点击
  const audioBusyRef = useRef(false);
  // 用户意图（开着声音）：重连后据此补发 enabled:true
  const audioWantedRef = useRef(false);
  const audioStateRef = useRef<DesktopState["audioState"]>("off");
  const audioPrefRef = useRef<boolean | null>(null);
  if (audioPrefRef.current === null) audioPrefRef.current = readAudioEnabled();
  const syncRef = useRef<AvSync | null>(null);
  const skewAtRef = useRef(0);

  const send = useCallback((payload: unknown) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }, []);

  const sendReleaseAll = useCallback(() => {
    const sid = sidRef.current;
    if (sid !== null) send({ cmd: "releaseAll", sid });
  }, [send]);

  const sendKeyframe = useCallback(() => {
    const sid = sidRef.current;
    if (sid !== null) send({ cmd: "keyframe", sid, stream: 0 });
  }, [send]);

  /** 音画同步测量（只做统计，不推迟画面；原因见 avSync.ts 头注释） */
  const sync = useCallback(() => (syncRef.current ??= new AvSync()), []);

  /** 把最新的 A/V 偏移挂到 state（最多 1 次/秒，避免 10 Hz 的时钟报告带来无谓渲染） */
  const publishSkew = useCallback(() => {
    const s = syncRef.current;
    if (!s) return;
    const now = performance.now();
    if (now - skewAtRef.current < 1000) return;
    skewAtRef.current = now;
    const skew = s.stats().skewMs;
    const next = skew === null ? null : Math.round(skew);
    setState((prev) => (prev.avSkewMs === next ? prev : { ...prev, avSkewMs: next }));
  }, []);

  /** 关掉本会话的声音输出（不动用户偏好）：先让被控端停发，再拆本地输出 */
  const stopAudio = useCallback(() => {
    audioOnRef.current = false;
    audioOutputRef.current?.disable();
    audioStreamRef.current?.setPort(null);
    syncRef.current?.reset();
    setState((s) =>
      s.audioState === "off" && s.avSkewMs === null ? s : { ...s, audioState: "off", avSkewMs: null },
    );
  }, []);

  /**
   * 声音开关。开启流程（顺序即契约）：
   * 按钮点击的用户手势内建 AudioContext + resume（AudioOutput.enable 的第一段同步代码）→
   * 等 audioWorklet.addModule → 建 AudioWorkletNode + MessageChannel 交给 AudioStream.setPort（开始播放）→
   * 向 sidecar 发 {cmd:"audio",sid,enabled:true}（被控端开始发声音）。
   * 关闭：AudioStream.setPort(null) + AudioOutput.disable，然后发 enabled:false。
   */
  const toggleAudio = useCallback(async () => {
    if (audioStateRef.current === "unavailable" || audioBusyRef.current) return;
    const sid = sidRef.current;
    if (audioOnRef.current) {
      audioWantedRef.current = false;
      writeAudioEnabled(false);
      if (sid !== null) send({ cmd: "audio", sid, enabled: false });
      stopAudio();
      setState((s) => (s.audioError === "" ? s : { ...s, audioError: "" }));
      return;
    }
    audioWantedRef.current = true;
    const stream = (audioStreamRef.current ??= new AudioStream());
    const out = (audioOutputRef.current ??= new AudioOutput((port) => stream.setPort(port)));
    out.onClock = (hostUs, localMs, appliedMs) => {
      sync().onAudioClock(hostUs, localMs, appliedMs);
      publishSkew();
    };
    audioBusyRef.current = true;
    let result: AudioEnableResult;
    try {
      result = await out.enable();
    } finally {
      audioBusyRef.current = false;
    }
    if (result !== "ok") {
      audioWantedRef.current = false;
      if (result === "unsupported") {
        setState((s) => ({ ...s, audioState: "unavailable", audioError: "audio-unsupported" }));
      } else {
        setState((s) => ({ ...s, audioState: "off", audioError: "audio-init-failed" }));
      }
      return;
    }
    // 等 worklet 加载期间会话断开（disconnect / 卸载清了意图）：拆掉，不通知被控端
    if (!audioWantedRef.current) {
      out.disable();
      return;
    }
    audioOnRef.current = true;
    writeAudioEnabled(true);
    setState((s) => ({ ...s, audioState: "on", audioError: "" }));
    if (sid !== null) send({ cmd: "audio", sid, enabled: true });
  }, [publishSkew, send, stopAudio, sync]);

  // 本机不支持 Opus：初始即为 unavailable（界面据此置灰声音按钮）
  useEffect(() => {
    let alive = true;
    void opusSupported().then((ok) => {
      if (!alive || ok) return;
      setState((s) => (s.audioState === "off" ? { ...s, audioState: "unavailable" } : s));
    });
    return () => {
      alive = false;
    };
  }, []);

  // 偏好为开：AudioContext 必须在用户手势里建，等到本页第一次点击/按键自动开启
  useEffect(() => {
    if (!audioPrefRef.current) return;
    const onGesture = () => {
      if (audioStateRef.current !== "off" || audioOnRef.current || sidRef.current === null) return;
      void toggleAudio();
    };
    window.addEventListener("pointerdown", onGesture, { capture: true });
    window.addEventListener("keydown", onGesture, { capture: true });
    return () => {
      window.removeEventListener("pointerdown", onGesture, { capture: true });
      window.removeEventListener("keydown", onGesture, { capture: true });
    };
  }, [toggleAudio]);

  useEffect(() => {
    audioStateRef.current = state.audioState;
  }, [state.audioState]);

  const ack = useCallback((seq: number, stream: number) => {
    const ws = wsRef.current;
    const sid = sidRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN || sid === null) return;
    const buf = new Uint8Array(stream === 0 ? 9 : 10);
    buf[0] = 1;
    new DataView(buf.buffer).setUint32(1, sid, true);
    new DataView(buf.buffer).setUint32(5, seq, true);
    if (stream !== 0) buf[9] = stream;
    ws.send(buf);
  }, []);

  const ensurePlayer = useCallback((): VideoPlayer | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    if (playerRef.current) return playerRef.current;
    if (!VideoPlayer.supported()) {
      setState((s) => ({ ...s, phase: "error", errorText: "decode-unsupported" }));
      return null;
    }
    playerRef.current = new VideoPlayer({
      canvas,
      onAck: ack,
      onFirstFrame: () =>
        setState((s) => (s.firstFrame ? s : { ...s, firstFrame: true, phase: "live" })),
      onResize: (width, height) => setState((s) => ({ ...s, videoSize: { width, height } })),
      onUnsupported: (codec) =>
        setState((s) => ({
          ...s,
          phase: "error",
          errorText: `codec-unsupported:${codec}`,
        })),
      requestKeyframe: sendKeyframe,
    });
    return playerRef.current;
  }, [ack, sendKeyframe]);

  const handleCursor = useCallback((packet: import("./media").CursorPacket) => {
    const slots = cursorSlots.current;
    if (packet.hasShape && packet.rgba && packet.width > 0 && packet.height > 0) {
      const canvas = document.createElement("canvas");
      canvas.width = packet.width;
      canvas.height = packet.height;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        const img = ctx.createImageData(packet.width, packet.height);
        img.data.set(packet.rgba.subarray(0, img.data.length));
        ctx.putImageData(img, 0, 0);
        slots.set(packet.slot, {
          url: canvas.toDataURL("image/png"),
          width: packet.width,
          height: packet.height,
          hotX: packet.hotX,
          hotY: packet.hotY,
        });
      }
    }
    const shape = slots.get(packet.slot) ?? null;
    setState((s) => {
      const next = resolveCursor(s.cursor, packet, shape);
      return next === s.cursor ? s : { ...s, cursor: next };
    });
  }, []);

  const handleEvent = useCallback(
    (event: Record<string, unknown>) => {
      const type = String(event.type || "");
      switch (type) {
        case "hello": {
          const displays = Array.isArray(event.displays)
            ? (event.displays as Array<Record<string, unknown>>).map((d, i) => ({
                index: Number(d.index ?? i),
                name: String(d.name ?? `#${i + 1}`),
                width: Number(d.width ?? 0),
                height: Number(d.height ?? 0),
              }))
            : [];
          const current = Number(event.current ?? 0);
          setState((s) => ({ ...s, displays, displayIndex: current }));
          break;
        }
        case "displays": {
          if (Array.isArray(event.displays)) {
            const displays = (event.displays as Array<Record<string, unknown>>).map((d, i) => ({
              index: Number(d.index ?? i),
              name: String(d.name ?? `#${i + 1}`),
              width: Number(d.width ?? 0),
              height: Number(d.height ?? 0),
            }));
            const current = Number(event.current ?? 0);
            setState((s) => ({ ...s, displays, displayIndex: current }));
          }
          break;
        }
        case "stats": {
          // 官方默认中继只承载信令：数据面迟迟未走直连（典型为双方对称 NAT/CGNAT）
          // 就中止会话——不占官方带宽，也不让用户停留在明显劣化的画面上。
          const direct = Boolean(event.direct);
          noDirectStats.current = nextNoDirectStreak(noDirectStats.current, direct);
          if (shouldAbortOfficialRelay(Boolean(connRef.current?.officialRelay), noDirectStats.current)) {
            closedByUser.current = true;
            const sid = sidRef.current;
            try {
              wsRef.current?.close();
            } catch {
              // 忽略
            }
            playerRef.current?.dispose();
            playerRef.current = null;
            if (sid !== null) {
              void apiSend(`/devices/${encodeURIComponent(deviceName)}/remote/disconnect`, "POST", {
                sid,
              }).catch(() => {
                // 断开失败不阻塞界面
              });
            }
            setState((s) => ({ ...s, phase: "error", errorText: "official-relay-no-direct" }));
            return;
          }
          setState((s) => ({
            ...s,
            stats: {
              fps: Number(event.fps ?? 0),
              kbps: Number(event.kbps ?? 0),
              rttMs: event.rttMs === null ? null : Number(event.rttMs ?? 0),
              jitterMs: event.jitterMs === null ? null : Number(event.jitterMs ?? 0),
              stallPct: Number(event.stallPct ?? 0),
              width: Number(event.width ?? 0),
              height: Number(event.height ?? 0),
              frames: Number(event.frames ?? 0),
              direct: Boolean(event.direct),
            },
          }));
          break;
        }
        case "encoder": {
          const name = [event.name, event.codec].filter(Boolean).join(" / ");
          const codec = String(event.codec ?? "");
          // 顶栏编码名与实际编码都以这里为真源；seq 只为回落提示判定"新事件"用
          setState((s) => ({ ...s, encoderName: String(name), encoderCodec: codec, encoderSeq: s.encoderSeq + 1 }));
          break;
        }
        case "lagged":
          sendKeyframe();
          break;
        case "closed": {
          const reason = event.reason as Record<string, unknown> | undefined;
          const detail = reason
            ? String(reason.detail || reason.kind || remoteErrorText(String(reason.kind)))
            : "";
          setState((s) => ({
            ...s,
            phase: s.firstFrame ? "closed" : "error",
            errorText: detail || "session-closed",
            connEpoch: s.connEpoch + 1,
          }));
          break;
        }
        case "notice": {
          const notice = event.notice as Record<string, unknown> | undefined;
          const kind = String(notice?.kind || "");
          if (kind === "captureFailed") {
            setState((s) => ({ ...s, errorText: "capture-failed" }));
          } else if (kind === "missingPermissions") {
            setState((s) => ({ ...s, errorText: "missing-permissions" }));
          } else if (kind === "wayland") {
            setState((s) => ({ ...s, errorText: "wayland" }));
          } else if (kind === "audioFailed") {
            // 被控端采不了声音：错误原文留给界面提示；输出管线不拆，等 audioRecovered 自动恢复
            const detail = String(notice?.detail || "");
            setState((s) => ({ ...s, audioState: "unavailable", audioError: detail || "audio-failed" }));
          } else if (kind === "audioRecovered") {
            // 只是撤下 audioFailed：此前在播的会话恢复为 on，其余保持
            setState((s) => ({
              ...s,
              audioError: "",
              audioState: s.audioState === "unavailable" && audioOnRef.current ? "on" : s.audioState,
            }));
          }
          break;
        }
        default:
          break;
      }
    },
    [deviceName, sendKeyframe],
  );

  const connect = useCallback(
    (url: string, role: "viewer" | "controller", sessionId: string, officialRelay = false) => {
      closedByUser.current = false;
      noDirectStats.current = 0;
      connRef.current = { url, role, sessionId, officialRelay };
      roleRef.current = role;
      // 代际：角色切换/重连会替换旧连接，旧连接的 close 事件不能再触发重连
      const generation = ++genRef.current;
      setState((s) => ({ ...s, phase: "connecting", role, sessionId, rejected: null }));
      try {
        wsRef.current?.close();
      } catch {
        // 忽略
      }
      const ws = new WebSocket(url);
      ws.binaryType = "arraybuffer";
      wsRef.current = ws;
      ws.onopen = () => {
        if (generation !== genRef.current) return;
        retryRef.current = 0;
        setState((s) => ({ ...s, retrying: false }));
      };
      ws.onmessage = (message) => {
        if (generation !== genRef.current) return;
        if (typeof message.data === "string") {
          let doc: Record<string, unknown>;
          try {
            doc = JSON.parse(message.data) as Record<string, unknown>;
          } catch {
            return;
          }
          switch (doc.type) {
            case "ready": {
              const sid = Number(doc.sid ?? 0);
              sidRef.current = sid;
              setState((s) => ({
                ...s,
                sid,
                role: (doc.role as "viewer" | "controller") ?? s.role,
                phase: s.firstFrame ? "live" : "waiting",
              }));
              sendKeyframe();
              // 重连/换会话：解码器与抖动缓冲从头开始；此前在听就补发 enabled:true 恢复播放
              sync().reset();
              if (audioOnRef.current) {
                audioStreamRef.current?.reset();
                send({ cmd: "audio", sid, enabled: true });
              }
              break;
            }
            case "event":
              handleEvent((doc.event as Record<string, unknown>) ?? {});
              break;
            case "inputRejected":
              setState((s) => ({
                ...s,
                rejected: {
                  code: String(doc.code || ""),
                  message: String(doc.message || remoteErrorText(String(doc.code))),
                },
              }));
              break;
            default:
              break;
          }
          return;
        }
        const bytes = new Uint8Array(message.data as ArrayBuffer);
        if (bytes.length < 5) return;
        const packet = parseMediaPacket(bytes.subarray(4));
        if (!packet) return;
        if (packet.kind === 1) {
          // 画面偏移只做统计（VideoPlayer 仍是解出来就画，见 avSync.ts 头注释）
          sync().onVideo(packet.captureUs, performance.now(), 0);
          publishSkew();
          const player = ensurePlayer();
          if (player) player.push(packet as VideoPacket);
        } else if (packet.kind === 2) {
          handleCursor(packet);
        } else if (audioOnRef.current) {
          // 关着声音时被控端本就不发（关闭时已发 enabled:false）；还在路上的丢弃
          audioStreamRef.current?.push(packet.start, packet.captureUs, packet.payload);
        }
      };
      ws.onclose = () => {
        if (generation !== genRef.current || closedByUser.current) return;
        // 连接已断，本地无法再发 releaseAll（host 侧由 sidecar 在 WS 结束时兜底）；
        // 自增代际让界面清空本地按下镜像
        setState((s) => ({ ...s, connEpoch: s.connEpoch + 1 }));
        const attempt = retryRef.current;
        if (attempt < 5) {
          retryRef.current = attempt + 1;
          setState((s) => ({ ...s, retrying: true }));
          window.setTimeout(() => {
            if (generation !== genRef.current) return;
            const conn = connRef.current;
            if (conn) connect(conn.url, conn.role, conn.sessionId);
          }, Math.min(8000, 600 * 2 ** attempt));
        } else {
          setState((s) => ({ ...s, phase: "error", errorText: "ws-closed" }));
        }
      };
      ws.onerror = () => {
        // onclose 会跟着来
      };
    },
    [ensurePlayer, handleCursor, handleEvent, publishSkew, sendKeyframe, sync],
  );

  const reconnect = useCallback(
    (update: RemoteTakeoverResult | { uiUrl: string; role: "viewer" | "controller"; sessionId?: string }) => {
      const conn = connRef.current;
      const nextRole = "role" in update && update.role ? update.role : conn?.role ?? "viewer";
      const sessionId =
        "sessionId" in update && update.sessionId ? update.sessionId : conn?.sessionId ?? "";
      sendReleaseAll();
      noDirectStats.current = 0;
      connect(update.uiUrl, nextRole, sessionId, conn?.officialRelay ?? false);
    },
    [connect, sendReleaseAll],
  );

  const disconnect = useCallback(async () => {
    closedByUser.current = true;
    const sid = sidRef.current;
    wsRef.current?.close();
    playerRef.current?.dispose();
    playerRef.current = null;
    // 会话结束：拆声音输出；偏好保留（下次连接首次手势可自动开）
    audioWantedRef.current = false;
    stopAudio();
    if (sid !== null) {
      try {
        await apiSend(`/devices/${encodeURIComponent(deviceName)}/remote/disconnect`, "POST", { sid });
      } catch {
        // 断开失败不阻塞界面
      }
    }
  }, [deviceName, stopAudio]);

  // 失焦 / 页面隐藏 / 页面进入后退缓存 / 卸载：释放全部按键（契约：断线、失焦、切页面必须释放）
  useEffect(() => {
    const release = () => sendReleaseAll();
    const onVisibility = () => {
      if (document.visibilityState === "hidden") release();
    };
    window.addEventListener("blur", release);
    window.addEventListener("pagehide", release);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("blur", release);
      window.removeEventListener("pagehide", release);
      document.removeEventListener("visibilitychange", onVisibility);
      closedByUser.current = true;
      // 卸载：关播放、释放 worklet/decoder（不经 setState，避免卸载后再渲染）
      audioWantedRef.current = false;
      audioOnRef.current = false;
      audioOutputRef.current?.disable();
      audioStreamRef.current?.setPort(null);
      syncRef.current?.reset();
      wsRef.current?.close();
      playerRef.current?.dispose();
      playerRef.current = null;
    };
  }, [sendReleaseAll]);

  const sendInput = useCallback(
    (events: unknown[]) => {
      const sid = sidRef.current;
      if (sid === null || roleRef.current !== "controller" || events.length === 0) return;
      send({ cmd: "input", sid, events });
    },
    [send],
  );

  const flushMove = useCallback(() => {
    rafRef.current = null;
    const events = pendingMove.current;
    pendingMove.current = null;
    if (events) sendInput(events);
  }, [sendInput]);

  const sendMove = useCallback(
    (event: Record<string, unknown>) => {
      pendingMove.current = [event];
      if (rafRef.current === null) {
        rafRef.current = window.requestAnimationFrame(flushMove);
      }
    },
    [flushMove],
  );

  const sendQuality = useCallback(
    (fps: number, bitrateKbps: number, maxShort: number, codec: string = "h264") => {
      const sid = sidRef.current;
      if (sid === null) return;
      send({
        cmd: "settings",
        sid,
        settings: { fps, bitrateKbps, maxShort, adaptive: true, codec, drawCursor: false },
      });
    },
    [send],
  );

  const switchDisplay = useCallback(
    (index: number) => {
      const sid = sidRef.current;
      if (sid === null) return;
      send({ cmd: "display", sid, index });
      setState((s) => ({ ...s, displayIndex: index }));
    },
    [send],
  );

  const refreshViewerToken = useCallback(async () => {
    const sid = sidRef.current;
    if (sid === null) return;
    const data = await apiSend<{ token: string }>(
      `/devices/${encodeURIComponent(deviceName)}/remote/ui-token`,
      "POST",
      { sid, role: "viewer" },
    ).catch(() => null);
    if (!data) return;
    const port = connRef.current?.url.match(/:(\d+)\//)?.[1];
    if (port) connect(`ws://127.0.0.1:${port}/ui?token=${data.token}`, "viewer", "");
  }, [connect, deviceName]);

  return {
    state,
    canvasRef,
    connect,
    reconnect,
    disconnect,
    sendInput,
    sendMove,
    sendReleaseAll,
    sendKeyframe,
    sendQuality,
    switchDisplay,
    refreshViewerToken,
    toggleAudio,
  };
}
