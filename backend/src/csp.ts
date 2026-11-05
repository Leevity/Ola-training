import type { Config } from './config.ts';

/**
 * CSP 策略的唯一定义处。
 *
 * 两条下发路径都要用它，否则一份文档上的两条策略会各自漂移：
 *   - 后端 `/api/*`：helmet 直接读 `cspDirectives()`（`reportOnly` 由 `CSP_ENFORCE` 决定）。
 *   - 三端文档页：由 nginx 直接吐出，后端碰不到，所以 `pageCspPolicy()` 序列化出的这一行
 *     必须原样进 `admin/learner/frontend` 三份 `nginx.conf`，由 `tests/csp.test.ts` 逐字符比对。
 *
 * 保留 `style-src 'unsafe-inline'` 是因为三端都在运行时往 DOM 里注入 `<style>`
 * （React 的 `style` 属性、`motion` 的动画关键帧、KaTeX 的度量样式），去掉会整体破坏排版；
 * 脚本侧才是真正的 XSS 面，`script-src 'self'` 已经关闭内联脚本与 eval。
 *
 * `script-src-attr 'none'` 关掉 `onclick=` 一类的事件处理器属性：React 用监听器而不是属性，
 * DOMPurify 又会剥掉正文里的事件属性，所以这里可以按最严的来；它只作用在 `script` 之外的
 * 属性上，不影响样式属性。
 *
 * 互动组件不在这份策略里：`/api/widget/:token` 会摘掉全局头并换成 `shared/widget-frame.ts`
 * 的独立策略（组件正文本身带内联脚本，见那里的说明）。
 */
export function cspDirectives(_config?: Config): Record<string, string[]> {
  return {
    'default-src': ["'self'"],
    'script-src': ["'self'"],
    'script-src-attr': ["'none'"],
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

/** 违规上报入口：策略里的 `report-uri`、nginx 的那一行、路由与匿名白名单共用这个常量。 */
export const CSP_REPORT_PATH = '/api/csp-report';

/** 序列化成 HTTP 头值。指令顺序就是对象键顺序，两处都走这里，避免「手抄一遍就漂移」。 */
export function serializeCsp(directives: Record<string, string[]>): string {
  return Object.entries(directives)
    .map(([name, sources]) => `${name} ${sources.join(' ')}`)
    .join('; ');
}

/**
 * 文档页策略：与后端 directives 同源，额外只多一个 `report-uri`。
 *
 * 目前只以 Report-Only 下发——生产文档页此前没有任何 CSP（nginx 没写，helmet 只管 `/api/*`），
 * 直接强制会把「浏览器实际拦什么」变成上线事故。先收集违规，`ola_csp_violations_total`
 * 干净了再谈 `Content-Security-Policy`。
 *
 * 两份策略不会完全逐字符相同，而且不该相同：helmet 会往 API 响应里塞它自己的默认项，其中
 * `upgrade-insecure-requests` 会把页面内所有 http 子资源改写成 https。内网 http 部署一旦把
 * 文档页策略转强制就会整站白屏，所以这一项只留在后端（对 JSON 响应无意义），不进 `pageCspPolicy()`。
 * `tests/csp.test.ts` 按「表格里的每一条都必须出现在两边」比对，允许 helmet 多出默认项。
 */
export function pageCspPolicy(): string {
  return `${serializeCsp(cspDirectives())}; report-uri ${CSP_REPORT_PATH}`;
}
