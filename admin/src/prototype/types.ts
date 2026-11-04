/** 原型阶段的数据模型：后端接入时按同一形状替换为接口返回。 */
export type OrgRole = 'owner' | 'manager' | 'member';
export type ReviewStatus = 'pending' | 'approved' | 'rejected';
export type OrgStatus = 'active' | 'suspended' | 'dissolved';
export type UserStatus = 'active' | 'disabled';

export type User = {
  id: string;
  name: string;
  email: string;
  status: UserStatus;
  platformAdmin: boolean;
  createdAt: string;
  lastLoginAt: string | null;
};

export type Org = {
  id: string;
  /** 对外可搜索的组织编号，创建后由平台分配。 */
  code: string;
  name: string;
  shortName: string;
  description: string;
  industry: string;
  ownerId: string;
  status: OrgStatus;
  createdAt: string;
  departments: string[];
};

export type Membership = {
  id: string;
  orgId: string;
  userId: string;
  role: OrgRole;
  department: string;
  employeeNo: string;
  joinedAt: string;
  status: 'active' | 'inactive';
};

/** 创建组织申请：由个人用户提交，平台超级管理员审核。 */
export type OrgApplication = {
  id: string;
  applicantId: string;
  name: string;
  code: string;
  industry: string;
  description: string;
  reason: string;
  status: ReviewStatus;
  submittedAt: string;
  reviewedAt?: string;
  reviewerId?: string;
  comment?: string;
};

/** 加入组织申请：由个人用户提交，由该组织创建者或组织管理员审核。 */
export type JoinRequest = {
  id: string;
  orgId: string;
  userId: string;
  message: string;
  status: ReviewStatus;
  submittedAt: string;
  reviewedAt?: string;
  reviewerId?: string;
};

export type Invitation = {
  id: string;
  orgId: string;
  email: string;
  role: OrgRole;
  invitedBy: string;
  createdAt: string;
  status: 'pending' | 'accepted' | 'expired';
};

export type MockCourse = {
  id: string;
  orgId: string;
  title: string;
  kind: 'learn' | 'train' | 'exam';
  status: 'draft' | 'published' | 'archived';
  summary: string;
  updatedAt: string;
};

export type MockTask = {
  id: string;
  orgId: string;
  title: string;
  start: string;
  due: string;
  status: 'draft' | 'published' | 'archived';
  memberCount: number;
  courseCount: number;
};

export type MockKnowledge = {
  id: string;
  orgId: string;
  name: string;
  category: string;
  size: number;
  status: 'ready' | 'pending' | 'failed';
};

export type AuditEntry = {
  id: string;
  orgId?: string;
  actorId: string;
  action: string;
  target: string;
  at: string;
};

export type PrototypeState = {
  users: User[];
  orgs: Org[];
  memberships: Membership[];
  applications: OrgApplication[];
  joinRequests: JoinRequest[];
  invitations: Invitation[];
  courses: MockCourse[];
  tasks: MockTask[];
  knowledge: MockKnowledge[];
  audit: AuditEntry[];
};
