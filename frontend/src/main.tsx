import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { DevicePairProvider } from "@/features/devices/DevicePairProvider";
import { UpdateProvider } from "@/features/update/UpdateProvider";
import { TaskProvider } from "@/features/tasks/TaskProvider";
import { I18nProvider } from "@/i18n";
import { DirPickerProvider } from "@/lib/dir-picker";
import App from "@/App";
import "@/styles/globals.css";

createRoot(document.getElementById("root")!).render(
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
