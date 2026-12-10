import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Database } from '../src/db.ts';
import { testDatabase, type TestDatabase } from './support/database.ts';
import { initialize } from '../src/bootstrap.ts';
import { buildApp } from '../src/app.ts';
import type { Config } from '../src/config.ts';
import { parseBatchQuestions, SAMPLE_QUESTION_TEMPLATE } from '../../shared/question-import.ts';

const password = 'Test-Only!Router-2026';
let rootDir: string,
  db: Database,
  app: Awaited<ReturnType<typeof buildApp>>,
  config: Config,
  store: TestDatabase,
  llmServer: Server,
  llmBaseUrl: string;

const modelCalls: { model: string; auth: string; system: string }[] = [];

type Client = { cookie: string; csrf: string; learner?: boolean };
async function call(c: Client, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) {
  return app.inject({
    method,
    url,
    payload: payload as Record<string, unknown> | undefined,
    headers: {
      cookie: c.cookie,
      'x-csrf-token': c.csrf,
      ...(c.learner ? { 'x-ola-client': 'learner' } : {}),
    },
  });
}

before(async () => {
  llmServer = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      const body = JSON.parse(raw);
      const sys = String(body.messages?.[0]?.content || '');
      modelCalls.push({
        model: String(body.model),
        auth: String(req.headers.authorization || ''),
        system: sys,
      });
      let content = 'OK';
      if (sys.includes('企业培训命题专家')) {
        content = JSON.stringify({
          questions: [
            {
              type: 'single',
              title: '首问接待要求多长时间内响应？',
              options: [
                { id: 'A', text: '30秒内' },
                { id: 'B', text: '10分钟内' },
                { id: 'C', text: '1小时内' },
              ],
              answers: ['A'],
              explanation: '标准要求30秒内主动响应。',
            },
            {
              type: 'boolean',
              title: '可以口头承诺合同外排期。',
              options: [
                { id: 'A', text: '正确' },
                { id: 'B', text: '错误' },
              ],
              answers: ['B'],
              explanation: '严禁口头承诺合同外条款。',
            },
            {
              type: 'text',
              title: '简述客户提出价格顾虑时的回应原则。',
              options: [],
              answers: ['先复述确认需求规模，再拆解综合服务价值。'],
              explanation: '考察需求确认与价值拆解。',
            },
          ],
        });
      } else if (sys.includes('考试阅卷助手')) {
        const usr = JSON.parse(String(body.messages?.[1]?.content || '{}'));
        const firstId = usr.questions?.[0]?.id || 'q-text';
        content = JSON.stringify({
          grades: [{ id: firstId, score: 28, comment: '准确涵盖需求确认与价值拆解要点' }],
          summary: '作答条理清晰，要点齐全',
        });
      } else if (sys.includes('企业学习助手 ola')) {
        content = '根据《客户接待手册》，新客户咨询须在 30 秒内主动响应，并先复述确认客户需求规模。';
      }
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content } }] }));
    });
  });
  await new Promise<void>((resolve) => llmServer.listen(0, '127.0.0.1', () => resolve()));
  const port = (llmServer.address() as AddressInfo).port;
  llmBaseUrl = `http://127.0.0.1:${port}/v1`;

  rootDir = await mkdtemp(join(tmpdir(), 'ola-router-test-'));
  config = {
    production: false,
    host: '127.0.0.1',
    port: 4190,
    origin: 'http://127.0.0.1:4180',
    dataDir: rootDir,
    adminEmail: 'admin@router.local',
    adminPassword: password,
    sessionHours: 12,
    platformLlm: { baseUrl: llmBaseUrl, model: 'platform-fallback-llm', apiKey: 'plat-key' },
  };
  store = await testDatabase(rootDir);
  db = await store.open();
  await initialize(db, config);
  app = await buildApp(db, config);
});

after(async () => {
  await app.close();
  await db.close();
  await store.dispose();
  await new Promise<void>((resolve) => llmServer.close(() => resolve()));
  await rm(rootDir, { recursive: true, force: true });
});

test('批量试题解析器：支持文本块与 CSV，缺省分值自动配平为 100 分', () => {
  const fromMd = parseBatchQuestions(SAMPLE_QUESTION_TEMPLATE, 'exam-1');
  assert.equal(fromMd.length, 4);
  assert.equal(
    fromMd.reduce((s, q) => s + q.points, 0),
    100,
  );
  assert.deepEqual(fromMd[1].answers, ['A', 'B']);
  assert.deepEqual(fromMd[2].answers, ['B']);

  const csv = [
    '题型,题干,选项,答案,分值,解析',
    '单选,响应时间要求？,A:30秒|B:5分钟,A,,快速响应',
    '判断,可随意承诺折扣,正确|错误,错,,合规红线',
    '问答,如何处理异议？,,先确认需求,,考察话术',
  ].join('\n');
  const fromCsv = parseBatchQuestions(csv, 'exam-1');
  assert.equal(fromCsv.length, 3);
  assert.equal(
    fromCsv.reduce((s, q) => s + q.points, 0),
    100,
  );
  assert.deepEqual(
    fromCsv.map((q) => q.points),
    [34, 33, 33],
  );
});

test('多模型场景路由 + AI 出题与批量导题 + 主观题辅助阅卷 + ola 受控 RAG 闭环', async () => {
  const loginRes = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email: 'admin@router.local', password },
  });
  assert.equal(loginRes.statusCode, 200);
  const admin: Client = {
    cookie: String(loginRes.headers['set-cookie']).split(';')[0],
    csrf: loginRes.json().csrf,
  };

  const learnerLogin = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    headers: { 'x-ola-client': 'learner' },
    payload: { email: 'admin@router.local', password },
  });
  assert.equal(learnerLogin.statusCode, 200);
  const learner: Client = {
    cookie: String(learnerLogin.headers['set-cookie']).split(';')[0],
    csrf: learnerLogin.json().csrf,
    learner: true,
  };

  // 1. 尚未配置组织渠道时，平台兜底模型（platformLlm）自动生效
  const statusBefore = (await call(admin, 'GET', '/api/tenants/default/authoring/status')).json();
  assert.deepEqual(statusBefore, { configured: true, model: 'platform-fallback-llm' });

  // 2. 配置两个不同角色渠道并设置场景路由
  const chReasonRes = await call(admin, 'POST', '/api/tenants/default/ai/channels', {
    name: '深度命题模型',
    baseUrl: llmBaseUrl,
    model: 'deepseek-reasoner-pro',
    apiKey: 'key-reason',
    isDefault: true,
    enabled: true,
  });
  assert.equal(chReasonRes.statusCode, 200, chReasonRes.body);
  const reasonId = chReasonRes.json().id as string;

  const chFastRes = await call(admin, 'POST', '/api/tenants/default/ai/channels', {
    name: '高速评阅与问答模型',
    baseUrl: llmBaseUrl,
    model: 'qwen-turbo-fast',
    apiKey: 'key-fast',
    isDefault: false,
    enabled: true,
  });
  assert.equal(chFastRes.statusCode, 200, chFastRes.body);
  const fastId = chFastRes.json().id as string;

  const testCh = await call(admin, 'POST', `/api/tenants/default/ai/channels/${fastId}/test`, {});
  assert.equal(testCh.statusCode, 200);
  assert.equal(testCh.json().model, 'qwen-turbo-fast');

  const routeSave = await call(admin, 'PUT', '/api/tenants/default/ai/routes', {
    routes: [
      { scene: 'authoring', channelId: reasonId, enabled: true },
      { scene: 'question_gen', channelId: reasonId, enabled: true },
      { scene: 'training_chat', channelId: fastId, enabled: true },
      { scene: 'evaluation', channelId: fastId, enabled: true },
      { scene: 'assistant_rag', channelId: fastId, enabled: true },
    ],
  });
  assert.equal(routeSave.statusCode, 200, routeSave.body);

  // 3. 导入知识与创建考试草稿 → 调用 AI 智能出题（走 question_gen = deepseek-reasoner-pro）→ 批量入库并发布
  await call(admin, 'POST', '/api/orgs/default/starter-pack', {});
  const examRes = await call(admin, 'POST', '/api/orgs/default/courses', {
    id: 'exam-router-qa',
    title: '路由与辅助阅卷专项考试',
    summary: '测试 AI 组卷与主观题评阅',
    kind: 'exam',
    category: '客户服务',
    cover: '/assets/course-analysis.webp',
    duration: 20,
    lessons: [],
    knowledgeIds: [],
    trainingMode: '人机训练',
    role: '',
    objective: '',
    rubric: '',
    examPass: 60,
    examMinutes: 20,
    examAttempts: 3,
    publish: false,
  });
  assert.equal(examRes.statusCode, 200, examRes.body);

  modelCalls.length = 0;
  const genRes = await call(admin, 'POST', '/api/orgs/default/courses/exam-router-qa/questions/generate', {
    knowledgeIds: [],
    singleCount: 1,
    multipleCount: 0,
    booleanCount: 1,
    textCount: 1,
    requirement: '围绕首问接待与异议回应命题',
  });
  assert.equal(genRes.statusCode, 200, genRes.body);
  assert.equal(genRes.json().model, 'deepseek-reasoner-pro');
  assert.equal(modelCalls.at(-1)?.model, 'deepseek-reasoner-pro');
  const generated = genRes.json().items as { id: string; type: string; points: number }[];
  assert.equal(generated.length, 3);
  assert.equal(
    generated.reduce((s, q) => s + q.points, 0),
    100,
  );

  const batchRes = await call(admin, 'POST', '/api/orgs/default/courses/exam-router-qa/questions/batch', {
    questions: generated,
  });
  assert.equal(batchRes.statusCode, 200, batchRes.body);
  assert.equal(batchRes.json().saved, 3);

  const pubRes = await call(admin, 'PUT', '/api/orgs/default/courses/exam-router-qa', {
    ...(examRes.json() as Record<string, unknown>),
    publish: true,
  });
  assert.equal(pubRes.statusCode, 200, pubRes.body);

  // 4. 学员参加考试并提交主观题 → 管理员调用 AI 辅助阅卷（走 evaluation = qwen-turbo-fast）
  const startAttempt = await call(learner, 'POST', '/api/learn/exams/exam-router-qa/attempts', {
    version: 1,
  });
  assert.equal(startAttempt.statusCode, 200, startAttempt.body);
  const attempt = startAttempt.json();
  const textQ = generated.find((q) => q.type === 'text')!;
  const singleQ = generated.find((q) => q.type === 'single')!;
  const boolQ = generated.find((q) => q.type === 'boolean')!;

  const submitAttempt = await call(learner, 'POST', `/api/learn/attempts/${attempt.id}/submit`, {
    revision: attempt.answersRevision,
    answers: {
      [singleQ.id]: ['A'],
      [boolQ.id]: ['B'],
      [textQ.id]: ['先确认客户团队规模和上线预期，再拆解售后响应与安全合规价值。'],
    },
  });
  assert.equal(submitAttempt.statusCode, 200, submitAttempt.body);
  assert.equal(submitAttempt.json().status, 'pending_review');

  modelCalls.length = 0;
  const assistRes = await call(admin, 'POST', '/api/tenants/default/ai/assist-review', {
    resource: 'exam-attempts',
    recordId: attempt.id,
  });
  assert.equal(assistRes.statusCode, 200, assistRes.body);
  assert.equal(assistRes.json().model, 'qwen-turbo-fast');
  assert.equal(modelCalls.at(-1)?.model, 'qwen-turbo-fast');
  assert.ok(assistRes.json().grades[textQ.id].score <= textQ.points);
  assert.ok(assistRes.json().grades[textQ.id].score > 0);

  // 5. ola 知识问答：开启 assistant_rag 时返回 mode='rag'，关闭路由开关后退回 mode='retrieval'
  const chatSession = (
    await call(learner, 'POST', '/api/learn/assistant/sessions', { app: 'service', title: '首问响应咨询' })
  ).json();

  modelCalls.length = 0;
  const ragReply = await call(learner, 'POST', `/api/learn/assistant/sessions/${chatSession.id}/messages`, {
    id: 'msg-rag-on',
    text: '首问接待需要多长时间响应',
  });
  assert.equal(ragReply.statusCode, 200, ragReply.body);
  assert.equal(ragReply.json().mode, 'rag');
  assert.match(ragReply.json().message, /30 秒/);
  assert.ok(ragReply.json().sources.length > 0);
  assert.equal(modelCalls.at(-1)?.model, 'qwen-turbo-fast');

  await call(admin, 'PUT', '/api/tenants/default/ai/routes', {
    routes: [{ scene: 'assistant_rag', channelId: fastId, enabled: false }],
  });
  modelCalls.length = 0;
  const plainReply = await call(learner, 'POST', `/api/learn/assistant/sessions/${chatSession.id}/messages`, {
    id: 'msg-rag-off',
    text: '首问接待需要多长时间响应',
  });
  assert.equal(plainReply.statusCode, 200, plainReply.body);
  assert.equal(plainReply.json().mode, 'retrieval');
  assert.equal(modelCalls.length, 0, '关闭 assistant_rag 后不得再调用大模型');
});
