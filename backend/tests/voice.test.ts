import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { Config } from '../src/config.ts';
import { synthesize, transcribe } from '../src/voice/openai-compatible.ts';
import type { AsrProvider, TtsProvider } from '../src/voice/provider.ts';

const config = { production: false, aiRequestTimeoutMs: 1500, dataDir: process.cwd() + '/data' } as Config;
const tts: TtsProvider = {
  baseUrl: 'http://127.0.0.1:1/v1',
  model: 'tts-only',
  voice: 'alloy',
  format: 'mp3',
  speed: 1,
  volume: 1,
  apiKey: 'fixture-only-key',
  source: 'tenant',
  adapter: 'openai-compatible',
};
const asr: AsrProvider = {
  baseUrl: 'http://127.0.0.1:1/v1',
  model: 'asr-only',
  language: 'zh',
  apiKey: 'fixture-only-key',
  source: 'tenant',
  adapter: 'openai-compatible',
};

const audio = {
  bytes: Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(64, 1)]),
  mime: 'audio/wav',
  ext: 'wav',
};

const provider = (baseUrl: string) => ({
  tts: { ...tts, baseUrl: baseUrl + '/v1' },
  asr: { ...asr, baseUrl: baseUrl + '/v1' },
});

test('TTS 返回字节流并按格式给出扩展名，429/500/超时/响应过大分类明确', async () => {
  let mode = 'ok';
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      if (mode === 'ok') {
        res.writeHead(200, { 'content-type': 'audio/mpeg' });
        res.end(Buffer.from([0xff, 0xfb, 0x90, 0x64, 1, 2, 3]));
        return;
      }
      if (mode === 'large') {
        res.writeHead(200, { 'content-type': 'audio/mpeg' });
        res.end(Buffer.alloc(17 * 1024 * 1024));
        return;
      }
      if (mode === 'slow') {
        res.writeHead(200, { 'content-type': 'audio/mpeg' });
        return;
      }
      res.writeHead(Number(mode), { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'fixture-private-upstream-text' } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const p = provider(base);
  try {
    const ok = await synthesize(config, p.tts, '连接验证');
    assert.equal(ok.mime, 'audio/mpeg');
    assert.equal(ok.ext, 'mp3');
    assert.ok(ok.bytes.length > 0);

    for (const [status, code] of [
      ['429', 'VOICE_RATE_LIMITED'],
      ['500', 'VOICE_UPSTREAM_UNAVAILABLE'],
      ['401', 'VOICE_AUTH_FAILED'],
    ] as const) {
      mode = status;
      await assert.rejects(
        () => synthesize(config, p.tts, 'fixture'),
        (error: any) => {
          assert.equal(error.code, code);
          assert(!error.message.includes('fixture-private-upstream-text'));
          return true;
        },
      );
    }
    mode = 'large';
    await assert.rejects(
      () => synthesize(config, p.tts, 'fixture'),
      (error: any) => error.code === 'VOICE_RESPONSE_TOO_LARGE',
    );
    mode = 'slow';
    await assert.rejects(
      () => synthesize(config, p.tts, 'fixture'),
      (error: any) => error.code === 'VOICE_TIMEOUT' && error.status === 504,
    );
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('ASR verbose_json 解析词级时间戳，无 words 时回落到 segments，高 no_speech_prob 转成低置信度', async () => {
  let payload: unknown = {
    text: '您好我想咨询宽带',
    language: 'zh',
    duration: 2.4,
    words: [
      { word: '您好', start: 0, end: 0.4, confidence: 0.92 },
      { word: '我想', start: 0.5, end: 0.9, confidence: 0.88 },
      { word: '咨询宽带', start: 1.0, end: 2.0, confidence: 0.81 },
    ],
  };
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(payload));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const p = provider(`http://127.0.0.1:${(server.address() as any).port}`);
  try {
    const words = await transcribe(config, p.asr, audio, 2400);
    assert.equal(words.text, '您好我想咨询宽带');
    assert.equal(words.words.length, 3);
    assert.equal(words.durationMs, 2400);

    payload = { text: '', segments: [{ start: 0, end: 1, text: '', no_speech_prob: 0.97 }] };
    const quiet = await transcribe(config, p.asr, audio, 1000);
    assert.equal(quiet.text, '');
    assert.equal(quiet.words.length, 0);
    assert.equal(quiet.segments[0].no_speech_prob, 0.97);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('ASR 401 与非法 JSON 都给出明确错误码', async () => {
  let mode = 'auth';
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      if (mode === 'auth') {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end('{}');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{not-json');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const p = provider(`http://127.0.0.1:${(server.address() as any).port}`);
  try {
    await assert.rejects(
      () => transcribe(config, p.asr, audio, 1000),
      (error: any) => error.code === 'VOICE_AUTH_FAILED',
    );
    mode = 'garbage';
    await assert.rejects(
      () => transcribe(config, p.asr, audio, 1000),
      (error: any) => error.code === 'VOICE_INVALID_RESPONSE',
    );
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
