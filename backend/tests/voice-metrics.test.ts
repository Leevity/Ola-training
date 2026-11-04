import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeMetrics, fluencyScore, pronunciationScore, totalScore } from '../src/voice/metrics.ts';
import type { Transcript } from '../src/voice/openai-compatible.ts';

/** Builds evenly spaced characters; `gaps` inserts a 500 ms pause *before* that character. */
function fixture(text: string, ms: number, gaps: number[] = [], confidence = 0.9): Transcript {
  const chars = [...text.replace(/\s/g, '')];
  const per = ms / 1000 / chars.length;
  let cursor = 0;
  const words = chars.map((char, index) => {
    if (gaps.includes(index)) cursor += 0.5;
    const start = cursor;
    cursor += per;
    return { word: char, start, end: cursor, confidence };
  });
  return { text, words, segments: [], durationMs: ms };
}

const phrase = (count: number) => '客'.repeat(count);

test('正常语速 200 字/分命中满分区间，过慢语速线性衰减', () => {
  const normal = computeMetrics(fixture(phrase(200), 60000), 60000);
  assert.ok(Math.abs(normal.charsPerMinute - 200) < 1.5, String(normal.charsPerMinute));
  assert.equal(fluencyScore(normal), 100);

  const slow = computeMetrics(fixture(phrase(90), 60000), 60000);
  assert.ok(Math.abs(slow.charsPerMinute - 90) < 1.5);
  const slowScore = fluencyScore(slow);
  assert.ok(slowScore > 50 && slowScore < 60, String(slowScore));
});

test('停顿次数与填充词密度分别扣分', () => {
  const paused = computeMetrics(fixture(phrase(200), 60000, [10, 30, 60, 90, 120, 150]), 60000);
  assert.equal(paused.pauseCount, 6);
  assert.ok(paused.pauseMs >= 3000, String(paused.pauseMs));
  assert.equal(fluencyScore(paused), 100 - 3 * 2);

  const text = '呃'.repeat(10) + phrase(90);
  const filled = computeMetrics({ ...fixture(text, 30000), text }, 30000);
  assert.equal(filled.fillerCount, 10);
  assert.equal(filled.charCount, 100);
  assert.ok(Math.abs(filled.fillerDensity - 0.1) < 0.001);
  const score = fluencyScore(filled);
  assert.ok(Math.abs(score - 85) < 0.5, String(score));
});

test('置信度缺失时发音项为 null，总分按剩余权重归一化', () => {
  const transcript: Transcript = {
    text: '你好',
    words: [
      { word: '你', start: 0, end: 0.4 },
      { word: '好', start: 0.5, end: 1.0 },
    ],
    segments: [],
    durationMs: 1000,
  };
  const metrics = computeMetrics(transcript, 1000);
  assert.equal(metrics.confidence, null);
  assert.equal(pronunciationScore(metrics), null);
  assert.equal(totalScore(90, null, 70), Math.round((90 * 0.6 + 70 * 0.2) / 0.8));
  assert.equal(totalScore(90, 80, 70), Math.round(90 * 0.6 + 80 * 0.2 + 70 * 0.2));
});

test('无词级时间戳时用 no_speech_prob 反推置信度', () => {
  const metrics = computeMetrics(
    { text: '你好', words: [], segments: [{ no_speech_prob: 0.2 }], durationMs: 1000 },
    1000,
  );
  assert.ok(Math.abs((metrics.confidence ?? 0) - 0.8) < 0.001);
  assert.equal(pronunciationScore(metrics), 80);
});
