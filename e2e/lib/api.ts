import { request as playwrightRequest, type APIRequestContext, type APIResponse } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

export const ADMIN_ORIGIN = 'http://127.0.0.1:4180';
export const LEARNER_ORIGIN = 'http://127.0.0.1:4181';
export const MOBILE_ORIGIN = 'http://127.0.0.1:4173';
/**
 * 登录凭据只从环境变量读取。仓库里不放真实口令：本机首启管理员密码写在
 * `backend/data/bootstrap-credentials.txt`，该目录已被 `.gitignore` 忽略。
 * CI 里的 e2e 需要自行播种账号（见 docs/E2E.md），否则 `signedIn()` 会直接报错。
 */
export const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL?.trim() || 'admin@ola.local';
export const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD?.trim() || '';
/** e2e 自建学员账号的一次性口令；未提供时随机生成。 */
export const E2E_LEARNER_PASSWORD = process.env.E2E_LEARNER_PASSWORD?.trim() || '';

export type Session = {
  api: APIRequestContext;
  origin: string;
  user: any;
  csrf: string;
  context: string;
  email?: string;
  password?: string;
};

async function json(response: APIResponse) {
  const value = await response.json().catch(() => null);
  if (!response.ok()) throw new Error(`${response.status()} ${JSON.stringify(value)}`);
  return value;
}

export async function signedIn(origin: string, email: string, password: string, client?: 'learner') {
  if (!password)
    throw new Error(
      'E2E 登录缺少口令：设置 E2E_ADMIN_PASSWORD 后再运行 pnpm test:e2e（本机值见 backend/data/bootstrap-credentials.txt，不要提交进仓库）。',
    );
  const api = await playwrightRequest.newContext({ baseURL: origin });
  const headers = {
    origin,
    'content-type': 'application/json',
    ...(client ? { 'x-ola-client': client } : {}),
  };
  const login = await json(await api.post('/api/auth/login', { headers, data: { email, password } }));
  const me = await json(
    await api.get('/api/auth/me', { headers: { origin, ...(client ? { 'x-ola-client': client } : {}) } }),
  );
  const user = me.user;
  const context = `${user.id}:${user.tenantId}:${user.memberId}`;
  return { api, origin, user, csrf: login.csrf || me.csrf, context } satisfies Session;
}

export async function call<T = any>(
  session: Session,
  path: string,
  method = 'GET',
  data?: unknown,
  extra = {},
) {
  const headers = {
    origin: session.origin,
    'x-ola-context': session.context,
    'x-csrf-token': session.csrf,
    ...(session.origin === LEARNER_ORIGIN ? { 'x-ola-client': 'learner' } : {}),
    ...(data === undefined ? {} : { 'content-type': 'application/json' }),
    ...extra,
  };
  return (await json(await session.api.fetch('/api' + path, { method, headers, data }))) as T;
}

export async function tenantBootstrap(session: Session) {
  return call<any>(session, '/bootstrap');
}

export async function createMember(session: Session, name = `E2E 成员 ${randomUUID().slice(0, 8)}`) {
  const bootstrap = await tenantBootstrap(session);
  const tenantId = session.user.tenantId;
  const member = {
    id: randomUUID(),
    name,
    employeeNo: `E2E-${randomUUID().slice(0, 8)}`,
    department: bootstrap.db.tenants.find((t: any) => t.id === tenantId)?.departments?.[0] || '默认部门',
    role: '学员',
    active: true,
  };
  return { tenantId, member: await call(session, `/tenants/${tenantId}/members`, 'POST', member) };
}

export async function createCourse(
  session: Session,
  input: Partial<Record<string, unknown>> & { kind: 'learn' | 'exam' | 'train' },
) {
  const course = {
    id: randomUUID(),
    title: `E2E ${input.kind} ${randomUUID().slice(0, 8)}`,
    summary: '端到端测试课程',
    category: 'E2E',
    cover: '/assets/course-prompting.webp',
    duration: 10,
    lessons: [],
    knowledgeIds: [],
    trainingMode: '人机训练',
    role: '客户顾问',
    objective: '完成一次练习',
    rubric: '表达清晰',
    examPass: 60,
    examMinutes: 30,
    examAttempts: 3,
    audience: { mode: 'enterprise', departments: [], memberIds: [] },
    publish: false,
    ...input,
  };
  return call<any>(session, `/tenants/${session.user.tenantId}/courses`, 'POST', course);
}

export async function provisionLearner(admin: Session) {
  const { tenantId, member } = await createMember(admin, `E2E 学员 ${randomUUID().slice(0, 8)}`);
  const email = `e2e-learner-${Date.now()}@example.test`;
  await call(admin, `/tenants/${tenantId}/members/${member.id}/invite`, 'POST', { email });
  const files = (await readdir(resolve('backend/data/outbox')))
    .filter((name) => name.includes('member-invite'))
    .sort()
    .reverse();
  const mail = JSON.parse(await readFile(join(resolve('backend/data/outbox'), files[0]), 'utf8'));
  const token = /#invite\?token=([a-f0-9]{64})/.exec(mail.text)?.[1];
  if (!token) throw new Error('E2E invite token missing');
  const anonymous = await playwrightRequest.newContext({ baseURL: LEARNER_ORIGIN });
  const password = E2E_LEARNER_PASSWORD || `E2E-${randomUUID()}`;
  const accepted = await json(
    await anonymous.post(`/api/auth/invites/${token}/accept`, {
      headers: { origin: LEARNER_ORIGIN, 'content-type': 'application/json', 'x-ola-client': 'learner' },
      data: { password },
    }),
  );
  const me = await json(
    await anonymous.get('/api/auth/me', { headers: { origin: LEARNER_ORIGIN, 'x-ola-client': 'learner' } }),
  );
  const session = {
    api: anonymous,
    origin: LEARNER_ORIGIN,
    user: me.user,
    csrf: accepted.csrf || me.csrf,
    context: `${me.user.id}:${me.user.tenantId}:${me.user.memberId}`,
    email,
    password,
  } satisfies Session;
  return session;
}

export async function close(session: Session) {
  await session.api.dispose();
}
