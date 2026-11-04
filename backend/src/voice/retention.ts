import type { Database } from '../db.ts';
import type { Config } from '../config.ts';
import { openBlobStore } from '../storage.ts';
import { randomUUID } from 'node:crypto';

const MAX_PER_RUN = 500;
const TTS_MAX_AGE_DAYS = 30;

/** 删除过期录音与 TTS 资产：保留转写与指标，只清掉音频本体。 */
export async function purgeExpiredAudio(
  db: Database,
  config: Config,
  log: (message: string) => void = console.info,
) {
  const expired = (
    await db.query<{ id: string; tenant_id: string; storage_key: string; kind: string }>(
      `SELECT id,tenant_id,storage_key,kind FROM audio_assets WHERE expires_at IS NOT NULL AND expires_at<=now() ORDER BY expires_at LIMIT $1`,
      [MAX_PER_RUN],
    )
  ).rows;
  const stale = (
    await db.query<{ id: string; tenant_id: string; storage_key: string; kind: string }>(
      `SELECT id,tenant_id,storage_key,kind FROM audio_assets WHERE kind='tts' AND created_at<=now()-($1||' days')::interval ORDER BY created_at LIMIT $2`,
      [String(TTS_MAX_AGE_DAYS), MAX_PER_RUN],
    )
  ).rows;
  const seen = new Set<string>();
  const targets = [...expired, ...stale].filter((asset) =>
    seen.has(asset.id) ? false : (seen.add(asset.id), true),
  );
  if (!targets.length) return { deleted: 0, remaining: 0 };
  const store = openBlobStore(config);
  let deleted = 0;
  for (const asset of targets) {
    await db.transaction(async (tx) => {
      await tx.query(
        'UPDATE training_messages SET audio_asset_id=NULL WHERE tenant_id=$1 AND audio_asset_id=$2',
        [asset.tenant_id, asset.id],
      );
      await tx.query('DELETE FROM audio_assets WHERE tenant_id=$1 AND id=$2', [asset.tenant_id, asset.id]);
      await tx.query('INSERT INTO audit_logs(id,tenant_id,actor_id,action,target) VALUES($1,$2,$3,$4,$5)', [
        randomUUID(),
        asset.tenant_id,
        'system',
        '清理过期录音',
        `${asset.kind} · ${asset.id.slice(0, 8)}`,
      ]);
    });
    await store.delete(asset.storage_key).catch(() => {});
    deleted++;
  }
  const remaining = Number(
    (
      await db.query(
        'SELECT count(*)::int AS n FROM audio_assets WHERE expires_at IS NOT NULL AND expires_at<=now()',
      )
    ).rows[0]?.n ?? 0,
  );
  if (deleted) log(`voice retention: deleted ${deleted} expired assets (${remaining} remaining)`);
  return { deleted, remaining };
}

/** 进程内定时任务，与制课 worker 同一模式；间隔默认 6 小时。 */
export function startRetentionJob(db: Database, config: Config, intervalMs = 6 * 3600 * 1000) {
  const run = () =>
    void purgeExpiredAudio(db, config).catch((error) => console.error('voice retention failed', error));
  const timer = setInterval(run, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
