import { useState } from 'react';
import * as api from '@ola/learner-client';

/** 一次性链接与三端共用同一套 hash 语义：`#reset-password?token=…` / `#invite?token=…`。 */
export function parseAuthLink(hash: string) {
  const [path, query = ''] = hash.replace(/^#\/?/, '').split('?');
  const token = new URLSearchParams(query).get('token') || '';
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  if (path === 'reset-password') return { kind: 'reset' as const, token };
  if (path === 'invite') return { kind: 'invite' as const, token };
  return null;
}

function Shell({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: React.ReactNode;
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

export function MobileForgotPassword({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  return (
    <Shell title="找回密码" description="填写登录邮箱，我们会发送一条 30 分钟内有效的链接。">
      {sent ? (
        <>
          <p className="notice" role="status">
            如果该邮箱已开通账号，重置邮件会立即发出。请检查收件箱与垃圾邮件目录。
          </p>
          <button className="primary-button" onClick={onDone}>
            返回登录
          </button>
        </>
      ) : (
        <form
          className="mobile-form"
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
            <div role="alert" className="mobile-error">
              {error}
            </div>
          )}
          <button className="primary-button" disabled={busy}>
            {busy ? '正在发送…' : '发送重置链接'}
          </button>
          <button type="button" className="text-action" onClick={onDone}>
            返回登录
          </button>
        </form>
      )}
    </Shell>
  );
}

export function MobileResetPassword({ token, onDone }: { token: string; onDone: () => void }) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <Shell title="设置新密码" description="链接只能使用一次，保存后需要重新登录。">
      <form
        className="mobile-form"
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
        <label>
          新密码（至少 12 位）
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
        <label>
          再次输入新密码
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
          <div role="alert" className="mobile-error">
            {error}
          </div>
        )}
        <button className="primary-button" disabled={busy}>
          {busy ? '正在保存…' : '保存并返回登录'}
        </button>
      </form>
    </Shell>
  );
}

export function MobileInvite({ token, onDone }: { token: string; onDone: () => void }) {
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
      <Shell title="正在核对邀请" description="请稍候。">
        {null}
      </Shell>
    );
  if (!info)
    return (
      <Shell title="邀请链接不可用" description="链接可能已过期或已被使用。">
        <div role="alert" className="mobile-error">
          {error || '请联系企业管理员重新发送邀请'}
        </div>
        <button className="primary-button" onClick={onDone}>
          返回登录
        </button>
      </Shell>
    );
  return (
    <Shell
      title={`加入${info.tenantName}`}
      description={`${info.memberName}，请为 ${info.email} 设置登录密码。`}
    >
      <form
        className="mobile-form"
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
          新密码（至少 12 位）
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
        <label>
          再次输入新密码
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
          <div role="alert" className="mobile-error">
            {error}
          </div>
        )}
        <button className="primary-button" disabled={busy}>
          {busy ? '正在保存…' : '设置密码并开始学习'}
        </button>
      </form>
    </Shell>
  );
}

export function MobileChangePassword({ forced, onDone }: { forced: boolean; onDone: () => void }) {
  const [currentPassword, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <Shell
      title={forced ? '请设置新的登录密码' : '修改登录密码'}
      description={
        forced ? '当前密码由管理员设置，请先改成仅你知道的新密码。' : '修改后其他设备上的登录会同时失效。'
      }
    >
      <form
        className="mobile-form"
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
        <label>
          新密码（至少 12 位）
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
        <label>
          再次输入新密码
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
          <div role="alert" className="mobile-error">
            {error}
          </div>
        )}
        <button className="primary-button" disabled={busy}>
          {busy ? '正在保存…' : '保存新密码'}
        </button>
      </form>
    </Shell>
  );
}

export function MobileMfaBind({ onDone }: { onDone: () => void }) {
  const [secret, setSecret] = useState('');
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <Shell title="绑定二次验证" description="所在企业要求登录时进行二次验证。">
      {!secret && (
        <button
          className="primary-button"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError('');
            try {
              setSecret((await api.enrollTotp()).secret);
            } catch (e) {
              setError((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? '正在获取…' : '获取绑定密钥'}
        </button>
      )}
      {secret && !codes.length && (
        <form
          className="mobile-form"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError('');
            try {
              setCodes((await api.confirmTotp(code.trim())).recoveryCodes);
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
          <button className="primary-button" disabled={busy}>
            {busy ? '正在确认…' : '完成绑定'}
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
          <button className="primary-button" onClick={onDone}>
            我已保存，继续学习
          </button>
        </>
      )}
      {error && (
        <div role="alert" className="mobile-error">
          {error}
        </div>
      )}
    </Shell>
  );
}
