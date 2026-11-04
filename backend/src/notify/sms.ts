import { createHmac, randomUUID } from 'node:crypto';
import { request as httpsRequest } from 'node:https';
import type { SmsSettings } from '../config.ts';

/**
 * 阿里云短信（RPC 风格）直连实现：按官方签名规则手写，避免为一个接口引入 SDK。
 * 失败抛出可读错误；调用方记录日志但不阻塞主流程（找回密码还有邮件通道）。
 */
const percent = (value: string) =>
  encodeURIComponent(value).replace(/\+/g, '%20').replace(/\*/g, '%2A').replace(/%7E/g, '~');

export function aliyunSignature(secret: string, method: string, params: Record<string, string>) {
  const canonical = Object.keys(params)
    .sort()
    .map((key) => `${percent(key)}=${percent(params[key])}`)
    .join('&');
  const stringToSign = `${method}&${percent('/')}&${percent(canonical)}`;
  return createHmac('sha1', `${secret}&`).update(stringToSign).digest('base64');
}

export async function sendSms(
  settings: SmsSettings,
  phone: string,
  templateParam: Record<string, string>,
): Promise<void> {
  const endpoint = settings.endpoint || 'https://dysmsapi.aliyuncs.com/';
  const params: Record<string, string> = {
    AccessKeyId: settings.accessKeyId,
    Action: 'SendSms',
    Format: 'JSON',
    PhoneNumbers: phone,
    RegionId: 'cn-hangzhou',
    SignName: settings.signName,
    SignatureMethod: 'HMAC-SHA1',
    SignatureNonce: randomUUID(),
    SignatureVersion: '1.0',
    TemplateCode: settings.templateCode,
    TemplateParam: JSON.stringify(templateParam),
    Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    Version: '2017-05-25',
  };
  params.Signature = aliyunSignature(settings.accessKeySecret, 'POST', params);
  const body = Object.entries(params)
    .map(([key, value]) => `${percent(key)}=${percent(value)}`)
    .join('&');
  const url = new URL(endpoint);
  const payload = await new Promise<string>((resolve, reject) => {
    const request = httpsRequest(
      url,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'content-length': Buffer.byteLength(body),
        },
        timeout: 15000,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        response.on('error', () => reject(new Error('短信服务响应中断')));
      },
    );
    request.on('timeout', () => request.destroy(new Error('短信服务响应超时')));
    request.on('error', () => reject(new Error('无法连接短信服务')));
    request.end(body);
  });
  let parsed: { Code?: string; Message?: string } | null;
  try {
    parsed = JSON.parse(payload) as { Code?: string; Message?: string };
  } catch {
    parsed = null;
  }
  if (parsed?.Code !== 'OK') throw new Error(`短信发送失败：${parsed?.Message || '响应格式不正确'}`);
}
