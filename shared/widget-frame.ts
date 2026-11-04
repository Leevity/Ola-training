/**
 * 互动组件的沙箱包裹。放在 `shared/` 是因为后端要用它渲染 `/api/widget/:token`，
 * 前端 `srcDoc` 分支也要用同一份字符串——两处必须完全一致，否则 CSP 行为会分叉。
 *
 * 该函数是纯字符串拼接，不能随 `packages/classroom-ui/src/safety.ts` 一起引入
 * DOMPurify（浏览器依赖），所以独立成模块。
 */
export function sandboxHtml(html: string) {
  const policy =
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'";
  // Put CSP before generated content; sandbox grants scripts only and keeps an opaque origin.
  return `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body>${html}<style>html,body{min-height:0!important;height:auto!important}</style><script>(function(){let pending=false,last=0;function report(){if(pending)return;pending=true;requestAnimationFrame(function(){pending=false;const height=Math.ceil(Math.max(document.body.scrollHeight,document.body.getBoundingClientRect().height));if(height!==last){last=height;parent.postMessage({type:'ola-widget-height',height:height},'*');}});}new ResizeObserver(report).observe(document.body);window.addEventListener('load',report);report();})();</script></body></html>`;
}
