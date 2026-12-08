import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Image as ImageIcon, Send, Trash2, Users } from 'lucide-react';
import { apiRequest, formatArabicDateTime } from '../lib/api';

interface CommunityMessage {
  id: number;
  sender_kind: 'user' | 'team';
  sender_user_id: number | null;
  sender_role: 'sheikh' | 'teacher' | 'student' | 'team';
  sender_name: string;
  message_text: string;
  attachment_data: string | null;
  attachment_name: string | null;
  created_at: string;
}

interface CommunityChatPanelProps {
  currentUserId?: number | null;
  currentRole: 'sheikh' | 'teacher' | 'student' | 'team';
  realtimeTick: number;
}

const ROLE_BADGES: Record<string, { label: string; className: string }> = {
  sheikh: { label: 'فضيلة الشيخ', className: 'bg-amber-50 text-amber-800 border-amber-200/70' },
  teacher: { label: 'معلم', className: 'bg-emerald-50 text-emerald-700 border-emerald-200/70' },
  student: { label: 'طالب', className: 'bg-sky-50 text-[#0086BA] border-sky-200/70' },
  team: { label: 'الإدارة التقنية', className: 'bg-violet-50 text-violet-700 border-violet-200/70' },
};

export const CommunityChatPanel: React.FC<CommunityChatPanelProps> = ({
  currentUserId,
  currentRole,
  realtimeTick,
}) => {
  const [messages, setMessages] = useState<CommunityMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [text, setText] = useState('');
  const [attachment, setAttachment] = useState<{ data: string; name: string } | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadMessages = useCallback(async () => {
    try {
      const res = await apiRequest<{ messages: CommunityMessage[] }>('/api/community/messages');
      setMessages(res.messages || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل رسائل الجروب.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadMessages();
  }, [loadMessages, realtimeTick]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setError('يُسمح بإرفاق الصور فقط.');
      return;
    }
    if (file.size > 3 * 1024 * 1024) {
      setError('حجم الصورة يجب ألا يتجاوز 3 ميجابايت.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setAttachment({ data: reader.result, name: file.name });
        setError(null);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim() && !attachment) return;
    setSending(true);
    setError(null);
    try {
      await apiRequest('/api/community/messages', {
        method: 'POST',
        body: JSON.stringify({
          messageText: text.trim(),
          attachmentData: attachment?.data || null,
          attachmentName: attachment?.name || null,
        }),
      });
      setText('');
      setAttachment(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      await loadMessages();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إرسال الرسالة.');
    } finally {
      setSending(false);
    }
  };

  const handleDelete = async (id: number) => {
    try {
      await apiRequest(`/api/community/messages/${id}`, { method: 'DELETE' });
      await loadMessages();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حذف الرسالة.');
    }
  };

  const isModerator = currentRole === 'sheikh' || currentRole === 'team';

  return (
    <div className="rounded-3xl bg-white shadow-[0_8px_30px_-10px_rgba(15,23,42,0.06)] border border-slate-100/80 overflow-hidden flex flex-col h-[72vh] min-h-[480px]">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4 bg-white">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-[#E1F4FD] text-[#00A8E8]">
            <Users className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-base font-extrabold text-slate-900">جروب المنصة العام</h2>
            <p className="text-xs text-slate-500">مساحة تواصل تجمع الشيخ والمعلمين وجميع طلاب المنصة</p>
          </div>
        </div>
        <span className="rounded-full bg-[#F8FAFC] px-3 py-1 text-xs font-bold text-slate-600">
          {messages.length} رسالة
        </span>
      </div>

      {error && (
        <div className="mx-5 mt-3 rounded-2xl bg-rose-50 px-4 py-2.5 text-xs font-semibold text-rose-700">
          {error}
        </div>
      )}

      {/* Messages Area */}
      <div className="flex-1 overflow-y-auto p-5 space-y-3 bg-[#FAFDFE]">
        {loading ? (
          <div className="text-center text-sm text-slate-500 py-10">جاري تحميل المحادثة الجماعية...</div>
        ) : messages.length === 0 ? (
          <div className="text-center text-sm text-slate-400 py-14">
            لا توجد رسائل بعد. ابدأ التحية وشارك زملاءك ومعلميك!
          </div>
        ) : (
          messages.map((m) => {
            const isOwn =
              (currentRole === 'team' && m.sender_kind === 'team') ||
              (currentRole !== 'team' && m.sender_kind === 'user' && m.sender_user_id === currentUserId);
            const badge = ROLE_BADGES[m.sender_role] || ROLE_BADGES.student;

            return (
              <div key={m.id} className={`flex ${isOwn ? 'justify-start' : 'justify-end'}`}>
                <div
                  className={`max-w-[82%] sm:max-w-[70%] rounded-2xl px-4 py-3 shadow-2xs ${
                    isOwn
                      ? 'bg-[#00A8E8] text-white rounded-tr-sm'
                      : 'bg-white border border-slate-100 text-slate-800 rounded-tl-sm'
                  }`}
                >
                  <div className="flex items-center justify-between gap-3 mb-1.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className={`text-xs font-extrabold ${isOwn ? 'text-white' : 'text-slate-900'}`}>
                        {m.sender_name}
                      </span>
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                          isOwn ? 'bg-white/20 text-white border-white/30' : badge.className
                        }`}
                      >
                        {badge.label}
                      </span>
                    </div>
                    {(isOwn || isModerator) && (
                      <button
                        type="button"
                        onClick={() => handleDelete(m.id)}
                        title="حذف الرسالة"
                        className={`opacity-70 hover:opacity-100 cursor-pointer ${
                          isOwn ? 'text-white' : 'text-slate-400 hover:text-rose-600'
                        }`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>

                  {m.message_text && (
                    <p className="text-sm whitespace-pre-wrap leading-relaxed">{m.message_text}</p>
                  )}

                  {m.attachment_data && (
                    <img
                      src={m.attachment_data}
                      alt={m.attachment_name || 'صورة'}
                      className="mt-2 max-h-56 rounded-xl object-contain bg-black/5"
                    />
                  )}

                  <div
                    className={`mt-1.5 text-[10px] ${
                      isOwn ? 'text-sky-100' : 'text-slate-400'
                    }`}
                  >
                    {formatArabicDateTime(m.created_at)}
                  </div>
                </div>
              </div>
            );
          })
        )}
        <div ref={bottomRef} />
      </div>

      {/* Composer */}
      <form onSubmit={handleSend} className="border-t border-slate-100 bg-white p-4 space-y-2.5">
        {attachment && (
          <div className="flex items-center justify-between rounded-xl bg-[#F8FAFC] px-3 py-2 text-xs text-slate-600">
            <span className="truncate">صورة مرفقة: {attachment.name}</span>
            <button
              type="button"
              onClick={() => {
                setAttachment(null);
                if (fileInputRef.current) fileInputRef.current.value = '';
              }}
              className="text-rose-600 font-bold cursor-pointer"
            >
              إزالة
            </button>
          </div>
        )}
        <div className="flex items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            onChange={handleFileChange}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="rounded-xl border border-slate-200 bg-[#F8FAFC] p-2.5 text-slate-500 hover:text-[#00A8E8] cursor-pointer"
            title="إرفاق صورة"
          >
            <ImageIcon className="h-4 w-4" />
          </button>
          <input
            type="text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="اكتب رسالتك في جروب المنصة..."
            className="flex-1 rounded-xl border border-slate-200/80 bg-[#F8FAFC] px-4 py-2.5 text-sm focus:border-[#00A8E8] focus:bg-white focus:outline-none"
          />
          <button
            type="submit"
            disabled={sending || (!text.trim() && !attachment)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#00A8E8] px-5 py-2.5 text-xs font-bold text-white shadow-xs hover:bg-[#0094CD] disabled:opacity-50 cursor-pointer"
          >
            <Send className="h-4 w-4" />
            إرسال
          </button>
        </div>
      </form>
    </div>
  );
};
