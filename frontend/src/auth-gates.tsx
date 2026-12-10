import { useState } from 'react';
import { TotpQrCode, useAuthSubmit, useCopy, useLoadInfo } from '@ola/classroom-ui/auth-form';
import {
  AUTH_COPY as COPY,
  busyLabel,
  currentPasswordField,
  emailField,
  extractInviteToken,
  newPasswordField,
  oneTimeCodeField,
  validateNewPassword,
} from '../../shared/auth-gates.ts';
import { orgAccessCopy } from '../../shared/org-access.ts';
import * as api from '@ola/learner-client';

// 一次性链接的解析规则是三端共用的，这里只做转发，调用方不需要知道 shared 的路径。
export { parseAuthLink } from '../../shared/auth-gates.ts';

/** H5 外壳：移动端单列表单。按钮是纯文字，进行中的提示走 `busyLabel`。 */
function Shell({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="app-shell mobile-login">
      <div className="brand">
        <span className="brand-mark">
          <img src="/assets/ola-app-icon.png" alt="" />
        </span>
        <strong>
          ola<span>-training</span>
        </strong>
      </div>
      <h1>{title}</h1>
      <p>{description}</p>
      {children}
    </div>
  );
}

const ErrorNote = ({ message }: { message: string }) => (
  <div role="alert" className="mobile-error">
    {message}
  </div>
);

/** 设置密码的两栏：邀请、重置、改密三屏共用，H5 因此不可能出现两种口令规则。 */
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
      <label>
        {COPY.password.newPasswordLabel}
        <input {...newPasswordField} value={password} onChange={(e) => onPassword(e.target.value)} />
      </label>
      <label>
        {COPY.password.confirmLabel}
        <input {...newPasswordField} value={confirm} onChange={(e) => onConfirm(e.target.value)} />
      </label>
    </>
  );
}

export function MobileForgotPassword({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const form = useAuthSubmit({
    run: () => api.forgotPassword(email.trim()),
    onDone: () => setSent(true),
  });
  return (
    <Shell title={COPY.forgotPassword.title} description={COPY.forgotPassword.hint}>
      {sent ? (
        <>
          <p className="notice" role="status">
            {COPY.forgotPassword.sentNotice}
          </p>
          <button className="primary-button" onClick={onDone}>
            {COPY.forgotPassword.back}
          </button>
        </>
      ) : (
        <form className="mobile-form" onSubmit={form.submit}>
          <label>
            {COPY.password.emailLabel}
            <input {...emailField} value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          {form.error && <ErrorNote message={form.error} />}
          <button className="primary-button" disabled={form.busy}>
            {form.busy ? busyLabel(COPY.forgotPassword.submitVerb) : COPY.forgotPassword.submit}
          </button>
          <button type="button" className="text-action" onClick={onDone}>
            {COPY.forgotPassword.back}
          </button>
        </form>
      )}
    </Shell>
  );
}

/** 重置链接里的 token 只在提交时使用，页面不缓存；成功后必须重新登录。 */
export function MobileResetPassword({ token, onDone }: { token: string; onDone: () => void }) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const form = useAuthSubmit({
    validate: () => validateNewPassword(password, confirm),
    run: () => api.resetPassword(token, password),
    onDone,
  });
  return (
    <Shell title={COPY.resetPassword.title} description={COPY.resetPassword.hint}>
      <form className="mobile-form" onSubmit={form.submit}>
        <NewPasswordFields
          password={password}
          confirm={confirm}
          onPassword={setPassword}
          onConfirm={setConfirm}
        />
        {form.error && <ErrorNote message={form.error} />}
        <button className="primary-button" disabled={form.busy}>
          {form.busy ? busyLabel(COPY.resetPassword.submitVerb) : COPY.resetPassword.submit}
        </button>
      </form>
    </Shell>
  );
}

/** 成员邀请：链接由企业管理员发出，学员在手机上第一次设置登录口令。 */
export function MobileInvite({ token, onDone }: { token: string; onDone: () => void }) {
  const info = useLoadInfo(token, api.inviteInfo);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const form = useAuthSubmit({
    validate: () => validateNewPassword(password, confirm),
    run: () => api.acceptInvite(token, password),
    onDone,
  });
  if (info.loading) return <Shell title={COPY.invite.loadingTitle} description={COPY.invite.loadingHint} />;
  if (!info.data)
    return (
      <Shell title={COPY.invite.invalidTitle} description={COPY.invite.invalidHint}>
        <ErrorNote message={info.error || COPY.invite.memberFallback} />
        <button className="primary-button" onClick={onDone}>
          {COPY.forgotPassword.back}
        </button>
      </Shell>
    );
  return (
    <Shell
      title={COPY.invite.orgTitle(info.data.tenantName)}
      description={COPY.invite.memberHint(info.data.memberName, info.data.email)}
    >
      <form className="mobile-form" onSubmit={form.submit}>
        <NewPasswordFields
          password={password}
          confirm={confirm}
          onPassword={setPassword}
          onConfirm={setConfirm}
        />
        {form.error && <ErrorNote message={form.error} />}
        <button className="primary-button" disabled={form.busy}>
          {form.busy ? busyLabel(COPY.invite.submitVerb) : COPY.invite.setPasswordSubmit}
        </button>
      </form>
    </Shell>
  );
}

/** 首登或管理员代设密码后强制改密；改密成功会删除全部会话，需要重新登录。 */
export function MobileChangePassword({ forced, onDone }: { forced: boolean; onDone: () => void }) {
  const [currentPassword, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const form = useAuthSubmit({
    validate: () => validateNewPassword(password, confirm),
    run: () => api.changePassword(currentPassword, password),
    onDone,
  });
  return (
    <Shell
      title={forced ? COPY.changePassword.forcedTitle : COPY.changePassword.voluntaryTitle}
      description={forced ? COPY.changePassword.forcedHint : COPY.changePassword.voluntaryHint}
    >
      <form className="mobile-form" onSubmit={form.submit}>
        <label>
          {COPY.password.currentLabel}
          <input
            {...currentPasswordField}
            value={currentPassword}
            onChange={(e) => setCurrent(e.target.value)}
          />
        </label>
        <NewPasswordFields
          password={password}
          confirm={confirm}
          onPassword={setPassword}
          onConfirm={setConfirm}
        />
        {form.error && <ErrorNote message={form.error} />}
        <button className="primary-button" disabled={form.busy}>
          {form.busy ? busyLabel(COPY.changePassword.submitVerb) : COPY.changePassword.submit}
        </button>
      </form>
    </Shell>
  );
}

/** 企业要求二次验证但账号尚未绑定：闸门只放行绑定接口，因此只能在这里完成绑定。 */
export function MobileMfaBind({ onDone }: { onDone: () => void }) {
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
    <Shell title={COPY.mfa.title} description={COPY.mfa.hint}>
      {!secret && (
        <button className="primary-button" disabled={enroll.busy} onClick={() => void enroll.submit()}>
          {enroll.busy ? busyLabel(COPY.mfa.enrollVerb) : COPY.mfa.enroll}
        </button>
      )}
      {secret && !codes.length && (
        <form className="mobile-form" onSubmit={confirm.submit}>
          {otpauth && <TotpQrCode value={otpauth} />}
          <p className="notice" style={{ wordBreak: 'break-all', fontFamily: 'monospace' }}>
            {secret}
          </p>
          <button type="button" className="text-action" onClick={() => void copy(secret)}>
            {copied ? COPY.mfa.copiedSecret : COPY.mfa.copySecret}
          </button>
          {otpauth && (
            <p className="notice" style={{ wordBreak: 'break-all' }}>
              {COPY.mfa.otpauthHint(otpauth)}
            </p>
          )}
          <label>
            {COPY.mfa.codeLabel}
            <input {...oneTimeCodeField} value={code} onChange={(e) => setCode(e.target.value)} />
          </label>
          <button className="primary-button" disabled={confirm.busy}>
            {confirm.busy ? busyLabel(COPY.mfa.confirmVerb) : COPY.mfa.confirm}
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
          <button type="button" className="text-action" onClick={() => void copy(codes.join('\n'))}>
            {COPY.mfa.copyRecovery}
          </button>
          <button className="primary-button" onClick={onDone}>
            {COPY.mfa.doneLearner}
          </button>
        </>
      )}
      {error && <ErrorNote message={error} />}
    </Shell>
  );
}

/**
 * 没有可用组织时的落地页：个人账号还没入组，或所属组织已被停用/解散。
 * 未入组时支持直接在移动端搜索组织申请加入或粘贴邀请链接立即进入。
 */
export function MobileNoOrganization({
  user,
  onSignOut,
  onJoined,
}: {
  user: { tenantId?: string };
  onSignOut: () => void;
  onJoined?: () => void;
}) {
  const copy = orgAccessCopy(user);
  const [query, setQuery] = useState('');
  const [orgs, setOrgs] = useState<api.PublicOrg[] | null>(null);
  const [inviteRaw, setInviteRaw] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const searchForm = useAuthSubmit({
    validate: () => (query.trim() ? '' : '请输入组织编号或名称'),
    run: async () => {
      setStatusMsg('');
      setOrgs((await api.searchOrganizations(query.trim())).items);
    },
  });
  const inviteForm = useAuthSubmit({
    validate: () => (extractInviteToken(inviteRaw) ? '' : '请粘贴有效的组织邀请链接或令牌'),
    run: async () => {
      const token = extractInviteToken(inviteRaw)!;
      const result = await api.acceptOrgInvitation(token);
      await api.switchTenant(result.orgId);
    },
    onDone: onJoined,
  });
  const [applyingId, setApplyingId] = useState('');
  const [applyError, setApplyError] = useState('');
  const applyToOrg = async (orgId: string, orgName: string) => {
    if (applyingId) return;
    setApplyingId(orgId);
    setApplyError('');
    try {
      await api.submitJoinRequest(orgId, '申请加入学习空间');
      setStatusMsg(`已向「${orgName}」提交加入申请，管理员通过后刷新即可进入。`);
    } catch (e) {
      setApplyError(e instanceof Error ? e.message : '提交申请失败');
    } finally {
      setApplyingId('');
    }
  };
  const error = searchForm.error || inviteForm.error || applyError;
  return (
    <Shell title={copy.title} description={copy.hint}>
      {!user.tenantId && (
        <div className="mobile-form" style={{ marginBottom: 14 }}>
          <form onSubmit={searchForm.submit}>
            <label>
              搜索组织（编号或名称）
              <input
                aria-label="搜索组织"
                placeholder="例如 OLA-0001"
                maxLength={100}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <button type="submit" className="text-action" disabled={searchForm.busy}>
              {searchForm.busy ? busyLabel('搜索') : '搜索组织'}
            </button>
          </form>
          {orgs !== null &&
            (orgs.length ? (
              orgs.map((org) => (
                <div key={org.id} className="notice">
                  <strong>{org.name}</strong>（{org.code}）
                  <button
                    type="button"
                    className="text-action"
                    disabled={Boolean(applyingId)}
                    onClick={() => void applyToOrg(org.id, org.name)}
                  >
                    {applyingId === org.id ? '提交中…' : '申请加入'}
                  </button>
                </div>
              ))
            ) : (
              <p className="notice">未找到匹配的组织，请核对组织编号后重试。</p>
            ))}
          <form onSubmit={inviteForm.submit}>
            <label>
              粘贴邀请链接加入
              <input
                aria-label="邀请链接"
                placeholder="粘贴 #/invite?token=... 链接"
                maxLength={500}
                value={inviteRaw}
                onChange={(e) => setInviteRaw(e.target.value)}
              />
            </label>
            <button type="submit" className="text-action" disabled={inviteForm.busy}>
              {inviteForm.busy ? busyLabel('加入') : '接受邀请并进入'}
            </button>
          </form>
        </div>
      )}
      {statusMsg && (
        <p role="status" className="notice">
          {statusMsg}
        </p>
      )}
      {error && <ErrorNote message={error} />}
      <button className="primary-button" onClick={onSignOut}>
        {copy.action}
      </button>
    </Shell>
  );
}
