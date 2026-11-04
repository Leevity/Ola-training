import { useEffect, useState } from 'react';
import {
  ArrowRight,
  Building2,
  Check,
  ClipboardList,
  DoorOpen,
  Inbox,
  KeyRound,
  Laptop,
  Mail,
  Search,
  Send,
  ShieldCheck,
} from 'lucide-react';
import * as api from '../../api';
import * as portal from '../../portal-api';
import { PageTitle, Empty, displayDate } from '../../ui';
import { accountHref, go, orgHref, platformHref, type AccountPage } from '../../routes';
import { usePrototype, roleLabels } from '../store';
import { PrototypeShell, useNotify, type NavItem } from '../shell';
import { OrgStatusBadge, ReviewBadge, RoleBadge } from '../labels';

const accountNav: NavItem[] = [
  { id: 'overview', title: '个人总览', icon: Building2, group: '我的空间', href: accountHref('overview') },
  { id: 'organizations', title: '我的组织', icon: Building2, href: accountHref('organizations') },
  {
    id: 'organizations/search',
    title: '搜索加入组织',
    icon: Search,
    href: accountHref('organizations/search'),
  },
  { id: 'organizations/apply', title: '申请创建组织', icon: Send, href: accountHref('organizations/apply') },
  {
    id: 'applications',
    title: '我的申请',
    icon: ClipboardList,
    group: '申请与邀请',
    href: accountHref('applications'),
  },
  { id: 'invitations', title: '收到的邀请', icon: Inbox, href: accountHref('invitations') },
  { id: 'security', title: '账号安全', icon: ShieldCheck, group: '账号设置', href: accountHref('security') },
  { id: 'sessions', title: '登录设备', icon: Laptop, href: accountHref('sessions') },
];

const titles: Record<AccountPage, string> = {
  overview: '个人总览',
  organizations: '我的组织',
  'organizations/search': '搜索并加入组织',
  'organizations/apply': '申请创建组织',
  applications: '我的申请',
  invitations: '收到的邀请',
  security: '账号安全',
  sessions: '登录设备',
};

export function AccountArea({ page }: { page: AccountPage }) {
  const api = usePrototype();
  const { currentUser, orgsOfUser, isPlatformAdmin, me } = api;
  const pendingApplications = me.applications.filter((a) => a.status === 'pending').length;
  const pendingJoins = me.joinRequests.filter((r) => r.status === 'pending').length;
  const myInvitations = me.invitations;

  const nav = accountNav.map((item) =>
    item.id === 'invitations' ? { ...item, count: myInvitations.length } : item,
  );

  return (
    <PrototypeShell
      area="个人空间"
      areaHref={accountHref('overview')}
      nav={nav}
      active={page}
      title={titles[page]}
      identityHint={orgsOfUser.length ? `已加入 ${orgsOfUser.length} 个组织` : '尚未加入组织'}
    >
      {page === 'overview' && (
        <>
          <PageTitle
            eyebrow="个人空间"
            title={`你好，${currentUser.name}`}
            description="个人账号可以加入多个组织；只有在组织中拥有管理角色，才能进入对应组织的管理端维护课程与人员。"
          >
            <button type="button" className="button" onClick={() => go(accountHref('organizations/search'))}>
              <Search size={17} />
              搜索组织
            </button>
            <button
              type="button"
              className="button primary"
              onClick={() => go(accountHref('organizations/apply'))}
            >
              <Send size={17} />
              申请创建组织
            </button>
          </PageTitle>
          <div className="stats-row">
            {[
              {
                label: '已加入组织',
                value: orgsOfUser.length,
                note: '可在组织管理端维护课程',
                to: 'organizations',
              },
              {
                label: '进行中申请',
                value: pendingApplications,
                note: '等待平台审核创建申请',
                to: 'applications',
              },
              { label: '加入申请', value: pendingJoins, note: '等待组织方审核', to: 'applications' },
              { label: '待处理邀请', value: myInvitations.length, note: '组织邀请你加入', to: 'invitations' },
            ].map(({ label, value, note, to }) => (
              <button
                key={label}
                type="button"
                className="stat"
                onClick={() => go(accountHref(to as AccountPage))}
              >
                <div>
                  <span>{label}</span>
                  <ClipboardList size={20} />
                </div>
                <strong>
                  {value}
                  <small>{label === '已加入组织' ? '个' : '条'}</small>
                </strong>
                <p>
                  {note}
                  <ArrowRight size={15} />
                </p>
              </button>
            ))}
          </div>
          <section className="surface">
            <div className="section-heading">
              <div>
                <h2>我的组织与角色</h2>
                <p>同一账号在不同组织可以拥有不同角色</p>
              </div>
              <button type="button" className="text-button" onClick={() => go(accountHref('organizations'))}>
                管理组织 <ArrowRight size={16} />
              </button>
            </div>
            {orgsOfUser.length ? (
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>组织</th>
                      <th>组织 ID</th>
                      <th>我的角色</th>
                      <th>状态</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {orgsOfUser.map((org) => {
                      const canEnter = org.role !== 'member' || isPlatformAdmin;
                      return (
                        <tr key={org.id}>
                          <td>
                            <div className="member-cell">
                              <span className="person-avatar">{org.shortName.slice(0, 2)}</span>
                              <strong>{org.name}</strong>
                            </div>
                          </td>
                          <td>{org.code}</td>
                          <td>{org.role && <RoleBadge role={org.role} />}</td>
                          <td>
                            <OrgStatusBadge status={org.status} />
                          </td>
                          <td>
                            <div className="row-actions">
                              {canEnter ? (
                                <EnterOrgButton orgId={org.id} label="进入管理端" page="overview" />
                              ) : (
                                <span className="muted">学员端查看课程</span>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty
                title="还没有加入任何组织"
                hint="可以搜索已有组织并提交加入申请，或申请创建一个新组织。"
                action="搜索组织"
                onAction={() => go(accountHref('organizations/search'))}
              />
            )}
          </section>
          {isPlatformAdmin && (
            <p className="notice">
              当前账号同时是平台超级管理员，
              <button type="button" className="text-button" onClick={() => go(platformHref('dashboard'))}>
                进入平台控制台 <ArrowRight size={14} />
              </button>
            </p>
          )}
        </>
      )}

      {page === 'organizations' && (
        <>
          <PageTitle
            eyebrow="个人空间 / 组织"
            title="我的组织"
            description="选择组织进入管理端；没有管理角色的组织只能在学员端查看自己的课程与任务。"
          >
            <button type="button" className="button" onClick={() => go(accountHref('organizations/search'))}>
              <Search size={17} />
              搜索组织
            </button>
            <button
              type="button"
              className="button primary"
              onClick={() => go(accountHref('organizations/apply'))}
            >
              <Send size={17} />
              申请创建组织
            </button>
          </PageTitle>
          <section className="surface data-surface">
            {orgsOfUser.length ? (
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>组织</th>
                      <th>组织 ID</th>
                      <th>部门</th>
                      <th>我的角色</th>
                      <th>状态</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {orgsOfUser.map((org) => (
                      <tr key={org.id}>
                        <td>
                          <strong>{org.name}</strong>
                          <small>{org.description}</small>
                        </td>
                        <td>{org.code}</td>
                        <td>{org.department || <span className="muted">未分配</span>}</td>
                        <td>{org.role && <RoleBadge role={org.role} />}</td>
                        <td>
                          <OrgStatusBadge status={org.status} />
                        </td>
                        <td>
                          <div className="row-actions">
                            {org.role === 'member' ? (
                              <span className="muted">基础用户无管理端</span>
                            ) : (
                              <>
                                <EnterOrgButton orgId={org.id} label="管理端" page="overview" />
                                {org.role === 'owner' && (
                                  <EnterOrgButton orgId={org.id} label="组织设置" page="settings" />
                                )}
                              </>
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
                title="还没有加入组织"
                hint="用组织 ID 搜索并提交加入申请，或先申请创建一个组织。"
                action="搜索组织"
                onAction={() => go(accountHref('organizations/search'))}
              />
            )}
          </section>
        </>
      )}

      {page === 'organizations/search' && <OrgSearch />}
      {page === 'organizations/apply' && <OrgApply />}

      {page === 'applications' && (
        <>
          <PageTitle
            eyebrow="个人空间 / 申请"
            title="我的申请"
            description="创建组织申请由平台超级管理员审核；加入组织申请由该组织的创建者或管理员审核。"
          />
          <section className="surface">
            <div className="section-heading">
              <div>
                <h2>组织创建申请</h2>
                <p>审核通过后系统生成组织 ID，你将成为该组织的创建者</p>
              </div>
            </div>
            {me.applications.length ? (
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>组织名称</th>
                      <th>组织 ID</th>
                      <th>提交时间</th>
                      <th>状态</th>
                      <th>审核意见</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {me.applications.map((application) => (
                      <tr key={application.id}>
                        <td>
                          <strong>{application.name}</strong>
                          <small>{application.industry}</small>
                        </td>
                        <td>{application.code || <span className="muted">待平台分配</span>}</td>
                        <td className="muted">{displayDate(application.submittedAt)}</td>
                        <td>
                          <ReviewBadge status={application.status} />
                        </td>
                        <td>{application.comment || <span className="muted">—</span>}</td>
                        <td>
                          {application.status === 'pending' && (
                            <button
                              type="button"
                              onClick={() =>
                                void portal
                                  .withdrawOrgApplication(application.id)
                                  .then(() => window.dispatchEvent(new Event('ola:account-changed')))
                              }
                            >
                              撤回
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty
                title="还没有提交创建申请"
                hint="填写组织名称、行业与用途，提交后由平台超级管理员审核。"
                action="申请创建组织"
                onAction={() => go(accountHref('organizations/apply'))}
              />
            )}
          </section>
          <section className="surface" style={{ marginTop: 20 }}>
            <div className="section-heading">
              <div>
                <h2>加入组织申请</h2>
                <p>通过后可进入该组织，默认是基础用户</p>
              </div>
            </div>
            {me.joinRequests.length ? (
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>组织</th>
                      <th>提交时间</th>
                      <th>状态</th>
                    </tr>
                  </thead>
                  <tbody>
                    {me.joinRequests.map((request) => (
                      <tr key={request.id}>
                        <td>
                          <strong>{request.orgName}</strong>
                        </td>
                        <td className="muted">{displayDate(request.submittedAt)}</td>
                        <td>
                          <ReviewBadge status={request.status} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty
                title="还没有加入申请"
                hint="搜索组织 ID 并提交加入申请。"
                action="搜索组织"
                onAction={() => go(accountHref('organizations/search'))}
              />
            )}
          </section>
        </>
      )}

      {page === 'invitations' && <InvitationsPage />}
      {page === 'security' && <SecurityPage />}
      {page === 'sessions' && <SessionsPage />}
    </PrototypeShell>
  );
}

/** 进入组织前先把会话切到该组织，老接口读的是会话租户。 */
function EnterOrgButton({
  orgId,
  label,
  page,
}: {
  orgId: string;
  label: string;
  page: 'overview' | 'settings';
}) {
  const api = usePrototype();
  const notify = useNotify();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          await api.enterOrg(orgId);
          go(orgHref(orgId, page === 'settings' ? 'settings/profile' : 'overview'));
        } catch (e) {
          notify(e instanceof Error ? e.message : '无法进入组织', true);
        } finally {
          setBusy(false);
        }
      }}
    >
      {label}
    </button>
  );
}

function InvitationsPage() {
  const { me } = usePrototype();
  const notify = useNotify();
  const [links, setLinks] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState('');
  // 邀请令牌只存在于邮件链接里（服务端只存哈希），所以这里只展示邀请，加入动作从邮件链接进入。
  return (
    <>
      <PageTitle
        eyebrow="个人空间 / 邀请"
        title="收到的邀请"
        description="组织创建者可以直接邀请邮箱加入组织，接受后按邀请角色成为组织成员。"
      />
      <section className="surface">
        {me.invitations.length ? (
          <div className="audit-list">
            {me.invitations.map((invitation) => (
              <div key={invitation.id}>
                <span className="audit-icon">
                  <Mail size={16} />
                </span>
                <div>
                  <strong>
                    {invitation.orgName} · {roleLabels[invitation.role]}
                  </strong>
                  <p>
                    邀请发送至 {me.user.email} · 有效期至 {displayDate(invitation.expiresAt)}
                  </p>
                  {links[invitation.id] && <p className="muted">请打开邀请邮件中的链接完成加入。</p>}
                </div>
                <button
                  type="button"
                  className="button primary"
                  disabled={busy === invitation.id}
                  onClick={async () => {
                    setBusy(invitation.id);
                    try {
                      // 邀请令牌只在邮件链接里，个人空间按组织重新申请一份短期链接不可行；
                      // 因此这里提示用户走邮件链接，避免在没有令牌的情况下伪造成“已加入”。
                      notify('请打开邀请邮件中的链接完成加入');
                      setLinks({ ...links, [invitation.id]: 'mail' });
                    } finally {
                      setBusy('');
                    }
                  }}
                >
                  <Check size={16} />
                  查看加入方式
                </button>
              </div>
            ))}
          </div>
        ) : (
          <Empty title="没有待处理的邀请" hint="组织创建者邀请你加入后会出现在这里。" />
        )}
      </section>
      <div className="notice">
        <ShieldCheck size={16} /> 邀请链接只对受邀邮箱有效，用其他账号打开会被拒绝。
      </div>
    </>
  );
}

function OrgSearch() {
  const api = usePrototype();
  const notify = useNotify();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<portal.SearchOrganization[] | null>(null);
  const [target, setTarget] = useState<portal.SearchOrganization | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const search = async () => {
    const keyword = query.trim();
    if (!keyword) {
      setResults(null);
      return;
    }
    setBusy(true);
    try {
      setResults((await portal.searchOrganizations(keyword)).items);
    } catch (e) {
      notify(e instanceof Error ? e.message : '搜索失败', true);
    } finally {
      setBusy(false);
    }
  };
  const membershipOf = (orgId: string) => api.me.organizations.find((o) => o.id === orgId);
  const requestOf = (orgId: string) =>
    api.me.joinRequests.find((r) => r.orgId === orgId && r.status === 'pending');

  return (
    <>
      <PageTitle
        eyebrow="个人空间 / 组织"
        title="搜索并加入组织"
        description="输入组织 ID（如 OLA-0001）或组织名称搜索。提交申请后由该组织创建者或管理员审核。"
      />
      <section className="surface">
        <div className="proto-search">
          <div className="search-input">
            <Search size={18} />
            <input
              aria-label="搜索组织 ID 或名称"
              placeholder="输入组织 ID 或组织名称"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void search();
              }}
            />
          </div>
          <button type="button" className="button primary" disabled={busy} onClick={() => void search()}>
            <Search size={16} />
            搜索
          </button>
        </div>
        {!results && (
          <Empty title="输入关键词开始搜索" hint="组织创建成功后由平台分配组织 ID，可分享给成员用于加入。" />
        )}
        {results && !results.length && (
          <Empty title="没有找到匹配的组织" hint="确认组织 ID 是否正确，或联系组织创建者获取邀请。" />
        )}
        {results && results.length > 0 && (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>组织</th>
                  <th>组织 ID</th>
                  <th>行业</th>
                  <th>我的状态</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {results.map((org) => {
                  const membership = membershipOf(org.id);
                  const pending = requestOf(org.id);
                  return (
                    <tr key={org.id}>
                      <td>
                        <strong>{org.name}</strong>
                        <small>{org.shortName}</small>
                      </td>
                      <td>{org.code}</td>
                      <td>{org.industry || <span className="muted">—</span>}</td>
                      <td>
                        {membership?.role ? (
                          <RoleBadge role={membership.role} />
                        ) : pending ? (
                          <ReviewBadge status="pending" />
                        ) : (
                          <span className="muted">未加入</span>
                        )}
                      </td>
                      <td>
                        <div className="row-actions">
                          {membership ? (
                            <span className="muted">已是成员</span>
                          ) : pending ? (
                            <span className="muted">等待审核</span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                setTarget(org);
                                setMessage('');
                              }}
                            >
                              申请加入
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {target && (
        <section className="surface" style={{ marginTop: 20 }}>
          <div className="section-heading">
            <div>
              <h2>提交加入申请</h2>
              <p>{target.name}</p>
            </div>
          </div>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                await portal.submitJoinRequest(target.id, message.trim());
                notify('加入申请已提交，等待组织审核');
                setTarget(null);
                setMessage('');
                window.dispatchEvent(new Event('ola:account-changed'));
              } catch (err) {
                notify(err instanceof Error ? err.message : '提交失败', true);
              }
            }}
          >
            <label className="field">
              <span>申请说明</span>
              <textarea
                rows={3}
                required
                maxLength={200}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder="说明你的部门、岗位或加入原因"
              />
            </label>
            <div className="proto-form-actions">
              <button type="button" className="button" onClick={() => setTarget(null)}>
                取消
              </button>
              <button type="submit" className="button primary">
                <Send size={16} />
                提交申请
              </button>
            </div>
          </form>
        </section>
      )}
    </>
  );
}

function OrgApply() {
  const notify = useNotify();
  const [form, setForm] = useState({ name: '', industry: '互联网', description: '', reason: '' });
  const [busy, setBusy] = useState(false);

  return (
    <>
      <PageTitle
        eyebrow="个人空间 / 组织"
        title="申请创建组织"
        description="提交后由平台超级管理员审核；通过后自动生成组织 ID，你将自动成为组织创建者。"
      />
      <section className="surface">
        <form
          className="form-grid"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            try {
              await portal.submitOrgApplication({
                name: form.name.trim(),
                industry: form.industry,
                description: form.description.trim(),
                reason: form.reason.trim(),
              });
              notify('创建申请已提交，等待平台审核');
              window.dispatchEvent(new Event('ola:account-changed'));
              go(accountHref('applications'));
            } catch (err) {
              notify(err instanceof Error ? err.message : '提交失败', true);
            } finally {
              setBusy(false);
            }
          }}
        >
          <label className="field">
            <span>组织名称</span>
            <input
              required
              maxLength={40}
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="营业执照上的企业全称"
            />
          </label>
          <label className="field">
            <span>所属行业</span>
            <select value={form.industry} onChange={(e) => setForm({ ...form, industry: e.target.value })}>
              {['互联网', '零售贸易', '制造业', '教育', '文化传媒', '金融服务', '其他'].map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          </label>
          <label className="field wide">
            <span>组织简介</span>
            <textarea
              rows={3}
              maxLength={200}
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              placeholder="组织主要业务与培训场景"
            />
          </label>
          <label className="field wide">
            <span>申请原因</span>
            <textarea
              rows={3}
              required
              maxLength={300}
              value={form.reason}
              onChange={(e) => setForm({ ...form, reason: e.target.value })}
              placeholder="说明团队规模、培训需求，便于平台审核"
            />
          </label>
          <div className="proto-form-actions wide">
            <button type="button" className="button" onClick={() => go(accountHref('overview'))}>
              取消
            </button>
            <button type="submit" className="button primary" disabled={busy}>
              <Send size={16} />
              提交审核
            </button>
          </div>
        </form>
      </section>
      <div className="notice">
        审核期间可以继续使用个人空间。通过后组织 ID 可用于邀请成员，创建者可以分配组织管理员与基础用户。
      </div>
    </>
  );
}

function SecurityPage() {
  const { currentUser } = usePrototype();
  const notify = useNotify();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <>
      <PageTitle
        eyebrow="个人空间 / 账号"
        title="账号安全"
        description="管理登录密码与账号状态。密码只用于个人登录，组织角色由组织单独管理。"
      />
      <div className="settings-grid">
        <section className="surface">
          <div className="section-heading">
            <div>
              <h2>修改登录密码</h2>
              <p>修改成功后所有会话失效，需要重新登录</p>
            </div>
          </div>
          <form
            className="settings-form"
            onSubmit={async (e) => {
              e.preventDefault();
              if (current === next) {
                notify('新密码不能与当前密码相同', true);
                return;
              }
              setBusy(true);
              try {
                await portal.updatePassword(current, next);
                notify('密码已更新，请重新登录');
                setCurrent('');
                setNext('');
                go('#/login');
              } catch (err) {
                notify(err instanceof Error ? err.message : '修改失败', true);
              } finally {
                setBusy(false);
              }
            }}
          >
            <label className="field">
              <span>当前密码</span>
              <input
                type="password"
                required
                value={current}
                onChange={(e) => setCurrent(e.target.value)}
                autoComplete="current-password"
              />
            </label>
            <label className="field">
              <span>新密码（至少 12 位）</span>
              <input
                type="password"
                required
                minLength={12}
                maxLength={128}
                value={next}
                onChange={(e) => setNext(e.target.value)}
                autoComplete="new-password"
              />
            </label>
            <div className="settings-form-actions">
              <button type="submit" className="button primary" disabled={busy}>
                <KeyRound size={16} />
                更新密码
              </button>
            </div>
          </form>
        </section>
        <section className="surface capability-panel">
          <div className="section-heading">
            <div>
              <h2>账号信息</h2>
              <p>由平台统一维护</p>
            </div>
          </div>
          <div className="detail-facts">
            <span>
              姓名
              <strong>{currentUser.name}</strong>
            </span>
            <span>
              登录邮箱
              <strong>{currentUser.email}</strong>
            </span>
            <span>
              账号状态
              <strong>{currentUser.platformAdmin ? '平台超级管理员' : '个人用户'}</strong>
            </span>
            <span>
              已加入组织
              <strong>{usePrototype().orgsOfUser.length} 个</strong>
            </span>
          </div>
          <p className="muted">忘记密码时，可以联系平台超级管理员在平台控制台生成重置链接。</p>
        </section>
      </div>
    </>
  );
}

function SessionsPage() {
  const notify = useNotify();
  const [items, setItems] = useState<api.SessionRow[] | null>(null);
  useEffect(() => {
    void api
      .sessions()
      .then(setItems)
      .catch((e: Error) => notify(e.message, true));
  }, [notify]);
  return (
    <>
      <PageTitle
        eyebrow="个人空间 / 账号"
        title="登录设备"
        description="查看当前账号的登录会话。发现陌生设备时可退出该会话，或一次性退出其他全部设备。"
      />
      <section className="surface">
        {items === null ? (
          <p className="muted info-line">正在加载登录会话…</p>
        ) : !items.length ? (
          <Empty title="没有可显示的会话" hint="当前会话可能刚刚过期，请重新登录。" />
        ) : (
          <div className="audit-list">
            {items.map((session) => (
              <div key={session.id}>
                <span className="audit-icon">
                  <Laptop size={16} />
                </span>
                <div>
                  <strong>
                    {session.userAgent || '未知设备'}{' '}
                    {session.current && <span className="brand-text">· 当前会话</span>}
                  </strong>
                  <p>
                    {session.ip || '未知地址'} · 最近活跃{' '}
                    {session.lastSeenAt ? displayDate(session.lastSeenAt) : '—'}
                  </p>
                </div>
                {!session.current && (
                  <button
                    type="button"
                    className="button"
                    onClick={() =>
                      void api
                        .revokeSession(session.id)
                        .then(() => setItems(null))
                        .then(() => api.sessions())
                        .then(setItems)
                        .catch((e: Error) => notify(e.message, true))
                    }
                  >
                    退出该会话
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
      <div className="notice">
        <DoorOpen size={16} /> 退出其他设备会立即失效，本机会话保持登录。
        <button
          type="button"
          className="text-button"
          onClick={() =>
            void api
              .revokeOtherSessions()
              .then(() => setItems(null))
              .then(() => api.sessions())
              .then(setItems)
              .catch((e: Error) => notify(e.message, true))
          }
        >
          退出其他全部设备
        </button>
      </div>
    </>
  );
}
