import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Config } from './config.ts';
import { HttpError } from './errors.ts';

export type BlobRange = { start: number; end: number };

export type BlobStore = {
  kind: 's3' | 'local';
  put(key: string, bytes: Buffer, mime: string): Promise<void>;
  get(key: string, range?: BlobRange): Promise<{ bytes: Buffer; size: number; total: number }>;
  delete(key: string): Promise<void>;
  healthy(): Promise<boolean>;
};

/** 语音资产的本地目录实现：DATA_DIR/objects/{key}。生产无 S3 配置时也可用。 */
function localStore(config: Config): BlobStore {
  const root = join(config.dataDir, 'objects');
  const path = (key: string) => join(root, key);
  return {
    kind: 'local',
    async put(key, bytes) {
      const file = path(key);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, bytes);
    },
    async get(key, range) {
      let bytes: Buffer;
      try {
        bytes = await readFile(path(key));
      } catch {
        throw new HttpError(404, 'ASSET_NOT_FOUND', '音频文件不存在');
      }
      const total = bytes.length;
      if (!range) return { bytes, size: total, total };
      const start = Math.min(Math.max(0, range.start), total);
      const end = Math.min(range.end, total - 1);
      return { bytes: bytes.subarray(start, end + 1), size: end - start + 1, total };
    },
    async delete(key) {
      await rm(path(key), { force: true });
    },
    async healthy() {
      try {
        await mkdir(root, { recursive: true });
        return true;
      } catch {
        return false;
      }
    },
  };
}

function s3Store(
  config: Config,
  settings: {
    endpoint: string;
    region: string;
    bucket: string;
    accessKeyId: string;
    secretAccessKey: string;
    forcePathStyle: boolean;
  },
): BlobStore {
  /**
   * 这个模块只用到 SDK 的这四个方法与这几个响应字段，所以写成结构化类型，而不是 `input: any`：
   * 少传一个 Bucket、把 Key 拼成 key、读一个 SDK 根本不返回的字段，都会在这里编译不过。
   * SDK 本体仍然是懒加载的（只有类型是编译期擦除的），本地部署不用为它付启动成本。
   */
  type S3ObjectBody = { transformToByteArray(): Promise<Uint8Array> };
  type S3 = {
    putObject(input: {
      Bucket: string;
      Key: string;
      Body: Uint8Array;
      ContentType?: string;
    }): Promise<unknown>;
    getObject(input: {
      Bucket: string;
      Key: string;
      Range?: string;
    }): Promise<{ Body?: S3ObjectBody; ContentRange?: string }>;
    deleteObject(input: { Bucket: string; Key: string }): Promise<unknown>;
    headBucket(input: { Bucket: string }): Promise<unknown>;
  };
  let client: Promise<S3> | undefined;
  const open = () => {
    client ??= (async () => {
      // Loaded lazily so local deployments never pay the SDK's startup cost.
      const { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand, HeadBucketCommand } =
        await import('@aws-sdk/client-s3');
      const s3 = new S3Client({
        endpoint: settings.endpoint,
        region: settings.region,
        forcePathStyle: settings.forcePathStyle,
        credentials: { accessKeyId: settings.accessKeyId, secretAccessKey: settings.secretAccessKey },
      });
      return {
        putObject: (input) => s3.send(new PutObjectCommand(input)),
        getObject: (input) => s3.send(new GetObjectCommand(input)),
        deleteObject: (input) => s3.send(new DeleteObjectCommand(input)),
        headBucket: (input) => s3.send(new HeadBucketCommand(input)),
      } as S3;
    })();
    return client;
  };
  return {
    kind: 's3',
    async put(key, bytes, mime) {
      const s3 = await open();
      await s3.putObject({ Bucket: settings.bucket, Key: key, Body: bytes, ContentType: mime });
    },
    async get(key, range) {
      const s3 = await open();
      const response = await s3.getObject({
        Bucket: settings.bucket,
        Key: key,
        ...(range ? { Range: `bytes=${range.start}-${range.end}` } : {}),
      });
      const body = response.Body;
      // 没有响应体就是网关/SDK 出了问题。以前这里直接 .transformToByteArray()，抛的是 TypeError，
      // 到了错误处理器变成 500「服务处理失败」；现在是明确的 502，运维看日志不用猜。
      if (!body) throw new HttpError(502, 'STORAGE_EMPTY_BODY', '对象存储返回了没有正文的响应');
      const bytes = Buffer.from(await body.transformToByteArray());
      const total =
        Number(
          String(response.ContentRange ?? '')
            .split('/')
            .pop() || bytes.length,
        ) || bytes.length;
      return { bytes, size: bytes.length, total };
    },
    async delete(key) {
      const s3 = await open();
      await s3.deleteObject({ Bucket: settings.bucket, Key: key });
    },
    async healthy() {
      try {
        const s3 = await open();
        await s3.headBucket({ Bucket: settings.bucket });
        return true;
      } catch {
        return false;
      }
    },
  };
}

/** S3 兼容优先，配置不全时回退本地目录。 */
export function openBlobStore(config: Config): BlobStore {
  const endpoint = config.s3?.endpoint;
  const settings = config.s3;
  if (settings) return s3Store(config, settings);
  void endpoint;
  return localStore(config);
}

export const audioKey = (tenantId: string, sha256: string, ext: string) =>
  `voice/${tenantId}/${sha256.slice(0, 2)}/${sha256}.${ext}`;
