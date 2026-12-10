import { useEffect, useState } from 'react';
import { Check, Copy, KeyRound, Loader2, Lock, LogOut, ShieldCheck, ShieldOff } from 'lucide-react';
import { TotpQrCode } from '@ola/classroom-ui/auth-form';
import * as api from './api';
import { Badge, Field } from './ui';

const DOMAIN_HINT = '每行一个邮箱域名；留空表示不限制域名。仍需成员已加入企业并开通账号。';

export function SecurityPanel() {
  const [security, setSecurity] = useState<api.SecuritySettings | null>(null);
  const [totp, setTotp] = useState<api.TotpStatus | null>(null);
  const [sso, setSso] = useState<api.SsoConfig | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [forbidden, setForbidden] = useState(false);

  const load = async () => {
    const [nextSecurity, nextTotp] = await Promise.all([api.securitySettings(), api.totpStatus()]);
    setSecurity(nextSecurity);
    setTotp(nextTotp);
    setSso(await api.ssoConfig().catch(() => null));
  };

  useEffect(() => {
    let active = true;
    void load().catch((e) => {
      if (!active) return;
      setError((e as Error).message);
      setForbidden((e as api.ApiError).status === 403);
    });
    return () => {
      active = false;
    };
  }, []);

  if (forbidden) return <p className="notice">账号安全策略由企业管理员配置。</p>;
  if (!security || !totp)
    return error ? (
      <div role="alert" className="error-message">
        {error}
      </div>
    ) : (
      <p role="status">正在读取安全设置…</p>
    );

  const run = async (task: () => Promise<void>, done: string) => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await task();
      await load();
      setMessage(done);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="账号与登录安全" className="voice-settings">
      <h3 className="subheading">
        <ShieldCheck size={18} /> 账号与登录安全
      </h3>
      <p className="muted">
        企业策略对所有成员生效；个人二次验证只影响当前账号。两者同时开启时，成员必须在宽限期结束前完成绑定才能继续使用其他功能。
      </p>
      {error && (
        <div role="alert" className="error-message">
          {error}
        </div>
      )}
      {message && (
        <p className="notice" role="status">
          {message}
        </p>
      )}
      <MfaPolicy
        value={security}
        busy={busy}
        onSave={(next) =>
          run(async () => {
            await api.saveSecuritySettings(next);
          }, '企业安全策略已保存。')
        }
      />
      <TotpManager
        status={totp}
        busy={busy}
        onChanged={(done) => run(async () => undefined, done)}
        reload={load}
      />
      {sso && (
        <SsoSettings
          value={sso}
          busy={busy}
          onSave={(input) =>
            run(
              async () => setSso(await api.saveSso(input).then(() => api.ssoConfig())),
              '单点登录配置已保存。',
            )
          }
          onTest={() => api.testSso()}
        />
      )}
      <SessionManager />
    </section>
  );
}

/** 会话列表只暴露 token_hash 前 8 位；揭出的是「哪台设备」，无法反推令牌。 */
function SessionManager() {
  const [rows, setRows] = useState<api.SessionRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const load = () => api.sessions().then(setRows);
  useEffect(() => {
    let active = true;
    void load().catch((e) => {
      if (active) setError((e as Error).message);
    });
    return () => {
      active = false;
    };
  }, []);
  const act = async (task: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await task();
      await load();
      setMessage(done);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (!rows)
    return error ? (
      <div role="alert" className="error-message">
        {error}
      </div>
    ) : null;
  return (
    <div className="notice">
      <h4 className="voice-heading">登录设备</h4>
      <p className="muted">发现陌生设备时，可单独退出或一次性退出其他全部会话。</p>
      {error && (
        <div role="alert" className="error-message">
          {error}
        </div>
      )}
      {message && (
        <p className="notice" role="status">
          {message}
        </p>
      )}
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>设备</th>
              <th>来源</th>
              <th>最近活跃</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <td>
                  {row.current ? <Badge status="ready" label="当前设备" /> : <code>{row.id}</code>}
                  <small style={{ display: 'block' }}>{row.userAgent || '未知客户端'}</small>
                </td>
                <td>{row.ip || '未知'}</td>
                <td className="muted">{new Date(row.lastSeenAt).toLocaleString('zh-CN')}</td>
                <td>
                  {!row.current && (
                    <button
                      disabled={busy}
                      onClick={() => void act(() => api.revokeSession(row.id), '已退出该设备。')}
                    >
                      退出该设备
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <button
        className="button"
        disabled={busy || rows.length <= 1}
        onClick={() => void act(() => api.revokeOtherSessions(), '已退出其他全部设备。')}
      >
        {busy ? <Loader2 className="spin" size={16} /> : <LogOut size={16} />}
        退出其他全部设备
      </button>
      <button className="text-button" onClick={() => void act(() => Promise.resolve(), '设备列表已刷新。')}>
        刷新设备列表
      </button>
    </div>
  );
}

function MfaPolicy({
  value,
  busy,
  onSave,
}: {
  value: api.SecuritySettings;
  busy: boolean;
  onSave: (next: api.SecuritySettings) => Promise<void>;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value.requireMfa, value.mfaGraceDays]);
  return (
    <div className="notice">
      <h4 className="voice-heading">企业二次验证策略</h4>
      <label className="field" style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <input
          type="checkbox"
          checked={draft.requireMfa}
          disabled={busy}
          onChange={(e) => setDraft({ ...draft, requireMfa: e.target.checked })}
        />
        <span>要求所有管理员与成员开启二次验证</span>
      </label>
      <Field label="宽限天数" hint="首次开启时给成员留出的绑定时间；0 表示立即生效。">
        <input
          type="number"
          min={0}
          max={365}
          value={draft.mfaGraceDays}
          disabled={busy || !draft.requireMfa}
          onChange={(e) => setDraft({ ...draft, mfaGraceDays: Number(e.target.value) || 0 })}
        />
      </Field>
      <button className="button" disabled={busy} onClick={() => void onSave(draft)}>
        {busy ? <Loader2 className="spin" size={16} /> : <Lock size={16} />}
        保存安全策略
      </button>
    </div>
  );
}

function TotpManager({
  status,
  busy,
  onChanged,
  reload,
}: {
  status: api.TotpStatus;
  busy: boolean;
  onChanged: (message: string) => void;
  reload: () => Promise<void>;
}) {
  const [secret, setSecret] = useState('');
  const [otpauth, setOtpauth] = useState('');
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[]>([]);
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);

  if (codes.length)
    return (
      <div className="notice">
        <h4 className="voice-heading">恢复码（只显示这一次）</h4>
        <p>每行一个，验证器不可用时可用于登录；每枚只能使用一次。</p>
        <pre style={{ whiteSpace: 'pre-wrap' }}>{codes.join('\n')}</pre>
        <button
          type="button"
          className="text-button"
          onClick={() => void navigator.clipboard.writeText(codes.join('\n'))}
        >
          <Copy size={14} />
          复制全部
        </button>
        <button
          className="button primary"
          onClick={() => {
            setCodes([]);
            setSecret('');
            onChanged('二次验证已启用。');
          }}
        >
          <Check size={16} />
          我已保存
        </button>
      </div>
    );

  if (!status.enabled)
    return (
      <div className="notice">
        <h4 className="voice-heading">个人二次验证</h4>
        {!secret ? (
          <>
            <p>未启用。启用后每次登录需要输入验证器中的 6 位验证码。</p>
            <button
              className="button"
              disabled={busy || working}
              onClick={async () => {
                setWorking(true);
                setError('');
                try {
                  const result = await api.enrollTotp();
                  setSecret(result.secret);
                  setOtpauth(result.otpauth);
                } catch (e) {
                  setError((e as Error).message);
                } finally {
                  setWorking(false);
                }
              }}
            >
              {working ? <Loader2 className="spin" size={16} /> : <ShieldCheck size={16} />}
              开始绑定
            </button>
          </>
        ) : (
          <>
            {otpauth && <TotpQrCode value={otpauth} />}
            <p style={{ wordBreak: 'break-all', fontFamily: 'monospace' }}>{secret}</p>
            <p className="muted" style={{ wordBreak: 'break-all' }}>
              {otpauth}
            </p>
            <Field label="验证器中的 6 位验证码">
              <input
                inputMode="numeric"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
            </Field>
            <button
              className="button primary"
              disabled={working || code.trim().length < 6}
              onClick={async () => {
                setWorking(true);
                setError('');
                try {
                  const result = await api.confirmTotp(code.trim());
                  setCodes(result.recoveryCodes);
                  await reload();
                } catch (e) {
                  setError((e as Error).message);
                } finally {
                  setWorking(false);
                }
              }}
            >
              {working ? <Loader2 className="spin" size={16} /> : <ShieldCheck size={16} />}
              确认绑定
            </button>
          </>
        )}
        {error && (
          <div role="alert" className="error-message">
            {error}
          </div>
        )}
      </div>
    );

  return (
    <div className="notice">
      <h4 className="voice-heading">个人二次验证</h4>
      <p>
        已启用，剩余恢复码 {status.recoveryCodesLeft} 枚。
        {status.confirmedAt ? ` 绑定时间：${new Date(status.confirmedAt).toLocaleString('zh-CN')}` : ''}
      </p>
      <Field label="输入登录密码以关闭">
        <input
          type="password"
          autoComplete="current-password"
          maxLength={128}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </Field>
      {error && (
        <div role="alert" className="error-message">
          {error}
        </div>
      )}
      <button
        className="button"
        disabled={busy || working || !password}
        onClick={async () => {
          setWorking(true);
          setError('');
          try {
            await api.disableTotp(password);
            setPassword('');
            onChanged('二次验证已关闭。');
          } catch (e) {
            setError((e as Error).message);
          } finally {
            setWorking(false);
          }
        }}
      >
        {working ? <Loader2 className="spin" size={16} /> : <ShieldOff size={16} />}
        关闭二次验证
      </button>
    </div>
  );
}

function SsoSettings({
  value,
  busy,
  onSave,
  onTest,
}: {
  value: api.SsoConfig;
  busy: boolean;
  onSave: (input: {
    issuer: string;
    clientId: string;
    clientSecret?: string;
    allowedDomains: string[];
    enabled: boolean;
  }) => Promise<void>;
  onTest: () => Promise<{ ok: boolean; issuer: string; authorizationEndpoint: string }>;
}) {
  const [issuer, setIssuer] = useState(value.issuer);
  const [clientId, setClientId] = useState(value.clientId);
  const [clientSecret, setClientSecret] = useState('');
  const [domains, setDomains] = useState(value.allowedDomains.join('\n'));
  const [enabled, setEnabled] = useState(value.enabled);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState('');
  const [error, setError] = useState('');

  return (
    <div className="notice">
      <h4 className="voice-heading">企业单点登录（OIDC）</h4>
      <p className="muted">
        支持授权码 + PKCE 的 OIDC 身份服务；回调地址为 <code>/api/auth/sso/&lt;企业ID&gt;/callback</code>
        ，需在身份服务中登记。 密钥加密保存，不回显；留空表示保留已保存的密钥。
      </p>
      <div className="form-grid">
        <Field label="身份服务地址（Issuer）">
          <input
            type="url"
            maxLength={500}
            placeholder="https://login.example.com/realms/company"
            value={issuer}
            disabled={busy}
            onChange={(e) => setIssuer(e.target.value)}
          />
        </Field>
        <Field label="客户端 ID">
          <input
            maxLength={300}
            value={clientId}
            disabled={busy}
            onChange={(e) => setClientId(e.target.value)}
          />
        </Field>
        <Field label="客户端密钥" hint={value.hasSecret ? '已保存密钥；留空表示不修改。' : '首次配置必填。'}>
          <input
            type="password"
            autoComplete="new-password"
            maxLength={4096}
            value={clientSecret}
            disabled={busy}
            onChange={(e) => setClientSecret(e.target.value)}
          />
        </Field>
        <Field label="允许的邮箱域名" hint={DOMAIN_HINT}>
          <textarea rows={3} value={domains} disabled={busy} onChange={(e) => setDomains(e.target.value)} />
        </Field>
      </div>
      <label className="field" style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <input
          type="checkbox"
          checked={enabled}
          disabled={busy}
          onChange={(e) => setEnabled(e.target.checked)}
        />
        <span>启用企业单点登录</span>
      </label>
      {error && (
        <div role="alert" className="error-message">
          {error}
        </div>
      )}
      {result && (
        <p className="notice" role="status">
          {result}
        </p>
      )}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button
          className="button primary"
          disabled={busy || !issuer.trim() || !clientId.trim()}
          onClick={async () => {
            setError('');
            try {
              await onSave({
                issuer: issuer.trim(),
                clientId: clientId.trim(),
                ...(clientSecret.trim() ? { clientSecret: clientSecret.trim() } : {}),
                allowedDomains: domains
                  .split('\n')
                  .map((d) => d.trim())
                  .filter(Boolean),
                enabled,
              });
              setClientSecret('');
            } catch (e) {
              setError((e as Error).message);
            }
          }}
        >
          {busy ? <Loader2 className="spin" size={16} /> : <KeyRound size={16} />}
          保存单点登录
        </button>
        <button
          className="button"
          disabled={busy || testing || !value.configured}
          onClick={async () => {
            setTesting(true);
            setError('');
            setResult('');
            try {
              const checked = await onTest();
              setResult(`身份服务可达：${checked.issuer}`);
            } catch (e) {
              setError((e as Error).message);
            } finally {
              setTesting(false);
            }
          }}
        >
          {testing ? <Loader2 className="spin" size={16} /> : <ShieldCheck size={16} />}
          验证连通性
        </button>
      </div>
    </div>
  );
}
