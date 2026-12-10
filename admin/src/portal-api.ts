import type {
  Invitation,
  JoinRequest,
  Membership,
  Org,
  OrgApplication,
  OrgRole,
  OrgStatus,
  UserStatus,
} from './prototype/types';

/**
 * 个人空间、平台控制台与组织成员管理走这一层接口：
 *   GET /api/accounts/me            个人空间的数据源（组织、申请、邀请）
 *   /api/org-applications、/api/org-join-requests、/api/org-invitations
 *   /api/platform/*                 平台控制台
 *   /api/orgs/:orgId/*              组织端
 * 请求统一经过 `api.ts` 的 transport，所以 CSRF、会话过期与错误提示的行为和既有接口一致。
 */
export type Organization = Org & {
  role: OrgRole | null;
  memberId: string | null;
  department: string;
  joined: boolean;
};

export type AccountProfile = {
  user: { id: string; email: string; name: string; platformAdmin: boolean };
  csrf?: string;
  session?: { tenantId: string; memberId: string };
  organizations: Organization[];
  applications: (OrgApplication & { code: string | null; reviewedAt: string | null })[];
  joinRequests: (JoinRequest & { orgName: string; reviewedAt: string | null })[];
  invitations: (Invitation & { orgName: string; expiresAt: string })[];
  mustChangePassword: boolean;
};

export type PlatformOrganization = Org & {
  ownerAccountId: string | null;
  members: number;
  activeMembers: number;
  courses: number;
  lastSeenAt: string | null;
  voiceMinutes: number;
};

export type PlatformApplication = {
  id: string;
  applicantAccountId: string;
  applicantName: string | null;
  applicantEmail: string | null;
  name: string;
  industry: string;
  description: string;
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  code: string | null;
  submittedAt: string;
  reviewedAt: string | null;
  comment: string | null;
};

export type PlatformAccount = {
  id: string;
  email: string;
  status: UserStatus;
  platformAdmin: boolean;
  mustChangePassword: boolean;
  locked: boolean;
  orgs: number;
  createdAt: string;
  lastSeenAt: string | null;
};

export type PlatformAuditEntry = {
  id: string;
  action: string;
  target: string;
  scope: string;
  actorEmail: string | null;
  at: string;
};

export type OrgProfile = Org & { revision: number; role: OrgRole };

export type OrgMemberRow = Membership & {
  orgId: string;
  accountId: string;
  name: string;
  email: string | null;
  role: OrgRole;
  status: 'active' | 'inactive';
};

export type OrgInvitation = Invitation & { expiresAt: string | null };

export type OrgJoinRequest = JoinRequest & { accountId: string; accountEmail: string | null };

export type OrgRoleInfo = { role: OrgRole; label: string; members: number; permissions: string[] };

export type SearchOrganization = {
  id: string;
  name: string;
  code: string;
  shortName: string;
  industry: string;
};

// api.ts 是既有模块，这里按需动态取用，避免与它的模块初始化顺序耦合。
type Transport = {
  request: <T>(
    path: string,
    method?: string,
    body?: unknown,
    headers?: Record<string, string>,
    raw?: boolean,
  ) => Promise<T>;
  login: (email: string, password: string) => Promise<{ challenge?: string }>;
  loginTotp: (challenge: string, code: string) => Promise<unknown>;
  setSession: (user: unknown, csrf: string) => void;
  switchTenant: (tenantId: string) => Promise<void>;
  changePassword: (currentPassword: string, password: string) => Promise<void>;
};
let transport: Transport | null = null;
/** `app.tsx` 启动时把 api.ts 的实现交给这里，测试可注入替身。 */
export const connectPortal = (impl: Transport) => {
  transport = impl;
};
const call = <T>(path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) => {
  if (!transport) throw new Error('个人空间接口尚未连接');
  return transport.request<T>(path, method, body, headers);
};

const qs = (params: Record<string, string | number | undefined>) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params))
    if (value !== undefined && value !== '') search.set(key, String(value));
  const text = search.toString();
  return text ? `?${text}` : '';
};

// —— 登录与注册 ——
export const signIn = (email: string, password: string) =>
  transport!.login(email, password).then((result) => result.challenge ?? null);
export const signInTotp = (challenge: string, code: string) => transport!.loginTotp(challenge, code);
export async function registerAccount(input: { name: string; email: string; password: string }) {
  const result = await call<{ ok: boolean; csrf: string }>('/accounts/register', 'POST', input);
  transport!.setSession({}, result.csrf);
  return result;
}

// —— 个人空间 ——
export const accountMe = () => call<AccountProfile>('/accounts/me');
export const searchOrganizations = (query: string) =>
  call<{ items: SearchOrganization[] }>(`/organizations/search${qs({ query })}`);
export const submitOrgApplication = (input: {
  name: string;
  industry: string;
  description: string;
  reason: string;
}) => call<{ id: string; status: string }>('/org-applications', 'POST', input);
export const withdrawOrgApplication = (id: string) =>
  call(`/org-applications/${encodeURIComponent(id)}`, 'DELETE', {});
export const submitJoinRequest = (orgId: string, message: string) =>
  call<{ id: string }>('/org-join-requests', 'POST', { orgId, message });
export const joinRequestList = () =>
  call<{ items: (JoinRequest & { orgName: string })[] }>('/org-join-requests');
export const acceptInvitation = (token: string) =>
  call<{ ok: boolean; orgId: string }>(`/org-invitations/${encodeURIComponent(token)}/accept`, 'POST', {});
export const invitationInfo = (token: string) =>
  call<{ orgId: string; orgName: string; email: string; role: OrgRole }>(
    `/org-invitations/${encodeURIComponent(token)}`,
  );
export const openOrganization = (orgId: string) => transport!.switchTenant(orgId);
export const updatePassword = (currentPassword: string, password: string) =>
  transport!.changePassword(currentPassword, password);

// —— 组织端：资料、成员、邀请 ——
const org = (orgId: string) => `/orgs/${encodeURIComponent(orgId)}`;
export const orgProfile = (orgId: string) => call<OrgProfile>(`${org(orgId)}/profile`);
export const saveOrgProfile = (
  orgId: string,
  revision: number,
  input: { name: string; shortName: string; industry: string; description: string; departments: string[] },
) => call(`${org(orgId)}/profile`, 'PUT', input, { 'if-match': String(revision) });
export const orgMembers = (orgId: string, query: Record<string, string | undefined> = {}) =>
  call<{ items: OrgMemberRow[]; total: number }>(`${org(orgId)}/members${qs(query)}`);
export const saveOrgMember = (
  orgId: string,
  memberId: string,
  input: { role: OrgRole; department: string; status: 'active' | 'inactive' },
) => call(`${org(orgId)}/members/${encodeURIComponent(memberId)}`, 'PUT', input);
export const orgJoinRequests = (orgId: string, status = 'pending') =>
  call<{ items: OrgJoinRequest[] }>(`${org(orgId)}/join-requests${qs({ status })}`);
export const reviewJoinRequest = (orgId: string, requestId: string, approved: boolean) =>
  call(`${org(orgId)}/join-requests/${encodeURIComponent(requestId)}/review`, 'POST', { approved });
export const orgInvitations = (orgId: string) =>
  call<{ items: OrgInvitation[]; inviteUrl: string }>(`${org(orgId)}/invitations`);
export const createOrgInvitation = (orgId: string, email: string, role: OrgRole) =>
  call<{ id: string; link: string | null; expiresInDays: number }>(`${org(orgId)}/invitations`, 'POST', {
    email,
    role,
  });
export const revokeOrgInvitation = (orgId: string, invitationId: string) =>
  call(`${org(orgId)}/invitations/${encodeURIComponent(invitationId)}`, 'DELETE', {});
export const orgRoles = (orgId: string) => call<{ items: OrgRoleInfo[] }>(`${org(orgId)}/roles`);

// —— 组织端：知识、课程、题库、任务与概览 ——
// 与 `/api/tenants/:tenantId/*` 的区别只有权限判定（按 org_members）与不再要求 If-Match。
/** 与服务端 `mapKnowledge()` 同形：解析中/失败是派生出来的，页面不用再二次判断。 */
export type OrgKnowledgeRow = {
  id: string;
  tenantId: string;
  name: string;
  category: string;
  size: number;
  mime: string;
  status: 'ready' | 'pending' | 'archived';
  hasBlob: boolean;
  updatedAt: string;
  parseError?: string;
  parsing?: boolean;
  pageCount?: number;
  textLength?: number;
  audience?: { mode: 'enterprise' | 'members' | 'departments'; memberIds: string[]; departments: string[] };
};

export type OrgKnowledgeCategory = { name: string; files: number; ready: number };

export type OrgCourseRow = import('./domain').Course;

export type OrgQuestion = {
  id: string;
  courseId: string;
  type: 'single' | 'multiple' | 'boolean' | 'fill' | 'text';
  title: string;
  options: { id: string; text: string }[];
  answers: string[];
  explanation: string;
  points: number;
  active?: boolean;
};

export type OrgCourseCategory = { name: string; courses: number };
export type OrgMemberGroup = { id: string; name: string; memberIds: string[]; members: number };
export type OrgOverview = {
  courses: number;
  publishedCourses: number;
  knowledge: number;
  publishedTasks: number;
  assignments: number;
  completed: number;
  completionRate: number | null;
};

export const orgKnowledgeList = (orgId: string, query: Record<string, string | number | undefined> = {}) =>
  call<{ items: OrgKnowledgeRow[]; total: number; limit: number; offset: number }>(
    `${org(orgId)}/knowledge${qs(query)}`,
  );
export const orgKnowledgeCategories = (orgId: string) =>
  call<{ items: OrgKnowledgeCategory[] }>(`${org(orgId)}/knowledge-categories`);
export async function uploadOrgFile(orgId: string, file: File, category: string) {
  const form = new FormData();
  form.append('category', category);
  form.append('file', file);
  return call<OrgKnowledgeRow>(`${org(orgId)}/knowledge`, 'POST', form);
}
export const parseOrgFile = (orgId: string, id: string) =>
  call<OrgKnowledgeRow>(`${org(orgId)}/knowledge/${encodeURIComponent(id)}/parse`, 'POST', {});
export const renameOrgFile = (orgId: string, id: string, input: { name: string; category: string }) =>
  call<OrgKnowledgeRow>(`${org(orgId)}/knowledge/${encodeURIComponent(id)}`, 'PUT', input);
export const setOrgFileArchived = (orgId: string, id: string, archived: boolean) =>
  call(`${org(orgId)}/knowledge/${encodeURIComponent(id)}/${archived ? 'archive' : 'restore'}`, 'POST', {});
export const orgCourses = (orgId: string) =>
  call<{ items: import('./domain').Course[] }>(`${org(orgId)}/courses`);
export const orgCourse = (orgId: string, id: string) =>
  call<import('./domain').Course>(`${org(orgId)}/courses/${encodeURIComponent(id)}`);
export const saveOrgCourse = (
  orgId: string,
  course: import('./domain').Course & { publish?: boolean },
  create: boolean,
) =>
  call<import('./domain').Course>(
    `${org(orgId)}/courses${create ? '' : '/' + encodeURIComponent(course.id)}`,
    create ? 'POST' : 'PUT',
    course,
  );
export const importOrgStarterPack = (orgId: string) =>
  call<{ imported: boolean; courses: number; questions: number; knowledge: number }>(
    `${org(orgId)}/starter-pack`,
    'POST',
    {},
  );
export const setOrgCourseArchived = (orgId: string, id: string, archived: boolean) =>
  call(`${org(orgId)}/courses/${encodeURIComponent(id)}/${archived ? 'archive' : 'restore'}`, 'POST', {});
export const orgCourseCategories = (orgId: string) =>
  call<{ items: OrgCourseCategory[] }>(`${org(orgId)}/course-categories`);
export const orgQuestions = (orgId: string, query: { courseId?: string; limit?: number } = {}) =>
  call<{ items: OrgQuestion[]; total: number }>(`${org(orgId)}/questions${qs(query)}`);
export const saveOrgQuestion = (orgId: string, question: OrgQuestion, create: boolean) =>
  call<{ id: string }>(
    `${org(orgId)}/questions${create ? '' : '/' + encodeURIComponent(question.id)}`,
    create ? 'POST' : 'PUT',
    question,
  );
export const batchSaveOrgQuestions = (orgId: string, courseId: string, questions: OrgQuestion[]) =>
  call<{ saved: number; items: OrgQuestion[] }>(
    `${org(orgId)}/courses/${encodeURIComponent(courseId)}/questions/batch`,
    'POST',
    { questions },
  );
export const generateOrgQuestions = (
  orgId: string,
  courseId: string,
  input: {
    knowledgeIds: string[];
    singleCount: number;
    multipleCount: number;
    booleanCount: number;
    textCount: number;
    requirement?: string;
  },
) =>
  call<{ model: string; items: OrgQuestion[] }>(
    `${org(orgId)}/courses/${encodeURIComponent(courseId)}/questions/generate`,
    'POST',
    input,
  );
export const orgMemberGroups = (orgId: string) =>
  call<{ items: OrgMemberGroup[]; total: number }>(`${org(orgId)}/member-groups`);
export const orgTasks = (orgId: string) =>
  call<{ items: import('./api').TaskSummary[] }>(`${org(orgId)}/tasks`);
export const orgOverview = (orgId: string) => call<OrgOverview>(`${org(orgId)}/reports/overview`);

// —— 任务管理：分组只影响「选接收人」，保存时由服务端展开成逐人 memberIds ——
export type OrgTaskInput = {
  id?: string;
  title: string;
  description: string;
  start: string;
  due: string;
  sequential: boolean;
  courseIds: string[];
  memberIds: string[];
  groupIds: string[];
  publish: boolean;
};
export type OrgTaskReport = {
  task: { id: string; title: string; status: string; due: string; sequential: boolean };
  total: number;
  completed: number;
  limit: number;
  offset: number;
  items: {
    memberId: string;
    name: string;
    employeeNo: string;
    department: string;
    active: boolean;
    completed: boolean;
    completedAt: string | null;
    completedCourses: number;
    totalCourses: number;
    lastActivity: string | null;
    stages: {
      courseId: string;
      version: number;
      title: string;
      kind: 'learn' | 'train' | 'exam';
      completed: boolean;
      completedLessons: number;
      totalLessons: number;
      score: number | null;
      pendingReview: boolean;
    }[];
  }[];
};
export type OrgTaskTemplate = {
  id: string;
  name: string;
  title: string;
  description: string;
  windowDays: number;
  sequential: boolean;
  courseIds: string[];
  groupIds: string[];
};

export const saveOrgTask = (orgId: string, input: OrgTaskInput, create: boolean) =>
  call<import('./api').TaskSummary>(
    `${org(orgId)}/tasks${create ? '' : '/' + encodeURIComponent(input.id ?? '')}`,
    create ? 'POST' : 'PUT',
    input,
  );
export const setOrgTaskArchived = (orgId: string, id: string, archived: boolean) =>
  call(`${org(orgId)}/tasks/${encodeURIComponent(id)}/${archived ? 'archive' : 'restore'}`, 'POST', {});
export const duplicateOrgTask = (orgId: string, id: string, title?: string) =>
  call<import('./api').TaskSummary>(`${org(orgId)}/tasks/${encodeURIComponent(id)}/duplicate`, 'POST', {
    title,
  });
export const orgTaskReport = (orgId: string, id: string, offset = 0) =>
  call<OrgTaskReport>(`${org(orgId)}/tasks/${encodeURIComponent(id)}/report?limit=30&offset=${offset}`);
/** CSV 由服务端拼好并在路由处理器里直接发送，前端只负责触发下载。 */
export const orgTaskExportUrl = (orgId: string, id: string) =>
  `/api/orgs/${encodeURIComponent(orgId)}/tasks/${encodeURIComponent(id)}/export`;
export const orgTaskTemplates = (orgId: string) =>
  call<{ items: OrgTaskTemplate[] }>(`${org(orgId)}/task-templates`);
export const saveOrgTaskTemplate = (orgId: string, input: Omit<OrgTaskTemplate, 'id'>) =>
  call<{ id: string }>(`${org(orgId)}/task-templates`, 'POST', input);
export const deleteOrgTaskTemplate = (orgId: string, id: string) =>
  call(`${org(orgId)}/task-templates/${encodeURIComponent(id)}`, 'DELETE');
export const saveOrgMemberGroup = (
  orgId: string,
  input: { id?: string; name: string; memberIds: string[] },
  create: boolean,
) =>
  call<OrgMemberGroup>(
    `${org(orgId)}/member-groups${create ? '' : '/' + encodeURIComponent(input.id ?? '')}`,
    create ? 'POST' : 'PUT',
    { name: input.name, memberIds: input.memberIds },
  );
export const deleteOrgMemberGroup = (orgId: string, id: string) =>
  call(`${org(orgId)}/member-groups/${encodeURIComponent(id)}`, 'DELETE');

// —— 统一 AI 生成：所有产物共享幂等、审阅、确认、应用状态机 ——
export type GenerationKind = 'course_outline' | 'classroom' | 'task' | 'operation' | 'report';
export type GenerationRun = {
  id: string;
  kind: GenerationKind;
  courseId: string | null;
  state: string;
  revision: number;
  error?: string | null;
  input?: unknown;
  output?: unknown;
  checkpoint?: unknown;
};
export const orgGenerationRuns = (orgId: string, kind?: GenerationKind) =>
  call<{ items: GenerationRun[] }>(`${org(orgId)}/generation/runs${qs({ kind })}`);
export const orgGenerationRun = (orgId: string, id: string) =>
  call<GenerationRun & { events: { id: number; state: string; detail: string; created_at: string }[] }>(
    `${org(orgId)}/generation/runs/${encodeURIComponent(id)}`,
  );
export const createOrgGenerationRun = (
  orgId: string,
  input: {
    kind: GenerationKind;
    courseId?: string;
    requirement?: string;
    knowledgeIds?: string[];
    language?: 'zh-CN' | 'en-US';
    taskDraft?: Record<string, unknown>;
    reportInput?: Record<string, unknown>;
  },
  idempotencyKey: string,
) =>
  call<GenerationRun>(`${org(orgId)}/generation/runs`, 'POST', input, { 'idempotency-key': idempotencyKey });
export const reviewOrgGenerationRun = (orgId: string, id: string, revision: number, output: unknown) =>
  call<GenerationRun>(`${org(orgId)}/generation/runs/${encodeURIComponent(id)}/review`, 'PUT', {
    revision,
    output,
  });
export const commandOrgGenerationRun = (
  orgId: string,
  id: string,
  commandId: string,
  revision: number,
  action: 'confirm' | 'retry' | 'cancel' | 'apply',
) =>
  call<GenerationRun>(`${org(orgId)}/generation/runs/${encodeURIComponent(id)}/commands`, 'POST', {
    commandId,
    revision,
    action,
  });

// —— 运营管理：home-layout 是整份文档，按 revision 做乐观锁 ——
export type HomeBanner = { id: string; title: string; sub: string; image: string; href: string };
export type HomeSection = {
  id: string;
  title: string;
  kind: 'learn' | 'train' | 'exam';
  courseIds: string[];
};
export type HomeLayout = {
  banners: HomeBanner[];
  sections: HomeSection[];
  recommendations: string[];
  revision: number;
  configured: boolean;
};
export type OrgNotice = {
  id: string;
  title: string;
  body: string;
  status: 'draft' | 'published' | 'archived';
  publishedAt: string | null;
  createdAt: string;
};
export type CourseReportRow = {
  courseId: string;
  title: string;
  kind: 'learn' | 'train' | 'exam';
  status: string;
  version: number;
  assigned: number;
  started: number;
  completed: number;
  averageProgress: number | null;
  averageScore: number | null;
  sceneScore: string | null;
};
export type CourseReportDetail = {
  course: { id: string; title: string; kind: string; status: string; version: number };
  assigned: number;
  completed: number;
  completionRate: number | null;
  items: {
    memberId: string;
    name: string;
    employeeNo: string;
    department: string;
    active: boolean;
    inWindow: boolean;
    completed: boolean;
    completedLessons: number;
    totalLessons: number;
    score: number | null;
  }[];
};
export type MemberReportRow = {
  memberId: string;
  name: string;
  employeeNo: string;
  department: string;
  active: boolean;
  assigned: number;
  completed: number;
  completionRate: number | null;
  lessons: number;
  averageExamScore: number | null;
};

export const orgHomeLayout = (orgId: string) => call<HomeLayout>(`${org(orgId)}/home-layout`);
export const saveOrgHomeLayout = (
  orgId: string,
  revision: number,
  input: { banners: HomeBanner[]; sections: HomeSection[]; recommendations: string[] },
) => call<HomeLayout>(`${org(orgId)}/home-layout`, 'PATCH', input, { 'if-match': String(revision) });
export const orgNotices = (orgId: string) => call<{ items: OrgNotice[] }>(`${org(orgId)}/notices`);
export const saveOrgNotice = (
  orgId: string,
  input: { id?: string; title: string; body: string; status: 'draft' | 'published' },
  create: boolean,
) =>
  call<OrgNotice>(
    `${org(orgId)}/notices${create ? '' : '/' + encodeURIComponent(input.id ?? '')}`,
    create ? 'POST' : 'PUT',
    { title: input.title, body: input.body, status: input.status },
  );
export const deleteOrgNotice = (orgId: string, id: string) =>
  call(`${org(orgId)}/notices/${encodeURIComponent(id)}`, 'DELETE');
export const orgCourseReport = (orgId: string, query: { limit?: number; offset?: number } = {}) =>
  call<{
    total: number;
    assigned: number;
    completed: number;
    completionRate: number | null;
    items: CourseReportRow[];
  }>(`${org(orgId)}/reports/courses${qs(query)}`);
export const orgCourseReportDetail = (orgId: string, courseId: string) =>
  call<CourseReportDetail>(`${org(orgId)}/reports/courses/${encodeURIComponent(courseId)}`);
export const orgCourseReportExportUrl = (orgId: string, courseId: string) =>
  `/api/orgs/${encodeURIComponent(orgId)}/reports/courses/${encodeURIComponent(courseId)}?format=csv`;
export const orgMemberReport = (orgId: string, limit = 100) =>
  call<{ items: MemberReportRow[] }>(`${org(orgId)}/reports/members${qs({ limit })}`);

// —— 平台控制台 ——
export const platformOrganizations = () => call<{ items: PlatformOrganization[] }>('/platform/organizations');
export const savePlatformOrganization = (
  id: string,
  input: { name: string; shortName: string; industry: string; description: string },
) => call(`/platform/organizations/${encodeURIComponent(id)}`, 'PUT', input);
export const setOrganizationStatus = (id: string, suspended: boolean) =>
  call(`/platform/organizations/${encodeURIComponent(id)}/suspend`, 'POST', { suspended });
export const platformApplications = (status?: string) =>
  call<{ items: PlatformApplication[] }>(`/platform/org-applications${qs({ status })}`);
export const reviewPlatformApplication = (id: string, approved: boolean, comment = '') =>
  call<{ ok: boolean; status: string; orgId?: string; code?: string }>(
    `/platform/org-applications/${encodeURIComponent(id)}/review`,
    'POST',
    { approved, comment },
  );
export const platformAccounts = (query = '') =>
  call<{ items: PlatformAccount[]; total: number }>(`/platform/accounts${qs({ query })}`);
export const resetAccountPassword = (id: string) =>
  call<{ link: string; expiresInMinutes: number }>(
    `/platform/accounts/${encodeURIComponent(id)}/reset-password`,
    'POST',
    {},
  );
export const setAccountStatus = (id: string, status: UserStatus) =>
  call(`/platform/accounts/${encodeURIComponent(id)}/status`, 'POST', { status });
export const platformAudit = () => call<{ items: PlatformAuditEntry[] }>('/platform/audit?limit=200');
export const platformUsage = () =>
  call<{
    items: {
      tenantId: string;
      tenantName: string;
      category: string;
      provider: string;
      calls: number;
      audioMinutes: number;
      characters: number;
    }[];
  }>('/platform/usage');
export const createOrganization = (input: {
  name: string;
  shortName: string;
  description: string;
  departments: string[];
}) => call<{ id: string }>('/platform/tenants', 'POST', input);

export type { OrgRole, OrgStatus };
