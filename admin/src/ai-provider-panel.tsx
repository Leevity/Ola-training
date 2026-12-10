import { useEffect, useState } from 'react';
import { Check, Loader2, Pencil, Plus, ShieldCheck, SlidersHorizontal, Trash2 } from 'lucide-react';
import * as api from './api';
import { Badge, Field } from './ui';

const SCENE_META: { scene: api.ModelScene; label: string; desc: string; toggleable?: boolean }[] = [
  { scene: 'authoring', label: 'AI 互动制课', desc: '课程大纲生成与 OpenMAIC 逐场景课件/讲解词生成' },
  { scene: 'question_gen', label: 'AI 智能出题', desc: '依据知识库自动组出 100 分考试试题与解析' },
  { scene: 'training_chat', label: '实战对练对话', desc: '训练课模拟客户/考核对象实时交互回复' },
  { scene: 'evaluation', label: '智能辅助评阅', desc: '语音对练初评及主观问答题/训练人工复核参考评分' },
  {
    scene: 'assistant_rag',
    label: 'ola 知识问答',
    desc: '基于员工授权资料归纳回答；关闭时自动退回纯原文片段检索',
    toggleable: true,
  },
];

type ChannelDraft = {
  id?: string;
  name: string;
  baseUrl: string;
  model: string;
  apiKey: string;
  isDefault: boolean;
  enabled: boolean;
};

export function AIProviderPanel({ onBusyChange }: { onBusyChange?: (busy: boolean) => void }) {
  const [settings, setSettings] = useState<api.AIProviderSettings | null>(null);
  const [router, setRouter] = useState<api.AIRouterState | null>(null);
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [key, setKey] = useState('');
  const [channelDraft, setChannelDraft] = useState<ChannelDraft | null>(null);
  const [routeDraft, setRouteDraft] = useState<
    Record<api.ModelScene, { channelId: string | null; enabled: boolean }>
  >({
    authoring: { channelId: null, enabled: true },
    question_gen: { channelId: null, enabled: true },
    training_chat: { channelId: null, enabled: true },
    evaluation: { channelId: null, enabled: true },
    assistant_rag: { channelId: null, enabled: true },
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [forbidden, setForbidden] = useState(false);

  const loadAll = async () => {
    const value = await api.aiProvider();
    setSettings(value);
    setBaseUrl(value.baseUrl || '');
    setModel(value.model || '');
    const routerRes = await api.aiRouter().catch(() => null);
    if (routerRes && Array.isArray(routerRes.channels) && routerRes.routes) {
      setRouter(routerRes);
      setRouteDraft(routerRes.routes);
    }
  };

  useEffect(() => {
    onBusyChange?.(busy);
    return () => onBusyChange?.(false);
  }, [busy, onBusyChange]);

  useEffect(() => {
    let active = true;
    loadAll().catch((e) => {
      if (active) {
        setError((e as Error).message);
        setForbidden((e as api.ApiError).status === 403);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  if (forbidden)
    return <p className="notice">模型服务由企业管理员配置。内容作者可使用配置好的制课与出题服务。</p>;

  return (
    <section aria-label="模型服务配置">
      <h3 className="subheading">
        <ShieldCheck size={18} /> 默认模型服务配置
      </h3>
      <p className="muted">
        使用兼容 OpenAI Chat Completions 的服务。填写 API 基础地址（通常以 /v1
        结尾）；密钥加密保存，页面不会回显。
      </p>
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
      {!settings && !error ? (
        <p role="status">正在读取配置…</p>
      ) : (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError('');
            setMessage('');
            try {
              await api.saveAIProvider({ baseUrl, model, ...(key.trim() ? { apiKey: key.trim() } : {}) });
              setKey('');
              await loadAll();
              setMessage('配置已保存。点击验证连接会发起一次真实模型请求。');
            } catch (err) {
              setError((err as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <fieldset disabled={busy} style={{ border: 0, padding: 0, margin: 0 }}>
            <div className="form-grid">
              <Field label="API 基础地址">
                <input
                  type="url"
                  required
                  maxLength={500}
                  placeholder="https://api.example.com/v1"
                  value={baseUrl}
                  onChange={(e) => {
                    setBaseUrl(e.target.value);
                    setMessage('');
                  }}
                />
              </Field>
              <Field label="模型名称">
                <input
                  required
                  maxLength={200}
                  placeholder="供应商提供的模型 ID"
                  value={model}
                  onChange={(e) => {
                    setModel(e.target.value);
                    setMessage('');
                  }}
                />
              </Field>
              <Field label={settings?.hasKey ? 'API 密钥（留空保留已保存密钥）' : 'API 密钥'} wide>
                <input
                  type="password"
                  autoComplete="new-password"
                  required={!settings?.hasKey}
                  maxLength={4096}
                  value={key}
                  onChange={(e) => setKey(e.target.value)}
                />
              </Field>
            </div>
            <div style={{ display: 'flex', gap: 10, margin: '16px 0' }}>
              <button className="button primary" type="submit">
                保存配置
              </button>
              <button
                className="button"
                type="button"
                disabled={
                  !settings?.configured ||
                  baseUrl !== settings.baseUrl ||
                  model !== settings.model ||
                  Boolean(key)
                }
                onClick={async () => {
                  setBusy(true);
                  setError('');
                  setMessage('');
                  try {
                    const result = await api.testAIProvider();
                    setMessage(`连接验证成功 · ${result.model} · ${result.latencyMs} ms`);
                  } catch (err) {
                    setError((err as Error).message);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                验证已保存配置
              </button>
            </div>
          </fieldset>
        </form>
      )}

      {router && (
        <>
          <div className="section-heading" style={{ marginTop: 24 }}>
            <div>
              <h3 className="subheading" style={{ margin: 0 }}>
                <SlidersHorizontal size={18} /> 多模型渠道池与场景路由（Model Router）
              </h3>
              <p className="muted">
                可按任务特点绑定不同模型（如推理模型生成大纲与试题、轻量低延迟模型跑实时对练与 ola 问答）。
                {router.platformAvailable ? `平台已提供默认兜底模型（${router.platformModel}）。` : ''}
              </p>
            </div>
            <button
              type="button"
              className="button"
              disabled={busy || Boolean(channelDraft)}
              onClick={() =>
                setChannelDraft({
                  name: '',
                  baseUrl: baseUrl || '',
                  model: '',
                  apiKey: '',
                  isDefault: router.channels.length === 0,
                  enabled: true,
                })
              }
            >
              <Plus size={16} /> 添加扩展渠道
            </button>
          </div>

          {channelDraft && (
            <form
              className="notice"
              style={{ marginBottom: 16 }}
              onSubmit={async (e) => {
                e.preventDefault();
                setBusy(true);
                setError('');
                setMessage('');
                try {
                  await api.saveAIChannel(
                    {
                      id: channelDraft.id,
                      name: channelDraft.name.trim(),
                      baseUrl: channelDraft.baseUrl.trim(),
                      model: channelDraft.model.trim(),
                      ...(channelDraft.apiKey.trim() ? { apiKey: channelDraft.apiKey.trim() } : {}),
                      isDefault: channelDraft.isDefault,
                      enabled: channelDraft.enabled,
                    },
                    !channelDraft.id,
                  );
                  setChannelDraft(null);
                  await loadAll();
                  setMessage('模型渠道已保存。');
                } catch (err) {
                  setError((err as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              <h4>{channelDraft.id ? '编辑模型渠道' : '新增模型渠道'}</h4>
              <div className="form-grid">
                <Field label="渠道备注名称 *">
                  <input
                    required
                    maxLength={80}
                    placeholder="例如：DeepSeek 推理渠道 / 轻量对话渠道"
                    value={channelDraft.name}
                    onChange={(e) => setChannelDraft({ ...channelDraft, name: e.target.value })}
                  />
                </Field>
                <Field label="模型 ID *">
                  <input
                    required
                    maxLength={200}
                    placeholder="例如：deepseek-chat / qwen-plus"
                    value={channelDraft.model}
                    onChange={(e) => setChannelDraft({ ...channelDraft, model: e.target.value })}
                  />
                </Field>
                <Field label="API 基础地址 *" wide>
                  <input
                    type="url"
                    required
                    maxLength={500}
                    placeholder="https://api.example.com/v1"
                    value={channelDraft.baseUrl}
                    onChange={(e) => setChannelDraft({ ...channelDraft, baseUrl: e.target.value })}
                  />
                </Field>
                <Field label={channelDraft.id ? 'API 密钥（留空保留原密钥）' : 'API 密钥 *'} wide>
                  <input
                    type="password"
                    autoComplete="new-password"
                    required={!channelDraft.id}
                    maxLength={4096}
                    value={channelDraft.apiKey}
                    onChange={(e) => setChannelDraft({ ...channelDraft, apiKey: e.target.value })}
                  />
                </Field>
              </div>
              <div style={{ display: 'flex', gap: 16, margin: '10px 0' }}>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={channelDraft.enabled}
                    onChange={(e) => setChannelDraft({ ...channelDraft, enabled: e.target.checked })}
                  />
                  启用该渠道
                </label>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={channelDraft.isDefault}
                    onChange={(e) => setChannelDraft({ ...channelDraft, isDefault: e.target.checked })}
                  />
                  设为组织默认渠道
                </label>
              </div>
              <div style={{ display: 'flex', gap: 10 }}>
                <button type="submit" className="button primary" disabled={busy}>
                  保存渠道
                </button>
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={() => setChannelDraft(null)}
                >
                  取消
                </button>
              </div>
            </form>
          )}

          {router.channels.length > 0 && (
            <div className="table-scroll" style={{ marginBottom: 16 }}>
              <table>
                <thead>
                  <tr>
                    <th>渠道名称</th>
                    <th>模型 ID</th>
                    <th>基础地址</th>
                    <th>状态</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {router.channels.map((ch) => (
                    <tr key={ch.id}>
                      <td>
                        <strong>{ch.name}</strong>
                        {ch.isDefault && <small>默认渠道</small>}
                      </td>
                      <td>{ch.model}</td>
                      <td className="muted">{ch.baseUrl}</td>
                      <td>
                        <Badge
                          status={ch.enabled ? 'ready' : 'archived'}
                          label={ch.enabled ? '已启用' : '已停用'}
                        />
                      </td>
                      <td>
                        <div className="row-actions">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={async () => {
                              setBusy(true);
                              setError('');
                              setMessage('');
                              try {
                                const res = await api.testAIChannel(ch.id);
                                setMessage(`渠道「${ch.name}」连通正常 · ${res.model} · ${res.latencyMs} ms`);
                              } catch (err) {
                                setError((err as Error).message);
                              } finally {
                                setBusy(false);
                              }
                            }}
                          >
                            测试
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              setChannelDraft({
                                id: ch.id,
                                name: ch.name,
                                baseUrl: ch.baseUrl,
                                model: ch.model,
                                apiKey: '',
                                isDefault: ch.isDefault,
                                enabled: ch.enabled,
                              })
                            }
                          >
                            <Pencil size={14} /> 编辑
                          </button>
                          <button
                            type="button"
                            className="muted-action"
                            disabled={busy}
                            onClick={async () => {
                              setBusy(true);
                              setError('');
                              setMessage('');
                              try {
                                await api.deleteAIChannel(ch.id);
                                await loadAll();
                                setMessage(`渠道「${ch.name}」已移除。`);
                              } catch (err) {
                                setError((err as Error).message);
                              } finally {
                                setBusy(false);
                              }
                            }}
                          >
                            <Trash2 size={14} /> 删除
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>业务场景</th>
                  <th>路由渠道</th>
                  <th>状态开关</th>
                </tr>
              </thead>
              <tbody>
                {SCENE_META.map(({ scene, label, desc, toggleable }) => {
                  const current = routeDraft[scene] || { channelId: null, enabled: true };
                  return (
                    <tr key={scene}>
                      <td>
                        <strong>{label}</strong>
                        <small>{desc}</small>
                      </td>
                      <td>
                        <select
                          aria-label={`${label}路由渠道`}
                          disabled={busy || !current.enabled}
                          value={current.channelId || ''}
                          onChange={(e) =>
                            setRouteDraft({
                              ...routeDraft,
                              [scene]: { ...current, channelId: e.target.value || null },
                            })
                          }
                        >
                          <option value="">跟随默认模型渠道</option>
                          {router.channels
                            .filter((ch) => ch.enabled)
                            .map((ch) => (
                              <option key={ch.id} value={ch.id}>
                                {ch.name}（{ch.model}）
                              </option>
                            ))}
                        </select>
                      </td>
                      <td>
                        {toggleable ? (
                          <label className="check-row">
                            <input
                              type="checkbox"
                              disabled={busy}
                              checked={current.enabled}
                              onChange={(e) =>
                                setRouteDraft({
                                  ...routeDraft,
                                  [scene]: { ...current, enabled: e.target.checked },
                                })
                              }
                            />
                            {current.enabled ? '启用 RAG 归纳' : '仅原文检索'}
                          </label>
                        ) : (
                          <span className="muted">始终开启</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div style={{ marginTop: 12 }}>
            <button
              type="button"
              className="button primary"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setError('');
                setMessage('');
                try {
                  await api.saveAIRoutes(
                    SCENE_META.map(({ scene }) => ({
                      scene,
                      channelId: routeDraft[scene]?.channelId ?? null,
                      enabled: routeDraft[scene]?.enabled !== false,
                    })),
                  );
                  await loadAll();
                  setMessage('场景模型路由已保存并立即生效。');
                } catch (err) {
                  setError((err as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              <Check size={16} /> 保存场景路由
            </button>
          </div>
        </>
      )}

      {busy && (
        <p role="status" className="muted">
          <Loader2 size={16} className="spin" />
          正在处理，请稍候…
        </p>
      )}
    </section>
  );
}
