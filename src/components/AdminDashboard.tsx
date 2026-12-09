import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeftRight,
  Award,
  Bell,
  BookOpen,
  Bot,
  CalendarCheck,
  CheckCircle2,
  ClipboardList,
  Database,
  Eye,
  FileBarChart,
  Film,
  FolderKanban,
  Gift,
  GraduationCap,
  Image as ImageIcon,
  LifeBuoy,
  Lock,
  LockOpen,
  LogOut,
  Megaphone,
  Menu,
  MessageCircle,
  Mic,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  Settings,
  Shield,
  ShieldCheck,
  Sliders,
  Target,
  Trash2,
  Trophy,
  UserCheck,
  UserCog,
  UserPlus,
  Users,
  Wrench,
  X,
  Zap,
} from 'lucide-react';
import { apiRequest, formatArabicDateTime } from '../lib/api';
import {
  buildFallbackDailyAbsenceWaMe,
  buildFallbackStudentWeeklyWaMe,
  logWaMeQuickSendBackground,
} from '../lib/whatsappLinks';
import type {
  AuthSession,
  AuthUser,
  DeviceAccount,
  PlatformSettings,
  PointsSummary,
  StudentWird,
  WaMeQuickSendPayload,
  WhatsAppStatusPayload,
} from '../types';
import { SupportChatPanel } from './SupportChatPanel';
import { CommunityChatPanel } from './CommunityChatPanel';
import { LeaderboardPanel } from './LeaderboardPanel';
import { PWAInstallButton } from './PWAInstallButton';
import { AIVoiceAssistant } from './AIVoiceAssistant';
import { PlatformTourVideoModal } from './PlatformTourVideoModal';
import { AccountSwitcherModal } from './AccountSwitcherModal';
import { WhatsAppPanel } from './WhatsAppPanel';

function getClientAcademyDateCairo(): string {
  const shifted = new Date(Date.now() - 3 * 60 * 60 * 1000);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(shifted);
}

interface AdminDashboardProps {
  session: AuthSession;
  deviceAccounts: DeviceAccount[];
  realtimeTick: number;
  persistentDbConfigured?: boolean;
  onRefreshBootstrap?: () => Promise<void> | void;
  onUpdateUser?: (user: AuthUser) => void;
  onSwitchAccount: (targetUserId: number) => Promise<void>;
  onAddDeviceAccount: (username: string, password: string, role?: 'student' | 'teacher' | 'sheikh' | 'team') => Promise<void>;
  onRemoveDeviceAccount: (targetUserId: number) => Promise<void>;
  onStartImpersonation: (studentId: number, reason: string) => Promise<void>;
  onExitToAccountPortal?: () => Promise<void>;
  onLogout: () => Promise<void>;
}

type AdminSection =
  | 'dashboard'
  | 'leaderboard'
  | 'community'
  | 'students'
  | 'teachers'
  | 'student_access'
  | 'troubleshooting'
  | 'database'
  | 'ai_management'
  | 'ai_permissions'
  | 'rewards'
  | 'points'
  | 'attendance'
  | 'support'
  | 'registration'
  | 'groups'
  | 'reports'
  | 'audit'
  | 'whatsapp'
  | 'settings'
  | 'security'
  | 'profile';

interface AdminOverviewData {
  stats: {
    totalStudents: number;
    activeStudents: number;
    suspendedStudents: number;
    totalTeachers: number;
    pendingTeachers: number;
    todayAbsences: number;
    todayAbsenceDeductions: number;
    todayPointsAwarded: number;
    todayPointsDeducted: number;
    openSupport: number;
    unreadSupport: number;
    todayCairo: string;
  };
  students: Array<{
    id: number;
    student_code: string;
    full_name: string;
    phone: string;
    username: string;
    status: 'active' | 'suspended';
    age: number;
    memorization_level: string;
    is_khatem?: number;
    group_id: number | null;
    group_name: string | null;
    must_attend: number;
    points_balance: number;
    parent_whatsapp?: string | null;
    parent_relation?: string | null;
    parent_whatsapp_linked?: number;
    telegram_chat_id?: string | null;
    telegram_username?: string | null;
    telegram_linked_at?: string | null;
    created_at: string;
    last_login_at?: string | null;
    active_session_count?: number;
  }>;
  teachers: Array<{
    id: number;
    full_name: string;
    phone: string;
    username: string;
    status: 'active' | 'pending' | 'suspended';
    specialization: string;
    experience_years: number;
    created_at: string;
  }>;
  groups: Array<{
    id: number;
    name: string;
    teacher_id: number | null;
    teacher_name: string | null;
    schedule_days: string;
    description: string;
    daily_target_pages: number;
    student_count: number;
  }>;
  settings: PlatformSettings;
  holidays: Array<{ id: number; holiday_date: string; title: string }>;
  rewards: Array<{ id: number; title: string; description: string; points_cost: number; stock: number; image_url?: string | null }>;
  rewardRequests: Array<{
    id: number;
    student_name: string;
    student_code: string;
    reward_title: string;
    points_cost: number;
    status: string;
    created_at: string;
  }>;
  todayAttendance: Array<{
    id: number;
    student_id: number;
    student_name: string;
    student_code: string;
    attendance_date: string;
    status: string;
    reason: string | null;
    recorded_by_label: string;
    is_auto: number;
  }>;
  recentMemorization: Array<{
    id: number;
    student_name: string;
    surah_name: string;
    ayah_from: number;
    ayah_to: number;
    pages_count: number;
    grade: string;
    score: number;
    repetition_count: number;
    recorded_date: string;
    recorded_by_label: string;
  }>;
  studentWirds?: StudentWird[];
  assignments: Array<{
    id: number;
    title: string;
    surah_range: string;
    due_date: string;
    group_name: string | null;
    student_name: string | null;
    created_by_label: string;
  }>;
  auditLogs?: Array<{
    id: number;
    actor_type: string;
    actor_label: string;
    action: string;
    target_type: string | null;
    target_id: string | null;
    details: string | null;
    impersonation_session_id: number | null;
    created_at: string;
  }>;
  technicalLogs?: Array<{
    id: number;
    level: string;
    source: string;
    message: string;
    details: string | null;
    resolved: number;
    created_at: string;
  }>;
  impersonationLogs?: Array<{
    id: number;
    student_name: string;
    student_code: string;
    reason: string;
    started_at: string;
    ended_at: string | null;
  }>;
  absenceLedger?: Array<{
    id: number;
    student_name: string;
    student_code: string;
    attendance_date: string;
    amount: number;
    status: string;
    recorded_by: string;
    reason: string | null;
    created_at: string;
    reversed_at: string | null;
  }>;
  teamAccessInfo?: { is_enabled: number; rotated_at: string | null; updated_at: string };
  sheikhOwner?: { id: number; full_name: string; phone: string; status: string; created_at: string } | null;
  dbInfo?: {
    engine: 'postgresql' | 'sqlite';
    envName: string | null;
    serverless: boolean;
  };
}

interface DatabaseStatus {
  status: string;
  integrityCheck: string;
  foreignKeysEnabled: boolean;
  engine?: 'postgresql' | 'sqlite';
  persistentDbConfigured?: boolean;
  connectionEnvVar?: string | null;
  serverlessRuntime?: boolean;
  tableCounts: Array<{ table: string; count: number }>;
}

export const AdminDashboard: React.FC<AdminDashboardProps> = ({
  session,
  deviceAccounts,
  realtimeTick,
  persistentDbConfigured,
  onRefreshBootstrap,
  onUpdateUser,
  onSwitchAccount,
  onAddDeviceAccount,
  onRemoveDeviceAccount,
  onStartImpersonation,
  onExitToAccountPortal,
  onLogout,
}) => {
  const isTeam = session.role === 'team';
  const isSheikh = session.role === 'sheikh';
  const isTeacher = session.role === 'teacher';

  const [section, setSection] = useState<AdminSection>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [data, setData] = useState<AdminOverviewData | null>(null);
  const [dbStatus, setDbStatus] = useState<DatabaseStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [maintenanceToggling, setMaintenanceToggling] = useState(false);
  const [showTourVideo, setShowTourVideo] = useState(false);
  const [showSwitcher, setShowSwitcher] = useState(false);
  const [sheikhWaStatus, setSheikhWaStatus] = useState<WhatsAppStatusPayload | null>(null);
  const [waMeLinks, setWaMeLinks] = useState<WaMeQuickSendPayload | null>(null);
  const [sheikhWaPromptDismissed, setSheikhWaPromptDismissed] = useState(false);
  const [sheikhWaQuickPhone, setSheikhWaQuickPhone] = useState('');
  const [sheikhWebhookUrl, setSheikhWebhookUrl] = useState('');
  const [sheikhWebhookToken, setSheikhWebhookToken] = useState('');
  const [sheikhWaQuickLoading, setSheikhWaQuickLoading] = useState(false);
  const [sheikhWaQuickError, setSheikhWaQuickError] = useState<string | null>(null);
  const [autoSendingStudentId, setAutoSendingStudentId] = useState<number | null>(null);
  const [autoSendingDailyAbsence, setAutoSendingDailyAbsence] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const hasLoadedOverviewRef = useRef(false);
  const lastOverviewAtRef = useRef(0);

  // Forms state
  const [newStudent, setNewStudent] = useState({
    fullName: '',
    phone: '',
    age: '12',
    isKhatem: false,
    groupId: '',
    password: '',
    parentWhatsapp: '',
    parentRelation: 'الأب',
  });
  const [newGroup, setNewGroup] = useState({
    name: '',
    teacherId: '',
    scheduleDays: 'السبت,الإثنين,الأربعاء',
    dailyTargetPages: '1',
  });
  const [memForm, setMemForm] = useState({
    studentId: '',
    surahName: 'البقرة',
    ayahFrom: '1',
    ayahTo: '10',
    pagesCount: '1',
    grade: 'ممتاز',
    score: '98',
    repetitionCount: '0',
    notes: '',
  });
  const [assignForm, setAssignForm] = useState({
    groupId: '',
    title: '',
    surahRange: '',
    dueDate: '',
  });
  const [attForm, setAttForm] = useState({
    studentId: '',
    attendanceDate: '',
    status: 'absent' as 'present' | 'absent' | 'excused',
    reason: '',
  });
  const [ptsForm, setPtsForm] = useState({
    studentId: '',
    amount: '25',
    category: 'reward',
    reason: '',
  });
  const [selectedStudentPoints, setSelectedStudentPoints] = useState<PointsSummary | null>(null);
  const [holidayDate, setHolidayDate] = useState('');
  const [holidayTitle, setHolidayTitle] = useState('');
  const [impersonateReason, setImpersonateReason] = useState('تشخيص حساب الطالب والتحقق من السجلات');
  const [newTeamCode, setNewTeamCode] = useState('');
  const [settingsDraft, setSettingsDraft] = useState<Partial<PlatformSettings>>({});
  const settingsDirtyRef = useRef(false);
  const attDateInitializedRef = useRef(false);
  const [rewardForm, setRewardForm] = useState({
    title: '',
    description: '',
    pointsCost: '100',
    stock: '10',
    imageUrl: '',
  });
  const [showNotifModal, setShowNotifModal] = useState(false);
  const [notifForm, setNotifForm] = useState({ targetType: 'students', studentId: '', title: '', body: '' });

  // Student Wird & Recitation Panel State
  const [selectedWirdStudent, setSelectedWirdStudent] = useState<AdminOverviewData['students'][number] | null>(null);
  const [studentWirds, setStudentWirds] = useState<StudentWird[]>([]);
  const [wirdsLoading, setWirdsLoading] = useState(false);
  const [wirdNotice, setWirdNotice] = useState<string | null>(null);
  const [wirdError, setWirdError] = useState<string | null>(null);
  const [wirdDraftItems, setWirdDraftItems] = useState<
    Array<{ tempId: string; wirdType: 'madi' | 'lawh'; contentTitle: string; notes: string; targetDate: string }>
  >([]);
  const [nextWirdInputs, setNextWirdInputs] = useState<Record<number, { contentTitle: string; targetDate: string }>>({});
  const [quickAttLoadingId, setQuickAttLoadingId] = useState<number | null>(null);
  const [studentSearch, setStudentSearch] = useState('');

  // Passwordless Self Profile State (Sheikh & Teacher)
  const [profileForm, setProfileForm] = useState({
    fullName: session.user?.full_name || '',
    phone: session.user?.phone || '',
    specialization: session.user?.specialization || '',
    experienceYears: String(session.user?.experience_years ?? 1),
  });
  const [profileSaving, setProfileSaving] = useState(false);

  useEffect(() => {
    if (session.user) {
      setProfileForm({
        fullName: session.user.full_name || '',
        phone: session.user.phone || '',
        specialization: session.user.specialization || '',
        experienceYears: String(session.user.experience_years ?? 1),
      });
    }
  }, [session.user]);

  const getTomorrowDateStr = (todayStr?: string) => {
    const base = todayStr && /^\d{4}-\d{2}-\d{2}$/.test(todayStr) ? new Date(`${todayStr}T12:00:00Z`) : new Date();
    base.setUTCDate(base.getUTCDate() + 1);
    return base.toISOString().slice(0, 10);
  };

  const loadOverview = useCallback(async (silent = false) => {
    if (!silent) {
      setError(null);
    }
    try {
      const shouldLoadWaMeLinks = !silent || section === 'whatsapp' || section === 'attendance';
      const [ov, links] = await Promise.all([
        apiRequest<AdminOverviewData>('/api/admin/overview'),
        shouldLoadWaMeLinks
          ? apiRequest<WaMeQuickSendPayload>('/api/admin/whatsapp/wa-me-links').catch(() => null)
          : Promise.resolve(null),
      ]);
      hasLoadedOverviewRef.current = true;
      lastOverviewAtRef.current = Date.now();
      setData(ov);
      if (links) {
        setWaMeLinks(links);
      }
      if (!settingsDirtyRef.current) {
        setSettingsDraft(ov.settings);
      }
      if (!attDateInitializedRef.current) {
        attDateInitializedRef.current = true;
        setAttForm((prev) => (prev.attendanceDate ? prev : { ...prev, attendanceDate: ov.stats.todayCairo }));
      }
      if ((isTeam || isSheikh) && section === 'database') {
        const dbs = await apiRequest<DatabaseStatus>('/api/admin/database-status');
        setDbStatus(dbs);
      }
    } catch (err) {
      if (!silent || !hasLoadedOverviewRef.current) {
        setError(err instanceof Error ? err.message : 'تعذر تحميل بيانات الإدارة.');
      }
    } finally {
      setLoading(false);
    }
  }, [isTeam, isSheikh, section]);

  useEffect(() => {
    void loadOverview(hasLoadedOverviewRef.current);
  }, [loadOverview, realtimeTick]);

  const loadSheikhWhatsAppStatus = useCallback(async () => {
    if (!isSheikh) return;
    try {
      const wa = await apiRequest<WhatsAppStatusPayload>('/api/admin/whatsapp/status');
      setSheikhWaStatus(wa);
      if (wa.settings?.webhook_url) {
        setSheikhWebhookUrl((prev) => prev || wa.settings.webhook_url);
      }
    } catch {
      // Ignore background check error
    }
  }, [isSheikh]);

  useEffect(() => {
    if (!isSheikh) {
      setSheikhWaStatus(null);
      return;
    }
    setSheikhWaPromptDismissed(false);
    setSheikhWaQuickPhone((prev) => prev || session.user?.phone || '');
    void loadSheikhWhatsAppStatus();
  }, [isSheikh, session.user?.id, session.user?.phone, loadSheikhWhatsAppStatus]);

  useEffect(() => {
    if (isSheikh) {
      void loadSheikhWhatsAppStatus();
    }
  }, [isSheikh, section, loadSheikhWhatsAppStatus]);

  useEffect(() => {
    const st = sheikhWaStatus?.runtime.connectionState;
    if (!isSheikh || (st !== 'connecting' && st !== 'pairing_ready' && st !== 'qr_ready')) return;
    const timer = window.setInterval(() => {
      void loadSheikhWhatsAppStatus();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [isSheikh, sheikhWaStatus?.runtime.connectionState, loadSheikhWhatsAppStatus]);

  // Periodically tick due scheduled WhatsApp/auto-absence jobs while staff/admin dashboard is open
  useEffect(() => {
    let active = true;
    const tick = () => {
      if (!active || document.visibilityState === 'hidden') return;
      void apiRequest<{ ok: boolean; settings?: WhatsAppStatusPayload['settings'] } & Partial<WhatsAppStatusPayload>>(
        '/api/admin/whatsapp/cron-tick',
        { method: 'POST' }
      )
        .then((res) => {
          if (active && isSheikh && res?.settings && res?.runtime) {
            setSheikhWaStatus(res as WhatsAppStatusPayload);
          }
        })
        .catch(() => undefined);
    };
    const initialTimer = window.setTimeout(tick, 2500);
    const interval = window.setInterval(tick, 60_000);
    return () => {
      active = false;
      window.clearTimeout(initialTimer);
      window.clearInterval(interval);
    };
  }, [isSheikh]);

  const handleQuickMobileWhatsAppLink = async (e: React.FormEvent) => {
    e.preventDefault();
    setSheikhWaQuickError(null);
    setSheikhWaQuickLoading(true);
    try {
      const res = await apiRequest<WhatsAppStatusPayload & { ok: boolean }>(
        '/api/admin/whatsapp/pairing-code',
        {
          method: 'POST',
          body: JSON.stringify({ phone: sheikhWaQuickPhone }),
        }
      );
      setSheikhWaStatus(res);
      const code = res.runtime?.pairingCode;
      if (code) {
        await navigator.clipboard?.writeText(code).catch(() => undefined);
        if (/Android|iPhone|iPad|iPod/i.test(navigator.userAgent)) {
          window.location.href = 'whatsapp://';
        }
      }
    } catch (err) {
      setSheikhWaQuickError(err instanceof Error ? err.message : 'تعذر بدء ربط الواتساب.');
    } finally {
      setSheikhWaQuickLoading(false);
    }
  };

  const handleQuickWebhookWhatsAppLink = async (e: React.FormEvent) => {
    e.preventDefault();
    setSheikhWaQuickError(null);
    setSheikhWaQuickLoading(true);
    try {
      await apiRequest('/api/admin/whatsapp/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          connection_mode: 'webhook',
          sheikh_phone: sheikhWaQuickPhone,
          webhook_url: sheikhWebhookUrl,
          ...(sheikhWebhookToken.trim() ? { webhook_token: sheikhWebhookToken.trim() } : {}),
        }),
      });
      await loadSheikhWhatsAppStatus();
      setNotice('تم تفعيل ربط الواتساب عبر بوابة HTTP Webhook بنجاح.');
      setSheikhWaPromptDismissed(true);
    } catch (err) {
      setSheikhWaQuickError(err instanceof Error ? err.message : 'تعذر حفظ إعدادات بوابة Webhook.');
    } finally {
      setSheikhWaQuickLoading(false);
    }
  };

  const handleQuickWaMeActivate = async () => {
    setSheikhWaQuickError(null);
    setSheikhWaQuickLoading(true);
    try {
      await apiRequest('/api/admin/whatsapp/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          connection_mode: 'wa_me',
          ...(sheikhWaQuickPhone.trim() ? { sheikh_phone: sheikhWaQuickPhone.trim() } : {}),
        }),
      });
      await loadSheikhWhatsAppStatus();
      setNotice('تم تفعيل وضع الإرسال السريع عبر رابط واتساب المباشر (wa.me) مجاناً!');
      setSheikhWaPromptDismissed(true);
    } catch (err) {
      setSheikhWaQuickError(err instanceof Error ? err.message : 'تعذر تفعيل وضع wa.me.');
    } finally {
      setSheikhWaQuickLoading(false);
    }
  };

  const canAutoSendWa =
    !isTeacher &&
    Boolean(
      sheikhWaStatus &&
        (sheikhWaStatus.settings.connection_mode !== 'wa_me' ||
          (sheikhWaStatus.settings.green_api_url &&
            sheikhWaStatus.settings.green_api_instance_id &&
            sheikhWaStatus.settings.hasGreenApiToken))
    );

  const ensureGreenApiActiveIfSaved = async () => {
    if (
      sheikhWaStatus?.settings.connection_mode === 'wa_me' &&
      sheikhWaStatus.settings.green_api_url &&
      sheikhWaStatus.settings.green_api_instance_id &&
      sheikhWaStatus.settings.hasGreenApiToken
    ) {
      await apiRequest('/api/admin/whatsapp/settings', {
        method: 'PATCH',
        body: JSON.stringify({ connection_mode: 'green_api' }),
      });
    }
  };

  const handleAutoSendStudentReport = async (studentId: number, studentName: string) => {
    setAutoSendingStudentId(studentId);
    setError(null);
    setNotice(null);
    try {
      await ensureGreenApiActiveIfSaved();
      const res = await apiRequest<
        WhatsAppStatusPayload & {
          ok: boolean;
          result: { sentCount: number; failedCount: number; errors?: Array<{ studentName: string; error: string }> };
        }
      >('/api/admin/whatsapp/send-weekly-reports', {
        method: 'POST',
        body: JSON.stringify({ studentId }),
      });
      setSheikhWaStatus(res);
      if (res.result?.sentCount > 0) {
        showSuccess(`تم إرسال التقرير التفصيلي لولي أمر الطالب ${studentName} آلياً بنجاح.`);
      } else {
        setError(res.result?.errors?.[0]?.error || `تعذر إرسال تقرير الطالب ${studentName} آلياً.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : `تعذر إرسال تقرير الطالب ${studentName} آلياً.`);
    } finally {
      setAutoSendingStudentId(null);
    }
  };

  const handleAutoSendDailyAbsence = async () => {
    setAutoSendingDailyAbsence(true);
    setError(null);
    setNotice(null);
    try {
      await ensureGreenApiActiveIfSaved();
      const res = await apiRequest<WhatsAppStatusPayload & { ok: boolean; result: { absentCount?: number } }>(
        '/api/admin/whatsapp/send-daily-absence',
        { method: 'POST' }
      );
      setSheikhWaStatus(res);
      showSuccess(`تم إرسال قائمة الغياب اليومي لجروب الشيخ آلياً (الغائبون: ${res.result?.absentCount ?? 0}).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إرسال قائمة الغياب اليومي آلياً.');
    } finally {
      setAutoSendingDailyAbsence(false);
    }
  };

  // Keep Admin/Sheikh dashboard synced across mobile APK & serverless instances
  useEffect(() => {
    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadOverview(true);
      }
    }, 15_000);
    const onFocusOrVisible = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastOverviewAtRef.current >= 10_000) {
        void loadOverview(true);
      }
    };
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
    };
  }, [loadOverview]);

  // Automatic daily rollover refresh at 3:00 AM Cairo time
  useEffect(() => {
    const interval = window.setInterval(() => {
      if (data?.stats?.todayCairo && getClientAcademyDateCairo() !== data.stats.todayCairo) {
        void loadOverview(true);
      }
    }, 30_000);
    return () => window.clearInterval(interval);
  }, [data?.stats?.todayCairo, loadOverview]);

  const showSuccess = (msg: string) => {
    setNotice(msg);
    setError(null);
  };

  const handleUserStatus = async (userId: number, status: 'active' | 'suspended') => {
    try {
      await apiRequest(`/api/admin/users/${userId}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      showSuccess('تم تحديث حالة الحساب بنجاح.');
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر التحديث.');
    }
  };

  const handleCreateStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiRequest<{ username: string; studentCode: string }>('/api/admin/students', {
        method: 'POST',
        body: JSON.stringify(newStudent),
      });
      setNewStudent({
        fullName: '',
        phone: '',
        age: '12',
        isKhatem: false,
        groupId: '',
        password: '',
        parentWhatsapp: '',
        parentRelation: 'الأب',
      });
      showSuccess(`تم إنشاء حساب الطالب (${res.studentCode} · ${res.username}) وتفعيله فوراً.`);
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إنشاء الطالب.');
    }
  };

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/api/admin/groups', { method: 'POST', body: JSON.stringify(newGroup) });
      setNewGroup({ name: '', teacherId: '', scheduleDays: 'السبت,الإثنين,الأربعاء', dailyTargetPages: '1' });
      showSuccess('تم إنشاء الحلقة الجديدة.');
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إنشاء الحلقة.');
    }
  };

  const handleRecordMemorization = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiRequest<{ earnedPoints: number; repDeduction: number }>('/api/admin/memorization', {
        method: 'POST',
        body: JSON.stringify(memForm),
      });
      showSuccess(
        `تم تسجيل التسميع بنجاح (+${res.earnedPoints} نقطة${res.repDeduction ? `، خصم تكرار -${res.repDeduction}` : ''}).`
      );
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تسجيل التسميع.');
    }
  };

  const handleCreateAssignment = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/api/admin/assignments', { method: 'POST', body: JSON.stringify(assignForm) });
      setAssignForm({ groupId: '', title: '', surahRange: '', dueDate: '' });
      showSuccess('تم إضافة الواجب بنجاح.');
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إضافة الواجب.');
    }
  };

  const handleMarkAttendance = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiRequest<{
        deductionApplied: boolean;
        alreadyDeducted: boolean;
        reversalApplied: boolean;
      }>('/api/admin/attendance', {
        method: 'POST',
        body: JSON.stringify(attForm),
      });
      if (res.deductionApplied) {
        showSuccess('تم تسجيل الغياب المؤكد وخصم 20 نقطة في دفتر النقاط.');
      } else if (res.alreadyDeducted) {
        showSuccess('الطالب مسجل غائب بالفعل لهذا التاريخ — لم يتم تكرار خصم الـ 20 نقطة.');
      } else if (res.reversalApplied) {
        showSuccess('تم تصحيح حالة الحضور وإنشاء معاملة عكسية (+20 نقطة) دون حذف السجل الأصلي.');
      } else {
        showSuccess('تم تحديث سجل الحضور بنجاح.');
      }
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تسجيل الحضور.');
    }
  };

  const handleQuickAttendance = async (studentId: number, status: 'present' | 'absent' | 'excused') => {
    setQuickAttLoadingId(studentId);
    try {
      const targetDate = data?.stats.todayCairo || new Date().toISOString().slice(0, 10);
      const res = await apiRequest<{
        deductionApplied: boolean;
        alreadyDeducted: boolean;
        reversalApplied: boolean;
      }>('/api/admin/attendance', {
        method: 'POST',
        body: JSON.stringify({
          studentId,
          attendanceDate: targetDate,
          status,
          reason: status === 'absent' ? 'تسجيل غياب من شريط الطالب' : '',
        }),
      });
      if (res.deductionApplied) {
        showSuccess('تم تسجيل غياب الطالب وخصم 20 نقطة.');
      } else if (res.alreadyDeducted) {
        showSuccess('الطالب مسجل غائب بالفعل اليوم — لم يتكرر الخصم.');
      } else if (res.reversalApplied) {
        showSuccess('تم تعديل الحالة واسترداد الـ 20 نقطة للطالب.');
      } else {
        showSuccess(status === 'present' ? 'تم تسجيل حضور الطالب.' : 'تم تسجيل الغياب بعذر.');
      }
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تسجيل الحضور.');
    } finally {
      setQuickAttLoadingId(null);
    }
  };

  const loadStudentWirds = async (studentId: number) => {
    setWirdsLoading(true);
    setWirdError(null);
    try {
      const res = await apiRequest<{
        student: { id: number; student_code: string; full_name: string; is_khatem: number };
        wirds: StudentWird[];
      }>(`/api/admin/students/${studentId}/wirds`);
      setStudentWirds(res.wirds || []);
      setSelectedWirdStudent((prev) => (prev && prev.id === studentId ? { ...prev, is_khatem: res.student.is_khatem } : prev));
    } catch (err) {
      setWirdError(err instanceof Error ? err.message : 'تعذر تحميل الماضي واللوح.');
    } finally {
      setWirdsLoading(false);
    }
  };

  const openStudentWirdPanel = async (student: AdminOverviewData['students'][number]) => {
    setSelectedWirdStudent(student);
    setWirdNotice(null);
    setWirdError(null);
    const tomorrow = getTomorrowDateStr(data?.stats.todayCairo);
    setWirdDraftItems([
      {
        tempId: `${Date.now()}_madi`,
        wirdType: 'madi',
        contentTitle: '',
        notes: '',
        targetDate: tomorrow,
      },
    ]);
    await loadStudentWirds(student.id);
  };

  const handleAddWirdDraft = (wirdType: 'madi' | 'lawh') => {
    const tomorrow = getTomorrowDateStr(data?.stats.todayCairo);
    setWirdDraftItems((prev) => [
      ...prev,
      {
        tempId: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        wirdType,
        contentTitle: '',
        notes: '',
        targetDate: tomorrow,
      },
    ]);
  };

  const handleSaveWirdBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedWirdStudent) return;
    setWirdError(null);
    const validItems = wirdDraftItems.filter((it) => it.contentTitle.trim().length > 0);
    if (validItems.length === 0) {
      setWirdError('يرجى كتابة ماضي أو لوح واحد على الأقل قبل الحفظ والتأكيد.');
      return;
    }
    try {
      const res = await apiRequest<{ ok: boolean; count: number }>('/api/admin/wirds/batch', {
        method: 'POST',
        body: JSON.stringify({
          studentId: selectedWirdStudent.id,
          items: validItems,
        }),
      });
      setWirdNotice(`تم حفظ وتأكيد (${res.count}) عناصر وإرسالها لحساب الطالب بنجاح.`);
      const tomorrow = getTomorrowDateStr(data?.stats.todayCairo);
      setWirdDraftItems([
        {
          tempId: `${Date.now()}_next`,
          wirdType: 'madi',
          contentTitle: '',
          notes: '',
          targetDate: tomorrow,
        },
      ]);
      await loadStudentWirds(selectedWirdStudent.id);
    } catch (err) {
      setWirdError(err instanceof Error ? err.message : 'تعذر حفظ الماضي واللوح.');
    }
  };

  const handleGradeWird = async (wird: StudentWird, grade: '10' | '9' | '8' | '7' | 'إعادة') => {
    if (!selectedWirdStudent) return;
    setWirdError(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        isRepeat: boolean;
        needsNextDayAssignment: boolean;
        nextTargetDate: string;
        promptMessage: string;
      }>(`/api/admin/wirds/${wird.id}/grade`, {
        method: 'POST',
        body: JSON.stringify({ grade }),
      });
      setWirdNotice(res.promptMessage);
      if (res.needsNextDayAssignment) {
        setNextWirdInputs((prev) => ({
          ...prev,
          [wird.id]: {
            contentTitle: '',
            targetDate: res.nextTargetDate || getTomorrowDateStr(data?.stats.todayCairo),
          },
        }));
      }
      await Promise.all([loadStudentWirds(selectedWirdStudent.id), loadOverview()]);
    } catch (err) {
      setWirdError(err instanceof Error ? err.message : 'تعذر رصد الدرجة.');
    }
  };

  const handleSaveNextDayWird = async (gradedWird: StudentWird) => {
    if (!selectedWirdStudent) return;
    const draft = nextWirdInputs[gradedWird.id];
    const content = draft?.contentTitle?.trim() || '';
    if (!content) {
      setWirdError('يرجى كتابة حفظ الطالب لليوم التالي أولاً.');
      return;
    }
    setWirdError(null);
    try {
      const targetDate = draft?.targetDate || getTomorrowDateStr(data?.stats.todayCairo);
      await apiRequest('/api/admin/wirds/batch', {
        method: 'POST',
        body: JSON.stringify({
          studentId: selectedWirdStudent.id,
          replaceForWirdId: gradedWird.id,
          items: [
            {
              wirdType: gradedWird.wird_type,
              contentTitle: content,
              notes: '',
              targetDate,
            },
          ],
        }),
      });
      setWirdNotice(
        `تم تحديد حفظ اليوم التالي للـ${gradedWird.wird_type === 'madi' ? 'ماضي' : 'لوح'} وإرساله للطالب.`
      );
      await loadStudentWirds(selectedWirdStudent.id);
    } catch (err) {
      setWirdError(err instanceof Error ? err.message : 'تعذر حفظ الورد التالي.');
    }
  };

  const handleDeleteWird = async (wirdId: number) => {
    if (!selectedWirdStudent) return;
    try {
      await apiRequest(`/api/admin/wirds/${wirdId}`, { method: 'DELETE' });
      await loadStudentWirds(selectedWirdStudent.id);
    } catch (err) {
      setWirdError(err instanceof Error ? err.message : 'تعذر حذف العنصر.');
    }
  };

  const handleToggleStudentKhatem = async () => {
    if (!selectedWirdStudent) return;
    const nextKhatem = !Boolean(selectedWirdStudent.is_khatem);
    try {
      await apiRequest(`/api/admin/users/${selectedWirdStudent.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isKhatem: nextKhatem }),
      });
      setSelectedWirdStudent((prev) => (prev ? { ...prev, is_khatem: nextKhatem ? 1 : 0 } : null));
      if (nextKhatem) {
        setWirdDraftItems((prev) => prev.filter((it) => it.wirdType === 'madi'));
      }
      setWirdNotice(nextKhatem ? 'تم تحديث الطالب إلى: خاتم للقرآن الكريم (ماضي فقط).' : 'تم تحديث الطالب إلى: غير خاتم (ماضي ولوح).');
      await loadOverview();
    } catch (err) {
      setWirdError(err instanceof Error ? err.message : 'تعذر تحديث حالة الطالب.');
    }
  };

  const handleAdjustPoints = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/api/admin/points/adjust', { method: 'POST', body: JSON.stringify(ptsForm) });
      setPtsForm((prev) => ({ ...prev, reason: '' }));
      showSuccess('تم تسجيل معاملة النقاط بنجاح.');
      if (ptsForm.studentId) {
        const s = await apiRequest<PointsSummary>(`/api/admin/students/${ptsForm.studentId}/points`);
        setSelectedStudentPoints(s);
      }
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تعديل النقاط.');
    }
  };

  const handleSaveSettings = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    try {
      await apiRequest('/api/admin/settings', {
        method: 'PATCH',
        body: JSON.stringify(settingsDraft),
      });
      settingsDirtyRef.current = false;
      showSuccess('تم حفظ الإعدادات وتطبيقها فوراً.');
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ الإعدادات.');
    }
  };

  const handleAddHoliday = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/api/admin/holidays', {
        method: 'POST',
        body: JSON.stringify({ holidayDate, title: holidayTitle }),
      });
      setHolidayDate('');
      setHolidayTitle('');
      showSuccess('تمت إضافة العطلة الرسمية.');
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إضافة العطلة.');
    }
  };

  const handleRewardDecision = async (id: number, status: 'approved' | 'rejected') => {
    try {
      await apiRequest(`/api/admin/reward-requests/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      showSuccess(status === 'approved' ? 'تم اعتماد المكافأة وخصم النقاط.' : 'تم رفض الطلب.');
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحديث الطلب.');
    }
  };

  const handleRewardImageChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 2.5 * 1024 * 1024) {
      setError('حجم الصورة كبير جداً. الحد الأقصى 2.5 ميجابايت.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setRewardForm((prev) => ({ ...prev, imageUrl: reader.result as string }));
      }
    };
    reader.readAsDataURL(file);
  };

  const handleCreateReward = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/api/admin/rewards', { method: 'POST', body: JSON.stringify(rewardForm) });
      setRewardForm({ title: '', description: '', pointsCost: '100', stock: '10', imageUrl: '' });
      showSuccess('تمت إضافة المكافأة.');
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إضافة المكافأة.');
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setProfileSaving(true);
    try {
      const res = await apiRequest<{ ok: boolean; user: AuthUser }>('/api/account/profile', {
        method: 'PATCH',
        body: JSON.stringify({
          fullName: profileForm.fullName,
          phone: profileForm.phone,
          ...(isTeacher
            ? {
                specialization: profileForm.specialization,
                experienceYears: Number(profileForm.experienceYears) || 0,
              }
            : {}),
        }),
      });
      if (res.user && onUpdateUser) {
        onUpdateUser(res.user);
      }
      showSuccess('تم تحديث بيانات حسابك بنجاح بدون الحاجة لكلمة مرور.');
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ بيانات الحساب.');
    } finally {
      setProfileSaving(false);
    }
  };

  const handleDeleteReward = async (rewardId: number) => {
    try {
      await apiRequest(`/api/admin/rewards/${rewardId}`, { method: 'DELETE' });
      showSuccess('تم حذف الجائزة.');
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حذف الجائزة.');
    }
  };

  const handleUpdateTeamAccessCode = async (payload: { newAccessCode?: string; isEnabled?: boolean }) => {
    try {
      await apiRequest('/api/security/team-access-code', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setNewTeamCode('');
      showSuccess('تم تحديث إعدادات رمز دخول فريق التطوير بنجاح.');
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحديث رمز الفريق.');
    }
  };

  const handleTogglePlatformLock = async (enableLock: boolean) => {
    setMaintenanceToggling(true);
    setError(null);
    try {
      await apiRequest('/api/team/maintenance', {
        method: 'POST',
        body: JSON.stringify({ enabled: enableLock }),
      });
      settingsDirtyRef.current = false;
      showSuccess(
        enableLock
          ? 'تم إغلاق المنصة بالكامل أمام جميع المستخدمين لإجراء التحديثات.'
          : 'تم إلغاء القفل وإعادة فتح المنصة لجميع المستخدمين.'
      );
      await Promise.all([loadOverview(), onRefreshBootstrap ? Promise.resolve(onRefreshBootstrap()) : Promise.resolve()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تغيير حالة قفل المنصة.');
    } finally {
      setMaintenanceToggling(false);
    }
  };


  const handleSendNotification = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiRequest<{ count: number }>('/api/admin/notifications', {
        method: 'POST',
        body: JSON.stringify(notifForm),
      });
      setShowNotifModal(false);
      setNotifForm({ targetType: 'students', studentId: '', title: '', body: '' });
      showSuccess(`تم إرسال الإشعار بنجاح إلى ${res.count} مستخدم.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إرسال الإشعار.');
    }
  };

  // Sidebar Items (Technical/developer diagnostics kept in code and shown for Team only; clean office menu for Sheikh & Teacher)
  const teamSidebar: Array<{ id: AdminSection; label: string; icon: React.ReactNode }> = [
    { id: 'dashboard', label: isTeam ? 'لوحة الفريق' : isSheikh ? 'لوحة الشيخ المالك' : 'لوحة المعلم', icon: <Activity className="h-4 w-4" /> },
    { id: 'leaderboard', label: 'لوحة الشرف والترتيب', icon: <Trophy className="h-4 w-4" /> },
    { id: 'community', label: 'جروب المنصة', icon: <Users className="h-4 w-4" /> },
    { id: 'students', label: 'إدارة الطلاب', icon: <Users className="h-4 w-4" /> },
    ...(isTeacher ? [] : [{ id: 'teachers' as AdminSection, label: 'إدارة المعلمين', icon: <UserCheck className="h-4 w-4" /> }]),
    { id: 'groups', label: 'إدارة الحلقات والتسميع', icon: <FolderKanban className="h-4 w-4" /> },
    ...(isTeacher ? [] : [{ id: 'rewards' as AdminSection, label: 'الجوائز والمكافآت', icon: <Gift className="h-4 w-4" /> }]),
    { id: 'points', label: 'إدارة النقاط', icon: <Award className="h-4 w-4" /> },
    { id: 'attendance', label: 'إدارة الحضور والغياب', icon: <CalendarCheck className="h-4 w-4" /> },
    ...(isTeacher ? [] : [{ id: 'support' as AdminSection, label: 'محادثات دعم الطلاب', icon: <LifeBuoy className="h-4 w-4" /> }]),
    { id: 'ai_management', label: 'إدارة المساعد الذكي', icon: <Bot className="h-4 w-4" /> },
    ...(isTeacher ? [] : [{ id: 'whatsapp' as AdminSection, label: 'ربط الواتساب والتقارير', icon: <MessageCircle className="h-4 w-4" /> }]),
    ...(isTeacher ? [] : [{ id: 'registration' as AdminSection, label: 'إدارة التسجيل', icon: <ClipboardList className="h-4 w-4" /> }]),
    ...(isTeacher ? [] : [{ id: 'settings' as AdminSection, label: 'إعدادات المنصة', icon: <Settings className="h-4 w-4" /> }]),
    ...(isTeacher ? [] : [{ id: 'security' as AdminSection, label: 'إعدادات الأمان', icon: <Lock className="h-4 w-4" /> }]),
    ...(!isTeam ? [{ id: 'profile' as AdminSection, label: 'حسابي', icon: <UserCog className="h-4 w-4" /> }] : []),
    ...(isTeam ? [{ id: 'student_access' as AdminSection, label: 'معاينة حساب طالب', icon: <Eye className="h-4 w-4" /> }] : []),
    ...(isTeam ? [{ id: 'troubleshooting' as AdminSection, label: 'تشخيص وإصلاح المنصة', icon: <Wrench className="h-4 w-4" /> }] : []),
    ...(isTeam ? [{ id: 'database' as AdminSection, label: 'حالة قاعدة البيانات', icon: <Database className="h-4 w-4" /> }] : []),
    ...(isTeam ? [{ id: 'ai_permissions' as AdminSection, label: 'صلاحيات الذكاء الاصطناعي', icon: <Sliders className="h-4 w-4" /> }] : []),
    ...(isTeam ? [{ id: 'reports' as AdminSection, label: 'التقارير والإحصائيات', icon: <FileBarChart className="h-4 w-4" /> }] : []),
    ...(isTeam ? [{ id: 'audit' as AdminSection, label: 'سجل التدقيق', icon: <Shield className="h-4 w-4" /> }] : []),
  ];

  return (
    <div className="min-h-screen calm-ambient-bg text-slate-800 flex flex-col">
      {/* Top Bar matching calm style */}
      <header className="border-b border-slate-100 bg-white/90 backdrop-blur-sm sticky top-0 z-30">
        <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              className="rounded-xl border border-slate-200 p-2 text-slate-700 lg:hidden"
              aria-label="القائمة"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex items-center gap-2.5">
              <div className="h-10 w-10 shrink-0 overflow-hidden rounded-full border border-emerald-200 bg-emerald-50 shadow-xs">
                <img
                  src="/assets/aistudio/image_6d330e7c.png"
                  alt="الشيخ محمد عمارة السعدني"
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-cover object-top"
                />
              </div>
              <div>
                <div className="text-base sm:text-lg font-extrabold text-slate-900 whitespace-nowrap">
                  {isTeam ? 'لوحة فريق التطوير' : isSheikh ? 'لوحة المشرف العام' : 'لوحة المعلم'}
                </div>
                <div className="text-[11px] text-slate-500 hidden sm:block">
                  {data?.settings?.academy_name || 'منصة مكتب الشيخ محمد عمارة السعدني لتحفيظ القرآن الكريم'}
                </div>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => setShowTourVideo(true)}
              className="inline-flex items-center gap-1.5 rounded-full bg-sky-600 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-sky-700 whitespace-nowrap shrink-0 cursor-pointer"
              title="فيديو شرح المنصة بالذكاء الاصطناعي"
            >
              <Film className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">فيديو شرح المنصة</span>
              <span className="sm:hidden">فيديو الشرح</span>
            </button>
            <PWAInstallButton />
            {!isTeacher && (
              <button
                type="button"
                onClick={() => setShowNotifModal(true)}
                className="relative rounded-full border border-slate-200/80 bg-white p-2 text-amber-500 shadow-xs hover:bg-amber-50 cursor-pointer"
                title="إرسال إشعار"
              >
                <Bell className="h-4 w-4" />
              </button>
            )}
            <span className="hidden md:inline text-xs font-bold text-slate-600">
              {isTeam ? 'أهلاً بفريق التطوير' : isSheikh ? `أهلاً بالشيخ ${session.label}` : `أهلاً بالمعلم ${session.label}`}
            </span>
            {isTeam && data && (
              <button
                type="button"
                disabled={maintenanceToggling}
                onClick={() => handleTogglePlatformLock(!Boolean(data.settings.maintenance_mode))}
                className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-bold transition cursor-pointer disabled:opacity-50 ${
                  data.settings.maintenance_mode
                    ? 'bg-emerald-600 text-white hover:bg-emerald-700 shadow-xs'
                    : 'bg-rose-600 text-white hover:bg-rose-700 shadow-xs'
                }`}
              >
                {data.settings.maintenance_mode ? (
                  <>
                    <LockOpen className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">إلغاء القفل وفتح المنصة</span>
                    <span className="sm:hidden">فتح المنصة</span>
                  </>
                ) : (
                  <>
                    <Lock className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">قفل المنصة للتحديثات</span>
                    <span className="sm:hidden">قفل المنصة</span>
                  </>
                )}
              </button>
            )}
            <button
              type="button"
              onClick={() => void loadOverview(false)}
              className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5 text-sky-500" />
              تحديث
            </button>
            <button
              type="button"
              onClick={() => setShowSwitcher(true)}
              className="inline-flex items-center gap-1.5 rounded-full bg-violet-50 border border-violet-200 px-3.5 py-1.5 text-xs font-bold text-violet-800 hover:bg-violet-100 whitespace-nowrap shrink-0 cursor-pointer"
              title="تبديل الحساب أو إضافة حساب على نفس الجهاز"
            >
              <ArrowLeftRight className="h-3.5 w-3.5" />
              <span>تبديل الحساب ({deviceAccounts.length})</span>
            </button>
            <button
              type="button"
              onClick={onLogout}
              className="inline-flex items-center gap-1.5 rounded-full bg-rose-50 px-3.5 py-1.5 text-xs font-bold text-[#EF233C] hover:bg-rose-100 cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" />
              خروج
            </button>
          </div>
        </div>
      </header>

      <div className="mx-auto flex w-full max-w-[1440px] flex-1 gap-6 px-4 py-6 sm:px-6">
        {/* Sidebar */}
        <aside
          className={`${
            mobileMenuOpen ? 'fixed inset-y-0 right-0 z-40 w-68 bg-white p-4 shadow-xl overflow-y-auto' : 'hidden'
          } lg:block lg:w-64 lg:shrink-0`}
        >
          {mobileMenuOpen && (
            <div className="mb-4 flex items-center justify-between lg:hidden">
              <span className="font-bold text-slate-900">أقسام الإدارة</span>
              <button type="button" onClick={() => setMobileMenuOpen(false)}>
                <X className="h-5 w-5" />
              </button>
            </div>
          )}

          <nav className="space-y-1 rounded-3xl border border-slate-100 bg-white/95 p-3 shadow-[0_8px_30px_-10px_rgba(15,23,42,0.05)]">
            {teamSidebar.map((item) => {
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setSection(item.id);
                    setMobileMenuOpen(false);
                  }}
                  className={`flex w-full items-center gap-2.5 rounded-xl px-3.5 py-2.5 text-xs sm:text-sm font-bold transition-all cursor-pointer ${
                    active
                      ? 'bg-[#00A8E8] text-white shadow-[0_6px_16px_-4px_rgba(0,168,232,0.4)]'
                      : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                  }`}
                >
                  <span className={active ? 'text-white' : 'text-sky-500'}>{item.icon}</span>
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}

            <div className="mt-3 space-y-2 border-t border-slate-100 pt-3">
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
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
                  className="flex w-full items-center justify-center gap-2 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-2 text-xs font-bold text-emerald-800 transition hover:bg-emerald-100 cursor-pointer"
                >
                  <UserPlus className="h-3.5 w-3.5" />
                  إضافة حساب آخر
                </button>
              )}
            </div>
          </nav>
        </aside>

        {/* Main Viewport */}
        <main className="flex-1 min-w-0 space-y-6">
          {isTeam && data?.settings?.maintenance_mode ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs sm:text-sm font-bold text-rose-900">
              <div className="flex items-center gap-2">
                <Lock className="h-4 w-4 shrink-0 text-rose-600" />
                <span>
                  المنصة مقفولة حالياً وقت التحديثات: لا يمكن للطلاب أو المعلمين أو الشيخ أو الزوار الدخول، والمتاح فقط هو لوحة فريق العمل.
                </span>
              </div>
              <button
                type="button"
                disabled={maintenanceToggling}
                onClick={() => handleTogglePlatformLock(false)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
              >
                <LockOpen className="h-3.5 w-3.5" />
                فتح المنصة الآن
              </button>
            </div>
          ) : null}
          {persistentDbConfigured === false && !isTeacher && (
            <div className="rounded-2xl border border-amber-200 bg-amber-50/90 px-4 py-3 text-xs font-semibold text-amber-950">
              تنبيه: قاعدة البيانات الدائمة PostgreSQL غير مربوطة بعد في Vercel، لذلك لن تبقى البيانات ثابتة بين الطلبات. أضف رابط قاعدة البيانات في متغير البيئة{' '}
              <span className="font-mono-num font-bold" dir="ltr">STORAGE_URL</span> أو{' '}
              <span className="font-mono-num font-bold" dir="ltr">POSTGRES_URL</span> أو{' '}
              <span className="font-mono-num font-bold" dir="ltr">DATABASE_URL</span> ثم أعد النشر (Redeploy).
            </div>
          )}
          {isSheikh &&
            sheikhWaStatus &&
            sheikhWaStatus.settings.connection_mode !== 'wa_me' &&
            sheikhWaStatus.runtime.connectionState !== 'connected' &&
            !(
              sheikhWaStatus.settings.connection_mode === 'green_api' &&
              sheikhWaStatus.settings.green_api_url &&
              sheikhWaStatus.settings.green_api_instance_id &&
              sheikhWaStatus.settings.hasGreenApiToken
            ) &&
            !(sheikhWaStatus.settings.connection_mode === 'webhook' && sheikhWaStatus.settings.webhook_url) &&
            section !== 'whatsapp' && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-200 bg-emerald-50/90 px-4 py-3 text-xs sm:text-sm font-bold text-emerald-950">
                <div className="flex items-center gap-2">
                  <MessageCircle className="h-4 w-4 shrink-0 text-emerald-700" />
                  <span>
                    واتساب فضيلة الشيخ غير مربوط بعد — اربطه الآن لإرسال غياب 8:30 صباحاً لجروب الشيخ والتقارير الأسبوعية لأولياء الأمور.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setSection('whatsapp')}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-emerald-800 whitespace-nowrap cursor-pointer"
                >
                  <MessageCircle className="h-3.5 w-3.5" />
                  ربط واتساب الشيخ الآن
                </button>
              </div>
            )}
          {notice && (
            <div className="flex items-center justify-between rounded-2xl border border-emerald-100 bg-emerald-50/90 px-4 py-3 text-xs sm:text-sm font-semibold text-emerald-900">
              <span>{notice}</span>
              <button type="button" onClick={() => setNotice(null)}>
                <X className="h-4 w-4" />
              </button>
            </div>
          )}
          {error && (
            <div className="flex items-center justify-between rounded-2xl border border-rose-100 bg-rose-50 px-4 py-3 text-xs sm:text-sm font-semibold text-rose-800">
              <span>{error}</span>
              <button type="button" onClick={() => setError(null)}>
                <X className="h-4 w-4" />
              </button>
            </div>
          )}

          {loading || !data ? (
            <div className="rounded-3xl bg-white p-10 text-center text-sm text-slate-500 shadow-[0_8px_30px_-10px_rgba(15,23,42,0.05)]">
              جاري تحميل لوحة التحكم...
            </div>
          ) : (
            <>
              {/* 1. DASHBOARD OVERVIEW */}
              {section === 'dashboard' && (
                <div className="space-y-6">
                  {/* Greeting & Calm Action Pills */}
                  <div className="flex flex-wrap items-center justify-between gap-4 rounded-3xl bg-white p-5 shadow-[0_8px_30px_-10px_rgba(15,23,42,0.05)] border border-slate-100/80">
                    <div>
                      <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900">
                        أهلاً بك،{' '}
                        <span className="text-[#0096D6]">
                          {isTeam ? 'فريق التطوير' : isSheikh ? 'فضيلة الشيخ' : session.label}
                        </span>
                      </h1>
                      <p className="text-xs sm:text-sm text-slate-500 mt-1">
                        إدارة المعلمين والحلقات ومتابعة الإنجاز العام
                        {isTeam && (
                          <>
                            {' · تاريخ القاهرة: '}
                            <span className="font-mono-num">{data.stats.todayCairo}</span>
                          </>
                        )}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {isTeam && (
                        <button
                          type="button"
                          disabled={maintenanceToggling}
                          onClick={() => handleTogglePlatformLock(!Boolean(data.settings.maintenance_mode))}
                          className={`inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-bold whitespace-nowrap cursor-pointer disabled:opacity-50 ${
                            data.settings.maintenance_mode
                              ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                              : 'bg-rose-600 text-white hover:bg-rose-700'
                          }`}
                        >
                          {data.settings.maintenance_mode ? (
                            <>
                              <LockOpen className="h-4 w-4" />
                              إلغاء قفل التحديثات (فتح المنصة)
                            </>
                          ) : (
                            <>
                              <Lock className="h-4 w-4" />
                              قفل المنصة وقت التحديثات
                            </>
                          )}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setSection('students')}
                        className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-4 py-2 text-xs font-bold text-emerald-800 hover:bg-emerald-100 whitespace-nowrap cursor-pointer"
                      >
                        <BookOpen className="h-4 w-4 text-emerald-700" />
                        الطلاب والتسميع والغياب
                      </button>
                      <button
                        type="button"
                        onClick={() => setSection('ai_management')}
                        className="inline-flex items-center gap-1.5 rounded-full bg-sky-50 px-4 py-2 text-xs font-bold text-[#0086BA] hover:bg-sky-100 whitespace-nowrap cursor-pointer"
                      >
                        <Mic className="h-4 w-4" />
                        المساعد الصوتي الذكي
                      </button>
                      <button
                        type="button"
                        onClick={() => setSection('leaderboard')}
                        className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-4 py-2 text-xs font-bold text-amber-800 hover:bg-amber-100 whitespace-nowrap cursor-pointer"
                      >
                        <Trophy className="h-4 w-4 text-amber-600" />
                        لوحة الشرف والترتيب
                      </button>
                      <button
                        type="button"
                        onClick={() => setSection('community')}
                        className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 whitespace-nowrap cursor-pointer"
                      >
                        <Users className="h-4 w-4 text-sky-500" />
                        جروب المنصة
                      </button>
                      {!isTeacher && (
                        <button
                          type="button"
                          onClick={() => setSection('rewards')}
                          className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-4 py-2 text-xs font-bold text-amber-800 hover:bg-amber-100 whitespace-nowrap cursor-pointer"
                        >
                          <Gift className="h-4 w-4 text-amber-600" />
                          إضافة جائزة
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setSection('groups')}
                        className="inline-flex items-center gap-1.5 rounded-full bg-[#00A8E8] px-4 py-2 text-xs font-bold text-white shadow-xs hover:bg-[#0094CD] whitespace-nowrap cursor-pointer"
                      >
                        <FolderKanban className="h-4 w-4" />
                        إنشاء حلقة
                      </button>
                      {!isTeacher && (
                        <button
                          type="button"
                          onClick={() => setSection('whatsapp')}
                          className="inline-flex items-center gap-1.5 rounded-full bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700 whitespace-nowrap cursor-pointer"
                        >
                          <MessageCircle className="h-4 w-4" />
                          ربط الواتساب والتقارير
                        </button>
                      )}
                      {!isTeacher && (
                        <button
                          type="button"
                          onClick={() => setShowNotifModal(true)}
                          className="inline-flex items-center gap-1.5 rounded-full bg-violet-50 px-4 py-2 text-xs font-bold text-violet-700 hover:bg-violet-100 whitespace-nowrap cursor-pointer"
                        >
                          <Megaphone className="h-4 w-4" />
                          إضافة إشعار جديد
                        </button>
                      )}
                    </div>
                  </div>

                  {/* 4 Calm Pastel Stat Cards */}
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                    <div className="flex items-center justify-between rounded-3xl border border-slate-100 bg-white p-5 shadow-[0_8px_28px_-10px_rgba(15,23,42,0.05)]">
                      <div>
                        <div className="text-xs font-semibold text-slate-500">إجمالي الحلقات</div>
                        <div className="mt-1 font-mono-num text-3xl font-extrabold text-slate-900">{data.groups.length}</div>
                        <div className="text-[11px] font-semibold text-sky-600 mt-0.5">حلقة نشطة</div>
                      </div>
                      <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#E1F4FD] text-[#0096D6]">
                        <BookOpen className="h-6 w-6" />
                      </div>
                    </div>

                    <div className="flex items-center justify-between rounded-3xl border border-slate-100 bg-white p-5 shadow-[0_8px_28px_-10px_rgba(15,23,42,0.05)]">
                      <div>
                        <div className="text-xs font-semibold text-slate-500">عدد المعلمين</div>
                        <div className="mt-1 font-mono-num text-3xl font-extrabold text-slate-900">{data.stats.totalTeachers}</div>
                        <div className="text-[11px] font-semibold text-emerald-600 mt-0.5">
                          {data.stats.pendingTeachers} بانتظار الاعتماد
                        </div>
                      </div>
                      <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-600">
                        <GraduationCap className="h-6 w-6" />
                      </div>
                    </div>

                    <div className="flex items-center justify-between rounded-3xl border border-slate-100 bg-white p-5 shadow-[0_8px_28px_-10px_rgba(15,23,42,0.05)]">
                      <div>
                        <div className="text-xs font-semibold text-slate-500">إجمالي الطلاب</div>
                        <div className="mt-1 font-mono-num text-3xl font-extrabold text-slate-900">{data.stats.totalStudents}</div>
                        <div className="text-[11px] font-semibold text-amber-600 mt-0.5">
                          {data.stats.activeStudents} نشط · {data.stats.suspendedStudents} موقوف
                        </div>
                      </div>
                      <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-50 text-amber-500">
                        <Target className="h-6 w-6" />
                      </div>
                    </div>

                    <div className="flex items-center justify-between rounded-3xl border border-slate-100 bg-white p-5 shadow-[0_8px_28px_-10px_rgba(15,23,42,0.05)]">
                      <div>
                        <div className="text-xs font-semibold text-slate-500">فئة المستخدم</div>
                        <div className="mt-1 text-lg font-extrabold text-slate-900">
                          {isTeam ? 'فريق التطوير' : isSheikh ? 'مشرف عام' : 'معلم حلقة'}
                        </div>
                        <div className="text-[11px] font-semibold text-violet-600 mt-0.5">
                          {isTeacher ? 'إدارة الحلقات والتسميع' : 'صلاحيات كاملة'}
                        </div>
                      </div>
                      <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-violet-50 text-violet-600">
                        <Zap className="h-6 w-6" />
                      </div>
                    </div>
                  </div>

                  {/* Two-Column Teachers & Active Groups Panels */}
                  <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                    {/* Right Panel: قائمة المعلمين */}
                    <div className="rounded-3xl border border-slate-100 bg-white p-6 shadow-[0_8px_30px_-10px_rgba(15,23,42,0.05)]">
                      <div className="flex items-center justify-between mb-4">
                        <div className="flex items-center gap-2.5">
                          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600">
                            <GraduationCap className="h-5 w-5" />
                          </div>
                          <h2 className="text-base sm:text-lg font-extrabold text-slate-900">قائمة المعلمين</h2>
                        </div>
                        <span className="rounded-full bg-emerald-50 px-3 py-1 text-xs font-bold text-emerald-700">
                          {data.teachers.length} معلم
                        </span>
                      </div>

                      {data.teachers.length === 0 ? (
                        <div className="rounded-2xl bg-[#F8FAFC] p-6 text-center text-sm text-slate-500">
                          لا يوجد معلمون مسجلون حالياً.
                        </div>
                      ) : (
                        <div className="space-y-3">
                          {data.teachers.slice(0, 6).map((t) => (
                            <div
                              key={t.id}
                              className="flex items-center justify-between rounded-2xl bg-[#F8FAFC] px-4 py-3.5"
                            >
                              <div className="flex items-center gap-3">
                                <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-100 bg-white font-bold text-slate-700 shadow-2xs">
                                  {t.full_name.trim().charAt(0)}
                                </div>
                                <div>
                                  <div className="text-sm font-bold text-slate-900">{t.full_name}</div>
                                  <div className="text-xs text-slate-500 font-mono-num" dir="ltr">
                                    @{t.username} · {t.specialization}
                                  </div>
                                </div>
                              </div>
                              <div className="rounded-full bg-sky-50 px-3 py-1 text-xs font-bold text-[#0096D6]">
                                {t.status === 'active'
                                  ? `${data.groups.filter((g) => g.teacher_id === t.id).length} حلقات`
                                  : t.status === 'pending'
                                  ? 'قيد المراجعة'
                                  : 'موقوف'}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Left Panel: الحلقات النشطة */}
                    <div className="rounded-3xl border border-slate-100 bg-white p-6 shadow-[0_8px_30px_-10px_rgba(15,23,42,0.05)]">
                      <div className="flex items-center justify-between mb-4">
                        <div className="flex items-center gap-2.5">
                          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#E1F4FD] text-[#0096D6]">
                            <FolderKanban className="h-5 w-5" />
                          </div>
                          <h2 className="text-base sm:text-lg font-extrabold text-slate-900">الحلقات النشطة</h2>
                        </div>
                        <span className="rounded-full bg-[#E1F4FD] px-3 py-1 text-xs font-bold text-[#0096D6]">
                          {data.groups.length} حلقة
                        </span>
                      </div>

                      {data.groups.length === 0 ? (
                        <div className="rounded-2xl bg-[#F8FAFC] p-6 text-center text-sm text-slate-500">
                          لا توجد حلقات مضافة بعد.
                        </div>
                      ) : (
                        <div className="space-y-3">
                          {data.groups.slice(0, 6).map((g) => (
                            <div
                              key={g.id}
                              className="flex items-center justify-between rounded-2xl bg-[#F8FAFC] px-4 py-3.5"
                            >
                              <div className="flex items-center gap-3">
                                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-violet-50 text-violet-600">
                                  <BookOpen className="h-5 w-5" />
                                </div>
                                <div>
                                  <div className="text-sm font-bold text-slate-900">{g.name}</div>
                                  <div className="text-xs text-slate-500">
                                    المعلم: {g.teacher_name || 'غير محدد'} · {g.schedule_days}
                                  </div>
                                </div>
                              </div>
                              <div className="rounded-full bg-violet-50 px-3 py-1 text-center font-mono-num text-xs font-bold text-violet-700">
                                {g.student_count} طالب
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Additional Team Operational Telemetry Row (Hidden from regular Sheikh/Teacher view) */}
                  {isTeam && (
                    <div className="grid grid-cols-2 gap-4 sm:grid-cols-4 lg:grid-cols-6">
                      <div className="rounded-2xl border border-slate-200/80 bg-white p-4">
                        <div className="text-xs text-slate-500">الغياب اليوم</div>
                        <div className="mt-1 font-mono-num text-xl font-extrabold text-red-700">
                          {data.stats.todayAbsences}
                        </div>
                      </div>
                      <div className="rounded-2xl border border-slate-200/80 bg-white p-4">
                        <div className="text-xs text-slate-500">خصومات الغياب اليوم</div>
                        <div className="mt-1 font-mono-num text-xl font-extrabold text-red-700">
                          -{data.stats.todayAbsenceDeductions}
                        </div>
                      </div>
                      <div className="rounded-2xl border border-slate-200/80 bg-white p-4">
                        <div className="text-xs text-slate-500">نقاط ممنوحة اليوم</div>
                        <div className="mt-1 font-mono-num text-xl font-extrabold text-emerald-700">
                          +{data.stats.todayPointsAwarded}
                        </div>
                      </div>
                      <div className="rounded-2xl border border-slate-200/80 bg-white p-4">
                        <div className="text-xs text-slate-500">نقاط مخصومة اليوم</div>
                        <div className="mt-1 font-mono-num text-xl font-extrabold text-amber-700">
                          -{data.stats.todayPointsDeducted}
                        </div>
                      </div>
                      <div className="rounded-2xl border border-slate-200/80 bg-white p-4">
                        <div className="text-xs text-slate-500">محادثات دعم مفتوحة</div>
                        <div className="mt-1 font-mono-num text-xl font-extrabold text-slate-900">
                          {data.stats.openSupport} ({data.stats.unreadSupport} غير مقروء)
                        </div>
                      </div>
                      <div className="rounded-2xl border border-slate-200/80 bg-white p-4">
                        <div className="text-xs text-slate-500">حالة المنصة والأخطاء</div>
                        <div className="mt-1 text-sm font-extrabold text-emerald-700">
                          {data.settings.maintenance_mode ? 'صيانة' : 'مستقرة'} ·{' '}
                          <span className="font-mono-num text-slate-700">
                            {(data.technicalLogs || []).filter((l) => !l.resolved && l.level === 'error').length} أخطاء
                          </span>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* 2. STUDENTS MANAGEMENT */}
              {section === 'students' && (
                <div className="space-y-6">
                  {!isTeacher && (
                    <form onSubmit={handleCreateStudent} className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
                      <h2 className="text-base font-bold text-slate-900">إضافة حساب طالب جديد (تفعيل فوري)</h2>
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                        <input
                          type="text"
                          required
                          placeholder="الاسم الكامل"
                          value={newStudent.fullName}
                          onChange={(e) => setNewStudent({ ...newStudent, fullName: e.target.value })}
                          className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                        />
                        <input
                          type="tel"
                          required
                          dir="ltr"
                          placeholder="رقم الهاتف"
                          value={newStudent.phone}
                          onChange={(e) => setNewStudent({ ...newStudent, phone: e.target.value })}
                          className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                        />
                        <input
                          type="password"
                          required
                          minLength={6}
                          placeholder="كلمة المرور (6 أحرف+)"
                          value={newStudent.password}
                          onChange={(e) => setNewStudent({ ...newStudent, password: e.target.value })}
                          className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                        />
                        <input
                          type="number"
                          placeholder="العمر"
                          value={newStudent.age}
                          onChange={(e) => setNewStudent({ ...newStudent, age: e.target.value })}
                          className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                        />
                        <select
                          value={newStudent.isKhatem ? 'khatem' : 'not_khatem'}
                          onChange={(e) => setNewStudent({ ...newStudent, isKhatem: e.target.value === 'khatem' })}
                          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                        >
                          <option value="not_khatem">غير خاتم (ماضي ولوح)</option>
                          <option value="khatem">خاتم للقرآن الكريم (ماضي فقط)</option>
                        </select>
                        <select
                          value={newStudent.groupId}
                          onChange={(e) => setNewStudent({ ...newStudent, groupId: e.target.value })}
                          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                        >
                          <option value="">بدون حلقة</option>
                          {data.groups.map((g) => (
                            <option key={g.id} value={g.id}>
                              {g.name}
                            </option>
                          ))}
                        </select>
                        <select
                          value={newStudent.parentRelation}
                          onChange={(e) => setNewStudent({ ...newStudent, parentRelation: e.target.value })}
                          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                        >
                          <option value="الأب">واتساب الأب</option>
                          <option value="الأم">واتساب الأم</option>
                          <option value="ولي الأمر">واتساب ولي الأمر</option>
                        </select>
                        <input
                          type="tel"
                          dir="ltr"
                          placeholder="رقم واتساب ولي الأمر (اختياري)"
                          value={newStudent.parentWhatsapp}
                          onChange={(e) => setNewStudent({ ...newStudent, parentWhatsapp: e.target.value })}
                          className="sm:col-span-2 rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono-num"
                        />
                      </div>
                      <button
                        type="submit"
                        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-800 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-900 cursor-pointer"
                      >
                        <Plus className="h-4 w-4" />
                        إنشاء وتفعيل الطالب
                      </button>
                    </form>
                  )}

                  <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h2 className="text-base font-extrabold text-slate-900">
                          قائمة الطلاب ({data.students.length}) — التسميع والماضي والحضور
                        </h2>
                        <p className="text-xs text-slate-500 mt-0.5">
                          اضغط على شريط أي طالب للدخول للتسميع وإضافة الماضيات والألواح ورصد الدرجات، أو حدد حضوره وغيابه مباشرة من الشريط.
                        </p>
                      </div>
                      <input
                        type="text"
                        placeholder="ابحث باسم الطالب أو الكود..."
                        value={studentSearch}
                        onChange={(e) => setStudentSearch(e.target.value)}
                        className="w-full sm:w-64 rounded-xl border border-slate-200 bg-[#F8FAFC] px-3.5 py-2 text-xs focus:border-[#00A8E8] focus:bg-white focus:outline-none"
                      />
                    </div>

                    {/* Daily 3:00 AM Cairo cycle banner + Direct WhatsApp Absence Send */}
                    {(() => {
                      const fallbackDaily = buildFallbackDailyAbsenceWaMe({
                        todayCairo: data.stats.todayCairo,
                        students: data.students,
                        todayAttendance: data.todayAttendance,
                        holidayTitle:
                          data.holidays.find((h) => h.holiday_date === data.stats.todayCairo)?.title || null,
                      });
                      const dailyMessage = waMeLinks?.dailyAbsence?.message || fallbackDaily.message;
                      const dailyWaUrl = waMeLinks?.dailyAbsence?.waMeUrl || fallbackDaily.waMeUrl;
                      const absentStudentsList =
                        waMeLinks?.dailyAbsence?.absentStudents ||
                        data.students
                          .filter((st) => {
                            if (st.status !== 'active' || !st.must_attend) return false;
                            const rec = data.todayAttendance.find((a) => a.student_id === st.id);
                            return !rec || rec.status === 'absent';
                          })
                          .map((st) => ({
                            id: st.id,
                            student_code: st.student_code,
                            full_name: st.full_name,
                            group_name: st.group_name,
                            status: (data.todayAttendance.find((a) => a.student_id === st.id)?.status === 'absent'
                              ? 'absent'
                              : 'unmarked') as 'absent' | 'unmarked',
                          }));

                      return (
                        <div className="rounded-2xl border border-sky-100 bg-[#F0F9FF] px-4 py-3 text-xs space-y-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="font-bold text-[#0077A8]">
                              اليوم الدراسي: <span className="font-mono-num">{data.stats.todayCairo}</span> · يتجدد الحضور والغياب تلقائياً كل يوم الساعة 3:00 صباحاً بتوقيت القاهرة
                            </div>
                            <div className="flex flex-wrap items-center gap-2 font-bold">
                              <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-emerald-800">
                                حاضر: {data.todayAttendance.filter((a) => a.status === 'present').length}
                              </span>
                              <span className="rounded-full bg-rose-100 px-2.5 py-0.5 text-rose-800">
                                غائب: {data.todayAttendance.filter((a) => a.status === 'absent').length}
                              </span>
                              <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-amber-800">
                                بعذر: {data.todayAttendance.filter((a) => a.status === 'excused').length}
                              </span>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-sky-200/70 pt-2.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-extrabold text-slate-800">
                                قائمة الغياب اليومي ({absentStudentsList.length}):
                              </span>
                              {absentStudentsList.length === 0 ? (
                                <span className="text-emerald-700 font-bold">لا يوجد غياب حتى الآن</span>
                              ) : (
                                <>
                                  {absentStudentsList.slice(0, 5).map((abs) => (
                                    <span
                                      key={abs.id}
                                      className="rounded-lg border border-rose-200 bg-white px-2 py-0.5 text-[11px] font-bold text-rose-800"
                                    >
                                      {abs.full_name}
                                    </span>
                                  ))}
                                  {absentStudentsList.length > 5 && (
                                    <span className="text-[11px] font-bold text-slate-500">
                                      +{absentStudentsList.length - 5} آخرين
                                    </span>
                                  )}
                                </>
                              )}
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                              {canAutoSendWa && (
                                <button
                                  type="button"
                                  disabled={autoSendingDailyAbsence}
                                  onClick={() => void handleAutoSendDailyAbsence()}
                                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#00A8E8] px-3 py-1.5 text-xs font-extrabold text-white shadow-2xs hover:bg-[#0094CD] disabled:opacity-50 whitespace-nowrap cursor-pointer"
                                >
                                  <Send className="h-3.5 w-3.5" />
                                  {autoSendingDailyAbsence ? 'جاري الإرسال...' : 'إرسال آلي للجروب'}
                                </button>
                              )}
                              <a
                                href={dailyWaUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={() =>
                                  logWaMeQuickSendBackground({
                                    jobType: 'daily_absence_group',
                                    recipient: 'wa.me (قائمة الغياب اليومي)',
                                    recipientName: 'قائمة الغياب اليومي',
                                    messageBody: dailyMessage,
                                  })
                                }
                                className="inline-flex items-center gap-1.5 rounded-xl bg-[#25D366] px-3.5 py-1.5 text-xs font-extrabold text-white shadow-2xs hover:bg-[#1FB857] whitespace-nowrap"
                              >
                                <MessageCircle className="h-3.5 w-3.5" />
                                إرسال واتساب
                              </a>
                            </div>
                          </div>
                        </div>
                      );
                    })()}

                    {data.dbInfo?.engine === 'sqlite' && (
                      <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900">
                        تعمل المنصة حالياً بقاعدة بيانات محلية (SQLite) على هذا الرابط فقط. لظهور الطلاب المسجلين من تطبيق الموبايل (APK) أو رابط آخر لدى الشيخ مباشرة، تأكد من فتح نفس رابط الـ APK أو ربط قاعدة بيانات PostgreSQL السحابية المشتركة.
                      </div>
                    )}

                    {data.students.length === 0 ? (
                      <p className="text-sm text-slate-500">لا يوجد طلاب مسجلون حتى الآن.</p>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-right text-sm">
                          <thead className="border-b border-slate-200 text-xs text-slate-500">
                            <tr>
                              <th className="py-2.5 px-3">الطالب (اضغط للدخول والتسميع)</th>
                              <th className="py-2.5 px-3">الختم / الحلقة</th>
                              <th className="py-2.5 px-3">الرصيد</th>
                              <th className="py-2.5 px-3">حضور اليوم ({data.stats.todayCairo})</th>
                              <th className="py-2.5 px-3">التسميع وإجراءات</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {data.students
                              .filter((st) => {
                                const q = studentSearch.trim().toLowerCase();
                                if (!q) return true;
                                return (
                                  st.full_name.toLowerCase().includes(q) ||
                                  st.student_code.toLowerCase().includes(q) ||
                                  st.username.toLowerCase().includes(q)
                                );
                              })
                              .map((st) => {
                                const todayRec = data.todayAttendance.find((a) => a.student_id === st.id);
                                const isPresent = todayRec?.status === 'present';
                                const isAbsent = todayRec?.status === 'absent';
                                const isExcused = todayRec?.status === 'excused';
                                const isBusy = quickAttLoadingId === st.id;
                                const pendingCount = (data.studentWirds || []).filter(
                                  (w) => w.student_id === st.id && w.status === 'pending'
                                ).length;

                                return (
                                  <tr
                                    key={st.id}
                                    onClick={() => openStudentWirdPanel(st)}
                                    className="hover:bg-sky-50/50 transition cursor-pointer"
                                  >
                                    <td className="py-3 px-3">
                                      <div className="text-right group">
                                        <div className="flex flex-wrap items-center gap-2">
                                          <span className="font-bold text-slate-900 group-hover:text-[#0096D6]">
                                            {st.full_name}
                                          </span>
                                          {(() => {
                                            const serverRep = waMeLinks?.studentReports?.[st.id];
                                            const fallbackRep = buildFallbackStudentWeeklyWaMe(st);
                                            const waUrl = serverRep?.waMeUrl || fallbackRep.waMeUrl;
                                            const waMsg = serverRep?.message || fallbackRep.message;
                                            const waTarget = serverRep?.targetPhone || fallbackRep.targetPhone;
                                            return (
                                              <div className="inline-flex items-center gap-1">
                                                {canAutoSendWa && waTarget && (
                                                  <button
                                                    type="button"
                                                    disabled={autoSendingStudentId === st.id}
                                                    onClick={(e) => {
                                                      e.stopPropagation();
                                                      void handleAutoSendStudentReport(st.id, st.full_name);
                                                    }}
                                                    title={`إرسال التقرير آلياً لولي أمر ${st.full_name} (+${waTarget})`}
                                                    className="inline-flex items-center gap-1 rounded-lg bg-[#00A8E8] px-2 py-1 text-[11px] font-extrabold text-white shadow-2xs hover:bg-[#0094CD] disabled:opacity-50 whitespace-nowrap cursor-pointer"
                                                  >
                                                    <Send className="h-3 w-3" />
                                                    {autoSendingStudentId === st.id ? 'جاري...' : 'إرسال آلي'}
                                                  </button>
                                                )}
                                                <a
                                                  href={waUrl}
                                                  target="_blank"
                                                  rel="noopener noreferrer"
                                                  onClick={(e) => {
                                                    e.stopPropagation();
                                                    logWaMeQuickSendBackground({
                                                      jobType: 'weekly_parent_report',
                                                      recipient: waTarget || 'wa.me',
                                                      recipientName: st.full_name,
                                                      studentId: st.id,
                                                      messageBody: waMsg,
                                                    });
                                                  }}
                                                  title={
                                                    waTarget
                                                      ? `إرسال التقرير الأسبوعي عبر واتساب (+${waTarget})`
                                                      : 'فتح واتساب برسالة التقرير الأسبوعي'
                                                  }
                                                  className="inline-flex items-center gap-1 rounded-lg bg-[#25D366] px-2.5 py-1 text-[11px] font-extrabold text-white shadow-2xs hover:bg-[#1FB857] whitespace-nowrap"
                                                >
                                                  <MessageCircle className="h-3 w-3" />
                                                  إرسال واتساب
                                                </a>
                                              </div>
                                            );
                                          })()}
                                          {pendingCount > 0 && (
                                            <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-900">
                                              {pendingCount} للتسميع
                                            </span>
                                          )}
                                        </div>
                                        <div className="text-[11px] text-slate-400 font-mono-num" dir="ltr">
                                          {st.student_code} · {st.username}
                                        </div>
                                        <div className="mt-0.5 text-[11px] font-medium">
                                          {st.parent_whatsapp_linked && st.parent_whatsapp ? (
                                            <span className="text-emerald-700 font-mono-num" dir="ltr">
                                              {st.parent_relation || 'ولي الأمر'}: {st.parent_whatsapp}
                                            </span>
                                          ) : (
                                            <span className="text-amber-700">لم يربط واتساب ولي الأمر بعد</span>
                                          )}
                                        </div>
                                        <div className="mt-0.5 text-[11px] font-medium">
                                          {Number(st.active_session_count || 0) > 0 ? (
                                            <span className="text-emerald-700">
                                              جلسة نشطة {st.last_login_at ? `· ${formatArabicDateTime(st.last_login_at)}` : ''}
                                            </span>
                                          ) : st.last_login_at ? (
                                            <span className="text-slate-400">آخر دخول: {formatArabicDateTime(st.last_login_at)}</span>
                                          ) : (
                                            <span className="text-slate-400">لم يسجل دخولاً بعد</span>
                                          )}
                                        </div>
                                      </div>
                                    </td>
                                    <td className="py-3 px-3 text-xs">
                                      <span
                                        className={`inline-block rounded-full px-2.5 py-0.5 font-bold ${
                                          st.is_khatem
                                            ? 'bg-emerald-50 text-emerald-700'
                                            : 'bg-sky-50 text-[#0086BA]'
                                        }`}
                                      >
                                        {st.is_khatem ? 'خاتم للقرآن' : 'غير خاتم'}
                                      </span>
                                      <div className="mt-1 text-slate-500">{st.group_name || 'بدون حلقة'}</div>
                                    </td>
                                    <td className="py-3 px-3 font-mono-num font-extrabold text-emerald-800">
                                      {st.points_balance}
                                    </td>
                                    <td className="py-3 px-3" onClick={(e) => e.stopPropagation()}>
                                      <div className="flex flex-wrap items-center gap-1.5">
                                        <button
                                          type="button"
                                          disabled={isBusy}
                                          onClick={() => handleQuickAttendance(st.id, 'present')}
                                          className={`rounded-lg px-2.5 py-1 text-xs font-bold transition cursor-pointer ${
                                            isPresent
                                              ? 'bg-emerald-600 text-white shadow-2xs'
                                              : 'bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                                          }`}
                                        >
                                          حاضر
                                        </button>
                                        <button
                                          type="button"
                                          disabled={isBusy}
                                          onClick={() => handleQuickAttendance(st.id, 'absent')}
                                          className={`rounded-lg px-2.5 py-1 text-xs font-bold transition cursor-pointer ${
                                            isAbsent
                                              ? 'bg-rose-600 text-white shadow-2xs'
                                              : 'bg-rose-50 text-rose-700 hover:bg-rose-100'
                                          }`}
                                        >
                                          غائب (-20)
                                        </button>
                                        <button
                                          type="button"
                                          disabled={isBusy}
                                          onClick={() => handleQuickAttendance(st.id, 'excused')}
                                          className={`rounded-lg px-2.5 py-1 text-xs font-bold transition cursor-pointer ${
                                            isExcused
                                              ? 'bg-amber-600 text-white shadow-2xs'
                                              : 'bg-amber-50 text-amber-800 hover:bg-amber-100'
                                          }`}
                                        >
                                          بعذر
                                        </button>
                                      </div>
                                    </td>
                                    <td className="py-3 px-3" onClick={(e) => e.stopPropagation()}>
                                      <div className="flex flex-wrap items-center gap-1.5">
                                        <button
                                          type="button"
                                          onClick={() => openStudentWirdPanel(st)}
                                          className="inline-flex items-center gap-1 rounded-lg bg-[#00A8E8] px-3 py-1.5 text-xs font-bold text-white shadow-2xs hover:bg-[#0094CD] cursor-pointer"
                                        >
                                          <BookOpen className="h-3.5 w-3.5" />
                                          الماضي والتسميع
                                        </button>
                                        {isTeam && (
                                          <button
                                            type="button"
                                            onClick={() => onStartImpersonation(st.id, impersonateReason)}
                                            className="rounded-lg bg-emerald-50 border border-emerald-200 px-2.5 py-1.5 text-xs font-medium text-emerald-900 hover:bg-emerald-100 cursor-pointer"
                                          >
                                            معاينة
                                          </button>
                                        )}
                                        {!isTeacher && (
                                          <button
                                            type="button"
                                            onClick={() =>
                                              handleUserStatus(st.id, st.status === 'active' ? 'suspended' : 'active')
                                            }
                                            className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-700 hover:bg-slate-50 cursor-pointer"
                                          >
                                            {st.status === 'active' ? 'إيقاف' : 'تفعيل'}
                                          </button>
                                        )}
                                      </div>
                                    </td>
                                  </tr>
                                );
                              })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* 3. TEACHERS MANAGEMENT */}
              {(section === 'teachers' || section === 'registration') && !isTeacher && (
                <div className="space-y-6">
                  {section === 'registration' && (
                    <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
                      <h2 className="text-base font-bold text-slate-900">إعدادات بوابات التسجيل</h2>
                      <div className="flex flex-wrap gap-6">
                        <label className="flex items-center gap-2 text-sm">
                          <input
                            type="checkbox"
                            checked={Boolean(settingsDraft.student_registration_open)}
                            onChange={(e) =>
                              setSettingsDraft({ ...settingsDraft, student_registration_open: e.target.checked ? 1 : 0 })
                            }
                          />
                          السماح بتسجيل الطلاب الجدد (تفعيل فوري تلقائي)
                        </label>
                        <label className="flex items-center gap-2 text-sm">
                          <input
                            type="checkbox"
                            checked={Boolean(settingsDraft.teacher_registration_open)}
                            onChange={(e) =>
                              setSettingsDraft({ ...settingsDraft, teacher_registration_open: e.target.checked ? 1 : 0 })
                            }
                          />
                          السماح بتقديم طلبات المعلمين (يتطلب موافقة الإدارة)
                        </label>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleSaveSettings()}
                        className="rounded-lg bg-emerald-800 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-900"
                      >
                        حفظ إعدادات التسجيل
                      </button>
                    </div>
                  )}

                  <div className="rounded-xl border border-slate-200 bg-white p-5">
                    <h2 className="text-base font-bold text-slate-900 mb-4">
                      إدارة حسابات المعلمين وطلبات الانضمام ({data.teachers.length})
                    </h2>
                    {data.teachers.length === 0 ? (
                      <p className="text-sm text-slate-500">لا يوجد معلمون مسجلون بعد.</p>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-right text-sm">
                          <thead className="border-b border-slate-200 text-xs text-slate-500">
                            <tr>
                              <th className="py-2.5 px-3">الاسم</th>
                              <th className="py-2.5 px-3">اسم المستخدم</th>
                              <th className="py-2.5 px-3">الهاتف</th>
                              <th className="py-2.5 px-3">التخصص</th>
                              <th className="py-2.5 px-3">الحالة</th>
                              <th className="py-2.5 px-3">إجراء</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {data.teachers.map((t) => (
                              <tr key={t.id}>
                                <td className="py-2.5 px-3 font-medium">{t.full_name}</td>
                                <td className="py-2.5 px-3 font-mono-num text-xs" dir="ltr">
                                  {t.username}
                                </td>
                                <td className="py-2.5 px-3 font-mono-num text-xs" dir="ltr">
                                  {t.phone}
                                </td>
                                <td className="py-2.5 px-3 text-xs">{t.specialization}</td>
                                <td className="py-2.5 px-3 text-xs font-semibold">
                                  {t.status === 'pending' && <span className="text-amber-700">بانتظار الموافقة</span>}
                                  {t.status === 'active' && <span className="text-emerald-700">معتمد ونشط</span>}
                                  {t.status === 'suspended' && <span className="text-red-700">موقوف</span>}
                                </td>
                                <td className="py-2.5 px-3 flex gap-2">
                                  {t.status !== 'active' && (
                                    <button
                                      type="button"
                                      onClick={() => handleUserStatus(t.id, 'active')}
                                      className="rounded-md bg-emerald-800 px-3 py-1 text-xs font-medium text-white hover:bg-emerald-900"
                                    >
                                      اعتماد وتفعيل
                                    </button>
                                  )}
                                  {t.status === 'active' && (
                                    <button
                                      type="button"
                                      onClick={() => handleUserStatus(t.id, 'suspended')}
                                      className="rounded-md border border-slate-200 px-3 py-1 text-xs text-slate-700 hover:bg-slate-50"
                                    >
                                      إيقاف
                                    </button>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* 4. VIEW STUDENT ACCOUNT (TEAM IMPERSONATION) */}
              {section === 'student_access' && isTeam && (
                <div className="space-y-6">
                  <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
                    <div>
                      <h2 className="text-lg font-bold text-slate-900">معاينة حساب طالب (View Student Account)</h2>
                      <p className="text-sm text-slate-500 mt-1">
                        افتح لوحة أي طالب لتشخيص المشاكل التقنية ومراجعة النقاط والحفظ والحضور دون الحاجة لكلمة مرور الطالب. تُسجل كل جلسة معاينة في سجل التدقيق.
                      </p>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">سبب المعاينة الإدارية</label>
                      <input
                        type="text"
                        value={impersonateReason}
                        onChange={(e) => setImpersonateReason(e.target.value)}
                        className="w-full max-w-lg rounded-lg border border-slate-300 px-3 py-2 text-sm"
                      />
                    </div>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                      {data.students.map((st) => (
                        <div key={st.id} className="rounded-xl border border-slate-200 p-4 flex items-center justify-between">
                          <div>
                            <div className="font-bold text-sm text-slate-900">{st.full_name}</div>
                            <div className="text-xs text-slate-500 font-mono-num" dir="ltr">
                              {st.student_code} · {st.username}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => onStartImpersonation(st.id, impersonateReason)}
                            className="rounded-lg bg-emerald-800 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-900"
                          >
                            فتح الحساب
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="rounded-xl border border-slate-200 bg-white p-6">
                    <h3 className="text-base font-bold text-slate-900 mb-3">سجل جلسات المعاينة الإدارية</h3>
                    {(data.impersonationLogs || []).length === 0 ? (
                      <p className="text-sm text-slate-500">لا توجد جلسات معاينة مسجلة بعد.</p>
                    ) : (
                      <div className="divide-y divide-slate-100 text-xs">
                        {(data.impersonationLogs || []).map((imp) => (
                          <div key={imp.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <strong>{imp.student_name}</strong> ({imp.student_code}) · {imp.reason}
                            </div>
                            <div className="text-slate-500">
                              بدأت: {formatArabicDateTime(imp.started_at)} ·{' '}
                              {imp.ended_at ? `انتهت: ${formatArabicDateTime(imp.ended_at)}` : 'نشطة'}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* 5. TROUBLESHOOTING & 6. DATABASE STATUS */}
              {section === 'troubleshooting' && !isTeacher && (
                <div className="space-y-6">
                  <div className="rounded-xl border border-slate-200 bg-white p-6 flex flex-wrap items-center justify-between gap-4">
                    <div>
                      <h2 className="text-base font-bold text-slate-900">تشخيص وإصلاح المنصة</h2>
                      <p className="text-xs text-slate-500 mt-1">
                        مراقبة السجلات التقنية، وقفل المنصة بالكامل وقت التحديثات والصيانة.
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2.5">
                      {isTeam && (
                        <button
                          type="button"
                          disabled={maintenanceToggling}
                          onClick={() => handleTogglePlatformLock(!Boolean(data.settings.maintenance_mode))}
                          className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-bold text-white cursor-pointer disabled:opacity-50 ${
                            data.settings.maintenance_mode
                              ? 'bg-emerald-600 hover:bg-emerald-700'
                              : 'bg-rose-600 hover:bg-rose-700'
                          }`}
                        >
                          {data.settings.maintenance_mode ? (
                            <>
                              <LockOpen className="h-4 w-4" />
                              فتح المنصة بعد التحديث
                            </>
                          ) : (
                            <>
                              <Lock className="h-4 w-4" />
                              قفل المنصة وقت التحديثات
                            </>
                          )}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void loadOverview(false)}
                        className="rounded-lg bg-emerald-800 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-900 cursor-pointer"
                      >
                        تحديث السجلات التقنية
                      </button>
                    </div>
                  </div>

                  <div className="rounded-xl border border-slate-200 bg-white p-6">
                    <h3 className="text-base font-bold text-slate-900 mb-3">السجلات التقنية وأخطاء النظام</h3>
                    {(data.technicalLogs || []).length === 0 ? (
                      <p className="text-sm text-slate-500">لا توجد سجلات تقنية.</p>
                    ) : (
                      <div className="divide-y divide-slate-100 text-xs">
                        {(data.technicalLogs || []).map((log) => (
                          <div key={log.id} className="py-3 flex items-center justify-between gap-4">
                            <div>
                              <div className="font-semibold text-slate-900">
                                [{log.level.toUpperCase()}] {log.source} — {log.message}
                              </div>
                              {log.details && <div className="text-slate-500 mt-0.5">{log.details}</div>}
                              <div className="text-slate-400 mt-0.5">{formatArabicDateTime(log.created_at)}</div>
                            </div>
                            {!log.resolved ? (
                              <button
                                type="button"
                                onClick={async () => {
                                  await apiRequest(`/api/admin/technical-logs/${log.id}/resolve`, { method: 'POST' });
                                  await loadOverview();
                                }}
                                className="rounded-md bg-emerald-50 border border-emerald-200 px-2.5 py-1 text-xs font-medium text-emerald-900"
                              >
                                تحديد كمحلول
                              </button>
                            ) : (
                              <span className="text-emerald-700 font-semibold">محلول</span>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {section === 'database' && !isTeacher && (
                <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h2 className="text-base font-bold text-slate-900">حالة قاعدة البيانات وسلامة القيود</h2>
                      <p className="text-xs text-slate-500 mt-1">
                        فحص مباشر لقاعدة البيانات العلائقية والمفاتيح الأجنبية والقيود الفريدة.
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-3">
                      {dbStatus && (
                        <div
                          className={`flex flex-wrap items-center gap-2 text-xs font-bold ${
                            dbStatus.engine === 'postgresql' ? 'text-emerald-800' : 'text-amber-800'
                          }`}
                        >
                          <CheckCircle2 className="h-4 w-4" />
                          <span>
                            المحرك:{' '}
                            {dbStatus.engine === 'postgresql'
                              ? `PostgreSQL دائم (${dbStatus.connectionEnvVar || 'STORAGE_URL'})`
                              : 'SQLite محلي'}
                          </span>
                          <span>·</span>
                          <span>الحالة: {dbStatus.integrityCheck}</span>
                          <span>·</span>
                          <span>المفاتيح الأجنبية: {dbStatus.foreignKeysEnabled ? 'مفعّلة' : 'معطّلة'}</span>
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={() => void loadOverview(false)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-100 cursor-pointer"
                      >
                        <RefreshCw className="h-3.5 w-3.5 text-emerald-700" />
                        تحديث الفحص
                      </button>
                    </div>
                  </div>

                  {dbStatus && dbStatus.engine !== 'postgresql' && (
                    <div className="rounded-xl border border-amber-200 bg-amber-50/80 p-4 text-xs text-amber-950 leading-relaxed space-y-2">
                      <div className="font-extrabold text-sm">
                        خطوات تفعيل قاعدة بيانات PostgreSQL الدائمة على Vercel:
                      </div>
                      <ol className="list-decimal list-inside space-y-1">
                        <li>
                          من لوحة مشروعك في <strong>Vercel</strong> افتح تبويب <strong>Storage</strong> وأنشئ قاعدة بيانات{' '}
                          <strong>Postgres / Neon</strong> (أو اربط قاعدة بيانات Supabase / Neon خارجية).
                        </li>
                        <li>
                          انسخ رابط الاتصال واضفه في <strong>Settings ← Environment Variables</strong> باسم{' '}
                          <span className="font-mono-num font-bold" dir="ltr">POSTGRES_URL</span> أو{' '}
                          <span className="font-mono-num font-bold" dir="ltr">DATABASE_URL</span> أو{' '}
                          <span className="font-mono-num font-bold" dir="ltr">STORAGE_URL</span>.
                        </li>
                        <li>
                          أعد نشر المشروع (<strong>Redeploy</strong>)، وسيتم إنشاء كافة الجداول وتشغيل المنصة على PostgreSQL تلقائياً.
                        </li>
                      </ol>
                    </div>
                  )}

                  {dbStatus && (
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                      {dbStatus.tableCounts.map((t) => (
                        <div key={t.table} className="rounded-lg border border-slate-200 p-3">
                          <div className="font-mono-num text-xs text-slate-500" dir="ltr">
                            {t.table}
                          </div>
                          <div className="mt-1 font-mono-num text-lg font-bold text-slate-900">{t.count} سجل</div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* 7. AI MANAGEMENT & 8. AI PERMISSIONS */}
              {(section === 'ai_management' || section === 'ai_permissions') && (
                <div className="space-y-6">
                  {!isTeacher && (
                    <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
                      <h2 className="text-base font-bold text-slate-900">
                        {section === 'ai_permissions' ? 'صلاحيات المساعد الذكي' : 'إدارة وقواعد المساعد الذكي'}
                      </h2>
                      <div className="space-y-3 text-sm">
                        <label className="flex items-center gap-2.5">
                          <input
                            type="checkbox"
                            checked={Boolean(settingsDraft.ai_enabled)}
                            onChange={(e) =>
                              setSettingsDraft({ ...settingsDraft, ai_enabled: e.target.checked ? 1 : 0 })
                            }
                          />
                          تفعيل قدرات المساعد الذكي في المنصة
                        </label>
                        <label className="flex items-center gap-2.5">
                          <input
                            type="checkbox"
                            checked={Boolean(settingsDraft.ai_allow_points_modification)}
                            onChange={(e) =>
                              setSettingsDraft({
                                ...settingsDraft,
                                ai_allow_points_modification: e.target.checked ? 1 : 0,
                              })
                            }
                          />
                          السماح للمساعد الذكي باقتراح/تعديل نقاط الطلاب
                        </label>
                        <label className="flex items-center gap-2.5">
                          <input
                            type="checkbox"
                            checked={Boolean(settingsDraft.ai_allow_admin_operations)}
                            onChange={(e) =>
                              setSettingsDraft({
                                ...settingsDraft,
                                ai_allow_admin_operations: e.target.checked ? 1 : 0,
                              })
                            }
                          />
                          السماح بالعمليات الإدارية المولدة بالذكاء الاصطناعي
                        </label>
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          القواعد والتعليمات الموجهة للمساعد الذكي
                        </label>
                        <textarea
                          rows={3}
                          value={settingsDraft.ai_system_rules || ''}
                          onChange={(e) => setSettingsDraft({ ...settingsDraft, ai_system_rules: e.target.value })}
                          className="w-full rounded-lg border border-slate-300 p-3 text-sm"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => handleSaveSettings()}
                        className="rounded-lg bg-emerald-800 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-900"
                      >
                        حفظ صلاحيات وقواعد الذكاء الاصطناعي
                      </button>
                    </div>
                  )}

                  <AIVoiceAssistant
                    isSheikh={isSheikh}
                    isTeam={isTeam}
                    aiEnabled={Boolean(data.settings.ai_enabled)}
                    onActionsExecuted={loadOverview}
                  />
                </div>
              )}

              {/* 9. POINTS MANAGEMENT */}
              {section === 'points' && (
                <div className="space-y-6">
                  <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                    <form onSubmit={handleAdjustPoints} className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
                      <h2 className="text-base font-bold text-slate-900">إضافة أو خصم نقاط لطالب</h2>
                      <select
                        required
                        value={ptsForm.studentId}
                        onChange={async (e) => {
                          const sid = e.target.value;
                          setPtsForm({ ...ptsForm, studentId: sid });
                          if (sid) {
                            const summary = await apiRequest<PointsSummary>(`/api/admin/students/${sid}/points`);
                            setSelectedStudentPoints(summary);
                          } else {
                            setSelectedStudentPoints(null);
                          }
                        }}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                      >
                        <option value="">اختر الطالب...</option>
                        {data.students.map((st) => (
                          <option key={st.id} value={st.id}>
                            {st.full_name} ({st.student_code}) — الرصيد: {st.points_balance}
                          </option>
                        ))}
                      </select>
                      <div className="grid grid-cols-2 gap-3">
                        <input
                          type="number"
                          required
                          placeholder="عدد النقاط (موجب أو سالب)"
                          value={ptsForm.amount}
                          onChange={(e) => setPtsForm({ ...ptsForm, amount: e.target.value })}
                          className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                        />
                        <select
                          value={ptsForm.category}
                          onChange={(e) => setPtsForm({ ...ptsForm, category: e.target.value })}
                          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                        >
                          <option value="reward">مكافأة إضافية</option>
                          <option value="admin_adjustment">تعديل إداري</option>
                          <option value="memorization">نقاط حفظ</option>
                          <option value="repetition_deduction">خصم تكرار</option>
                        </select>
                      </div>
                      <input
                        type="text"
                        required
                        placeholder="سبب المعاملة..."
                        value={ptsForm.reason}
                        onChange={(e) => setPtsForm({ ...ptsForm, reason: e.target.value })}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                      />
                      <button
                        type="submit"
                        className="rounded-lg bg-emerald-800 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-900"
                      >
                        تنفيذ معاملة النقاط
                      </button>
                    </form>

                    {/* Selected Student Ledger Preview */}
                    <div className="rounded-xl border border-slate-200 bg-white p-5">
                      <h2 className="text-base font-bold text-slate-900 mb-3">كشف رصيد الطالب المحدد</h2>
                      {selectedStudentPoints ? (
                        <div className="space-y-3 text-xs">
                          <div className="grid grid-cols-3 gap-2">
                            <div className="rounded-lg border border-slate-200 p-2">
                              الرصيد: <strong className="font-mono-num">{selectedStudentPoints.balance}</strong>
                            </div>
                            <div className="rounded-lg border border-slate-200 p-2">
                              حفظ: <strong className="font-mono-num">+{selectedStudentPoints.memorizationPoints}</strong>
                            </div>
                            <div className="rounded-lg border border-slate-200 p-2">
                              تكرار: <strong className="font-mono-num">{selectedStudentPoints.repetitionDeductions}</strong>
                            </div>
                            <div className="rounded-lg border border-slate-200 p-2">
                              غياب: <strong className="font-mono-num">{selectedStudentPoints.absenceDeductions}</strong>
                            </div>
                            <div className="rounded-lg border border-slate-200 p-2">
                              مكافآت: <strong className="font-mono-num">+{selectedStudentPoints.rewards}</strong>
                            </div>
                            <div className="rounded-lg border border-slate-200 p-2">
                              عكسي: <strong className="font-mono-num">+{selectedStudentPoints.reversals}</strong>
                            </div>
                          </div>
                          <div className="max-h-36 overflow-y-auto divide-y divide-slate-100">
                            {selectedStudentPoints.transactions.map((t) => (
                              <div key={t.id} className="py-1.5 flex justify-between">
                                <span>{t.reason}</span>
                                <span className={`font-mono-num font-bold ${t.amount >= 0 ? 'text-emerald-700' : 'text-red-700'}`} dir="ltr">
                                  {t.amount > 0 ? `+${t.amount}` : t.amount}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      ) : (
                        <p className="text-sm text-slate-500">اختر طالباً لعرض تفصيل رصيده ومعاملاته.</p>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* DEDICATED REWARDS & GIFTS MANAGEMENT */}
              {section === 'rewards' && !isTeacher && (
                <div className="space-y-6">
                  <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                    <form
                      onSubmit={handleCreateReward}
                      className="rounded-3xl border border-slate-100 bg-white p-6 shadow-[0_8px_30px_-10px_rgba(15,23,42,0.05)] space-y-3.5"
                    >
                      <div className="flex items-center gap-2.5">
                        <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-50 text-amber-600">
                          <Gift className="h-5 w-5" />
                        </div>
                        <h2 className="text-base font-extrabold text-slate-900">إضافة جائزة أو مكافأة جديدة</h2>
                      </div>
                      <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">اسم الجائزة</label>
                        <input
                          type="text"
                          required
                          placeholder="مثال: مصحف فاخر، شهادة تقدير، هدية رمزية"
                          value={rewardForm.title}
                          onChange={(e) => setRewardForm({ ...rewardForm, title: e.target.value })}
                          className="w-full rounded-xl border border-slate-200/80 bg-[#F8FAFC] px-3.5 py-2.5 text-sm focus:border-[#00A8E8] focus:bg-white focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">وصف مختصر (اختياري)</label>
                        <input
                          type="text"
                          placeholder="تفاصيل الجائزة للطلاب"
                          value={rewardForm.description}
                          onChange={(e) => setRewardForm({ ...rewardForm, description: e.target.value })}
                          className="w-full rounded-xl border border-slate-200/80 bg-[#F8FAFC] px-3.5 py-2.5 text-sm focus:border-[#00A8E8] focus:bg-white focus:outline-none"
                        />
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="block text-xs font-bold text-slate-700 mb-1">التكلفة بالنقاط</label>
                          <input
                            type="number"
                            required
                            min={1}
                            placeholder="100"
                            value={rewardForm.pointsCost}
                            onChange={(e) => setRewardForm({ ...rewardForm, pointsCost: e.target.value })}
                            className="w-full rounded-xl border border-slate-200/80 bg-[#F8FAFC] px-3.5 py-2.5 text-sm focus:border-[#00A8E8] focus:bg-white focus:outline-none"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-bold text-slate-700 mb-1">الكمية المتاحة</label>
                          <input
                            type="number"
                            required
                            min={1}
                            placeholder="10"
                            value={rewardForm.stock}
                            onChange={(e) => setRewardForm({ ...rewardForm, stock: e.target.value })}
                            className="w-full rounded-xl border border-slate-200/80 bg-[#F8FAFC] px-3.5 py-2.5 text-sm focus:border-[#00A8E8] focus:bg-white focus:outline-none"
                          />
                        </div>
                      </div>
                      <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">صورة الهدية (اختياري)</label>
                        <div className="flex flex-wrap items-center gap-3">
                          <label className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-[#F8FAFC] px-3.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100 cursor-pointer">
                            <ImageIcon className="h-4 w-4 text-[#0096D6]" />
                            إرفاق صورة
                            <input
                              type="file"
                              accept="image/png,image/jpeg,image/webp,image/gif"
                              onChange={handleRewardImageChange}
                              className="hidden"
                            />
                          </label>
                          {rewardForm.imageUrl && (
                            <div className="flex items-center gap-2">
                              <img
                                src={rewardForm.imageUrl}
                                alt="معاينة الجائزة"
                                className="h-12 w-12 rounded-xl object-cover border border-slate-200"
                              />
                              <button
                                type="button"
                                onClick={() => setRewardForm({ ...rewardForm, imageUrl: '' })}
                                className="text-xs font-bold text-rose-600 hover:underline cursor-pointer"
                              >
                                إزالة الصورة
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                      <button
                        type="submit"
                        className="rounded-xl bg-[#00A8E8] px-5 py-2.5 text-xs font-bold text-white shadow-xs hover:bg-[#0094CD] cursor-pointer"
                      >
                        حفظ الجائزة وإضافتها للطلاب
                      </button>
                    </form>

                    <div className="rounded-3xl border border-slate-100 bg-white p-6 shadow-[0_8px_30px_-10px_rgba(15,23,42,0.05)]">
                      <h2 className="text-base font-extrabold text-slate-900 mb-3">طلبات استبدال الجوائز</h2>
                      {data.rewardRequests.length === 0 ? (
                        <div className="rounded-2xl bg-[#F8FAFC] p-6 text-center text-sm text-slate-500">
                          لا توجد طلبات استبدال من الطلاب حالياً.
                        </div>
                      ) : (
                        <div className="divide-y divide-slate-100 text-xs">
                          {data.rewardRequests.map((rr) => (
                            <div key={rr.id} className="py-3 flex items-center justify-between gap-2">
                              <div>
                                <strong className="text-slate-900">{rr.student_name}</strong> · {rr.reward_title} (
                                <span className="font-mono-num">{rr.points_cost}</span> نقطة)
                              </div>
                              {rr.status === 'pending' ? (
                                <div className="flex gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => handleRewardDecision(rr.id, 'approved')}
                                    className="rounded-lg bg-emerald-600 px-3 py-1.5 font-bold text-white hover:bg-emerald-700 cursor-pointer"
                                  >
                                    اعتماد
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleRewardDecision(rr.id, 'rejected')}
                                    className="rounded-lg border border-slate-200 px-3 py-1.5 font-bold text-slate-600 hover:bg-slate-50 cursor-pointer"
                                  >
                                    رفض
                                  </button>
                                </div>
                              ) : (
                                <span className="font-bold text-slate-600">
                                  {rr.status === 'approved' ? 'معتمد' : 'مرفوض'}
                                </span>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Catalog of existing rewards */}
                  <div className="rounded-3xl border border-slate-100 bg-white p-6 shadow-[0_8px_30px_-10px_rgba(15,23,42,0.05)]">
                    <div className="flex items-center justify-between mb-4">
                      <h2 className="text-base font-extrabold text-slate-900">الجوائز المتاحة حالياً للطلاب</h2>
                      <span className="rounded-full bg-amber-50 px-3 py-1 text-xs font-bold text-amber-800">
                        {data.rewards.length} جائزة
                      </span>
                    </div>
                    {data.rewards.length === 0 ? (
                      <div className="rounded-2xl bg-[#F8FAFC] p-6 text-center text-sm text-slate-500">
                        لم يتم إضافة جوائز بعد. أضف أول جائزة من النموذج أعلاه لتظهر للطلاب فوراً.
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                        {data.rewards.map((rw) => (
                          <div key={rw.id} className="rounded-2xl bg-[#F8FAFC] p-4 flex flex-col justify-between border border-slate-100 gap-3">
                            {rw.image_url && (
                              <img
                                src={rw.image_url}
                                alt={rw.title}
                                className="w-full h-36 rounded-xl object-cover border border-slate-200 bg-white"
                              />
                            )}
                            <div className="flex items-start justify-between gap-2">
                              <div>
                                <div className="font-bold text-slate-900 text-sm">{rw.title}</div>
                                {rw.description && <p className="mt-1 text-xs text-slate-500">{rw.description}</p>}
                              </div>
                              <button
                                type="button"
                                onClick={() => handleDeleteReward(rw.id)}
                                title="حذف الجائزة"
                                className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                              >
                                <Trash2 className="h-4 w-4" />
                              </button>
                            </div>
                            <div className="flex items-center justify-between text-xs font-bold">
                              <span className="text-amber-700 font-mono-num">{rw.points_cost} نقطة</span>
                              <span className="text-slate-500 font-mono-num">المتاح: {rw.stock}</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* 10. ATTENDANCE MANAGEMENT (20-POINT DEDUCTION + REVERSAL + SCHEDULER) */}
              {section === 'attendance' && (
                <div className="space-y-6">
                  <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                    <form onSubmit={handleMarkAttendance} className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
                      <h2 className="text-base font-bold text-slate-900">تسجيل أو تصحيح الحضور والغياب</h2>
                      <p className="text-xs text-slate-500">
                        الغياب المؤكد يخصم 20 نقطة تلقائياً لمرة واحدة فقط في اليوم. تصحيح الغياب إلى حاضر أو بعذر ينشئ معاملة عكسية (+20 نقطة).
                      </p>
                      <select
                        required
                        value={attForm.studentId}
                        onChange={(e) => setAttForm({ ...attForm, studentId: e.target.value })}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                      >
                        <option value="">اختر الطالب...</option>
                        {data.students.map((st) => (
                          <option key={st.id} value={st.id}>
                            {st.full_name} ({st.student_code})
                          </option>
                        ))}
                      </select>
                      <div className="grid grid-cols-2 gap-3">
                        <input
                          type="date"
                          required
                          value={attForm.attendanceDate}
                          onChange={(e) => setAttForm({ ...attForm, attendanceDate: e.target.value })}
                          className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                        />
                        <select
                          value={attForm.status}
                          onChange={(e) =>
                            setAttForm({ ...attForm, status: e.target.value as 'present' | 'absent' | 'excused' })
                          }
                          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                        >
                          <option value="present">حاضر (أو تصحيح الغياب)</option>
                          <option value="absent">غائب مؤكد (-20 نقطة)</option>
                          <option value="excused">غياب بعذر (استرداد إن وُجد خصم)</option>
                        </select>
                      </div>
                      <input
                        type="text"
                        placeholder="السبب / الملاحظة (اختياري)"
                        value={attForm.reason}
                        onChange={(e) => setAttForm({ ...attForm, reason: e.target.value })}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                      />
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="submit"
                          className="rounded-lg bg-emerald-800 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-900 cursor-pointer"
                        >
                          حفظ الحالة
                        </button>
                      </div>
                    </form>

                    {!isTeacher && (
                      <form onSubmit={handleAddHoliday} className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
                        <h2 className="text-base font-bold text-slate-900">العطلات الرسمية (تُستثنى من الغياب التلقائي)</h2>
                        <div className="grid grid-cols-2 gap-3">
                          <input
                            type="date"
                            required
                            value={holidayDate}
                            onChange={(e) => setHolidayDate(e.target.value)}
                            className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                          />
                          <input
                            type="text"
                            required
                            placeholder="اسم العطلة"
                            value={holidayTitle}
                            onChange={(e) => setHolidayTitle(e.target.value)}
                            className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                          />
                        </div>
                        <button type="submit" className="rounded-lg bg-emerald-800 px-4 py-2 text-xs font-medium text-white">
                          إضافة عطلة رسمية
                        </button>
                        <div className="divide-y divide-slate-100 text-xs pt-2">
                          {data.holidays.map((h) => (
                            <div key={h.id} className="py-2 flex justify-between">
                              <span>
                                <span className="font-mono-num">{h.holiday_date}</span> — {h.title}
                              </span>
                              <button
                                type="button"
                                onClick={async () => {
                                  await apiRequest(`/api/admin/holidays/${h.id}`, { method: 'DELETE' });
                                  await loadOverview();
                                }}
                                className="text-red-700 hover:underline"
                              >
                                حذف
                              </button>
                            </div>
                          ))}
                        </div>
                      </form>
                    )}
                  </div>

                  {/* Daily Absence List with Direct wa.me Button */}
                  {(() => {
                    const fallbackDaily = buildFallbackDailyAbsenceWaMe({
                      todayCairo: data.stats.todayCairo,
                      students: data.students,
                      todayAttendance: data.todayAttendance,
                      holidayTitle:
                        data.holidays.find((h) => h.holiday_date === data.stats.todayCairo)?.title || null,
                    });
                    const dailyMessage = waMeLinks?.dailyAbsence?.message || fallbackDaily.message;
                    const dailyWaUrl = waMeLinks?.dailyAbsence?.waMeUrl || fallbackDaily.waMeUrl;
                    const absentStudentsList =
                      waMeLinks?.dailyAbsence?.absentStudents ||
                      data.students
                        .filter((st) => {
                          if (st.status !== 'active' || !st.must_attend) return false;
                          const rec = data.todayAttendance.find((a) => a.student_id === st.id);
                          return !rec || rec.status === 'absent';
                        })
                        .map((st) => ({
                          id: st.id,
                          student_code: st.student_code,
                          full_name: st.full_name,
                          group_name: st.group_name,
                          status: (data.todayAttendance.find((a) => a.student_id === st.id)?.status === 'absent'
                            ? 'absent'
                            : 'unmarked') as 'absent' | 'unmarked',
                        }));

                    return (
                      <div className="rounded-xl border border-emerald-200 bg-white p-5 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div>
                            <h3 className="text-base font-bold text-slate-900">
                              قائمة الغياب اليومي ({data.stats.todayCairo})
                            </h3>
                            <p className="text-xs text-slate-500 mt-0.5">
                              الطلاب المسجلون غياباً أو الذين لم يحضروا بعد ({absentStudentsList.length} طالب)
                            </p>
                          </div>
                          <a
                            href={dailyWaUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={() =>
                              logWaMeQuickSendBackground({
                                jobType: 'daily_absence_group',
                                recipient: 'wa.me (قائمة الغياب اليومي)',
                                recipientName: 'قائمة الغياب اليومي',
                                messageBody: dailyMessage,
                              })
                            }
                            className="inline-flex items-center gap-1.5 rounded-xl bg-[#25D366] px-4 py-2 text-xs font-extrabold text-white shadow-2xs hover:bg-[#1FB857]"
                          >
                            <MessageCircle className="h-4 w-4" />
                            إرسال واتساب
                          </a>
                        </div>
                        {absentStudentsList.length === 0 ? (
                          <div className="rounded-xl bg-emerald-50 px-3.5 py-2.5 text-xs font-bold text-emerald-800">
                            ما شاء الله! جميع الطلاب حضروا اليوم ولا توجد حالات غياب.
                          </div>
                        ) : (
                          <div className="flex flex-wrap gap-2">
                            {absentStudentsList.map((st) => (
                              <span
                                key={st.id}
                                className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50/70 px-3 py-1.5 text-xs font-bold text-rose-900"
                              >
                                {st.full_name}
                                <span className="text-[10px] font-medium text-rose-700">
                                  ({st.status === 'absent' ? 'غائب' : 'لم يحضر بعد'})
                                </span>
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })()}

                  {/* Absence Deduction Transactions Ledger */}
                  {!isTeacher && (
                    <div className="rounded-xl border border-slate-200 bg-white p-5">
                      <h3 className="text-base font-bold text-slate-900 mb-3">سجل معاملات خصم الغياب (-20 نقطة) والمعاملات العكسية</h3>
                      {(data.absenceLedger || []).length === 0 ? (
                        <p className="text-sm text-slate-500">لا توجد خصومات غياب مسجلة بعد.</p>
                      ) : (
                        <div className="overflow-x-auto">
                          <table className="w-full text-right text-xs">
                            <thead className="border-b border-slate-200 text-slate-500">
                              <tr>
                                <th className="py-2 px-3">الطالب</th>
                                <th className="py-2 px-3">التاريخ</th>
                                <th className="py-2 px-3">المبلغ</th>
                                <th className="py-2 px-3">الحالة</th>
                                <th className="py-2 px-3">المسجل</th>
                                <th className="py-2 px-3">السبب</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                              {(data.absenceLedger || []).map((row) => (
                                <tr key={row.id}>
                                  <td className="py-2 px-3 font-medium">
                                    {row.student_name} ({row.student_code})
                                  </td>
                                  <td className="py-2 px-3 font-mono-num">{row.attendance_date}</td>
                                  <td className="py-2 px-3 font-mono-num font-bold text-red-700" dir="ltr">
                                    {row.amount}
                                  </td>
                                  <td className="py-2 px-3 font-semibold">
                                    {row.status === 'active' ? (
                                      <span className="text-red-700">مخصوم</span>
                                    ) : (
                                      <span className="text-blue-700">تم عكس الخصم (+20)</span>
                                    )}
                                  </td>
                                  <td className="py-2 px-3 text-slate-500">{row.recorded_by}</td>
                                  <td className="py-2 px-3 text-slate-500">{row.reason || '—'}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* PLATFORM LEADERBOARD */}
              {section === 'leaderboard' && (
                <LeaderboardPanel realtimeTick={realtimeTick} />
              )}

              {/* PLATFORM-WIDE COMMUNITY GROUP CHAT */}
              {section === 'community' && (
                <CommunityChatPanel
                  currentUserId={session.user?.id ?? null}
                  currentRole={session.role as 'sheikh' | 'teacher' | 'team'}
                  realtimeTick={realtimeTick}
                />
              )}

              {/* 11. STUDENT SUPPORT CENTER */}
              {section === 'support' && !isTeacher && (
                <SupportChatPanel role={session.role} realtimeTick={realtimeTick} />
              )}

              {/* 13. GROUPS, MEMORIZATION & ASSIGNMENTS */}
              {section === 'groups' && (
                <div className="space-y-6">
                  {!isTeacher && (
                    <form onSubmit={handleCreateGroup} className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
                      <h2 className="text-base font-bold text-slate-900">إنشاء حلقة قرآنية جديدة</h2>
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                        <input
                          type="text"
                          required
                          placeholder="اسم الحلقة"
                          value={newGroup.name}
                          onChange={(e) => setNewGroup({ ...newGroup, name: e.target.value })}
                          className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                        />
                        <select
                          value={newGroup.teacherId}
                          onChange={(e) => setNewGroup({ ...newGroup, teacherId: e.target.value })}
                          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                        >
                          <option value="">تعيين معلم (اختياري)</option>
                          {data.teachers
                            .filter((t) => t.status === 'active')
                            .map((t) => (
                              <option key={t.id} value={t.id}>
                                {t.full_name}
                              </option>
                            ))}
                        </select>
                        <input
                          type="text"
                          placeholder="الأيام"
                          value={newGroup.scheduleDays}
                          onChange={(e) => setNewGroup({ ...newGroup, scheduleDays: e.target.value })}
                          className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                        />
                        <button type="submit" className="rounded-lg bg-emerald-800 px-4 py-2 text-sm font-medium text-white">
                          إضافة الحلقة
                        </button>
                      </div>
                    </form>
                  )}

                  <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                    {/* Record Memorization */}
                    <form onSubmit={handleRecordMemorization} className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
                      <h2 className="text-base font-bold text-slate-900">تسجيل تسميع وتقييم طالب</h2>
                      <select
                        required
                        value={memForm.studentId}
                        onChange={(e) => setMemForm({ ...memForm, studentId: e.target.value })}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                      >
                        <option value="">اختر الطالب...</option>
                        {data.students.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.full_name} ({s.student_code})
                          </option>
                        ))}
                      </select>
                      <div className="grid grid-cols-3 gap-2.5">
                        <input
                          type="text"
                          required
                          placeholder="السورة"
                          value={memForm.surahName}
                          onChange={(e) => setMemForm({ ...memForm, surahName: e.target.value })}
                          className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                        />
                        <input
                          type="number"
                          required
                          placeholder="من آية"
                          value={memForm.ayahFrom}
                          onChange={(e) => setMemForm({ ...memForm, ayahFrom: e.target.value })}
                          className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                        />
                        <input
                          type="number"
                          required
                          placeholder="إلى آية"
                          value={memForm.ayahTo}
                          onChange={(e) => setMemForm({ ...memForm, ayahTo: e.target.value })}
                          className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                        />
                        <input
                          type="number"
                          step="0.5"
                          required
                          placeholder="عدد الصفحات"
                          value={memForm.pagesCount}
                          onChange={(e) => setMemForm({ ...memForm, pagesCount: e.target.value })}
                          className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                        />
                        <select
                          value={memForm.grade}
                          onChange={(e) => setMemForm({ ...memForm, grade: e.target.value })}
                          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                        >
                          <option value="ممتاز">ممتاز</option>
                          <option value="جيد جداً">جيد جداً</option>
                          <option value="جيد">جيد</option>
                          <option value="مقبول">مقبول</option>
                        </select>
                        <input
                          type="number"
                          min="0"
                          placeholder="عدد التكرار (-5/تكرار)"
                          value={memForm.repetitionCount}
                          onChange={(e) => setMemForm({ ...memForm, repetitionCount: e.target.value })}
                          className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                        />
                      </div>
                      <button type="submit" className="rounded-lg bg-emerald-800 px-4 py-2 text-sm font-medium text-white">
                        حفظ التسميع واحتساب النقاط
                      </button>
                    </form>

                    {/* Assignments */}
                    <form onSubmit={handleCreateAssignment} className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
                      <h2 className="text-base font-bold text-slate-900">إضافة واجب حفظ للحلقة</h2>
                      <select
                        value={assignForm.groupId}
                        onChange={(e) => setAssignForm({ ...assignForm, groupId: e.target.value })}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                      >
                        <option value="">اختر الحلقة...</option>
                        {data.groups.map((g) => (
                          <option key={g.id} value={g.id}>
                            {g.name}
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        required
                        placeholder="عنوان الواجب"
                        value={assignForm.title}
                        onChange={(e) => setAssignForm({ ...assignForm, title: e.target.value })}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                      />
                      <div className="grid grid-cols-2 gap-2.5">
                        <input
                          type="text"
                          required
                          placeholder="المقرر (مثال: البقرة 1-25)"
                          value={assignForm.surahRange}
                          onChange={(e) => setAssignForm({ ...assignForm, surahRange: e.target.value })}
                          className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                        />
                        <input
                          type="date"
                          value={assignForm.dueDate}
                          onChange={(e) => setAssignForm({ ...assignForm, dueDate: e.target.value })}
                          className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                        />
                      </div>
                      <button type="submit" className="rounded-lg bg-emerald-800 px-4 py-2 text-sm font-medium text-white">
                        نشر الواجب
                      </button>
                    </form>
                  </div>
                </div>
              )}

              {/* 14. REPORTS */}
              {section === 'reports' && !isTeacher && (
                <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
                  <h2 className="text-base font-bold text-slate-900">تقارير الأداء والحلقات</h2>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                    {data.groups.map((g) => (
                      <div key={g.id} className="rounded-xl border border-slate-200 p-4">
                        <div className="font-bold text-slate-900">{g.name}</div>
                        <div className="mt-1 text-xs text-slate-500">المعلم: {g.teacher_name || 'غير معين'}</div>
                        <div className="mt-2 font-mono-num text-sm font-bold text-emerald-800">
                          {g.student_count} طالب · {g.schedule_days}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* 15. AUDIT LOGS */}
              {section === 'audit' && !isTeacher && (
                <div className="rounded-xl border border-slate-200 bg-white p-6">
                  <h2 className="text-base font-bold text-slate-900 mb-4">سجل التدقيق الأمني والإداري</h2>
                  <div className="overflow-x-auto">
                    <table className="w-full text-right text-xs">
                      <thead className="border-b border-slate-200 text-slate-500">
                        <tr>
                          <th className="py-2 px-3">الفاعل</th>
                          <th className="py-2 px-3">الإجراء</th>
                          <th className="py-2 px-3">التفاصيل</th>
                          <th className="py-2 px-3">جلسة معاينة</th>
                          <th className="py-2 px-3">التوقيت</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {(data.auditLogs || []).map((log) => (
                          <tr key={log.id}>
                            <td className="py-2 px-3 font-medium">
                              {log.actor_label} ({log.actor_type})
                            </td>
                            <td className="py-2 px-3 font-mono-num" dir="ltr">
                              {log.action}
                            </td>
                            <td className="py-2 px-3 text-slate-600">{log.details || '—'}</td>
                            <td className="py-2 px-3 font-mono-num">{log.impersonation_session_id || '—'}</td>
                            <td className="py-2 px-3 text-slate-500">{formatArabicDateTime(log.created_at)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* 16. PLATFORM SETTINGS */}
              {section === 'settings' && !isTeacher && (
                <form onSubmit={handleSaveSettings} className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
                  <h2 className="text-base font-bold text-slate-900">إعدادات المنصة والنقاط والغياب التلقائي</h2>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">اسم المنصة</label>
                      <input
                        type="text"
                        value={settingsDraft.academy_name || ''}
                        onChange={(e) => {
                          settingsDirtyRef.current = true;
                          setSettingsDraft({ ...settingsDraft, academy_name: e.target.value });
                        }}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">نقاط الحفظ اليومي (لكل صفحة)</label>
                      <input
                        type="number"
                        value={settingsDraft.daily_memorization_points ?? 15}
                        onChange={(e) => {
                          settingsDirtyRef.current = true;
                          setSettingsDraft({ ...settingsDraft, daily_memorization_points: Number(e.target.value) });
                        }}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">خصم التكرار المعتمد</label>
                      <input
                        type="number"
                        value={settingsDraft.repetition_deduction_points ?? 5}
                        onChange={(e) => {
                          settingsDirtyRef.current = true;
                          setSettingsDraft({ ...settingsDraft, repetition_deduction_points: Number(e.target.value) });
                        }}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">خصم الغياب المؤكد</label>
                      <input
                        type="number"
                        value={settingsDraft.absence_deduction_points ?? 20}
                        onChange={(e) => {
                          settingsDirtyRef.current = true;
                          setSettingsDraft({ ...settingsDraft, absence_deduction_points: Number(e.target.value) });
                        }}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                      />
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-6 text-sm">
                    <span className="rounded-xl bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-600">
                      الغياب التلقائي متوقف — يتم خصم الـ 20 نقطة فقط عند ضغط الشيخ أو المعلم على «غائب» للطالب.
                    </span>
                    {isTeam && (
                      <label className="flex items-center gap-2 font-semibold text-rose-700">
                        <input
                          type="checkbox"
                          checked={Boolean(settingsDraft.maintenance_mode)}
                          onChange={(e) => {
                            settingsDirtyRef.current = true;
                            setSettingsDraft({ ...settingsDraft, maintenance_mode: e.target.checked ? 1 : 0 });
                          }}
                        />
                        إغلاق المنصة بالكامل (وضع التحديثات والصيانة)
                      </label>
                    )}
                  </div>
                  <button
                    type="submit"
                    className="rounded-lg bg-emerald-800 px-5 py-2 text-sm font-medium text-white hover:bg-emerald-900"
                  >
                    حفظ الإعدادات
                  </button>
                </form>
              )}

              {/* 17. SECURITY SETTINGS & OWNER PROTECTION */}
              {section === 'security' && !isTeacher && (
                <div className="space-y-6">
                  <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-3">
                    <div className="flex items-center gap-2 text-base font-bold text-slate-900">
                      <ShieldCheck className="h-5 w-5 text-emerald-800" />
                      ضمانات حماية مالك المنصة (الشيخ)
                    </div>
                    <ul className="list-disc pr-5 space-y-1.5 text-sm text-slate-700">
                      <li>لا يمكن لفريق التطوير نقل ملكية المنصة أو إنشاء حساب مالك ثانٍ.</li>
                      <li>لا يمكن حذف حساب الشيخ المالك نهائياً أو تعديل هويته أو إيقاف حسابه.</li>
                      <li>يحتفظ الشيخ المالك وحده بصلاحية تدوير أو تعطيل رمز دخول فريق التطوير.</li>
                    </ul>
                    {data.sheikhOwner ? (
                      <div className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50/60 p-3 text-xs text-emerald-950">
                        المالك الحالي: <strong>{data.sheikhOwner.full_name}</strong> · الهاتف:{' '}
                        <span dir="ltr">{data.sheikhOwner.phone}</span>
                      </div>
                    ) : (
                      <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 flex items-center gap-2">
                        <AlertTriangle className="h-4 w-4" />
                        لم يتم تسجيل حساب الشيخ المالك بعد من صفحة التسجيل.
                      </div>
                    )}
                  </div>

                  {isSheikh && (
                    <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
                      <h3 className="text-base font-bold text-slate-900">إدارة رمز دخول فريق التطوير (صلاحية المالك فقط)</h3>
                      <div className="text-xs text-slate-600">
                        الحالة الحالية لبوابة الفريق:{' '}
                        <strong>{data.teamAccessInfo?.is_enabled ? 'مفعّلة' : 'معطّلة'}</strong>
                        {data.teamAccessInfo?.rotated_at &&
                          ` · آخر تدوير: ${formatArabicDateTime(data.teamAccessInfo.rotated_at)}`}
                      </div>
                      <div className="flex flex-wrap gap-3">
                        <input
                          type="password"
                          dir="ltr"
                          placeholder="رمز دخول جديد (8 أحرف على الأقل)"
                          value={newTeamCode}
                          onChange={(e) => setNewTeamCode(e.target.value)}
                          className="w-64 rounded-lg border border-slate-300 px-3 py-2 text-sm"
                        />
                        <button
                          type="button"
                          onClick={() => handleUpdateTeamAccessCode({ newAccessCode: newTeamCode })}
                          className="rounded-lg bg-emerald-800 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-900"
                        >
                          تدوير الرمز السري
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            handleUpdateTeamAccessCode({ isEnabled: !Boolean(data.teamAccessInfo?.is_enabled) })
                          }
                          className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50"
                        >
                          {data.teamAccessInfo?.is_enabled ? 'تعطيل دخول الفريق مؤقتاً' : 'إعادة تفعيل دخول الفريق'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* PASSWORDLESS SELF PROFILE FOR SHEIKH & TEACHER */}
              {section === 'profile' && !isTeam && (
                <form
                  onSubmit={handleSaveProfile}
                  className="max-w-2xl rounded-3xl border border-slate-100 bg-white p-6 shadow-[0_8px_30px_-10px_rgba(15,23,42,0.05)] space-y-4"
                >
                  <div className="flex items-center gap-2.5">
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#E1F4FD] text-[#0096D6]">
                      <UserCog className="h-5 w-5" />
                    </div>
                    <div>
                      <h2 className="text-base font-extrabold text-slate-900">تعديل بيانات حسابي</h2>
                      <p className="text-xs text-slate-500">يمكنك تغيير أي بيان في حسابك مباشرة دون الحاجة لإدخال كلمة المرور.</p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="block text-xs font-bold text-slate-700 mb-1">الاسم الكامل</label>
                      <input
                        type="text"
                        required
                        minLength={3}
                        value={profileForm.fullName}
                        onChange={(e) => setProfileForm({ ...profileForm, fullName: e.target.value })}
                        className="w-full rounded-xl border border-slate-200 bg-[#F8FAFC] px-3.5 py-2.5 text-sm focus:border-[#00A8E8] focus:bg-white focus:outline-none"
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
                        className="w-full rounded-xl border border-slate-200 bg-[#F8FAFC] px-3.5 py-2.5 text-sm focus:border-[#00A8E8] focus:bg-white focus:outline-none"
                      />
                    </div>
                    {isTeacher && (
                      <>
                        <div>
                          <label className="block text-xs font-bold text-slate-700 mb-1">التخصص / الإجازة</label>
                          <input
                            type="text"
                            value={profileForm.specialization}
                            onChange={(e) => setProfileForm({ ...profileForm, specialization: e.target.value })}
                            className="w-full rounded-xl border border-slate-200 bg-[#F8FAFC] px-3.5 py-2.5 text-sm focus:border-[#00A8E8] focus:bg-white focus:outline-none"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-bold text-slate-700 mb-1">سنوات الخبرة</label>
                          <input
                            type="number"
                            min={0}
                            max={60}
                            value={profileForm.experienceYears}
                            onChange={(e) => setProfileForm({ ...profileForm, experienceYears: e.target.value })}
                            className="w-full rounded-xl border border-slate-200 bg-[#F8FAFC] px-3.5 py-2.5 text-sm focus:border-[#00A8E8] focus:bg-white focus:outline-none"
                          />
                        </div>
                      </>
                    )}
                  </div>

                  <button
                    type="submit"
                    disabled={profileSaving}
                    className="rounded-xl bg-[#00A8E8] px-6 py-2.5 text-xs font-bold text-white shadow-xs hover:bg-[#0094CD] disabled:opacity-50 cursor-pointer"
                  >
                    {profileSaving ? 'جاري الحفظ...' : 'حفظ التعديلات'}
                  </button>
                </form>
              )}

              {/* SHEIKH WHATSAPP LINKING & AUTOMATED REPORTS */}
              {section === 'whatsapp' && !isTeacher && (
                <WhatsAppPanel
                  students={data.students}
                  defaultSheikhPhone={session.user?.phone}
                  initialStatus={sheikhWaStatus}
                  onChanged={() => {
                    void loadOverview(true);
                    void loadSheikhWhatsAppStatus();
                  }}
                />
              )}
            </>
          )}
        </main>
      </div>

      {/* Student Wird & Recitation Modal (الماضي واللوح ورصد الدرجات) */}
      {selectedWirdStudent && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-black/50 p-3 sm:p-6 flex items-start justify-center">
          <div className="my-4 w-full max-w-3xl rounded-3xl border border-slate-200 bg-white p-5 sm:p-6 shadow-2xl space-y-5">
            {/* Modal Header */}
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-4">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-lg font-extrabold text-slate-900">{selectedWirdStudent.full_name}</h3>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${
                      selectedWirdStudent.is_khatem
                        ? 'bg-emerald-50 text-emerald-700'
                        : 'bg-sky-50 text-[#0086BA]'
                    }`}
                  >
                    {selectedWirdStudent.is_khatem ? 'خاتم للقرآن (ماضي فقط)' : 'غير خاتم (ماضي ولوح)'}
                  </span>
                </div>
                <div className="mt-1 text-xs text-slate-500">
                  الكود: <span className="font-mono-num">{selectedWirdStudent.student_code}</span> · الرصيد:{' '}
                  <strong className="font-mono-num text-emerald-700">{selectedWirdStudent.points_balance} نقطة</strong>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {(() => {
                  const serverRep = waMeLinks?.studentReports?.[selectedWirdStudent.id];
                  const fallbackRep = buildFallbackStudentWeeklyWaMe(selectedWirdStudent);
                  const waUrl = serverRep?.waMeUrl || fallbackRep.waMeUrl;
                  const waMsg = serverRep?.message || fallbackRep.message;
                  const waTarget = serverRep?.targetPhone || fallbackRep.targetPhone;
                  return (
                    <a
                      href={waUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() =>
                        logWaMeQuickSendBackground({
                          jobType: 'weekly_parent_report',
                          recipient: waTarget || 'wa.me',
                          recipientName: selectedWirdStudent.full_name,
                          studentId: selectedWirdStudent.id,
                          messageBody: waMsg,
                        })
                      }
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#25D366] px-3 py-1.5 text-xs font-extrabold text-white shadow-2xs hover:bg-[#1FB857]"
                    >
                      <MessageCircle className="h-3.5 w-3.5" />
                      إرسال واتساب (التقرير الأسبوعي)
                    </a>
                  );
                })()}
                <button
                  type="button"
                  onClick={handleToggleStudentKhatem}
                  className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-100 cursor-pointer"
                >
                  {selectedWirdStudent.is_khatem ? 'تغيير إلى غير خاتم' : 'تغيير إلى خاتم'}
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedWirdStudent(null)}
                  className="rounded-xl p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>

            {wirdNotice && (
              <div className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs sm:text-sm font-bold text-emerald-900">
                {wirdNotice}
              </div>
            )}
            {wirdError && (
              <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs sm:text-sm font-bold text-rose-800">
                {wirdError}
              </div>
            )}

            {/* Graded items that need next-day assignment right now! */}
            {studentWirds
              .filter((w) => w.status === 'graded' && w.grade !== 'إعادة' && !w.next_assigned)
              .map((gw) => {
                const draft = nextWirdInputs[gw.id] || {
                  contentTitle: '',
                  targetDate: getTomorrowDateStr(data?.stats.todayCairo),
                };
                const typeLabel = gw.wird_type === 'madi' ? 'الماضي' : 'اللوح';
                return (
                  <div
                    key={`next_${gw.id}`}
                    className="rounded-2xl border-2 border-[#00A8E8] bg-[#F0F9FF] p-4 space-y-3"
                  >
                    <div className="text-xs sm:text-sm font-extrabold text-[#0077A8]">
                      تم رصد الدرجة ({gw.grade}/10) في {typeLabel} «{gw.content_title}» — ضع الآن حفظ الطالب لليوم التالي لنفس الـ{typeLabel}:
                    </div>
                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        type="text"
                        placeholder={`اكتب حفظ اليوم التالي للـ${typeLabel}...`}
                        value={draft.contentTitle}
                        onChange={(e) =>
                          setNextWirdInputs((prev) => ({
                            ...prev,
                            [gw.id]: { ...draft, contentTitle: e.target.value },
                          }))
                        }
                        className="flex-1 rounded-xl border border-sky-200 bg-white px-3.5 py-2 text-sm focus:border-[#00A8E8] focus:outline-none"
                      />
                      <input
                        type="date"
                        value={draft.targetDate}
                        onChange={(e) =>
                          setNextWirdInputs((prev) => ({
                            ...prev,
                            [gw.id]: { ...draft, targetDate: e.target.value },
                          }))
                        }
                        className="rounded-xl border border-sky-200 bg-white px-3 py-2 text-xs font-mono-num"
                      />
                      <button
                        type="button"
                        onClick={() => handleSaveNextDayWird(gw)}
                        className="rounded-xl bg-[#00A8E8] px-4 py-2 text-xs font-bold text-white hover:bg-[#0094CD] cursor-pointer whitespace-nowrap"
                      >
                        حفظ وإرسال لليوم التالي
                      </button>
                    </div>
                  </div>
                );
              })}

            {/* Add New Madi / Lawh Form */}
            <form onSubmit={handleSaveWirdBatch} className="rounded-2xl border border-slate-200 bg-[#F8FAFC] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-sm font-extrabold text-slate-900">إضافة حفظ جديد (يظهر فوراً في حساب الطالب)</div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => handleAddWirdDraft('madi')}
                    className="inline-flex items-center gap-1 rounded-xl bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-700 cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    إضافة ماضي
                  </button>
                  {!selectedWirdStudent.is_khatem && (
                    <button
                      type="button"
                      onClick={() => handleAddWirdDraft('lawh')}
                      className="inline-flex items-center gap-1 rounded-xl bg-[#00A8E8] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#0094CD] cursor-pointer"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      إضافة لوح
                    </button>
                  )}
                </div>
              </div>

              <div className="space-y-2.5">
                {wirdDraftItems.map((draft, idx) => (
                  <div key={draft.tempId} className="rounded-xl border border-slate-200 bg-white p-3 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${
                          draft.wirdType === 'madi'
                            ? 'bg-emerald-50 text-emerald-800'
                            : 'bg-sky-50 text-[#0086BA]'
                        }`}
                      >
                        {draft.wirdType === 'madi' ? `ماضي #${idx + 1}` : `لوح #${idx + 1}`}
                      </span>
                      <div className="flex items-center gap-2">
                        <input
                          type="date"
                          value={draft.targetDate}
                          onChange={(e) =>
                            setWirdDraftItems((prev) =>
                              prev.map((it) => (it.tempId === draft.tempId ? { ...it, targetDate: e.target.value } : it))
                            )
                          }
                          className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-mono-num"
                        />
                        {wirdDraftItems.length > 1 && (
                          <button
                            type="button"
                            onClick={() => setWirdDraftItems((prev) => prev.filter((it) => it.tempId !== draft.tempId))}
                            className="text-rose-500 hover:text-rose-700 p-1 cursor-pointer"
                            title="حذف"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <input
                        type="text"
                        placeholder={
                          draft.wirdType === 'madi'
                            ? 'الماضي المطلوب (مثال: سورة يس كاملة / من صفحة 40 إلى 45)'
                            : 'اللوح الجديد (مثال: سورة الواقعة 1-40)'
                        }
                        value={draft.contentTitle}
                        onChange={(e) =>
                          setWirdDraftItems((prev) =>
                            prev.map((it) => (it.tempId === draft.tempId ? { ...it, contentTitle: e.target.value } : it))
                          )
                        }
                        className="sm:col-span-2 rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-[#00A8E8] focus:outline-none"
                      />
                      <input
                        type="text"
                        placeholder="ملاحظة (اختياري)"
                        value={draft.notes}
                        onChange={(e) =>
                          setWirdDraftItems((prev) =>
                            prev.map((it) => (it.tempId === draft.tempId ? { ...it, notes: e.target.value } : it))
                          )
                        }
                        className="rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-[#00A8E8] focus:outline-none"
                      />
                    </div>
                  </div>
                ))}
              </div>

              <button
                type="submit"
                className="w-full sm:w-auto rounded-xl bg-emerald-700 px-5 py-2.5 text-xs font-bold text-white hover:bg-emerald-800 cursor-pointer"
              >
                تأكيد وحفظ وإرسال للطالب
              </button>
            </form>

            {/* Pending Wirds awaiting Sheikh/Teacher listening & grading */}
            <div className="space-y-2.5">
              <h4 className="text-sm font-extrabold text-slate-900">
                التسميع المطلوب من الطالب حالياً ({studentWirds.filter((w) => w.status === 'pending').length})
              </h4>
              {wirdsLoading ? (
                <div className="text-xs text-slate-500 py-4 text-center">جاري التحميل...</div>
              ) : studentWirds.filter((w) => w.status === 'pending').length === 0 ? (
                <div className="rounded-2xl bg-[#F8FAFC] p-4 text-center text-xs text-slate-500">
                  لا يوجد ماضي أو لوح معلق للتسميع حالياً. أضف من النموذج أعلاه.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {studentWirds
                    .filter((w) => w.status === 'pending')
                    .map((w) => (
                      <div
                        key={w.id}
                        className="rounded-2xl border border-slate-200 bg-white p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                                w.wird_type === 'madi'
                                  ? 'bg-emerald-50 text-emerald-800'
                                  : 'bg-sky-50 text-[#0086BA]'
                              }`}
                            >
                              {w.wird_type === 'madi' ? 'ماضي' : 'لوح'}
                            </span>
                            <span className="font-bold text-sm text-slate-900">{w.content_title}</span>
                            {Boolean(w.is_repeat_carryover) && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-900">
                                <RotateCcw className="h-3 w-3" /> إعادة من اليوم السابق
                              </span>
                            )}
                          </div>
                          <div className="mt-1 text-[11px] text-slate-500">
                            الموعد: <span className="font-mono-num">{w.target_date}</span>
                            {w.notes ? ` · ${w.notes}` : ''}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          {(['10', '9', '8', '7'] as const).map((g) => (
                            <button
                              key={g}
                              type="button"
                              onClick={() => handleGradeWird(w, g)}
                              className="rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-1.5 font-mono-num text-xs font-extrabold text-emerald-800 hover:bg-emerald-600 hover:text-white transition cursor-pointer"
                            >
                              {g}
                            </button>
                          ))}
                          <button
                            type="button"
                            onClick={() => handleGradeWird(w, 'إعادة')}
                            className="rounded-lg bg-amber-50 border border-amber-300 px-3 py-1.5 text-xs font-extrabold text-amber-900 hover:bg-amber-500 hover:text-white transition cursor-pointer"
                          >
                            إعادة
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteWird(w.id)}
                            className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                            title="حذف"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </div>
                    ))}
                </div>
              )}
            </div>

            {/* Recent Graded History */}
            {studentWirds.filter((w) => w.status === 'graded').length > 0 && (
              <div className="space-y-2 border-t border-slate-100 pt-3">
                <h4 className="text-xs font-bold text-slate-500">آخر الدرجات المرصودة</h4>
                <div className="divide-y divide-slate-100 max-h-48 overflow-y-auto text-xs">
                  {studentWirds
                    .filter((w) => w.status === 'graded')
                    .slice(0, 15)
                    .map((w) => (
                      <div key={w.id} className="py-2 flex items-center justify-between gap-2">
                        <div>
                          <span className="font-bold text-slate-700">
                            {w.wird_type === 'madi' ? 'ماضي' : 'لوح'}:
                          </span>{' '}
                          {w.content_title}
                          <span className="text-slate-400 mr-2 font-mono-num">{w.target_date}</span>
                        </div>
                        <span
                          className={`rounded-full px-2.5 py-0.5 font-bold ${
                            w.grade === 'إعادة'
                              ? 'bg-amber-50 text-amber-800'
                              : 'bg-emerald-50 text-emerald-700'
                          }`}
                        >
                          {w.grade === 'إعادة' ? 'إعادة (تم التكرار تلقائياً)' : `${w.grade}/10`}
                        </span>
                      </div>
                    ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* New Notification Modal */}
      {showNotifModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={handleSendNotification}
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">إرسال إشعار جديد</h3>
              <button type="button" onClick={() => setShowNotifModal(false)} className="text-slate-400 hover:text-slate-600">
                <X className="h-5 w-5" />
              </button>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">الفئة المستهدفة</label>
              <select
                value={notifForm.targetType}
                onChange={(e) => setNotifForm({ ...notifForm, targetType: e.target.value })}
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="students">جميع الطلاب النشطين</option>
                <option value="teachers">جميع المعلمين المعتمدين</option>
                <option value="student">طالب محدد</option>
              </select>
            </div>
            {notifForm.targetType === 'student' && (
              <select
                required
                value={notifForm.studentId}
                onChange={(e) => setNotifForm({ ...notifForm, studentId: e.target.value })}
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="">اختر الطالب...</option>
                {(data?.students || []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.full_name} ({s.student_code})
                  </option>
                ))}
              </select>
            )}
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">عنوان الإشعار</label>
              <input
                type="text"
                required
                value={notifForm.title}
                onChange={(e) => setNotifForm({ ...notifForm, title: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">نص الإشعار</label>
              <textarea
                rows={3}
                required
                value={notifForm.body}
                onChange={(e) => setNotifForm({ ...notifForm, body: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowNotifModal(false)}
                className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700"
              >
                إلغاء
              </button>
              <button
                type="submit"
                className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-700"
              >
                إرسال الإشعار
              </button>
            </div>
          </form>
        </div>
      )}
      {/* SHEIKH WHATSAPP LINKING PROMPT ON LOGIN */}
      {isSheikh &&
        sheikhWaStatus &&
        sheikhWaStatus.settings.connection_mode !== 'wa_me' &&
        sheikhWaStatus.runtime.connectionState !== 'connected' &&
        !(
          sheikhWaStatus.settings.connection_mode === 'green_api' &&
          sheikhWaStatus.settings.green_api_url &&
          sheikhWaStatus.settings.green_api_instance_id &&
          sheikhWaStatus.settings.hasGreenApiToken
        ) &&
        !(sheikhWaStatus.settings.connection_mode === 'webhook' && sheikhWaStatus.settings.webhook_url) &&
        section !== 'whatsapp' &&
        !sheikhWaPromptDismissed && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4" dir="rtl">
            <div className="w-full max-w-md rounded-3xl border border-emerald-200 bg-white p-6 shadow-2xl space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-700">
                    <MessageCircle className="h-6 w-6" />
                  </div>
                  <div>
                    <h3 className="text-base font-extrabold text-slate-900">
                      ربط واتساب فضيلة الشيخ أو الإرسال السريع (wa.me)
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      اختر الإرسال السريع المجاني عبر wa.me أو اربط حساب الواتساب الآلي
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setSheikhWaPromptDismissed(true)}
                  className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
                  aria-label="إغلاق"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <div className="rounded-2xl border border-emerald-200 bg-emerald-50/70 p-3.5 text-xs leading-relaxed text-emerald-950 space-y-2">
                <div className="font-extrabold">الخيار المجاني الموصى به (يعمل على Vercel Serverless):</div>
                <p>
                  • فعّل وضع <strong>الإرسال السريع (wa.me)</strong> ليظهر زر <strong>«إرسال واتساب»</strong> بجانب قائمة الغياب اليومي وبجانب اسم كل طالب وتفتح الرسالة منسقة وجاهزة فوراً بدون خادم Baileys أو بوابات مدفوعة.
                </p>
                <button
                  type="button"
                  disabled={sheikhWaQuickLoading}
                  onClick={handleQuickWaMeActivate}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-2xl bg-[#25D366] py-2.5 px-4 text-xs sm:text-sm font-extrabold text-white shadow-xs hover:bg-[#1FB857] disabled:opacity-50 cursor-pointer"
                >
                  <MessageCircle className="h-4 w-4" />
                  {sheikhWaQuickLoading ? 'جاري التفعيل...' : 'تفعيل الإرسال السريع المجاني (wa.me) الآن'}
                </button>
              </div>

              {sheikhWaQuickError && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-bold text-rose-700">
                  {sheikhWaQuickError}
                </div>
              )}

              {sheikhWaStatus.runtime.serverless ? (
                <div className="space-y-3">
                  <div className="rounded-2xl border border-amber-200 bg-amber-50 p-3 text-[11px] leading-relaxed text-amber-950 space-y-1">
                    <div className="font-extrabold">خيار بديل للإرسال الآلي في الخلفية على Vercel:</div>
                    <p>
                      إذا كنت تملك بوابة HTTP Webhook خارجية (مثل Evolution API أو Green-API)، يمكنك إدخال بياناتها بالأسفل:
                    </p>
                  </div>
                  <form onSubmit={handleQuickWebhookWhatsAppLink} className="space-y-2.5">
                    <div>
                      <label className="block text-xs font-bold text-slate-700 mb-1">
                        رقم واتساب الشيخ (للإرسال)
                      </label>
                      <input
                        type="tel"
                        required
                        dir="ltr"
                        placeholder="01012345678"
                        value={sheikhWaQuickPhone}
                        onChange={(e) => setSheikhWaQuickPhone(e.target.value)}
                        className="w-full rounded-xl border border-slate-200 bg-[#F8FAFC] px-3.5 py-2 text-sm font-mono-num focus:border-emerald-600 focus:bg-white focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 mb-1">
                        رابط بوابة Green-API / HTTP Webhook
                      </label>
                      <input
                        type="url"
                        required
                        dir="ltr"
                        placeholder="https://api.green-api.com/waInstance123456/sendMessage/your-token"
                        value={sheikhWebhookUrl}
                        onChange={(e) => setSheikhWebhookUrl(e.target.value)}
                        className="w-full rounded-xl border border-slate-200 bg-[#F8FAFC] px-3.5 py-2 text-xs font-mono-num focus:border-emerald-600 focus:bg-white focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 mb-1">
                        رمز المصادقة apiTokenInstance (إذا لم يكن مدمجاً بالرابط)
                      </label>
                      <input
                        type="password"
                        dir="ltr"
                        placeholder={
                          sheikhWaStatus.settings.hasWebhookToken
                            ? 'الرمز محفوظ (اتركه فارغاً للإبقاء عليه)'
                            : 'apiTokenInstance (اختياري)'
                        }
                        value={sheikhWebhookToken}
                        onChange={(e) => setSheikhWebhookToken(e.target.value)}
                        className="w-full rounded-xl border border-slate-200 bg-[#F8FAFC] px-3.5 py-2 text-xs font-mono-num focus:border-emerald-600 focus:bg-white focus:outline-none"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={sheikhWaQuickLoading}
                      className="w-full inline-flex items-center justify-center gap-2 rounded-2xl bg-emerald-700 py-3 px-4 text-xs sm:text-sm font-bold text-white shadow-xs hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
                    >
                      <MessageCircle className="h-4 w-4" />
                      {sheikhWaQuickLoading ? 'جاري حفظ البوابة...' : 'تفعيل الربط عبر Green-API / Webhook الآن'}
                    </button>
                  </form>
                </div>
              ) : sheikhWaStatus.runtime.pairingCode ? (
                <div className="rounded-2xl border border-emerald-200 bg-emerald-50/40 p-4 text-center space-y-3">
                  <div className="text-xs font-bold text-slate-700">
                    تم نسخ كود الربط تلقائياً — اضغط فتح الواتساب أو إشعار «ربط جهاز» وألصق الكود:
                  </div>
                  <div className="font-mono-num text-2xl font-extrabold tracking-widest text-emerald-800 tabular-nums" dir="ltr">
                    {sheikhWaStatus.runtime.pairingCode}
                  </div>
                  <a
                    href="whatsapp://"
                    className="inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-[#25D366] py-3 px-4 text-xs sm:text-sm font-extrabold text-white hover:bg-[#1FB857]"
                  >
                    <MessageCircle className="h-4 w-4" />
                    فتح تطبيق واتساب على الموبايل الآن
                  </a>
                </div>
              ) : (
                <form onSubmit={handleQuickMobileWhatsAppLink} className="space-y-3">
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      رقم واتساب الشيخ على هذا الموبايل
                    </label>
                    <input
                      type="tel"
                      required
                      dir="ltr"
                      placeholder="01012345678"
                      value={sheikhWaQuickPhone}
                      onChange={(e) => setSheikhWaQuickPhone(e.target.value)}
                      className="w-full rounded-xl border border-slate-200 bg-[#F8FAFC] px-3.5 py-2.5 text-sm font-mono-num focus:border-emerald-600 focus:bg-white focus:outline-none"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={sheikhWaQuickLoading}
                    className="w-full inline-flex items-center justify-center gap-2 rounded-2xl bg-emerald-700 py-3 px-4 text-xs sm:text-sm font-bold text-white shadow-xs hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
                  >
                    <MessageCircle className="h-4 w-4" />
                    {sheikhWaQuickLoading ? 'جاري تجهيز الربط وفتح الواتساب...' : 'ربط الواتساب من الموبايل الآن'}
                  </button>
                </form>
              )}

              <div className="flex flex-col sm:flex-row gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setSheikhWaPromptDismissed(true);
                    setSection('whatsapp');
                  }}
                  className="flex-1 rounded-2xl border border-slate-200 bg-white py-2.5 px-4 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  صفحة إعدادات الواتساب الكاملة (QR والجروبات)
                </button>
                <button
                  type="button"
                  onClick={() => setSheikhWaPromptDismissed(true)}
                  className="rounded-2xl border border-slate-200 bg-white py-2.5 px-4 text-xs font-bold text-slate-500 hover:bg-slate-50 cursor-pointer"
                >
                  لاحقاً
                </button>
              </div>
            </div>
          </div>
        )}

      <AccountSwitcherModal
        open={showSwitcher}
        onClose={() => setShowSwitcher(false)}
        deviceAccounts={deviceAccounts}
        currentUserId={session.kind === 'team' ? -1 : session.user?.id}
        onSwitchAccount={onSwitchAccount}
        onAddDeviceAccount={onAddDeviceAccount}
        onRemoveDeviceAccount={onRemoveDeviceAccount}
        onExitToAccountPortal={onExitToAccountPortal}
      />
      <PlatformTourVideoModal
        open={showTourVideo}
        initialFocusRole={isTeam ? 'team' : 'sheikh_teacher'}
        onClose={() => setShowTourVideo(false)}
      />
    </div>
  );
};
