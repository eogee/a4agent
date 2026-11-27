import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { OverlayScrollbar } from "@/components/OverlayScrollbar";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useI18n } from "@/i18n";
import { apiGet, apiPostForm } from "@/lib/api";
import { errorMessage } from "@/lib/errors";
import { cn } from "@/lib/utils";

interface FeedbackContext {
  log_path: string;
  log_exists: boolean;
}

interface ImageItem {
  file: File;
  url: string;
}

const MAX_IMAGES = 10;
const MAX_IMAGE_BYTES = 1024 * 1024;

export function FeedbackDialog({
  open: isOpen,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t, fmt } = useI18n();
  const [context, setContext] = useState<FeedbackContext | null>(null);
  const [kind, setKind] = useState<"bug" | "feature">("bug");
  const [content, setContent] = useState("");
  const [contact, setContact] = useState("");
  const [includeLog, setIncludeLog] = useState(false);
  const [images, setImages] = useState<ImageItem[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    setKind("bug");
    setContent("");
    setContact("");
    setIncludeLog(false);
    setImages((current) => {
      current.forEach((item) => URL.revokeObjectURL(item.url));
      return [];
    });
    apiGet<FeedbackContext>("/feedback/context")
      .then((data) => {
        if (!cancelled) setContext(data);
      })
      .catch((error) => {
        if (!cancelled) toast(errorMessage(error, fmt));
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  const close = (next: boolean) => {
    if (!next) {
      setImages((current) => {
        current.forEach((item) => URL.revokeObjectURL(item.url));
        return [];
      });
    }
    onOpenChange(next);
  };

  const addFiles = (list: FileList | File[]) => {
    const rejected: string[] = [];
    const next: ImageItem[] = [];
    Array.from(list).forEach((file) => {
      if (images.length + next.length >= MAX_IMAGES) {
        rejected.push(fmt("{0}：最多 {1} 张", file.name, MAX_IMAGES));
        return;
      }
      if (!file.type || !file.type.startsWith("image/")) {
        rejected.push(fmt("{0}：不是图片", file.name));
        return;
      }
      if (file.size > MAX_IMAGE_BYTES) {
        rejected.push(fmt("{0}：超过 1MB", file.name));
        return;
      }
      next.push({ file, url: URL.createObjectURL(file) });
    });
    if (next.length) setImages((current) => [...current, ...next]);
    if (rejected.length) toast(rejected.join("；"));
  };

  const removeImage = (index: number) => {
    setImages((current) => {
      const item = current[index];
      if (item) URL.revokeObjectURL(item.url);
      return current.filter((_, position) => position !== index);
    });
  };

  const submit = async () => {
    const text = content.trim();
    if (text.length < 5) {
      toast(t("请先填写问题描述（至少 5 个字）"));
      return;
    }
    setSubmitting(true);
    try {
      const form = new FormData();
      form.append("kind", kind);
      form.append("content", text);
      form.append("contact", contact.trim());
      form.append("include_log", includeLog ? "1" : "0");
      images.forEach((item) => form.append("images", item.file, item.file.name));
      const result = await apiPostForm<{ id: number; emailed: boolean }>("/feedback", form);
      toast(
        result.emailed
          ? t("反馈已提交，感谢您的支持！")
          : t("反馈已保存，但邮件发送失败（网络问题不影响留档）"),
      );
      close(false);
    } catch (error) {
      toast(error instanceof TypeError ? t("网络异常，提交失败") : errorMessage(error, fmt));
    } finally {
      setSubmitting(false);
    }
  };

  const canIncludeLog = context?.log_exists === true;

  return (
    <Dialog open={isOpen} onOpenChange={close}>
      <DialogContent className="sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>{t("需求与反馈")}</DialogTitle>
        </DialogHeader>

        <OverlayScrollbar className="max-h-[60vh]" scrollClassName="pr-1">
          <div className="space-y-3">
            <div className="flex w-fit items-center rounded-md border border-border p-0.5">
              {(["bug", "feature"] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={kind === value}
                  className={cn(
                    "h-7 rounded px-3 text-sm transition-colors",
                    kind === value
                      ? "bg-accent font-medium text-accent-foreground"
                      : "text-muted-foreground hover:bg-muted",
                  )}
                  onClick={() => setKind(value)}
                >
                  {value === "bug" ? t("Bug 报告") : t("功能需求")}
                </button>
              ))}
            </div>

            <Textarea
              rows={5}
              maxLength={2000}
              value={content}
              placeholder={t("Bug 请写清「做了什么 → 实际结果 → 预期结果」；需求请写清使用场景与期望方案")}
              onChange={(event) => setContent(event.target.value)}
            />

            <div
              role="button"
              tabIndex={0}
              onClick={() => inputRef.current?.click()}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") inputRef.current?.click();
              }}
              onDragOver={(event) => {
                event.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(event) => {
                event.preventDefault();
                setDragging(false);
                if (event.dataTransfer.files.length) addFiles(event.dataTransfer.files);
              }}
              className={cn(
                "flex cursor-pointer flex-col items-center gap-1 rounded-md border border-dashed border-input px-4 py-5 text-center text-sm text-muted-foreground transition-colors",
                dragging && "border-success bg-accent/40",
              )}
            >
              <span>{t("点击选择或拖入问题截图")}</span>
              <span className="text-xs">{t("选填 · 最多 10 张 · 单张不超过 1MB")}</span>
            </div>
            <input
              ref={inputRef}
              type="file"
              accept="image/*"
              multiple
              className="hidden"
              onChange={(event) => {
                if (event.target.files?.length) addFiles(event.target.files);
                event.target.value = "";
              }}
            />

            {images.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {images.map((item, index) => (
                  <div key={item.url} className="relative size-16 overflow-hidden rounded border border-border">
                    <img src={item.url} alt={item.file.name} className="size-full object-cover" />
                    <button
                      type="button"
                      title={fmt("移除 {0}", item.file.name)}
                      aria-label={fmt("移除 {0}", item.file.name)}
                      className="absolute top-0 right-0 flex size-5 items-center justify-center bg-black/55 text-xs text-white"
                      onClick={() => removeImage(index)}
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            )}

            <Input
              maxLength={200}
              value={contact}
              placeholder={t("联系方式：邮箱 / QQ / 微信（选填，方便回访）")}
              onChange={(event) => setContact(event.target.value)}
            />

            <label className="flex items-start gap-2 text-xs text-muted-foreground">
              <input
                type="checkbox"
                className="mt-0.5 size-4 accent-success"
                checked={includeLog}
                disabled={!canIncludeLog}
                onChange={(event) => setIncludeLog(event.target.checked)}
              />
              <span>{fmt("附带最近 120 行日志（{0}）", context?.log_path ?? "—")}</span>
            </label>

            <p className="text-xs leading-relaxed text-muted-foreground">
              {t("提交后反馈与截图将直接发送给开发者；自动附带系统环境信息。请勿包含 API Key 等敏感信息，日志建议先自查。也可直接联系：QQ 3886370035 ｜ 微信 eogee2022。")}
            </p>
          </div>
        </OverlayScrollbar>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => close(false)} disabled={submitting}>
            {t("取消")}
          </Button>
          <Button type="button" onClick={() => void submit()} disabled={submitting}>
            {submitting ? t("正在提交…") : t("提交反馈")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
