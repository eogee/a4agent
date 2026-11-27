import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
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
              <App />
              <Toaster position="bottom-right" />
            </TaskProvider>
          </UpdateProvider>
        </DirPickerProvider>
      </TooltipProvider>
    </I18nProvider>
  </StrictMode>,
);
