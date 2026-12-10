import { useEffect, useState } from 'react';
import { Building2, Eye, EyeOff, KeyRound, Loader2, LogIn, RefreshCw, ShieldCheck } from 'lucide-react';
import * as api from './api';
import type { Identity, Snapshot } from './api';
import {
  ChangePasswordGate,
  ForgotPasswordForm,
  InviteScreen,
  MfaEnrollGate,
  ResetPasswordScreen,
  parseAuthLink,
} from './auth-gates';

type Loaded = { snapshot: Snapshot; user: Identity; mustChangePassword: boolean; mfaRequired: boolean };

export function SessionGate({
  children,
}: {
  children: (
    snapshot: Snapshot,
    user: Identity,
    refresh: () => Promise<void>,
    signOut: () => Promise<void>,
  ) => React.ReactNode;
}) {
  const [session, setSession] = useState<Loaded | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [link, setLink] = useState(() => parseAuthLink(location.hash));
  const [mode, setMode] = useState<'login' | 'forgot'>('login');

  const refresh = async () => {
    setLoading(true);
    setError('');
    try {
      const me = await api.meSession();
      if (me.mustChangePassword || me.mfaRequired) {
        // 强制改密/绑定期间 /bootstrap 会被服务端拒绝，先只取身份，避免把 403 当成故障。
        setSession({
          user: me.user,
          snapshot: {
            db: {
              schemaVersion: 1,
              tenants: [],
              members: [],
              courses: [],
              tasks: [],
              knowledge: [],
              audit: [],
            },
            revision: 0,
          },
          mustChangePassword: Boolean(me.mustChangePassword),
          mfaRequired: Boolean(me.mfaRequired),
        });
      } else {
        const snapshot = await api.bootstrap();
        setSession({ user: me.user, snapshot, mustChangePassword: false, mfaRequired: false });
      }
    } catch (e) {
      setSession(null);
      if (!(e instanceof api.ApiError && e.status === 401))
        setError(e instanceof Error ? e.message : '服务连接失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void refresh();
    const expire = () => {
      setSession(null);
      setLoading(false);
    };
    window.addEventListener('ola:session-expired', expire);
    return () => window.removeEventListener('ola:session-expired', expire);
  }, []);

  /** 一次性链接处理完要清掉 hash，避免刷新时重复提交或停留在“页面未找到”。 */
  const finishLink = (next?: 'signed-in') => {
    history.replaceState(history.state, '', '#overview');
    setLink(null);
    if (next === 'signed-in') void refresh();
  };

  if (link)
    return link.kind === 'reset' ? (
      <ResetPasswordScreen token={link.token} onDone={() => finishLink('signed-in')} />
    ) : (
      <InviteScreen token={link.token} onDone={() => finishLink('signed-in')} />
    );

  if (loading)
    return (
      <div className="session-loading">
        <Loader2 size={28} className="spin" />
        <strong>正在连接管理服务</strong>
        <p>加载账号与企业工作空间</p>
      </div>
    );

  if (session?.mustChangePassword) return <ChangePasswordGate forced onDone={() => void refresh()} />;

  if (session?.mfaRequired)
    return (
      <MfaEnrollGate
        onDone={() => void refresh()}
        onSignOut={async () => {
          await api.logout();
          setSession(null);
        }}
      />
    );

  if (session)
    return children(session.snapshot, session.user, refresh, async () => {
      await api.logout();
      setSession(null);
    });

  if (mode === 'forgot') return <ForgotPasswordForm onClose={() => setMode('login')} />;

  return (
    <LoginForm
      error={error}
      onRetry={refresh}
      onForgot={() => setMode('forgot')}
      onLogin={async (email, password) => {
        const result = await api.login(email, password);
        if (result.mfaRequired && result.challenge) return result.challenge;
        await refresh();
        return null;
      }}
      onTotp={async (challenge, code) => {
        await api.loginTotp(challenge, code);
        await refresh();
      }}
    />
  );
}

function LoginForm({
  error: externalError,
  onLogin,
  onTotp,
  onRetry,
  onForgot,
}: {
  error: string;
  onLogin: (email: string, password: string) => Promise<string | null>;
  onTotp: (challenge: string, code: string) => Promise<void>;
  onRetry: () => Promise<void>;
  onForgot: () => void;
}) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [code, setCode] = useState('');
  const [challenge, setChallenge] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const mfa = Boolean(challenge);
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
        <h1>{mfa ? '两步验证' : '登录管理工作台'}</h1>
        <p>
          {mfa
            ? '请输入验证器中的 6 位验证码，或使用一枚恢复码。'
            : '使用企业账号，管理课程、任务与组织成员。'}
        </p>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (busy) return;
            setBusy(true);
            setError('');
            try {
              if (mfa) await onTotp(challenge, code.trim());
              else {
                const next = await onLogin(email, password);
                if (next) setChallenge(next);
              }
            } catch (e) {
              setError(e instanceof Error ? e.message : '登录失败');
            } finally {
              setBusy(false);
            }
          }}
        >
          {mfa ? (
            <label className="field">
              <span>验证码</span>
              <input
                inputMode="numeric"
                autoComplete="one-time-code"
                required
                maxLength={20}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="请输入 6 位验证码或恢复码"
              />
            </label>
          ) : (
            <>
              <label className="field">
                <span>账号邮箱</span>
                <input
                  type="email"
                  autoComplete="username"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="请输入企业账号邮箱"
                  required
                />
              </label>
              <label className="field">
                <span>登录密码</span>
                <div className="password-field">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="请输入登录密码"
                    required
                    maxLength={128}
                  />
                  <button
                    type="button"
                    className="password-toggle"
                    aria-label={showPassword ? '隐藏密码' : '显示密码'}
                    onClick={() => setShowPassword((v) => !v)}
                  >
                    {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </label>
            </>
          )}
          {(error || externalError) && (
            <div role="alert" className="error-message">
              {error || externalError}
            </div>
          )}
          <button type="submit" className="button primary full-width" disabled={busy}>
            {busy ? (
              <Loader2 className="spin" size={17} />
            ) : mfa ? (
              <ShieldCheck size={17} />
            ) : (
              <LogIn size={17} />
            )}
            {mfa ? '验证并登录' : '登录工作台'}
          </button>
        </form>
        {mfa ? (
          <button
            className="text-button"
            onClick={() => {
              setChallenge('');
              setCode('');
              setError('');
            }}
          >
            返回重新输入密码
          </button>
        ) : (
          <div className="login-links">
            <button type="button" className="text-button" onClick={onForgot}>
              <KeyRound size={14} />
              忘记密码
            </button>
            <button type="button" className="text-button" onClick={() => void onRetry()}>
              <RefreshCw size={14} />
              重新连接服务
            </button>
          </div>
        )}
      </div>
      <footer>ola-training · 统一身份与企业工作空间</footer>
    </div>
  );
}
