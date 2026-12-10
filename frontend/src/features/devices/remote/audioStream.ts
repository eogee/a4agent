// 远程声音的主线程一侧：WebCodecs 解码 Opus（AudioStream）→ PCM 经 MessageChannel 直达音频线程
// （AudioWorklet，见 audioWorklet.ts、audioJitter.ts）→ 扬声器。
//
// 移植自 Airhand 上游 client/src/lib/audio-decoder.ts 与 audio.ts（MIT）。上游把解码放在 Worker 里；
// 本工程解码在主线程，Worker 的收包/发端口职责并进 hook（useRemoteDesktop.ts），其余照搬：
//
// * 所有会话共用一个 AudioContext，每个正在播放的会话一个 AudioWorkletNode（AudioOutput）；
// * 解码后的 PCM 由主线程经 MessageChannel 直接交给音频线程（主线程只做解码与转交）；
// * 音频线程定期报告"正在播放的是被控端哪一刻的声音"，这里换算成本地时间后交给音画同步统计。
import type { ControlMessage, PlayerMessage, WorkletMessage } from "./audioWorklet";
import workletUrl from "./audioWorklet?worker&url";
import type { JitterStats } from "./audioJitter";

/** 与 airhand_proto::session::AUDIO_* 一致 */
export const SAMPLE_RATE = 48000;
export const CHANNELS = 2;
/** 一个 Opus 包解出的采样数（20 ms） */
export const AUDIO_FRAME_SAMPLES = 960;
export const OPUS: AudioDecoderConfig = { codec: "opus", sampleRate: SAMPLE_RATE, numberOfChannels: CHANNELS };

/** 已送去解码、还没出结果的包的信息（按解码顺序一一对应） */
export interface InflightInfo {
  /** 这一包第一个采样的采集时间（被控端时钟，微秒） */
  hostUs: number;
  /** 静音之后（或刚开始收听时）的第一包 */
  start: boolean;
}

/**
 * 在途包队列：push 顺序与解码输出顺序一致（解码器保证按顺序出结果）。
 * 不用解码输出自带的时间戳：浏览器可能按采样数自己推算，跳过静音段之后就对不上了。
 */
export class InflightQueue {
  private items: InflightInfo[] = [];

  push(info: InflightInfo) {
    this.items.push(info);
  }

  shift(): InflightInfo | undefined {
    return this.items.shift();
  }

  clear() {
    this.items = [];
  }

  get size(): number {
    return this.items.length;
  }
}

/**
 * 解码器刚创建时会丢掉开头的编码器前瞻（输出比一包短）：丢的是包的前面部分，
 * 把这一段折算回采集时间。
 */
export function alignedHostUs(hostUs: number, frames: number): number {
  return hostUs + (Math.max(0, AUDIO_FRAME_SAMPLES - frames) / SAMPLE_RATE) * 1e6;
}

/**
 * 一个会话的声音解码：解码器与在途队列归它管；PCM 经 `setPort` 给的端口发去音频线程。
 * `setPort(null)` 关闭播放（同时关掉解码器，收到的包一律丢掉）。
 */
export class AudioStream {
  /** 音频线程的端口；null = 不播放（收到的包丢掉） */
  private port: MessagePort | null = null;
  private decoder: AudioDecoder | null = null;
  /** 音画同步：让声音额外缓冲（换了端口也要带过去） */
  private extraMs = 0;
  private inflight = new InflightQueue();

  /** 开始 / 停止播放（主线程打开、关闭了这个会话的声音输出） */
  setPort(port: MessagePort | null) {
    this.closeDecoder();
    this.port?.close();
    this.port = port;
    if (this.extraMs > 0) this.post({ type: "extra", ms: this.extraMs });
  }

  setExtraDelay(ms: number) {
    this.extraMs = ms;
    this.post({ type: "extra", ms });
  }

  /** 新的会话流：解码器与缓冲都从头开始 */
  reset() {
    this.closeDecoder();
    this.post({ type: "reset" });
  }

  push(start: boolean, hostUs: number, data: Uint8Array) {
    if (!this.port) return;
    if (!this.decoder || this.decoder.state === "closed") this.openDecoder();
    const dec = this.decoder;
    // 解码跟不上（几乎不会发生）：丢掉积压，重新开始
    if (!dec || dec.decodeQueueSize > 25) {
      this.closeDecoder();
      return;
    }
    this.inflight.push({ hostUs, start });
    try {
      dec.decode(new EncodedAudioChunk({ type: "key", timestamp: hostUs, data }));
    } catch {
      this.closeDecoder();
    }
  }

  private post(m: PlayerMessage, transfer: Transferable[] = []) {
    this.port?.postMessage(m, transfer);
  }

  private openDecoder() {
    const decoder = new AudioDecoder({
      output: (d) => this.output(decoder, d),
      error: (e) => {
        console.warn("audio decoder error", e);
        if (this.decoder === decoder) this.closeDecoder();
      },
    });
    try {
      decoder.configure(OPUS);
      this.decoder = decoder;
    } catch (e) {
      console.warn("can't configure the audio decoder", e);
    }
  }

  private closeDecoder() {
    if (this.decoder && this.decoder.state !== "closed") this.decoder.close();
    this.decoder = null;
    this.inflight.clear();
  }

  private output(decoder: AudioDecoder, d: AudioData) {
    const info = this.decoder === decoder ? this.inflight.shift() : undefined;
    if (!this.port || !info) {
      d.close();
      return;
    }
    const n = d.numberOfFrames;
    const planes: Float32Array[] = [];
    for (let c = 0; c < Math.min(d.numberOfChannels, CHANNELS); c++) {
      const p = new Float32Array(n);
      d.copyTo(p, { planeIndex: c, format: "f32-planar" });
      planes.push(p);
    }
    d.close();
    const hostUs = alignedHostUs(info.hostUs, n);
    this.post({ type: "pcm", planes, start: info.start, hostUs }, planes.map((p) => p.buffer));
  }
}

let support: Promise<boolean> | null = null;

/** 本机能否解码 Opus（WebView2 自带软件解码器，正常都支持） */
export function opusSupported(): Promise<boolean> {
  support ??= (async () => {
    if (typeof AudioDecoder === "undefined") return false;
    try {
      return (await AudioDecoder.isConfigSupported(OPUS)).supported === true;
    } catch {
      return false;
    }
  })();
  return support;
}

/** 打开声音输出的结果：ok = 已接上；unsupported = 浏览器解不了 Opus；failed = 音频线程加载失败 */
export type AudioEnableResult = "ok" | "unsupported" | "failed";

let shared: { ctx: AudioContext; ready: Promise<void> } | null = null;

function audioContext() {
  if (shared) return shared;
  let ctx: AudioContext;
  try {
    ctx = new AudioContext({ latencyHint: "interactive", sampleRate: SAMPLE_RATE });
  } catch {
    ctx = new AudioContext({ latencyHint: "interactive" });
  }
  const ready = ctx.audioWorklet.addModule(workletUrl);
  // 自动播放策略：没有用户操作时 AudioContext 可能处于 suspended，在第一次点击/按键时恢复
  const resume = () => {
    if (ctx.state === "suspended") void ctx.resume().catch(() => {});
  };
  window.addEventListener("pointerdown", resume, { capture: true });
  window.addEventListener("keydown", resume, { capture: true });
  resume();
  shared = { ctx, ready };
  return shared;
}

/**
 * 一个会话的声音输出：AudioWorkletNode 的创建/销毁、时钟与统计的上报。
 * 端口经构造时的 `attach` 交给解码那边（主线程的 AudioStream，见 useRemoteDesktop.ts）。
 */
export class AudioOutput {
  /** 最近一次统计（约每秒更新） */
  stats: JitterStats | null = null;
  /** 被控端 `hostUs`（微秒）采集的声音在本地 `localMs`（performance.now() 时基）被听到 */
  onClock: ((hostUs: number, localMs: number, appliedMs: number) => void) | null = null;

  private enabled = false;
  private gen = 0;
  private node: AudioWorkletNode | null = null;
  private ctx: AudioContext | null = null;
  /** 把解码那边接到音频线程的端口上；null = 停止播放 */
  private readonly attach: (port: MessagePort | null) => void;

  constructor(attach: (port: MessagePort | null) => void) {
    this.attach = attach;
  }

  get active(): boolean {
    return this.enabled;
  }

  /** 打开（必须在用户手势里调用：AudioContext 与 resume 在这一段同步代码里完成） */
  async enable(): Promise<AudioEnableResult> {
    if (this.enabled) return "ok";
    // 先同步建 AudioContext 并 resume（手势里），再等异步的 worklet 加载
    let ctx: AudioContext;
    let ready: Promise<void>;
    try {
      ({ ctx, ready } = audioContext());
    } catch (e) {
      console.warn("can't create the audio context", e);
      return "failed";
    }
    if (!(await opusSupported())) return "unsupported";
    this.enabled = true;
    const gen = ++this.gen;
    try {
      await ready;
    } catch (e) {
      console.warn("can't load the audio worklet", e);
      if (gen === this.gen) this.enabled = false;
      return "failed";
    }
    if (gen !== this.gen) return "failed";
    let node: AudioWorkletNode;
    try {
      node = new AudioWorkletNode(ctx, "a4agent-audio", {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [CHANNELS],
        processorOptions: { inputRate: SAMPLE_RATE },
      });
    } catch (e) {
      console.warn("can't create the audio worklet node", e);
      if (gen === this.gen) this.enabled = false;
      return "failed";
    }
    node.port.onmessage = (e: MessageEvent<WorkletMessage>) => this.onWorklet(e.data);
    node.connect(ctx.destination);
    this.node = node;
    this.ctx = ctx;
    const pipe = new MessageChannel();
    this.post({ type: "port", port: pipe.port2 }, [pipe.port2]);
    this.attach(pipe.port1);
    return "ok";
  }

  disable() {
    if (!this.enabled && !this.node) return;
    this.enabled = false;
    this.gen++;
    if (this.node) {
      this.attach(null);
      this.post({ type: "close" });
      this.node.disconnect();
      this.node = null;
    }
    this.ctx = null;
    this.stats = null;
  }

  private onWorklet(m: WorkletMessage) {
    if (m.type === "stats") {
      this.stats = m;
    } else if (m.type === "clock" && this.ctx && this.onClock) {
      // 音频上下文时间 → 本地时间：getOutputTimestamp 给出"此刻扬声器正在播放的位置"，已含输出延迟
      const ts = this.ctx.getOutputTimestamp();
      if (!ts.performanceTime || ts.contextTime === undefined) return;
      this.onClock(m.hostUs, ts.performanceTime + (m.ctxTime - ts.contextTime) * 1000, m.appliedMs);
    }
  }

  private post(m: ControlMessage, transfer: Transferable[] = []) {
    this.node?.port.postMessage(m, transfer);
  }
}
