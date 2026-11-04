import { useEffect, useRef, useState } from 'react';
import { Loader2, Mic, RotateCcw, Square, Volume2 } from 'lucide-react';
import { useOnline } from './app-boundary';

/**
 * Push-to-talk recorder shared by the PC learner and the H5 app.
 *
 * Format negotiation matters: Chromium produces WebM/Opus, Safari (and iOS
 * WebView) only produces audio/mp4. If nothing is supported the component
 * renders a disabled button with the reason instead of failing at press time.
 */
export type VoiceClip = { blob: Blob; mime: string; durationMs: number };

export type VoiceMetrics = {
  charsPerMinute: number;
  pauseCount: number;
  fillerCount: number;
  confidence: number | null;
};

export const MAX_RECORDING_MS = 60000;

const MIME_CANDIDATES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];
export const extensionOf = (mime: string) =>
  mime.includes('mp4') ? 'mp4' : mime.includes('ogg') ? 'ogg' : 'webm';

type Support = { supported: boolean; mime: string; reason: string };

export function recorderSupport(): Support {
  const reason = '当前浏览器不支持录音，请使用键盘输入';
  if (typeof window === 'undefined') return { supported: false, mime: '', reason };
  if (!window.isSecureContext)
    return { supported: false, mime: '', reason: '当前访问方式不支持录音，请使用 HTTPS 访问或改用键盘输入' };
  if (!navigator.mediaDevices?.getUserMedia) return { supported: false, mime: '', reason };
  if (typeof MediaRecorder === 'undefined') return { supported: false, mime: '', reason };
  let mime = '';
  for (const type of MIME_CANDIDATES) {
    try {
      if (MediaRecorder.isTypeSupported(type)) {
        mime = type;
        break;
      }
    } catch {
      // Some WebViews throw instead of returning false.
    }
  }
  return mime ? { supported: true, mime, reason: '' } : { supported: false, mime: '', reason };
}

const NOTICE = '录音只用于本次练习的语音识别与评分，转写文字与评价会保存在训练记录中。';

export function VoiceRecorder({
  disabled = false,
  busy = false,
  retentionDays = 90,
  noticeId = 'default',
  onRecorded,
}: {
  disabled?: boolean;
  /** A previous upload is still in flight; recording stays locked. */
  busy?: boolean;
  retentionDays?: number;
  noticeId?: string;
  onRecorded: (clip: VoiceClip) => Promise<void> | void;
}) {
  const support = useRef<Support>(recorderSupport()).current;
  const online = useOnline();
  const noticeKey = `ola:voice-notice:${noticeId}`;
  const [notice, setNotice] = useState(() => {
    try {
      return localStorage.getItem(noticeKey) !== '1';
    } catch {
      return true;
    }
  });
  const [phase, setPhase] = useState<'idle' | 'starting' | 'recording' | 'saving'>('idle');
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState('');
  const [pending, setPending] = useState<VoiceClip | null>(null);

  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const chunks = useRef<Blob[]>([]);
  const startedAt = useRef(0);
  const timer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const held = useRef(false);
  const cancelled = useRef(false);
  const mounted = useRef(true);

  const teardown = () => {
    if (timer.current !== undefined) {
      clearInterval(timer.current);
      timer.current = undefined;
    }
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
    recorder.current = null;
    chunks.current = [];
  };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      cancelled.current = true;
      const active = recorder.current;
      if (active && active.state === 'recording') active.stop();
      teardown();
    };
  }, []);

  const deliver = async (clip: VoiceClip) => {
    setPhase('saving');
    setError('');
    try {
      await onRecorded(clip);
      if (mounted.current) setPending(null);
    } catch (failure) {
      // Keep the blob so the learner can retry without re-recording.
      if (mounted.current) {
        setPending(clip);
        setError((failure as Error).message || '上传失败，请重试');
      }
    } finally {
      if (mounted.current) setPhase('idle');
    }
  };

  const finish = () => {
    const active = recorder.current;
    const duration = Math.min(MAX_RECORDING_MS, Math.max(0, Date.now() - startedAt.current));
    const collected = chunks.current;
    teardown();
    if (mounted.current) {
      setPhase('idle');
      setElapsed(0);
    }
    if (cancelled.current) {
      cancelled.current = false;
      return;
    }
    const blob = new Blob(collected, { type: support.mime.split(';')[0] });
    if (!active || !blob.size) {
      if (mounted.current) setError('没有录到声音，请重试');
      return;
    }
    if (duration < 400) {
      if (mounted.current) setError('录音太短，请按住说话再松开');
      return;
    }
    void deliver({ blob, mime: blob.type || support.mime.split(';')[0], durationMs: duration });
  };

  const stop = () => {
    if (timer.current !== undefined) {
      clearInterval(timer.current);
      timer.current = undefined;
    }
    const active = recorder.current;
    if (active && active.state === 'recording') active.stop();
  };

  const start = async () => {
    if (!support.supported || disabled || busy || notice || phase !== 'idle') return;
    setError('');
    setPending(null);
    setPhase('starting');
    try {
      const media = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
      if (!mounted.current || !held.current) {
        media.getTracks().forEach((track) => track.stop());
        if (mounted.current) setPhase('idle');
        return;
      }
      stream.current = media;
      const active = new MediaRecorder(media, { mimeType: support.mime });
      chunks.current = [];
      active.ondataavailable = (event) => {
        if (event.data.size) chunks.current.push(event.data);
      };
      active.onstop = () => finish();
      active.onerror = () => {
        if (mounted.current) setError('录音中断，请重试');
        teardown();
        if (mounted.current) setPhase('idle');
      };
      recorder.current = active;
      startedAt.current = Date.now();
      active.start(250);
      setElapsed(0);
      setPhase('recording');
      timer.current = setInterval(() => {
        const ms = Date.now() - startedAt.current;
        if (mounted.current) setElapsed(ms);
        if (ms >= MAX_RECORDING_MS) stop();
      }, 200);
    } catch (failure) {
      const name = (failure as { name?: string }).name;
      setError(
        name === 'NotAllowedError'
          ? '麦克风权限被拒绝，请在浏览器或 App 中允许后重试，或使用键盘输入'
          : name === 'NotFoundError'
            ? '未检测到麦克风，请改用键盘输入'
            : '无法开始录音，请改用键盘输入',
      );
      teardown();
      setPhase('idle');
    }
  };

  const accept = () => {
    try {
      localStorage.setItem(noticeKey, '1');
    } catch {
      // Private mode: the notice simply reappears next time.
    }
    setNotice(false);
  };

  if (!support.supported)
    return (
      <div className="voice-recorder" role="group" aria-label="语音录音">
        <button type="button" className="voice-record-button" disabled aria-describedby="voice-unsupported">
          <Mic size={18} />
          按住说话
        </button>
        <p className="voice-hint" id="voice-unsupported">
          {support.reason}
        </p>
      </div>
    );

  const recording = phase === 'recording';
  // 离线时按住也没有意义：录音要先上传才能识别，禁用比让用户录完再失败更省事。
  const locked = disabled || busy || !online || phase === 'saving' || phase === 'starting';
  return (
    <div className="voice-recorder" role="group" aria-label="语音录音">
      {notice && (
        <div className="voice-notice" role="dialog" aria-label="录音说明">
          <strong>开始语音练习前请确认</strong>
          <p>{NOTICE}</p>
          <p>
            {retentionDays > 0
              ? `本次录音保留 ${retentionDays} 天后自动删除，转写文字会继续保留。`
              : '本次录音不保留，关闭页面后即删除。'}
            你可以在训练复盘页随时删除自己的录音。
          </p>
          <button type="button" className="voice-notice-accept" onClick={accept}>
            我已了解，开始录音
          </button>
        </div>
      )}
      <div className="voice-record-row">
        <button
          type="button"
          className={`voice-record-button ${recording ? 'recording' : ''}`}
          aria-pressed={recording}
          aria-describedby="voice-record-hint"
          disabled={locked && !recording}
          onPointerDown={(event) => {
            if (event.button !== undefined && event.button !== 0) return;
            event.currentTarget.setPointerCapture?.(event.pointerId);
            held.current = true;
            void start();
          }}
          onPointerUp={() => {
            held.current = false;
            stop();
          }}
          onPointerCancel={() => {
            held.current = false;
            stop();
          }}
          onKeyDown={(event) => {
            if (event.key !== ' ' && event.key !== 'Enter') return;
            event.preventDefault();
            if (event.repeat || held.current) return;
            held.current = true;
            void start();
          }}
          onKeyUp={(event) => {
            if (event.key !== ' ' && event.key !== 'Enter') return;
            event.preventDefault();
            held.current = false;
            stop();
          }}
          onContextMenu={(event) => event.preventDefault()}
        >
          {phase === 'saving' ? (
            <Loader2 className="spin" size={18} />
          ) : recording ? (
            <Square size={18} />
          ) : (
            <Mic size={18} />
          )}
          {phase === 'saving'
            ? '正在上传'
            : phase === 'starting'
              ? '正在开启麦克风'
              : recording
                ? `松开结束 ${(elapsed / 1000).toFixed(1)}s`
                : '按住说话'}
        </button>
        {recording && <span className="voice-record-timer">{(elapsed / 1000).toFixed(1)} / 60 秒</span>}
      </div>
      <p className="voice-hint" id="voice-record-hint" aria-live="polite">
        {error ||
          (!online
            ? '网络已断开，恢复连接后才能录音上传；可以先切换到键盘输入。'
            : recording
              ? '录音中，最长 60 秒，松开后自动上传识别。'
              : '按住按钮说话，松开后自动上传识别；也可以改用键盘输入。')}
      </p>
      {pending && !error && (
        <button
          type="button"
          className="voice-retry"
          disabled={phase === 'saving'}
          onClick={() => void deliver(pending)}
        >
          <RotateCcw size={14} />
          重新上传上次录音
        </button>
      )}
    </div>
  );
}

/** Server-side TTS clip. Range requests are handled by the browser's audio element. */
export function AudioClip({ src, label = '播放语音' }: { src: string; label?: string }) {
  return (
    <span className="voice-audio-wrap">
      <Volume2 size={15} />
      <audio className="voice-audio" controls preload="none" src={src} aria-label={label} />
    </span>
  );
}

export function VoiceMetricsLine({ metrics }: { metrics: VoiceMetrics | null | undefined }) {
  if (!metrics) return null;
  return (
    <ul className="voice-metrics">
      <li>语速 {Math.round(metrics.charsPerMinute)} 字/分</li>
      <li>停顿 {metrics.pauseCount} 次</li>
      <li>填充词 {metrics.fillerCount} 个</li>
      {metrics.confidence !== null && <li>识别置信度 {Math.round(metrics.confidence * 100)}%</li>}
    </ul>
  );
}
