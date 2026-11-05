/**
 * 互动组件的沙箱包裹与它的 CSP。放在 `shared/` 是因为后端要用它渲染 `/api/widget/:token`，
 * 前端 `srcDoc` 降级分支也要用同一份字符串——两处必须完全一致，否则 CSP 行为会分叉。
 *
 * 该函数是纯字符串拼接，不能随 `packages/classroom-ui/src/safety.ts` 一起引入
 * DOMPurify（浏览器依赖），所以独立成模块。
 *
 * 为什么这里的 `script-src` 留著 `'unsafe-inline'`：互动组件本身就是一段带内联脚本的 HTML
 * （`backend/src/authoring.ts` 在校验「互动组件的脚本未通过语法校验」，`<script>` 是产物的一部分）。
 * CSP 的规则是「策略里一旦出现 nonce 或 hash，`'unsafe-inline'` 就整体失效」，所以把我们的
 * 高度上报脚本 nonce 化并不能只放行它——它会连带把所有组件脚本一起拦掉，互动课全量白屏。
 *
 * 真正的防线不是这里的 script-src，而是这份文档所处的位置：
 *   1. iframe 是 `sandbox="allow-scripts"` 且不带 `allow-same-origin`，组件脚本运行在不透明源里，
 *      读不到会话 Cookie（`SameSite=Strict`）、localStorage 与父页面 DOM。
 *   2. `default-src 'none'` + `connect-src 'none'` 关掉 fetch/XHR/WebSocket/EventSource：
 *      即使注入成功，也只能在沙箱里自娱自乐，带不出数据，也收不到外部指令。
 *   3. `form-action`/`base-uri` 为 `'none'`，`img/media/font` 只允许 `data:`/`blob:`。
 *   4. 跨边界消息只有一条：父页面 `Widget` 只接受 `event.source` 等于本 iframe 的
 *      `ola-widget-height`，其余一律忽略。
 *
 * 结论：`'unsafe-inline'` 在这份文档里换不掉，换了也不会更安全；要收紧就得先把组件正文改成
 * 「脚本外置为同源子资源」的产物形态，而那要先解决沙箱文档里 `'self'` 的匹配问题（不透明源下
 * `'self'` 未必命中服务端源）。这条依赖写进 `IMPLEMENTATION_STATUS.md` 的未完成边界。
 */

/**
 * 互动组件页面的 CSP。meta 与响应头都由这一个函数产出，避免「改了 header 忘了 meta」。
 *
 * `style-src 'unsafe-inline'` 是保留项：组件正文里的元素级 `style` 属性靠它才不丢排版；
 * 样式属性只能改外观，放行不了脚本，也读不到数据。
 */
export function widgetCsp(): string {
  return [
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    'img-src data: blob:',
    'media-src data: blob:',
    'font-src data:',
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join('; ');
}

/**
 * 把已净化的组件正文包成一个独立文档。CSP 必须排在生成内容之前，
 * `sandbox="allow-scripts"` 由外层 iframe 给出，这里是独立源。
 */
export function sandboxHtml(html: string) {
  return `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${widgetCsp()}"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body>${html}<style>html,body{min-height:0!important;height:auto!important}</style><script>(function(){let pending=false,last=0;function report(){if(pending)return;pending=true;requestAnimationFrame(function(){pending=false;const height=Math.ceil(Math.max(document.body.scrollHeight,document.body.getBoundingClientRect().height));if(height!==last){last=height;parent.postMessage({type:'ola-widget-height',height:height},'*');}});}new ResizeObserver(report).observe(document.body);window.addEventListener('load',report);report();})();</script></body></html>`;
}
