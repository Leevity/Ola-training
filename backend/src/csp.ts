import type { Config } from './config.ts';

/**
 * CSP 指令。先以 Report-Only 上线收集违规，再由 `CSP_ENFORCE=1` 转强制。
 *
 * 保留 `style-src 'unsafe-inline'` 是因为课件与互动组件大量使用元素级 `style` 属性
 * （已过 DOMPurify 白名单，但仍会带样式），去掉会整体破坏排版；脚本侧才是真正的
 * XSS 面，`script-src 'self'` 已经关闭内联脚本与 eval。
 *
 * `frame-src 'self'` 对应互动组件改为 `/api/widget/:token`（服务端出 HTML、独立 CSP）；
 * 如果回头启用 `srcDoc`，内联脚本会被这里直接拦掉。
 */
export function cspDirectives(_config: Config): Record<string, string[]> {
  return {
    'default-src': ["'self'"],
    'script-src': ["'self'"],
    'style-src': ["'self'", "'unsafe-inline'"],
    'img-src': ["'self'", 'data:', 'blob:'],
    'media-src': ["'self'", 'blob:'],
    'font-src': ["'self'", 'data:'],
    'connect-src': ["'self'"],
    'frame-src': ["'self'"],
    'object-src': ["'none'"],
    'base-uri': ["'self'"],
    'form-action': ["'self'"],
    'frame-ancestors': ["'self'"],
  };
}
