export function openExternal(url: string): void {
  const api = window.pywebview?.api;
  if (api?.open_url) {
    void api.open_url(url);
    return;
  }
  window.open(url, "_blank", "noopener");
}
