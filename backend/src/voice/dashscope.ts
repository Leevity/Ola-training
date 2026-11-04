import { registerAdapter } from './provider.ts';

/**
 * 阿里云 DashScope 兼容模式：同为 OpenAI 协议，差异集中在音色清单与默认格式。
 * 只覆盖一个国内供应商，用来证明适配层不是"只支持 OpenAI"。
 */
export const dashscope = registerAdapter({
  id: 'dashscope',
  label: '阿里云百炼（DashScope 兼容模式）',
  hosts: ['dashscope.aliyuncs.com', 'dashscope-intl.aliyuncs.com'],
  defaultFormat: 'mp3',
  voices: [
    { id: 'Cherry', label: 'Cherry · 女声', language: 'zh', gender: 'female', tags: ['通用', '客服'] },
    { id: 'Serena', label: 'Serena · 女声', language: 'zh', gender: 'female', tags: ['播报'] },
    { id: 'Ethan', label: 'Ethan · 男声', language: 'zh', gender: 'male', tags: ['通用'] },
    { id: 'Chelsie', label: 'Chelsie · 女声', language: 'zh', gender: 'female', tags: ['亲和'] },
    { id: 'Dylan', label: 'Dylan · 男声', language: 'zh', gender: 'male', tags: ['少年'] },
    { id: 'Jada', label: 'Jada · 女声', language: 'zh', gender: 'female', tags: ['上海话'] },
  ],
});

export default dashscope;
