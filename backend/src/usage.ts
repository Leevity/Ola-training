import { mkdir } from 'node:fs/promises';
import { HttpError } from './errors.ts';

/** 一次语音往返的可计量用量。记账在这里，配额拦截由 `assertVoiceQuota` 负责。 */
export type UsageEntry = {
  tenantId: string;
  category: 'llm' | 'tts' | 'asr';
  provider: string;
  model?: string | null;
  characters?: number;
  audioMs?: number;
  tokens?: number;
};

/** 已用语音分钟数（TTS + ASR），保留一位小数。 */
export async function monthlyVoiceMinutes(
  tx: { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> },
  tenantId: string,
) {
  const row = (
    await tx.query(
      `SELECT COALESCE(sum(audio_ms),0) AS ms FROM usage_events
       WHERE tenant_id=$1 AND category IN ('tts','asr') AND created_at>=date_trunc('month',now())`,
      [tenantId],
    )
  ).rows[0];
  return Math.round((Number(row?.ms || 0) / 60000) * 10) / 10;
}

/**
 * 超配额必须显式拒绝，不静默降级成文字模式：管理员关掉额度后学员会以为语音坏了。
 * `monthlyMinutes=0` 表示不限，便于试用期与内部环境。
 */
export async function assertVoiceQuota(
  tx: { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> },
  tenantId: string,
  monthlyMinutes: number,
) {
  if (monthlyMinutes <= 0) return;
  const used = await monthlyVoiceMinutes(tx, tenantId);
  if (used >= monthlyMinutes)
    throw new HttpError(429, 'VOICE_QUOTA_EXCEEDED', '本月语音额度已用完，请联系企业管理员');
}

export async function recordUsage(
  tx: { query: (sql: string, params?: unknown[]) => Promise<unknown> },
  entry: UsageEntry,
) {
  await tx.query(
    'INSERT INTO usage_events(tenant_id,category,provider,model,characters,audio_ms,tokens) VALUES($1,$2,$3,$4,$5,$6,$7)',
    [
      entry.tenantId,
      entry.category,
      entry.provider.slice(0, 100),
      entry.model?.slice(0, 200) ?? null,
      Math.max(0, Math.round(entry.characters ?? 0)),
      Math.max(0, Math.round(entry.audioMs ?? 0)),
      Math.max(0, Math.round(entry.tokens ?? 0)),
    ],
  );
}

export type UsageSummary = {
  category: string;
  provider: string;
  model: string | null;
  count: number;
  characters: number;
  audioMs: number;
  tokens: number;
};

export async function monthlyUsage(
  tx: { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> },
  tenantId: string,
) {
  const rows = (
    await tx.query(
      `SELECT category,provider,model,count(*)::int AS count,COALESCE(sum(characters),0)::int AS characters,
       COALESCE(sum(audio_ms),0)::int AS "audioMs",COALESCE(sum(tokens),0)::int AS tokens
       FROM usage_events WHERE tenant_id=$1 AND created_at>=date_trunc('month',now())
       GROUP BY category,provider,model ORDER BY category,provider`,
      [tenantId],
    )
  ).rows;
  const totals = { llm: 0, tts: 0, asr: 0 } as Record<string, number>;
  for (const row of rows) totals[row.category] = (totals[row.category] ?? 0) + Number(row.audioMs || 0);
  const voiceMinutes = Math.round(((totals.tts + totals.asr) / 60000) * 10) / 10;
  return { items: rows as UsageSummary[], voiceMinutes };
}

export async function ensureDataDir(dir: string) {
  await mkdir(dir, { recursive: true });
}
