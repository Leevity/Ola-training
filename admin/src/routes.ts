import { useEffect, useState } from 'react';

/**
 * 一级路由约定：
 *   /register                      注册个人账号
 *   /account/*                     个人空间（所有登录用户）
 *   /platform/*                    平台管理（平台超级管理员）
 *   /org/:organizationId/*         组织管理端（组织创建者 / 组织管理员），二级路径用 `一级/二级`
 *   #overview、#courses…           旧版工作区，迁移期间继续可用
 */
export type AccountPage =
  | 'overview'
  | 'organizations'
  | 'organizations/search'
  | 'organizations/apply'
  | 'applications'
  | 'invitations'
  | 'security'
  | 'sessions';

export type PlatformPage =
  'dashboard' | 'users' | 'organization-applications' | 'organizations' | 'audit' | 'usage' | 'settings';

export type OrgPage =
  | 'overview'
  | 'knowledge/files'
  | 'knowledge/categories'
  | 'knowledge/applications'
  | 'courses/list'
  | 'courses/categories'
  | 'courses/questions'
  | 'courses/classroom'
  | 'courses/training-modes'
  | 'tasks/list'
  | 'tasks/new'
  | 'tasks/progress'
  | 'operations/banners'
  | 'operations/sections'
  | 'operations/notices'
  | 'operations/reports'
  | 'settings/profile'
  | 'settings/members'
  | 'settings/join-requests'
  | 'settings/ai'
  | 'settings/security'
  | 'settings/audit';

export type OrgSection = 'overview' | 'knowledge' | 'courses' | 'tasks' | 'operations' | 'settings';

export type Route =
  | { kind: 'login' }
  | { kind: 'register' }
  | { kind: 'legacy'; page: string }
  | { kind: 'account'; page: AccountPage }
  | { kind: 'platform'; page: PlatformPage; param?: string }
  | { kind: 'org'; orgId: string; page: OrgPage; section: OrgSection };

export const ACCOUNT_PAGES: AccountPage[] = [
  'overview',
  'organizations',
  'organizations/search',
  'organizations/apply',
  'applications',
  'invitations',
  'security',
  'sessions',
];

export const PLATFORM_PAGES: PlatformPage[] = [
  'dashboard',
  'users',
  'organization-applications',
  'organizations',
  'audit',
  'usage',
  'settings',
];

export const ORG_PAGES: OrgPage[] = [
  'overview',
  'knowledge/files',
  'knowledge/categories',
  'knowledge/applications',
  'courses/list',
  'courses/categories',
  'courses/questions',
  'courses/classroom',
  'courses/training-modes',
  'tasks/list',
  'tasks/new',
  'tasks/progress',
  'operations/banners',
  'operations/sections',
  'operations/notices',
  'operations/reports',
  'settings/profile',
  'settings/members',
  'settings/join-requests',
  'settings/ai',
  'settings/security',
  'settings/audit',
];

export const ORG_HOME: OrgPage = 'overview';

/** 一级分组：侧栏据此显示 5 个折叠组，页面文件也按它拆分。 */
export const orgSectionOf = (page: OrgPage): OrgSection =>
  page === 'overview' ? 'overview' : (page.split('/')[0] as OrgSection);

/**
 * 旧版平铺 URL 到新两段路径的映射。书签、外部链接和早期测试都还指向旧路径，
 * 解析时直接落到新页面（不是先渲染再跳转），避免多一次空页面。
 */
const LEGACY_ORG_PAGES: Record<string, OrgPage> = {
  dashboard: 'overview',
  courses: 'courses/list',
  tasks: 'tasks/list',
  knowledge: 'knowledge/files',
  members: 'settings/members',
  roles: 'settings/members',
  reports: 'operations/reports',
  settings: 'settings/profile',
  'join-requests': 'settings/join-requests',
};

export const registerHref = '#/register';
export const loginHref = '#/login';
export const accountHref = (page: AccountPage = 'overview') => `#/account/${page}`;
export const platformHref = (page: PlatformPage = 'dashboard', param?: string) =>
  `#/platform/${page}${param ? `/${encodeURIComponent(param)}` : ''}`;
export const orgHref = (orgId: string, page: OrgPage = ORG_HOME) =>
  `#/org/${encodeURIComponent(orgId)}/${page}`;

/** `/org/:orgId/<一级>/<二级>`；旧路径与未知路径都落回对应一级的第一页。 */
function parseOrgPage(segments: string[]): OrgPage {
  const [first, second] = segments;
  if (!first) return ORG_HOME;
  const joined = second ? `${first}/${second}` : undefined;
  if (joined && (ORG_PAGES as string[]).includes(joined)) return joined as OrgPage;
  if (!second && LEGACY_ORG_PAGES[first]) return LEGACY_ORG_PAGES[first];
  const fallback = ORG_PAGES.find((page) => page.startsWith(`${first}/`));
  return fallback ?? ORG_HOME;
}

export function parseRoute(hash: string): Route {
  const raw = hash.replace(/^#/, '');
  if (!raw) return { kind: 'account', page: 'overview' };
  if (!raw.startsWith('/')) return { kind: 'legacy', page: raw };
  const [pathname] = raw.split('?');
  const segments = pathname.split('/').filter(Boolean).map(decodeURIComponent);
  if (segments[0] === 'register') return { kind: 'register' };
  if (segments[0] === 'login') return { kind: 'login' };
  if (segments[0] === 'account') {
    const tail = segments.slice(1).join('/') || 'overview';
    return {
      kind: 'account',
      page: (ACCOUNT_PAGES as string[]).includes(tail) ? (tail as AccountPage) : 'overview',
    };
  }
  if (segments[0] === 'platform') {
    const page = segments[1] || 'dashboard';
    return {
      kind: 'platform',
      page: (PLATFORM_PAGES as string[]).includes(page) ? (page as PlatformPage) : 'dashboard',
      param: segments[2],
    };
  }
  if (segments[0] === 'org' && segments[1]) {
    const page = parseOrgPage(segments.slice(2));
    return { kind: 'org', orgId: segments[1], page, section: orgSectionOf(page) };
  }
  return { kind: 'legacy', page: 'overview' };
}

export function useHashRoute(): Route {
  const [hash, setHash] = useState(() => (typeof location === 'undefined' ? '' : location.hash));
  useEffect(() => {
    const sync = () => setHash(location.hash);
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, []);
  return parseRoute(hash);
}

/** 统一跳转：原型阶段只改 hash，后续接入真实路由时集中替换这里。 */
export const go = (href: string) => {
  location.hash = href.replace(/^#/, '');
};
