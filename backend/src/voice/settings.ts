import type { Queryable } from '../db.ts';
import { bad } from '../errors.ts';
import { DEFAULT_WEIGHTS, weightsValid, type ScoreWeights } from './metrics.ts';

export type VoiceSettings = {
  enabled: boolean;
  retentionDays: number;
  autoPassScore: number | null;
  weights: ScoreWeights;
  monthlyMinutes: number;
};

export const DEFAULT_VOICE_SETTINGS: VoiceSettings = {
  enabled: true,
  retentionDays: 90,
  autoPassScore: null,
  weights: DEFAULT_WEIGHTS,
  monthlyMinutes: 600,
};

const clampNumber = (value: unknown, fallback: number, min: number, max: number) =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : fallback;

/** `tenants.settings.voice` 的读取端对历史数据宽容，写入端严格校验。 */
export function parseVoiceSettings(raw: unknown): VoiceSettings {
  const value = (raw ?? {}) as Partial<VoiceSettings>;
  const weights = value.weights ?? DEFAULT_WEIGHTS;
  return {
    enabled: value.enabled !== false,
    retentionDays: Math.round(
      clampNumber(value.retentionDays, DEFAULT_VOICE_SETTINGS.retentionDays, 0, 3650),
    ),
    autoPassScore:
      typeof value.autoPassScore === 'number' && value.autoPassScore >= 0 && value.autoPassScore <= 100
        ? Math.round(value.autoPassScore)
        : null,
    weights: weightsValid({ ...DEFAULT_WEIGHTS, ...weights })
      ? { ...DEFAULT_WEIGHTS, ...weights }
      : DEFAULT_WEIGHTS,
    monthlyMinutes: Math.round(
      clampNumber(value.monthlyMinutes, DEFAULT_VOICE_SETTINGS.monthlyMinutes, 0, 100000),
    ),
  };
}

export async function readVoiceSettings(tx: Queryable, tenantId: string): Promise<VoiceSettings> {
  const row = (await tx.query('SELECT settings FROM tenants WHERE id=$1', [tenantId])).rows[0];
  return parseVoiceSettings(row?.settings?.voice);
}

export async function writeVoiceSettings(tx: Queryable, tenantId: string, settings: VoiceSettings) {
  if (!weightsValid(settings.weights)) throw bad('内容、发音与流利度权重之和必须为 1');
  await tx.query("UPDATE tenants SET settings=jsonb_set(settings,'{voice}',$2::jsonb,TRUE) WHERE id=$1", [
    tenantId,
    JSON.stringify(settings),
  ]);
}

export async function readSecuritySettings(tx: Queryable, tenantId: string) {
  const row = (await tx.query('SELECT settings FROM tenants WHERE id=$1', [tenantId])).rows[0];
  const value = (row?.settings?.security ?? {}) as { requireMfa?: boolean; mfaGraceDays?: number };
  return {
    requireMfa: value.requireMfa === true,
    mfaGraceDays: clampNumber(value.mfaGraceDays, 0, 0, 365),
  };
}
