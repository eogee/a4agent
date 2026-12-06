// WebCodecs 解码：Airhand 画面包（H.264/H.265 Annex-B 或 AV1）→ canvas。
// 头格式与 `media.ts` 一致；确认（ack）在包交给解码器之后发出（累积确认按路）。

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
  private lastFrame: VideoFrame | null = null;
  private options: PlayerOptions;
  private disposed = false;

  constructor(options: PlayerOptions) {
    this.options = options;
  }

  static supported(): boolean {
    return typeof VideoDecoder !== "undefined" && typeof EncodedVideoChunk !== "undefined";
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
    this.lastFrame?.close();
    this.lastFrame = null;
  }

  dispose() {
    this.disposed = true;
    this.reset();
  }

  private configure(packet: VideoPacket): boolean {
    if (!VideoPlayer.supported()) return false;
    const codec = codecString(packet.codec, packet.payload);
    if (!codec) {
      this.options.onUnsupported(packet.codec);
      return false;
    }
    const key = `${codec}:${packet.width}x${packet.height}`;
    if (this.decoder && this.configKey === key) return true;
    this.reset();
    const config: VideoDecoderConfig = {
      codec,
      optimizeForLatency: true,
      hardwareAcceleration: "prefer-hardware",
    };
    if (packet.codec === "h264" || packet.codec === "h265") {
      // Annex-B 起始码格式（Chromium/WebView2 支持；上游三端同样约定）
      (config as VideoDecoderConfig & { avc?: { format: string } }).avc = { format: "annexb" };
    }
    try {
      this.decoder = new VideoDecoder({
        output: (frame) => this.draw(frame),
        error: () => {
          this.reset();
          this.options.requestKeyframe();
        },
      });
      this.decoder.configure(config);
      this.configKey = key;
      this.waitKey = true;
      return true;
    } catch {
      this.options.onUnsupported(packet.codec);
      return false;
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
    if (!this.decoder || this.configKey === "") {
      if (!packet.key) {
        // 等关键帧期间：丢弃并确认，避免被控端在途窗口停住
        this.options.onAck(packet.seq, packet.stream);
        this.options.requestKeyframe();
        return;
      }
      if (!this.configure(packet)) {
        this.options.onAck(packet.seq, packet.stream);
        return;
      }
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
