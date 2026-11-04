import { registerAdapter, type VoiceAdapter } from './provider.ts';

const openai = registerAdapter({
  id: 'openai-compatible',
  label: 'OpenAI 兼容通用',
  hosts: ['openai.com', 'azure.com'],
  defaultFormat: 'mp3',
  voices: [
    { id: 'alloy', label: 'alloy · 中性', language: 'zh', gender: 'neutral', tags: ['通用'] },
    { id: 'echo', label: 'echo · 男声', language: 'zh', gender: 'male', tags: ['通用'] },
    { id: 'fable', label: 'fable · 叙事', language: 'zh', gender: 'neutral', tags: ['讲述'] },
    { id: 'onyx', label: 'onyx · 低沉男声', language: 'zh', gender: 'male', tags: ['庄重'] },
    { id: 'nova', label: 'nova · 女声', language: 'zh', gender: 'female', tags: ['亲和'] },
    { id: 'shimmer', label: 'shimmer · 女声', language: 'zh', gender: 'female', tags: ['播报'] },
  ],
});

export default openai;

export const voiceCatalog = (adapters: VoiceAdapter[]) =>
  adapters.map((adapter) => ({
    providerId: adapter.id,
    label: adapter.label,
    voices: adapter.voices,
    defaultFormat: adapter.defaultFormat,
  }));
