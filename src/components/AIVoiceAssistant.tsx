import React, { useEffect, useRef, useState } from 'react';
import {
  Bot,
  CheckCircle2,
  Loader2,
  Mic,
  Send,
  Sparkles,
  Square,
  Volume2,
  VolumeX,
  XCircle,
} from 'lucide-react';
import { apiRequest } from '../lib/api';

interface ExecutedAction {
  tool: string;
  label: string;
  ok: boolean;
  summary: string;
}

interface ChatItem {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  viaVoice?: boolean;
  failed?: boolean;
  actions?: ExecutedAction[];
  audioBase64?: string | null;
  createdAt: string;
}

interface AIVoiceAssistantProps {
  isSheikh: boolean;
  isTeam: boolean;
  aiEnabled: boolean;
  onActionsExecuted?: () => Promise<void> | void;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      const idx = dataUrl.indexOf(',');
      resolve(idx >= 0 ? dataUrl.slice(idx + 1) : dataUrl);
    };
    reader.onerror = () => reject(new Error('تعذر قراءة التسجيل الصوتي.'));
    reader.readAsDataURL(blob);
  });
}

export const AIVoiceAssistant: React.FC<AIVoiceAssistantProps> = ({
  isSheikh,
  isTeam,
  aiEnabled,
  onActionsExecuted,
}) => {
  const [messages, setMessages] = useState<ChatItem[]>([
    {
      id: 'welcome',
      role: 'assistant',
      text: isSheikh
        ? 'أهلاً بكم فضيلة الشيخ! أنا المساعد الصوتي التنفيذي للمنصة. يمكنك التحدث معي بالصوت أو الكتابة وسأنفذ أوامرك مباشرة على إعدادات المنصة والطلاب والمعلمين والحلقات والحضور والنقاط والأوراد.'
        : 'أهلاً بك! أنا المساعد الذكي للمنصة، يمكنك التحدث معي بالصوت أو الكتابة للاستشارة والمتابعة.',
      createdAt: new Date().toISOString(),
    },
  ]);
  const [prompt, setPrompt] = useState('');
  const [sending, setSending] = useState(false);
  const [recording, setRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [autoSpeak, setAutoSpeak] = useState(true);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const cancelRecordRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, sending]);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
      if (streamRef.current) streamRef.current.getTracks().forEach((t) => t.stop());
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
    };
  }, []);

  const stopAudioPlayback = () => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
      audioRef.current = null;
    }
    setPlayingId(null);
  };

  const playBase64Wav = (msgId: string, base64: string) => {
    stopAudioPlayback();
    try {
      const audio = new Audio(`data:audio/wav;base64,${base64}`);
      audioRef.current = audio;
      setPlayingId(msgId);
      audio.onended = () => setPlayingId(null);
      audio.onerror = () => setPlayingId(null);
      audio.play().catch(() => setPlayingId(null));
    } catch {
      setPlayingId(null);
    }
  };

  const handlePlayOrFetchTts = async (item: ChatItem) => {
    if (playingId === item.id) {
      stopAudioPlayback();
      return;
    }
    if (item.audioBase64) {
      playBase64Wav(item.id, item.audioBase64);
      return;
    }
    try {
      const res = await apiRequest<{ audioBase64: string }>('/api/ai/tts', {
        method: 'POST',
        body: JSON.stringify({ text: item.text }),
      });
      if (res.audioBase64) {
        setMessages((prev) =>
          prev.map((m) => (m.id === item.id ? { ...m, audioBase64: res.audioBase64 } : m))
        );
        playBase64Wav(item.id, res.audioBase64);
      }
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'تعذر تشغيل الصوت.');
    }
  };

  const isDisabledForUser = !aiEnabled && !isSheikh;

  const buildHistoryPayload = () => {
    const valid = messages.filter((m) => m.id !== 'welcome' && !m.failed && m.text.trim().length > 0);
    // Ensure alternating user -> assistant pairs starting with user
    const alternating: Array<{ role: 'user' | 'assistant'; text: string }> = [];
    for (const item of valid.slice(-8)) {
      if (alternating.length === 0 && item.role !== 'user') continue;
      const last = alternating[alternating.length - 1];
      if (last && last.role === item.role) {
        last.text = `${last.text}\n${item.text.trim()}`;
      } else {
        alternating.push({ role: item.role, text: item.text.trim() });
      }
    }
    return alternating;
  };

  const handleClearChat = () => {
    stopAudioPlayback();
    setLocalError(null);
    setMessages((prev) => prev.slice(0, 1));
  };

  const sendTextPrompt = async (textToSend: string) => {
    const clean = textToSend.trim();
    if (!clean || sending || isDisabledForUser) return;
    setLocalError(null);
    const historySnapshot = buildHistoryPayload();
    const userMsgId = `u_${Date.now()}`;
    const userMsg: ChatItem = {
      id: userMsgId,
      role: 'user',
      text: clean,
      createdAt: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, userMsg]);
    setPrompt('');
    setSending(true);

    try {
      const res = await apiRequest<{
        reply: string;
        actionsExecuted?: ExecutedAction[];
        audioBase64?: string | null;
      }>('/api/ai/ask', {
        method: 'POST',
        body: JSON.stringify({
          prompt: clean,
          history: historySnapshot,
          speakReply: autoSpeak,
        }),
      });

      const assistantMsg: ChatItem = {
        id: `a_${Date.now()}`,
        role: 'assistant',
        text: res.reply,
        actions: res.actionsExecuted || [],
        audioBase64: res.audioBase64 || null,
        createdAt: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, assistantMsg]);

      if (autoSpeak && res.audioBase64) {
        playBase64Wav(assistantMsg.id, res.audioBase64);
      }
      if ((res.actionsExecuted || []).some((a) => a.ok) && onActionsExecuted) {
        await onActionsExecuted();
      }
    } catch (err) {
      setMessages((prev) => prev.map((m) => (m.id === userMsgId ? { ...m, failed: true } : m)));
      setLocalError(err instanceof Error ? err.message : 'تعذر تنفيذ الطلب عبر المساعد الذكي.');
    } finally {
      setSending(false);
    }
  };

  const startVoiceRecording = async () => {
    if (isDisabledForUser) return;
    setLocalError(null);
    stopAudioPlayback();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setLocalError('المتصفح لا يدعم تسجيل الصوت أو لم يتم منح إذن الميكروفون.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;

      const preferredTypes = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'];
      const mimeType = preferredTypes.find((t) => MediaRecorder.isTypeSupported(t)) || '';
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);

      chunksRef.current = [];
      cancelRecordRef.current = false;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          chunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = async () => {
        if (timerRef.current) {
          window.clearInterval(timerRef.current);
          timerRef.current = null;
        }
        stream.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        setRecording(false);
        setRecordSeconds(0);

        if (cancelRecordRef.current) return;

        const actualMime = (recorder.mimeType || mimeType || 'audio/webm').split(';')[0];
        const blob = new Blob(chunksRef.current, { type: actualMime });
        if (blob.size < 400) {
          setLocalError('التسجيل الصوتي قصير جداً، حاول التحدث بوضوح.');
          return;
        }

        setSending(true);
        try {
          const base64 = await blobToBase64(blob);
          const res = await apiRequest<{
            transcript: string;
            reply: string;
            actionsExecuted?: ExecutedAction[];
            audioBase64?: string | null;
          }>('/api/ai/voice', {
            method: 'POST',
            body: JSON.stringify({
              audioBase64: base64,
              mimeType: actualMime,
              history: buildHistoryPayload(),
              speakReply: autoSpeak,
            }),
          });

          const userMsg: ChatItem = {
            id: `uv_${Date.now()}`,
            role: 'user',
            text: res.transcript,
            viaVoice: true,
            createdAt: new Date().toISOString(),
          };
          const assistantMsg: ChatItem = {
            id: `av_${Date.now() + 1}`,
            role: 'assistant',
            text: res.reply,
            actions: res.actionsExecuted || [],
            audioBase64: res.audioBase64 || null,
            createdAt: new Date().toISOString(),
          };

          setMessages((prev) => [...prev, userMsg, assistantMsg]);
          if (autoSpeak && res.audioBase64) {
            playBase64Wav(assistantMsg.id, res.audioBase64);
          }
          if ((res.actionsExecuted || []).some((a) => a.ok) && onActionsExecuted) {
            await onActionsExecuted();
          }
        } catch (err) {
          setLocalError(err instanceof Error ? err.message : 'تعذر معالجة الرسالة الصوتية.');
        } finally {
          setSending(false);
        }
      };

      mediaRecorderRef.current = recorder;
      recorder.start();
      setRecording(true);
      setRecordSeconds(0);
      timerRef.current = window.setInterval(() => {
        setRecordSeconds((s) => s + 1);
      }, 1000);
    } catch {
      setLocalError('يرجى السماح بالوصول إلى الميكروفون من إعدادات المتصفح.');
    }
  };

  const stopVoiceRecording = (cancel = false) => {
    cancelRecordRef.current = cancel;
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
  };

  const quickCommands = isSheikh
    ? [
        'اعرض لي ملخص المنصة والطلاب والحضور اليوم',
        'اعتمد جميع المعلمين المعلقين الآن',
        'افتح تسجيل الطلاب وأغلق وضع الصيانة',
        'أضف ماضي سورة يس غداً للطالب ...',
      ]
    : [
        'اقترح خطة مراجعة يومية لجزء عمّ',
        'ما أفضل طريقة لضبط المتشابهات أثناء التسميع؟',
      ];

  return (
    <div className="rounded-3xl border border-slate-100 bg-white p-5 sm:p-6 shadow-[0_10px_34px_-12px_rgba(15,23,42,0.08)] space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[#E1F4FD] text-[#0096D6]">
            <Bot className="h-6 w-6" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base sm:text-lg font-extrabold text-slate-900">
                المساعد الصوتي الذكي {isSheikh ? '(تحت أمر الشيخ الكامل)' : ''}
              </h3>
              <span
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                  aiEnabled || isSheikh ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'
                }`}
              >
                {aiEnabled || isSheikh ? 'مُفعّل وجاهز' : 'معطّل'}
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              {isSheikh
                ? 'تحدّث صوتياً أو اكتب أوامرك لتعديل إعدادات المنصة والطلاب والمعلمين والحضور والنقاط والأوراد فوراً.'
                : isTeam
                ? 'محادثة صوتية ونصية مع المساعد الذكي.'
                : 'تحدث صوتياً أو اكتب استفسارك للمساعد القرآني الذكي.'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {messages.length > 1 && (
            <button
              type="button"
              onClick={handleClearChat}
              className="rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-600 hover:bg-slate-50 whitespace-nowrap cursor-pointer"
            >
              مسح المحادثة
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              if (autoSpeak) stopAudioPlayback();
              setAutoSpeak((v) => !v);
            }}
            className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-bold transition whitespace-nowrap cursor-pointer ${
              autoSpeak ? 'bg-sky-50 text-[#0086BA] border border-sky-200' : 'bg-slate-100 text-slate-600'
            }`}
          >
            {autoSpeak ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
            {autoSpeak ? 'الرد الصوتي التلقائي: مُفعّل' : 'الرد الصوتي التلقائي: صامت'}
          </button>
        </div>
      </div>

      {isDisabledForUser && (
        <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-bold text-amber-900">
          المساعد الذكي معطّل حالياً من إعدادات المنصة. يمكن للشيخ المالك استخدامه دائماً أو إعادة تفعيله للطلاب والمعلمين.
        </div>
      )}

      {/* Quick Sheikh Commands */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-400 ml-1">
          <Sparkles className="h-3.5 w-3.5 text-[#0096D6]" />
          أوامر سريعة:
        </span>
        {quickCommands.map((cmd) => (
          <button
            key={cmd}
            type="button"
            disabled={isDisabledForUser}
            onClick={() => setPrompt(cmd)}
            className="rounded-xl border border-slate-200 bg-[#F8FAFC] px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:border-[#00A8E8] hover:bg-sky-50 disabled:opacity-50 cursor-pointer"
          >
            {cmd}
          </button>
        ))}
      </div>

      {localError && (
        <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-bold text-rose-800">
          {localError}
        </div>
      )}

      {/* Conversation Thread */}
      <div className="max-h-96 overflow-y-auto space-y-3 rounded-2xl border border-slate-100 bg-[#F8FAFC] p-4">
        {messages.map((m) => (
          <div
            key={m.id}
            className={`flex flex-col ${m.role === 'user' ? 'items-start' : 'items-end'}`}
          >
            <div
              className={`max-w-[88%] rounded-2xl px-4 py-3 text-xs sm:text-sm leading-relaxed shadow-2xs ${
                m.role === 'user'
                  ? m.failed
                    ? 'bg-rose-600 text-white'
                    : 'bg-[#00A8E8] text-white'
                  : 'bg-white border border-slate-200/80 text-slate-800'
              }`}
            >
              {m.viaVoice && (
                <div className="mb-1 inline-flex items-center gap-1 rounded-full bg-white/20 px-2 py-0.5 text-[10px] font-bold">
                  <Mic className="h-3 w-3" /> رسالة صوتية
                </div>
              )}
              <div className="whitespace-pre-wrap">{m.text}</div>
              {m.failed && (
                <div className="mt-1 text-[10px] font-bold text-rose-100">تعذر إرسال هذه الرسالة</div>
              )}

              {m.actions && m.actions.length > 0 && (
                <div className="mt-2.5 flex flex-wrap gap-1.5 border-t border-slate-100 pt-2">
                  {m.actions.map((act, idx) => (
                    <span
                      key={`${m.id}_act_${idx}`}
                      className={`inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] font-bold ${
                        act.ok
                          ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                          : 'bg-rose-50 text-rose-800 border border-rose-200'
                      }`}
                    >
                      {act.ok ? <CheckCircle2 className="h-3 w-3" /> : <XCircle className="h-3 w-3" />}
                      {act.label}: {act.summary}
                    </span>
                  ))}
                </div>
              )}

              {m.role === 'assistant' && (
                <div className="mt-2 flex items-center justify-end">
                  <button
                    type="button"
                    onClick={() => handlePlayOrFetchTts(m)}
                    className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-2.5 py-1 text-[11px] font-bold text-slate-700 hover:bg-sky-50 hover:text-[#0086BA] cursor-pointer"
                  >
                    {playingId === m.id ? (
                      <>
                        <Square className="h-3 w-3 fill-current" /> إيقاف الصوت
                      </>
                    ) : (
                      <>
                        <Volume2 className="h-3.5 w-3.5" /> استماع للرد
                      </>
                    )}
                  </button>
                </div>
              )}
            </div>
          </div>
        ))}

        {sending && (
          <div className="flex items-center gap-2 text-xs font-bold text-[#0086BA] px-2">
            <Loader2 className="h-4 w-4 animate-spin" />
            جاري المعالجة والتنفيذ...
          </div>
        )}
        <div ref={scrollEndRef} />
      </div>

      {/* Input & Voice Bar */}
      <div className="flex flex-wrap items-center gap-2">
        {recording ? (
          <div className="flex flex-1 items-center justify-between gap-3 rounded-2xl border-2 border-rose-400 bg-rose-50 px-4 py-2.5">
            <div className="flex items-center gap-2.5 text-rose-700">
              <span className="h-3 w-3 rounded-full bg-rose-600 animate-ping" />
              <span className="text-xs sm:text-sm font-extrabold">
                جاري تسجيل صوتك... ({String(Math.floor(recordSeconds / 60)).padStart(2, '0')}:
                {String(recordSeconds % 60).padStart(2, '0')})
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => stopVoiceRecording(true)}
                className="rounded-xl border border-rose-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                onClick={() => stopVoiceRecording(false)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-1.5 text-xs font-bold text-white hover:bg-rose-700 cursor-pointer"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
                إرسال الصوت
              </button>
            </div>
          </div>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              sendTextPrompt(prompt);
            }}
            className="flex flex-1 items-center gap-2"
          >
            <button
              type="button"
              disabled={sending || isDisabledForUser}
              onClick={startVoiceRecording}
              title="اضغط للتحدث بالصوت"
              className="inline-flex items-center gap-1.5 rounded-2xl bg-[#00A8E8] px-4 py-2.5 text-xs font-bold text-white shadow-xs hover:bg-[#0094CD] disabled:opacity-50 cursor-pointer shrink-0"
            >
              <Mic className="h-4 w-4" />
              تحدث صوتياً
            </button>
            <input
              type="text"
              placeholder={
                isDisabledForUser
                  ? 'المساعد الذكي معطّل حالياً من إدارة المنصة'
                  : isSheikh
                  ? 'اكتب أمرك للمساعد الذكي (مثال: اعتمد المعلمين، عدّل نقاط طالب، غيّر إعدادات المنصة)...'
                  : 'اكتب سؤالك للمساعد الذكي...'
              }
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              disabled={sending || isDisabledForUser}
              className="flex-1 min-w-[180px] rounded-2xl border border-slate-200 bg-[#F8FAFC] px-4 py-2.5 text-sm focus:border-[#00A8E8] focus:bg-white focus:outline-none disabled:opacity-60"
            />
            <button
              type="submit"
              disabled={sending || isDisabledForUser || !prompt.trim()}
              className="inline-flex items-center gap-1.5 rounded-2xl bg-emerald-700 px-4 py-2.5 text-xs font-bold text-white hover:bg-emerald-800 disabled:opacity-50 cursor-pointer shrink-0"
            >
              <Send className="h-4 w-4" />
              إرسال
            </button>
          </form>
        )}
      </div>
    </div>
  );
};
