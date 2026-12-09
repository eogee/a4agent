import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { DevicePairProvider } from "@/features/devices/DevicePairProvider";
import { RemoteWindowPage } from "@/features/devices/remote/RemoteWindowPage";
import { UpdateProvider } from "@/features/update/UpdateProvider";
import { TaskProvider } from "@/features/tasks/TaskProvider";
import { I18nProvider } from "@/i18n";
import { DirPickerProvider } from "@/lib/dir-picker";
import App from "@/App";
import "@/styles/globals.css";

const root = createRoot(document.getElementById("root")!);

// 独立窗口形态（?remote=<设备名>）：只挂远程桌面需要的 Provider，
// 不跑更新/任务/配对等主窗口的轮询。
const remoteDevice = new URLSearchParams(window.location.search).get("remote");

if (remoteDevice) {
  root.render(
    <StrictMode>
      <I18nProvider>
        <TooltipProvider>
          <RemoteWindowPage deviceName={remoteDevice} />
          <Toaster position="bottom-right" />
        </TooltipProvider>
      </I18nProvider>
    </StrictMode>,
  );
} else {
  root.render(
    <StrictMode>
      <I18nProvider>
        <TooltipProvider>
          <DirPickerProvider>
            <UpdateProvider>
              <TaskProvider>
                <DevicePairProvider>
                  <App />
                  <Toaster position="bottom-right" />
                </DevicePairProvider>
              </TaskProvider>
            </UpdateProvider>
          </DirPickerProvider>
        </TooltipProvider>
      </I18nProvider>
    </StrictMode>,
  );
}
