import { connect as netConnect, type Socket } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import type { SmtpSettings } from '../config.ts';

/**
 * 最小 SMTP 客户端：只支持提交端口（587 STARTTLS / 465 直连 TLS / 25 明文）。
 * 不引入第三方库，是为了让 `pnpm verify` 在离线机器上仍可运行；功能范围也刻意保持窄：
 * 单收件人、纯文本正文、可选中继认证。
 */
export type SmtpMessage = { to: string; subject: string; text: string };

const SMTP_TIMEOUT_MS = 20000;

class LineReader {
  private buffer = '';
  private waiters: ((line: string) => void)[] = [];
  constructor(private socket: Socket) {
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      this.buffer += chunk;
      let index = this.buffer.indexOf('\n');
      while (index >= 0) {
        const line = this.buffer.slice(0, index).replace(/\r$/, '');
        this.buffer = this.buffer.slice(index + 1);
        this.waiters.shift()?.(line);
        index = this.buffer.indexOf('\n');
      }
    });
  }

  read(): Promise<string> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('SMTP 响应超时')), SMTP_TIMEOUT_MS);
      this.waiters.push((line) => {
        clearTimeout(timer);
        resolve(line);
      });
    });
  }
}

/** 读一条（可能多行的）响应，返回状态码与文本。 */
async function reply(reader: LineReader): Promise<{ code: number; text: string }> {
  let text = '';
  for (;;) {
    const line = await reader.read();
    text += (text ? '\n' : '') + line;
    const match = /^(\d{3})([ -])(.*)$/.exec(line);
    if (!match) throw new Error(`SMTP 响应格式不正确：${line.slice(0, 80)}`);
    if (match[2] === ' ') return { code: Number(match[1]), text };
  }
}

async function expect(reader: LineReader, ok: number[], step: string) {
  const value = await reply(reader);
  if (!ok.includes(value.code))
    throw new Error(`SMTP ${step} 失败（${value.code}）：${value.text.slice(0, 200)}`);
  return value;
}

function send(socket: Socket, line: string) {
  socket.write(`${line}\r\n`);
}

function encodeHeader(value: string) {
  // RFC 2047：非 ASCII 主题必须编码，否则部分中继会拒绝。
  return /^[\x20-\x7e]*$/.test(value)
    ? value
    : `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`;
}

function messageBody(from: string, message: SmtpMessage) {
  const lines = [
    `From: ${from}`,
    `To: ${message.to}`,
    `Subject: ${encodeHeader(message.subject)}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
  ];
  const encoded = Buffer.from(message.text, 'utf8').toString('base64');
  for (let i = 0; i < encoded.length; i += 76) lines.push(encoded.slice(i, i + 76));
  return lines.join('\r\n');
}

/** 纯文本邮件发送。失败抛出可读错误，调用方决定是否降级为 outbox 文件。 */
export async function sendMail(settings: SmtpSettings, message: SmtpMessage): Promise<void> {
  const socket = settings.secure
    ? tlsConnect({ host: settings.host, port: settings.port, servername: settings.host })
    : netConnect({ host: settings.host, port: settings.port });
  socket.setTimeout(SMTP_TIMEOUT_MS);
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', () => resolve());
    socket.once('error', reject);
    socket.once('timeout', () => reject(new Error('连接邮件服务超时')));
  });
  let active: Socket = socket;
  let reader = new LineReader(active);
  try {
    await expect(reader, [220], '连接');
    send(active, `EHLO ${settings.host}`);
    const ehlo = await expect(reader, [250], '握手');
    if (!settings.secure) {
      if (!/STARTTLS/i.test(ehlo.text)) throw new Error('邮件服务不支持 STARTTLS，为避免明文传输已中止');
      send(active, 'STARTTLS');
      await expect(reader, [220], 'STARTTLS');
      const secured = tlsConnect({ socket: active, servername: settings.host });
      await new Promise<void>((resolve, reject) => {
        secured.once('secureConnect', () => resolve());
        secured.once('error', reject);
      });
      active = secured;
      reader = new LineReader(active);
      send(active, `EHLO ${settings.host}`);
      await expect(reader, [250], 'TLS 握手');
    }
    if (settings.user && settings.pass) {
      send(active, 'AUTH LOGIN');
      await expect(reader, [334], 'AUTH 起始');
      send(active, Buffer.from(settings.user, 'utf8').toString('base64'));
      await expect(reader, [334], 'AUTH 用户名');
      send(active, Buffer.from(settings.pass, 'utf8').toString('base64'));
      await expect(reader, [235], 'AUTH 口令');
    }
    send(active, `MAIL FROM:<${settings.from}>`);
    await expect(reader, [250], 'MAIL FROM');
    send(active, `RCPT TO:<${message.to}>`);
    await expect(reader, [250, 251], 'RCPT TO');
    send(active, 'DATA');
    await expect(reader, [354], 'DATA');
    active.write(`${messageBody(settings.from, message)}\r\n.\r\n`);
    await expect(reader, [250], '发送正文');
    send(active, 'QUIT');
    await reply(reader).catch(() => ({ code: 0, text: '' }));
  } finally {
    active.end();
  }
}
