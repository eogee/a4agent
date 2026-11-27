import {
  createContext,
  useCallback,
  useContext,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ChevronUp, Folder, HardDrive, Home } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { OverlayScrollbar } from "@/components/OverlayScrollbar";
import { useI18n } from "@/i18n";

export interface DirPickerOptions {
  title?: string;
  start?: string;
  tip?: string;
}

interface DirEntry {
  name: string;
  path: string;
}

interface DirListing {
  path: string;
  parent: string | null;
  home: string;
  drives: string[];
  dirs: DirEntry[];
  truncated: boolean;
}

interface PendingPick {
  options: DirPickerOptions;
  resolve: (value: string | null) => void;
}

interface DirPickerValue {
  pick: (options?: DirPickerOptions) => Promise<string | null>;
}

const DirPickerContext = createContext<DirPickerValue | null>(null);

async function listDirs(path: string): Promise<DirListing> {
  const response = await fetch(`/api/v1/fs/dirs?path=${encodeURIComponent(path)}`);
  if (!response.ok) {
    let detail = "";
    try {
      const body = (await response.json()) as { detail?: unknown };
      if (typeof body.detail === "string") detail = body.detail;
    } catch {
      /* 非 JSON 错误体：走 HTTP 文案 */
    }
    throw new Error(detail || `HTTP ${response.status}`);
  }
  return (await response.json()) as DirListing;
}

export function DirPickerProvider({ children }: { children: ReactNode }) {
  const { t, fmt } = useI18n();
  const [pending, setPending] = useState<PendingPick | null>(null);
  const [listing, setListing] = useState<DirListing | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [manualPath, setManualPath] = useState("");
  const requestSeq = useRef(0);

  const finish = useCallback((value: string | null) => {
    setPending((current) => {
      current?.resolve(value);
      return null;
    });
    setListing(null);
    setError("");
    setManualPath("");
    setLoading(false);
  }, []);

  const load = useCallback(
    async (path: string) => {
      const seq = ++requestSeq.current;
      setLoading(true);
      setError("");
      try {
        const data = await listDirs(path);
        if (seq !== requestSeq.current) return;
        setListing(data);
      } catch (err) {
        if (seq !== requestSeq.current) return;
        setError(fmt("读取失败：{0}", err instanceof Error ? err.message : String(err)));
      } finally {
        if (seq === requestSeq.current) setLoading(false);
      }
    },
    [fmt],
  );

  const pick = useCallback(
    async (options: DirPickerOptions = {}) => {
      const nativePicker = window.pywebview?.api?.select_folder;
      if (typeof nativePicker === "function") {
        try {
          const picked = await nativePicker();
          return picked || null;
        } catch {
          /* 桥调用失败：退回内置浏览（与旧实现 available=false 同口径） */
        }
      }
      return new Promise<string | null>((resolve) => {
        setPending({ options, resolve });
        void load(options.start || "");
      });
    },
    [load],
  );

  const confirm = () => {
    if (!listing?.path) {
      toast(t("请先进入一个文件夹再确认"));
      return;
    }
    finish(listing.path);
  };

  const defaultTip = t("点文件夹进入下一级；进到目标文件夹后点「选择此文件夹」");

  return (
    <DirPickerContext.Provider value={{ pick }}>
      {children}
      <Dialog
        open={pending !== null}
        onOpenChange={(open) => {
          if (!open) finish(null);
        }}
      >
        <DialogContent className="sm:max-w-[620px]" showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>{pending?.options.title || t("选择文件夹")}</DialogTitle>
          </DialogHeader>

          <div className="flex min-w-0 items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!listing?.parent}
              onClick={() => void load(listing?.parent ?? "")}
            >
              <ChevronUp aria-hidden />
              {t("上级")}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void load(listing?.home || "~")}
            >
              <Home aria-hidden />
              {t("主目录")}
            </Button>
            <span className="min-w-0 flex-1 truncate text-sm font-medium" title={listing?.path || ""}>
              {listing?.path || t("我的电脑")}
            </span>
          </div>

          {!!listing?.drives.length && (
            <div className="flex flex-wrap gap-1.5">
              {listing.drives.map((drive) => (
                <Button
                  key={drive}
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => void load(drive)}
                >
                  <HardDrive aria-hidden />
                  {drive}
                </Button>
              ))}
            </div>
          )}

          <OverlayScrollbar
            className="h-64 rounded-md border border-border bg-card"
            scrollClassName="p-1"
          >
            {loading ? (
              <div className="p-4 text-sm text-muted-foreground">{t("加载中…")}</div>
            ) : error ? (
              <div className="p-4 text-sm text-destructive">{error}</div>
            ) : listing?.dirs.length ? (
              <div className="flex flex-col">
                {listing.dirs.map((dir) => (
                  <button
                    key={dir.path}
                    type="button"
                    className="flex h-8 items-center gap-2 rounded px-2 text-left text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
                    title={dir.path}
                    onClick={() => void load(dir.path)}
                  >
                    <Folder className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="truncate">{dir.name}</span>
                  </button>
                ))}
                {listing.truncated && (
                  <p className="px-2 py-1.5 text-xs text-muted-foreground">
                    {t("子目录过多，仅列出前面部分")}
                  </p>
                )}
              </div>
            ) : (
              <div className="p-4 text-sm text-muted-foreground">{t("没有子文件夹")}</div>
            )}
          </OverlayScrollbar>

          <div className="flex items-center gap-2">
            <Input
              value={manualPath}
              placeholder={t("文件夹路径")}
              onChange={(event) => setManualPath(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  if (manualPath.trim()) void load(manualPath.trim());
                }
              }}
            />
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                if (manualPath.trim()) void load(manualPath.trim());
              }}
            >
              {t("打开")}
            </Button>
          </div>

          <p className="text-xs text-muted-foreground">{pending?.options.tip || defaultTip}</p>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => finish(null)}>
              {t("取消")}
            </Button>
            <Button type="button" onClick={confirm}>
              {t("选择此文件夹")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </DirPickerContext.Provider>
  );
}

export function useDirPicker(): DirPickerValue {
  const value = useContext(DirPickerContext);
  if (!value) throw new Error("useDirPicker must be used inside DirPickerProvider");
  return value;
}
