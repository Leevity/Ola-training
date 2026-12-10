import { useState } from 'react';
import { Building2, Check, Copy, KeyRound, Loader2, LogOut, MailCheck, ShieldCheck } from 'lucide-react';
import { TotpQrCode, useAuthSubmit, useCopy, useLoadInfo } from '@ola/classroom-ui/auth-form';
import {
  AUTH_COPY as COPY,
  currentPasswordField,
  emailField,
  newPasswordField,
  oneTimeCodeField,
  validateNewPassword,
} from '../../shared/auth-gates.ts';
import * as api from './api';

// 一次性链接的解析规则是三端共用的，这里只做转发，调用方不需要知道 shared 的路径。
export { parseAuthLink } from '../../shared/auth-gates.ts';

/** 管理端外壳：品牌区 + 面板 + 页脚。外壳样式属于端，闸门逻辑与文案不属于端。 */
function AuthShell({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <div className="login-page">
      <div className="login-brand">
        <span>
          <img src="/assets/ola-app-icon.png" alt="" />
        </span>
        <strong>
          ola<span>-training</span>
        </strong>
      </div>
      <div className="login-panel">
        <div className="login-kicker">
          <Building2 size={17} />
          企业培训管理平台
        </div>
        <h1>{title}</h1>
        <p>{description}</p>
        {children}
      </div>
      <footer>ola-training · 统一身份与企业工作空间</footer>
    </div>
  );
}

const Field = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <label className="field">
    <span>{label}</span>
    {children}
  </label>
);

const ErrorNote = ({ message }: { message: string }) => (
  <div role="alert" className="error-message">
    {message}
  </div>
);

/** 首登或管理员代设密码后强制改密；改密成功会删除全部会话，需要重新登录。 */
export function ChangePasswordGate({ forced, onDone }: { forced: boolean; onDone: () => void }) {
  const [currentPassword, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [confirmValue, setConfirmValue] = useState('');
  const form = useAuthSubmit({
    validate: () => validateNewPassword(password, confirmValue),
    run: () => api.changePassword(currentPassword, password),
    onDone,
  });
  return (
    <AuthShell
      title={forced ? COPY.changePassword.forcedTitle : COPY.changePassword.voluntaryTitle}
      description={forced ? COPY.changePassword.forcedHint : COPY.changePassword.voluntaryHint}
    >
      <form onSubmit={form.submit}>
        <Field label={COPY.password.currentLabel}>
          <input
            {...currentPasswordField}
            value={currentPassword}
            onChange={(e) => setCurrent(e.target.value)}
          />
        </Field>
        <Field label={COPY.password.newPasswordLabel}>
          <input {...newPasswordField} value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <Field label={COPY.password.confirmLabel}>
          <input
            {...newPasswordField}
            value={confirmValue}
            onChange={(e) => setConfirmValue(e.target.value)}
          />
        </Field>
        {form.error && <ErrorNote message={form.error} />}
        <button type="submit" className="button primary full-width" disabled={form.busy}>
          {form.busy ? <Loader2 className="spin" size={17} /> : <KeyRound size={17} />}
          {COPY.changePassword.submit}
        </button>
      </form>
      <p className="muted">{COPY.changePassword.savedHint}</p>
    </AuthShell>
  );
}

/** 企业要求二次验证但账号尚未绑定：只放行绑定接口，因此这里必须能完成绑定或退出。 */
export function MfaEnrollGate({ onDone, onSignOut }: { onDone: () => void; onSignOut: () => void }) {
  const [secret, setSecret] = useState('');
  const [otpauth, setOtpauth] = useState('');
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[]>([]);
  const enroll = useAuthSubmit({
    run: async () => {
      const result = await api.enrollTotp();
      setSecret(result.secret);
      setOtpauth(result.otpauth);
    },
  });
  const confirm = useAuthSubmit({
    validate: () => (code.trim().length < oneTimeCodeField.maxLength ? COPY.mfa.codeRequired : ''),
    run: async () => {
      setCodes((await api.confirmTotp(code.trim())).recoveryCodes);
    },
  });
  const { copied, copy } = useCopy();
  const error = enroll.error || confirm.error;
  return (
    <AuthShell title={COPY.mfa.title} description={COPY.mfa.hint}>
      {!secret ? (
        <button
          className="button primary full-width"
          disabled={enroll.busy}
          onClick={() => void enroll.submit()}
        >
          {enroll.busy ? <Loader2 className="spin" size={17} /> : <ShieldCheck size={17} />}
          {COPY.mfa.enroll}
        </button>
      ) : (
        <>
          {otpauth && <TotpQrCode value={otpauth} />}
          <div className="notice">
            <strong>{COPY.mfa.secretLabel}</strong>
            <p style={{ wordBreak: 'break-all', fontFamily: 'monospace' }}>{secret}</p>
            <button type="button" className="text-button" onClick={() => void copy(secret)}>
              {copied ? <Check size={14} /> : <Copy size={14} />}
              {copied ? COPY.mfa.copiedSecret : COPY.mfa.copySecret}
            </button>
          </div>
          {otpauth && (
            <p className="muted" style={{ wordBreak: 'break-all' }}>
              {COPY.mfa.otpauthHint(otpauth)}
            </p>
          )}
        </>
      )}
      {secret && !codes.length && (
        <form onSubmit={confirm.submit}>
          <Field label={COPY.mfa.codeLabel}>
            <input {...oneTimeCodeField} value={code} onChange={(e) => setCode(e.target.value)} />
          </Field>
          <button type="submit" className="button primary full-width" disabled={confirm.busy}>
            {confirm.busy ? <Loader2 className="spin" size={17} /> : <ShieldCheck size={17} />}
            {COPY.mfa.confirm}
          </button>
        </form>
      )}
      {codes.length > 0 && (
        <div className="notice">
          <strong>{COPY.mfa.recoveryTitle}</strong>
          <p>{COPY.mfa.recoveryHint}</p>
          <pre style={{ whiteSpace: 'pre-wrap' }}>{codes.join('\n')}</pre>
          <button type="button" className="text-button" onClick={() => void copy(codes.join('\n'))}>
            <Copy size={14} />
            {COPY.mfa.copyRecovery}
          </button>
          <button type="button" className="button primary full-width" onClick={onDone}>
            {COPY.mfa.doneAdmin}
          </button>
        </div>
      )}
      {error && <ErrorNote message={error} />}
      <button type="button" className="text-button" onClick={onSignOut}>
        <LogOut size={14} />
        {COPY.mfa.signOut}
      </button>
    </AuthShell>
  );
}

export function ForgotPasswordForm({ onClose }: { onClose: () => void }) {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const form = useAuthSubmit({
    run: () => api.forgotPassword(email.trim()),
    onDone: () => setSent(true),
  });
  return (
    <AuthShell title={COPY.forgotPassword.title} description={COPY.forgotPassword.hint}>
      {sent ? (
        <>
          <p className="notice" role="status">
            {COPY.forgotPassword.sentNotice}
          </p>
          <button className="button full-width" onClick={onClose}>
            {COPY.forgotPassword.back}
          </button>
        </>
      ) : (
        <form onSubmit={form.submit}>
          <Field label={COPY.password.emailLabel}>
            <input {...emailField} value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          {form.error && <ErrorNote message={form.error} />}
          <button type="submit" className="button primary full-width" disabled={form.busy}>
            {form.busy ? <Loader2 className="spin" size={17} /> : <MailCheck size={17} />}
            {COPY.forgotPassword.submit}
          </button>
          <button type="button" className="text-button" onClick={onClose}>
            {COPY.forgotPassword.back}
          </button>
        </form>
      )}
    </AuthShell>
  );
}

/** 重置链接里的 token 只在提交时使用，页面不缓存；成功后必须重新登录。 */
export function ResetPasswordScreen({ token, onDone }: { token: string; onDone: () => void }) {
  const [password, setPassword] = useState('');
  const [confirmValue, setConfirmValue] = useState('');
  const form = useAuthSubmit({
    validate: () => validateNewPassword(password, confirmValue),
    run: () => api.resetPassword(token, password),
    onDone,
  });
  return (
    <AuthShell title={COPY.resetPassword.title} description={COPY.resetPassword.hint}>
      <form onSubmit={form.submit}>
        <Field label={COPY.password.newPasswordLabel}>
          <input {...newPasswordField} value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <Field label={COPY.password.confirmLabel}>
          <input
            {...newPasswordField}
            value={confirmValue}
            onChange={(e) => setConfirmValue(e.target.value)}
          />
        </Field>
        {form.error && <ErrorNote message={form.error} />}
        <button type="submit" className="button primary full-width" disabled={form.busy}>
          {form.busy ? <Loader2 className="spin" size={17} /> : <KeyRound size={17} />}
          {COPY.resetPassword.submit}
        </button>
      </form>
    </AuthShell>
  );
}

/**
 * 组织邀请链接：邀请按邮箱发出，接受者可能已有账号（登录后一键加入）也可能是新用户（先注册再回来）。
 * 这一屏只做「核对 + 加入」；设置密码的是成员邀请，见 `learner/src/auth-gates.tsx`。
 */
export function InviteScreen({ token, onDone }: { token: string; onDone: () => void }) {
  const info = useLoadInfo(token, (value) => api.invitationInfo(value));
  const form = useAuthSubmit({ run: () => api.acceptInvitation(token), onDone });
  if (info.loading)
    return (
      <AuthShell title={COPY.invite.loadingTitle} description={COPY.invite.loadingHint}>
        <Loader2 className="spin" size={22} />
      </AuthShell>
    );
  if (!info.data)
    return (
      <AuthShell title={COPY.invite.invalidTitle} description={COPY.invite.invalidHint}>
        <ErrorNote message={info.error || COPY.invite.orgFallback} />
        <button type="button" className="button full-width" onClick={onDone}>
          {COPY.forgotPassword.back}
        </button>
      </AuthShell>
    );
  const { orgName, email, role } = info.data;
  return (
    <AuthShell title={COPY.invite.orgTitle(orgName)} description={COPY.invite.orgHint(orgName, email, role)}>
      <form onSubmit={form.submit}>
        {form.error && <ErrorNote message={form.error} />}
        <button type="submit" className="button primary full-width" disabled={form.busy}>
          {form.busy ? <Loader2 className="spin" size={17} /> : <Check size={17} />}
          {COPY.invite.acceptSubmit}
        </button>
        <button type="button" className="text-button full-width" onClick={onDone}>
          {COPY.invite.acceptLater}
        </button>
      </form>
    </AuthShell>
  );
}
