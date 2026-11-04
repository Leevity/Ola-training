import { useEffect, useState } from 'react';
import { Building2, Loader2, ShieldCheck, Users } from 'lucide-react';
import * as api from './api';
import { Badge, Empty } from './ui';

/** 平台控制台只看跨企业概览；查看内容仍需切换为企业成员，保持 authenticate() 的隔离语义。 */
export function PlatformPanel({ currentTenantId }: { currentTenantId: string }) {
  const [tenants, setTenants] = useState<api.PlatformTenant[] | null>(null);
  const [usage, setUsage] = useState<Awaited<ReturnType<typeof api.platformUsage>>['items']>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const load = async () => {
    const [nextTenants, nextUsage] = await Promise.all([api.platformTenants(), api.platformUsage()]);
    setTenants(nextTenants.items);
    setUsage(nextUsage.items);
  };

  useEffect(() => {
    let active = true;
    void load().catch((e) => {
      if (active) setError((e as Error).message);
    });
    return () => {
      active = false;
    };
  }, []);

  if (error && !tenants)
    return (
      <div role="alert" className="error-message">
        {error}
      </div>
    );
  if (!tenants) return <p role="status">正在读取平台数据…</p>;

  return (
    <section className="surface" aria-label="平台租户与用量">
      <div className="section-heading">
        <div>
          <h2>平台控制台</h2>
          <p>跨企业成员、课程与本月语音用量</p>
        </div>
      </div>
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
      {tenants.length ? (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>企业</th>
                <th>成员</th>
                <th>课程</th>
                <th>最近活跃</th>
                <th>本月语音</th>
                <th className="actions-col">操作</th>
              </tr>
            </thead>
            <tbody>
              {tenants.map((tenant) => (
                <tr key={tenant.id}>
                  <td>
                    <div className="member-cell">
                      <span className="person-avatar">
                        <Building2 size={15} />
                      </span>
                      <div>
                        <strong>{tenant.name}</strong>
                        <small>{tenant.shortName}</small>
                      </div>
                    </div>
                  </td>
                  <td>
                    {tenant.activeMembers} / {tenant.members}
                  </td>
                  <td>{tenant.courses}</td>
                  <td className="muted">
                    {tenant.lastSeenAt ? new Date(tenant.lastSeenAt).toLocaleString('zh-CN') : '尚无登录'}
                  </td>
                  <td>{tenant.voiceMinutes} 分钟</td>
                  <td>
                    <div className="row-actions">
                      {tenant.id === currentTenantId ? (
                        <Badge status="ready" label="当前企业" />
                      ) : (
                        <button
                          disabled={busy}
                          onClick={async () => {
                            setBusy(true);
                            setError('');
                            setMessage('');
                            try {
                              await api.suspendTenant(tenant.id, tenant.activeMembers > 0);
                              await load();
                              setMessage(
                                tenant.activeMembers > 0
                                  ? `已停用${tenant.shortName}，该企业全部会话已退出。`
                                  : `已恢复${tenant.shortName}。`,
                              );
                            } catch (e) {
                              setError((e as Error).message);
                            } finally {
                              setBusy(false);
                            }
                          }}
                        >
                          {busy ? <Loader2 className="spin" size={14} /> : <Users size={14} />}
                          {tenant.activeMembers > 0 ? '停用企业' : '恢复企业'}
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty title="暂无企业" hint="创建企业后，这里会显示成员、课程与用量。" />
      )}
      <h3 className="subheading">
        <ShieldCheck size={16} /> 本月用量
      </h3>
      {usage.length ? (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>企业</th>
                <th>类别</th>
                <th>服务</th>
                <th>调用次数</th>
                <th>字符 / 音频</th>
              </tr>
            </thead>
            <tbody>
              {usage.map((row) => (
                <tr key={`${row.tenantId}:${row.category}:${row.provider}`}>
                  <td>{row.tenantName}</td>
                  <td>{row.category.toUpperCase()}</td>
                  <td>{row.provider}</td>
                  <td>{row.calls}</td>
                  <td>
                    {row.characters.toLocaleString()} 字符 · {row.audioMinutes} 分钟
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="muted info-line">本月尚无模型或语音调用。</p>
      )}
    </section>
  );
}
