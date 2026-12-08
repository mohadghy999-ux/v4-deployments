import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCheck,
  ImagePlus,
  Lock,
  MessageSquarePlus,
  RotateCcw,
  Search,
  Send,
  ShieldAlert,
  X,
} from 'lucide-react';
import { apiRequest, formatArabicDateTime } from '../lib/api';
import type { SupportAttachment, SupportConversation, SupportMessage, UserRole } from '../types';

interface SupportChatPanelProps {
  role: UserRole;
  realtimeTick: number;
  preselectedStudentId?: number | null;
}

interface InternalNote {
  id: number;
  author_label: string;
  note: string;
  created_at: string;
}

export const SupportChatPanel: React.FC<SupportChatPanelProps> = ({
  role,
  realtimeTick,
}) => {
  const isStaff = role === 'team' || role === 'sheikh';
  const [conversations, setConversations] = useState<SupportConversation[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [selectedConv, setSelectedConv] = useState<SupportConversation | null>(null);
  const [messages, setMessages] = useState<SupportMessage[]>([]);
  const [internalNotes, setInternalNotes] = useState<InternalNote[]>([]);
  const [statusFilter, setStatusFilter] = useState<'all' | 'unread' | 'open' | 'resolved'>('all');
  const [searchQuery, setSearchQuery] = useState('');

  // Compose state
  const [replyBody, setReplyBody] = useState('');
  const [attachments, setAttachments] = useState<SupportAttachment[]>([]);
  const [noteInput, setNoteInput] = useState('');
  const [assigneeInput, setAssigneeInput] = useState('');

  // New conversation modal state (Student)
  const [showNewModal, setShowNewModal] = useState(false);
  const [newSubject, setNewSubject] = useState('');
  const [newBody, setNewBody] = useState('');
  const [newAtts, setNewAtts] = useState<SupportAttachment[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const messagesEndRef = useRef<HTMLDivElement>(null);

  const loadConversations = useCallback(async () => {
    try {
      const qs = isStaff
        ? `?status=${encodeURIComponent(statusFilter)}&search=${encodeURIComponent(searchQuery)}`
        : '';
      const data = await apiRequest<{ conversations: SupportConversation[] }>(
        `/api/support/conversations${qs}`
      );
      setConversations(data.conversations);
      if (!selectedId && data.conversations.length > 0) {
        setSelectedId(data.conversations[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل المحادثات.');
    }
  }, [isStaff, statusFilter, searchQuery, selectedId]);

  const loadThread = useCallback(async (convId: number) => {
    try {
      const data = await apiRequest<{
        conversation: SupportConversation;
        messages: SupportMessage[];
        internalNotes: InternalNote[];
      }>(`/api/support/conversations/${convId}`);
      setSelectedConv(data.conversation);
      setMessages(data.messages);
      setInternalNotes(data.internalNotes || []);
      setAssigneeInput(data.conversation.assigned_to || '');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل الرسائل.');
    }
  }, []);

  useEffect(() => {
    loadConversations();
  }, [loadConversations, realtimeTick]);

  useEffect(() => {
    if (selectedId) {
      loadThread(selectedId);
    } else {
      setSelectedConv(null);
      setMessages([]);
      setInternalNotes([]);
    }
  }, [selectedId, loadThread, realtimeTick]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length]);

  const handleFileChange = (
    e: React.ChangeEvent<HTMLInputElement>,
    setter: React.Dispatch<React.SetStateAction<SupportAttachment[]>>
  ) => {
    const files = Array.from(e.target.files || []);
    for (const file of files) {
      if (!file.type.startsWith('image/')) {
        setError('يُسمح بإرفاق الصور ولقطات الشاشة فقط.');
        continue;
      }
      if (file.size > 3 * 1024 * 1024) {
        setError('الحد الأقصى لحجم الصورة 3 ميجابايت.');
        continue;
      }
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') {
          setter((prev) => [
            ...prev,
            {
              fileName: file.name,
              mimeType: file.type,
              dataUrl: reader.result as string,
              sizeBytes: file.size,
            },
          ]);
        }
      };
      reader.readAsDataURL(file);
    }
    e.target.value = '';
  };

  const handleCreateConversation = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSending(true);
    try {
      const res = await apiRequest<{ conversationId: number }>('/api/support/conversations', {
        method: 'POST',
        body: JSON.stringify({
          subject: newSubject,
          message: newBody,
          attachments: newAtts,
        }),
      });
      setShowNewModal(false);
      setNewSubject('');
      setNewBody('');
      setNewAtts([]);
      setSelectedId(res.conversationId);
      await loadConversations();
      await loadThread(res.conversationId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إرسال التذكرة.');
    } finally {
      setSending(false);
    }
  };

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedId) return;
    if (!replyBody.trim() && attachments.length === 0) return;

    setError(null);
    setSending(true);
    try {
      await apiRequest(`/api/support/conversations/${selectedId}/messages`, {
        method: 'POST',
        body: JSON.stringify({
          body: replyBody,
          attachments,
        }),
      });
      setReplyBody('');
      setAttachments([]);
      await loadThread(selectedId);
      await loadConversations();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إرسال الرسالة.');
    } finally {
      setSending(false);
    }
  };

  const handleToggleStatus = async (nextStatus: 'open' | 'resolved') => {
    if (!selectedId) return;
    try {
      await apiRequest(`/api/support/conversations/${selectedId}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      await loadThread(selectedId);
      await loadConversations();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحديث الحالة.');
    }
  };

  const handleAssign = async () => {
    if (!selectedId) return;
    try {
      await apiRequest(`/api/support/conversations/${selectedId}`, {
        method: 'PATCH',
        body: JSON.stringify({ assignedTo: assigneeInput }),
      });
      await loadThread(selectedId);
      await loadConversations();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تعيين المسؤول.');
    }
  };

  const handleAddInternalNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedId || !noteInput.trim()) return;
    try {
      await apiRequest(`/api/support/conversations/${selectedId}/notes`, {
        method: 'POST',
        body: JSON.stringify({ note: noteInput }),
      });
      setNoteInput('');
      await loadThread(selectedId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ الملاحظة.');
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900">
            {isStaff ? 'مركز دعم الطلاب الداخلي' : 'تواصل مع دعم المنصة'}
          </h2>
          <p className="text-sm text-slate-500">
            {isStaff
              ? 'إدارة تذاكر ومحادثات الطلاب الفورية مع إرفاق الصور والملاحظات الداخلية.'
              : 'راسل فريق التطوير والدعم الفني مباشرة داخل المنصة مع إمكانية إرفاق لقطات الشاشة.'}
          </p>
        </div>

        {role === 'student' && (
          <button
            type="button"
            onClick={() => setShowNewModal(true)}
            className="inline-flex items-center gap-2 rounded-lg bg-emerald-800 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-900 whitespace-nowrap"
          >
            <MessageSquarePlus className="h-4 w-4" />
            بدء محادثة دعم جديدة
          </button>
        )}
      </div>

      {error && (
        <div className="flex items-center justify-between rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-800">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="text-red-600 hover:text-red-800">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 min-h-[540px]">
        {/* Conversations List */}
        <div className="lg:col-span-4 rounded-xl border border-slate-200 bg-white flex flex-col overflow-hidden">
          {isStaff && (
            <div className="border-b border-slate-100 p-3 space-y-2.5">
              <div className="relative">
                <Search className="absolute right-3 top-2.5 h-4 w-4 text-slate-400" />
                <input
                  type="text"
                  placeholder="بحث باسم الطالب أو رقم الطالب..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 pr-9 pl-3 py-2 text-xs focus:border-emerald-700 focus:outline-none"
                />
              </div>
              <div className="grid grid-cols-4 gap-1 rounded-lg bg-slate-100 p-1">
                {(
                  [
                    ['all', 'الكل'],
                    ['unread', 'غير مقروء'],
                    ['open', 'مفتوحة'],
                    ['resolved', 'محلولة'],
                  ] as const
                ).map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setStatusFilter(k)}
                    className={`rounded-md py-1 text-xs font-medium transition-colors ${
                      statusFilter === k ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="flex-1 divide-y divide-slate-100 overflow-y-auto max-h-[520px]">
            {conversations.length === 0 ? (
              <div className="p-6 text-center text-sm text-slate-500">
                لا توجد محادثات دعم حالياً.
              </div>
            ) : (
              conversations.map((conv) => (
                <button
                  key={conv.id}
                  type="button"
                  onClick={() => setSelectedId(conv.id)}
                  className={`w-full p-3.5 text-right transition-colors hover:bg-slate-50 ${
                    selectedId === conv.id ? 'bg-emerald-50/70' : ''
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="font-semibold text-sm text-slate-900 truncate">{conv.subject}</div>
                    {Number(conv.unread_count) > 0 && (
                      <span className="font-mono-num text-xs font-bold text-emerald-800 shrink-0">
                        {conv.unread_count} جديد
                      </span>
                    )}
                  </div>
                  {isStaff && (
                    <div className="mt-1 text-xs text-slate-600">
                      {conv.student_name} · <span className="font-mono-num">{conv.student_code}</span>
                    </div>
                  )}
                  <div className="mt-1 flex items-center justify-between text-xs text-slate-500">
                    <span className="truncate max-w-[180px]">{conv.last_message || '—'}</span>
                    <span>{conv.status === 'resolved' ? 'محلولة' : 'مفتوحة'}</span>
                  </div>
                </button>
              ))
            )}
          </div>
        </div>

        {/* Active Conversation Thread */}
        <div className="lg:col-span-8 rounded-xl border border-slate-200 bg-white flex flex-col overflow-hidden">
          {selectedConv ? (
            <>
              <div className="border-b border-slate-100 px-4 py-3.5 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
                    <span>{selectedConv.subject}</span>
                    <span className="text-xs font-normal text-slate-500">
                      · {selectedConv.status === 'resolved' ? 'مغلقة / محلولة' : 'مفتوحة'}
                    </span>
                  </div>
                  {isStaff && (
                    <div className="mt-0.5 text-xs text-slate-500">
                      الطالب: {selectedConv.student_name} ({selectedConv.student_code} ·{' '}
                      <span dir="ltr">{selectedConv.student_username}</span>)
                    </div>
                  )}
                </div>

                {isStaff && (
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex items-center gap-1">
                      <input
                        type="text"
                        placeholder="تعيين لعضو..."
                        value={assigneeInput}
                        onChange={(e) => setAssigneeInput(e.target.value)}
                        className="w-28 rounded-md border border-slate-200 px-2 py-1 text-xs"
                      />
                      <button
                        type="button"
                        onClick={handleAssign}
                        className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                      >
                        تعيين
                      </button>
                    </div>
                    {selectedConv.status === 'open' ? (
                      <button
                        type="button"
                        onClick={() => handleToggleStatus('resolved')}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-800 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-900"
                      >
                        <CheckCheck className="h-3.5 w-3.5" />
                        تحديد كمحلولة
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleToggleStatus('open')}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        إعادة فتح المحادثة
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* Messages */}
              <div className="flex-1 space-y-3 overflow-y-auto p-4 max-h-[380px] bg-slate-50/40">
                {messages.map((m) => {
                  const isMine =
                    (role === 'student' && m.sender_role === 'student') ||
                    (isStaff && m.sender_role !== 'student');
                  const readByRecipient =
                    m.sender_role === 'student' ? Boolean(m.is_read_by_team) : Boolean(m.is_read_by_student);

                  return (
                    <div key={m.id} className={`flex flex-col ${isMine ? 'items-start' : 'items-end'}`}>
                      <div
                        className={`max-w-[82%] rounded-xl px-4 py-2.5 text-sm ${
                          isMine
                            ? 'bg-emerald-900 text-white'
                            : 'border border-slate-200 bg-white text-slate-900'
                        }`}
                      >
                        <div className={`text-xs mb-1 ${isMine ? 'text-emerald-200' : 'text-slate-500'}`}>
                          {m.sender_label} · {m.sender_role === 'student' ? 'طالب' : 'دعم المنصة'}
                        </div>
                        {m.body && <div className="whitespace-pre-wrap leading-relaxed">{m.body}</div>}
                        {m.attachments && m.attachments.length > 0 && (
                          <div className="mt-2 space-y-2">
                            {m.attachments.map((att, idx) => (
                              <a
                                key={att.id || idx}
                                href={att.data_url || att.dataUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="block overflow-hidden rounded-lg border border-black/10"
                              >
                                <img
                                  src={att.data_url || att.dataUrl}
                                  alt={att.file_name || att.fileName || 'مرفق'}
                                  className="max-h-56 w-auto object-contain bg-white"
                                />
                              </a>
                            ))}
                          </div>
                        )}
                      </div>
                      <div className="mt-1 flex items-center gap-2 text-[11px] text-slate-400">
                        <span>{formatArabicDateTime(m.created_at)}</span>
                        {isMine && <span>· {readByRecipient ? 'تمت القراءة' : 'مرسلة'}</span>}
                      </div>
                    </div>
                  );
                })}
                <div ref={messagesEndRef} />
              </div>

              {/* Staff Internal Notes */}
              {isStaff && (
                <div className="border-t border-amber-200/80 bg-amber-50/50 px-4 py-2.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-900 mb-1.5">
                    <Lock className="h-3.5 w-3.5" />
                    ملاحظات داخلية لفريق التطوير والشيخ (لا يراها الطالب)
                  </div>
                  {internalNotes.length > 0 && (
                    <div className="mb-2 space-y-1 max-h-20 overflow-y-auto">
                      {internalNotes.map((n) => (
                        <div key={n.id} className="text-xs text-amber-950">
                          <strong>{n.author_label}:</strong> {n.note}{' '}
                          <span className="text-amber-700">({formatArabicDateTime(n.created_at)})</span>
                        </div>
                      ))}
                    </div>
                  )}
                  <form onSubmit={handleAddInternalNote} className="flex gap-2">
                    <input
                      type="text"
                      placeholder="أضف ملاحظة داخلية للفريق..."
                      value={noteInput}
                      onChange={(e) => setNoteInput(e.target.value)}
                      className="flex-1 rounded-md border border-amber-200 bg-white px-2.5 py-1 text-xs focus:outline-none"
                    />
                    <button
                      type="submit"
                      className="rounded-md bg-amber-700 px-3 py-1 text-xs font-medium text-white hover:bg-amber-800"
                    >
                      حفظ الملاحظة
                    </button>
                  </form>
                </div>
              )}

              {/* Message Composer */}
              <form onSubmit={handleSendMessage} className="border-t border-slate-100 p-3 space-y-2 bg-white">
                {attachments.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {attachments.map((att, idx) => (
                      <div key={idx} className="relative rounded-lg border border-slate-200 p-1">
                        <img src={att.dataUrl} alt="معاينة" className="h-14 w-14 object-cover rounded" />
                        <button
                          type="button"
                          onClick={() => setAttachments((prev) => prev.filter((_, i) => i !== idx))}
                          className="absolute -top-1.5 -left-1.5 rounded-full bg-red-600 p-0.5 text-white"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                <div className="flex items-center gap-2">
                  <label className="cursor-pointer rounded-lg border border-slate-200 p-2.5 text-slate-600 hover:bg-slate-50">
                    <ImagePlus className="h-4 w-4" />
                    <input
                      type="file"
                      accept="image/*"
                      multiple
                      onChange={(e) => handleFileChange(e, setAttachments)}
                      className="hidden"
                    />
                  </label>
                  <input
                    type="text"
                    placeholder="اكتب رسالتك هنا..."
                    value={replyBody}
                    onChange={(e) => setReplyBody(e.target.value)}
                    className="flex-1 rounded-lg border border-slate-200 px-3.5 py-2 text-sm focus:border-emerald-700 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={sending}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-800 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-900 disabled:opacity-50"
                  >
                    <Send className="h-4 w-4" />
                    إرسال
                  </button>
                </div>
              </form>
            </>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center p-8 text-center text-slate-500">
              <ShieldAlert className="h-8 w-8 text-slate-300 mb-2" />
              <div className="text-sm font-medium text-slate-700">اختر محادثة لعرض الرسائل</div>
              {role === 'student' && (
                <button
                  type="button"
                  onClick={() => setShowNewModal(true)}
                  className="mt-3 rounded-lg bg-emerald-800 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-900"
                >
                  بدء محادثة جديدة مع الدعم
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* New Conversation Modal */}
      {showNewModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={handleCreateConversation}
            className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-6 shadow-xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">تذكرة دعم فني جديدة</h3>
              <button type="button" onClick={() => setShowNewModal(false)} className="text-slate-400 hover:text-slate-600">
                <X className="h-5 w-5" />
              </button>
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">عنوان المشكلة</label>
              <input
                type="text"
                required
                placeholder="مثال: استفسار عن رصيد النقاط أو مشكلة في التسميع"
                value={newSubject}
                onChange={(e) => setNewSubject(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-700 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">تفاصيل المشكلة</label>
              <textarea
                required
                rows={4}
                placeholder="اشرح المشكلة بوضوح..."
                value={newBody}
                onChange={(e) => setNewBody(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-700 focus:outline-none"
              />
            </div>
            <div>
              <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50">
                <ImagePlus className="h-4 w-4" />
                إرفاق صورة أو لقطة شاشة
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  onChange={(e) => handleFileChange(e, setNewAtts)}
                  className="hidden"
                />
              </label>
              {newAtts.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {newAtts.map((a, idx) => (
                    <div key={idx} className="relative">
                      <img src={a.dataUrl} alt="مرفق" className="h-14 w-14 rounded object-cover border" />
                      <button
                        type="button"
                        onClick={() => setNewAtts((prev) => prev.filter((_, i) => i !== idx))}
                        className="absolute -top-1 -left-1 rounded-full bg-red-600 p-0.5 text-white"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowNewModal(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-700 hover:bg-slate-50"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={sending}
                className="rounded-lg bg-emerald-800 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-900"
              >
                {sending ? 'جاري الإرسال...' : 'إرسال للدعم'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
