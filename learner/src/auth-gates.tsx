import { useState } from 'react';
import { ArrowRight, Check, Copy, KeyRound, Loader2, LogOut, MailCheck, ShieldCheck } from 'lucide-react';
import { useAuthSubmit, useCopy, useLoadInfo } from '@ola/classroom-ui/auth-form';
import {
  AUTH_COPY as COPY,
  currentPasswordField,
  emailField,
  newPasswordField,
  oneTimeCodeField,
  validateNewPassword,
} from '../../shared/auth-gates.ts';
import { orgAccessCopy } from '../../shared/org-access.ts';
import * as api from './api';

// 一次性链接的解析规则是三端共用的，这里只做转发，调用方不需要知道 shared 的路径。
export { parseAuthLink } from '../../shared/auth-gates.ts';

/** PC 学员端外壳：品牌页 + 表单卡。外壳样式属于端，闸门逻辑与文案不属于端。 */
function Gate({
  eyebrow,
  title,
  description,
  children,
}: {
  eyebrow: string;
  title: string;
  description: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="login-page">
      <section className="login-form">
        <div>
          <span className="eyebrow">{eyebrow}</span>
          <h2>{title}</h2>
          <p>{description}</p>
          {children}
        </div>
      </section>
    </div>
  );
}

const Field = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <label>
    {label}
    {children}
  </label>
);

const ErrorNote = ({ message }: { message: string }) => (
  <div role="alert" className="error-note">
    {message}
  </div>
);

/** 设置密码的两栏：邀请、重置、改密三屏共用，学员端因此不可能出现两种口令规则。 */
function NewPasswordFields({
  password,
  confirm,
  onPassword,
  onConfirm,
}: {
  password: string;
  confirm: string;
  onPassword: (value: string) => void;
  onConfirm: (value: string) => void;
}) {
  return (
    <>
      <Field label={COPY.password.newPasswordLabel}>
        <input {...newPasswordField} value={password} onChange={(e) => onPassword(e.target.value)} />
      </Field>
      <Field label={COPY.password.confirmLabel}>
        <input {...newPasswordField} value={confirm} onChange={(e) => onConfirm(e.target.value)} />
      </Field>
    </>
  );
}

/** 成员邀请：链接由企业管理员发出，学员在这里第一次设置登录口令。 */
export function InvitePage({ token, onDone }: { token: string; onDone: () => void }) {
  const info = useLoadInfo(token, api.inviteInfo);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const form = useAuthSubmit({
    validate: () => validateNewPassword(password, confirm),
    run: () => api.acceptInvite(token, password),
    onDone,
  });
  if (info.loading)
    return (
      <Gate
        eyebrow={COPY.invite.eyebrow}
        title={COPY.invite.loadingTitle}
        description={COPY.invite.loadingHint}
      >
        <Loader2 className="spin" size={22} />
      </Gate>
    );
  if (!info.data)
    return (
      <Gate
        eyebrow={COPY.invite.eyebrow}
        title={COPY.invite.invalidTitle}
        description={COPY.invite.invalidHint}
      >
        <ErrorNote message={info.error || COPY.invite.memberFallback} />
        <button className="btn primary full" onClick={onDone}>
          {COPY.forgotPassword.back}
          <ArrowRight size={18} />
        </button>
      </Gate>
    );
  return (
    <Gate
      eyebrow={COPY.invite.eyebrow}
      title={COPY.invite.orgTitle(info.data.tenantName)}
      description={COPY.invite.memberHint(info.data.memberName, info.data.email)}
    >
      <form onSubmit={form.submit}>
        <NewPasswordFields
          password={password}
          confirm={confirm}
          onPassword={setPassword}
          onConfirm={setConfirm}
        />
        {form.error && <ErrorNote message={form.error} />}
        <button className="btn primary full" disabled={form.busy}>
          {form.busy ? <Loader2 className="spin" size={18} /> : <KeyRound size={18} />}
          {COPY.invite.setPasswordSubmit}
        </button>
      </form>
    </Gate>
  );
}

export function ForgotPassword({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const form = useAuthSubmit({
    run: () => api.forgotPassword(email.trim()),
    onDone: () => setSent(true),
  });
  if (sent)
    return (
      <Gate
        eyebrow={COPY.forgotPassword.eyebrow}
        title={COPY.forgotPassword.title}
        description={COPY.forgotPassword.hint}
      >
        <p className="notice" role="status">
          {COPY.forgotPassword.sentNotice}
        </p>
        <button className="btn primary full" onClick={onDone}>
          {COPY.forgotPassword.back}
          <ArrowRight size={18} />
        </button>
      </Gate>
    );
  return (
    <Gate
      eyebrow={COPY.forgotPassword.eyebrow}
      title={COPY.forgotPassword.title}
      description={COPY.forgotPassword.hint}
    >
      <form onSubmit={form.submit}>
        <Field label={COPY.password.emailLabel}>
          <input {...emailField} value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        {form.error && <ErrorNote message={form.error} />}
        <button className="btn primary full" disabled={form.busy}>
          {form.busy ? <Loader2 className="spin" size={18} /> : <MailCheck size={18} />}
          {COPY.forgotPassword.submit}
        </button>
        <button type="button" className="text-btn" onClick={onDone}>
          {COPY.forgotPassword.back}
        </button>
      </form>
    </Gate>
  );
}

/** 重置链接里的 token 只在提交时使用，页面不缓存；成功后必须重新登录。 */
export function ResetPassword({ token, onDone }: { token: string; onDone: () => void }) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const form = useAuthSubmit({
    validate: () => validateNewPassword(password, confirm),
    run: () => api.resetPassword(token, password),
    onDone,
  });
  return (
    <Gate
      eyebrow={COPY.resetPassword.eyebrow}
      title={COPY.resetPassword.title}
      description={COPY.resetPassword.hint}
    >
      <form onSubmit={form.submit}>
        <NewPasswordFields
          password={password}
          confirm={confirm}
          onPassword={setPassword}
          onConfirm={setConfirm}
        />
        {form.error && <ErrorNote message={form.error} />}
        <button className="btn primary full" disabled={form.busy}>
          {form.busy ? <Loader2 className="spin" size={18} /> : <KeyRound size={18} />}
          {COPY.resetPassword.submit}
        </button>
      </form>
    </Gate>
  );
}

/** 首登或管理员代设密码后强制改密；改密成功会删除全部会话，需要重新登录。 */
export function ChangePassword({
  forced,
  onDone,
  onSignOut,
}: {
  forced: boolean;
  onDone: () => void;
  onSignOut: () => void;
}) {
  const [currentPassword, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const form = useAuthSubmit({
    validate: () => validateNewPassword(password, confirm),
    run: () => api.changePassword(currentPassword, password),
    onDone,
  });
  return (
    <Gate
      eyebrow={COPY.changePassword.eyebrow}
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
        <NewPasswordFields
          password={password}
          confirm={confirm}
          onPassword={setPassword}
          onConfirm={setConfirm}
        />
        {form.error && <ErrorNote message={form.error} />}
        <button className="btn primary full" disabled={form.busy}>
          {form.busy ? <Loader2 className="spin" size={18} /> : <KeyRound size={18} />}
          {COPY.changePassword.submit}
        </button>
        <button type="button" className="text-btn" onClick={onSignOut}>
          {COPY.changePassword.signOut}
        </button>
      </form>
    </Gate>
  );
}

/** 企业要求二次验证但账号尚未绑定：闸门只放行绑定接口，因此这里必须能完成绑定或退出。 */
export function MfaBind({ onDone, onSignOut }: { onDone: () => void; onSignOut: () => void }) {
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
    <Gate eyebrow={COPY.mfa.eyebrow} title={COPY.mfa.title} description={COPY.mfa.hint}>
      {!secret && (
        <button className="btn primary full" disabled={enroll.busy} onClick={() => void enroll.submit()}>
          {enroll.busy ? <Loader2 className="spin" size={18} /> : <ShieldCheck size={18} />}
          {COPY.mfa.enroll}
        </button>
      )}
      {secret && !codes.length && (
        <form onSubmit={confirm.submit}>
          <p className="notice" style={{ wordBreak: 'break-all', fontFamily: 'monospace' }}>
            {secret}
          </p>
          <button type="button" className="text-btn" onClick={() => void copy(secret)}>
            {copied ? <Check size={14} /> : <Copy size={14} />}
            {copied ? COPY.mfa.copiedSecret : COPY.mfa.copySecret}
          </button>
          {otpauth && (
            <p className="notice" style={{ wordBreak: 'break-all' }}>
              {COPY.mfa.otpauthHint(otpauth)}
            </p>
          )}
          <Field label={COPY.mfa.codeLabel}>
            <input {...oneTimeCodeField} value={code} onChange={(e) => setCode(e.target.value)} />
          </Field>
          <button className="btn primary full" disabled={confirm.busy}>
            {confirm.busy ? <Loader2 className="spin" size={18} /> : <ShieldCheck size={18} />}
            {COPY.mfa.confirm}
          </button>
        </form>
      )}
      {codes.length > 0 && (
        <>
          <p className="notice">
            {COPY.mfa.recoveryTitle}
            <br />
            <span style={{ whiteSpace: 'pre-wrap' }}>{codes.join('\n')}</span>
          </p>
          <button type="button" className="text-btn" onClick={() => void copy(codes.join('\n'))}>
            <Copy size={14} />
            {COPY.mfa.copyRecovery}
          </button>
          <button className="btn primary full" onClick={onDone}>
            {COPY.mfa.doneLearner}
            <ArrowRight size={18} />
          </button>
        </>
      )}
      {error && <ErrorNote message={error} />}
      <button type="button" className="text-btn" onClick={onSignOut}>
        {COPY.mfa.signOut}
      </button>
    </Gate>
  );
}

/**
 * 没有可用组织时的落地页：个人账号还没入组，或所属组织已被停用/解散。
 * 收口前这里是一个空的「切换企业」下拉框，用户只能看到学习数据出不来。
 */
export function NoOrganization({ user, onSignOut }: { user: { tenantId?: string }; onSignOut: () => void }) {
  const copy = orgAccessCopy(user);
  return (
    <Gate eyebrow="学习空间" title={copy.title} description={copy.hint}>
      <button className="btn primary full" onClick={onSignOut}>
        <LogOut size={18} />
        {copy.action}
      </button>
    </Gate>
  );
}
