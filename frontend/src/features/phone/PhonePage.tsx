import { useEffect, useRef, useState } from "react";
import { Copy } from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { SegmentedControl } from "@/components/SegmentedControl";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useI18n } from "@/i18n";
import { apiGet, apiSend } from "@/lib/api";
import { errorMessage } from "@/lib/errors";
import { renderQrCode } from "@/lib/qrcode";
import { cn } from "@/lib/utils";
import type { HookStatus, PhoneConfig, TestResult } from "./types";

const ENGINES = ["claude", "codex", "zcode", "qoder", "workbuddy", "dsh", "opencode"];

const ENGINE_LABELS: Record<string, string> = {
  claude: "Claude Code",
  codex: "Codex",
  zcode: "ZCode",
  qoder: "Qoder",
  workbuddy: "WorkBuddy",
  dsh: "DeepSeek Harness",
  opencode: "OpenCode",
};

const TIMEOUT_LABELS: Record<number, string> = {
  30: "30 秒",
  60: "60 秒",
  120: "2 分钟",
  300: "5 分钟",
};

function middleEllipsis(path: string): string {
  return path.length > 30 ? `${path.slice(0, 14)}…${path.slice(-12)}` : path;
}

async function copyText(value: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    try {
      const area = document.createElement("textarea");
      area.value = value;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand("copy");
      area.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

function QrBox({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ref.current) renderQrCode(ref.current, text);
  }, [text]);
  return <div ref={ref} className="flex size-[148px] items-center justify-center rounded border border-border bg-card" />;
}

export function PhonePage() {
  const { t, fmt } = useI18n();
  const [config, setConfig] = useState<PhoneConfig | null>(null);
  const [hook, setHook] = useState<HookStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ title: string; message: string } | null>(null);
  const [topicConfirm, setTopicConfirm] = useState(false);

  const [enabled, setEnabled] = useState(false);
  const [desktop, setDesktop] = useState(true);
  const [server, setServer] = useState("");
  const [topic, setTopic] = useState("");
  const [token, setToken] = useState("");
  const [events, setEvents] = useState({ success: true, failed: true, timeout: true, cancelled: false });

  const applyHook = (status: HookStatus) => {
    setHook(status);
    if (typeof status.desktop === "boolean") setDesktop(status.desktop);
  };

  const fill = (cfg: PhoneConfig) => {
    setConfig(cfg);
    setEnabled(cfg.enabled);
    setDesktop(cfg.desktop !== false);
    setServer(cfg.server || "");
    setTopic(cfg.topic || "");
    setToken("");
    setEvents({
      success: cfg.events?.success !== false,
      failed: cfg.events?.failed !== false,
      timeout: cfg.events?.timeout !== false,
      cancelled: cfg.events?.cancelled === true,
    });
  };

  const copyTopic = async () => {
    const value = topic.trim();
    if (value && (await copyText(value))) toast(t("已复制"), { duration: 1200 });
  };

  const load = async () => {
    setLoading(true);
    setError("");
    try {
      fill(await apiGet<PhoneConfig>("/phone/config"));
    } catch (err) {
      setError(errorMessage(err, fmt));
    } finally {
      setLoading(false);
    }
    try {
      applyHook(await apiGet<HookStatus>("/phone/hook/status"));
    } catch {
      /* 会话交互状态失败静默：随主配置一起由空态兜底 */
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const save = async (): Promise<PhoneConfig | null> => {
    setSaving(true);
    try {
      const cfg = await apiSend<PhoneConfig>("/phone/config", "PUT", {
        enabled,
        desktop,
        server: server.trim(),
        topic: topic.trim(),
        token: token.trim(),
        events,
      });
      fill(cfg);
      return cfg;
    } catch (err) {
      toast(errorMessage(err, fmt));
      return null;
    } finally {
      setSaving(false);
    }
  };

  const saveAndToast = async () => {
    if (await save()) toast(t("已保存"));
  };

  const testPush = async () => {
    if (!(await save())) return;
    try {
      const result = await apiSend<TestResult>("/phone/test", "POST", {});
      if (result.sent) toast(t("测试通知已发出，请查看手机"));
      else setNotice({ title: t("测试通知"), message: fmt("推送失败：{0}", result.detail || t("未知原因")) });
    } catch (err) {
      setNotice({ title: t("测试通知"), message: errorMessage(err, fmt) });
    }
  };

  const testDesktop = async () => {
    if (!(await save())) return;
    try {
      const result = await apiSend<TestResult>("/phone/test/desktop", "POST", {});
      if (result.sent) toast(t("桌面横幅已触发，请看右下角系统通知"));
      else {
        setNotice({
          title: t("测试桌面横幅"),
          message: fmt(
            "桌面横幅未发出：{0}（非 Windows 系统、或系统通知被禁用）",
            result.detail || t("未知原因"),
          ),
        });
      }
    } catch (err) {
      setNotice({ title: t("测试桌面横幅"), message: errorMessage(err, fmt) });
    }
  };

  const regenerateTopic = async () => {
    setTopicConfirm(false);
    try {
      fill(await apiSend<PhoneConfig>("/phone/topic/regenerate", "POST", {}));
      toast(t("已生成新话题，请重新扫码订阅"));
    } catch (err) {
      toast(errorMessage(err, fmt));
    }
  };

  const changeMode = async (mode: "home" | "out") => {
    try {
      const status = await apiSend<HookStatus>("/phone/hook/config", "PUT", { mode });
      setHook(status);
      toast(
        status.mode === "out"
          ? t("外出模式：提问/权限请求推手机作答")
          : t("终端优先：手机不参与交互"),
      );
    } catch (err) {
      toast(errorMessage(err, fmt));
    }
  };

  const changeTimeout = async (timeout: number) => {
    try {
      setHook(await apiSend<HookStatus>("/phone/hook/config", "PUT", { timeout }));
    } catch (err) {
      toast(errorMessage(err, fmt));
    }
  };

  const toggleEngine = async (engine: string, registered: boolean) => {
    try {
      const result = await apiSend<{ engines: HookStatus["engines"] }>(
        `/phone/hook/${registered ? "unregister" : "register"}`,
        "POST",
        { engine },
      );
      setHook((current) => (current ? { ...current, engines: result.engines } : current));
    } catch (err) {
      toast(errorMessage(err, fmt));
    }
  };

  const mobileStatus = !enabled ? t("已关闭") : topic ? t("已开启") : t("待生成话题");
  const desktopStatus = desktop ? t("已开启") : t("已关闭");

  return (
    <div className="space-y-4">
      {loading ? (
        <div className="rounded-lg border border-dashed border-border bg-card py-12 text-center text-sm text-muted-foreground">
          {t("加载中…")}
        </div>
      ) : error ? (
        <div className="rounded-lg border border-dashed border-border bg-card py-12 text-center text-sm text-destructive">
          {fmt("加载失败：{0}", error)}
        </div>
      ) : config ? (
        <>
          <section className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-lg border border-border bg-card px-4 py-3 shadow-sm">
            <span className="inline-flex items-center gap-2 text-sm">
              <span className={cn("size-2 rounded-full", enabled ? "bg-success" : "bg-muted-foreground/40")} />
              {t("手机推送")}：{mobileStatus}
            </span>
            <span className="inline-flex items-center gap-2 text-sm">
              <span className={cn("size-2 rounded-full", desktop ? "bg-success" : "bg-muted-foreground/40")} />
              {t("桌面横幅")}：{desktopStatus}
            </span>
            <span className="text-xs text-muted-foreground">
              {t("桌面横幅由 a4agent 常驻进程代发（hook 事件经请求文件队列，每 2 秒扫描一次），请保持 a4agent 运行；关闭 a4agent 后手机推送仍可用，桌面横幅会静默丢弃。")}
            </span>
          </section>

          <div className="grid gap-4 lg:grid-cols-2">
            <section className="rounded-lg border border-border bg-card p-4 shadow-sm">
              <h2 className="text-sm font-semibold">{t("手机推送")}</h2>
              <div className="mt-3 space-y-3 text-sm">
                <label className="flex items-center gap-2">
                  <Switch
                    checked={enabled}
                    onCheckedChange={setEnabled}
                    aria-label={t("启用通知")}
                  />
                  {t("启用通知")}
                  <span className="text-xs text-muted-foreground">{t("开启后，任务完成/失败/超时等终态实时推送手机")}</span>
                </label>
                <label className="flex items-center gap-2">
                  <Switch
                    checked={desktop}
                    onCheckedChange={setDesktop}
                    aria-label={t("桌面横幅")}
                  />
                  {t("桌面横幅")}
                  <span className="text-xs text-muted-foreground">{t("同一事件同时弹出 Windows 系统通知；与手机推送互不影响，可单独关闭")}</span>
                </label>
                <div className="space-y-1">
                  <label className="font-medium" htmlFor="phone-server">ntfy 服务器</label>
                  <Input id="phone-server" value={server} placeholder="https://ntfy.sh" onChange={(e) => setServer(e.target.value)} />
                </div>
                <div className="space-y-1">
                  <label className="font-medium" htmlFor="phone-topic">话题</label>
                  <div className="flex gap-2">
                    <Input id="phone-topic" value={topic} onChange={(e) => setTopic(e.target.value)} />
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      className="size-8 shrink-0"
                      aria-label={t("复制")}
                      title={t("复制")}
                      disabled={!topic.trim()}
                      onClick={() => void copyTopic()}
                    >
                      <Copy aria-hidden />
                    </Button>
                    <Button type="button" variant="outline" onClick={() => setTopicConfirm(true)}>
                      {t("换一个")}
                    </Button>
                  </div>
                </div>
                <div className="space-y-1">
                  <label className="font-medium" htmlFor="phone-token">访问令牌</label>
                  <Input
                    id="phone-token"
                    type="password"
                    value={token}
                    placeholder={config.token_set ? t("已设置；留空保持不变") : t("可选；自建 ntfy 服务开启鉴权时填写")}
                    onChange={(e) => setToken(e.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <span className="font-medium">{t("推送时机")}</span>
                  <div className="flex flex-wrap gap-4">
                    {([
                      ["success", t("成功")],
                      ["failed", t("失败")],
                      ["timeout", t("超时")],
                      ["cancelled", t("已取消")],
                    ] as const).map(([key, label]) => (
                      <label key={key} className="inline-flex items-center gap-1.5">
                        <input
                          type="checkbox"
                          className="size-4 accent-success"
                          checked={events[key]}
                          onChange={(e) => setEvents((current) => ({ ...current, [key]: e.target.checked }))}
                        />
                        {label}
                      </label>
                    ))}
                  </div>
                </div>
                <div className="flex flex-wrap gap-2 pt-1">
                  <Button type="button" onClick={() => void saveAndToast()} disabled={saving}>
                    {t("保存")}
                  </Button>
                  <Button type="button" variant="outline" onClick={() => void testPush()}>
                    {t("发送测试通知")}
                  </Button>
                  <Button type="button" variant="outline" onClick={() => void testDesktop()}>
                    {t("测试桌面横幅")}
                  </Button>
                </div>
              </div>
            </section>

            <section className="rounded-lg border border-border bg-card p-4 shadow-sm">
              <h2 className="text-sm font-semibold">{t("手机订阅")}</h2>
              <div className="mt-3 flex flex-wrap items-start gap-4">
                <QrBox text={config.qr_payload} />
                <div className="min-w-0 flex-1 space-y-1 text-sm text-muted-foreground">
                  <p>{t("1. 安装 ntfy App")}</p>
                  <p>{t("2. 扫码或手动输入话题")}</p>
                  <p>{t("3. 在订阅设置里开启「即时交付」")}</p>
                  <p className="pt-2 text-xs break-all">
                    {t("订阅地址：")}
                    <span className="text-foreground">{config.subscribe_url || "—"}</span>
                  </p>
                  <p className="text-xs">{t("话题即凭据：拿到话题的人都能收到通知，请勿公开分享。")}</p>
                </div>
              </div>
            </section>
          </div>

          <section className="rounded-lg border border-border bg-card p-4 shadow-sm">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold">{t("会话交互")}</h2>
            </div>
            {hook && (
              <div className="mt-3 space-y-3">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="text-sm font-medium">{t("交互模式")}</span>
                  <SegmentedControl
                    value={hook.mode}
                    size="sm"
                    options={[
                      { value: "home", label: t("终端优先") },
                      { value: "out", label: t("外出 · 手机优先") },
                    ]}
                    onChange={(mode) => void changeMode(mode)}
                  />
                  <span className="text-sm font-medium">{t("作答等待")}</span>
                  <Select
                    value={String(hook.timeout)}
                    onChange={(value) => void changeTimeout(Number(value))}
                    options={[30, 60, 120, 300].map((value) => ({
                      value: String(value),
                      label: t(TIMEOUT_LABELS[value]),
                    }))}
                    className="w-32"
                  />
                </div>
                <p className="text-xs text-muted-foreground">
                  {t("外出·手机优先模式下，手机超过这个时间没回复，就自动切回终端继续等。WorkBuddy 最多只能等 45 秒，选更大的值对它无效。")}
                </p>
                <div className="overflow-hidden rounded-md border border-border">
                  <table className="w-full table-fixed text-sm">
                    <thead>
                      <tr className="border-b border-border bg-muted/50 text-left text-xs text-muted-foreground">
                        <th className="w-[18%] px-3 py-1.5 font-medium">{t("宿主")}</th>
                        <th className="w-[52%] px-3 py-1.5 font-medium">{t("配置文件")}</th>
                        <th className="w-[14%] px-3 py-1.5 font-medium">{t("状态")}</th>
                        <th className="w-[16%] px-3 py-1.5 text-right font-medium">{t("操作")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {ENGINES.map((engine) => {
                        const item = hook.engines[engine];
                        return (
                          <tr key={engine} className="border-b border-border last:border-0">
                            <td className="px-3 py-1.5">{ENGINE_LABELS[engine] ?? engine}</td>
                            <td className="truncate px-3 py-1.5 text-xs text-muted-foreground" title={item?.path}>
                              {item?.path ? middleEllipsis(item.path) : "—"}
                            </td>
                            <td className="px-3 py-1.5">
                              <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                                <span
                                  className={cn(
                                    "size-1.5 rounded-full",
                                    item?.registered ? "bg-success" : "bg-muted-foreground/40",
                                  )}
                                  aria-hidden
                                />
                                {item?.registered ? t("已注册") : t("未注册")}
                              </span>
                            </td>
                            <td className="px-3 py-1.5 text-right">
                              <Button
                                type="button"
                                size="xs"
                                variant={item?.registered ? "outline" : "default"}
                                onClick={() => void toggleEngine(engine, !!item?.registered)}
                              >
                                {item?.registered ? t("移除") : t("注册")}
                              </Button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <p className="text-xs text-muted-foreground">
                  {t("DSH 注册会把内置 Cordis 插件挂进各 profile，重启 dsh 后生效。OpenCode 注册即开启服务事件监听（会话终局提醒 + 外出模式权限批办），不写入它的任何文件。")}
                </p>
              </div>
            )}
          </section>
        </>
      ) : null}

      <ConfirmDialog
        open={topicConfirm}
        onOpenChange={setTopicConfirm}
        title={t("重置话题")}
        description={t("换一个新话题？当前话题立即作废，手机需要重新扫码订阅。")}
        confirmText={t("换一个")}
        onConfirm={() => void regenerateTopic()}
      />
      <Dialog open={notice !== null} onOpenChange={(open) => { if (!open) setNotice(null); }}>
        <DialogContent showCloseButton={false} className="sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle>{notice?.title ?? ""}</DialogTitle>
          </DialogHeader>
          <p className="text-sm whitespace-pre-wrap text-muted-foreground">{notice?.message ?? ""}</p>
          <DialogFooter>
            <Button type="button" onClick={() => setNotice(null)}>{t("关闭")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
