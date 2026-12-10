import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  BadgeCheck,
  Bell,
  Bot,
  ClipboardList,
  FileStack,
  FolderOpen,
  Image,
  LayoutDashboard,
  Layers,
  ListChecks,
  MonitorPlay,
  NotebookText,
  PlusSquare,
  ShieldCheck,
  SlidersHorizontal,
  Tag,
  Users,
  UserPlus,
} from 'lucide-react';
import * as api from '../../api';
import * as portal from '../../portal-api';
import type { OrgProfile } from '../../portal-api';
import { accountHref, go, orgHref, type OrgPage } from '../../routes';
import { roleLabels, usePrototype } from '../store';
import { DeniedPage, PrototypeShell, type NavItem } from '../shell';
import type { OrgRole } from '../types';
import { OrgDashboard } from './org/overview';
import { OrgKnowledge } from './org/knowledge';
import { OrgCourses } from './org/courses';
import { OrgTasks } from './org/tasks';
import { OrgOperations } from './org/operations';
import { OrgSettings } from './org/settings';

export const orgTitles: Record<OrgPage, string> = {
  overview: '组织概览',
  'knowledge/files': '知识库',
  'knowledge/categories': '知识分类',
  'knowledge/applications': '知识应用',
  'courses/list': '课程库',
  'courses/categories': '课程分类',
  'courses/questions': '题库',
  'courses/classroom': 'AI 课堂',
  'courses/training-modes': '训练方式',
  'tasks/list': '任务列表',
  'tasks/new': '新建任务',
  'tasks/progress': '进度监控',
  'operations/banners': '首页轮播',
  'operations/sections': '专区与推荐位',
  'operations/notices': '站内公告',
  'operations/reports': '数据报表',
  'settings/profile': '组织资料与部门',
  'settings/members': '成员与角色',
  'settings/join-requests': '加入申请与邀请',
  'settings/ai': '模型与语音',
  'settings/security': '安全策略',
  'settings/audit': '审计日志',
};

/** 每个二级页要求的最低角色：基础用户没有管理端；组织资料/安全策略仅创建者可见。 */
const levels: Record<OrgPage, OrgRole> = {
  overview: 'manager',
  'knowledge/files': 'manager',
  'knowledge/categories': 'manager',
  'knowledge/applications': 'manager',
  'courses/list': 'manager',
  'courses/categories': 'manager',
  'courses/questions': 'manager',
  'courses/classroom': 'manager',
  'courses/training-modes': 'manager',
  'tasks/list': 'manager',
  'tasks/new': 'manager',
  'tasks/progress': 'manager',
  'operations/banners': 'manager',
  'operations/sections': 'manager',
  'operations/notices': 'manager',
  'operations/reports': 'manager',
  'settings/profile': 'owner',
  'settings/members': 'manager',
  'settings/join-requests': 'manager',
  'settings/ai': 'owner',
  'settings/security': 'owner',
  'settings/audit': 'manager',
};

const rank: Record<OrgRole, number> = { member: 1, manager: 2, owner: 3 };

/** 五组一级导航：侧栏按 `group` 渲染折叠组，组内第二项起用同一个 `group`。 */
export const orgNav: { page: OrgPage; title: string; icon: NavItem['icon']; group: string }[] = [
  { page: 'overview', title: '组织概览', icon: LayoutDashboard, group: '概览' },
  { page: 'knowledge/files', title: '知识库', icon: FolderOpen, group: '知识管理' },
  { page: 'knowledge/categories', title: '知识分类', icon: FileStack, group: '知识管理' },
  { page: 'knowledge/applications', title: '知识应用', icon: Layers, group: '知识管理' },
  { page: 'courses/list', title: '课程库', icon: NotebookText, group: '课程管理' },
  { page: 'courses/categories', title: '课程分类', icon: Tag, group: '课程管理' },
  { page: 'courses/questions', title: '题库', icon: ClipboardList, group: '课程管理' },
  { page: 'courses/classroom', title: 'AI 课堂', icon: MonitorPlay, group: '课程管理' },
  { page: 'courses/training-modes', title: '训练方式', icon: SlidersHorizontal, group: '课程管理' },
  { page: 'tasks/list', title: '任务列表', icon: ListChecks, group: '任务管理' },
  { page: 'tasks/new', title: '新建任务', icon: PlusSquare, group: '任务管理' },
  { page: 'tasks/progress', title: '进度监控', icon: Activity, group: '任务管理' },
  { page: 'operations/banners', title: '首页轮播', icon: Image, group: '运营管理' },
  { page: 'operations/sections', title: '专区与推荐位', icon: Layers, group: '运营管理' },
  { page: 'operations/notices', title: '站内公告', icon: Bell, group: '运营管理' },
  { page: 'operations/reports', title: '数据报表', icon: Activity, group: '运营管理' },
  { page: 'settings/profile', title: '组织资料', icon: BadgeCheck, group: '系统设置' },
  { page: 'settings/members', title: '成员与角色', icon: Users, group: '系统设置' },
  { page: 'settings/join-requests', title: '加入申请与邀请', icon: UserPlus, group: '系统设置' },
  { page: 'settings/ai', title: '模型与语音', icon: Bot, group: '系统设置' },
  { page: 'settings/security', title: '安全策略', icon: ShieldCheck, group: '系统设置' },
  { page: 'settings/audit', title: '审计日志', icon: ClipboardList, group: '系统设置' },
];

function navFor(orgId: string, role: OrgRole, pendingJoins: number): NavItem[] {
  return orgNav
    .filter((item) => rank[role] >= rank[levels[item.page]])
    .map(({ page, title, icon, group }) => ({
      id: page,
      title,
      icon,
      group,
      href: orgHref(orgId, page),
      count: page === 'settings/join-requests' ? pendingJoins : undefined,
    }));
}

export function OrgArea({ orgId, page }: { orgId: string; page: OrgPage }) {
  const ctx = usePrototype();
  const [profile, setProfile] = useState<OrgProfile | null>(null);
  const [error, setError] = useState<{ status: number; message: string } | null>(null);
  const [pendingJoins, setPendingJoins] = useState(0);

  const load = useCallback(async () => {
    setError(null);
    try {
      const value = await portal.orgProfile(orgId);
      if (value.id !== orgId) throw new Error('组织信息不一致，请重新进入');
      api.setActiveTenant(value.id, value.revision);
      setProfile(value);
      const requests = await portal.orgJoinRequests(orgId);
      setPendingJoins(requests.items.length);
    } catch (e) {
      const status = e instanceof api.ApiError ? e.status : 0;
      setError({ status, message: e instanceof Error ? e.message : '加载组织失败' });
    }
  }, [orgId]);

  useEffect(() => {
    void load();
  }, [load]);

  const membership = ctx.me.organizations.find((o) => o.id === orgId);
  /** 平台超级管理员进入任一组织时拥有组织创建者权限。 */
  const role: OrgRole | null = profile?.role ?? (ctx.isPlatformAdmin ? 'owner' : null);

  if (error)
    return (
      <PrototypeShell
        area="组织管理端"
        areaHref={accountHref('organizations')}
        nav={[]}
        active={page}
        title={error.status === 404 ? '组织不存在' : '无管理权限'}
      >
        <DeniedPage
          title={
            error.status === 403
              ? '你不在该组织中'
              : error.status === 404
                ? '组织不存在或已被解散'
                : '组织暂时无法打开'
          }
          hint={
            error.status === 403
              ? `${error.message}。组织管理端只对组织创建者、组织管理员与平台超级管理员开放。`
              : error.message
          }
          action={error.status === 403 ? '搜索组织并申请加入' : '返回个人空间'}
          onAction={() =>
            go(error.status === 403 ? accountHref('organizations/search') : accountHref('organizations'))
          }
        />
      </PrototypeShell>
    );

  if (!profile || !role)
    return (
      <div className="session-loading">
        <strong>正在加载组织…</strong>
      </div>
    );

  const nav = navFor(profile.id, role, pendingJoins);
  const allowed = nav.some((item) => item.id === page);
  const readOnly = profile.status !== 'active';
  const canManage = role !== 'member' && !readOnly;
  const section = page.split('/')[0];

  return (
    <PrototypeShell
      area={`${profile.shortName} · 组织管理端`}
      areaHref={orgHref(profile.id, 'overview')}
      nav={nav}
      active={page}
      title={orgTitles[page]}
      identityHint={
        ctx.isPlatformAdmin
          ? membership?.role === 'owner'
            ? '组织创建者 · 平台超管'
            : '平台超级管理员 · 以组织创建者权限进入'
          : roleLabels[role]
      }
    >
      {!allowed && (
        <DeniedPage
          title="当前角色无法访问"
          hint={
            role === 'member'
              ? '基础用户没有组织管理端权限，只能在学员端查看自己的课程与任务。'
              : `“${orgTitles[page]}”仅对组织创建者开放。`
          }
          action="返回组织概览"
          onAction={() => go(orgHref(profile.id, 'overview'))}
        />
      )}
      {allowed && page === 'overview' && (
        <OrgDashboard org={profile} role={role} pendingJoins={pendingJoins} />
      )}
      {allowed && section === 'knowledge' && (
        <OrgKnowledge
          orgId={profile.id}
          readOnly={!canManage}
          view={page.slice('knowledge/'.length) as 'files' | 'categories' | 'applications'}
        />
      )}
      {allowed && section === 'courses' && (
        <OrgCourses
          org={profile}
          orgId={profile.id}
          readOnly={!canManage}
          canManage={canManage}
          isOwner={role === 'owner'}
          view={
            page.slice('courses/'.length) as
              'list' | 'categories' | 'questions' | 'classroom' | 'training-modes'
          }
        />
      )}
      {allowed && section === 'tasks' && (
        <OrgTasks
          orgId={profile.id}
          readOnly={readOnly}
          view={page.slice('tasks/'.length) as 'list' | 'new' | 'progress'}
        />
      )}
      {allowed && section === 'operations' && (
        <OrgOperations
          orgId={profile.id}
          canReview={canManage}
          view={page.slice('operations/'.length) as 'banners' | 'sections' | 'notices' | 'reports'}
        />
      )}
      {allowed && section === 'settings' && (
        <OrgSettings
          org={profile}
          role={role}
          readOnly={readOnly}
          view={
            page.slice('settings/'.length) as
              'profile' | 'members' | 'join-requests' | 'ai' | 'security' | 'audit'
          }
          onChanged={load}
        />
      )}
      {allowed && readOnly && (
        <div role="alert" className="error-message" style={{ marginTop: 16 }}>
          该组织当前状态为{profile.status === 'suspended' ? '已停用' : '已解散'}，内容维护与成员管理仅供查看。
        </div>
      )}
    </PrototypeShell>
  );
}
