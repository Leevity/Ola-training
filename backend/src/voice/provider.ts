import type { Queryable } from '../db.ts';
import type { Config } from '../config.ts';
import { HttpError } from '../errors.ts';
import { unsealSecret } from '../crypto.ts';

export type VoiceSource = 'tenant' | 'platform';

export type TtsProvider = {
  baseUrl: string;
  model: string;
  voice: string;
  format: string;
  speed: number;
  volume: number;
  apiKey: string;
  source: VoiceSource;
  adapter: string;
};

export type AsrProvider = {
  baseUrl: string;
  model: string;
  language: string;
  apiKey: string;
  source: VoiceSource;
  adapter: string;
};

export type VoiceProvider = { tts?: TtsProvider; asr?: AsrProvider };

/**
 * Adapter registry. Each adapter describes a protocol family; the OpenAI
 * compatible family covers OpenAI, DashScope compatible mode and most
 * self-hosted gateways. Tencent Cloud / iFlytek would register here.
 */
export type VoiceAdapter = {
  id: string;
  label: string;
  /** Hosts (suffix match) that belong to this adapter, used to infer a vendor from the base URL. */
  hosts: string[];
  voices: {
    id: string;
    label: string;
    language: string;
    gender: 'female' | 'male' | 'neutral';
    tags: string[];
  }[];
  defaultFormat: string;
};

const adapters = new Map<string, VoiceAdapter>();

export function registerAdapter(adapter: VoiceAdapter) {
  adapters.set(adapter.id, adapter);
}

export const listAdapters = () => [...adapters.values()];

export function adapterFor(baseUrl: string): string {
  let host = '';
  try {
    host = new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return 'openai-compatible';
  }
  for (const adapter of adapters.values())
    if (adapter.hosts.some((suffix) => host === suffix || host.endsWith('.' + suffix))) return adapter.id;
  return 'openai-compatible';
}

export const adapterVoices = (adapter: string) => adapters.get(adapter)?.voices ?? [];

/** Explicitly configured tenant row wins, platform environment variables are the fallback. */
export async function resolveVoiceProvider(
  db: Queryable,
  config: Config,
  tenantId: string,
): Promise<VoiceProvider> {
  const row = (await db.query('SELECT * FROM voice_provider_settings WHERE tenant_id=$1', [tenantId]))
    .rows[0];
  const result: VoiceProvider = {};
  if (row?.tts_base_url && row.tts_model && row.encrypted_key) {
    result.tts = {
      baseUrl: row.tts_base_url,
      model: row.tts_model,
      voice: row.tts_voice || 'alloy',
      format: row.tts_format || 'mp3',
      speed: Number(row.tts_speed ?? 1),
      volume: Number(row.tts_volume ?? 1),
      apiKey: await unsealSecret(config, tenantId, row.encrypted_key),
      source: 'tenant',
      adapter: adapterFor(row.tts_base_url),
    };
  }
  if (row?.asr_base_url && row.asr_model && row.encrypted_key) {
    result.asr = {
      baseUrl: row.asr_base_url,
      model: row.asr_model,
      language: row.asr_language || 'zh',
      apiKey: await unsealSecret(config, tenantId, row.encrypted_key),
      source: 'tenant',
      adapter: adapterFor(row.asr_base_url),
    };
  }
  if (!result.tts && config.platformTts) {
    result.tts = {
      ...config.platformTts,
      source: 'platform',
      adapter: adapterFor(config.platformTts.baseUrl),
    };
  }
  if (!result.asr && config.platformAsr) {
    result.asr = {
      ...config.platformAsr,
      source: 'platform',
      adapter: adapterFor(config.platformAsr.baseUrl),
    };
  }
  return result;
}

export function requireTts(provider: VoiceProvider): TtsProvider {
  if (!provider.tts) throw new HttpError(503, 'VOICE_NOT_CONFIGURED', '请先在管理端配置语音服务');
  return provider.tts;
}

export function requireAsr(provider: VoiceProvider): AsrProvider {
  if (!provider.asr) throw new HttpError(503, 'VOICE_NOT_CONFIGURED', '请先在管理端配置语音服务');
  return provider.asr;
}
