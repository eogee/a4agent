import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { toast } from "sonner";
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

export interface PairIncoming {
  available: boolean;
  state: string;
  session_id?: string;
  source_ip?: string;
  created_at?: number;
  expires_at?: number;
  code?: string;
  code_expires_at?: number;
  attempts_left?: number;
  error?: string;
}

interface PairContextValue {
  ensureStarted: () => void;
}

const PairContext = createContext<PairContextValue | null>(null);

export function DevicePairProvider({ children }: { children: ReactNode }) {
  const { t, fmt } = useI18n();
  const [started, setStarted] = useState(false);
  const startedRef = useRef(false);
  const [incoming, setIncoming] = useState<PairIncoming | null>(null);
  const [requestSession, setRequestSession] = useState<{ sessionId: string; ip: string } | null>(null);
  const [codeModal, setCodeModal] = useState<{ sessionId: string; code: string; expiresAt: number } | null>(null);
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);

  const ensureStarted = useCallback(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    setStarted(true);
  }, []);

  useEffect(() => {
    if (!started) return;
    const poll = setInterval(async () => {
      try {
        const data = await apiGet<PairIncoming>("/devices/pair/incoming");
        setIncoming(data);
        if (!data.available) return;
        if (data.state === "pending" && data.session_id) {
          setRequestSession((current) =>
            current?.sessionId === data.session_id
              ? current
              : { sessionId: data.session_id!, ip: data.source_ip || "?" },
          );
        } else if (data.state === "approved" && data.session_id && data.code) {
          setRequestSession((current) => (current?.sessionId === data.session_id ? null : current));
          setCodeModal((current) =>
            current?.sessionId === data.session_id
              ? current
              : {
                  sessionId: data.session_id!,
                  code: data.code!,
                  expiresAt: data.code_expires_at ?? data.expires_at ?? 0,
                },
          );
        } else {
          setRequestSession(null);
          setCodeModal(null);
        }
      } catch {
        /* 本机 node 未运行/瞬断：静默等待下一轮 */
      }
    }, 2000);
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearInterval(poll);
      clearInterval(tick);
    };
  }, [started]);

  useEffect(() => {
    if (!codeModal) return;
    if (codeModal.expiresAt * 1000 <= now) {
      setCodeModal(null);
      toast(t("配对码已过期，如需配对请重新发起"));
    }
  }, [now, codeModal, t]);

  const approve = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const result = await apiSend<{ session_id: string; code: string; expires_at: number }>(
        "/devices/pair/approve",
        "POST",
        {},
      );
      setRequestSession(null);
      setCodeModal({ sessionId: result.session_id, code: result.code, expiresAt: result.expires_at });
    } catch (error) {
      toast(errorMessage(error, fmt));
    } finally {
      setBusy(false);
    }
  };

  const reject = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await apiSend("/devices/pair/reject", "POST", {});
      setRequestSession(null);
      setCodeModal(null);
      toast(t("已拒绝，本次配对未建立"));
    } catch (error) {
      toast(errorMessage(error, fmt));
    } finally {
      setBusy(false);
    }
  };

  const remaining = codeModal ? Math.max(0, Math.ceil(codeModal.expiresAt - now / 1000)) : 0;
  const value = useMemo<PairContextValue>(() => ({ ensureStarted }), [ensureStarted]);

  return (
    <PairContext.Provider value={value}>
      {children}

      <Dialog open={requestSession !== null} onOpenChange={(open) => { if (!open) setRequestSession(null); }}>
        <DialogContent showCloseButton={false} className="sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle>{t("配对请求")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-1 text-sm">
            <p className="text-muted-foreground">
              {fmt("来自 {0} 的设备请求与本机配对。", requestSession?.ip ?? "?")}
            </p>
            <p className="text-xs text-muted-foreground">
              {t("确认前请核实这是你自己的设备。确认后将展示一次性配对码，有效期 5 分钟。")}
            </p>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => void reject()} disabled={busy}>
              {t("拒绝")}
            </Button>
            <Button type="button" onClick={() => void approve()} disabled={busy}>
              {t("确认配对")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={codeModal !== null} onOpenChange={(open) => { if (!open) setCodeModal(null); }}>
        <DialogContent showCloseButton={false} className="sm:max-w-[380px]">
          <DialogHeader>
            <DialogTitle>{t("配对码")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-2 text-center">
            <p className="text-sm text-muted-foreground">{t("请在控制端输入此码")}</p>
            <p className="font-mono text-3xl font-semibold tracking-[0.3em]">{codeModal?.code}</p>
            <p className="text-sm text-muted-foreground">
              {fmt("有效期剩余 {0} 秒", remaining)}
            </p>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setCodeModal(null)}>
              {t("关闭")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PairContext.Provider>
  );
}

export function useDevicePairing(): PairContextValue {
  const value = useContext(PairContext);
  if (!value) throw new Error("useDevicePairing must be used inside DevicePairProvider");
  return value;
}
