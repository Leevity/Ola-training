/**
 * 匿名路由登记表。`backend/src/auth.ts` 的 preHandler 只放行这里列出的路径，
 * 因此新增公开接口必须同时登记，否则未登录用户会直接收到 401。
 *
 * 用精确路径或固定前缀，**不要**用 `startsWith('/api/auth/')` 一把梭：
 * 那会顺带放行 `/api/auth/me`、`/api/auth/password`、`/api/auth/sessions`。
 */
const EXACT = new Set([
  '/api/health',
  '/api/ready',
  '/api/metrics',
  // 渲染异常多发生在登录前或会话失效后，带上 Cookie 校验只会让上报本身失败。
  '/api/client-error',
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
