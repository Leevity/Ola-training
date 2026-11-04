import { useEffect, useRef, useState } from 'react';
import { AudioLines, Loader2, Play, ShieldCheck } from 'lucide-react';
import * as api from './api';
import { Field } from './ui';

const WEIGHT_HINT = '内容、发音与流利度权重之和必须为 1；发音项在语音无法判断置信度时不计入总分。';

export function VoiceSettingsPanel({ onBusyChange }: { onBusyChange?: (busy: boolean) => void }) {
  const [provider, setProvider] = useState<api.VoiceProvider | null>(null);
  const [catalog, setCatalog] = useState<{ current: string; voices: api.VoiceVoice[] } | null>(null);
  const [settings, setSettings] = useState<api.VoiceSettings | null>(null);
  const [usage, setUsage] = useState<api.UsageSummary | null>(null);
  const [tts, setTts] = useState({ baseUrl: '', model: '', voice: '', format: 'mp3', speed: 1, volume: 1 });
  const [asr, setAsr] = useState({ baseUrl: '', model: '', language: 'zh' });
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [testResult, setTestResult] = useState('');
  const [previewUrl, setPreviewUrl] = useState('');
  const [forbidden, setForbidden] = useState(false);
  const previewText = useRef('您好，请问有什么可以帮您？');

  useEffect(() => {
    onBusyChange?.(busy || testing || previewing);
    return () => onBusyChange?.(false);
  }, [busy, testing, previewing, onBusyChange]);

  const load = async () => {
    const [nextProvider, nextSettings, nextUsage] = await Promise.all([
      api.voiceProvider(),
      api.voiceSettings(),
      api.usageSummary(),
    ]);
    setProvider(nextProvider);
    setSettings(nextSettings);
    setUsage(nextUsage);
    if (nextProvider.tts.baseUrl)
      setTts({
        baseUrl: nextProvider.tts.baseUrl,
        model: nextProvider.tts.model,
        voice: nextProvider.tts.voice,
        format: nextProvider.tts.format,
        speed: nextProvider.tts.speed,
        volume: nextProvider.tts.volume,
      });
    if (nextProvider.asr.baseUrl)
      setAsr({
        baseUrl: nextProvider.asr.baseUrl,
        model: nextProvider.asr.model,
        language: nextProvider.asr.language,
      });
    const voices = await api.voiceCatalog().catch(() => null);
    if (voices) setCatalog({ current: voices.current, voices: voices.voices });
  };

  useEffect(() => {
    let active = true;
    void load().catch((e) => {
      if (!active) return;
      setError((e as Error).message);
      setForbidden((e as api.ApiError).status === 403);
    });
    return () => {
      active = false;
    };
  }, []);

  if (forbidden) return <p className="notice">语音服务由企业管理员配置。内容作者可使用已配置的语音能力。</p>;
  if (!provider || !settings)
    return error ? (
      <div className="error-message" role="alert">
        {error}
      </div>
    ) : (
      <p role="status">正在读取语音服务配置…</p>
    );

  const sourceLabel = (source: api.VoiceSource) =>
    source === 'tenant' ? '企业自有配置' : source === 'platform' ? '平台默认配置' : '未配置';
  const saveProvider = async () => {
    setBusy(true);
    setError('');
    setMessage('');
    setTestResult('');
    try {
      await api.saveVoiceProvider({ ...tts, ...asr, ...(key.trim() ? { apiKey: key.trim() } : {}) });
      setKey('');
      await load();
      setMessage('语音服务配置已保存。点击「验证已保存配置」会发起一次真实合成与识别。');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const saveSettings = async (next: api.VoiceSettings) => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await api.saveVoiceSettings(next);
      setSettings(next);
      setMessage('语音与评分设置已保存。');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const test = async () => {
    setTesting(true);
    setError('');
    setTestResult('');
    try {
      const result = await api.testVoiceProvider();
      const parts = [
        result.tts.ok
          ? `语音合成成功 · ${result.tts.latencyMs ?? 0} ms · ${result.tts.bytes ?? 0} 字节`
          : `语音合成失败：${result.tts.reason || '未知原因'}`,
      ];
      if (result.asr)
        parts.push(
          result.asr.ok
            ? `语音识别成功 · ${result.asr.text || '（无文本）'}`
            : `语音识别失败：${result.asr.reason || '未知原因'}`,
        );
      setTestResult(parts.join('；'));
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setTesting(false);
    }
  };
  const preview = async () => {
    setPreviewing(true);
    setError('');
    try {
      const result = await api.previewVoice({
        text: previewText.current,
        ...(tts.voice ? { voice: tts.voice } : {}),
        speed: tts.speed,
      });
      setPreviewUrl(result.audioUrl);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPreviewing(false);
    }
  };
  const weight = (next: Partial<api.VoiceSettings['weights']>) =>
    saveSettings({ ...settings, weights: { ...settings.weights, ...next } });

  return (
    <section aria-label="语音服务配置" className="voice-settings">
      <h3 className="subheading">
        <AudioLines size={18} /> 语音服务配置
      </h3>
      <p className="muted">
        使用兼容 OpenAI 协议的语音合成（TTS）与识别（ASR）服务。密钥加密保存且不回显；
        未填写企业配置时使用平台默认服务。
      </p>
      <div className="voice-source">
        <span>当前来源：{sourceLabel(provider.tts.source)}</span>
        <span>合成适配器：{provider.tts.adapter || '未配置'}</span>
        <span>识别来源：{sourceLabel(provider.asr.source)}</span>
        {provider.platformAvailable && <span className="badge ready">平台已提供默认服务</span>}
      </div>
      {error && (
        <div className="error-message" role="alert">
          {error}
        </div>
      )}
      {message && (
        <p className="notice" role="status">
          {message}
        </p>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void saveProvider();
        }}
      >
        <fieldset disabled={busy || testing} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
          <h4 className="voice-heading">语音合成（TTS）</h4>
          <div className="form-grid">
            <Field label="接口地址">
              <input
                type="url"
                maxLength={500}
                placeholder="https://api.example.com/v1"
                value={tts.baseUrl}
                onChange={(e) => setTts((v) => ({ ...v, baseUrl: e.target.value }))}
              />
            </Field>
            <Field label="模型名称">
              <input
                maxLength={200}
                value={tts.model}
                onChange={(e) => setTts((v) => ({ ...v, model: e.target.value }))}
              />
            </Field>
            <Field
              label="音色"
              hint={
                catalog?.voices.length
                  ? '选择常用音色，或直接填写供应商音色 ID'
                  : '由供应商决定，请填写音色 ID'
              }
            >
              <input
                list="voice-voices"
                maxLength={200}
                value={tts.voice}
                onChange={(e) => setTts((v) => ({ ...v, voice: e.target.value }))}
              />
              <datalist id="voice-voices">
                {(catalog?.voices ?? []).map((voice) => (
                  <option key={voice.id} value={voice.id}>
                    {voice.label}（{voice.language}）
                  </option>
                ))}
              </datalist>
            </Field>
            <Field label="输出格式">
              <select value={tts.format} onChange={(e) => setTts((v) => ({ ...v, format: e.target.value }))}>
                {['mp3', 'wav', 'opus', 'aac', 'flac'].map((format) => (
                  <option key={format} value={format}>
                    {format}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="语速（0.5–2.0）">
              <input
                type="number"
                min="0.5"
                max="2"
                step="0.1"
                value={tts.speed}
                onChange={(e) => setTts((v) => ({ ...v, speed: Number(e.target.value) || 1 }))}
              />
            </Field>
            <Field label="音量（0–2.0）">
              <input
                type="number"
                min="0"
                max="2"
                step="0.1"
                value={tts.volume}
                onChange={(e) => setTts((v) => ({ ...v, volume: Number(e.target.value) || 1 }))}
              />
            </Field>
          </div>
          <h4 className="voice-heading">语音识别（ASR）</h4>
          <div className="form-grid">
            <Field label="接口地址">
              <input
                type="url"
                maxLength={500}
                placeholder="https://api.example.com/v1"
                value={asr.baseUrl}
                onChange={(e) => setAsr((v) => ({ ...v, baseUrl: e.target.value }))}
              />
            </Field>
            <Field label="模型名称">
              <input
                maxLength={200}
                value={asr.model}
                onChange={(e) => setAsr((v) => ({ ...v, model: e.target.value }))}
              />
            </Field>
            <Field label="识别语言">
              <input
                maxLength={20}
                value={asr.language}
                onChange={(e) => setAsr((v) => ({ ...v, language: e.target.value }))}
              />
            </Field>
            <Field label={provider.tts.hasKey ? '服务密钥（留空保留已保存密钥）' : '服务密钥'} wide>
              <input
                type="password"
                autoComplete="new-password"
                maxLength={4096}
                value={key}
                onChange={(e) => setKey(e.target.value)}
              />
            </Field>
          </div>
          <div className="settings-form-actions">
            <button className="button primary" type="submit" disabled={busy}>
              {busy ? <Loader2 className="spin" size={16} /> : <ShieldCheck size={16} />} 保存语音服务
            </button>
            <button
              className="button"
              type="button"
              disabled={testing || busy || !provider.tts.hasKey}
              onClick={() => void test()}
            >
              {testing ? <Loader2 className="spin" size={16} /> : null} 验证已保存配置
            </button>
          </div>
        </fieldset>
      </form>
      {testResult && (
        <p className="notice" role="status">
          {testResult}
        </p>
      )}
      {provider.tts.hasKey && (
        <div className="voice-preview">
          <Field label="试听文本">
            <input
              maxLength={200}
              defaultValue={previewText.current}
              onChange={(e) => {
                previewText.current = e.target.value;
              }}
            />
          </Field>
          <button className="button" type="button" disabled={previewing} onClick={() => void preview()}>
            {previewing ? <Loader2 className="spin" size={16} /> : <Play size={16} />} 生成试听
          </button>
          {previewUrl && <audio controls src={previewUrl} aria-label="语音试听" />}
          <small className="muted">试听不计入学员对练记录；每天最多 30 次。</small>
        </div>
      )}
      <h4 className="voice-heading">对练与评分设置</h4>
      <div className="form-grid">
        <Field label="语音对练">
          <select
            value={settings.enabled ? 'on' : 'off'}
            disabled={busy}
            onChange={(e) => void saveSettings({ ...settings, enabled: e.target.value === 'on' })}
          >
            <option value="on">开启：学员可按住说话对练</option>
            <option value="off">关闭：仅保留键盘输入</option>
          </select>
        </Field>
        <Field label="录音保留天数（0 表示不保留）">
          <input
            type="number"
            min="0"
            max="3650"
            step="1"
            defaultValue={settings.retentionDays}
            disabled={busy}
            onBlur={(e) => void saveSettings({ ...settings, retentionDays: Number(e.target.value) || 0 })}
          />
        </Field>
        <Field label="自动通过线（留空表示不提示）">
          <input
            type="number"
            min="0"
            max="100"
            step="1"
            defaultValue={settings.autoPassScore ?? ''}
            disabled={busy}
            onBlur={(e) =>
              void saveSettings({
                ...settings,
                autoPassScore:
                  e.target.value === '' ? null : Math.max(0, Math.min(100, Number(e.target.value))),
              })
            }
          />
        </Field>
        <Field label="月度语音额度（分钟）">
          <input
            type="number"
            min="0"
            max="100000"
            step="10"
            defaultValue={settings.monthlyMinutes}
            disabled={busy}
            onBlur={(e) => void saveSettings({ ...settings, monthlyMinutes: Number(e.target.value) || 0 })}
          />
        </Field>
      </div>
      <div className="weight-grid" aria-label="评分权重">
        {(['content', 'pronunciation', 'fluency'] as const).map((item) => (
          <Field key={item} label={{ content: '内容', pronunciation: '发音', fluency: '流利度' }[item]}>
            <input
              type="number"
              min="0"
              max="1"
              step="0.05"
              defaultValue={settings.weights[item]}
              disabled={busy}
              onBlur={(e) => void weight({ [item]: Number(e.target.value) })}
            />
          </Field>
        ))}
      </div>
      <p className="muted">{WEIGHT_HINT}</p>
      {usage && (
        <div className="voice-usage">
          <strong>本月用量</strong>
          <span>
            语音 {usage.voiceMinutes} / {usage.monthlyMinutes} 分钟
          </span>
          {usage.items.map((item) => (
            <span key={`${item.category}:${item.provider}:${item.model ?? ''}`}>
              {item.category.toUpperCase()} · {item.provider}
              {item.model ? ` / ${item.model}` : ''} · {item.count} 次
              {item.characters ? ` · ${item.characters} 字` : ''}
            </span>
          ))}
          {!usage.items.length && <span>本月暂无调用记录。</span>}
        </div>
      )}
    </section>
  );
}
