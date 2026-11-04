import { useState } from 'react';
import { Building2, GraduationCap, Loader2, LogIn, ShieldCheck, UserPlus } from 'lucide-react';
import * as portal from '../../portal-api';
import { go, registerHref } from '../../routes';
import { ForgotPasswordForm } from '../../auth-gates';

/** 登录成功后统一回到个人空间；属于组织的账号从那里进入组织管理端。 */
const afterSignIn = () => {
  go('#/account/overview');
  window.dispatchEvent(new Event('ola:account-changed'));
};

export function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [challenge, setChallenge] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [forgot, setForgot] = useState(false);
  const mfa = Boolean(challenge);

  if (forgot) return <ForgotPasswordForm onClose={() => setForgot(false)} />;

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
          个人账号 · 组织工作空间
        </div>
        <h1>{mfa ? '两步验证' : '登录 ola-training'}</h1>
        <p>
          {mfa
            ? '请输入验证器中的 6 位验证码，或使用一枚恢复码。'
            : '登录后进入个人空间，可申请创建组织或加入已有组织。'}
        </p>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (busy) return;
            setBusy(true);
            setError('');
            try {
              if (mfa) {
                await portal.signInTotp(challenge, code.trim());
                afterSignIn();
              } else {
                const next = await portal.signIn(email.trim(), password);
                if (next) setChallenge(next);
                else afterSignIn();
              }
            } catch (err) {
              setError(err instanceof Error ? err.message : '登录失败');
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
                  required
                />
              </label>
              <label className="field">
                <span>登录密码</span>
                <input
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  maxLength={128}
                />
              </label>
            </>
          )}
          {error && (
            <div role="alert" className="error-message">
              {error}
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
            {mfa ? '验证并登录' : '登录'}
          </button>
        </form>
        {mfa ? (
          <button
            type="button"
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
          <button type="button" className="text-button" onClick={() => setForgot(true)}>
            <GraduationCap size={14} />
            忘记密码
          </button>
        )}
        <button type="button" className="text-button full-width" onClick={() => go(registerHref)}>
          <UserPlus size={15} />
          还没有账号？注册个人账号
        </button>
      </div>
      <footer>ola-training · 统一身份与企业工作空间</footer>
    </div>
  );
}

export function RegisterPage() {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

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
          <UserPlus size={17} />
          注册个人账号
        </div>
        <h1>创建你的账号</h1>
        <p>注册后默认是个人用户，没有组织也不能维护课程。你可以申请创建组织，等待平台管理员审核。</p>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (busy) return;
            setBusy(true);
            setError('');
            try {
              await portal.registerAccount({ name: name.trim(), email: email.trim(), password });
              afterSignIn();
            } catch (err) {
              setError(err instanceof Error ? err.message : '注册失败');
            } finally {
              setBusy(false);
            }
          }}
        >
          <label className="field">
            <span>姓名</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              maxLength={30}
              autoComplete="name"
            />
          </label>
          <label className="field">
            <span>邮箱</span>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              autoComplete="email"
            />
          </label>
          <label className="field">
            <span>设置密码</span>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              minLength={12}
              maxLength={128}
              autoComplete="new-password"
              placeholder="至少 12 位"
            />
          </label>
          {error && (
            <div role="alert" className="error-message">
              {error}
            </div>
          )}
          <button type="submit" className="button primary full-width" disabled={busy}>
            {busy ? <Loader2 size={17} className="spin" /> : <UserPlus size={17} />}
            注册并进入个人空间
          </button>
        </form>
        <button type="button" className="text-button full-width" onClick={() => go('#/login')}>
          已有账号，返回登录
        </button>
      </div>
      <footer>ola-training · 注册即表示同意平台使用条款</footer>
    </div>
  );
}
