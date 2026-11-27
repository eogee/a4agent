import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { I18nProvider } from "@/i18n";
import { DirPickerProvider } from "@/lib/dir-picker";
import App from "@/App";
import "@/styles/globals.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <I18nProvider>
      <TooltipProvider>
        <DirPickerProvider>
          <App />
          <Toaster position="bottom-right" />
        </DirPickerProvider>
      </TooltipProvider>
    </I18nProvider>
  </StrictMode>,
);
