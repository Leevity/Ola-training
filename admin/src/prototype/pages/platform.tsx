import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  ArrowRight,
  Building2,
  ClipboardCheck,
  DoorOpen,
  KeyRound,
  Pencil,
  ScrollText,
  Search,
  SlidersHorizontal,
  Users,
} from 'lucide-react';
import * as portal from '../../portal-api';
import type {
  PlatformAccount,
  PlatformApplication,
  PlatformAuditEntry,
  PlatformOrganization,
} from '../../portal-api';
import { Empty, Modal, PageTitle, displayDate } from '../../ui';
import { go, orgHref, platformHref, type PlatformPage } from '../../routes';
import { usePrototype } from '../store';
import { DeniedPage, PrototypeShell, useNotify, type NavItem } from '../shell';
import { OrgStatusBadge, ReviewBadge, UserStatusBadge } from '../labels';

const platformNav: NavItem[] = [
  { id: 'dashboard', title: '平台总览', icon: Activity, group: '运营', href: platformHref('dashboard') },
  { id: 'users', title: '用户账号', icon: Users, href: platformHref('users') },
  {
    id: 'organization-applications',
    title: '组织创建审核',
    icon: ClipboardCheck,
    group: '组织管理',
    href: platformHref('organization-applications'),
  },
  { id: 'organizations', title: '组织列表', icon: Building2, href: platformHref('organizations') },
  { id: 'audit', title: '平台操作日志', icon: ScrollText, group: '合规与配置', href: platformHref('audit') },
  { id: 'usage', title: '用量统计', icon: SlidersHorizontal, href: platformHref('usage') },
  { id: 'settings', title: '平台设置', icon: SlidersHorizontal, href: platformHref('settings') },
];

const titles: Record<PlatformPage, string> = {
  dashboard: '平台总览',
  users: '用户账号',
  'organization-applications': '组织创建审核',
  organizations: '组织列表',
  audit: '平台操作日志',
  usage: '用量统计',
  settings: '平台设置',
};

/** 平台数据在多个页面共用：一次拉全部组织与申请，页面本地筛选。 */
function usePlatformData() {
  const notify = useNotify();
  const [organizations, setOrganizations] = useState<PlatformOrganization[] | null>(null);
  const [applications, setApplications] = useState<PlatformApplication[] | null>(null);
  const load = useCallback(async () => {
    try {
      const [orgs, apps] = await Promise.all([portal.platformOrganizations(), portal.platformApplications()]);
      setOrganizations(orgs.items);
      setApplications(apps.items);
    } catch (e) {
      notify(e instanceof Error ? e.message : '加载平台数据失败', true);
    }
  }, [notify]);
  useEffect(() => {
    void load();
  }, [load]);
  return { organizations, applications, load };
}

export function PlatformArea({ page, param }: { page: PlatformPage; param?: string }) {
  const api = usePrototype();
  const { organizations, applications, load } = usePlatformData();
  const pendingApplications = (applications ?? []).filter((a) => a.status === 'pending').length;

  if (!api.isPlatformAdmin) {
    return (
      <PrototypeShell
        area="平台控制台"
        areaHref={platformHref('dashboard')}
        nav={platformNav}
        active={page}
        title={titles[page]}
      >
        <DeniedPage
          title="没有平台控制台权限"
          hint="平台控制台只对平台超级管理员开放。组织内的创建者与管理员请使用组织管理端。"
          action="返回个人空间"
          onAction={() => go('#/account/overview')}
        />
      </PrototypeShell>
    );
  }

  const nav = platformNav.map((item) =>
    item.id === 'organization-applications' ? { ...item, count: pendingApplications } : item,
  );

  return (
    <PrototypeShell
      area="平台控制台"
      areaHref={platformHref('dashboard')}
      nav={nav}
      active={page}
      title={titles[page]}
      identityHint="平台超级管理员"
    >
      {page === 'dashboard' && (
        <PlatformDashboard organizations={organizations} applications={applications} />
      )}
      {page === 'users' && <PlatformUsers />}
      {page === 'organization-applications' && (
        <OrganizationApplications focus={param} applications={applications} onChanged={load} />
      )}
      {page === 'organizations' && <Organizations organizations={organizations} onChanged={load} />}
      {page === 'audit' && <AuditLog />}
      {page === 'usage' && <Usage organizations={organizations} />}
      {page === 'settings' && <PlatformSettings />}
    </PrototypeShell>
  );
}

function PlatformDashboard({
  organizations,
  applications,
}: {
  organizations: PlatformOrganization[] | null;
  applications: PlatformApplication[] | null;
}) {
  const notify = useNotify();
  const [audit, setAudit] = useState<PlatformAuditEntry[] | null>(null);
  useEffect(() => {
    void portal
      .platformAudit()
      .then((r) => setAudit(r.items.slice(0, 5)))
      .catch((e: Error) => notify(e.message, true));
  }, [notify]);
  const pending = (applications ?? []).filter((a) => a.status === 'pending');
  const orgs = organizations ?? [];
  const stats = [
    {
      label: '待审核申请',
      value: pending.length,
      note: '通过后自动生成组织编号',
      to: 'organization-applications' as PlatformPage,
    },
    {
      label: '组织总数',
      value: orgs.length,
      note: `${orgs.filter((o) => o.status === 'active').length} 个正常运营`,
      to: 'organizations' as PlatformPage,
    },
    {
      label: '组织成员',
      value: orgs.reduce((sum, o) => sum + o.activeMembers, 0),
      note: '各组织启用中的成员合计',
      to: 'organizations' as PlatformPage,
    },
    {
      label: '平台操作',
      value: audit?.length ?? 0,
      note: '最近的操作记录',
      to: 'audit' as PlatformPage,
    },
  ];

  return (
    <>
      <PageTitle
        eyebrow="平台控制台"
        title="平台总览"
        description="审核组织创建申请、维护用户账号，并在需要时进入任一组织管理端处理问题。"
      />
      <div className="stats-row">
        {stats.map(({ label, value, note, to }) => (
          <button key={label} type="button" className="stat" onClick={() => go(platformHref(to))}>
            <div>
              <span>{label}</span>
              <Activity size={20} />
            </div>
            <strong>{value}</strong>
            <p>
              {note}
              <ArrowRight size={15} />
            </p>
          </button>
        ))}
      </div>
      <div className="dashboard-columns">
        <section className="surface">
          <div className="section-heading">
            <div>
              <h2>待审核的组织创建申请</h2>
              <p>通过后自动创建组织，申请人成为组织创建者</p>
            </div>
            <button
              type="button"
              className="text-button"
              onClick={() => go(platformHref('organization-applications'))}
            >
              全部申请 <ArrowRight size={16} />
            </button>
          </div>
          {applications === null ? (
            <p className="muted info-line">正在加载申请…</p>
          ) : pending.length ? (
            <div className="dashboard-task-list">
              {pending.slice(0, 3).map((application) => (
                <button
                  key={application.id}
                  type="button"
                  onClick={() => go(platformHref('organization-applications', application.id))}
                >
                  <div className="task-list-icon">
                    <ClipboardCheck size={21} />
                  </div>
                  <div>
                    <strong>{application.name}</strong>
                    <p>
                      {application.industry || '未填写行业'} · 申请人 {application.applicantEmail ?? '未知'} ·{' '}
                      {displayDate(application.submittedAt)}
                    </p>
                    <div className="mini-stage">
                      <span>{application.reason.slice(0, 18)}</span>
                    </div>
                  </div>
                  <ArrowRight size={18} />
                </button>
              ))}
            </div>
          ) : (
            <Empty title="没有待审核申请" hint="新的组织创建申请提交后会出现在这里。" />
          )}
        </section>
        <section className="surface">
          <div className="section-heading">
            <div>
              <h2>最近平台操作</h2>
              <p>跨组织的敏感操作记录</p>
            </div>
          </div>
          <div className="audit-list">
            {(audit ?? []).map((entry) => (
              <div key={entry.id}>
                <span className="audit-icon">
                  <ScrollText size={15} />
                </span>
                <div>
                  <strong>{entry.action}</strong>
                  <p>{entry.target}</p>
                </div>
                <time>{displayDate(entry.at)}</time>
              </div>
            ))}
            {audit !== null && !audit.length && <p className="muted info-line">还没有平台操作记录。</p>}
          </div>
        </section>
      </div>
    </>
  );
}

function PlatformUsers() {
  const notify = useNotify();
  const [query, setQuery] = useState('');
  const [accounts, setAccounts] = useState<{ items: PlatformAccount[]; total: number } | null>(null);
  const [target, setTarget] = useState<PlatformAccount | null>(null);
  const [resetLink, setResetLink] = useState('');

  const load = useCallback(
    async (keyword = '') => {
      try {
        setAccounts(await portal.platformAccounts(keyword.trim()));
      } catch (e) {
        notify(e instanceof Error ? e.message : '加载账号失败', true);
      }
    },
    [notify],
  );
  useEffect(() => {
    void load();
  }, [load]);
  const keyword = query.trim().toLowerCase();
  const users = (accounts?.items ?? []).filter(
    (user) => !keyword || user.email.toLowerCase().includes(keyword),
  );

  return (
    <>
      <PageTitle
        eyebrow="平台控制台 / 用户"
        title="用户账号"
        description="查看全部个人账号，可重置密码或停用账号；组织内角色在组织管理端维护。"
      />
      <section className="surface data-surface">
        <div className="toolbar">
          <div className="search-input">
            <Search size={18} />
            <input
              aria-label="搜索用户姓名或邮箱"
              placeholder="搜索姓名或邮箱"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void load(query);
              }}
            />
          </div>
          <div className="toolbar-right">
            <button type="button" className="button" onClick={() => void load(query)}>
              搜索
            </button>
            <span className="muted">共 {accounts?.total ?? 0} 个账号</span>
          </div>
        </div>
        {users.length ? (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>用户</th>
                  <th>所属组织</th>
                  <th>账号类型</th>
                  <th>注册时间</th>
                  <th>最近登录</th>
                  <th>状态</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {users.map((user) => (
                  <tr key={user.id}>
                    <td>
                      <div className="member-cell">
                        <span className="person-avatar">{user.email.slice(0, 2).toUpperCase()}</span>
                        <div>
                          <strong>{user.email.split('@')[0]}</strong>
                          <small>{user.email}</small>
                        </div>
                      </div>
                    </td>
                    <td>{user.orgs ? `${user.orgs} 个组织` : '尚未加入组织'}</td>
                    <td>{user.platformAdmin ? '平台超级管理员' : '个人用户'}</td>
                    <td className="muted">{displayDate(user.createdAt)}</td>
                    <td className="muted">{user.lastSeenAt ? displayDate(user.lastSeenAt) : '从未登录'}</td>
                    <td>
                      <UserStatusBadge status={user.status} />
                    </td>
                    <td>
                      <div className="row-actions">
                        <button
                          type="button"
                          onClick={async () => {
                            setTarget(user);
                            setResetLink('');
                            try {
                              const result = await portal.resetAccountPassword(user.id);
                              setResetLink(result.link);
                            } catch (e) {
                              notify(e instanceof Error ? e.message : '生成重置链接失败', true);
                            }
                          }}
                        >
                          <KeyRound size={14} /> 重置密码
                        </button>
                        <button
                          type="button"
                          className={user.status === 'active' ? 'muted-action' : undefined}
                          onClick={async () => {
                            const next = user.status === 'active' ? 'disabled' : 'active';
                            try {
                              await portal.setAccountStatus(user.id, next);
                              notify(next === 'disabled' ? '账号已停用，会话立即失效' : '账号已恢复');
                              setAccounts(null);
                              await load(query);
                            } catch (e) {
                              notify(e instanceof Error ? e.message : '操作失败', true);
                            }
                          }}
                        >
                          {user.status === 'active' ? '停用' : '恢复'}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty title={accounts === null ? '正在加载账号…' : '没有匹配的用户'} hint="尝试其他关键词。" />
        )}
      </section>
      {target && (
        <Modal
          title="重置用户密码"
          description="生成一条 30 分钟内有效的重置链接，只可使用一次；明文密码不会下发。"
          onClose={() => setTarget(null)}
          footer={
            <>
              <button type="button" className="button" onClick={() => setTarget(null)}>
                关闭
              </button>
              <button
                type="button"
                className="button primary"
                disabled={!resetLink}
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(resetLink);
                    notify('重置链接已复制');
                  } catch {
                    notify('复制失败，请手动选择链接', true);
                  }
                }}
              >
                复制链接
              </button>
            </>
          }
        >
          <div className="detail-facts">
            <span>
              用户邮箱
              <strong>{target.email}</strong>
            </span>
            <span>
              所属组织
              <strong>{target.orgs} 个</strong>
            </span>
          </div>
          {resetLink ? (
            <label className="field">
              <span>一次性重置链接</span>
              <input readOnly value={resetLink} onFocus={(e) => e.target.select()} />
            </label>
          ) : (
            <p className="muted">正在生成重置链接…</p>
          )}
          <p className="muted">该链接等同于临时密码，请通过可信渠道转交本人。</p>
        </Modal>
      )}
    </>
  );
}

function OrganizationApplications({
  focus,
  applications,
  onChanged,
}: {
  focus?: string;
  applications: PlatformApplication[] | null;
  onChanged: () => Promise<void>;
}) {
  const notify = useNotify();
  const [filter, setFilter] = useState<'pending' | 'all'>('pending');
  const [deciding, setDeciding] = useState<{ id: string; approved: boolean } | null>(null);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const all = applications ?? [];
  const rows = all.filter((a) => filter === 'all' || a.status === 'pending');
  const current = all.find((a) => a.id === deciding?.id);
  const highlighted = focus ? all.find((a) => a.id === focus) : null;

  return (
    <>
      <PageTitle
        eyebrow="平台控制台 / 组织"
        title="组织创建审核"
        description="核对申请资料后通过或驳回。通过后系统生成组织编号，申请人自动成为组织创建者。"
      />
      {highlighted && (
        <div className="notice">
          <ClipboardCheck size={16} /> 正在处理：{highlighted.name}（
          {highlighted.status === 'pending' ? '待审核' : '已处理'}）
        </div>
      )}
      <div className="list-summary">
        <span>
          <strong>{all.filter((a) => a.status === 'pending').length}</strong> 条待审核
        </span>
        <span>
          <strong>{all.filter((a) => a.status === 'approved').length}</strong> 条已通过
        </span>
        <span>
          <strong>{all.filter((a) => a.status === 'rejected').length}</strong> 条已驳回
        </span>
      </div>
      <section className="surface data-surface">
        <div className="toolbar">
          <div className="toolbar-right">
            <select
              aria-label="筛选申请状态"
              value={filter}
              onChange={(e) => setFilter(e.target.value as 'pending' | 'all')}
            >
              <option value="pending">仅待审核</option>
              <option value="all">全部申请</option>
            </select>
          </div>
        </div>
        {rows.length ? (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>申请组织</th>
                  <th>申请人</th>
                  <th>行业</th>
                  <th>申请说明</th>
                  <th>提交时间</th>
                  <th>状态</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((application) => (
                  <tr key={application.id}>
                    <td>
                      <strong>{application.name}</strong>
                      <small>{application.description}</small>
                    </td>
                    <td>
                      {application.applicantName ?? application.applicantEmail?.split('@')[0] ?? '未知'}
                      <small>{application.applicantEmail}</small>
                    </td>
                    <td>{application.industry || <span className="muted">—</span>}</td>
                    <td>{application.reason}</td>
                    <td className="muted">{displayDate(application.submittedAt)}</td>
                    <td>
                      <ReviewBadge status={application.status} />
                      {application.comment && <small>{application.comment}</small>}
                    </td>
                    <td>
                      <div className="row-actions">
                        {application.status === 'pending' ? (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setDeciding({ id: application.id, approved: true });
                                setComment('');
                              }}
                            >
                              通过
                            </button>
                            <button
                              type="button"
                              className="muted-action"
                              onClick={() => {
                                setDeciding({ id: application.id, approved: false });
                                setComment('');
                              }}
                            >
                              驳回
                            </button>
                          </>
                        ) : (
                          <span className="muted">{application.code ?? '已处理'}</span>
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
            title={applications === null ? '正在加载申请…' : '没有符合条件的申请'}
            hint={filter === 'pending' ? '当前没有待审核的组织创建申请。' : '还没有任何组织创建申请。'}
          />
        )}
      </section>
      {deciding && current && (
        <Modal
          title={deciding.approved ? '通过组织创建申请' : '驳回组织创建申请'}
          description={
            deciding.approved
              ? '通过后立即生成组织编号，申请人成为组织创建者，可以分配管理员与基础用户。'
              : '驳回后申请人可以在个人空间查看审核意见并重新提交。'
          }
          onClose={() => setDeciding(null)}
          footer={
            <>
              <button type="button" className="button" onClick={() => setDeciding(null)}>
                取消
              </button>
              <button
                type="button"
                className="button primary"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    const result = await portal.reviewPlatformApplication(
                      current.id,
                      deciding.approved,
                      comment.trim(),
                    );
                    notify(
                      deciding.approved
                        ? `组织已创建（${result.code ?? '编号已生成'}），申请人已成为创建者`
                        : '已驳回该申请',
                    );
                    setDeciding(null);
                    await onChanged();
                    window.dispatchEvent(new Event('ola:account-changed'));
                  } catch (e) {
                    notify(e instanceof Error ? e.message : '审核失败', true);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {deciding.approved ? '确认通过' : '确认驳回'}
              </button>
            </>
          }
        >
          <div className="detail-facts">
            <span>
              组织名称
              <strong>{current.name}</strong>
            </span>
            <span>
              申请人
              <strong>{current.applicantEmail ?? '未知'}</strong>
            </span>
            <span>
              所属行业
              <strong>{current.industry || '未填写'}</strong>
            </span>
            <span>
              申请说明
              <strong>{current.reason}</strong>
            </span>
          </div>
          <label className="field">
            <span>审核意见</span>
            <textarea
              rows={3}
              maxLength={200}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder={deciding.approved ? '例如：资料完整，已开通。' : '说明驳回原因，便于申请人补充'}
            />
          </label>
        </Modal>
      )}
    </>
  );
}

function Organizations({
  organizations,
  onChanged,
}: {
  organizations: PlatformOrganization[] | null;
  onChanged: () => Promise<void>;
}) {
  const api = usePrototype();
  const notify = useNotify();
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<PlatformOrganization | null>(null);
  const keyword = query.trim().toLowerCase();
  const orgs = (organizations ?? []).filter(
    (org) => !keyword || `${org.name}${org.code}${org.industry}`.toLowerCase().includes(keyword),
  );

  return (
    <>
      <PageTitle
        eyebrow="平台控制台 / 组织"
        title="组织列表"
        description="查看组织资料、成员规模与状态；可直接进入组织管理端处理问题，平台管理员拥有超管权限。"
      />
      <section className="surface data-surface">
        <div className="toolbar">
          <div className="search-input">
            <Search size={18} />
            <input
              aria-label="搜索组织名称、ID 或行业"
              placeholder="搜索组织名称、ID 或行业"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <div className="toolbar-right">
            <span className="muted">共 {orgs.length} 个组织</span>
          </div>
        </div>
        {orgs.length ? (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>组织</th>
                  <th>组织编号</th>
                  <th>成员</th>
                  <th>课程</th>
                  <th>创建时间</th>
                  <th>状态</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {orgs.map((org) => (
                  <tr key={org.id}>
                    <td>
                      <strong>{org.name}</strong>
                      <small>{org.industry || org.shortName}</small>
                    </td>
                    <td>{org.code}</td>
                    <td>
                      {org.activeMembers} / {org.members} 人
                    </td>
                    <td>{org.courses} 门</td>
                    <td className="muted">{displayDate(org.createdAt)}</td>
                    <td>
                      <OrgStatusBadge status={org.status} />
                    </td>
                    <td>
                      <div className="row-actions">
                        <button
                          type="button"
                          disabled={org.status === 'dissolved'}
                          onClick={async () => {
                            try {
                              await api.enterOrg(org.id);
                              go(orgHref(org.id, 'overview'));
                            } catch (e) {
                              notify(e instanceof Error ? e.message : '无法进入组织', true);
                            }
                          }}
                        >
                          <DoorOpen size={14} /> 进入组织
                        </button>
                        <button type="button" onClick={() => setEditing(org)}>
                          <Pencil size={14} /> 编辑
                        </button>
                        <button
                          type="button"
                          className={org.status === 'active' ? 'muted-action' : undefined}
                          disabled={org.status === 'dissolved'}
                          onClick={async () => {
                            try {
                              await portal.setOrganizationStatus(org.id, org.status === 'active');
                              notify(org.status === 'active' ? `已停用 ${org.name}` : `已恢复 ${org.name}`);
                              await onChanged();
                            } catch (e) {
                              notify(e instanceof Error ? e.message : '操作失败', true);
                            }
                          }}
                        >
                          {org.status === 'active' ? '停用' : org.status === 'suspended' ? '恢复' : '已解散'}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty
            title={organizations === null ? '正在加载组织…' : '没有匹配的组织'}
            hint="尝试其他关键词，或查看组织创建审核。"
          />
        )}
      </section>
      {editing && <OrgEditor org={editing} onClose={() => setEditing(null)} onSaved={onChanged} />}
    </>
  );
}

function OrgEditor({
  org,
  onClose,
  onSaved,
}: {
  org: PlatformOrganization;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const notify = useNotify();
  const [form, setForm] = useState({
    name: org.name,
    shortName: org.shortName,
    industry: org.industry,
    description: org.description,
  });
  const [confirmDissolve, setConfirmDissolve] = useState(false);
  const [busy, setBusy] = useState(false);

  return (
    <Modal
      title="编辑组织资料"
      description="平台超级管理员可以修改任意组织资料，也可以停用或恢复组织。"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="button" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="button primary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await portal.savePlatformOrganization(org.id, {
                  ...form,
                  name: form.name.trim(),
                  shortName: form.shortName.trim(),
                });
                notify('组织资料已更新');
                await onSaved();
                onClose();
              } catch (e) {
                notify(e instanceof Error ? e.message : '保存失败', true);
              } finally {
                setBusy(false);
              }
            }}
          >
            保存
          </button>
        </>
      }
    >
      <div className="form-grid">
        <label className="field">
          <span>组织名称</span>
          <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
        </label>
        <label className="field">
          <span>组织简称</span>
          <input
            value={form.shortName}
            onChange={(e) => setForm({ ...form, shortName: e.target.value })}
            maxLength={30}
          />
        </label>
        <label className="field">
          <span>所属行业</span>
          <input value={form.industry} onChange={(e) => setForm({ ...form, industry: e.target.value })} />
        </label>
        <label className="field">
          <span>组织编号</span>
          <input value={org.code} readOnly disabled />
        </label>
        <label className="field wide">
          <span>组织简介</span>
          <textarea
            rows={3}
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
            maxLength={2000}
          />
        </label>
      </div>
      <div className="proto-danger">
        <div>
          <strong>停用组织</strong>
          <p>停用后成员无法进入该组织管理端，组织端接口一律返回「组织已停用」；恢复后立即生效。</p>
        </div>
        {confirmDissolve ? (
          <div className="proto-danger-actions">
            <button type="button" className="button" onClick={() => setConfirmDissolve(false)}>
              取消
            </button>
            <button
              type="button"
              className="button primary"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await portal.setOrganizationStatus(org.id, true);
                  notify(`已停用 ${org.name}`);
                  await onSaved();
                  onClose();
                } catch (e) {
                  notify(e instanceof Error ? e.message : '操作失败', true);
                } finally {
                  setBusy(false);
                }
              }}
            >
              确认停用
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="button"
            disabled={org.status !== 'active'}
            onClick={() => setConfirmDissolve(true)}
          >
            {org.status === 'active' ? '停用组织' : '当前不可停用'}
          </button>
        )}
      </div>
    </Modal>
  );
}

function AuditLog() {
  const notify = useNotify();
  const [items, setItems] = useState<PlatformAuditEntry[] | null>(null);
  useEffect(() => {
    void portal
      .platformAudit()
      .then((r) => setItems(r.items))
      .catch((e: Error) => notify(e.message, true));
  }, [notify]);
  return (
    <>
      <PageTitle
        eyebrow="平台控制台 / 合规"
        title="平台操作日志"
        description="记录平台与组织的敏感操作：组织审核、账号状态、成员角色与内容发布。"
      />
      <section className="surface">
        <div className="audit-list">
          {(items ?? []).map((entry) => (
            <div key={entry.id}>
              <span className="audit-icon">
                <ScrollText size={15} />
              </span>
              <div>
                <strong>{entry.action}</strong>
                <p>
                  {entry.target} · {entry.actorEmail ?? '未知操作人'}
                  {entry.scope === 'platform' ? ' · 平台' : ' · 组织'}
                </p>
              </div>
              <time>{displayDate(entry.at)}</time>
            </div>
          ))}
          {items !== null && !items.length && <p className="muted info-line">还没有操作记录。</p>}
        </div>
      </section>
    </>
  );
}

function Usage({ organizations }: { organizations: PlatformOrganization[] | null }) {
  const notify = useNotify();
  const [usage, setUsage] = useState<Awaited<ReturnType<typeof portal.platformUsage>> | null>(null);
  useEffect(() => {
    void portal
      .platformUsage()
      .then(setUsage)
      .catch((e: Error) => notify(e.message, true));
  }, [notify]);
  const orgs = organizations ?? [];
  return (
    <>
      <PageTitle
        eyebrow="平台控制台 / 用量"
        title="用量统计"
        description="按组织汇总本月 AI 与语音调用量；成员与课程规模见组织列表。"
      />
      <section className="surface data-surface">
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>组织</th>
                <th>类别</th>
                <th>服务商</th>
                <th>调用次数</th>
                <th>语音时长</th>
                <th>字符数</th>
              </tr>
            </thead>
            <tbody>
              {(usage?.items ?? []).map((row, index) => (
                <tr key={`${row.tenantId}-${row.category}-${index}`}>
                  <td>{row.tenantName}</td>
                  <td>{row.category}</td>
                  <td>{row.provider}</td>
                  <td>{row.calls}</td>
                  <td>{row.audioMinutes} 分钟</td>
                  <td>{row.characters}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {usage !== null && !usage.items.length && <p className="muted info-line">本月还没有调用记录。</p>}
      </section>
      <div className="list-summary" style={{ marginTop: 20 }}>
        <span>
          <strong>{orgs.filter((o) => o.status === 'active').length}</strong> 个正常组织
        </span>
        <span>
          <strong>{orgs.reduce((sum, o) => sum + o.activeMembers, 0)}</strong> 名启用成员
        </span>
        <span>
          <strong>{orgs.reduce((sum, o) => sum + o.courses, 0)}</strong> 门课程
        </span>
      </div>
    </>
  );
}

function PlatformSettings() {
  return (
    <>
      <PageTitle
        eyebrow="平台控制台 / 配置"
        title="平台设置"
        description="平台级策略：组织申请与加入通道对所有账号生效，平台管理员进入组织时以创建者权限操作。"
      />
      <div className="settings-grid">
        <section className="surface">
          <div className="section-heading">
            <div>
              <h2>组织与账号策略</h2>
              <p>当前版本由服务端固定开启</p>
            </div>
          </div>
          <div className="capability-row">
            <div>
              <strong>允许个人用户申请创建组织</strong>
              <small>申请经平台审核后自动创建组织</small>
            </div>
            <input type="checkbox" defaultChecked disabled aria-label="允许申请创建组织" />
          </div>
          <div className="capability-row">
            <div>
              <strong>允许组织编号搜索加入</strong>
              <small>未登录只能看到活跃组织的编号与名称</small>
            </div>
            <input type="checkbox" defaultChecked disabled aria-label="允许搜索加入组织" />
          </div>
          <div className="capability-row">
            <div>
              <strong>平台管理员进入组织时提权</strong>
              <small>平台管理员进入组织管理端后拥有全部管理权限</small>
            </div>
            <input type="checkbox" defaultChecked disabled aria-label="平台管理员进入组织提权" />
          </div>
        </section>
        <section className="surface capability-panel">
          <div className="section-heading">
            <div>
              <h2>接入状态</h2>
              <p>数据来源</p>
            </div>
          </div>
          <div className="capability-row">
            <div>
              <strong>组织与申请</strong>
              <small>来自 /api/platform/organizations 与 /api/platform/org-applications</small>
            </div>
          </div>
          <div className="capability-row">
            <div>
              <strong>账号与审计</strong>
              <small>来自 /api/platform/accounts 与 /api/platform/audit</small>
            </div>
          </div>
          <button type="button" className="button" onClick={() => go('#/account/overview')}>
            返回个人空间
          </button>
        </section>
      </div>
    </>
  );
}
