/**
 * 上游 JSON 的收窄原语。语音识别、模型输出、外部集成服务返回的形状由对方决定，在类型上就是 unknown；
 * 以前每个读取点都写 `x: any`，于是拼错一个键名、少一层判空都静默通过，直到数据进库才被发现。
 * 这里只做一件事：把「未知」按各调用点原本就在写的规则（Array.isArray / typeof / Number.isFinite）
 * 收窄成可用形状，判定强度和原来逐字一致，只是收在一处、可以被读到一个地方。
 */

/** 对象且不是数组——数组不是「按键取值的记录」。 */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

/** 「按键取值的记录」这个形状的名字，免得调用点再写 Record<string, unknown> 或 any。 */
export type RecordValue = Record<string, unknown>;

/** 按键取值的入口：不是记录就当它没有字段，与原来 `value?.segments` 在 null 上得到 undefined 同效。 */
export const recordOf = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});

/** 是数组才展开，否则空数组——原来各处的 `Array.isArray(x) ? x : []`。 */
export const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** 只承认有限数字；NaN、Infinity、字符串数字一律 undefined，与原来 `Number.isFinite(x) ? x : undefined` 一致。 */
export const numberOf = (value: unknown): number | undefined =>
  Number.isFinite(value) ? (value as number) : undefined;

/** 只承认字符串；需要「数字也要」的调用点请显式 String(...)，别把两种意图混进一个 helper。 */
export const stringOf = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;
