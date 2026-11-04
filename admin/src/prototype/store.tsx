import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import * as portal from '../portal-api';
import type { AccountProfile, Organization, OrgRole } from '../portal-api';
import type { User } from './types';

/**
 * 账号上下文：个人空间、平台控制台与组织管理端共用一份「我是谁、我在哪些组织里」的数据。
 * 数据来自 `GET /api/accounts/me`；写操作完成后由调用方触发 `ola:account-changed`，外壳统一重新拉取。
 */
export type PortalApi = {
  me: AccountProfile;
  currentUser: User;
  currentOrgId: string | null;
  currentOrg: Organization | null;
  currentRole: OrgRole | null;
  isPlatformAdmin: boolean;
  orgsOfUser: Organization[];
  /** 重新拉取个人空间数据（接受邀请、平台审核通过后调用）。 */
  refresh: () => Promise<void>;
  selectOrg: (orgId: string | null) => void;
  /** 进入组织：把会话切到该组织，再跳转到组织管理端。 */
  enterOrg: (orgId: string) => Promise<void>;
};

const PortalContext = createContext<PortalApi | null>(null);

const toUser = (me: AccountProfile): User => ({
  id: me.user.id,
  name: me.user.name,
  email: me.user.email,
  status: 'active',
  platformAdmin: me.user.platformAdmin,
  createdAt: '',
  lastLoginAt: null,
});

export function PrototypeProvider({
  children,
  me: initial,
  refresh,
}: {
  children: ReactNode;
  me: AccountProfile;
  refresh: () => Promise<void>;
}) {
  const [data, setData] = useState<AccountProfile>(initial);
  const [currentOrgId, setCurrentOrgId] = useState<string | null>(null);
  // 平台审核通过或接受邀请后父组件会重新取到数据，这里跟随更新。
  useEffect(() => setData(initial), [initial]);

  const api = useMemo<PortalApi>(() => {
    const currentUser = toUser(data);
    const currentOrg = data.organizations.find((o) => o.id === currentOrgId) ?? null;
    return {
      me: data,
      currentUser,
      currentOrgId,
      currentOrg,
      currentRole: currentOrg?.role ?? null,
      isPlatformAdmin: currentUser.platformAdmin,
      orgsOfUser: data.organizations.filter((o) => o.joined),
      refresh: async () => {
        await refresh();
        setData(await portal.accountMe());
      },
      selectOrg: setCurrentOrgId,
      enterOrg: async (orgId: string) => {
        await portal.openOrganization(orgId);
        setCurrentOrgId(orgId);
      },
    };
  }, [data, currentOrgId, refresh]);

  return <PortalContext.Provider value={api}>{children}</PortalContext.Provider>;
}

export function usePrototype() {
  const value = useContext(PortalContext);
  if (!value) throw new Error('usePrototype 必须在 PrototypeProvider 内使用');
  return value;
}

export const roleLabels: Record<OrgRole, string> = {
  owner: '组织创建者',
  manager: '组织管理员',
  member: '基础用户',
};

export const statusLabels = {
  active: '正常',
  suspended: '已停用',
  dissolved: '已解散',
  disabled: '已停用',
  pending: '待审核',
  approved: '已通过',
  rejected: '已拒绝',
  inactive: '已移出',
} as const;
