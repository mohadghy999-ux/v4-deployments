import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowLeftRight,
  Award,
  Bell,
  BookOpen,
  CalendarCheck,
  CheckCircle2,
  ExternalLink,
  Film,
  Flame,
  Gift,
  LifeBuoy,
  LogOut,
  Menu,
  MessageCircle,
  RefreshCw,
  Send,
  ShieldAlert,
  Sparkles,
  Trophy,
  UserCog,
  UserPlus,
  Users,
  X,
  Zap,
} from 'lucide-react';
import { apiRequest, formatArabicDate, formatArabicDateTime } from '../lib/api';
import type { AuthSession, AuthUser, DeviceAccount, PointsSummary, StudentWird } from '../types';
import { SupportChatPanel } from './SupportChatPanel';
import { CommunityChatPanel } from './CommunityChatPanel';
import { LeaderboardPanel } from './LeaderboardPanel';
import { PWAInstallButton } from './PWAInstallButton';
import { AIVoiceAssistant } from './AIVoiceAssistant';
import { PlatformTourVideoModal } from './PlatformTourVideoModal';
import { AccountSwitcherModal } from './AccountSwitcherModal';

interface StudentDashboardProps {
  session: AuthSession;
  deviceAccounts: DeviceAccount[];
  deviceCreds: { deviceProfileId: string; deviceSecret: string } | null;
  groups: Array<{ id: number; name: string; schedule_days: string }>;
  realtimeTick: number;
  onSwitchAccount: (studentId: number) => Promise<void>;
  onAddDeviceAccount: (username: string, password: string, role?: 'student' | 'teacher' | 'sheikh' | 'team') => Promise<void>;
  onRemoveDeviceAccount: (studentId: number) => Promise<void>;
  onUpdateUser?: (user: AuthUser) => void;
  onEndImpersonation?: () => Promise<void>;
  onExitToAccountPortal?: () => Promise<void>;
  onLogout: () => Promise<void>;
}

type StudentTab =
  | 'overview'
  | 'leaderboard'
  | 'community'
  | 'memorization'
  | 'points'
  | 'rewards'
  | 'support'
  | 'ai'
  | 'notifications'
  | 'profile';

interface StudentDashboardPayload {
  student: {
    id: number;
    student_code: string;
    full_name: string;
    phone: string;
    username: string;
    status: string;
    age: number;
    memorization_level: string;
    is_khatem?: number;
    group_id?: number | null;
    group_name: string | null;
    schedule_days: string | null;
    teacher_name: string | null;
    parent_whatsapp?: string | null;
    parent_relation?: string | null;
    parent_whatsapp_linked?: number;
    telegram_chat_id?: string | null;
    telegram_username?: string | null;
    telegram_linked_at?: string | null;
  };
  academyName?: string;
  telegram?: {
    configured: boolean;
    enabled: boolean;
    botUsername: string | null;
    botLink: string | null;
    connectUrl: string | null;
  };
  aiEnabled?: boolean;
  points: PointsSummary;
  memorization: Array<{
    id: number;
    surah_name: string;
    ayah_from: number;
    ayah_to: number;
    pages_count: number;
    grade: string;
    score: number;
    repetition_count: number;
    notes: string;
    recorded_date: string;
    recorded_by_label: string;
  }>;
  wirds?: StudentWird[];
  attendance: Array<{
    id: number;
    attendance_date: string;
    status: 'present' | 'absent' | 'excused';
    reason: string | null;
    recorded_by_label: string;
    is_auto: number;
  }>;
  assignments: Array<{
    id: number;
    title: string;
    surah_range: string;
    due_date: string;
    status: string;
    created_by_label: string;
  }>;
  rewards: Array<{
    id: number;
    title: string;
    description: string;
    image_url?: string | null;
    points_cost: number;
    stock: number;
  }>;
  rewardRequests: Array<{
    id: number;
    reward_title: string;
    points_cost: number;
    status: string;
    admin_note: string | null;
    created_at: string;
  }>;
  notifications: Array<{
    id: number;
    title: string;
    body: string;
    type: string;
    is_read: number;
    created_at: string;
  }>;
}

const CATEGORY_LABELS: Record<string, string> = {
  memorization: 'نقاط الحفظ',
  repetition_deduction: 'خصم التكرار (-5)',
  absence_deduction: 'خصم الغياب (-20)',
  reward: 'مكافآت إضافية',
  admin_adjustment: 'تعديلات إدارية',
  reversal: 'معاملة عكسية (استرداد)',
};

export const StudentDashboard: React.FC<StudentDashboardProps> = ({
  session,
  deviceAccounts,
  groups,
  realtimeTick,
  onSwitchAccount,
  onAddDeviceAccount,
  onRemoveDeviceAccount,
  onUpdateUser,
  onEndImpersonation,
  onExitToAccountPortal,
  onLogout,
}) => {
  const [activeTab, setActiveTab] = useState<StudentTab>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [data, setData] = useState<StudentDashboardPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Passwordless Self-Profile Edit State
  const [profileForm, setProfileForm] = useState({
    fullName: '',
    phone: '',
    username: '',
    age: '12',
    isKhatem: false,
    groupId: '',
    parentWhatsapp: '',
    parentRelation: 'الطالب نفسه' as 'الطالب نفسه' | 'الأب' | 'الأم' | 'ولي الأمر',
  });
  const [savingProfile, setSavingProfile] = useState(false);
  const [sendingReportNow, setSendingReportNow] = useState(false);
  const [sendingTelegramReportNow, setSendingTelegramReportNow] = useState(false);

  // Account Switcher Modal
  const [showSwitcher, setShowSwitcher] = useState(false);
  const [showTourVideo, setShowTourVideo] = useState(false);

  // Mandatory WhatsApp Linking Modal when student logs in without WhatsApp number linked
  const [parentPhoneInput, setParentPhoneInput] = useState('');
  const [parentRelationInput, setParentRelationInput] = useState<'الطالب نفسه' | 'الأب' | 'الأم' | 'ولي الأمر'>('الطالب نفسه');
  const [parentSaving, setParentSaving] = useState(false);
  const [parentError, setParentError] = useState<string | null>(null);

  const loadDashboard = useCallback(async () => {
    setError(null);
    try {
      const payload = await apiRequest<StudentDashboardPayload>('/api/student/dashboard');
      setData(payload);
      const rel =
        payload.student.parent_relation === 'الطالب نفسه' ||
        payload.student.parent_relation === 'الأب' ||
        payload.student.parent_relation === 'الأم' ||
        payload.student.parent_relation === 'ولي الأمر'
          ? payload.student.parent_relation
          : 'الطالب نفسه';
      setProfileForm({
        fullName: payload.student.full_name || '',
        phone: payload.student.phone || '',
        username: payload.student.username || '',
        age: String(payload.student.age || 12),
        isKhatem: Boolean(payload.student.is_khatem),
        groupId: payload.student.group_id ? String(payload.student.group_id) : '',
        parentWhatsapp: payload.student.parent_whatsapp || '',
        parentRelation: rel,
      });
      setParentPhoneInput(payload.student.parent_whatsapp || payload.student.phone || '');
      setParentRelationInput(rel);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل بيانات الطالب.');
    } finally {
      setLoading(false);
    }
  }, []);

  // Clear isolated student data immediately when active user changes!
  useEffect(() => {
    setData(null);
    setLoading(true);
    loadDashboard();
  }, [session.user?.id, session.impersonation?.studentId, loadDashboard]);

  useEffect(() => {
    loadDashboard();
  }, [realtimeTick, loadDashboard]);

  // Auto-open the AI platform walkthrough video on the student's very first entry only
  useEffect(() => {
    if (session.impersonation || !session.user?.id || session.user.role !== 'student') {
      return;
    }
    const storageKey = `dar_alquran_student_intro_tour_seen_v1_${session.user.id}`;
    try {
      if (!localStorage.getItem(storageKey)) {
        localStorage.setItem(storageKey, '1');
        setShowTourVideo(true);
      }
    } catch {
      // Ignore storage restrictions
    }
  }, [session.impersonation, session.user?.id, session.user?.role]);

  const handleRequestReward = async (rewardId: number) => {
    try {
      await apiRequest('/api/student/reward-requests', {
        method: 'POST',
        body: JSON.stringify({ rewardId }),
      });
      setToast('تم إرسال طلب المكافأة للإدارة بنجاح.');
      await loadDashboard();
    } catch (err) {
      setToast(err instanceof Error ? err.message : 'تعذر طلب المكافأة.');
    }
  };

  const handleMarkNotificationsRead = async () => {
    await apiRequest('/api/admin/notifications/read-all', { method: 'POST' }).catch(() => undefined);
    await loadDashboard();
  };


  const handleSaveParentWhatsapp = async (e: React.FormEvent) => {
    e.preventDefault();
    setParentError(null);
    setParentSaving(true);
    try {
      const res = await apiRequest<{
        ok: boolean;
        user: AuthUser;
        reportSent?: boolean;
        reportError?: string | null;
      }>('/api/student/parent-whatsapp', {
        method: 'PATCH',
        body: JSON.stringify({
          parentWhatsapp: parentPhoneInput,
          parentRelation: parentRelationInput,
        }),
      });
      if (onUpdateUser && res.user) {
        onUpdateUser(res.user);
      }
      if (res.reportSent) {
        setToast('تم ربط رقم الواتساب وإرسال التقرير التفصيلي الكامل على الواتساب الآن!');
      } else {
        setToast('تم حفظ رقم الواتساب بنجاح! سيصلك التقرير التفصيلي فور اتصال واتساب الشيخ، وبشكل أسبوعي تلقائي.');
      }
      await loadDashboard();
    } catch (err) {
      setParentError(err instanceof Error ? err.message : 'تعذر حفظ رقم الواتساب.');
    } finally {
      setParentSaving(false);
    }
  };

  const handleSendMyReportNow = async () => {
    setSendingReportNow(true);
    try {
      await apiRequest<{ ok: boolean }>('/api/student/send-whatsapp-report', { method: 'POST' });
      setToast('تم إرسال تقريرك التفصيلي المحدّث على الواتساب الآن!');
    } catch (err) {
      setToast(err instanceof Error ? err.message : 'تعذر إرسال التقرير على الواتساب حالياً.');
    } finally {
      setSendingReportNow(false);
    }
  };

  const handleSendMyTelegramReportNow = async () => {
    setSendingTelegramReportNow(true);
    try {
      await apiRequest<{ ok: boolean }>('/api/student/send-telegram-report', { method: 'POST' });
      setToast('تم إرسال تقريرك التفصيلي المحدّث على تليجرام الآن!');
    } catch (err) {
      setToast(err instanceof Error ? err.message : 'تعذر إرسال التقرير على تليجرام حالياً.');
    } finally {
      setSendingTelegramReportNow(false);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingProfile(true);
    try {
      const res = await apiRequest<{ ok: boolean; user: AuthUser }>('/api/account/profile', {
        method: 'PATCH',
        body: JSON.stringify({
          fullName: profileForm.fullName,
          phone: profileForm.phone,
          username: profileForm.username,
          age: Number(profileForm.age) || 12,
          isKhatem: profileForm.isKhatem,
          groupId: profileForm.groupId ? Number(profileForm.groupId) : null,
          parentWhatsapp: profileForm.parentWhatsapp,
          parentRelation: profileForm.parentRelation,
        }),
      });
      if (onUpdateUser && res.user) {
        onUpdateUser(res.user);
      }
      setToast('تم تحديث بيانات حسابك بنجاح دون الحاجة لكلمة مرور.');
      await loadDashboard();
    } catch (err) {
      setToast(err instanceof Error ? err.message : 'تعذر تحديث الحساب.');
    } finally {
      setSavingProfile(false);
    }
  };

  const isImpersonated = Boolean(session.impersonation);
  const unreadNotifs = data?.notifications.filter((n) => !n.is_read).length || 0;
  const pendingWirds = (data?.wirds || []).filter((w) => w.status === 'pending');

  const navItems: Array<{ id: StudentTab; label: string; icon: React.ReactNode }> = [
    { id: 'overview', label: 'لوحة الطالب', icon: <BookOpen className="h-4 w-4" /> },
    { id: 'leaderboard', label: 'لوحة الشرف والترتيب', icon: <Trophy className="h-4 w-4" /> },
    { id: 'community', label: 'جروب المنصة', icon: <Users className="h-4 w-4" /> },
    {
      id: 'memorization',
      label: `الماضي واللوح${pendingWirds.length ? ` (${pendingWirds.length})` : ''}`,
      icon: <CalendarCheck className="h-4 w-4" />,
    },
    { id: 'points', label: 'النقاط والحضور', icon: <Award className="h-4 w-4" /> },
    { id: 'rewards', label: 'المكافآت', icon: <Gift className="h-4 w-4" /> },
    { id: 'support', label: 'تواصل مع دعم المنصة', icon: <LifeBuoy className="h-4 w-4" /> },
    { id: 'ai', label: 'المساعد الذكي للتحفيظ', icon: <Sparkles className="h-4 w-4" /> },
    { id: 'notifications', label: `الإشعارات${unreadNotifs ? ` (${unreadNotifs})` : ''}`, icon: <Bell className="h-4 w-4" /> },
    ...(!isImpersonated ? [{ id: 'profile' as StudentTab, label: 'حسابي', icon: <UserCog className="h-4 w-4" /> }] : []),
  ];

  const presentCount = data?.attendance.filter((a) => a.status === 'present').length ?? 0;
  const totalPagesRead = data?.memorization.reduce((acc, m) => acc + (Number(m.pages_count) || 0), 0) ?? 0;

  return (
    <div className="min-h-screen calm-ambient-bg text-slate-800 flex flex-col">
      {/* Administrative Impersonation Banner */}
      {isImpersonated && session.impersonation && (
        <div className="bg-amber-900 text-amber-50 px-4 py-2.5">
          <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 text-xs sm:text-sm">
            <div className="flex items-center gap-2 font-medium">
              <ShieldAlert className="h-4 w-4 text-amber-300 shrink-0" />
              <span>
                وضع المعاينة الإدارية (فريق التطوير) لحساب الطالب:{' '}
                <strong>{session.impersonation.studentName}</strong> — جميع العمليات موثقة في سجل التدقيق.
              </span>
            </div>
            {onEndImpersonation && (
              <button
                type="button"
                onClick={onEndImpersonation}
                className="rounded-xl bg-white px-3 py-1 text-xs font-bold text-amber-950 hover:bg-amber-100 cursor-pointer"
              >
                إنهاء المعاينة والعودة للوحة الفريق
              </button>
            )}
          </div>
        </div>
      )}

      {/* Mobile Compact Header */}
      <header className="border-b border-slate-100 bg-white/90 backdrop-blur-sm sticky top-0 z-30 lg:hidden">
        <div className="flex items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              className="rounded-xl border border-slate-200 p-2 text-slate-700"
              aria-label="القائمة"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div>
              <div className="text-xs sm:text-sm font-extrabold text-slate-900 leading-snug">
                {data?.academyName || 'إدارة مكتب الشيخ عماره السعدني رحمه الله'}
              </div>
              {data?.student && (
                <div className="text-[11px] text-slate-500">{data.student.full_name}</div>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowTourVideo(true)}
              className="inline-flex items-center gap-1 rounded-xl bg-sky-600 px-2.5 py-1.5 text-[11px] font-bold text-white whitespace-nowrap"
            >
              <Film className="h-3.5 w-3.5" />
              فيديو الشرح
            </button>
            {!isImpersonated && (
              <button
                type="button"
                onClick={() => {
                  setShowSwitcher(true);
                }}
                className="rounded-xl bg-violet-50 px-2.5 py-1.5 text-[11px] font-bold text-violet-700 whitespace-nowrap"
              >
                تبديل الحساب ({deviceAccounts.length})
              </button>
            )}
            <button
              type="button"
              onClick={onLogout}
              className="inline-flex items-center gap-1 rounded-xl bg-rose-50 px-3 py-1.5 text-xs font-bold text-[#EF233C]"
            >
              <LogOut className="h-3.5 w-3.5" />
              خروج
            </button>
          </div>
        </div>
      </header>

      <div className="mx-auto flex w-full max-w-[1440px] flex-1 flex-col lg:flex-row">
        {/* Right Calm White Sidebar */}
        <aside
          className={`${
            mobileMenuOpen
              ? 'fixed inset-y-0 right-0 z-40 flex w-64 flex-col bg-white p-5 shadow-2xl'
              : 'hidden lg:flex lg:w-64 lg:shrink-0 lg:flex-col lg:border-l lg:border-slate-100 lg:bg-white/95 lg:p-5 lg:sticky lg:top-0 lg:h-screen'
          }`}
        >
          <div className="flex items-center justify-between pb-5 border-b border-slate-100">
            <div className="flex items-center gap-2.5">
              <div className="h-10 w-10 shrink-0 overflow-hidden rounded-full border border-emerald-200 bg-emerald-50 shadow-xs">
                <img
                  src="/assets/aistudio/image_6d330e7c.png"
                  alt="الشيخ محمد عمارة السعدني"
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-cover object-top"
                />
              </div>
              <div className="min-w-0">
                <div className="text-xs font-extrabold text-slate-900 leading-snug">
                  {data?.academyName || 'إدارة مكتب الشيخ عماره السعدني رحمه الله'}
                </div>
                <div className="text-[11px] text-slate-400 truncate mt-0.5">
                  {data?.student ? data.student.student_code : 'حساب الطالب'}
                </div>
              </div>
            </div>
            {mobileMenuOpen && (
              <button type="button" onClick={() => setMobileMenuOpen(false)} className="lg:hidden text-slate-500">
                <X className="h-5 w-5" />
              </button>
            )}
          </div>

          <nav className="mt-5 flex-1 space-y-1.5 overflow-y-auto">
            {navItems.map((item) => {
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setActiveTab(item.id);
                    setMobileMenuOpen(false);
                  }}
                  className={`flex w-full items-center justify-between rounded-xl px-3.5 py-2.5 text-sm font-bold transition-all cursor-pointer ${
                    isActive
                      ? 'bg-[#00A8E8] text-white shadow-[0_6px_16px_-4px_rgba(0,168,232,0.45)]'
                      : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                  }`}
                >
                  <span className="flex items-center gap-2.5 truncate">
                    <span className={isActive ? 'text-white' : 'text-sky-500'}>{item.icon}</span>
                    <span className="truncate">{item.label}</span>
                  </span>
                  {isActive && <ArrowLeft className="h-4 w-4 shrink-0" />}
                </button>
              );
            })}
          </nav>

          {/* Bottom Sidebar Actions (matching reference screenshot) */}
          <div className="mt-4 space-y-2.5 border-t border-slate-100 pt-4">
            <div className="flex justify-center">
              <PWAInstallButton />
            </div>

            {!isImpersonated && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setShowSwitcher(true);
                  }}
                  className="flex w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-l from-[#A855F7] to-[#8B5CF6] px-4 py-2.5 text-xs font-bold text-white shadow-xs transition hover:opacity-95 cursor-pointer"
                >
                  <ArrowLeftRight className="h-3.5 w-3.5" />
                  تبديل الحساب ({deviceAccounts.length})
                </button>
                {onExitToAccountPortal && (
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      void onExitToAccountPortal();
                    }}
                    className="flex w-full items-center justify-center gap-2 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-2 text-xs font-bold text-emerald-800 transition hover:bg-emerald-100 whitespace-nowrap cursor-pointer"
                  >
                    <UserPlus className="h-3.5 w-3.5" />
                    إضافة حساب آخر
                  </button>
                )}
              </>
            )}

            <button
              type="button"
              onClick={() => {
                setShowTourVideo(true);
                setMobileMenuOpen(false);
              }}
              className="flex w-full items-center justify-center gap-2 rounded-2xl bg-sky-600 px-4 py-2.5 text-xs font-bold text-white shadow-xs transition hover:bg-sky-700 whitespace-nowrap cursor-pointer"
            >
              <Film className="h-3.5 w-3.5" />
              فيديو شرح المنصة (AI)
            </button>

            <button
              type="button"
              onClick={() => {
                setActiveTab('support');
                setMobileMenuOpen(false);
              }}
              className="flex w-full items-center justify-center gap-2 rounded-2xl border border-slate-200 bg-white px-4 py-2.5 text-xs font-bold text-slate-700 transition hover:bg-slate-50 cursor-pointer"
            >
              <LifeBuoy className="h-3.5 w-3.5 text-emerald-600" />
              تواصل معنا
            </button>

            <button
              type="button"
              onClick={onLogout}
              className="flex w-full items-center justify-center gap-2 rounded-xl py-2 text-xs font-bold text-[#EF233C] transition hover:bg-rose-50 cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" />
              تسجيل الخروج
            </button>
          </div>
        </aside>

        {/* Center Main Workspace */}
        <main className="flex-1 min-w-0 p-4 sm:p-6 lg:p-7 space-y-5">
          {/* Calm Top Pill Filters (matching reference screenshot) */}
          <div className="flex items-center gap-2 overflow-x-auto pb-1">
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-bold whitespace-nowrap transition-all cursor-pointer ${
                    active
                      ? 'bg-[#00A8E8] text-white shadow-[0_6px_16px_-4px_rgba(0,168,232,0.4)]'
                      : 'bg-white text-slate-600 shadow-[0_2px_10px_rgba(15,23,42,0.04)] hover:bg-slate-50'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </div>

          {toast && (
            <div className="flex items-center justify-between rounded-2xl border border-emerald-100 bg-emerald-50/90 px-4 py-3 text-xs font-semibold text-emerald-900">
              <span>{toast}</span>
              <button type="button" onClick={() => setToast(null)}>
                <X className="h-4 w-4" />
              </button>
            </div>
          )}
          {error && (
            <div className="rounded-2xl border border-rose-100 bg-rose-50 px-4 py-3 text-xs font-semibold text-rose-700">
              {error}
            </div>
          )}

          {loading || !data ? (
            <div className="rounded-3xl bg-white p-10 text-center text-sm text-slate-500 shadow-[0_8px_30px_-10px_rgba(15,23,42,0.05)]">
              جاري تحميل لوحة الطالب...
            </div>
          ) : (
            <>
              {/* OVERVIEW */}
              {activeTab === 'overview' && (
                <div className="space-y-5">
                  {/* Direct Telegram Linking Banner */}
                  {data.student && (
                    <div className="rounded-3xl border border-sky-200 bg-gradient-to-l from-sky-50/90 via-white to-cyan-50/50 p-5 shadow-[0_8px_30px_-10px_rgba(14,165,233,0.1)]">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                        <div className="flex items-start gap-3.5">
                          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[#229ED9] text-white shadow-xs">
                            <Send className="h-5 w-5" />
                          </div>
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <h2 className="text-sm sm:text-base font-extrabold text-slate-900">
                                ربط حساب تليجرام لاستلام التقارير والتنبيهات
                              </h2>
                              {data.student.telegram_chat_id ? (
                                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-extrabold text-emerald-800">
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                  مربوط {data.student.telegram_username ? `(${data.student.telegram_username})` : '✓'}
                                </span>
                              ) : (
                                <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-extrabold text-amber-800">
                                  غير مربوط بعد
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-slate-600 leading-relaxed">
                              {data.student.telegram_chat_id
                                ? 'حسابك مربوط الآن ببوت تليجرام وستصلك تقارير الغياب والتقارير الأسبوعية تلقائياً.'
                                : data.telegram?.configured
                                ? 'اضغط على الزر لفتح البوت ثم اضغط «بدء / Start» في تليجرام ليتم ربط حسابك تلقائياً دون كتابة أي بيانات.'
                                : 'بوت تليجرام قيد التفعيل من فضيلة الشيخ حالياً؛ بمجرد تفعيله من لوحة الإدارة سيظهر رابط الربط هنا مباشرة.'}
                            </p>
                          </div>
                        </div>

                        {data.telegram?.configured && data.telegram.connectUrl && (
                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            <a
                              href={data.telegram.connectUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-2 rounded-2xl bg-[#229ED9] px-4 py-2.5 text-xs font-extrabold text-white shadow-xs transition hover:bg-[#1C88BC] whitespace-nowrap"
                            >
                              <ExternalLink className="h-3.5 w-3.5" />
                              {data.student.telegram_chat_id ? 'تحديث / إعادة ربط تليجرام' : 'ربط حساب تليجرام الآن'}
                            </a>
                            {data.student.telegram_chat_id ? (
                              <button
                                type="button"
                                disabled={sendingTelegramReportNow}
                                onClick={handleSendMyTelegramReportNow}
                                className="inline-flex items-center gap-1.5 rounded-2xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-bold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                              >
                                <Send className="h-3.5 w-3.5" />
                                {sendingTelegramReportNow ? 'جاري الإرسال...' : 'أرسل تقريري على تليجرام'}
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => void loadDashboard()}
                                className="inline-flex items-center gap-1.5 rounded-2xl border border-sky-200 bg-white px-3.5 py-2.5 text-xs font-bold text-[#0077A8] hover:bg-sky-50 cursor-pointer whitespace-nowrap"
                              >
                                <RefreshCw className="h-3.5 w-3.5" />
                                تحديث الحالة
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Soft Course-Style Progress Card 1: Memorization & Group */}
                  <div className="rounded-3xl bg-white p-5 shadow-[0_8px_30px_-10px_rgba(15,23,42,0.06)] border border-slate-100/80">
                    <div className="flex flex-wrap items-center justify-between gap-4">
                      <div className="flex items-center gap-3.5">
                        <div className="flex h-13 w-13 items-center justify-center rounded-2xl bg-[#E1F4FD] text-[#0096D6]">
                          <BookOpen className="h-6 w-6" />
                        </div>
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <h1 className="text-base sm:text-lg font-extrabold text-slate-900">
                              {data.student.group_name || 'حلقة التحفيظ اليومية'}
                            </h1>
                            <span className="text-xs text-slate-400">·</span>
                            <span className="text-xs font-semibold text-slate-500">
                              {data.student.teacher_name
                                ? `الشيخ / ${data.student.teacher_name}`
                                : `الطالب: ${data.student.full_name}`}
                            </span>
                          </div>
                          <div className="mt-1 text-xs text-slate-500">
                            الحالة:{' '}
                            <span className="font-bold text-[#0086BA]">
                              {data.student.is_khatem ? 'خاتم للقرآن الكريم' : 'غير خاتم (حفظ + ماضي)'}
                            </span>{' '}
                            · ورد قيد التسميع:{' '}
                            <span className="font-mono-num font-bold text-slate-700">{pendingWirds.length}</span>
                          </div>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => setActiveTab('memorization')}
                        className="inline-flex items-center gap-2 rounded-full bg-[#00A8E8] px-5 py-2 text-xs font-bold text-white shadow-xs transition hover:bg-[#0094CD] cursor-pointer"
                      >
                        عرض الماضي واللوح
                        <ArrowLeft className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    {pendingWirds.length > 0 && (
                      <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
                        {pendingWirds.map((w) => (
                          <div
                            key={w.id}
                            className="flex items-center justify-between rounded-2xl bg-[#F8FAFC] border border-slate-100 px-3.5 py-2.5 text-xs"
                          >
                            <div>
                              <span
                                className={`inline-block rounded-lg px-2 py-0.5 text-[10px] font-extrabold ml-1.5 ${
                                  w.wird_type === 'madi'
                                    ? 'bg-sky-100 text-sky-800'
                                    : 'bg-emerald-100 text-emerald-800'
                                }`}
                              >
                                {w.wird_type === 'madi' ? 'ماضي' : 'لوح'}
                              </span>
                              <span className="font-bold text-slate-900">{w.content_title}</span>
                              {w.is_repeat_carryover === 1 && (
                                <span className="mr-1.5 rounded-md bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">
                                  إعادة
                                </span>
                              )}
                            </div>
                            <span className="font-mono-num text-[11px] text-slate-500">{w.target_date}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="mt-4">
                      <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
                        <div
                          className="h-full rounded-full bg-gradient-to-l from-[#00A8E8] to-[#38BDF8] transition-all"
                          style={{
                            width: `${Math.min(100, Math.max(8, data.memorization.length * 12))}%`,
                          }}
                        />
                      </div>
                    </div>
                  </div>

                  {/* Soft Course-Style Progress Card 2: Assignments & Attendance */}
                  <div className="rounded-3xl bg-white p-5 shadow-[0_8px_30px_-10px_rgba(15,23,42,0.06)] border border-slate-100/80">
                    <div className="flex flex-wrap items-center justify-between gap-4">
                      <div className="flex items-center gap-3.5">
                        <div className="flex h-13 w-13 items-center justify-center rounded-2xl bg-[#FCE7F3] text-[#DB2777]">
                          <CalendarCheck className="h-6 w-6" />
                        </div>
                        <div>
                          <h2 className="text-base font-extrabold text-slate-900">
                            الواجبات والمواظبة اليومية
                          </h2>
                          <div className="mt-1 text-xs text-slate-500">
                            الواجبات المتاحة:{' '}
                            <span className="font-mono-num font-bold text-slate-700">
                              {data.assignments.length}
                            </span>{' '}
                            · أيام الحضور:{' '}
                            <span className="font-mono-num font-bold text-emerald-700">{presentCount}</span>
                          </div>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => setActiveTab('points')}
                        className="inline-flex items-center gap-2 rounded-full bg-[#B84A84] px-5 py-2 text-xs font-bold text-white shadow-xs transition hover:opacity-95 cursor-pointer"
                      >
                        سجل النقاط
                        <ArrowLeft className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    <div className="mt-4">
                      <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
                        <div
                          className="h-full rounded-full bg-gradient-to-l from-[#DB2777] to-[#F472B6] transition-all"
                          style={{
                            width: `${Math.min(100, Math.max(8, presentCount * 10))}%`,
                          }}
                        />
                      </div>
                    </div>
                  </div>

                  {/* Calm 6-Category Unified Points Ledger */}
                  <div className="rounded-3xl bg-white p-6 shadow-[0_8px_30px_-10px_rgba(15,23,42,0.06)] border border-slate-100/80">
                    <div className="flex items-center justify-between mb-4">
                      <h2 className="text-sm sm:text-base font-extrabold text-slate-900">
                        تفصيل دفتر النقاط الموحد
                      </h2>
                      <span className="rounded-full bg-[#E1F4FD] px-3 py-1 font-mono-num text-xs font-bold text-[#0086BA]">
                        الرصيد: {data.points.balance}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
                      <div className="rounded-2xl bg-[#F8FAFC] p-3.5">
                        <div className="text-[11px] font-semibold text-slate-500">نقاط الحفظ</div>
                        <div className="mt-1 font-mono-num text-lg font-extrabold text-emerald-600">
                          +{data.points.memorizationPoints}
                        </div>
                      </div>
                      <div className="rounded-2xl bg-[#F8FAFC] p-3.5">
                        <div className="text-[11px] font-semibold text-slate-500">خصومات التكرار (-5)</div>
                        <div className="mt-1 font-mono-num text-lg font-extrabold text-amber-600">
                          {data.points.repetitionDeductions}
                        </div>
                      </div>
                      <div className="rounded-2xl bg-[#F8FAFC] p-3.5">
                        <div className="text-[11px] font-semibold text-slate-500">خصومات الغياب (-20)</div>
                        <div className="mt-1 font-mono-num text-lg font-extrabold text-rose-600">
                          {data.points.absenceDeductions}
                        </div>
                      </div>
                      <div className="rounded-2xl bg-[#F8FAFC] p-3.5">
                        <div className="text-[11px] font-semibold text-slate-500">مكافآت إضافية</div>
                        <div className="mt-1 font-mono-num text-lg font-extrabold text-sky-600">
                          +{data.points.rewards}
                        </div>
                      </div>
                      <div className="rounded-2xl bg-[#F8FAFC] p-3.5">
                        <div className="text-[11px] font-semibold text-slate-500">تعديلات إدارية</div>
                        <div className="mt-1 font-mono-num text-lg font-extrabold text-slate-800">
                          {data.points.adminAdjustments}
                        </div>
                      </div>
                      <div className="rounded-2xl bg-[#F8FAFC] p-3.5">
                        <div className="text-[11px] font-semibold text-slate-500">عمليات عكسية</div>
                        <div className="mt-1 font-mono-num text-lg font-extrabold text-indigo-600">
                          +{data.points.reversals}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* PLATFORM LEADERBOARD */}
              {activeTab === 'leaderboard' && (
                <LeaderboardPanel realtimeTick={realtimeTick} />
              )}

              {/* PLATFORM COMMUNITY GROUP CHAT */}
              {activeTab === 'community' && (
                <CommunityChatPanel
                  currentUserId={session.user?.id}
                  currentRole="student"
                  realtimeTick={realtimeTick}
                />
              )}

              {/* MEMORIZATION (الماضي واللوح) & ASSIGNMENTS */}
              {activeTab === 'memorization' && (
                <div className="space-y-6">
                  {/* Pending Daily Wirds */}
                  <div className="rounded-3xl border border-slate-100 bg-white p-6 shadow-[0_8px_30px_-10px_rgba(15,23,42,0.05)]">
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                      <div>
                        <h2 className="text-base font-extrabold text-slate-900">
                          حفظي المطلوب للتسميع (الماضي{data.student.is_khatem ? '' : ' واللوح'})
                        </h2>
                        <p className="text-xs text-slate-500 mt-0.5">
                          {data.student.is_khatem
                            ? 'حسابك مسجل كـ (خاتم للقرآن الكريم): يظهر لك الماضي المطلوب تسميعه للشيخ.'
                            : 'يظهر لك هنا الماضي واللوح المطلوب تسميعهما للشيخ أو المعلم.'}
                        </p>
                      </div>
                      <span className="rounded-full bg-[#E1F4FD] px-3 py-1 text-xs font-bold text-[#0086BA]">
                        {pendingWirds.length} مطلوب تسميعه
                      </span>
                    </div>

                    {pendingWirds.length === 0 ? (
                      <div className="rounded-2xl bg-[#F8FAFC] p-6 text-center text-sm text-slate-500">
                        لا يوجد حفظ جديد بانتظار التسميع حالياً.
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        {pendingWirds.map((w) => (
                          <div
                            key={w.id}
                            className="rounded-2xl border border-sky-100 bg-[#F8FBFE] p-4 space-y-1.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5">
                                <span
                                  className={`rounded-lg px-2.5 py-0.5 text-xs font-extrabold ${
                                    w.wird_type === 'madi'
                                      ? 'bg-sky-100 text-sky-800'
                                      : 'bg-emerald-100 text-emerald-800'
                                  }`}
                                >
                                  {w.wird_type === 'madi' ? 'ماضي' : 'لوح'}
                                </span>
                                {w.is_repeat_carryover === 1 && (
                                  <span className="rounded-lg bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-800">
                                    معاد من التسميع السابق (إعادة)
                                  </span>
                                )}
                              </div>
                              <span className="font-mono-num text-[11px] text-slate-500">{w.target_date}</span>
                            </div>
                            <div className="text-sm font-extrabold text-slate-900 pt-1">{w.content_title}</div>
                            {w.notes && <p className="text-xs text-slate-600">{w.notes}</p>}
                            <div className="text-[11px] text-slate-400">بواسطة: {w.assigned_by_label}</div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Graded Wirds History */}
                  {(data.wirds || []).some((w) => w.status === 'graded') && (
                    <div className="rounded-3xl border border-slate-100 bg-white p-6 shadow-[0_8px_30px_-10px_rgba(15,23,42,0.05)]">
                      <h2 className="text-base font-extrabold text-slate-900 mb-4">سجل درجات الماضي واللوح</h2>
                      <div className="divide-y divide-slate-100 text-sm">
                        {(data.wirds || [])
                          .filter((w) => w.status === 'graded')
                          .map((w) => (
                            <div key={w.id} className="py-3 flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2">
                                <span
                                  className={`rounded-lg px-2 py-0.5 text-xs font-bold ${
                                    w.wird_type === 'madi'
                                      ? 'bg-sky-50 text-sky-800'
                                      : 'bg-emerald-50 text-emerald-800'
                                  }`}
                                >
                                  {w.wird_type === 'madi' ? 'ماضي' : 'لوح'}
                                </span>
                                <div>
                                  <div className="font-bold text-slate-900">{w.content_title}</div>
                                  <div className="text-[11px] text-slate-500">
                                    تاريخ التسميع: {w.target_date} · المقيّم: {w.graded_by_label || 'الشيخ'}
                                  </div>
                                </div>
                              </div>
                              <span
                                className={`rounded-full px-3 py-1 text-xs font-extrabold font-mono-num ${
                                  w.grade === 'إعادة'
                                    ? 'bg-amber-100 text-amber-800'
                                    : 'bg-emerald-100 text-emerald-800'
                                }`}
                              >
                                {w.grade === 'إعادة' ? 'إعادة' : `${w.grade}/10`}
                              </span>
                            </div>
                          ))}
                      </div>
                    </div>
                  )}

                  <div className="rounded-xl border border-slate-200 bg-white p-6">
                    <h2 className="text-base font-bold text-slate-900 mb-4">الواجبات والمقررات المطلوبة</h2>
                    {data.assignments.length === 0 ? (
                      <p className="text-sm text-slate-500">لا توجد واجبات مسجلة حالياً.</p>
                    ) : (
                      <div className="divide-y divide-slate-100">
                        {data.assignments.map((a) => (
                          <div key={a.id} className="py-3 flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <div className="font-semibold text-sm text-slate-900">{a.title}</div>
                              <div className="text-xs text-slate-500">
                                المقرر: {a.surah_range} · الموعد: {a.due_date}
                              </div>
                            </div>
                            <span className="text-xs font-medium text-emerald-800">{a.created_by_label}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* POINTS & ATTENDANCE */}
              {activeTab === 'points' && (
                <div className="space-y-6">
                  <div className="rounded-xl border border-slate-200 bg-white p-6">
                    <div className="flex items-center justify-between mb-4">
                      <h2 className="text-base font-bold text-slate-900">سجل معاملات النقاط</h2>
                      <div className="font-mono-num text-sm font-bold text-emerald-900">
                        الرصيد الحالي: {data.points.balance} نقطة
                      </div>
                    </div>
                    {data.points.transactions.length === 0 ? (
                      <p className="text-sm text-slate-500">لا توجد معاملات نقاط مسجلة حتى الآن.</p>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-right text-sm">
                          <thead className="border-b border-slate-200 text-xs text-slate-500">
                            <tr>
                              <th className="py-2.5 px-3">النوع</th>
                              <th className="py-2.5 px-3">القيمة</th>
                              <th className="py-2.5 px-3">البيان والسبب</th>
                              <th className="py-2.5 px-3">تاريخ الحضور</th>
                              <th className="py-2.5 px-3">بواسطة</th>
                              <th className="py-2.5 px-3">الوقت</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {data.points.transactions.map((tx) => (
                              <tr key={tx.id}>
                                <td className="py-2.5 px-3 text-xs font-medium">
                                  {CATEGORY_LABELS[tx.category] || tx.category}
                                </td>
                                <td
                                  className={`py-2.5 px-3 font-mono-num font-bold ${
                                    tx.amount >= 0 ? 'text-emerald-700' : 'text-red-700'
                                  }`}
                                  dir="ltr"
                                >
                                  {tx.amount > 0 ? `+${tx.amount}` : tx.amount}
                                </td>
                                <td className="py-2.5 px-3 text-xs text-slate-700">{tx.reason}</td>
                                <td className="py-2.5 px-3 font-mono-num text-xs">{tx.attendance_date || '—'}</td>
                                <td className="py-2.5 px-3 text-xs text-slate-500">{tx.created_by_label}</td>
                                <td className="py-2.5 px-3 text-xs text-slate-500">
                                  {formatArabicDateTime(tx.created_at)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>

                  <div className="rounded-xl border border-slate-200 bg-white p-6">
                    <h2 className="text-base font-bold text-slate-900 mb-4">سجل الحضور والغياب</h2>
                    {data.attendance.length === 0 ? (
                      <p className="text-sm text-slate-500">لا توجد سجلات حضور حتى الآن.</p>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-right text-sm">
                          <thead className="border-b border-slate-200 text-xs text-slate-500">
                            <tr>
                              <th className="py-2.5 px-3">التاريخ</th>
                              <th className="py-2.5 px-3">الحالة</th>
                              <th className="py-2.5 px-3">السبب / الملاحظة</th>
                              <th className="py-2.5 px-3">المسجل</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {data.attendance.map((att) => (
                              <tr key={att.id}>
                                <td className="py-2.5 px-3 font-mono-num text-xs">{att.attendance_date}</td>
                                <td className="py-2.5 px-3 font-medium">
                                  {att.status === 'present' && <span className="text-emerald-700">حاضر</span>}
                                  {att.status === 'absent' && <span className="text-red-700">غائب (-20 نقطة)</span>}
                                  {att.status === 'excused' && <span className="text-amber-700">غياب بعذر</span>}
                                </td>
                                <td className="py-2.5 px-3 text-xs text-slate-600">{att.reason || '—'}</td>
                                <td className="py-2.5 px-3 text-xs text-slate-500">{att.recorded_by_label}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* REWARDS */}
              {activeTab === 'rewards' && (
                <div className="space-y-6">
                  <div className="rounded-xl border border-slate-200 bg-white p-6">
                    <div className="flex items-center justify-between mb-4">
                      <h2 className="text-base font-bold text-slate-900">كتالوج المكافآت</h2>
                      <span className="font-mono-num text-sm font-bold text-emerald-900">
                        رصيدك المتاح: {data.points.balance} نقطة
                      </span>
                    </div>
                    {data.rewards.length === 0 ? (
                      <div className="rounded-2xl bg-[#F8FAFC] p-8 text-center text-sm text-slate-500">
                        لا توجد جوائز مضافة حالياً. سيتم عرض الجوائز هنا فور إضافتها من فضيلة الشيخ.
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        {data.rewards.map((rw) => (
                          <div key={rw.id} className="rounded-2xl border border-slate-100 bg-[#F8FAFC] p-4 flex flex-col justify-between gap-3">
                            <div>
                              {rw.image_url && (
                                <img
                                  src={rw.image_url}
                                  alt={rw.title}
                                  className="mb-3 h-40 w-full rounded-xl object-cover bg-white border border-slate-100"
                                />
                              )}
                              <div className="font-bold text-slate-900">{rw.title}</div>
                              <p className="mt-1 text-xs text-slate-600">{rw.description}</p>
                            </div>
                            <div className="mt-2 flex items-center justify-between border-t border-slate-200/70 pt-3">
                              <span className="font-mono-num text-sm font-bold text-amber-700">
                                {rw.points_cost} نقطة · المتاح: {rw.stock}
                              </span>
                              <button
                                type="button"
                                disabled={data.points.balance < rw.points_cost || rw.stock <= 0}
                                onClick={() => handleRequestReward(rw.id)}
                                className="rounded-lg bg-[#00A8E8] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#0094CD] disabled:opacity-40 cursor-pointer"
                              >
                                طلب المكافأة
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {data.rewardRequests.length > 0 && (
                    <div className="rounded-xl border border-slate-200 bg-white p-6">
                      <h3 className="text-base font-bold text-slate-900 mb-3">طلباتي السابقة</h3>
                      <div className="divide-y divide-slate-100 text-sm">
                        {data.rewardRequests.map((rr) => (
                          <div key={rr.id} className="py-2.5 flex items-center justify-between">
                            <div>
                              <span className="font-medium">{rr.reward_title}</span> ·{' '}
                              <span className="font-mono-num text-xs text-slate-500">{rr.points_cost} نقطة</span>
                            </div>
                            <span className="text-xs font-semibold">
                              {rr.status === 'pending' && 'قيد المراجعة'}
                              {rr.status === 'approved' && 'معتمد'}
                              {rr.status === 'rejected' && 'مرفوض'}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* INTERNAL SUPPORT CHAT */}
              {activeTab === 'support' && (
                <SupportChatPanel role="student" realtimeTick={realtimeTick} />
              )}

              {/* AI ASSISTANT */}
              {activeTab === 'ai' && (
                <AIVoiceAssistant isSheikh={false} isTeam={false} aiEnabled={data?.aiEnabled ?? true} />
              )}

              {/* NOTIFICATIONS */}
              {activeTab === 'notifications' && (
                <div className="rounded-xl border border-slate-200 bg-white p-6">
                  <div className="flex items-center justify-between mb-4">
                    <h2 className="text-base font-bold text-slate-900">الإشعارات</h2>
                    <button
                      type="button"
                      onClick={handleMarkNotificationsRead}
                      className="text-xs font-medium text-emerald-800 hover:underline"
                    >
                      تحديد الكل كمقروء
                    </button>
                  </div>
                  {data.notifications.length === 0 ? (
                    <p className="text-sm text-slate-500">لا توجد إشعارات حالياً.</p>
                  ) : (
                    <div className="divide-y divide-slate-100">
                      {data.notifications.map((n) => (
                        <div key={n.id} className="py-3">
                          <div className="flex items-center justify-between">
                            <span className={`text-sm font-semibold ${n.is_read ? 'text-slate-700' : 'text-emerald-950'}`}>
                              {n.title}
                            </span>
                            <span className="text-xs text-slate-400">{formatArabicDate(n.created_at)}</span>
                          </div>
                          <p className="mt-1 text-xs text-slate-600">{n.body}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* PASSWORDLESS SELF PROFILE SETTINGS (حسابي) */}
              {activeTab === 'profile' && !isImpersonated && (
                <form
                  onSubmit={handleSaveProfile}
                  className="rounded-3xl border border-slate-100 bg-white p-6 shadow-[0_8px_30px_-10px_rgba(15,23,42,0.05)] space-y-4 max-w-2xl"
                >
                  <div>
                    <h2 className="text-base font-extrabold text-slate-900">تعديل بيانات حسابي</h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      يمكنك تعديل أي بيانات في حسابك مباشرة وحفظها بدون الحاجة لإدخال كلمة المرور.
                    </p>
                  </div>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                      <label className="block text-xs font-bold text-slate-700 mb-1">الاسم الكامل</label>
                      <input
                        type="text"
                        required
                        minLength={3}
                        value={profileForm.fullName}
                        onChange={(e) => setProfileForm({ ...profileForm, fullName: e.target.value })}
                        className="w-full rounded-xl border border-slate-200/80 bg-[#F8FAFC] px-3.5 py-2.5 text-sm focus:border-[#00A8E8] focus:bg-white focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 mb-1">رقم الهاتف</label>
                      <input
                        type="tel"
                        required
                        dir="ltr"
                        value={profileForm.phone}
                        onChange={(e) => setProfileForm({ ...profileForm, phone: e.target.value })}
                        className="w-full rounded-xl border border-slate-200/80 bg-[#F8FAFC] px-3.5 py-2.5 text-sm focus:border-[#00A8E8] focus:bg-white focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 mb-1">اسم المستخدم</label>
                      <input
                        type="text"
                        required
                        dir="ltr"
                        value={profileForm.username}
                        onChange={(e) => setProfileForm({ ...profileForm, username: e.target.value })}
                        className="w-full rounded-xl border border-slate-200/80 bg-[#F8FAFC] px-3.5 py-2.5 text-sm font-mono-num focus:border-[#00A8E8] focus:bg-white focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 mb-1">العمر</label>
                      <input
                        type="number"
                        min={4}
                        max={99}
                        value={profileForm.age}
                        onChange={(e) => setProfileForm({ ...profileForm, age: e.target.value })}
                        className="w-full rounded-xl border border-slate-200/80 bg-[#F8FAFC] px-3.5 py-2.5 text-sm focus:border-[#00A8E8] focus:bg-white focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 mb-1">هل أنت خاتم للقرآن؟</label>
                      <select
                        value={profileForm.isKhatem ? 'khatem' : 'not_khatem'}
                        onChange={(e) => setProfileForm({ ...profileForm, isKhatem: e.target.value === 'khatem' })}
                        className="w-full rounded-xl border border-slate-200/80 bg-[#F8FAFC] px-3.5 py-2.5 text-sm focus:border-[#00A8E8] focus:bg-white focus:outline-none"
                      >
                        <option value="not_khatem">غير خاتم (حفظ + ماضي)</option>
                        <option value="khatem">خاتم للقرآن الكريم (ماضي فقط)</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 mb-1">الحلقة</label>
                      <select
                        value={profileForm.groupId}
                        onChange={(e) => setProfileForm({ ...profileForm, groupId: e.target.value })}
                        className="w-full rounded-xl border border-slate-200/80 bg-[#F8FAFC] px-3.5 py-2.5 text-sm focus:border-[#00A8E8] focus:bg-white focus:outline-none"
                      >
                        <option value="">بدون تحديد حلقة</option>
                        {groups.map((g) => (
                          <option key={g.id} value={g.id}>
                            {g.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 mb-1">مستلم التقرير على الواتساب</label>
                      <select
                        value={profileForm.parentRelation}
                        onChange={(e) =>
                          setProfileForm({
                            ...profileForm,
                            parentRelation: e.target.value as 'الطالب نفسه' | 'الأب' | 'الأم' | 'ولي الأمر',
                          })
                        }
                        className="w-full rounded-xl border border-slate-200/80 bg-[#F8FAFC] px-3.5 py-2.5 text-sm focus:border-[#00A8E8] focus:bg-white focus:outline-none"
                      >
                        <option value="الطالب نفسه">الطالب نفسه</option>
                        <option value="الأب">الأب</option>
                        <option value="الأم">الأم</option>
                        <option value="ولي الأمر">ولي الأمر</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 mb-1">
                        رقم الواتساب (للتقرير التفصيلي)
                      </label>
                      <input
                        type="tel"
                        dir="ltr"
                        placeholder="01012345678"
                        value={profileForm.parentWhatsapp}
                        onChange={(e) => setProfileForm({ ...profileForm, parentWhatsapp: e.target.value })}
                        className="w-full rounded-xl border border-slate-200/80 bg-[#F8FAFC] px-3.5 py-2.5 text-sm font-mono-num focus:border-[#00A8E8] focus:bg-white focus:outline-none"
                      />
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="submit"
                      disabled={savingProfile}
                      className="rounded-xl bg-[#00A8E8] px-6 py-2.5 text-xs font-bold text-white shadow-xs hover:bg-[#0094CD] disabled:opacity-50 cursor-pointer whitespace-nowrap"
                    >
                      {savingProfile ? 'جاري الحفظ...' : 'حفظ التعديلات'}
                    </button>
                    {data.student.parent_whatsapp_linked ? (
                      <button
                        type="button"
                        disabled={sendingReportNow}
                        onClick={handleSendMyReportNow}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-bold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                      >
                        <MessageCircle className="h-3.5 w-3.5" />
                        {sendingReportNow ? 'جاري إرسال التقرير...' : 'إرسال التقرير التفصيلي على الواتساب الآن'}
                      </button>
                    ) : null}
                    {data.telegram?.configured && data.telegram.connectUrl && (
                      <a
                        href={data.telegram.connectUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 rounded-xl bg-[#229ED9] px-4 py-2.5 text-xs font-bold text-white hover:bg-[#1C88BC] whitespace-nowrap"
                      >
                        <Send className="h-3.5 w-3.5" />
                        {data.student.telegram_chat_id
                          ? `تليجرام مربوط (${data.student.telegram_username || '✓'}) — إعادة الربط`
                          : 'ربط تليجرام لاستلام التقارير'}
                      </a>
                    )}
                  </div>
                </form>
              )}
            </>
          )}
        </main>

        {/* Left Floating Calm Stats Rail (matching reference screenshot) */}
        {data && (
          <aside className="w-full xl:w-64 shrink-0 p-4 sm:px-6 lg:p-6 lg:pr-0">
            <div className="rounded-3xl bg-white p-4 shadow-[0_8px_30px_-10px_rgba(15,23,42,0.06)] border border-white space-y-3.5 sticky top-6">
              <div className="grid grid-cols-2 gap-2.5">
                <div className="flex items-center justify-between rounded-2xl bg-[#F8FAFC] p-3">
                  <div>
                    <div className="font-mono-num text-sm font-extrabold text-amber-600">
                      {data.points.balance}
                    </div>
                    <div className="text-[11px] font-semibold text-slate-500">الرصيد</div>
                  </div>
                  <Award className="h-5 w-5 text-amber-500" />
                </div>

                <div className="flex items-center justify-between rounded-2xl bg-[#F8FAFC] p-3">
                  <div>
                    <div className="font-mono-num text-sm font-extrabold text-sky-600">
                      +{data.points.memorizationPoints}
                    </div>
                    <div className="text-[11px] font-semibold text-slate-500">الحفظ</div>
                  </div>
                  <Sparkles className="h-5 w-5 text-sky-500" />
                </div>

                <div className="flex items-center justify-between rounded-2xl bg-[#F8FAFC] p-3">
                  <div>
                    <div className="font-mono-num text-sm font-extrabold text-orange-600">
                      {presentCount}
                    </div>
                    <div className="text-[11px] font-semibold text-slate-500">أيام حضور</div>
                  </div>
                  <Flame className="h-5 w-5 text-orange-500" />
                </div>

                <div className="flex items-center justify-between rounded-2xl bg-[#F8FAFC] p-3">
                  <div>
                    <div className="font-mono-num text-sm font-extrabold text-violet-600">
                      +{data.points.rewards}
                    </div>
                    <div className="text-[11px] font-semibold text-slate-500">مكافآت</div>
                  </div>
                  <Zap className="h-5 w-5 text-violet-500" />
                </div>
              </div>

              <div className="pt-1">
                <div className="mb-2 flex items-center justify-center gap-1 text-[11px] font-bold text-slate-500">
                  <Sparkles className="h-3.5 w-3.5 text-rose-400" />
                  إنجازي اليومي
                </div>
                <button
                  type="button"
                  onClick={() => setActiveTab('rewards')}
                  className="flex w-full items-center justify-between rounded-2xl bg-gradient-to-l from-[#FDE68A] via-[#FCD34D] to-[#FBBF24] p-3.5 text-right shadow-xs transition hover:opacity-95 cursor-pointer"
                >
                  <div>
                    <div className="text-xs font-extrabold text-amber-950">كتالوج المكافآت</div>
                    <div className="text-[11px] font-semibold text-amber-900/90">
                      {data.rewards.length} جوائز متاحة
                    </div>
                  </div>
                  <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-white/75 text-amber-700">
                    <Gift className="h-4 w-4" />
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setActiveTab('leaderboard')}
                  className="mt-2.5 flex w-full items-center justify-between rounded-2xl border border-sky-100 bg-[#F0F9FF] p-3.5 text-right transition hover:bg-[#E1F4FD] cursor-pointer"
                >
                  <div>
                    <div className="text-xs font-extrabold text-slate-900">لوحة الشرف والترتيب</div>
                    <div className="text-[11px] font-semibold text-[#0086BA]">
                      ترتيب جميع طلاب المنصة
                    </div>
                  </div>
                  <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-white text-amber-600">
                    <Trophy className="h-4 w-4" />
                  </div>
                </button>
              </div>
            </div>
          </aside>
        )}
      </div>

      {/* CONTACT LINKING PROMPT WHEN STUDENT HAS NOT LINKED WHATSAPP OR TELEGRAM YET */}
      {data?.student && !data.student.parent_whatsapp_linked && !data.student.telegram_chat_id && !isImpersonated && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4" dir="rtl">
          <form
            onSubmit={handleSaveParentWhatsapp}
            className="w-full max-w-md rounded-3xl border border-emerald-200 bg-white p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-center gap-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-700">
                <MessageCircle className="h-6 w-6" />
              </div>
              <div>
                <h3 className="text-base font-extrabold text-slate-900">
                  أدخل رقم الواتساب أو اربط تليجرام لاستلام تقريرك
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  سيصلك التقرير التفصيلي الكامل فور الحفظ
                </p>
              </div>
            </div>

            {data.telegram?.configured && data.telegram.connectUrl && (
              <div className="rounded-2xl border border-sky-200 bg-sky-50/80 p-3.5 space-y-2">
                <div className="text-xs font-extrabold text-sky-950">
                  الربط السريع عبر بوت تليجرام (الأسرع والأسهل):
                </div>
                <a
                  href={data.telegram.connectUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#229ED9] py-2.5 px-3 text-xs font-extrabold text-white shadow-xs hover:bg-[#1C88BC]"
                >
                  <Send className="h-3.5 w-3.5" />
                  ربط تليجرام بضغطة واحدة
                </a>
                <button
                  type="button"
                  onClick={() => void loadDashboard()}
                  className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-sky-200 bg-white py-2 px-3 text-[11px] font-bold text-[#0077A8] hover:bg-sky-50 cursor-pointer"
                >
                  <RefreshCw className="h-3 w-3" />
                  تم الربط في تليجرام — تحديث والدخول للوحة الطالب
                </button>
              </div>
            )}

            <div className="rounded-2xl bg-emerald-50/70 border border-emerald-100 p-3.5 text-xs text-emerald-950 leading-relaxed">
              أدخل رقم الواتساب (رقمك الشخصي أو رقم الأب أو الأم)، وسيقوم التطبيق فوراً بأخذ الرقم وإرسال التقرير التفصيلي لحضورك ونقاطك وأورادك، بالإضافة للمتابعة الأسبوعية.
            </div>

            {parentError && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-bold text-rose-700">
                {parentError}
              </div>
            )}

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">صاحب الرقم</label>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {(['الطالب نفسه', 'الأب', 'الأم', 'ولي الأمر'] as const).map((rel) => (
                  <button
                    key={rel}
                    type="button"
                    onClick={() => setParentRelationInput(rel)}
                    className={`rounded-xl py-2 px-2 text-xs font-bold border transition cursor-pointer whitespace-nowrap ${
                      parentRelationInput === rel
                        ? 'border-emerald-700 bg-emerald-700 text-white'
                        : 'border-slate-200 bg-[#F8FAFC] text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {rel}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                رقم واتساب ({parentRelationInput})
              </label>
              <input
                type="tel"
                required
                dir="ltr"
                placeholder="مثال: 01012345678"
                value={parentPhoneInput}
                onChange={(e) => setParentPhoneInput(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-[#F8FAFC] px-3.5 py-2.5 text-sm font-mono-num focus:border-emerald-600 focus:bg-white focus:outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={parentSaving}
              className="w-full rounded-2xl bg-emerald-700 py-3 text-xs sm:text-sm font-bold text-white shadow-xs hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
            >
              {parentSaving ? 'جاري الربط وإرسال التقرير التفصيلي...' : 'حفظ الرقم وإرسال التقرير التفصيلي على الواتساب'}
            </button>
          </form>
        </div>
      )}

      {/* UNIFIED ACCOUNT SWITCHER MODAL */}
      <AccountSwitcherModal
        open={showSwitcher}
        onClose={() => setShowSwitcher(false)}
        deviceAccounts={deviceAccounts}
        currentUserId={session.user?.id}
        onSwitchAccount={onSwitchAccount}
        onAddDeviceAccount={onAddDeviceAccount}
        onRemoveDeviceAccount={onRemoveDeviceAccount}
        onExitToAccountPortal={onExitToAccountPortal}
      />

      <PlatformTourVideoModal
        open={showTourVideo}
        initialFocusRole="student"
        onClose={() => setShowTourVideo(false)}
      />
    </div>
  );
};
