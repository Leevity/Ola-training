/**
 * PWA 外壳缓存只服务 H5 独立访问：App 内嵌的 WebView 由宿主管理缓存，
 * 开发环境注册还会让改动后的页面继续命中旧外壳。两处都跳过。
 */
export function registerServiceWorker() {
  if (!import.meta.env.PROD) return;
  if (window.olaTrainingReceive) return;
  if (!('serviceWorker' in navigator)) return;
  addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // 注册失败只影响离线外壳，页面本身继续在线工作，不必打扰用户。
    });
  });
}
