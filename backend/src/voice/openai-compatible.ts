import { HttpError } from '../errors.ts';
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
  let value: any;
  try {
    value = JSON.parse(response.bytes.toString('utf8'));
  } catch {
    throw new HttpError(502, 'VOICE_INVALID_RESPONSE', '语音识别服务未返回有效结果');
  }
  const segments: TranscriptSegment[] = Array.isArray(value?.segments)
    ? value.segments.map((s: any) => ({
        start: Number.isFinite(s?.start) ? s.start : undefined,
        end: Number.isFinite(s?.end) ? s.end : undefined,
        text: typeof s?.text === 'string' ? s.text : undefined,
        no_speech_prob: Number.isFinite(s?.no_speech_prob) ? s.no_speech_prob : undefined,
        avg_logprob: Number.isFinite(s?.avg_logprob) ? s.avg_logprob : undefined,
        words: Array.isArray(s?.words)
          ? s.words.map((w: any) => ({
              word: String(w?.word ?? ''),
              start: Number.isFinite(w?.start) ? w.start : undefined,
              end: Number.isFinite(w?.end) ? w.end : undefined,
              confidence: Number.isFinite(w?.confidence) ? w.confidence : undefined,
            }))
          : undefined,
      }))
    : [];
  const words: TranscriptWord[] = Array.isArray(value?.words)
    ? value.words.map((w: any) => ({
        word: String(w?.word ?? ''),
        start: Number.isFinite(w?.start) ? w.start : undefined,
        end: Number.isFinite(w?.end) ? w.end : undefined,
        confidence: Number.isFinite(w?.confidence) ? w.confidence : undefined,
      }))
    : segments.flatMap((s) => s.words ?? []);
  const text =
    typeof value?.text === 'string'
      ? value.text.trim()
      : segments
          .map((s) => s.text ?? '')
          .join('')
          .trim();
  const reported = Number.isFinite(value?.duration) ? Number(value.duration) * 1000 : undefined;
  return {
    text,
    language: typeof value?.language === 'string' ? value.language : undefined,
    durationMs: durationMs ?? reported ?? 0,
    words,
    segments,
  };
}
