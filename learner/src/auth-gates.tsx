import { useState } from 'react';
import { ArrowRight, KeyRound, Loader2, MailCheck, ShieldCheck } from 'lucide-react';
import * as api from './api';

const MIN = 12;

/** 一次性链接与三端共用同一套 hash 语义：`#reset-password?token=…` / `#invite?token=…`。 */
export function parseAuthLink(hash: string) {
  const [path, query = ''] = hash.replace(/^#\/?/, '').split('?');
  const token = new URLSearchParams(query).get('token') || '';
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  if (path === 'reset-password') return { kind: 'reset' as const, token };
  if (path === 'invite') return { kind: 'invite' as const, token };
  return null;
}

export function InvitePage({ token, onDone }: { token: string; onDone: () => void }) {
  const [info, setInfo] = useState<{ tenantName: string; memberName: string; email: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useState(() => {
    void api
      .inviteInfo(token)
      .then(setInfo)
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false));
  });
  if (loading)
    return (
      <div className="login-page">
        <section className="login-form">
          <div>
            <span className="eyebrow">邀请加入</span>
            <h2>正在核对邀请</h2>
            <p>请稍候。</p>
          </div>
        </section>
      </div>
    );
  if (!info)
    return (
      <div className="login-page">
        <section className="login-form">
          <div>
            <span className="eyebrow">邀请加入</span>
            <h2>邀请链接不可用</h2>
            <p>{error || '链接可能已过期或已被使用，请联系企业管理员重新发送。'}</p>
            <button className="btn primary full" onClick={onDone}>
              返回登录
            </button>
          </div>
        </section>
      </div>
    );
  return (
    <div className="login-page">
      <section className="login-form">
        <div>
          <span className="eyebrow">邀请加入</span>
          <h2>加入{info.tenantName}</h2>
          <p>
            {info.memberName}，请为 {info.email} 设置登录密码。
          </p>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (password !== confirm) {
                setError('两次输入的新密码不一致');
                return;
              }
              setBusy(true);
              setError('');
              try {
                await api.acceptInvite(token, password);
                onDone();
              } catch (e) {
                setError((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            <label>
              新密码（至少 {MIN} 位）
              <input
                type="password"
                autoComplete="new-password"
                required
                minLength={MIN}
                maxLength={128}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
            <label>
              再次输入新密码
              <input
                type="password"
                autoComplete="new-password"
                required
                minLength={MIN}
                maxLength={128}
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
              />
            </label>
            {error && (
              <div role="alert" className="error-note">
                {error}
              </div>
            )}
            <button className="btn primary full" disabled={busy}>
              {busy ? <Loader2 className="spin" size={18} /> : <KeyRound size={18} />}
              设置密码并开始学习
            </button>
          </form>
        </div>
      </section>
    </div>
  );
}

/** 首登改密与密码重置页面共用一套表单，避免学员端出现两种密码规则。 */
function PasswordFields({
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
        新密码（至少 {MIN} 位）
        <input
          type="password"
          autoComplete="new-password"
          required
          minLength={MIN}
          maxLength={128}
          value={password}
          onChange={(e) => onPassword(e.target.value)}
        />
      </label>
      <label>
        再次输入新密码
        <input
          type="password"
          autoComplete="new-password"
          required
          minLength={MIN}
          maxLength={128}
          value={confirm}
          onChange={(e) => onConfirm(e.target.value)}
        />
      </label>
    </>
  );
}

export function ForgotPassword({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  return (
    <div className="login-page">
      <section className="login-form">
        <div>
          <span className="eyebrow">找回密码</span>
          <h2>发送重置链接</h2>
          <p>填写登录邮箱，我们会发送一条 30 分钟内有效的链接。</p>
          {sent ? (
            <>
              <p className="notice" role="status">
                如果该邮箱已开通账号，重置邮件会立即发出。请检查收件箱与垃圾邮件目录。
              </p>
              <button className="btn primary full" onClick={onDone}>
                返回登录
                <ArrowRight size={18} />
              </button>
            </>
          ) : (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setBusy(true);
                setError('');
                try {
                  await api.forgotPassword(email.trim());
                  setSent(true);
                } catch (e) {
                  setError((e as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              <label>
                登录邮箱
                <input
                  type="email"
                  autoComplete="username"
                  required
                  maxLength={254}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </label>
              {error && (
                <div role="alert" className="error-note">
                  {error}
                </div>
              )}
              <button className="btn primary full" disabled={busy}>
                {busy ? <Loader2 className="spin" size={18} /> : <MailCheck size={18} />}
                发送重置链接
              </button>
              <button type="button" className="text-btn" onClick={onDone}>
                返回登录
              </button>
            </form>
          )}
        </div>
      </section>
    </div>
  );
}

export function ResetPassword({ token, onDone }: { token: string; onDone: () => void }) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <div className="login-page">
      <section className="login-form">
        <div>
          <span className="eyebrow">重置密码</span>
          <h2>设置新密码</h2>
          <p>链接只能使用一次，保存后需要重新登录。</p>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (password !== confirm) {
                setError('两次输入的新密码不一致');
                return;
              }
              setBusy(true);
              setError('');
              try {
                await api.resetPassword(token, password);
                onDone();
              } catch (e) {
                setError((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            <PasswordFields
              password={password}
              confirm={confirm}
              onPassword={setPassword}
              onConfirm={setConfirm}
            />
            {error && (
              <div role="alert" className="error-note">
                {error}
              </div>
            )}
            <button className="btn primary full" disabled={busy}>
              {busy ? <Loader2 className="spin" size={18} /> : <KeyRound size={18} />}
              保存并返回登录
            </button>
          </form>
        </div>
      </section>
    </div>
  );
}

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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <div className="login-page">
      <section className="login-form">
        <div>
          <span className="eyebrow">账号安全</span>
          <h2>{forced ? '请设置新的登录密码' : '修改登录密码'}</h2>
          <p>
            {forced
              ? '当前密码由管理员设置，请先改成仅你知道的新密码。'
              : '修改后其他设备上的登录会同时失效。'}
          </p>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (password !== confirm) {
                setError('两次输入的新密码不一致');
                return;
              }
              setBusy(true);
              setError('');
              try {
                await api.changePassword(currentPassword, password);
                onDone();
              } catch (e) {
                setError((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            <label>
              当前密码
              <input
                type="password"
                autoComplete="current-password"
                required
                maxLength={128}
                value={currentPassword}
                onChange={(e) => setCurrent(e.target.value)}
              />
            </label>
            <PasswordFields
              password={password}
              confirm={confirm}
              onPassword={setPassword}
              onConfirm={setConfirm}
            />
            {error && (
              <div role="alert" className="error-note">
                {error}
              </div>
            )}
            <button className="btn primary full" disabled={busy}>
              {busy ? <Loader2 className="spin" size={18} /> : <KeyRound size={18} />}
              保存新密码
            </button>
            <button type="button" className="text-btn" onClick={onSignOut}>
              退出登录
            </button>
          </form>
        </div>
      </section>
    </div>
  );
}

export function MfaBind({ onDone, onSignOut }: { onDone: () => void; onSignOut: () => void }) {
  const [secret, setSecret] = useState('');
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <div className="login-page">
      <section className="login-form">
        <div>
          <span className="eyebrow">账号安全</span>
          <h2>绑定二次验证</h2>
          <p>所在企业要求登录时进行二次验证。</p>
          {!secret && (
            <button
              className="btn primary full"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setError('');
                try {
                  const result = await api.enrollTotp();
                  setSecret(result.secret);
                } catch (e) {
                  setError((e as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy ? <Loader2 className="spin" size={18} /> : <ShieldCheck size={18} />}
              获取绑定密钥
            </button>
          )}
          {secret && !codes.length && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setBusy(true);
                setError('');
                try {
                  const result = await api.confirmTotp(code.trim());
                  setCodes(result.recoveryCodes);
                } catch (e) {
                  setError((e as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              <p className="notice" style={{ wordBreak: 'break-all', fontFamily: 'monospace' }}>
                {secret}
              </p>
              <label>
                验证器中的 6 位验证码
                <input
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  required
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                />
              </label>
              <button className="btn primary full" disabled={busy}>
                {busy ? <Loader2 className="spin" size={18} /> : <ShieldCheck size={18} />}
                完成绑定
              </button>
            </form>
          )}
          {codes.length > 0 && (
            <>
              <p className="notice">
                恢复码只显示这一次，请保存在安全位置：
                <br />
                <span style={{ whiteSpace: 'pre-wrap' }}>{codes.join('\n')}</span>
              </p>
              <button className="btn primary full" onClick={onDone}>
                我已保存，继续学习
                <ArrowRight size={18} />
              </button>
            </>
          )}
          {error && (
            <div role="alert" className="error-note">
              {error}
            </div>
          )}
          <button type="button" className="text-btn" onClick={onSignOut}>
            退出登录
          </button>
        </div>
      </section>
    </div>
  );
}
