import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { useI18n } from "@/i18n";
import { ApiError, apiSend } from "@/lib/api";
import { errorMessage } from "@/lib/errors";

export function useTofuGuard() {
  const { t, fmt } = useI18n();
  const [pending, setPending] = useState<{ name: string; message: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const guard = (error: unknown, deviceName?: string) => {
    if (deviceName && error instanceof ApiError && error.errorCode === "TOFU_MISMATCH") {
      setPending({ name: deviceName, message: errorMessage(error, fmt) });
      return;
    }
    toast(errorMessage(error, fmt));
  };

  const reset = async () => {
    if (!pending) return;
    setBusy(true);
    try {
      await apiSend(`/devices/${encodeURIComponent(pending.name)}/trust/reset`, "POST");
      toast(t("指纹已重置，请重试操作"));
      setPending(null);
    } catch (error) {
      toast(errorMessage(error, fmt));
    } finally {
      setBusy(false);
    }
  };

  const dialog = (
    <ConfirmDialog
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open) setPending(null);
      }}
      title={t("证书指纹变更")}
      description={
        <>
          {pending?.message}
          {t("是否重置该设备的指纹并重连？（仅当确认是同一台设备重装或更换证书时执行）")}
        </>
      }
      busy={busy}
      onConfirm={() => void reset()}
    />
  );

  return { guard, dialog };
}
