export {};

interface QRCodeOptions {
  text: string;
  width: number;
  height: number;
  correctLevel: number;
}

interface QRCodeConstructor {
  new (element: HTMLElement, options: QRCodeOptions): unknown;
  CorrectLevel: { L: number; M: number; Q: number; H: number };
}

interface PywebviewApi {
  select_folder?: () => Promise<string | null>;
  select_file?: () => Promise<string | null>;
  running_tasks?: () => Promise<{ running: number }>;
  quit_app?: () => Promise<{ ok: boolean }>;
  open_url?: (url: string) => Promise<{ ok: boolean }>;
}

declare global {
  interface Window {
    QRCode?: QRCodeConstructor;
    pywebview?: { api?: PywebviewApi };
  }
}
