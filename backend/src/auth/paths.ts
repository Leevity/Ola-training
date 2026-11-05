/**
 * 匿名路由登记表。`backend/src/auth.ts` 的 preHandler 只放行这里列出的路径，
 * 因此新增公开接口必须同时登记，否则未登录用户会直接收到 401。
 *
 * 用精确路径或固定前缀，**不要**用 `startsWith('/api/auth/')` 一把梭：
 * 那会顺带放行 `/api/auth/me`、`/api/auth/password`、`/api/auth/sessions`。
 */
import { CSP_REPORT_PATH } from '../csp.ts';

const EXACT = new Set([
  '/api/health',
  '/api/ready',
  '/api/metrics',
  // 渲染异常多发生在登录前或会话失效后，带上 Cookie 校验只会让上报本身失败。
  '/api/client-error',
  // CSP 报告由浏览器自己发，不带 Cookie 也不带 CSRF 头；它只落日志，字段是白名单化的。
  CSP_REPORT_PATH,
  '/api/auth/login',
  '/api/auth/login/totp',
  '/api/auth/forgot-password',
  '/api/auth/reset-password',
  // 个人账号注册：注册成功后直接建立会话，所以必须免登录放行。
  '/api/accounts/register',
  // 组织编号搜索：未登录也能查，只返回活跃组织的编号/名称/简称。
  '/api/organizations/search',
]);

const PREFIX = [
  '/api/auth/invites/',
  '/api/auth/sso/',
  '/api/widget/',
  // 邀请落地页要在登录前展示「谁邀请你加入哪个组织」，只返回组织名/邮箱/角色，不泄露成员信息。
  '/api/org-invitations/',
];

export const isAnonymousPath = (path: string) =>
  EXACT.has(path) || PREFIX.some((prefix) => path.startsWith(prefix));

/**
 * 允许 `Origin: null` 的匿名上报口。
 *
 * 互动组件文档开在 `sandbox="allow-scripts"`（不带 `allow-same-origin`）里，它的源是不透明的，
 * 浏览器为它发的 CSP 报告就带 `Origin: null`。那是这份文档本来的样子，不是跨站信号；这个路径
 * 匿名、只落日志、且已被体积与限流约束，放行它不给任何人新权限。反过来，Origin 白名单把它吃掉
 * 会留下最难查的一种假象：运维看着零违规，实际上报告全被 403 拦在门口。
 *
 * 只对精确路径放行，登录一类匿名写接口仍然只认配置里的三个源——它们需要 Origin 白名单来防登录 CSRF。
 */
export const acceptsNullOrigin = (path: string) => path === CSP_REPORT_PATH;

/** 强制改密期间仍必须可用的接口：漏掉 logout 会让用户「不能改密也不能退出」。 */
const PASSWORD_CHANGE_ALLOWED = new Set([
  '/api/auth/me',
  '/api/auth/password',
  '/api/auth/logout',
  '/api/auth/sessions',
  '/api/auth/sessions/revoke-others',
]);

export const allowedWhilePasswordChangeRequired = (path: string) => PASSWORD_CHANGE_ALLOWED.has(path);

/** 企业强制 MFA 但账号尚未绑定时的放行列表：只有完成绑定、退出或看状态才放行。 */
const MFA_ENROLL_ALLOWED = new Set([
  '/api/auth/me',
  '/api/auth/logout',
  '/api/auth/password',
  '/api/auth/sessions',
  '/api/auth/sessions/revoke-others',
  '/api/auth/totp/enroll',
  '/api/auth/totp/confirm',
]);

export const allowedWhileMfaRequired = (path: string) => MFA_ENROLL_ALLOWED.has(path);
