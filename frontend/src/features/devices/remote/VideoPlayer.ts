// WebCodecs 解码：Airhand 画面包（H.264/H.265 Annex-B 或 AV1）→ canvas。
// 头格式与 `media.ts` 一致；确认（ack）在包交给解码器之后发出（累积确认按路）。
// 配置前先做硬件能力探测：prefer-hardware 不支持时显式退到 no-preference
// （4:4:4 等高 profile 在 Chromium 里不会自动回落，configure 会直接失败），
// 两者都不支持才走 onUnsupported。

import { codecString, type VideoPacket } from "./media";

interface PlayerOptions {
  canvas: HTMLCanvasElement;
  onAck: (seq: number, stream: number) => void;
  onFirstFrame: () => void;
  onResize: (width: number, height: number) => void;
  onUnsupported: (codec: string) => void;
  requestKeyframe: () => void;
}

export class VideoPlayer {
  private decoder: VideoDecoder | null = null;
  private configKey = "";
  private waitKey = true;
  // 首关键帧触发的异步配置探测：探测期间帧只确认、不入队（push 是同步流，探测是异步）
  private configuring = false;
  private droppedDuringConfig = false;
  // 探测代际：reset/dispose/下一次配置都会作废在途探测的回调
  private probeGen = 0;
  private lastFrame: VideoFrame | null = null;
  private options: PlayerOptions;
  private disposed = false;

  constructor(options: PlayerOptions) {
    this.options = options;
  }

  static supported(): boolean {
    return typeof VideoDecoder !== "undefined" && typeof EncodedVideoChunk !== "undefined";
  }

  /** H.264 4:4:4 profile（High 4:4:4 Predictive 244=0xF4 / CAVLC 4:4:4 44=0x2C） */
  private static is444(codec: string): boolean {
    return codec.startsWith("avc1.f4") || codec.startsWith("avc1.2c");
  }

  reset() {
    const decoder = this.decoder;
    this.decoder = null;
    if (decoder && decoder.state !== "closed") {
      try {
        decoder.close();
      } catch {
        // 已关闭
      }
    }
    this.configKey = "";
    this.waitKey = true;
    this.configuring = false;
    this.droppedDuringConfig = false;
    this.probeGen += 1;
    this.lastFrame?.close();
    this.lastFrame = null;
  }

  dispose() {
    this.disposed = true;
    this.reset();
  }

  /** 不支持时报告：4:4:4 的包按 h264 走同一路径，报告名带上 444 标记供界面给出改用 H.264 的指引 */
  private unsupported(packet: VideoPacket, codec: string | null) {
    this.options.onUnsupported(codec && VideoPlayer.is444(codec) ? "h264-444" : packet.codec);
  }

  /**
   * 探测可用的硬件加速档：先 prefer-hardware，不支持再显式 no-preference。
   * 都不支持返回 null；环境缺 isConfigSupported 时按现行配置直连（prefer-hardware）。
   */
  private static async pickAcceleration(config: VideoDecoderConfig): Promise<HardwareAcceleration | null> {
    if (typeof VideoDecoder.isConfigSupported !== "function") return "prefer-hardware";
    const probe = async (acceleration: HardwareAcceleration) => {
      try {
        const support = await VideoDecoder.isConfigSupported({ ...config, hardwareAcceleration: acceleration });
        return support.supported === true;
      } catch {
        return false;
      }
    };
    if (await probe("prefer-hardware")) return "prefer-hardware";
    if (await probe("no-preference")) return "no-preference";
    return null;
  }

  /** 首关键帧到达：进入「配置中」，异步探测后同步建解码器；探测期间帧只确认不入队 */
  private beginConfigure(packet: VideoPacket) {
    if (!VideoPlayer.supported()) {
      this.unsupported(packet, null);
      return;
    }
    const codec = codecString(packet.codec, packet.payload);
    if (!codec) {
      this.unsupported(packet, null);
      return;
    }
    const key = `${codec}:${packet.width}x${packet.height}`;
    const base: VideoDecoderConfig = {
      codec,
      optimizeForLatency: true,
    };
    if (packet.codec === "h264" || packet.codec === "h265") {
      // Annex-B 起始码格式（Chromium/WebView2 支持；上游三端同样约定）
      (base as VideoDecoderConfig & { avc?: { format: string } }).avc = { format: "annexb" };
    }
    const generation = ++this.probeGen;
    this.configuring = true;
    // 触发配置的首关键帧本身被丢弃，配置完成后必须补一帧关键帧
    this.droppedDuringConfig = true;
    void this.probeAndConfigure(generation, packet, codec, key, base);
  }

  private async probeAndConfigure(
    generation: number,
    packet: VideoPacket,
    codec: string,
    key: string,
    base: VideoDecoderConfig,
  ) {
    const acceleration = await VideoPlayer.pickAcceleration(base);
    // 探测期间被 reset/dispose（或又开始了新一轮配置）：本次结果作废
    if (this.disposed || generation !== this.probeGen) return;
    this.configuring = false;
    if (acceleration === null) {
      this.unsupported(packet, codec);
      return;
    }
    try {
      const decoder = new VideoDecoder({
        output: (frame) => this.draw(frame),
        error: () => {
          this.reset();
          this.options.requestKeyframe();
        },
      });
      decoder.configure({ ...base, hardwareAcceleration: acceleration });
      this.decoder = decoder;
      this.configKey = key;
      this.waitKey = true;
    } catch {
      this.unsupported(packet, codec);
      return;
    }
    if (this.droppedDuringConfig) {
      // 探测窗口里丢弃过帧（至少是触发配置的关键帧）：补一帧关键帧再恢复解码
      this.droppedDuringConfig = false;
      this.options.requestKeyframe();
    }
  }

  private draw(frame: VideoFrame) {
    if (this.disposed) {
      frame.close();
      return;
    }
    const canvas = this.options.canvas;
    if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
      canvas.width = frame.displayWidth;
      canvas.height = frame.displayHeight;
      this.options.onResize(frame.displayWidth, frame.displayHeight);
    }
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.drawImage(frame, 0, 0);
      this.options.onFirstFrame();
    }
    this.lastFrame?.close();
    this.lastFrame = frame;
  }

  push(packet: VideoPacket) {
    if (this.disposed) return;
    if (packet.codec !== "h264" && packet.codec !== "h265" && packet.codec !== "av1") {
      // 不认识的编码：不猜、不送解码器，但照常确认（与上游两端口径一致）
      this.options.onAck(packet.seq, packet.stream);
      return;
    }
    if (this.configuring) {
      // 配置探测进行中：照常确认后丢弃（push 同步、探测异步），避免被控端在途窗口停住；
      // 配置完成后由 probeAndConfigure 统一补一帧关键帧
      this.droppedDuringConfig = true;
      this.options.onAck(packet.seq, packet.stream);
      return;
    }
    if (!this.decoder || this.configKey === "") {
      if (!packet.key) {
        // 等关键帧期间：丢弃并确认，避免被控端在途窗口停住
        this.options.onAck(packet.seq, packet.stream);
        this.options.requestKeyframe();
        return;
      }
      // 首关键帧触发异步配置探测，本帧确认后丢弃（恢复解码前会补关键帧）
      this.beginConfigure(packet);
      this.options.onAck(packet.seq, packet.stream);
      return;
    }
    if (this.waitKey && !packet.key) {
      this.options.onAck(packet.seq, packet.stream);
      return;
    }
    if (packet.key) this.waitKey = false;
    const decoder = this.decoder;
    if (!decoder || decoder.state !== "configured") {
      this.options.onAck(packet.seq, packet.stream);
      return;
    }
    try {
      const chunk = new EncodedVideoChunk({
        type: packet.key ? "key" : "delta",
        timestamp: Math.round(packet.captureUs % 2 ** 53),
        data: packet.payload,
      });
      decoder.decode(chunk);
      if (decoder.decodeQueueSize > 40) {
        this.options.requestKeyframe();
      }
    } catch {
      this.reset();
      this.options.requestKeyframe();
    }
    this.options.onAck(packet.seq, packet.stream);
  }
}
