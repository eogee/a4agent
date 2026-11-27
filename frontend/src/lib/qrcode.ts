export function renderQrCode(element: HTMLElement, text: string): boolean {
  const ctor = window.QRCode;
  if (!ctor || !text) return false;
  element.innerHTML = "";
  new ctor(element, {
    text,
    width: 148,
    height: 148,
    correctLevel: ctor.CorrectLevel.M,
  });
  return true;
}
