import { useCallback, useEffect, useState } from 'react';
import {
  Building2,
  Check,
  ChevronDown,
  ChevronRight,
  Plus,
  Search,
  ShieldCheck,
  UserCog,
  UserPlus,
  X,
} from 'lucide-react';
import * as api from '../../../api';
import type { Audit } from '../../../domain';
import * as portal from '../../../portal-api';
import type {
  OrgInvitation,
  OrgJoinRequest,
  OrgMemberRow,
  OrgProfile,
  OrgRoleInfo,
} from '../../../portal-api';
import { Empty, Modal, PageTitle, displayDate } from '../../../ui';
import { go, orgHref } from '../../../routes';
import { roleLabels } from '../../store';
import { useNotify } from '../../shell';
import { MembershipStatusBadge, ReviewBadge, RoleBadge } from '../../labels';
import type { OrgRole } from '../../types';

export type SettingsView = 'profile' | 'members' | 'join-requests' | 'ai' | 'security' | 'audit';

export function OrgSettings({
  org,
  role,
  readOnly,
  view,
  onChanged,
}: {
  org: OrgProfile;
  role: OrgRole;
  readOnly: boolean;
  view: SettingsView;
  onChanged: () => Promise<void>;
}) {
  if (view === 'profile') return <OrgProfileForm org={org} onSaved={onChanged} />;
  if (view === 'members')
    return <OrgMembers org={org} role={role} readOnly={readOnly} onChanged={onChanged} />;
  if (view === 'join-requests')
    return <OrgJoinRequests org={org} readOnly={readOnly} onChanged={onChanged} />;
  if (view === 'ai') return <OrgAISettings orgId={org.id} />;
  if (view === 'security') return <OrgSecuritySettings org={org} />;
  return <OrgAudit orgId={org.id} />;
}

function OrgProfileForm({ org, onSaved }: { org: OrgProfile; onSaved: () => Promise<void> }) {
  const notify = useNotify();
  const [form, setForm] = useState({
    name: org.name,
    shortName: org.shortName,
    industry: org.industry,
    description: org.description,
    departments: org.departments,
  });
  const [department, setDepartment] = useState('');
  const [revision, setRevision] = useState(org.revision);
  const [busy, setBusy] = useState(false);

  return (
    <>
      <PageTitle
        eyebrow="组织管理端 / 系统设置"
        title="组织资料与部门"
        description="组织资料与部门由组织创建者维护；部门仍有关联成员时不能删除。"
      />
      <section className="surface">
        <form
          className="form-grid"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            try {
              await portal.saveOrgProfile(org.id, revision, {
                name: form.name.trim(),
                shortName: form.shortName.trim(),
                industry: form.industry.trim(),
                description: form.description.trim(),
                departments: form.departments,
              });
              notify('组织资料已保存');
              const next = await portal.orgProfile(org.id);
              setRevision(next.revision);
              await onSaved();
            } catch (err) {
              notify(err instanceof Error ? err.message : '保存失败', true);
            } finally {
              setBusy(false);
            }
          }}
        >
          <label className="field">
            <span>组织名称</span>
            <input
              required
              minLength={2}
              maxLength={100}
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
          </label>
          <label className="field">
            <span>组织简称</span>
            <input
              required
              maxLength={30}
              value={form.shortName}
              onChange={(e) => setForm({ ...form, shortName: e.target.value })}
            />
          </label>
          <label className="field">
            <span>所属行业</span>
            <input
              maxLength={80}
              value={form.industry}
              onChange={(e) => setForm({ ...form, industry: e.target.value })}
            />
          </label>
          <label className="field">
            <span>组织编号</span>
            <input value={org.code} readOnly disabled />
          </label>
          <label className="field wide">
            <span>组织简介</span>
            <textarea
              rows={3}
              maxLength={2000}
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
            />
          </label>
          <div className="field wide">
            <span>部门</span>
            <div className="row-actions">
              {form.departments.map((d) => (
                <span key={d} className="badge">
                  {d}
                  <button
                    type="button"
                    aria-label={`移除部门 ${d}`}
                    onClick={() => setForm({ ...form, departments: form.departments.filter((x) => x !== d) })}
                  >
                    <X size={12} />
                  </button>
                </span>
              ))}
            </div>
            <div className="proto-inline-form">
              <input
                aria-label="新增部门"
                placeholder="新增部门名称"
                maxLength={80}
                value={department}
                onChange={(e) => setDepartment(e.target.value)}
              />
              <button
                type="button"
                className="button"
                onClick={() => {
                  const value = department.trim();
                  if (!value || form.departments.includes(value)) return;
                  setForm({ ...form, departments: [...form.departments, value] });
                  setDepartment('');
                }}
              >
                <Plus size={15} /> 添加
              </button>
            </div>
          </div>
          <div className="settings-form-actions wide">
            <button type="submit" className="button primary" disabled={busy || !form.departments.length}>
              保存设置
            </button>
          </div>
        </form>
      </section>
      <div className="notice">
        <Building2 size={16} /> 部门被成员引用时无法删除；请先在「成员与角色」里调整成员部门。
      </div>
    </>
  );
}

function OrgMembers({
  org,
  role,
  readOnly,
  onChanged,
}: {
  org: OrgProfile;
  role: OrgRole;
  readOnly: boolean;
  onChanged: () => Promise<void>;
}) {
  const notify = useNotify();
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<{ items: OrgMemberRow[]; total: number } | null>(null);
  const [inviting, setInviting] = useState(false);
  const canManage = role === 'owner' && !readOnly;

  const load = useCallback(async () => {
    try {
      setRows(await portal.orgMembers(org.id, { query: query.trim() || undefined, limit: '200' }));
    } catch (e) {
      notify(e instanceof Error ? e.message : '加载成员失败', true);
    }
  }, [org.id, query, notify]);
  useEffect(() => {
    void load();
  }, [load]);

  const change = async (
    member: OrgMemberRow,
    patch: Partial<Pick<OrgMemberRow, 'role' | 'department' | 'status'>>,
  ) => {
    try {
      await portal.saveOrgMember(org.id, member.id, {
        role: patch.role ?? member.role,
        department: patch.department ?? member.department,
        status: patch.status ?? member.status,
      });
      notify('成员信息已更新');
      await load();
      await onChanged();
    } catch (e) {
      notify(e instanceof Error ? e.message : '更新失败', true);
    }
  };

  return (
    <>
      <PageTitle
        eyebrow="组织管理端 / 系统设置"
        title="成员与角色"
        description={
          canManage
            ? '创建者可以分配组织管理员与基础用户，也可以停用成员；停用后该账号在此组织的会话立即失效。'
            : '组织管理员可以查看成员；角色分配由组织创建者处理。'
        }
      >
        {canManage && (
          <button type="button" className="button primary" onClick={() => setInviting(true)}>
            <UserPlus size={17} />
            邀请成员
          </button>
        )}
      </PageTitle>
      <section className="surface data-surface">
        <div className="toolbar">
          <div className="search-input">
            <Search size={18} />
            <input
              aria-label="搜索成员姓名或邮箱"
              placeholder="搜索成员姓名、邮箱或员工编号"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <div className="toolbar-right">
            <span className="muted">共 {rows?.total ?? 0} 名成员</span>
          </div>
        </div>
        {rows?.items.length ? (
          <div className="table-scroll">
            <table className="members-table">
              <thead>
                <tr>
                  <th>成员</th>
                  <th>员工编号</th>
                  <th>部门</th>
                  <th>角色</th>
                  <th>加入时间</th>
                  <th>状态</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {rows.items.map((member) => (
                  <tr key={member.id}>
                    <td>
                      <div className="member-cell">
                        <span className="person-avatar">
                          {(member.name || member.email || '成员').slice(-2)}
                        </span>
                        <div>
                          <strong>{member.name || member.email?.split('@')[0]}</strong>
                          <small>{member.email}</small>
                        </div>
                      </div>
                    </td>
                    <td>{member.employeeNo}</td>
                    <td>{member.department || <span className="muted">未分配</span>}</td>
                    <td>
                      <RoleBadge role={member.role} />
                    </td>
                    <td className="muted">{displayDate(member.joinedAt)}</td>
                    <td>
                      <MembershipStatusBadge status={member.status} />
                    </td>
                    <td>
                      <div className="row-actions">
                        {canManage && member.role !== 'owner' ? (
                          <>
                            <select
                              aria-label={`调整 ${member.name || member.email} 的角色`}
                              value={member.role}
                              onChange={(e) => void change(member, { role: e.target.value as OrgRole })}
                            >
                              <option value="manager">组织管理员</option>
                              <option value="member">基础用户</option>
                            </select>
                            <select
                              aria-label={`调整 ${member.name || member.email} 的部门`}
                              value={member.department}
                              onChange={(e) => void change(member, { department: e.target.value })}
                            >
                              <option value="">未分配</option>
                              {org.departments.map((d) => (
                                <option key={d} value={d}>
                                  {d}
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              className="muted-action"
                              onClick={() =>
                                void change(member, {
                                  status: member.status === 'active' ? 'inactive' : 'active',
                                })
                              }
                            >
                              {member.status === 'active' ? '停用' : '恢复'}
                            </button>
                          </>
                        ) : (
                          <span className="muted">{member.role === 'owner' ? '组织创建者' : '仅查看'}</span>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty
            title={rows === null ? '正在加载成员…' : '没有匹配的成员'}
            hint="尝试其他关键词，或通过邀请/加入申请添加成员。"
          />
        )}
      </section>
      <OrgRoles org={org} />
      {inviting && (
        <InviteDialog
          org={org}
          onClose={() => setInviting(false)}
          onInvited={() => {
            setInviting(false);
            void load();
          }}
        />
      )}
    </>
  );
}

function InviteDialog({
  org,
  onClose,
  onInvited,
}: {
  org: OrgProfile;
  onClose: () => void;
  onInvited: () => void;
}) {
  const notify = useNotify();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<OrgRole>('member');
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      title="邀请成员加入组织"
      description="邀请会发送到指定邮箱，接受后按所选角色加入组织。未注册的邮箱需先注册个人账号。"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="button" onClick={onClose}>
            关闭
          </button>
          <button
            type="button"
            className="button primary"
            disabled={busy || !email.trim()}
            onClick={async () => {
              setBusy(true);
              try {
                const result = await portal.createOrgInvitation(org.id, email.trim().toLowerCase(), role);
                if (result.link) setLink(result.link);
                else {
                  notify(`已向 ${email.trim()} 发送邀请`);
                  onInvited();
                }
              } catch (e) {
                notify(e instanceof Error ? e.message : '发送邀请失败', true);
              } finally {
                setBusy(false);
              }
            }}
          >
            <UserPlus size={16} />
            发送邀请
          </button>
        </>
      }
    >
      <div className="form-grid">
        <label className="field">
          <span>受邀邮箱</span>
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="name@company.com"
          />
        </label>
        <label className="field">
          <span>加入角色</span>
          <select value={role} onChange={(e) => setRole(e.target.value as OrgRole)}>
            <option value="member">基础用户</option>
            <option value="manager">组织管理员</option>
          </select>
        </label>
      </div>
      {link ? (
        <label className="field">
          <span>未配置邮件通道，请把链接转发给本人</span>
          <input readOnly value={link} onFocus={(e) => e.target.select()} />
        </label>
      ) : (
        <div className="notice">
          邀请链接只对受邀邮箱有效：用该邮箱登录或注册后打开链接即可加入；链接 7 天内有效且只能使用一次。
        </div>
      )}
      {link && (
        <button type="button" className="button" onClick={onInvited}>
          完成
        </button>
      )}
    </Modal>
  );
}

function OrgRoles({ org }: { org: OrgProfile }) {
  const notify = useNotify();
  const [roles, setRoles] = useState<OrgRoleInfo[] | null>(null);
  const [invitations, setInvitations] = useState<OrgInvitation[] | null>(null);
  useEffect(() => {
    void portal
      .orgRoles(org.id)
      .then((r) => setRoles(r.items))
      .catch((e: Error) => notify(e.message, true));
    void portal
      .orgInvitations(org.id)
      .then((r) => setInvitations(r.items))
      .catch((e: Error) => notify(e.message, true));
  }, [org.id, notify]);
  return (
    <>
      <div className="stats-row scoped-stats">
        {(roles ?? []).map((item) => (
          <div key={item.role} className="stat">
            <div>
              <span>{item.label}</span>
              <UserCog size={20} />
            </div>
            <strong>{item.members}</strong>
            <p>{item.permissions[0]}</p>
          </div>
        ))}
      </div>
      <section className="surface">
        <div className="section-heading">
          <div>
            <h2>角色说明</h2>
            <p>权限校验在服务端进行，前端仅隐藏入口</p>
          </div>
        </div>
        {(roles ?? []).map((item) => (
          <div key={item.role} className="capability-row">
            <div>
              <strong>{item.label}</strong>
              <small>{item.permissions.join('、')}</small>
            </div>
            <RoleBadge role={item.role} />
          </div>
        ))}
        {roles === null && <p className="muted info-line">正在加载角色说明…</p>}
      </section>
      <section className="surface" style={{ marginTop: 20 }}>
        <div className="section-heading">
          <div>
            <h2>邀请记录</h2>
            <p>按邮箱邀请，链接 7 天内有效且只能使用一次</p>
          </div>
        </div>
        {invitations?.length ? (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>邮箱</th>
                  <th>角色</th>
                  <th>发送时间</th>
                  <th>状态</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {invitations.map((invitation) => (
                  <tr key={invitation.id}>
                    <td>{invitation.email}</td>
                    <td>
                      <RoleBadge role={invitation.role} />
                    </td>
                    <td className="muted">{displayDate(invitation.createdAt)}</td>
                    <td>
                      {invitation.status === 'pending'
                        ? '待接受'
                        : invitation.status === 'accepted'
                          ? '已接受'
                          : '已失效'}
                    </td>
                    <td>
                      {invitation.status === 'pending' && (
                        <button
                          type="button"
                          className="muted-action"
                          onClick={() =>
                            void portal
                              .revokeOrgInvitation(org.id, invitation.id)
                              .then(() =>
                                setInvitations((list) => (list ?? []).filter((i) => i.id !== invitation.id)),
                              )
                              .catch((e: Error) => notify(e.message, true))
                          }
                        >
                          撤销
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted info-line">暂无邀请记录。</p>
        )}
      </section>
    </>
  );
}

function OrgJoinRequests({
  org,
  readOnly,
  onChanged,
}: {
  org: OrgProfile;
  readOnly: boolean;
  onChanged: () => Promise<void>;
}) {
  const notify = useNotify();
  const [requests, setRequests] = useState<OrgJoinRequest[] | null>(null);
  const load = useCallback(async () => {
    try {
      setRequests((await portal.orgJoinRequests(org.id)).items);
    } catch (e) {
      notify(e instanceof Error ? e.message : '加载加入申请失败', true);
    }
  }, [org.id, notify]);
  useEffect(() => {
    void load();
  }, [load]);
  return (
    <>
      <PageTitle
        eyebrow="组织管理端 / 系统设置"
        title="加入申请与邀请"
        description="用户通过组织编号搜索并提交加入申请，由组织创建者或组织管理员审核；邀请记录在「成员与角色」里。"
      >
        <button type="button" className="button" onClick={() => go(orgHref(org.id, 'settings/members'))}>
          <UserPlus size={16} /> 邀请成员
        </button>
      </PageTitle>
      <section className="surface data-surface">
        {requests?.length ? (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>申请人</th>
                  <th>申请说明</th>
                  <th>提交时间</th>
                  <th>状态</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {requests.map((request) => (
                  <tr key={request.id}>
                    <td>
                      <strong>{request.accountEmail?.split('@')[0] ?? '未知用户'}</strong>
                      <small>{request.accountEmail}</small>
                    </td>
                    <td>{request.message}</td>
                    <td className="muted">{displayDate(request.submittedAt)}</td>
                    <td>
                      <ReviewBadge status={request.status} />
                    </td>
                    <td>
                      <div className="row-actions">
                        {request.status === 'pending' && !readOnly ? (
                          <>
                            <button
                              type="button"
                              onClick={() =>
                                void portal
                                  .reviewJoinRequest(org.id, request.id, true)
                                  .then(() => notify('已通过加入申请'))
                                  .then(load)
                                  .then(onChanged)
                                  .catch((e: Error) => notify(e.message, true))
                              }
                            >
                              <Check size={14} /> 通过
                            </button>
                            <button
                              type="button"
                              className="muted-action"
                              onClick={() =>
                                void portal
                                  .reviewJoinRequest(org.id, request.id, false)
                                  .then(() => notify('已拒绝该加入申请'))
                                  .then(load)
                                  .then(onChanged)
                                  .catch((e: Error) => notify(e.message, true))
                              }
                            >
                              <X size={14} /> 拒绝
                            </button>
                          </>
                        ) : (
                          <span className="muted">{request.status === 'pending' ? '待审核' : '已处理'}</span>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty
            title={requests === null ? '正在加载加入申请…' : '暂无待审加入申请'}
            hint="分享组织编号后，成员可以搜索组织并提交加入申请。"
          />
        )}
      </section>
    </>
  );
}

/** 模型与语音沿用租户级设置接口：组织与租户过渡期同 id。 */
function OrgAISettings({ orgId }: { orgId: string }) {
  const notify = useNotify();
  const [state, setState] = useState<{ ai: api.AIProviderSettings | null; voice: api.VoiceProvider | null }>({
    ai: null,
    voice: null,
  });
  useEffect(() => {
    void api
      .aiProvider()
      .then((ai) => setState((s) => ({ ...s, ai })))
      .catch((e: Error) => notify(e.message, true));
    void api
      .voiceProvider()
      .then((voice) => setState((s) => ({ ...s, voice })))
      .catch((e: Error) => notify(e.message, true));
  }, [notify]);
  return (
    <>
      <PageTitle
        eyebrow="组织管理端 / 系统设置"
        title="模型与语音"
        description={`AI 制课与训练评分使用组织级模型服务；当前组织 ${orgId} 与租户设置共用一份配置。`}
      >
        <a className="button" href="#settings">
          去工作台配置
        </a>
      </PageTitle>
      <div className="stats-row scoped-stats">
        <div className="stat">
          <div>
            <span>文本模型</span>
            <ShieldCheck size={20} />
          </div>
          <strong>{state.ai === null ? '…' : state.ai.configured ? '已配置' : '未配置'}</strong>
          <p>{state.ai?.model || '配置后才能使用 AI 生成'}</p>
        </div>
        <div className="stat">
          <div>
            <span>语音服务</span>
            <ShieldCheck size={20} />
          </div>
          <strong>
            {state.voice === null
              ? '…'
              : state.voice.platformAvailable || state.voice.tts.hasKey
                ? '可用'
                : '未配置'}
          </strong>
          <p>{state.voice?.tts.model || '训练评分需要语音服务'}</p>
        </div>
      </div>
      <div className="notice">模型密钥不出服务端，只显示「是否已配置」；修改入口在旧版工作台的设置里。</div>
    </>
  );
}

function OrgSecuritySettings({ org }: { org: OrgProfile }) {
  const notify = useNotify();
  const [settings, setSettings] = useState<api.SecuritySettings | null>(null);
  useEffect(() => {
    void api
      .securitySettings()
      .then(setSettings)
      .catch((e: Error) => notify(e.message, true));
  }, [notify]);
  return (
    <>
      <PageTitle
        eyebrow="组织管理端 / 系统设置"
        title="安全策略"
        description="二次验证与密码策略按组织生效；策略变更会影响下一次登录。"
      />
      <section className="surface data-surface">
        {settings ? (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>策略</th>
                  <th>当前值</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>要求二次验证</td>
                  <td>{settings.requireMfa ? '已开启' : '未开启'}</td>
                </tr>
                <tr>
                  <td>新账号开启宽限期</td>
                  <td>{settings.mfaGraceDays} 天</td>
                </tr>
              </tbody>
            </table>
          </div>
        ) : (
          <Empty title="正在加载安全策略…" hint="安全策略来自组织设置。" />
        )}
      </section>
      <div className="notice">
        <ShieldCheck size={16} /> 组织 {org.shortName}{' '}
        的安全策略修改入口在旧版工作台的设置页，修改后立即生效。
      </div>
    </>
  );
}

function OrgAudit({ orgId }: { orgId: string }) {
  const notify = useNotify();
  const [rows, setRows] = useState<Audit[] | null>(null);
  useEffect(() => {
    void api
      .auditList({ limit: 100 })
      .then((page) => setRows(page.items))
      .catch((e: Error) => notify(e.message, true));
  }, [notify]);
  return (
    <>
      <PageTitle
        eyebrow="组织管理端 / 系统设置"
        title="审计日志"
        description={`组织 ${orgId} 内的写操作与登录记录。`}
      />
      <section className="surface">
        {rows?.length ? (
          <div className="audit-list">
            {rows.map((row) => (
              <div key={row.id}>
                <span className="audit-icon">
                  <ChevronRight size={16} />
                </span>
                <div>
                  <strong>{row.action}</strong>
                  <p>{row.target}</p>
                </div>
                <time>{displayDate(row.at)}</time>
              </div>
            ))}
          </div>
        ) : (
          <Empty
            title={rows === null ? '正在加载审计日志…' : '暂无审计记录'}
            hint="课程、知识、成员等写操作都会记录在这里。"
          />
        )}
      </section>
      <div className="list-summary" style={{ marginTop: 20 }}>
        <span>
          <ChevronDown size={16} /> 最新 100 条
        </span>
        <span>角色：{roleLabels.member}以上才能查看组织数据</span>
      </div>
    </>
  );
}
