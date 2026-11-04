import { createServer, type Server } from 'node:http';

export async function startVoiceFixture() {
  const server = createServer(async (req, res) => {
    if (req.url?.endsWith('/audio/speech')) {
      res.writeHead(200, { 'content-type': 'audio/mpeg' });
      res.end(Buffer.from('ID3-e2e-audio'));
      return;
    }
    if (req.url?.endsWith('/audio/transcriptions')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ text: '这是端到端语音内容', language: 'zh', duration: 1 }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await listen(server);
  return { server, baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1` };
}

export async function startModelFixture(options: { failActions?: boolean } = {}) {
  let call = 0;
  const server = createServer(async (_req, res) => {
    call += 1;
    const content =
      call === 1
        ? JSON.stringify({
            courseTitle: 'E2E 课堂',
            languageDirective: '中文',
            outlines: [
              { id: 'intro', title: '介绍', type: 'slide', description: '介绍', keyPoints: ['要点'] },
            ],
          })
        : call === 2
          ? JSON.stringify({
              elements: [{ type: 'text', text: '课堂内容' }],
              background: { type: 'solid', color: '#ffffff' },
            })
          : options.failActions
            ? '{not-an-array}'
            : '[{"type":"text","content":"欢迎学习"}]';
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
  await listen(server);
  return { server, baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1`, calls: () => call };
}

function listen(server: Server) {
  return new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
}
