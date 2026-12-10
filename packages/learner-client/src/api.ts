import { knowledgeDownloadPath, filenameFromDisposition } from './download';
import type {
  Attempt,
  AutoScore,
  Chat,
  Course,
  Overview,
  Tenant,
  Training,
  TrainingReply,
  User,
  UtteranceResult,
} from './types';
// API functions may reload independently of the authenticated session instance.
import { transport } from './session';
export { ApiError } from './transport';
export const request = <T>(path: string, method = 'GET', body?: unknown) =>
  transport.request<T>(path, method, body);
export async function me() {
  const r = await request<{
    user: User;
    tenants: Tenant[];
    csrf: string;
    mustChangePassword?: boolean;
    mfaRequired?: boolean;
  }>('/auth/me');
  transport.setSession(r.user, r.csrf);
  return r;
}
export type LoginResult = {
  ok: boolean;
  csrf?: string;
  mustChangePassword?: boolean;
  mfaRequired?: boolean;
  challenge?: string;
};
export async function login(email: string, password: string): Promise<LoginResult> {
  const r = await request<LoginResult>('/auth/login', 'POST', {
    email,
    password,
  });
  // 两步登录的第二步要带着 challenge 走 /auth/login/totp，此时还没有会话。
  if (r.mfaRequired && r.challenge) return r;
  transport.clear();
  transport.csrf = r.csrf || '';
  return r;
}
export async function loginTotp(challenge: string, code: string) {
  const r = await request<{ csrf: string; mustChangePassword?: boolean }>('/auth/login/totp', 'POST', {
    challenge,
    code,
  });
  transport.clear();
  transport.csrf = r.csrf;
  return r;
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
  const r = await request<{ csrf: string }>(`/auth/invites/${encodeURIComponent(token)}/accept`, 'POST', {
    password,
  });
  transport.clear();
  transport.csrf = r.csrf;
  return r;
}
export type PublicOrg = { id: string; name: string; code: string; shortName: string; industry: string };
export const searchOrganizations = (query: string) =>
  request<{ items: PublicOrg[] }>(`/organizations/search?query=${encodeURIComponent(query)}`);
export const submitJoinRequest = (orgId: string, message: string) =>
  request<{ id: string }>('/org-join-requests', 'POST', { orgId, message });
export const acceptOrgInvitation = (token: string) =>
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
/** 登录设备列表；与助手会话（`sessions`）不是同一组接口。 */
export const authSessions = () => request<SessionRow[]>('/auth/sessions');
export const revokeAuthSession = (id: string) =>
  request(`/auth/sessions/${encodeURIComponent(id)}`, 'DELETE', {});
export const revokeOtherAuthSessions = () => request('/auth/sessions/revoke-others', 'POST', {});
export type TotpStatus = {
  enabled: boolean;
  confirmedAt: string | null;
  recoveryCodesLeft: number;
};
export const totpStatus = () => request<TotpStatus>('/auth/totp');
export const enrollTotp = () => request<{ secret: string; otpauth: string }>('/auth/totp/enroll', 'POST', {});
export const confirmTotp = (code: string) =>
  request<{ recoveryCodes: string[] }>('/auth/totp/confirm', 'POST', { code });
export const disableTotp = (password: string) => request('/auth/totp/disable', 'POST', { password });
export const logout = async () => {
  await request('/auth/logout', 'POST', {});
  transport.clear();
};
export const overview = () => request<Overview>('/learn/overview');
export const course = (id: string, version: number) =>
  request<Course>(`/learn/courses/${encodeURIComponent(id)}/versions/${version}`);
export const complete = (c: Course, lessonId: string, eventId: string) =>
  request('/learn/progress', 'POST', {
    courseId: c.id,
    version: c.version,
    lessonId,
    eventId,
  });
export const startExam = (c: Course) =>
  request<Attempt>(`/learn/exams/${c.id}/attempts`, 'POST', {
    version: c.version,
  });
/** 历史记录分页：工作台只带最近 50 条，其余由历史页按页补齐。 */
export type HistoryPage<T> = { items: T[]; total: number; limit: number; offset: number };
export const attemptHistory = (offset = 0, status?: string) =>
  request<HistoryPage<import('./types').AttemptSummary>>(
    `/learn/attempts?offset=${offset}${status ? `&status=${encodeURIComponent(status)}` : ''}`,
  );
export const trainingHistory = (offset = 0, status?: string) =>
  request<HistoryPage<import('./types').TrainingSummary>>(
    `/learn/training?offset=${offset}${status ? `&status=${encodeURIComponent(status)}` : ''}`,
  );
export const attempt = (id: string) => request<Attempt>(`/learn/attempts/${id}`);
export const saveAnswers = (id: string, answers: Attempt['answers'], revision: number) =>
  request<{ revision: number }>(`/learn/attempts/${id}/answers`, 'PUT', {
    answers,
    revision,
  });
export const submitExam = (id: string, answers?: Attempt['answers'], revision?: number) =>
  request<Attempt>(`/learn/attempts/${id}/submit`, 'POST', answers ? { answers, revision } : {});
export const startTraining = (c: Pick<Course, 'id' | 'version'>) =>
  request<{ id: string }>('/learn/training', 'POST', {
    courseId: c.id,
    version: c.version,
  });
export const training = (id: string) => request<Training>(`/learn/training/${id}`);
export const sendTraining = (id: string, text: string, messageId: string) =>
  request(`/learn/training/${id}/messages`, 'POST', { id: messageId, text });
/** Push-to-talk step 1: upload the clip, get a transcript and objective metrics back. */
export const sendUtterance = (
  id: string,
  input: {
    blob: Blob;
    mime: string;
    durationMs: number;
    clientMessageId: string;
    extension?: string;
  },
) => {
  const form = new FormData();
  form.append('clientMessageId', input.clientMessageId);
  form.append('durationMs', String(Math.round(input.durationMs)));
  form.append(
    'file',
    input.blob,
    `recording.${input.extension || (input.mime.includes('mp4') ? 'mp4' : 'webm')}`,
  );
  return transport.upload<UtteranceResult>(`/learn/training/${id}/utterances`, form, { timeoutMs: 60000 });
};
/** Re-run ASR on the stored clip without uploading it again. */
export const retryUtterance = (id: string, messageId: string) =>
  request<Omit<UtteranceResult, 'messageId' | 'audioUrl' | 'durationMs'>>(
    `/learn/training/${id}/utterances/${encodeURIComponent(messageId)}/retry`,
    'POST',
    {},
  );
export const requestReply = (id: string, messageId: string) =>
  request<TrainingReply>(`/learn/training/${id}/replies`, 'POST', {
    messageId,
  });
export const scoreTraining = (id: string) =>
  request<{ autoScore: AutoScore }>(`/learn/training/${id}/score`, 'POST', {});
export const purgeRecordings = (id: string) =>
  request<{ deleted: number; transcriptKept: boolean }>(`/learn/training/${id}/recordings/purge`, 'POST', {});
export const finishTraining = (id: string, draft?: { id: string; text: string }) =>
  request(`/learn/training/${id}/finish`, 'POST', draft ? { draft } : {});
export const favorite = (id: string, value: boolean) =>
  request(`/learn/favorites/${id}`, 'PUT', { favorite: value });
export const review = (id: string, version: number, rating: number, comment: string) =>
  request(`/learn/courses/${id}/review`, 'PUT', { version, rating, comment });
export const reviews = (id: string) =>
  request<{
    items: {
      rating: number;
      comment: string;
      name: string;
      version: number;
      updated_at: string;
    }[];
  }>(`/learn/courses/${id}/reviews`);
export const readNotices = (ids: string[]) => request('/learn/notifications/read', 'POST', { ids });
export const sessions = () =>
  request<{
    items: { id: string; app: string; title: string; created_at: string }[];
  }>('/learn/assistant/sessions');
export const createChat = (app: string, title: string) =>
  request<{ id: string }>('/learn/assistant/sessions', 'POST', { app, title });
export const chat = (id: string) => request<Chat>(`/learn/assistant/sessions/${id}`);
export const sendChat = (id: string, text: string, messageId: string) =>
  request(`/learn/assistant/sessions/${id}/messages`, 'POST', {
    id: messageId,
    text,
  });
export type SceneRuntime = {
  revision: number;
  state: import('../../../shared/classroom.ts').SceneState;
};
/** 互动组件由服务端出 HTML，token 5 分钟有效；只对当前用户已授权的冻结版本签发。 */
export const widgetToken = (courseId: string, version: number, sceneId: string) =>
  request<{ url: string; expiresInSeconds: number }>('/learn/widget-tokens', 'POST', {
    courseId,
    version,
    sceneId,
  });
const runtimePath = (courseId: string, version: number, sceneId: string) =>
  `/learn/courses/${courseId}/versions/${version}/classroom/scenes/${sceneId}/runtime`;
export const sceneRuntime = (courseId: string, version: number, sceneId: string) =>
  request<SceneRuntime>(runtimePath(courseId, version, sceneId));
export const saveSceneRuntime = (
  courseId: string,
  version: number,
  sceneId: string,
  revision: number,
  state: SceneRuntime['state'],
  eventId: string,
) =>
  request<SceneRuntime>(runtimePath(courseId, version, sceneId), 'PUT', {
    revision,
    state,
    eventId,
  });

export const switchTenant = (tenantId: string) => request('/auth/switch-tenant', 'POST', { tenantId });
export const leaderboard = () =>
  request<{
    items: {
      id: string;
      name: string;
      department: string;
      rank: number;
      tasks: number;
      lessons: number;
      exams: number;
      isMe: boolean;
    }[];
  }>('/learn/leaderboard');

export { ExamAnswerWriter } from './answer-writer.ts';

export async function prepareKnowledgeDownload(id: string, course?: { courseId: string; version: number }) {
  const path = knowledgeDownloadPath(id, course),
    context = transport.context;
  const response = await transport.request<Response>(path, 'HEAD', undefined, 'response');
  return {
    path: '/api' + path,
    filename: filenameFromDisposition(response.headers.get('content-disposition')),
    context,
  };
}
export async function downloadKnowledge(id: string, course?: { courseId: string; version: number }) {
  const response = await transport.request<Response>(
    knowledgeDownloadPath(id, course),
    'GET',
    undefined,
    'response',
  );
  return {
    filename: filenameFromDisposition(response.headers.get('content-disposition')),
    blob: await response.blob(),
  };
}
export { triggerBrowserDownload } from './download';
