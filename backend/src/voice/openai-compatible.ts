import { HttpError } from '../errors.ts';
import { listOf, numberOf, recordOf, stringOf } from '../json-value.ts';
import { voiceMessages, postOutbound } from '../outbound.ts';
import type { Config } from '../config.ts';
import type { AsrProvider, TtsProvider } from './provider.ts';

export type TranscriptWord = { word: string; start?: number; end?: number; confidence?: number };
export type TranscriptSegment = {
  start?: number;
  end?: number;
  text?: string;
  no_speech_prob?: number;
  avg_logprob?: number;
  words?: TranscriptWord[];
};
export type Transcript = {
  text: string;
  language?: string;
  durationMs: number;
  words: TranscriptWord[];
  segments: TranscriptSegment[];
};

const FORMAT_EXT: Record<string, string> = {
  mp3: 'mp3',
  wav: 'wav',
  opus: 'ogg',
  aac: 'aac',
  flac: 'flac',
  pcm: 'pcm',
};
export const ttsExtension = (format: string) => FORMAT_EXT[format] ?? 'mp3';
export const ttsMime = (format: string) =>
  ({ mp3: 'audio/mpeg', wav: 'audio/wav', opus: 'audio/ogg', aac: 'audio/aac', flac: 'audio/flac' })[
    format
  ] ?? 'audio/mpeg';

/** 单条录音上限；服务端兜底，防止客户端绕过 60 秒限制。 */
export const MAX_RECORDING_MS = 60000;
export const MAX_RECORDING_BYTES = 8 * 1024 * 1024;
export const MAX_RECORDING_MS_TOLERANCE = 65000;

export async function synthesize(config: Config, provider: TtsProvider, text: string) {
  const payload = JSON.stringify({
    model: provider.model,
    input: text,
    voice: provider.voice,
    response_format: provider.format,
    speed: provider.speed,
  });
  const response = await postOutbound(config, {
    baseUrl: provider.baseUrl,
    path: '/audio/speech',
    headers: { authorization: `Bearer ${provider.apiKey}`, 'content-type': 'application/json' },
    body: Buffer.from(payload),
    codePrefix: 'VOICE',
    label: '语音',
    messages: voiceMessages,
    maxResponseBytes: 16 * 1024 * 1024,
  });
  if (!response.bytes.length) throw new HttpError(502, 'VOICE_EMPTY_AUDIO', '语音服务未返回音频内容');
  return { bytes: response.bytes, mime: ttsMime(provider.format), ext: ttsExtension(provider.format) };
}

/** multipart/form-data 编码：不引入 glob 依赖，字段值由调用方保证无换行。 */
function multipart(fields: Record<string, string>, file: { name: string; mime: string; bytes: Buffer }) {
  const boundary = '----ola' + Math.random().toString(16).slice(2) + Date.now().toString(16);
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

export async function transcribe(
  config: Config,
  provider: AsrProvider,
  audio: { bytes: Buffer; mime: string; ext: string },
  durationMs?: number,
): Promise<Transcript> {
  const { body, contentType } = multipart(
    { model: provider.model, language: provider.language, response_format: 'verbose_json' },
    { name: `recording.${audio.ext}`, mime: audio.mime, bytes: audio.bytes },
  );
  const response = await postOutbound(config, {
    baseUrl: provider.baseUrl,
    path: '/audio/transcriptions',
    headers: { authorization: `Bearer ${provider.apiKey}`, 'content-type': contentType },
    body,
    codePrefix: 'VOICE',
    label: '语音',
    messages: voiceMessages,
    maxResponseBytes: 4 * 1024 * 1024,
  });
  let parsed: unknown;
  try {
    parsed = JSON.parse(response.bytes.toString('utf8'));
  } catch {
    throw new HttpError(502, 'VOICE_INVALID_RESPONSE', '语音识别服务未返回有效结果');
  }
  // 识别服务的响应形状由供应商决定：分段、词级时间戳、时长都可能缺席，逐字段收窄，缺就是 undefined。
  const value = recordOf(parsed);
  const wordOf = (raw: unknown): TranscriptWord => {
    const w = recordOf(raw);
    return {
      word: String(w.word ?? ''),
      start: numberOf(w.start),
      end: numberOf(w.end),
      confidence: numberOf(w.confidence),
    };
  };
  const segments: TranscriptSegment[] = listOf(value.segments).map((raw) => {
    const s = recordOf(raw);
    return {
      start: numberOf(s.start),
      end: numberOf(s.end),
      text: stringOf(s.text),
      no_speech_prob: numberOf(s.no_speech_prob),
      avg_logprob: numberOf(s.avg_logprob),
      words: Array.isArray(s.words) ? listOf(s.words).map(wordOf) : undefined,
    };
  });
  const words: TranscriptWord[] = Array.isArray(value.words)
    ? listOf(value.words).map(wordOf)
    : segments.flatMap((s) => s.words ?? []);
  const rawText = stringOf(value.text);
  const text =
    rawText === undefined
      ? segments
          .map((s) => s.text ?? '')
          .join('')
          .trim()
      : rawText.trim();
  const reportedDuration = numberOf(value.duration);
  const reported = reportedDuration === undefined ? undefined : reportedDuration * 1000;
  return {
    text,
    language: stringOf(value.language),
    durationMs: durationMs ?? reported ?? 0,
    words,
    segments,
  };
}
