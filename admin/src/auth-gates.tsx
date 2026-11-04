import { useState } from 'react';
import { Building2, Check, Copy, KeyRound, Loader2, LogOut, MailCheck, ShieldCheck } from 'lucide-react';
import * as api from './api';

/** 一次性链接形如 `#reset-password?token=…` / `#invite?token=…`，与后端 `linkFor` 保持一致。 */
export function parseAuthLink(hash: string) {
  const [path, query = ''] = hash.replace(/^#\/?/, '').split('?');
  const token = new URLSearchParams(query).get('token') || '';
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  if (path === 'reset-password') return { kind: 'reset' as const, token };
  if (path === 'invite') return { kind: 'invite' as const, token };
  return null;
}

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

/** 首登或管理员代设密码后强制改密；改密成功会删除全部会话，需要重新登录。 */
export function ChangePasswordGate({ forced, onDone }: { forced: boolean; onDone: () => void }) {
  const [currentPassword, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <AuthShell
      title={forced ? '设置新的登录密码' : '修改登录密码'}
      description={
        forced
          ? '当前密码由管理员设置或为首次登录密码，请先设置仅你知道的新密码。'
          : '修改密码后，其他设备上的登录会同时失效。'
      }
    >
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy) return;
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
        <label className="field">
          <span>当前密码</span>
          <input
            type="password"
            autoComplete="current-password"
            required
            maxLength={128}
            value={currentPassword}
            onChange={(e) => setCurrent(e.target.value)}
          />
        </label>
        <label className="field">
          <span>新密码（至少 12 位）</span>
          <input
            type="password"
            autoComplete="new-password"
            required
            minLength={12}
            maxLength={128}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        <label className="field">
          <span>再次输入新密码</span>
          <input
            type="password"
            autoComplete="new-password"
            required
            minLength={12}
            maxLength={128}
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
          />
        </label>
        {error && (
          <div role="alert" className="error-message">
            {error}
          </div>
        )}
        <button type="submit" className="button primary full-width" disabled={busy}>
          {busy ? <Loader2 className="spin" size={17} /> : <KeyRound size={17} />}
          保存新密码
        </button>
      </form>
      <p className="muted">保存后会自动退出，请使用新密码重新登录。</p>
    </AuthShell>
  );
}

/** 企业要求二次验证但账号尚未绑定：只放行绑定接口，因此这里必须能完成绑定或退出。 */
export function MfaEnrollGate({ onDone, onSignOut }: { onDone: () => void; onSignOut: () => void }) {
  const [secret, setSecret] = useState('');
  const [otpauth, setOtpauth] = useState('');
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  return (
    <AuthShell
      title="绑定二次验证"
      description="你所在的企业要求登录时进行二次验证。请用验证器应用扫描或手动输入下方密钥。"
    >
      {!secret ? (
        <button
          className="button primary full-width"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError('');
            try {
              const result = await api.enrollTotp();
              setSecret(result.secret);
              setOtpauth(result.otpauth);
            } catch (e) {
              setError((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? <Loader2 className="spin" size={17} /> : <ShieldCheck size={17} />}
          获取绑定密钥
        </button>
      ) : (
        <>
          <div className="notice">
            <strong>绑定密钥</strong>
            <p style={{ wordBreak: 'break-all', fontFamily: 'monospace' }}>{secret}</p>
            <button
              type="button"
              className="text-button"
              onClick={async () => {
                await navigator.clipboard.writeText(secret).then(
                  () => setCopied(true),
                  () => setCopied(false),
                );
              }}
            >
              {copied ? <Check size={14} /> : <Copy size={14} />}
              {copied ? '已复制' : '复制密钥'}
            </button>
          </div>
          <p className="muted" style={{ wordBreak: 'break-all' }}>
            若验证器支持链接导入：{otpauth}
          </p>
        </>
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
          <label className="field">
            <span>验证器中的 6 位验证码</span>
            <input
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              required
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </label>
          <button type="submit" className="button primary full-width" disabled={busy}>
            {busy ? <Loader2 className="spin" size={17} /> : <ShieldCheck size={17} />}
            完成绑定
          </button>
        </form>
      )}
      {codes.length > 0 && (
        <div className="notice">
          <strong>恢复码（只显示这一次）</strong>
          <p>每行一个，可用于验证器不可用时登录。请保存在安全位置。</p>
          <pre style={{ whiteSpace: 'pre-wrap' }}>{codes.join('\n')}</pre>
          <button
            type="button"
            className="text-button"
            onClick={() => void navigator.clipboard.writeText(codes.join('\n'))}
          >
            <Copy size={14} />
            复制全部恢复码
          </button>
          <button type="button" className="button primary full-width" onClick={onDone}>
            我已保存，继续使用
          </button>
        </div>
      )}
      {error && (
        <div role="alert" className="error-message">
          {error}
        </div>
      )}
      <button type="button" className="text-button" onClick={onSignOut}>
        <LogOut size={14} />
        退出登录
      </button>
    </AuthShell>
  );
}

export function ForgotPasswordForm({ onClose }: { onClose: () => void }) {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  return (
    <AuthShell title="找回登录密码" description="填写登录邮箱，我们会发送一条 30 分钟内有效的重置链接。">
      {sent ? (
        <>
          <p className="notice" role="status">
            如果该邮箱已开通账号，重置邮件会立即发出。请检查收件箱与垃圾邮件目录。
          </p>
          <button className="button full-width" onClick={onClose}>
            返回登录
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
          <label className="field">
            <span>登录邮箱</span>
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
            <div role="alert" className="error-message">
              {error}
            </div>
          )}
          <button type="submit" className="button primary full-width" disabled={busy}>
            {busy ? <Loader2 className="spin" size={17} /> : <MailCheck size={17} />}
            发送重置链接
          </button>
          <button type="button" className="text-button" onClick={onClose}>
            返回登录
          </button>
        </form>
      )}
    </AuthShell>
  );
}

/** 链接里的 token 只在提交时使用，页面不缓存；成功后必须重新登录。 */
export function ResetPasswordScreen({ token, onDone }: { token: string; onDone: () => void }) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <AuthShell title="设置新密码" description="重置链接只能使用一次，保存后需要重新登录。">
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
        <label className="field">
          <span>新密码（至少 12 位）</span>
          <input
            type="password"
            autoComplete="new-password"
            required
            minLength={12}
            maxLength={128}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        <label className="field">
          <span>再次输入新密码</span>
          <input
            type="password"
            autoComplete="new-password"
            required
            minLength={12}
            maxLength={128}
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
          />
        </label>
        {error && (
          <div role="alert" className="error-message">
            {error}
          </div>
        )}
        <button type="submit" className="button primary full-width" disabled={busy}>
          {busy ? <Loader2 className="spin" size={17} /> : <KeyRound size={17} />}
          保存并返回登录
        </button>
      </form>
    </AuthShell>
  );
}

/**
 * 组织邀请链接：邀请按邮箱发出，接受者可能已有账号（登录后一键加入）也可能是新用户（先注册再回来）。
 * 这里只展示邀请信息，真正的加入动作需要登录态，由个人空间的「收到的邀请」完成。
 */
export function InviteScreen({ token, onDone }: { token: string; onDone: () => void }) {
  const [info, setInfo] = useState<{ orgName: string; email: string; role: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useState(() => {
    void api
      .invitationInfo(token)
      .then((value) => setInfo(value))
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false));
  });
  if (loading)
    return (
      <AuthShell title="正在核对邀请" description="请稍候，正在确认邀请链接是否有效。">
        <Loader2 className="spin" size={22} />
      </AuthShell>
    );
  if (!info)
    return (
      <AuthShell title="邀请链接不可用" description="链接可能已过期或已被使用。">
        <div role="alert" className="error-message">
          {error || '请联系组织管理员重新发送邀请'}
        </div>
        <button type="button" className="button full-width" onClick={onDone}>
          返回登录
        </button>
      </AuthShell>
    );
  const roleLabel =
    info.role === 'owner' ? '组织创建者' : info.role === 'manager' ? '组织管理员' : '基础用户';
  return (
    <AuthShell
      title={`加入${info.orgName}`}
      description={`该组织邀请 ${info.email} 以「${roleLabel}」身份加入。请先用此邮箱登录或注册个人账号，再打开同一链接完成加入。`}
    >
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError('');
          try {
            await api.acceptInvitation(token);
            onDone();
          } catch (e) {
            setError((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        {error && (
          <div role="alert" className="error-message">
            {error}
          </div>
        )}
        <button type="submit" className="button primary full-width" disabled={busy}>
          {busy ? <Loader2 className="spin" size={17} /> : <Check size={17} />}
          接受邀请并进入个人空间
        </button>
        <button type="button" className="text-button full-width" onClick={onDone}>
          稍后处理，先去登录
        </button>
      </form>
    </AuthShell>
  );
}
