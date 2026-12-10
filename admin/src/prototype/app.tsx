import { useCallback, useEffect, useState } from 'react';
import { Loader2, LogIn } from 'lucide-react';
import * as api from '../api';
import * as portal from '../portal-api';
import type { AccountProfile } from '../portal-api';
import { accountHref, go, type Route } from '../routes';
import { ChangePasswordGate, InviteScreen, ResetPasswordScreen, parseAuthLink } from '../auth-gates';
import { PrototypeProvider } from './store';
import { LoginPage, RegisterPage } from './pages/auth';
import { AccountArea } from './pages/account';
import { PlatformArea } from './pages/platform';
import { OrgArea } from './pages/org';

// 把 api.ts 的传输层交给个人空间模块，后续测试可以替换为替身。
portal.connectPortal({
  request: (path, method, body, headers, raw) => api.requestRaw(path, method, body, headers, raw),
  login: api.login,
  loginTotp: api.loginTotp,
  setSession: (user, csrf) => api.adminTransport.setSession(user as api.Identity, csrf),
  switchTenant: api.switchTenant,
  changePassword: api.changePassword,
});

/**
 * 新一级路由的入口：login / register / account / platform / org。
 * 真实登录态由 `GET /api/accounts/me` 确认；未登录只放行登录、注册、重置密码与邀请链接。
 */
export function PrototypeApp({ route }: { route: Exclude<Route, { kind: 'legacy' }> }) {
  const [link, setLink] = useState(() => parseAuthLink(location.hash));
  const [me, setMe] = useState<AccountProfile | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const profile = await portal.accountMe();
      // 传输层需要一个身份上下文才会发请求；/api/accounts/me 已确认登录，直接把身份交过去。
      api.adoptSession(
        {
          id: profile.user.id,
          email: profile.user.email,
          name: profile.user.name,
          role: '',
          tenantId: profile.session?.tenantId ?? '',
          memberId: profile.session?.memberId ?? '',
          department: '',
          platformAdmin: profile.user.platformAdmin,
        },
        profile.csrf ?? '',
      );
      setMe(profile);
      setError('');
    } catch (e) {
      setMe(null);
      if (!(e instanceof api.ApiError && e.status === 401))
        setError(e instanceof Error ? e.message : '服务连接失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (link) {
      setLoading(false);
      return;
    }
    void load();
    const reload = () => void load();
    window.addEventListener('ola:account-changed', reload);
    window.addEventListener('ola:session-expired', reload);
    return () => {
      window.removeEventListener('ola:account-changed', reload);
      window.removeEventListener('ola:session-expired', reload);
    };
  }, [link, load]);

  /** 一次性链接处理完清掉 hash，避免刷新时重复提交。 */
  const finishLink = (next?: 'signed-in') => {
    history.replaceState(history.state, '', '#/login');
    setLink(null);
    if (next === 'signed-in') void load();
  };

  if (link)
    return link.kind === 'reset' ? (
      <ResetPasswordScreen token={link.token} onDone={() => finishLink('signed-in')} />
    ) : (
      <InviteScreen token={link.token} onDone={() => finishLink('signed-in')} />
    );

  if (route.kind === 'login' || route.kind === 'register') {
    // 已登录再打开登录页，直接回个人空间。
    if (me) return <Redirect to={accountHref('overview')} />;
    return route.kind === 'login' ? <LoginPage /> : <RegisterPage />;
  }

  if (loading)
    return (
      <div className="session-loading">
        <Loader2 size={28} className="spin" />
        <strong>正在连接工作空间</strong>
        <p>加载账号与组织</p>
      </div>
    );

  if (!me) {
    if (!error) return <LoginPage />;
    return (
      <div className="login-page">
        <div className="login-panel">
          <h1>无法进入工作空间</h1>
          <p>{error}</p>
          <button type="button" className="button" onClick={() => void load()}>
            重试
          </button>
          <button type="button" className="button primary full-width" onClick={() => go('#/login')}>
            <LogIn size={17} />
            去登录
          </button>
        </div>
      </div>
    );
  }

  if (me.mustChangePassword) return <ChangePasswordGate forced onDone={() => void load()} />;

  return (
    <PrototypeProvider me={me} refresh={load}>
      {route.kind === 'account' && <AccountArea page={route.page} />}
      {route.kind === 'platform' && <PlatformArea page={route.page} param={route.param} />}
      {route.kind === 'org' && <OrgArea orgId={route.orgId} page={route.page} />}
    </PrototypeProvider>
  );
}

function Redirect({ to }: { to: string }) {
  useEffect(() => go(to), [to]);
  return (
    <div className="session-loading">
      <Loader2 size={28} className="spin" />
      <strong>正在进入个人空间</strong>
    </div>
  );
}
