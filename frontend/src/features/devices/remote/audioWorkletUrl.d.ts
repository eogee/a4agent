// Vite 的 worker URL 导入（?worker&url）没有内建类型声明（本工程没有引用 vite/client），
// AudioWorklet 的模块地址就经它拿到（见 audioStream.ts）。
declare module "*?worker&url" {
  const url: string;
  export default url;
}
