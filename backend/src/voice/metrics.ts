import type { Transcript } from './openai-compatible.ts';

export type VoiceMetrics = {
  /** 有效字数 / 说话时长 × 60 */
  charsPerMinute: number;
  charCount: number;
  speakingMs: number;
  pauseCount: number;
  pauseMs: number;
  fillerCount: number;
  fillerDensity: number;
  confidence: number | null;
};

const FILLERS = ['呃', '啊', '嗯', '那个', '就是', '这个'];
const PAUSE_MS = 400;

const speakingWindow = (words: Transcript['words'], fallbackMs: number) => {
  const starts = words.map((w) => w.start).filter((v): v is number => Number.isFinite(v));
  const ends = words.map((w) => w.end).filter((v): v is number => Number.isFinite(v));
  if (!starts.length || !ends.length) return { start: 0, end: fallbackMs };
  return { start: Math.min(...starts), end: Math.max(...ends) };
};

/** 停顿时长按秒计；无词级时间戳时无法判断，返回 0。 */
export function computeMetrics(transcript: Transcript, durationMs: number): VoiceMetrics {
  const text = transcript.text ?? '';
  const charCount = [...text.replace(/\s/g, '')].length;
  const words = transcript.words ?? [];
  const window = speakingWindow(words, durationMs);
  const speakingMs = Math.max(0, Math.round((window.end - window.start) * 1000)) || durationMs;
  const charsPerMinute = speakingMs > 0 ? (charCount / speakingMs) * 60000 : 0;

  let pauseCount = 0,
    pauseMs = 0;
  const timed = words
    .filter((w) => Number.isFinite(w.start) && Number.isFinite(w.end))
    .sort((a, b) => (a.start as number) - (b.start as number));
  for (let i = 1; i < timed.length; i++) {
    const gap = ((timed[i].start as number) - (timed[i - 1].end as number)) * 1000;
    if (gap > PAUSE_MS) {
      pauseCount += 1;
      pauseMs += Math.round(gap);
    }
  }

  let fillerCount = 0;
  for (const filler of FILLERS) {
    // Remove longer fillers first so 「那个」 is not double counted as 「啊」-style noise.
    const matches = text.match(new RegExp(filler, 'g'));
    if (matches) fillerCount += matches.length;
  }
  const fillerDensity = charCount > 0 ? fillerCount / charCount : 0;

  const confidences = words.map((w) => w.confidence).filter((v): v is number => Number.isFinite(v));
  let confidence: number | null = null;
  if (confidences.length)
    confidence = Math.max(0, Math.min(1, confidences.reduce((s, v) => s + v, 0) / confidences.length));
  else if (transcript.segments?.length) {
    const probs = transcript.segments
      .map((s) => s.no_speech_prob)
      .filter((v): v is number => Number.isFinite(v));
    if (probs.length)
      confidence = Math.max(0, Math.min(1, 1 - probs.reduce((s, v) => s + v, 0) / probs.length));
  }

  return {
    charsPerMinute,
    charCount,
    speakingMs,
    pauseCount,
    pauseMs,
    fillerCount,
    fillerDensity,
    confidence,
  };
}

/** 语速 160–260 字/分得满分并线性衰减，每两次停顿扣 2 分，填充词密度超 5% 每 1% 扣 3 分。 */
export function fluencyScore(metrics: VoiceMetrics): number {
  let score: number;
  if (metrics.charsPerMinute <= 0) score = 0;
  else if (metrics.charsPerMinute < 160)
    score = Math.max(0, 100 - ((160 - metrics.charsPerMinute) / 160) * 100);
  else if (metrics.charsPerMinute > 260)
    score = Math.max(0, 100 - ((metrics.charsPerMinute - 260) / 260) * 100);
  else score = 100;
  score -= Math.floor(metrics.pauseCount / 2) * 2;
  if (metrics.fillerDensity > 0.05) score -= (metrics.fillerDensity - 0.05) * 100 * 3;
  return Math.max(0, Math.min(100, score));
}

export const pronunciationScore = (metrics: VoiceMetrics) =>
  metrics.confidence === null ? null : Math.round(metrics.confidence * 100);

export type ScoreWeights = { content: number; pronunciation: number; fluency: number };
export const DEFAULT_WEIGHTS: ScoreWeights = { content: 0.6, pronunciation: 0.2, fluency: 0.2 };

/** 缺失项按剩余权重归一化，不伪造分数。 */
export function totalScore(
  content: number,
  pronunciation: number | null,
  fluency: number,
  weights: ScoreWeights = DEFAULT_WEIGHTS,
) {
  const parts: [number, number][] = [
    [content, weights.content],
    [fluency, weights.fluency],
    ...(pronunciation === null ? [] : [[pronunciation, weights.pronunciation] as [number, number]]),
  ];
  const weight = parts.reduce((s, [, w]) => s + w, 0);
  if (weight <= 0) return 0;
  return Math.round(parts.reduce((s, [v, w]) => s + v * w, 0) / weight);
}

export function weightsValid(weights: ScoreWeights) {
  const total = weights.content + weights.pronunciation + weights.fluency;
  return (
    [weights.content, weights.pronunciation, weights.fluency].every(
      (v) => Number.isFinite(v) && v >= 0 && v <= 1,
    ) && Math.abs(total - 1) < 0.001
  );
}
