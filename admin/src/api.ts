import { randomId } from '../../shared/random-id.ts';
import type { Database, Tenant } from './domain';
export type Identity = {
  id: string;
  email: string;
  name: string;
  role: string;
  tenantId: string;
  memberId: string;
  department: string;
  platformAdmin: boolean;
};
export type Snapshot = { db: Database; revision: number; error?: string };
import { AdminTransport } from './transport.ts';
export { ApiError } from './transport.ts';
let revision = import.meta.hot?.data.revision || 0;
let tenantId = import.meta.hot?.data.tenantId || '';
// 热更新时保留登录态：新建的 transport 直接继承上一次的 CSRF 与身份上下文。
const previous = import.meta.hot?.data as
  { csrf?: string; context?: string; revision?: number; tenantId?: string } | undefined;
const transport = new AdminTransport(
  { onExpired: () => window.dispatchEvent(new Event('ola:session-expired')) },
  { csrf: previous?.csrf || '', context: previous?.context || '' },
);
revision = previous?.revision || 0;
tenantId = previous?.tenantId || '';
import.meta.hot?.dispose((data) => {
  data.csrf = transport.csrf;
  data.context = transport.context;
  data.revision = revision;
  data.tenantId = tenantId;
});
const request = <T>(
  path: string,
  method = 'GET',
  body?: unknown,
  headers: Record<string, string> = {},
  raw = false,
) => transport.request<T>(path, method, body, headers, raw);
/** 个人空间与平台/组织端接口（`portal-api.ts`）复用同一套传输层。 */
export { transport as adminTransport, request as requestRaw };
export type LoginResult = {
  ok: boolean;
  csrf?: string;
  mustChangePassword?: boolean;
  mfaRequired?: boolean;
  challenge?: string;
};
export async function login(email: string, password: string) {
  const result = await request<LoginResult>('/auth/login', 'POST', { email, password });
  if (result.mfaRequired && result.challenge) return result;
  transport.clear();
  transport.csrf = result.csrf || '';
  return result;
}
/** 两步登录第二步：验证码或恢复码通过后才建会话。 */
export async function loginTotp(challenge: string, code: string) {
  const result = await request<{ ok: boolean; csrf: string; mustChangePassword?: boolean }>(
    '/auth/login/totp',
    'POST',
    { challenge, code },
  );
  transport.clear();
  transport.csrf = result.csrf;
  return result;
}
export const forgotPassword = (email: string) =>
  request<{ ok: boolean }>('/auth/forgot-password', 'POST', { email });
export const resetPassword = (token: string, password: string) =>
  request<{ ok: boolean }>('/auth/reset-password', 'POST', { token, password });
export const inviteInfo = (token: string) =>
  request<{ tenantName: string; memberName: string; email: string }>(
    `/auth/invites/${encodeURIComponent(token)}`,
  );
export async function acceptInvite(token: string, password: string) {
  const result = await request<{ ok: boolean; csrf: string }>(
    `/auth/invites/${encodeURIComponent(token)}/accept`,
    'POST',
    { password },
  );
  transport.clear();
  transport.csrf = result.csrf;
  return result;
}
/** 组织邀请（按邮箱）：落地页展示组织与角色，加入动作在登录态下完成。 */
export const invitationInfo = (token: string) =>
  request<{ orgId: string; orgName: string; email: string; role: string }>(
    `/org-invitations/${encodeURIComponent(token)}`,
  );
export const acceptInvitation = (token: string) =>
  request<{ ok: boolean; orgId: string }>(`/org-invitations/${encodeURIComponent(token)}/accept`, 'POST', {});
export async function changePassword(currentPassword: string, password: string) {
  await request('/auth/password', 'POST', { currentPassword, password });
  transport.clear();
}
export type SessionRow = {
  id: string;
  tenantId: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  ip: string | null;
  userAgent: string | null;
  current: boolean;
};
export const sessions = () => request<SessionRow[]>('/auth/sessions');
export const revokeSession = (id: string) =>
  request(`/auth/sessions/${encodeURIComponent(id)}`, 'DELETE', {});
export const revokeOtherSessions = () => request('/auth/sessions/revoke-others', 'POST', {});
export type TotpStatus = { enabled: boolean; confirmedAt: string | null; recoveryCodesLeft: number };
export const totpStatus = () => request<TotpStatus>('/auth/totp');
export const enrollTotp = () => request<{ secret: string; otpauth: string }>('/auth/totp/enroll', 'POST', {});
export const confirmTotp = (code: string) =>
  request<{ recoveryCodes: string[] }>('/auth/totp/confirm', 'POST', { code });
export const disableTotp = (password: string) => request('/auth/totp/disable', 'POST', { password });
export type SecuritySettings = { requireMfa: boolean; mfaGraceDays: number };
export const securitySettings = () => request<SecuritySettings>(`${base()}/security`);
export const saveSecuritySettings = (input: SecuritySettings) =>
  request<{ ok: boolean }>(`${base()}/security`, 'PUT', input);
export type SsoConfig = {
  configured: boolean;
  issuer: string;
  clientId: string;
  allowedDomains: string[];
  enabled: boolean;
  hasSecret: boolean;
};
export const ssoConfig = () => request<SsoConfig>(`${base()}/sso`);
export const saveSso = (input: {
  issuer: string;
  clientId: string;
  clientSecret?: string;
  allowedDomains: string[];
  enabled: boolean;
}) => request(`${base()}/sso`, 'PUT', input);
export const testSso = () =>
  request<{ ok: boolean; issuer: string; authorizationEndpoint: string }>(`${base()}/sso/test`, 'POST', {});
export const inviteMember = (memberId: string, email: string) =>
  request<{ sent: boolean; expiresInDays: number }>(
    `${base()}/members/${encodeURIComponent(memberId)}/invite`,
    'POST',
    { email },
  );
export type PlatformTenant = {
  id: string;
  name: string;
  shortName: string;
  members: number;
  activeMembers: number;
  courses: number;
  lastSeenAt: string | null;
  voiceMinutes: number;
};
export const platformTenants = () => request<{ items: PlatformTenant[] }>('/platform/tenants');
export const suspendTenant = (id: string, suspended: boolean) =>
  request(`/platform/tenants/${encodeURIComponent(id)}/suspend`, 'POST', { suspended });
export const platformUsage = () =>
  request<{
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
/** 个人空间在自己确认登录态后，直接把身份交给传输层（跳过 /auth/me 的一次额外请求）。 */
export const adoptSession = (user: Identity, csrf: string) => {
  transport.setSession(user, csrf);
  if (user.tenantId) tenantId = user.tenantId;
};
/** 组织管理端进入具体组织时绑定当前租户作用域与修订号，供模型、语音、制课、阅卷等接口共用。 */
export const setActiveTenant = (id: string, nextRevision?: number) => {
  tenantId = id;
  if (nextRevision !== undefined) revision = nextRevision;
};
export async function meSession() {
  const result = await request<{
    user: Identity;
    csrf: string;
    mustChangePassword?: boolean;
    mfaRequired?: boolean;
  }>('/auth/me');
  transport.setSession(result.user, result.csrf);
  tenantId = result.user.tenantId;
  return result;
}
export async function me() {
  return (await meSession()).user;
}
export async function bootstrap() {
  const result = await request<Snapshot>('/bootstrap');
  revision = result.revision;
  return result;
}
export async function logout() {
  await request('/auth/logout', 'POST', {});
  transport.clear();
  tenantId = '';
  revision = 0;
}
export async function switchTenant(id: string) {
  await request('/auth/switch-tenant', 'POST', { tenantId: id });
}
const base = () => `/tenants/${encodeURIComponent(tenantId)}`;
const changed = <T extends { id: string }>(before: T[], after: T[]) =>
  after.filter((next) => JSON.stringify(before.find((x) => x.id === next.id)) !== JSON.stringify(next));
export async function persistChange(before: Database, after: Database) {
  const courses = changed(before.courses, after.courses),
    tasks = changed(before.tasks, after.tasks),
    members = changed(before.members, after.members),
    knowledge = changed(before.knowledge, after.knowledge),
    tenants = changed(before.tenants, after.tenants);
  if (courses.length + tasks.length + members.length + knowledge.length + tenants.length !== 1)
    throw new Error('每次操作必须对应一条业务记录');
  const headers = { 'if-match': String(revision) };
  if (courses.length) {
    const c = courses[0];
    const old = before.courses.find((x) => x.id === c.id);
    const url = `${base()}/courses/${encodeURIComponent(c.id)}`;
    if (c.status === 'archived') await request(url + '/archive', 'POST', {}, headers);
    else if (old?.status === 'archived') await request(url + '/restore', 'POST', {}, headers);
    else
      await request(
        old ? url : `${base()}/courses`,
        old ? 'PUT' : 'POST',
        { ...c, publish: c.status === 'published' },
        headers,
      );
  }
  if (tasks.length) {
    const t = tasks[0];
    const old = before.tasks.find((x) => x.id === t.id);
    const url = `${base()}/tasks/${encodeURIComponent(t.id)}`;
    if (t.status === 'archived') await request(url + '/archive', 'POST', {}, headers);
    else
      await request(
        old ? url : `${base()}/tasks`,
        old ? 'PUT' : 'POST',
        { ...t, publish: t.status === 'published' },
        headers,
      );
  }
  if (members.length) {
    const m = members[0];
    const old = before.members.find((x) => x.id === m.id);
    await request(
      old ? `${base()}/members/${encodeURIComponent(m.id)}` : `${base()}/members`,
      old ? 'PUT' : 'POST',
      m,
      headers,
    );
  }
  if (knowledge.length) {
    const k = knowledge[0];
    if (!before.knowledge.some((x) => x.id === k.id)) throw new Error('文件须通过上传接口创建');
    await request(
      `${base()}/knowledge/${encodeURIComponent(k.id)}/${k.status === 'archived' ? 'archive' : 'restore'}`,
      'POST',
      {},
      headers,
    );
  }
  if (tenants.length) await request(`${base()}/settings`, 'PUT', tenants[0], headers);
  return bootstrap();
}
export async function uploadFile(file: File, category: string) {
  const form = new FormData();
  form.append('category', category);
  form.append('file', file);
  await request(`${base()}/knowledge`, 'POST', form, { 'if-match': String(revision) });
}
export async function getFile(key: string): Promise<Blob> {
  const [scope, id] = key.split(':');
  if (scope !== tenantId || !id) throw new Error('文件企业范围不一致');
  return request<Blob>(`${base()}/knowledge/${encodeURIComponent(id)}/download`, 'GET', undefined, {}, true);
}
export const integrationStatus = () =>
  request<{ configured: boolean; connected: boolean }>(`${base()}/integrations/openmaic/status`);
export const localAuthoringStatus = () =>
  request<{ configured: boolean; model: string | null }>(`${base()}/authoring/status`);
export const localAuthoringJobs = () => request<{ items: any[] }>(`${base()}/authoring/jobs`);
export const localAuthoringJob = (id: string) =>
  request<any>(`${base()}/authoring/jobs/${encodeURIComponent(id)}`);
export const startLocalAuthoring = (
  input: { courseId: string; requirement: string; knowledgeIds: string[] },
  key: string,
) => request<any>(`${base()}/authoring/jobs`, 'POST', input, { 'idempotency-key': key });
export const saveLocalOutline = (id: string, revision: number, outlines: unknown[]) =>
  request<any>(`${base()}/authoring/jobs/${encodeURIComponent(id)}/outline`, 'PUT', { revision, outlines });
export const localAuthoringCommand = (
  id: string,
  revision: number,
  action: 'confirm' | 'retry' | 'cancel' | 'apply',
  courseUpdatedAt?: string,
) =>
  request<any>(`${base()}/authoring/jobs/${encodeURIComponent(id)}/commands`, 'POST', {
    commandId: randomId(),
    revision,
    action,
    ...(courseUpdatedAt ? { courseUpdatedAt } : {}),
  });
export const parseMaterial = (id: string) =>
  request(`${base()}/knowledge/${encodeURIComponent(id)}/parse`, 'POST', {});
export const setKnowledgeAudience = (
  id: string,
  audience: import('../../shared/audience.ts').Audience,
  expectedAudience: import('../../shared/audience.ts').Audience,
) =>
  request(
    `${base()}/knowledge/${encodeURIComponent(id)}/audience`,
    'PUT',
    { ...audience, expectedAudience },
    { 'if-match': String(revision) },
  );
export const contentDirectory = () =>
  request<{ items: Pick<import('./domain').Member, 'id' | 'name' | 'department' | 'active'>[] }>(
    `${base()}/content-directory`,
  );
type ListParams = Record<string, string | number | undefined>;
/** 只拼接有值的查询参数，避免把 undefined 写成字面量传给服务端校验。 */
const qs = (params: ListParams) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params))
    if (value !== undefined && value !== '') search.set(key, String(value));
  const text = search.toString();
  return text ? `?${text}` : '';
};
export type Page<T> = { items: T[]; total: number; limit: number; offset: number };
export const knowledgeContent = (id: string) =>
  request<{ id: string; text: string; textLength: number; pageCount: number }>(
    `${base()}/knowledge/${encodeURIComponent(id)}/content`,
  );
export const knowledgeList = (params: ListParams = {}) =>
  request<Page<import('./domain').Knowledge>>(`${base()}/knowledge${qs(params)}`);
export const memberList = (params: ListParams = {}) =>
  request<Page<import('./domain').Member>>(`${base()}/members${qs(params)}`);
export const auditList = (params: ListParams = {}) =>
  request<Page<import('./domain').Audit>>(`${base()}/audit${qs(params)}`);
export const taskReport = (id: string, offset = 0) =>
  request<any>(`${base()}/reports/tasks/${encodeURIComponent(id)}?limit=30&offset=${offset}`);
export type ReviewResource = 'training' | 'exam-attempts';
export const reviewQueue = (resource: ReviewResource, offset = 0) =>
  request<{ items: any[] }>(`${base()}/${resource}?status=pending_review&limit=20&offset=${offset}`);
export const reviewDetail = (resource: ReviewResource, id: string) =>
  request<any>(`${base()}/${resource}/${encodeURIComponent(id)}`);
export const submitReview = (resource: ReviewResource, id: string, input: unknown) =>
  request(`${base()}/${resource}/${encodeURIComponent(id)}/review`, 'POST', input, {
    'if-match': String(revision),
  });
export type AIProviderSettings = {
  configured: boolean;
  baseUrl: string;
  model: string;
  hasKey: boolean;
  updatedAt?: string;
};
export const aiProvider = () => request<AIProviderSettings>(`${base()}/ai/provider`);
export const saveAIProvider = async (input: { baseUrl: string; model: string; apiKey?: string }) => {
  const result = await request(`${base()}/ai/provider`, 'PUT', input);
  await bootstrap();
  return result;
};
export const testAIProvider = () =>
  request<{ connected: boolean; model: string; latencyMs: number }>(`${base()}/ai/provider/test`, 'POST', {});

export type ModelScene = 'authoring' | 'question_gen' | 'training_chat' | 'evaluation' | 'assistant_rag';
export type AIChannel = {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  isDefault: boolean;
  enabled: boolean;
  hasKey: boolean;
  updatedAt: string;
};
export type AIRouterState = {
  platformAvailable: boolean;
  platformModel: string | null;
  channels: AIChannel[];
  routes: Record<ModelScene, { channelId: string | null; enabled: boolean }>;
};
export const aiRouter = () => request<AIRouterState>(`${base()}/ai/router`);
export const saveAIChannel = (
  input: {
    id?: string;
    name: string;
    baseUrl: string;
    model: string;
    apiKey?: string;
    isDefault?: boolean;
    enabled?: boolean;
  },
  create: boolean,
) =>
  request<{ id?: string; saved: boolean }>(
    `${base()}/ai/channels${create ? '' : '/' + encodeURIComponent(input.id || '')}`,
    create ? 'POST' : 'PUT',
    input,
  );
export const deleteAIChannel = (id: string) =>
  request<{ deleted: boolean }>(`${base()}/ai/channels/${encodeURIComponent(id)}`, 'DELETE', {});
export const testAIChannel = (id: string) =>
  request<{ connected: boolean; model: string; latencyMs: number }>(
    `${base()}/ai/channels/${encodeURIComponent(id)}/test`,
    'POST',
    {},
  );
export const saveAIRoutes = (routes: { scene: ModelScene; channelId: string | null; enabled: boolean }[]) =>
  request<{ saved: boolean }>(`${base()}/ai/routes`, 'PUT', { routes });

export const batchSaveQuestions = async (courseId: string, questions: ExamQuestion[]) => {
  const result = await request<{ saved: number; items: ExamQuestion[] }>(
    `${base()}/courses/${encodeURIComponent(courseId)}/questions/batch`,
    'POST',
    { questions },
    { 'if-match': String(revision) },
  );
  await bootstrap().catch(() => undefined);
  return result;
};
export const generateQuestions = (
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
  request<{ model: string; items: ExamQuestion[] }>(
    `${base()}/courses/${encodeURIComponent(courseId)}/questions/generate`,
    'POST',
    input,
  );

export type AssistExamSuggestion = {
  resource: 'exam-attempts';
  model: string;
  grades: Record<string, { score: number; comment: string }>;
  summary: string;
};
export type AssistTrainingSuggestion = {
  resource: 'training';
  model: string;
  score: number;
  passed: boolean;
  feedback: string;
};
export const assistReview = (resource: ReviewResource, recordId: string) =>
  request<AssistExamSuggestion | AssistTrainingSuggestion>(`${base()}/ai/assist-review`, 'POST', {
    resource,
    recordId,
  });
export const generationJobs = () => request<{ items: any[] }>(`${base()}/integrations/openmaic/jobs`);
export const startGeneration = (courseId: string, requirement: string, key: string) =>
  request<{ id: string; state: string }>(
    `${base()}/integrations/openmaic/jobs`,
    'POST',
    { courseId, requirement },
    { 'if-match': String(revision), 'idempotency-key': key },
  );
export const refreshGeneration = (id: string) =>
  request<any>(`${base()}/integrations/openmaic/jobs/${encodeURIComponent(id)}`);
export const generationCommand = (
  id: string,
  action: 'confirm-outline' | 'retry',
  outlineRevision?: number,
) =>
  request<any>(`${base()}/integrations/openmaic/jobs/${encodeURIComponent(id)}/command`, 'POST', {
    action,
    commandId: randomId(),
    ...(outlineRevision ? { outlineRevision } : {}),
  });
export const provisionAccount = (memberId: string, email: string, password: string) =>
  request(
    `${base()}/members/${encodeURIComponent(memberId)}/account`,
    'POST',
    { email, password },
    { 'if-match': String(revision) },
  );
export const createTenant = (tenant: Omit<Tenant, 'id'>) =>
  request<{ id: string }>('/platform/tenants', 'POST', tenant);

export type CourseAsset = { id: string; src: string; name: string; mime: string; ext: string; size: number };
export const courseAssets = (courseId: string) =>
  request<{ items: CourseAsset[] }>(`${base()}/courses/${encodeURIComponent(courseId)}/assets`);
export async function uploadCourseAsset(courseId: string, file: File) {
  const form = new FormData();
  form.append('file', file);
  const result = await request<CourseAsset>(
    `${base()}/courses/${encodeURIComponent(courseId)}/assets`,
    'POST',
    form,
    { 'if-match': String(revision) },
  );
  await bootstrap();
  return result;
}

export const exportTaskReport = (id: string) =>
  request<Blob>(`${base()}/reports/tasks/${encodeURIComponent(id)}/export`, 'GET', undefined, {}, true);

export type ExamQuestion = {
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
export const examQuestions = () => request<{ items: ExamQuestion[] }>(`${base()}/questions`);
/** 题库按课程分页读取：大题库不再整表下发。 */
export const questionList = (courseId: string, limit = 200, offset = 0) =>
  request<Page<ExamQuestion> & { items: ExamQuestion[] }>(
    `${base()}/questions${qs({ courseId, limit, offset })}`,
  );
export async function saveExamQuestion(question: ExamQuestion, create: boolean) {
  const result = await request<{ id: string }>(
    `${base()}/questions${create ? '' : '/' + encodeURIComponent(question.id)}`,
    create ? 'POST' : 'PUT',
    question,
    { 'if-match': String(revision) },
  );
  await bootstrap();
  return result;
}

export type CourseSummary = {
  id: string;
  title: string;
  summary: string;
  category: string;
  kind: 'learn' | 'train' | 'exam';
  status: 'draft' | 'published' | 'archived';
  version: number;
  updatedAt: string;
};
/** 课程列表不分页：组织端课程库一次取回后本地筛选（服务端仍按组织隔离）。 */
export const coursePage = () => request<{ items: CourseSummary[] }>(`${base()}/courses`);
export type TaskSummary = {
  id: string;
  title: string;
  description: string;
  start: string;
  due: string;
  status: 'draft' | 'published' | 'archived';
  courseIds: string[];
  memberIds: string[];
  completedMemberIds: string[];
};
export const taskPage = (_params: ListParams = {}) => request<{ items: TaskSummary[] }>(`${base()}/tasks`);
export const courseForEditing = (id: string) =>
  request<import('./domain').Course>(`${base()}/courses/${encodeURIComponent(id)}`);

export type VoiceSource = 'tenant' | 'platform' | null;
export type VoiceEndpoint = {
  baseUrl: string;
  model: string;
  source: VoiceSource;
  adapter: string | null;
  hasKey: boolean;
};
export type VoiceProvider = {
  tts: VoiceEndpoint & { voice: string; format: string; speed: number; volume: number };
  asr: VoiceEndpoint & { language: string };
  platformAvailable: boolean;
};
export type VoiceSettings = {
  enabled: boolean;
  retentionDays: number;
  autoPassScore: number | null;
  weights: { content: number; pronunciation: number; fluency: number };
  monthlyMinutes: number;
};
export type VoiceVoice = {
  id: string;
  label: string;
  language: string;
  gender: 'female' | 'male' | 'neutral';
  tags: string[];
};
export const voiceProvider = () => request<VoiceProvider>(`${base()}/voice/provider`);
export const saveVoiceProvider = async (input: Record<string, unknown>) => {
  const result = await request(`${base()}/voice/provider`, 'PUT', input);
  await bootstrap();
  return result;
};
export const testVoiceProvider = () =>
  request<{
    tts: { ok: boolean; latencyMs?: number; bytes?: number; reason?: string };
    asr?: { ok: boolean; latencyMs?: number; text?: string; reason?: string };
  }>(`${base()}/voice/test`, 'POST', {});
export const voiceCatalog = () =>
  request<{
    adapters: { id: string; label: string }[];
    current: string;
    voices: VoiceVoice[];
    source: VoiceSource;
  }>(`${base()}/voice/voices`);
export const previewVoice = (input: { text?: string; voice?: string; speed?: number }) =>
  request<{ assetId: string; audioUrl: string }>(`${base()}/voice/preview`, 'POST', input);
export const voiceSettings = () => request<VoiceSettings>(`${base()}/voice/settings`);
export const saveVoiceSettings = (input: VoiceSettings) => request(`${base()}/voice/settings`, 'PUT', input);
export type UsageSummary = {
  items: {
    category: string;
    provider: string;
    model: string | null;
    count: number;
    characters: number;
    audioMs: number;
    tokens: number;
  }[];
  voiceMinutes: number;
  monthlyMinutes: number;
};
export const usageSummary = () => request<UsageSummary>(`${base()}/usage`);
