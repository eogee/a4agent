// AudioWorklet：在音频线程里从抖动缓冲取数据输出（由 audioStream.ts 经 `?worker&url` 加载）。
// 移植自 Airhand 上游 client/src/lib/audio-worklet.ts（MIT）。差别：上游的解码在 Worker 里、
// PCM 由 Worker 经 MessageChannel 直达这里；本工程解码在主线程（见 audioStream.ts），
// PCM 由主线程经同一个 MessageChannel 发过来，音频线程的接口不变。
import { JitterBuffer, type JitterStats } from "./audioJitter";

// AudioWorkletGlobalScope 的全局对象（TypeScript 没有对应的 lib）
declare const sampleRate: number;
declare const currentTime: number;
declare function registerProcessor(name: string, ctor: unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

/** 解码那边（主线程，见 audioStream.ts）→ 音频线程：经主线程用 `port` 交过来的端口直接发到这里 */
export type PlayerMessage =
  | { type: "pcm"; planes: Float32Array[]; start: boolean; hostUs: number }
  | { type: "extra"; ms: number }
  | { type: "reset" };

/** 主线程 → 音频线程 */
export type ControlMessage = { type: "port"; port: MessagePort } | { type: "close" };

/** 音频线程 → 主线程 */
export type WorkletMessage =
  | ({ type: "stats" } & JitterStats)
  /** `ctxTime` 这一刻（AudioContext 时间）开始输出的声音，是被控端 `hostUs` 时采集的 */
  | { type: "clock"; ctxTime: number; hostUs: number; appliedMs: number };

interface Options {
  processorOptions?: { inputRate?: number };
}

/** 时钟报告间隔（秒） */
const CLOCK_INTERVAL = 0.1;

class A4AgentAudio extends AudioWorkletProcessor {
  private readonly jb: JitterBuffer;
  private player: MessagePort | null = null;
  private alive = true;
  private sinceStats = 0;
  private sinceClock = Infinity;

  constructor(options: Options) {
    super();
    this.jb = new JitterBuffer(options.processorOptions?.inputRate ?? 48000, sampleRate, 2);
    this.port.onmessage = (e: MessageEvent<ControlMessage>) => {
      const m = e.data;
      this.player?.close();
      this.player = null;
      if (m.type === "close") {
        this.alive = false;
        return;
      }
      this.player = m.port;
      m.port.onmessage = (e: MessageEvent<PlayerMessage>) => {
        const m = e.data;
        // 到达时刻用墙上时钟：AudioContext 暂停（例如还没有用户操作）时 currentTime 不走，包却照样在到
        if (m.type === "pcm") this.jb.push(m.planes, m.start, m.hostUs, Date.now());
        else if (m.type === "extra") this.jb.setExtraMs(m.ms);
        else this.jb.reset();
      };
    };
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0];
    if (out && out.length > 0) {
      const n = out[0].length;
      // 在 pull 之前取：currentTime 就是这一块第一个采样的输出时间
      const clock = this.jb.clock();
      this.jb.pull(out, n);
      this.sinceClock += n / sampleRate;
      if (clock && this.sinceClock >= CLOCK_INTERVAL) {
        this.sinceClock = 0;
        this.post({ type: "clock", ctxTime: currentTime, hostUs: clock.hostUs, appliedMs: clock.appliedMs });
      }
      this.sinceStats += n;
      if (this.sinceStats >= sampleRate) {
        this.sinceStats = 0;
        this.post({ type: "stats", ...this.jb.stats() });
      }
    }
    return this.alive;
  }

  private post(m: WorkletMessage) {
    this.port.postMessage(m);
  }
}

registerProcessor("a4agent-audio", A4AgentAudio);
