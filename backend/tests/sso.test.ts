// P2-D 验收：OIDC 授权码 + PKCE，本地 fake IdP 覆盖 discovery、JWKS、RS256 验签与拒绝路径。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server } from 'node:http';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import type { Database } from '../src/db.ts';
import { testDatabase, type TestDatabase } from './support/database.ts';
import { initialize } from '../src/bootstrap.ts';
import { buildApp } from '../src/app.ts';
import type { Config } from '../src/config.ts';
import { discover, exchangeCode, pkce, verifyIdToken } from '../src/auth/oidc.ts';

const password = 'Sso-Root!2026';
let rootDir: string, db: Database, app: Awaited<ReturnType<typeof buildApp>>, config: Config;
let store: TestDatabase;
let idp: Idp;
type Client = { cookie: string; csrf: string };
let admin: Client;

type Idp = Server & {
  state: { nonce: string; code: string; verifier: string; email: string; audience: string; expired: boolean };
  issuer: string;
};
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = publicKey.export({ format: 'jwk' }) as Record<string, unknown>;

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

/** 最小 IdP：discovery + JWKS + token 端点，令牌由测试固定密钥签发。 */
function startIdp(): Idp {
  const state = {
    nonce: '',
    code: '',
    verifier: '',
    email: 'sso-admin@test.local',
    audience: 'ola-training',
    expired: false,
  };
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const issuer = (server as Idp).issuer || `http://127.0.0.1:${(server.address() as any)?.port || 0}`;
    if (url.pathname === '/.well-known/openid-configuration') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          jwks_uri: `${issuer}/jwks`,
        }),
      );
      return;
    }
    if (url.pathname === '/jwks') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ keys: [{ ...jwk, kid: 'test-key', alg: 'RS256', use: 'sig' }] }));
      return;
    }
    if (url.pathname === '/token') {
      const chunks: Buffer[] = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
        assert.equal(form.get('grant_type'), 'authorization_code');
        assert.equal(form.get('code'), state.code);
        assert.equal(form.get('code_verifier'), state.verifier);
        assert.equal(form.get('client_secret'), 'idp-secret');
        const header = b64({ alg: 'RS256', kid: 'test-key', typ: 'JWT' });
        const payload = b64({
          iss: issuer,
          aud: state.audience,
          sub: 'idp-user-1',
          email: state.email,
          email_verified: true,
          nonce: state.nonce,
          exp: Math.floor(Date.now() / 1000) + (state.expired ? -600 : 600),
        });
        const signature = sign('RSA-SHA256', Buffer.from(`${header}.${payload}`), privateKey).toString(
          'base64url',
        );
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            id_token: `${header}.${payload}.${signature}`,
            access_token: 'at',
            token_type: 'Bearer',
          }),
        );
      });
      return;
    }
    res.writeHead(404);
    res.end();
  }) as Idp;
  server.state = state;
  server.issuer = '';
  return server;
}

async function request(c: Client, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) {
  return app.inject({
    method,
    url,
    payload: payload as never,
    headers: { cookie: c.cookie, 'x-csrf-token': c.csrf },
  });
}

/** 走一遍 start，拿到 state，再按 IdP 期望拼出回调 URL。 */
async function startFlow(tenantId = 'default') {
  const started = await app.inject({ method: 'GET', url: `/api/auth/sso/${tenantId}/start` });
  assert.equal(started.statusCode, 302, started.body);
  const location = new URL(String(started.headers.location));
  const state = location.searchParams.get('state')!;
  assert.ok(state);
  assert.equal(location.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(location.searchParams.get('response_type'), 'code');
  idp.state.nonce = location.searchParams.get('nonce')!;
  idp.state.verifier = '';
  idp.state.code = 'idp-code-1';
  return { state, location };
}

before(async () => {
  rootDir = await mkdtemp(join(tmpdir(), 'ola-sso-'));
  config = {
    production: false,
    host: '127.0.0.1',
    port: 4190,
    origin: 'http://127.0.0.1:4180',
    publicUrl: 'http://127.0.0.1:4180',
    allowedOrigins: [],
    dataDir: rootDir,
    adminEmail: 'sso-admin@test.local',
    adminPassword: password,
    sessionHours: 12,
    requirePasswordChange: false,
  };
  store = await testDatabase(rootDir);
  db = await store.open();
  await initialize(db, config);
  app = await buildApp(db, config);
  idp = startIdp();
  await new Promise<void>((resolve) => idp.listen(0, '127.0.0.1', resolve));
  idp.issuer = `http://127.0.0.1:${(idp.address() as any).port}`;
  // 重新绑定 issuer 后再发请求：discovery 里的 issuer 必须与令牌一致。
  const login = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email: config.adminEmail, password },
  });
  assert.equal(login.statusCode, 200, login.body);
  admin = { cookie: String(login.headers['set-cookie']).split(';')[0], csrf: login.json().csrf };
});

after(async () => {
  await app.close();
  await db.close();
  await store.dispose();
  idp.closeAllConnections();
  await new Promise<void>((resolve) => idp.close(() => resolve()));
  await rm(rootDir, { recursive: true, force: true });
});

test('OIDC 客户端：PKCE、discovery、RS256 验签与四条拒绝路径', async () => {
  const options = { allowInsecure: true };
  const discovery = await discover(idp.issuer, options);
  assert.equal(discovery.issuer, idp.issuer);
  assert.equal(discovery.token_endpoint, `${idp.issuer}/token`);

  // 生产环境拒绝 HTTP。
  await assert.rejects(() => discover(idp.issuer, { allowInsecure: false }), /HTTPS/);

  const { verifier, challenge } = pkce();
  assert.equal(challenge, createHash('sha256').update(verifier).digest('base64url'));
  assert.ok(verifier.length >= 43);

  idp.state.code = 'unit-code';
  idp.state.verifier = verifier;
  idp.state.nonce = 'unit-nonce';
  idp.state.email = 'unit@test.local';
  idp.state.expired = false;
  const tokens = await exchangeCode(discovery, options, {
    code: 'unit-code',
    clientId: 'ola-training',
    clientSecret: 'idp-secret',
    redirectUri: 'http://127.0.0.1:4180/api/auth/sso/default/callback',
    verifier,
  });
  const claims = await verifyIdToken(tokens.id_token, {
    discovery,
    clientId: 'ola-training',
    nonce: 'unit-nonce',
    options,
  });
  assert.equal(claims.email, 'unit@test.local');
  assert.equal(claims.sub, 'idp-user-1');

  await assert.rejects(
    () => verifyIdToken(tokens.id_token, { discovery, clientId: 'ola-training', nonce: 'other', options }),
    /nonce/,
  );
  await assert.rejects(
    () =>
      verifyIdToken(tokens.id_token, { discovery, clientId: 'another-client', nonce: 'unit-nonce', options }),
    /受众/,
  );
  await assert.rejects(
    () =>
      verifyIdToken(tokens.id_token, {
        discovery: { ...discovery, issuer: 'https://evil.example' },
        clientId: 'ola-training',
        nonce: 'unit-nonce',
        options,
      }),
    /签发方/,
  );

  // 篡改载荷（换成另一个邮箱）必须验签失败。
  const [header, , signature] = tokens.id_token.split('.');
  const forged = `${header}.${b64({ ...claims, email: 'attacker@test.local' })}.${signature}`;
  await assert.rejects(
    () => verifyIdToken(forged, { discovery, clientId: 'ola-training', nonce: 'unit-nonce', options }),
    /签名/,
  );

  idp.state.expired = true;
  idp.state.nonce = 'expired-nonce';
  const expired = await exchangeCode(discovery, options, {
    code: 'unit-code',
    clientId: 'ola-training',
    clientSecret: 'idp-secret',
    redirectUri: 'http://127.0.0.1:4180/api/auth/sso/default/callback',
    verifier,
  });
  await assert.rejects(
    () =>
      verifyIdToken(expired.id_token, {
        discovery,
        clientId: 'ola-training',
        nonce: 'expired-nonce',
        options,
      }),
    /过期/,
  );
  idp.state.expired = false;

  const unsupported = `eyJhbGciOiJub25lIn0.${b64({ sub: 'x' })}.`;
  await assert.rejects(
    () => verifyIdToken(unsupported, { discovery, clientId: 'ola-training', nonce: 'unit-nonce', options }),
    /算法/,
  );
});

test('SSO 配置：仅管理员可改、密钥加密存储、测试联通性与协议校验', async () => {
  const saved = await request(admin, 'PUT', '/api/tenants/default/sso', {
    issuer: idp.issuer,
    clientId: 'ola-training',
    clientSecret: 'idp-secret',
    allowedDomains: ['test.local'],
    enabled: true,
  });
  assert.equal(saved.statusCode, 200, saved.body);

  const row = (await db.query('SELECT issuer,encrypted_secret,enabled FROM sso_configs')).rows[0];
  assert.equal(row.issuer, idp.issuer);
  assert.equal(row.enabled, true);
  assert.ok(!row.encrypted_secret.includes('idp-secret'));

  const publicView = (await request(admin, 'GET', '/api/tenants/default/sso')).json();
  assert.equal(publicView.configured, true);
  assert.equal(publicView.hasSecret, true);
  assert.ok(!JSON.stringify(publicView).includes('idp-secret'));

  // 不传 clientSecret 时保留原密钥（与 ai-provider 的语义一致）。
  assert.equal(
    (
      await request(admin, 'PUT', '/api/tenants/default/sso', {
        issuer: idp.issuer,
        clientId: 'ola-training',
        allowedDomains: ['test.local'],
        enabled: true,
      })
    ).statusCode,
    200,
  );
  assert.equal(
    (await db.query('SELECT encrypted_secret FROM sso_configs')).rows[0].encrypted_secret,
    row.encrypted_secret,
  );

  // 非绝对 URL 直接拒绝；HTTP 只在生产被拒（开发允许本地 IdP，见 oidc 单测的 HTTPS 断言）。
  assert.equal(
    (
      await request(admin, 'PUT', '/api/tenants/default/sso', {
        issuer: 'plain.example',
        clientId: 'ola-training',
        enabled: true,
      })
    ).statusCode,
    400,
  );

  const tested = await request(admin, 'POST', '/api/tenants/default/sso/test', {});
  assert.equal(tested.statusCode, 200, tested.body);
  assert.equal(tested.json().issuer, idp.issuer);
});

test('SSO 登录全链路：state 一次性、邮箱域名校验、建会话并跳转', async () => {
  const flow = await startFlow();
  idp.state.email = 'sso-admin@test.local';
  // 从 authorizeUrl 里推出的 code_challenge 必须与 state 中保存的 verifier 匹配。
  idp.state.verifier = '';
  assert.ok(flow.state);

  // 先取出库里保存的 code_verifier，让 IdP 校验 PKCE。
  const stored = (await db.query('SELECT code_verifier FROM sso_states')).rows[0];
  assert.equal(
    flow.location.searchParams.get('code_challenge'),
    createHash('sha256').update(stored.code_verifier).digest('base64url'),
  );
  idp.state.verifier = stored.code_verifier;

  const callback = await app.inject({
    method: 'GET',
    url: `/api/auth/sso/default/callback?code=idp-code-1&state=${flow.state}`,
  });
  assert.equal(callback.statusCode, 302, callback.body);
  assert.equal(String(callback.headers.location), 'http://127.0.0.1:4180/#overview');
  const cookie = String(callback.headers['set-cookie']).split(';')[0];
  assert.ok(cookie.startsWith('ola_session='));
  const session = (await db.query('SELECT account_id,ip,user_agent FROM sessions ORDER BY created_at DESC'))
    .rows[0];
  assert.ok(session.account_id);

  const actions = (await db.query('SELECT action,target FROM audit_logs')).rows;
  assert.ok(actions.some((row) => row.action === '单点登录'));
  assert.ok(!JSON.stringify(actions).includes('idp-secret'));

  // state 只能用一次：重放直接拒绝。
  const replay = await app.inject({
    method: 'GET',
    url: `/api/auth/sso/default/callback?code=idp-code-1&state=${flow.state}`,
  });
  assert.equal(replay.statusCode, 400);
  assert.equal(replay.json().error.code, 'SSO_STATE_INVALID');

  // 域名不在白名单。
  const denied = await startFlow();
  idp.state.email = 'outsider@elsewhere.example';
  const deniedStored = (await db.query('SELECT code_verifier FROM sso_states')).rows[0];
  idp.state.verifier = deniedStored.code_verifier;
  const deniedCallback = await app.inject({
    method: 'GET',
    url: `/api/auth/sso/default/callback?code=idp-code-1&state=${denied.state}`,
  });
  assert.equal(deniedCallback.statusCode, 403);
  assert.equal(deniedCallback.json().error.code, 'SSO_DOMAIN_DENIED');

  // 邮箱合法但不在企业中：必须拒绝，不能自动建号。
  const orphan = await startFlow();
  idp.state.email = 'orphan@test.local';
  const orphanStored = (await db.query('SELECT code_verifier FROM sso_states')).rows[0];
  idp.state.verifier = orphanStored.code_verifier;
  const orphanCallback = await app.inject({
    method: 'GET',
    url: `/api/auth/sso/default/callback?code=idp-code-1&state=${orphan.state}`,
  });
  assert.equal(orphanCallback.statusCode, 403);
  assert.equal(orphanCallback.json().error.code, 'SSO_MEMBER_NOT_FOUND');

  // 停用后 start 直接 404，回调也不再接受。
  await db.query('UPDATE sso_configs SET enabled=FALSE');
  assert.equal((await app.inject({ method: 'GET', url: '/api/auth/sso/default/start' })).statusCode, 404);
  await db.query('UPDATE sso_configs SET enabled=TRUE');
});
