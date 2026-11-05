/**
 * 「这个账号现在能进哪个组织」在三端只有这一个判定口径。
 *
 * 服务端 `/api/auth/me` 的组织列表已经改成与 `switch-tenant`、`requireTenant` 同一份成员关系，
 * 因此列表为空只有两种情况：账号还没入组（个人账号，`tenantId` 为空），或所属组织已停用/解散
 * （会话还停在旧租户上，`tenantId` 有值但列表里没有它）。两者的下一步动作完全不同，
 * 文案不能共用，也不能各端再写一遍——早先学员端与 H5 都是直接渲染一个空 `<select>`，
 * 用户看到的是「企业名不见了」而不是「你还不能进入学习空间」。
 */
export const ORG_ACCESS_COPY = {
  personal: {
    title: '尚未加入任何组织',
    hint: '你的账号还没有通过加入申请或接受成员邀请。通过后回到这里就能开始学习；也可以请企业管理员直接为你开通成员。',
    action: '退出登录',
  },
  unavailable: {
    title: '当前组织暂不可用',
    hint: '组织可能已被停用或解散，学习数据暂时无法加载。请联系企业管理员或平台管理员恢复后重试。',
    action: '退出登录',
  },
} as const;

export type OrgAccessCopy = { title: string; hint: string; action: string };

/** 列表为空时该说哪一种：入过组但组织不可用，还是根本没有入组。 */
export function orgAccessCopy(user: { tenantId?: string }): OrgAccessCopy {
  return user.tenantId ? ORG_ACCESS_COPY.unavailable : ORG_ACCESS_COPY.personal;
}

/**
 * 三端共用的进入条件：有可用组织才去拉学习数据，否则直接呈现空态而不是报错。
 * 参数按「可能没有」处理：`/auth/me` 返回缺字段（旧后端、灰度中的实例）时应当落进空态，
 * 而不是在渲染里抛 `Cannot read properties of undefined`，把「你还没有组织」写成一次崩溃。
 */
export const canEnterWorkspace = (tenants: unknown[] | undefined | null) =>
  Array.isArray(tenants) && tenants.length > 0;
