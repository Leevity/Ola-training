import { allowLeaving, navigateHash, prepareHistoryBack } from '../../shared/navigation-guard';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import * as api from '@ola/learner-client';
import type { Overview, User, Tenant } from '@ola/learner-client/types';
import { installAppBridge } from './app-bridge';
import { OfflineBanner } from '@ola/classroom-ui/app-boundary';
import { watchLearningRefresh } from '../../shared/learner-refresh';
import { canEnterWorkspace } from '../../shared/org-access';
import { Context, type Portal, type Session } from './portal-context';
import {
  MobileChangePassword,
  MobileForgotPassword,
  MobileInvite,
  MobileMfaBind,
  MobileNoOrganization,
  MobileResetPassword,
  parseAuthLink,
} from './auth-gates';
export { usePortal } from './portal-context';
export function useRemote<T>(load: () => Promise<T>, deps: unknown[]) {
  const [value, setValue] = useState<T | null>(null),
    [error, setError] = useState(''),
    [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    setValue(null);
    setError('');
    load()
      .then((v) => {
        if (active) setValue(v);
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [...deps, revision]);
  return { value, error, retry: () => setRevision((v) => v + 1) };
}
export function Loading() {
  return (
    <div className="mobile-loading" role="status">
      <span />
      正在加载…
    </div>
  );
}
export function ErrorState({ message, retry }: { message: string; retry?: () => void }) {
  return (
    <div className="mobile-error" role="alert">
      <p>{message}</p>
      {retry && (
        <button className="primary-button" onClick={retry}>
          重试
        </button>
      )}
    </div>
  );
}
export function PortalProvider({ children }: { children: ReactNode }) {
  const overviewRequest = useRef(0);
  const sessionChanging = useRef(false);
  const [session, setSession] = useState<Session | null>(null),
    [data, setData] = useState<Overview | null>(null),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(''),
    [link, setLink] = useState(() => parseAuthLink(location.hash)),
    [mode, setMode] = useState<'login' | 'forgot'>('login'),
    [mustChangePassword, setMustChangePassword] = useState(false),
    [mfaRequired, setMfaRequired] = useState(false),
    [toast, setToast] = useState('');
  const loadOverview = async () => {
    const request = ++overviewRequest.current;
    const next = await api.overview();
    if (request === overviewRequest.current) setData(next);
    return next;
  };
  const loadConnection = async () => {
    const request = ++overviewRequest.current;
    const nextSession = await api.me();
    // 强制改密/綁定期间 /learn/overview 会被服务端拒绝，不要把它当成故障。
    // 没有可用组织时也不请求：此刻学习数据不属于任何企业，空态比一次注定为空的读取更诚实。
    if (
      nextSession.mustChangePassword ||
      nextSession.mfaRequired ||
      !canEnterWorkspace(nextSession.tenants)
    ) {
      if (request === overviewRequest.current) {
        setSession(nextSession);
        setMustChangePassword(Boolean(nextSession.mustChangePassword));
        setMfaRequired(Boolean(nextSession.mfaRequired));
        setData({
          courses: [],
          tasks: [],
          completed: [],
          progress: [],
          attempts: [],
          training: [],
          favorites: [],
          reviews: [],
          notifications: [],
        });
      }
      return;
    }
    const nextData = await api.overview();
    if (request === overviewRequest.current) {
      setSession(nextSession);
      setMustChangePassword(false);
      setMfaRequired(false);
      setData(nextData);
    }
  };
  const connect = async () => {
    sessionChanging.current = true;
    setLoading(true);
    setError('');
    try {
      await loadConnection();
    } catch (e) {
      if (e instanceof api.ApiError && e.status === 401) {
        setSession(null);
        setData(null);
      } else setError((e as Error).message);
    } finally {
      sessionChanging.current = false;
      setLoading(false);
    }
  };
  const signOut = async () => {
    if (!allowLeaving()) return;
    sessionChanging.current = true;
    overviewRequest.current++;
    try {
      await api.logout();
      setSession(null);
      setData(null);
      setMustChangePassword(false);
      setMfaRequired(false);
    } finally {
      sessionChanging.current = false;
    }
  };
  useEffect(() => {
    void connect();
    const expired = () => {
      overviewRequest.current++;
      setSession(null);
      setData(null);
      setMustChangePassword(false);
      setMfaRequired(false);
    };
    addEventListener('ola:expired', expired);
    return () => removeEventListener('ola:expired', expired);
  }, []);
  useEffect(() => {
    if (!session) return;
    return watchLearningRefresh(
      () => (sessionChanging.current ? Promise.resolve() : loadOverview()),
      () => setToast('学习数据同步失败，可在账号设置中重试刷新'),
    );
  }, [session?.user.id, session?.user.tenantId]);
  useEffect(
    () =>
      installAppBridge({
        navigate: navigateHash,
        beforeBack: prepareHistoryBack,
        refresh: async () => {
          await loadOverview();
        },
        logout: async () => {
          if (!allowLeaving()) throw new Error('已取消退出');
          await api.logout();
          setSession(null);
          setData(null);
          setMustChangePassword(false);
          setMfaRequired(false);
        },
      }),
    [],
  );
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(''), 3500);
    return () => clearTimeout(timer);
  }, [toast]);
  if (loading)
    return (
      <div className="app-shell">
        <Loading />
      </div>
    );
  if (error)
    return (
      <div className="app-shell mobile-connection-error">
        <ErrorState message={error} retry={() => void connect()} />
      </div>
    );
  const finishLink = () => {
    history.replaceState(history.state, '', '#/home');
    setLink(null);
    void connect();
  };
  if (link)
    return link.kind === 'reset' ? (
      <MobileResetPassword token={link.token} onDone={finishLink} />
    ) : (
      <MobileInvite token={link.token} onDone={finishLink} />
    );
  if (mustChangePassword) return <MobileChangePassword forced onDone={() => void connect()} />;
  if (mfaRequired) return <MobileMfaBind onDone={() => void connect()} />;
  if (!session)
    return mode === 'forgot' ? (
      <MobileForgotPassword onDone={() => setMode('login')} />
    ) : (
      <Login onLogin={connect} onForgot={() => setMode('forgot')} />
    );
  // 没有可用组织时不要进入学习空间：账号设置里的切换器会是空的，看不出问题出在哪。
  if (!canEnterWorkspace(session.tenants))
    return (
      <MobileNoOrganization
        user={session.user}
        onSignOut={() => void signOut()}
        onJoined={() => void connect()}
      />
    );
  if (!data)
    return (
      <div className="app-shell">
        <Loading />
      </div>
    );
  const value: Portal = {
    session,
    data,
    refresh: loadOverview,
    notify: setToast,
    logout: signOut,
    changeTenant: async (id) => {
      if (!allowLeaving()) return;
      if (sessionChanging.current) return;
      sessionChanging.current = true;
      overviewRequest.current++;
      setLoading(true);
      setError('');
      let switched = false;
      try {
        await api.switchTenant(id);
        switched = true;
        setData(null);
        await loadConnection();
        location.hash = '/home';
      } catch (e) {
        const message = e instanceof Error ? e.message : '服务暂时不可用，请重试。';
        const tenantName =
          session.tenants.find((tenant) => tenant.id === (switched ? id : session.user.tenantId))
            ?.shortName || '当前企业';
        setError(
          switched
            ? `已切换到${tenantName}，但学习数据加载失败，请重试。${message}`
            : `未能确认企业切换结果，上次确认的企业为${tenantName}。请重试连接。${message}`,
        );
        throw e;
      } finally {
        sessionChanging.current = false;
        setLoading(false);
      }
    },
  };
  return (
    <Context.Provider key={`${session.user.id}:${session.user.tenantId}`} value={value}>
      <div className="app-shell">
        <OfflineBanner onRestore={() => void loadOverview().catch(() => undefined)} />
        {children}
        {toast && (
          <div className="mobile-toast" role="status">
            {toast}
          </div>
        )}
      </div>
    </Context.Provider>
  );
}
function Login({ onLogin, onForgot }: { onLogin: () => Promise<void>; onForgot: () => void }) {
  const [email, setEmail] = useState(''),
    [password, setPassword] = useState(''),
    [showPassword, setShowPassword] = useState(false),
    [challenge, setChallenge] = useState(''),
    [code, setCode] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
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
      <h1>登录学习空间</h1>
      <p>学习记录在电脑和手机间同步</p>
      <form
        className="mobile-form"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError('');
          try {
            if (challenge) await api.loginTotp(challenge, code.trim());
            else {
              const result = await api.login(email, password);
              if (result.mfaRequired && result.challenge) {
                setChallenge(result.challenge);
                setBusy(false);
                return;
              }
            }
            await onLogin();
          } catch (e) {
            setError((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          邮箱
          <input
            required
            type="email"
            autoComplete="username"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="请输入登录邮箱"
          />
        </label>
        {challenge ? (
          <label>
            验证码
            <input
              required
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={20}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="请输入 6 位验证码"
            />
          </label>
        ) : (
          <label>
            密码
            <div className="password-field">
              <input
                required
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="请输入登录密码"
              />
              <button
                type="button"
                className="password-toggle"
                aria-label={showPassword ? '隐藏密码' : '显示密码'}
                onClick={() => setShowPassword((v) => !v)}
              >
                {showPassword ? '隐藏' : '显示'}
              </button>
            </div>
          </label>
        )}
        {error && <ErrorState message={error} />}
        <button className="primary-button" disabled={busy}>
          {busy ? '正在登录…' : '登录'}
        </button>
        <button type="button" className="text-action" onClick={onForgot}>
          忘记密码
        </button>
      </form>
      <p className="muted">账号由所在企业管理员开通</p>
    </div>
  );
}
