import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server } from 'node:http';
import type { Database } from '../src/db.ts';
import { testDatabase, type TestDatabase } from './support/database.ts';
import { initialize } from '../src/bootstrap.ts';
import { buildApp } from '../src/app.ts';
import type { Config } from '../src/config.ts';
import { seedDatabase as seedFixture } from './fixtures/seed.ts';

const password = 'Voice-Test-Only!2026';
let rootDir: string,
  store: TestDatabase,
  db: Database,
  app: Awaited<ReturnType<typeof buildApp>>,
  config: Config,
  fixture: FixtureServer,
  fixtureUrl: string;
type Client = { cookie: string; csrf: string };
let admin: Client, learner: Client;

const audioBytes = (() => {
  const header = Buffer.from([0x1a, 0x45, 0xdf, 0xa3]);
  const body = Buffer.alloc(256, 7);
  Buffer.from('webm').copy(body, 4);
  return Buffer.concat([header, body]);
})();

async function login(email: string): Promise<Client> {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password } });
  assert.equal(res.statusCode, 200, res.body);
  return { cookie: String(res.headers['set-cookie']).split(';')[0], csrf: res.json().csrf };
}
async function request(
  c: Client,
  method: 'GET' | 'POST' | 'PUT',
  url: string,
  payload?: unknown,
  extra: Record<string, string> = {},
) {
  return app.inject({
    method,
    url,
    payload: payload as any,
    headers: { cookie: c.cookie, 'x-csrf-token': c.csrf, ...extra },
  });
}

type AsrMode = 'ok' | 'empty' | 'error';
type FixtureServer = Server & { state: { asr: AsrMode } };

/** Minimal OpenAI-compatible fixture: speech bytes, verbose_json transcript, chat completions. */
function startFixture(): FixtureServer {
  const state: { asr: AsrMode } = { asr: 'ok' };
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('latin1');
      if (req.url === '/v1/audio/speech') {
        res.writeHead(200, { 'content-type': 'audio/mpeg' });
        res.end(Buffer.from([0xff, 0xfb, 0x90, 0x64, 9, 9, 9]));
        return;
      }
      if (req.url === '/v1/audio/transcriptions') {
        assert.match(body, /name="model"/);
        assert.match(body, /verbose_json/);
        if (state.asr === 'error') {
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end('{}');
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify(
            state.asr === 'empty'
              ? { text: '', segments: [{ start: 0, end: 1, no_speech_prob: 0.98 }] }
              : {
                  text: '您好我想了解一下家庭宽带的套餐',
                  language: 'zh',
                  duration: 3,
                  words: [
                    { word: '您好', start: 0, end: 0.5, confidence: 0.95 },
                    { word: '我想', start: 0.6, end: 1.0, confidence: 0.9 },
                    { word: '了解', start: 1.1, end: 1.5, confidence: 0.9 },
                    { word: '家庭宽带', start: 1.6, end: 2.2, confidence: 0.85 },
                    { word: '套餐', start: 2.3, end: 2.8, confidence: 0.9 },
                  ],
                },
          ),
        );
        return;
      }
      if (req.url === '/v1/chat/completions') {
        const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const system: string = payload.messages?.[0]?.content ?? '';
        const isScore = system.includes('评分教师');
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [
              {
                finish_reason: 'stop',
                message: {
                  content: isScore
                    ? JSON.stringify({
                        score: 82,
                        breakdown: [{ item: '需求确认', score: 84, comment: '问到了使用场景' }],
                        summary: '表达清晰，可继续追问预算。',
                        keyPoints: [
                          { point: '询问使用场景', hit: true },
                          { point: '确认预算', hit: false },
                        ],
                      })
                    : '您主要在家里几口人使用？平时看视频多还是打游戏多？',
                },
              },
            ],
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });
  return Object.assign(server, { state });
}

function multipart(fields: Record<string, string>, file: { name: string; mime: string; bytes: Buffer }) {
  const boundary = '----voicetest' + Date.now();
  const parts: Buffer[] = [];
  for (const [name, value] of Object.entries(fields))
    parts.push(
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`),
    );
  parts.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: ${file.mime}\r\n\r\n`,
    ),
    file.bytes,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  );
  return { body: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}

before(async () => {
  rootDir = await mkdtemp(join(tmpdir(), 'ola-voice-test-'));
  config = {
    production: false,
    host: '127.0.0.1',
    port: 4190,
    origin: 'http://127.0.0.1:4180',
    allowedOrigins: [],
    dataDir: rootDir,
    adminEmail: 'voice-root@test.local',
    adminPassword: password,
    sessionHours: 12,
  };
  fixture = startFixture();
  await new Promise<void>((resolve) => fixture.listen(0, '127.0.0.1', resolve));
  fixtureUrl = `http://127.0.0.1:${(fixture.address() as any).port}/v1`;
  store = await testDatabase(rootDir);
  db = await store.open();
  await initialize(db, config, { seed: seedFixture });
  app = await buildApp(db, config);
  admin = await login(config.adminEmail);
  const member = await request(admin, 'POST', '/api/tenants/fujian/members', {
    name: 'voice-learner',
    employeeNo: 'VOICE-1',
    department: '市场部',
    role: '学员',
    active: true,
  });
  assert.equal(member.statusCode, 200, member.body);
  const account = await request(admin, 'POST', `/api/tenants/fujian/members/${member.json().id}/account`, {
    email: 'voice-learner@test.local',
    password,
  });
  assert.equal(account.statusCode, 200, account.body);
  learner = await login('voice-learner@test.local');
});

after(async () => {
  await app.close();
  await db.close();
  await store.dispose();
  fixture.closeAllConnections();
  await new Promise<void>((resolve) => fixture.close(() => resolve()));
  await rm(rootDir, { recursive: true, force: true });
});

test('语音对练全链路：上传转写 + AI 回复 + TTS 播放 + 初评 + 删除录音', async () => {
  const provider = await request(admin, 'PUT', '/api/tenants/fujian/voice/provider', {
    ttsBaseUrl: fixtureUrl,
    ttsModel: 'tts-fixture',
    ttsVoice: 'Cherry',
    asrBaseUrl: fixtureUrl,
    asrModel: 'asr-fixture',
    apiKey: 'fixture-voice-key',
  });
  assert.equal(provider.statusCode, 200, provider.body);
  assert.equal((await request(learner, 'GET', '/api/tenants/fujian/voice/provider')).statusCode, 403);
  const stored = (
    await db.query('SELECT encrypted_key,tts_base_url FROM voice_provider_settings WHERE tenant_id=$1', [
      'fujian',
    ])
  ).rows[0];
  assert(!stored.encrypted_key.includes('fixture-voice-key'));

  const publicProvider = await request(admin, 'GET', '/api/tenants/fujian/voice/provider');
  assert.equal(publicProvider.json().tts.source, 'tenant');
  assert.equal(publicProvider.json().tts.adapter, 'openai-compatible');
  assert(!publicProvider.body.includes('fixture-voice-key'));

  const voices = await request(admin, 'GET', '/api/tenants/fujian/voice/voices');
  assert.ok(voices.json().voices.length > 0);

  const tested = await request(admin, 'POST', '/api/tenants/fujian/voice/test', {});
  assert.equal(tested.statusCode, 200, tested.body);
  assert.equal(tested.json().tts.ok, true);
  assert.equal(tested.json().asr.ok, true);

  const ai = await request(admin, 'PUT', '/api/tenants/fujian/ai/provider', {
    baseUrl: fixtureUrl,
    model: 'chat-fixture',
    apiKey: 'fixture-chat-key',
  });
  assert.equal(ai.statusCode, 200, ai.body);

  const course = await request(admin, 'POST', '/api/tenants/fujian/courses', {
    title: '语音对练验收课程',
    kind: 'train',
    category: '客户服务',
    status: 'published',
    publish: true,
    cover: '/assets/course-communication.webp',
    duration: 20,
    summary: '用于语音链路验收',
    lessons: [],
    knowledgeIds: [],
    trainingMode: '人机训练',
    role: '咨询家庭宽带的客户',
    objective: '确认使用场景与预算',
    rubric: '需求确认 40%；表达清晰 30%；方案匹配 30%',
    examPass: 80,
    examMinutes: 30,
    examAttempts: 3,
    version: 1,
  });
  assert.equal(course.statusCode, 200, course.body);
  const courseId = course.json().id;

  const started = await request(learner, 'POST', '/api/learn/training', { courseId, version: 1 });
  assert.equal(started.statusCode, 200, started.body);
  const sessionId = started.json().id;
  assert.equal(started.json().voiceEnabled, true);

  const { body, contentType } = multipart(
    { clientMessageId: 'voice-msg-1', durationMs: '3000' },
    { name: 'recording.webm', mime: 'audio/webm', bytes: audioBytes },
  );
  const upload = await app.inject({
    method: 'POST',
    url: `/api/learn/training/${sessionId}/utterances`,
    payload: body,
    headers: { cookie: learner.cookie, 'x-csrf-token': learner.csrf, 'content-type': contentType },
  });
  assert.equal(upload.statusCode, 200, upload.body);
  assert.equal(upload.json().transcript, '您好我想了解一下家庭宽带的套餐');
  assert.ok(upload.json().metrics.charsPerMinute > 0);
  assert.ok(upload.json().metrics.confidence > 0.8);
  assert.match(upload.json().audioUrl, /^\/api\/learn\/audio\//);

  // Same clientMessageId + same bytes is idempotent; different bytes conflict.
  const replay = await app.inject({
    method: 'POST',
    url: `/api/learn/training/${sessionId}/utterances`,
    payload: body,
    headers: { cookie: learner.cookie, 'x-csrf-token': learner.csrf, 'content-type': contentType },
  });
  assert.equal(replay.statusCode, 200, replay.body);
  assert.equal(replay.json().replayed, true);
  const different = multipart(
    { clientMessageId: 'voice-msg-1', durationMs: '3000' },
    { name: 'recording.webm', mime: 'audio/webm', bytes: Buffer.concat([audioBytes, Buffer.from([1])]) },
  );
  const conflictUpload = await app.inject({
    method: 'POST',
    url: `/api/learn/training/${sessionId}/utterances`,
    payload: different.body,
    headers: { cookie: learner.cookie, 'x-csrf-token': learner.csrf, 'content-type': different.contentType },
  });
  assert.equal(conflictUpload.statusCode, 409);

  const reply = await request(learner, 'POST', `/api/learn/training/${sessionId}/replies`, {
    messageId: 'voice-msg-1',
  });
  assert.equal(reply.statusCode, 200, reply.body);
  assert.match(reply.json().reply.text, /家里几口人/);
  assert.ok(reply.json().reply.audioUrl);
  const twice = await request(learner, 'POST', `/api/learn/training/${sessionId}/replies`, {
    messageId: 'voice-msg-1',
  });
  assert.equal(twice.json().reply.id, reply.json().reply.id);

  const audioUrl = reply.json().reply.audioUrl as string;
  const full = await app.inject({ method: 'GET', url: audioUrl, headers: { cookie: learner.cookie } });
  assert.equal(full.statusCode, 200);
  assert.equal(full.headers['content-type'], 'audio/mpeg');
  const ranged = await app.inject({
    method: 'GET',
    url: audioUrl,
    headers: { cookie: learner.cookie, range: 'bytes=0-2' },
  });
  assert.equal(ranged.statusCode, 206);
  assert.equal(ranged.rawPayload.length, 3);
  assert.match(String(ranged.headers['content-range']), /^bytes 0-2\/7$/);
  // 同企业其他学员不能读别人的音频
  const outsider = await request(admin, 'GET', audioUrl);
  assert.equal(outsider.statusCode, 404);

  const detail = await request(learner, 'GET', `/api/learn/training/${sessionId}`);
  const messages = detail.json().messages as { id: string; speaker: string; audioUrl: string | null }[];
  assert.equal(messages.length, 2);
  assert.equal(messages[0].speaker, 'learner');
  assert.equal(messages[1].speaker, 'ai');
  assert.ok(messages[1].audioUrl);
  assert(!JSON.stringify(detail.json()).includes('voice/fujian/'));

  const scored = await request(learner, 'POST', `/api/learn/training/${sessionId}/score`, {});
  assert.equal(scored.statusCode, 200, scored.body);
  const auto = scored.json().autoScore;
  assert.equal(auto.content.score, 82);
  assert.equal(auto.pronunciation, 90);
  assert.ok(auto.total > 0 && auto.total <= 100);
  assert.equal(auto.weights.content, 0.6);

  const usage = await request(admin, 'GET', '/api/tenants/fujian/usage');
  assert.ok(usage.json().items.length > 0);

  const purged = await request(learner, 'POST', `/api/learn/training/${sessionId}/recordings/purge`, {});
  assert.equal(purged.statusCode, 200, purged.body);
  assert.ok(purged.json().deleted >= 1);
  const afterPurge = await request(learner, 'GET', `/api/learn/training/${sessionId}`);
  assert.equal(afterPurge.json().messages[0].audioUrl, null);
  assert.equal(afterPurge.json().messages[0].transcript, '您好我想了解一下家庭宽带的套餐');
});

test('语音关闭时拒绝录音但保留键盘输入，训练结束后拒绝上传', async () => {
  const settings = await request(admin, 'GET', '/api/tenants/fujian/voice/settings');
  assert.equal(settings.statusCode, 200, settings.body);
  const current = settings.json() as Record<string, unknown>;
  const disabled = await request(admin, 'PUT', '/api/tenants/fujian/voice/settings', {
    ...current,
    enabled: false,
  });
  assert.equal(disabled.statusCode, 200, disabled.body);

  const courses = await request(admin, 'GET', '/api/tenants/fujian/courses');
  const course = (courses.json().items as { id: string; kind: string }[]).find((c) => c.kind === 'train')!;
  const started = await request(learner, 'POST', '/api/learn/training', { courseId: course.id, version: 1 });
  assert.equal(started.statusCode, 200, started.body);
  assert.equal(started.json().voiceEnabled, false);
  const sessionId = started.json().id;

  const { body, contentType } = multipart(
    { clientMessageId: 'voice-msg-closed', durationMs: '1000' },
    { name: 'recording.webm', mime: 'audio/webm', bytes: audioBytes },
  );
  const rejected = await app.inject({
    method: 'POST',
    url: `/api/learn/training/${sessionId}/utterances`,
    payload: body,
    headers: { cookie: learner.cookie, 'x-csrf-token': learner.csrf, 'content-type': contentType },
  });
  assert.equal(rejected.statusCode, 409);
  assert.equal(rejected.json().error.code, 'VOICE_DISABLED');

  const text = await request(learner, 'POST', `/api/learn/training/${sessionId}/messages`, {
    id: 'text-1',
    text: '你好',
  });
  assert.equal(text.statusCode, 200, text.body);

  await request(admin, 'PUT', '/api/tenants/fujian/voice/settings', { ...current, enabled: true });
  const finished = await request(learner, 'POST', `/api/learn/training/${sessionId}/finish`, {});
  assert.equal(finished.json().status, 'pending_review');
  const late = await app.inject({
    method: 'POST',
    url: `/api/learn/training/${sessionId}/utterances`,
    payload: body,
    headers: { cookie: learner.cookie, 'x-csrf-token': learner.csrf, 'content-type': contentType },
  });
  assert.equal(late.statusCode, 409);
});

test('权重校验、试听限流与密钥留空保留', async () => {
  const bad = await request(admin, 'PUT', '/api/tenants/fujian/voice/settings', {
    enabled: true,
    retentionDays: 90,
    autoPassScore: null,
    weights: { content: 0.5, pronunciation: 0.5, fluency: 0.5 },
    monthlyMinutes: 600,
  });
  assert.equal(bad.statusCode, 400);

  const preview = await request(admin, 'POST', '/api/tenants/fujian/voice/preview', { text: '试听文本' });
  assert.equal(preview.statusCode, 200, preview.body);
  assert.ok(preview.json().assetId);

  const before = (
    await db.query('SELECT encrypted_key FROM voice_provider_settings WHERE tenant_id=$1', ['fujian'])
  ).rows[0].encrypted_key;
  const keep = await request(admin, 'PUT', '/api/tenants/fujian/voice/provider', {
    ttsBaseUrl: fixtureUrl,
    ttsModel: 'tts-fixture-2',
    ttsVoice: 'Cherry',
  });
  assert.equal(keep.statusCode, 200, keep.body);
  const after = (
    await db.query('SELECT encrypted_key,tts_model FROM voice_provider_settings WHERE tenant_id=$1', [
      'fujian',
    ])
  ).rows[0];
  assert.equal(after.encrypted_key, before);
  assert.equal(after.tts_model, 'tts-fixture-2');
});

test('平台默认配置在租户未配置时生效，来源标记为 platform', async () => {
  const platformConfig: Config = {
    ...config,
    platformTts: {
      baseUrl: fixtureUrl,
      model: 'platform-tts',
      voice: 'alloy',
      format: 'mp3',
      speed: 1,
      volume: 1,
      apiKey: 'platform-key',
    },
    platformAsr: { baseUrl: fixtureUrl, model: 'platform-asr', language: 'zh', apiKey: 'platform-key' },
  };
  const platformApp = await buildApp(db, platformConfig);
  try {
    await db.query('DELETE FROM voice_provider_settings WHERE tenant_id=$1', ['fujian']);
    const res = await platformApp.inject({
      method: 'GET',
      url: '/api/tenants/fujian/voice/provider',
      headers: { cookie: admin.cookie },
    });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().tts.source, 'platform');
    assert.equal(res.json().asr.source, 'platform');
  } finally {
    await platformApp.close();
  }
});
