import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import { MarkdownBody } from "@/components/MarkdownBody";
import { OverlayScrollbar } from "@/components/OverlayScrollbar";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useI18n } from "@/i18n";
import { apiGet, apiSend } from "@/lib/api";
import { errorMessage } from "@/lib/errors";
import {
  breakingChangesFor,
  formatBytes,
  type DownloadProgress,
  type UpdateCheck,
} from "./logic";

interface UpdateContextValue {
  checkUpdate: (silent?: boolean) => Promise<void>;
}

const UpdateContext = createContext<UpdateContextValue | null>(null);

export function UpdateProvider({ children }: { children: ReactNode }) {
  const { t, fmt } = useI18n();
  const [prompt, setPrompt] = useState<UpdateCheck | null>(null);
  const [download, setDownload] = useState<{ version: string } | null>(null);
  const [progress, setProgress] = useState<DownloadProgress | null>(null);
  const [applyVersion, setApplyVersion] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);

  const checkUpdate = useCallback(
    async (silent = false) => {
      try {
        const result = await apiGet<UpdateCheck>("/update/check");
        if (result.status === "update_available") {
          if (result.downloaded) {
            setApplyVersion(result.downloaded_version || result.latest_version || "");
          } else {
            setPrompt(result);
          }
          return;
        }
        if (silent) return;
        if (result.status === "up_to_date") {
          toast(fmt("已是最新版本 v{0}", result.current_version ?? ""));
        } else if (result.status === "ignored") {
          toast(fmt("已忽略该版本（v{0}）", result.latest_version ?? ""));
        } else if (result.status === "too_old") {
          toast(result.error || t("当前版本过旧，请下载完整安装包更新"));
        } else {
          toast(fmt("检查更新失败：{0}", result.error || t("网络或服务器不可达")));
        }
      } catch (error) {
        if (!silent) toast(fmt("检查更新失败：{0}", errorMessage(error, fmt)));
      }
    },
    [fmt, t],
  );

  useEffect(() => {
    void checkUpdate(true);
  }, []);

  useEffect(() => {
    if (!download) return;
    let cancelled = false;

    const tick = async () => {
      try {
        const next = await apiGet<DownloadProgress>("/update/progress");
        if (cancelled) return;
        setProgress(next);
        if (next.status === "done") {
          setDownload(null);
          setApplyVersion(next.version || download.version);
        } else if (next.status === "cancelled") {
          setDownload(null);
          toast(t("已取消下载"));
        } else if (next.status === "failed") {
          setDownload(null);
          toast(fmt("下载失败：{0}", next.error || t("未知错误")));
        }
      } catch {
        /* 瞬时错误继续轮询 */
      }
    };

    const timer = setInterval(() => void tick(), 500);
    void tick();
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [download, fmt, t]);

  const startDownload = async (version: string) => {
    setPrompt(null);
    setProgress(null);
    setDownload({ version });
    try {
      await apiSend("/update/download", "POST", { version });
    } catch (error) {
      setDownload(null);
      toast(fmt("开始下载失败：{0}", errorMessage(error, fmt)));
    }
  };

  const cancelDownload = async () => {
    setDownload(null);
    setProgress(null);
    try {
      await apiSend("/update/cancel", "POST", {});
    } catch {
      /* 取消失败不阻塞关闭弹层 */
    }
    toast(t("已取消下载"));
  };

  const ignoreVersion = async (version: string) => {
    setPrompt(null);
    try {
      await apiSend("/update/ignore", "POST", { version });
    } catch {
      /* 忽略失败不打扰（与旧实现一致） */
    }
  };

  const applyUpdate = async () => {
    setApplying(true);
    try {
      await apiSend("/update/apply", "POST", {});
      setApplyVersion(null);
      toast(t("正在启动更新安装程序，a4agent 即将关闭…"), { duration: Infinity });
    } catch (error) {
      toast(fmt("启动更新失败：{0}", errorMessage(error, fmt)));
    } finally {
      setApplying(false);
    }
  };

  const breaking = prompt ? breakingChangesFor(prompt.current_version, prompt.latest_version) : [];
  const percent = progress?.total
    ? Math.min(100, Math.round(((progress.downloaded || 0) / progress.total) * 100))
    : 0;
  const notes = (prompt?.notes || "").trim();
  const notesUrl = prompt?.notes_url && /^https:\/\//.test(prompt.notes_url) ? prompt.notes_url : "";

  const value = useMemo<UpdateContextValue>(() => ({ checkUpdate }), [checkUpdate]);

  return (
    <UpdateContext.Provider value={value}>
      {children}

      <Dialog open={prompt !== null} onOpenChange={(open) => { if (!open) setPrompt(null); }}>
        <DialogContent className="sm:max-w-[720px]">
          <DialogHeader>
            <DialogTitle>{fmt("发现新版本 v{0}", prompt?.latest_version ?? "")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              {fmt("当前 v{0} → 最新 v{1}", prompt?.current_version ?? "", prompt?.latest_version ?? "")}
            </p>
            {breaking.map((change) => (
              <div key={change.title} className="rounded-md border border-warning/30 bg-warning/5 p-3">
                <p className="text-sm font-medium text-warning">
                  {fmt("破坏性变更：{0}", t(change.title))}
                </p>
                <p className="mt-1 text-sm text-muted-foreground">{t(change.detail)}</p>
              </div>
            ))}
            <OverlayScrollbar className="max-h-72 rounded-md border border-border bg-card" scrollClassName="p-3">
              {notes ? <MarkdownBody text={notes} /> : <p className="text-sm text-muted-foreground">{t("暂无更新说明")}</p>}
            </OverlayScrollbar>
            {notesUrl && (
              <a
                href={notesUrl}
                target="_blank"
                rel="noopener"
                className="inline-block text-sm text-success-strong hover:underline"
              >
                {t("查看完整发布说明")}
              </a>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setPrompt(null)}>
              {t("暂不")}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => void ignoreVersion(prompt?.latest_version ?? "")}
            >
              {t("忽略此版本")}
            </Button>
            <Button
              type="button"
              onClick={() => void startDownload(prompt?.latest_version ?? "")}
              disabled={!prompt?.latest_version}
            >
              {t("立即下载更新")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={download !== null} onOpenChange={() => undefined}>
        <DialogContent showCloseButton={false} className="sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle>{fmt("正在下载更新 v{0}", download?.version ?? "")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-2">
            <div className="h-2 overflow-hidden rounded-full bg-muted">
              <div className="h-full rounded-full bg-success transition-[width]" style={{ width: `${percent}%` }} />
            </div>
            <p className="text-sm text-muted-foreground">
              {!progress || progress.status === "queued"
                ? t("准备中…")
                : progress.total
                  ? fmt("已下载 {0} / {1}", formatBytes(progress.downloaded), formatBytes(progress.total))
                  : fmt("已下载 {0}", formatBytes(progress.downloaded))}
            </p>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => void cancelDownload()}>
              {t("取消下载")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={applyVersion !== null} onOpenChange={(open) => { if (!open) setApplyVersion(null); }}>
        <DialogContent showCloseButton={false} className="sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle>{t("更新包下载完成")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-2 text-sm">
            <p>{fmt("v{0} 安装包已下载并通过 SHA256 校验。", applyVersion ?? "")}</p>
            <p className="text-warning">
              {t("是否现在运行安装程序完成更新？更新过程中 a4agent 将自动关闭。")}
            </p>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setApplyVersion(null)} disabled={applying}>
              {t("稍后")}
            </Button>
            <Button type="button" onClick={() => void applyUpdate()} disabled={applying}>
              {t("立即更新")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </UpdateContext.Provider>
  );
}

export function useUpdater(): UpdateContextValue {
  const value = useContext(UpdateContext);
  if (!value) throw new Error("useUpdater must be used inside UpdateProvider");
  return value;
}
