/**
 * 三端登录闸门（强制改密 / 找回密码 / 重置密码 / 邀请接受 / 二次验证绑定）的唯一契约。
 *
 * 这里只放**与视图无关**的东西：一次性链接的解析规则、口令长度与输入框属性、校验判定、
 * 以及全部对用户可见的文案。三端各自的 `auth-gates.tsx` 负责自己的外壳与类名
 * （管理端 `login-panel`、PC 学员端 `login-form`、H5 `mobile-login`），
 * 但不再各自抄一份规则与措辞——过去三份副本已经出现「同一条错误提示有两种写法」
 * 与「一处加了重复提交保护、另两处没有」这类分化。
 *
 * 本文件刻意不依赖 React：`shared/` 同时被后端（`backend/src/auth.ts` 引 `session-context.ts`）
 * 与三端引用，掺进 React 会把前端依赖拖进服务端构建。
 */

/** 口令与字段长度。后端 `schemas.ts` 的 `passwordInput` 必须与 `PASSWORD.min/max` 一致。 */
export const PASSWORD = { min: 12, max: 128, emailMax: 254, totpLength: 6 } as const;

/** 一次性令牌：32 字节十六进制，与后端 `newToken()` 同规。 */
export const LINK_TOKEN = /^[a-f0-9]{64}$/;

export type AuthLink = { kind: 'reset'; token: string } | { kind: 'invite'; token: string };

/**
 * 一次性链接形如 `#reset-password?token=…` / `#invite?token=…`，与后端 `linkFor()` 保持一致。
 * 令牌只在提交时使用，不写进历史记录，因此这里不缓存 token。
 */
export function parseAuthLink(hash: string): AuthLink | null {
  const [path, query = ''] = hash.replace(/^#\/?/, '').split('?');
  const token = new URLSearchParams(query).get('token') || '';
  if (!token || !LINK_TOKEN.test(token)) return null;
  if (path === 'reset-password') return { kind: 'reset', token };
  if (path === 'invite') return { kind: 'invite', token };
  return null;
}

/** 从完整邀请链接、Hash 片段或纯 64 位十六进制字符串提取组织邀请令牌。 */
export function extractInviteToken(raw: string): string | null {
  const trimmed = raw.trim();
  if (LINK_TOKEN.test(trimmed)) return trimmed;
  const hashIndex = trimmed.indexOf('#');
  if (hashIndex >= 0) {
    const parsed = parseAuthLink(trimmed.slice(hashIndex));
    return parsed?.kind === 'invite' ? parsed.token : null;
  }
  if (trimmed.includes('reset-password')) return null;
  const queryIndex = trimmed.indexOf('?');
  if (queryIndex >= 0) {
    const token = new URLSearchParams(trimmed.slice(queryIndex + 1)).get('token') || '';
    if (LINK_TOKEN.test(token)) return token;
  }
  return null;
}

/** 新密码的两条判定：一致性与长度。返回空串表示通过。 */
export function validateNewPassword(password: string, confirm: string): string {
  if (password !== confirm) return AUTH_COPY.password.mismatch;
  if (password.length < PASSWORD.min) return AUTH_COPY.password.tooShort;
  return '';
}

/** 对按钮文案的「进行中」修饰：H5 的按钮是纯文字，用这个而不是转圈图标。 */
export const busyLabel = (verb: string) => `正在${verb}…`;

/**
 * 输入框的公共属性（不含 value/onChange）。三端按 `<label>{label}<input {...newPasswordField} /></label>`
 * 展开，`autoComplete` 与长度约束因此不可能在一端被漏掉。
 */
export const currentPasswordField = {
  type: 'password',
  autoComplete: 'current-password',
  required: true,
  maxLength: PASSWORD.max,
} as const;

export const newPasswordField = {
  type: 'password',
  autoComplete: 'new-password',
  required: true,
  minLength: PASSWORD.min,
  maxLength: PASSWORD.max,
} as const;

export const emailField = {
  type: 'email',
  autoComplete: 'username',
  required: true,
  maxLength: PASSWORD.emailMax,
} as const;

/** 验证器一次性验证码：数字键盘、不允许自动填充成密码、6 位。 */
export const oneTimeCodeField = {
  inputMode: 'numeric',
  autoComplete: 'one-time-code',
  maxLength: PASSWORD.totpLength,
  required: true,
} as const;

/** 组织邀请里的角色显示名；后端存的是 `owner|manager|member`。 */
export const roleLabel = (role: string) =>
  role === 'owner' ? '组织创建者' : role === 'manager' ? '组织管理员' : '基础用户';

/** 全部可见文案。三端共用同一句，措辞差异只保留在确实语义不同的地方。 */
export const AUTH_COPY = {
  password: {
    mismatch: '两次输入的新密码不一致',
    tooShort: `新密码至少 ${PASSWORD.min} 位`,
    currentLabel: '当前密码',
    newPasswordLabel: `新密码（至少 ${PASSWORD.min} 位）`,
    confirmLabel: '再次输入新密码',
    emailLabel: '登录邮箱',
  },
  changePassword: {
    /** PC 学员端在小标题位用；管理端/H5 没有这一层装饰文字，不引用即可。 */
    eyebrow: '账号安全',
    forcedTitle: '请设置新的登录密码',
    voluntaryTitle: '修改登录密码',
    forcedHint: '当前密码由管理员设置或为首次登录密码，请先改成仅你知道的新密码。',
    voluntaryHint: '修改密码后，其他设备上的登录会同时失效。',
    submit: '保存新密码',
    submitVerb: '保存',
    savedHint: '保存后会自动退出，请使用新密码重新登录。',
    signOut: '退出登录',
  },
  forgotPassword: {
    eyebrow: '找回密码',
    title: '找回登录密码',
    hint: '填写登录邮箱，我们会发送一条 30 分钟内有效的重置链接。',
    submit: '发送重置链接',
    submitVerb: '发送',
    sentNotice: '如果该邮箱已开通账号，重置邮件会立即发出。请检查收件箱与垃圾邮件目录。',
    back: '返回登录',
  },
  resetPassword: {
    eyebrow: '重置密码',
    title: '设置新密码',
    hint: '重置链接只能使用一次，保存后需要重新登录。',
    submit: '保存并返回登录',
    submitVerb: '保存',
  },
  invite: {
    eyebrow: '邀请加入',
    loadingTitle: '正在核对邀请',
    loadingHint: '请稍候，正在确认邀请链接是否有效。',
    invalidTitle: '邀请链接不可用',
    invalidHint: '链接可能已过期或已被使用。',
    /** 成员邀请（学员链路）由企业管理员发出。 */
    memberFallback: '请联系企业管理员重新发送邀请',
    /** 组织邀请（管理端链路）由组织创建者发出。 */
    orgFallback: '请联系组织管理员重新发送邀请',
    memberHint: (memberName: string, email: string) => `${memberName}，请为 ${email} 设置登录密码。`,
    orgHint: (orgName: string, email: string, role: string) =>
      `该组织邀请 ${email} 以「${roleLabel(role)}」身份加入。请先用此邮箱登录或注册个人账号，再打开同一链接完成加入。`,
    orgTitle: (orgName: string) => `加入${orgName}`,
    setPasswordSubmit: '设置密码并开始学习',
    acceptSubmit: '接受邀请并进入个人空间',
    acceptLater: '稍后处理，先去登录',
    submitVerb: '保存',
  },
  mfa: {
    eyebrow: '账号安全',
    title: '绑定二次验证',
    hint: '你所在的企业要求登录时进行二次验证。请用验证器应用扫描或手动输入下方密钥。',
    enroll: '获取绑定密钥',
    enrollVerb: '获取',
    secretLabel: '绑定密钥',
    copySecret: '复制密钥',
    copiedSecret: '已复制',
    otpauthHint: (link: string) => `若验证器支持链接导入：${link}`,
    codeLabel: '验证器中的 6 位验证码',
    /** 验证码不足 6 位时的提示：`input` 只设了 maxLength，得由脚本判定。 */
    codeRequired: '请输入验证器里当前有效的 6 位验证码',
    confirm: '完成绑定',
    confirmVerb: '确认',
    recoveryTitle: '恢复码（只显示这一次）',
    recoveryHint: '每行一个，可用于验证器不可用时登录。请保存在安全位置。',
    copyRecovery: '复制全部恢复码',
    doneAdmin: '我已保存，继续使用',
    doneLearner: '我已保存，继续学习',
    signOut: '退出登录',
  },
  error: { unavailable: '服务暂时不可用，请稍后重试' },
} as const;
