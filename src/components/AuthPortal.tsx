import React, { useState } from 'react';
import {
  ArrowLeftRight,
  Award,
  BookOpen,
  Check,
  Copy,
  Download,
  Eye,
  EyeOff,
  Film,
  GraduationCap,
  KeyRound,
  Loader2,
  Lock,
  MessageCircle,
  ScrollText,
  ShieldCheck,
  Sparkles,
  Trash2,
  Trophy,
  UserCheck,
} from 'lucide-react';
import { ApiError, apiRequest, setMemoryToken } from '../lib/api';
import type { AuthSession, BootstrapData, DeviceAccount } from '../types';
import { PWAInstallButton } from './PWAInstallButton';
import { PlatformTourVideoModal } from './PlatformTourVideoModal';

type SelectedRole = 'student' | 'sheikh' | 'teacher' | 'team';

interface AuthPortalProps {
  bootstrap: BootstrapData;
  deviceAccounts: DeviceAccount[];
  deviceCreds: { deviceProfileId: string; deviceSecret: string } | null;
  authNotice?: string | null;
  onClearAuthNotice?: () => void;
  onAuthenticated: (token: string, session: AuthSession) => void;
  onQuickSwitchDeviceAccount: (studentId: number) => Promise<void>;
  onRefreshDeviceAccounts?: () => Promise<unknown>;
  onRemoveDeviceAccount?: (studentId: number) => Promise<void>;
  onRefreshBootstrap: () => void;
}

export const AuthPortal: React.FC<AuthPortalProps> = ({
  bootstrap,
  deviceAccounts,
  deviceCreds,
  authNotice,
  onClearAuthNotice,
  onAuthenticated,
  onQuickSwitchDeviceAccount,
  onRefreshDeviceAccounts,
  onRemoveDeviceAccount,
  onRefreshBootstrap,
}) => {
  const [selectedRole, setSelectedRole] = useState<SelectedRole>('student');
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [loading, setLoading] = useState(false);
  const [switchingAccountId, setSwitchingAccountId] = useState<number | null>(null);
  const [removingAccountId, setRemovingAccountId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copiedText, setCopiedText] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [showTourVideo, setShowTourVideo] = useState(false);
  const [autoDownloadTour, setAutoDownloadTour] = useState(false);

  // Registration success screens
  const [teacherCreated, setTeacherCreated] = useState<{ username: string; message: string } | null>(null);
  const [studentCreated, setStudentCreated] = useState<{
    username: string;
    studentCode: string;
    token: string;
    user: AuthSession['user'];
  } | null>(null);

  // Student form fields
  const [stdLoginUsername, setStdLoginUsername] = useState('');
  const [stdLoginPassword, setStdLoginPassword] = useState('');
  const [stdFullName, setStdFullName] = useState('');
  const [stdPhone, setStdPhone] = useState('');
  const [stdParentRelation, setStdParentRelation] = useState<'الأب' | 'الأم' | 'ولي الأمر'>('الأب');
  const [stdParentWhatsapp, setStdParentWhatsapp] = useState('');
  const [stdAge, setStdAge] = useState('12');
  const [stdIsKhatem, setStdIsKhatem] = useState<boolean>(false);
  const [stdGroupId, setStdGroupId] = useState<string>(
    bootstrap.groups[0] ? String(bootstrap.groups[0].id) : ''
  );
  const [stdPassword, setStdPassword] = useState('');
  const [stdConfirmPassword, setStdConfirmPassword] = useState('');

  // Teacher form fields
  const [tchLoginUsername, setTchLoginUsername] = useState('');
  const [tchLoginPassword, setTchLoginPassword] = useState('');
  const [tchFullName, setTchFullName] = useState('');
  const [tchPhone, setTchPhone] = useState('');
  const [tchSpecialization, setTchSpecialization] = useState('تحفيظ القرآن وأحكام التجويد');
  const [tchExperience, setTchExperience] = useState('3');
  const [tchPassword, setTchPassword] = useState('');
  const [tchConfirmPassword, setTchConfirmPassword] = useState('');

  // Sheikh form fields
  const [shIdentifier, setShIdentifier] = useState('');
  const [shFullName, setShFullName] = useState('');
  const [shPhone, setShPhone] = useState('');
  const [shPassword, setShPassword] = useState('');
  const [shConfirmPassword, setShConfirmPassword] = useState('');

  // Team access code ONLY
  const [teamAccessCode, setTeamAccessCode] = useState('');

  const handleCopy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedText(text);
      setTimeout(() => setCopiedText(null), 2500);
    } catch {
      // Ignore clipboard error
    }
  };

  const selectRoleTab = (role: SelectedRole) => {
    setError(null);
    setTeacherCreated(null);
    setStudentCreated(null);
    setShowPassword(false);
    if (role === 'sheikh' && !bootstrap.sheikhExists) {
      setMode('register');
    } else {
      setMode('login');
    }
    setSelectedRole(role);
  };

  const handleStudentSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (mode === 'login') {
        const data = await apiRequest<{
          token: string;
          user: NonNullable<AuthSession['user']>;
        }>('/api/auth/student/login', {
          method: 'POST',
          body: JSON.stringify({
            username: stdLoginUsername,
            password: stdLoginPassword,
          }),
        });

        if (deviceCreds) {
          const alreadyLinked = deviceAccounts.some((a) => a.id === data.user.id);
          if (!alreadyLinked) {
            await apiRequest('/api/student-devices/add-account', {
              method: 'POST',
              body: JSON.stringify({
                deviceProfileId: deviceCreds.deviceProfileId,
                deviceSecret: deviceCreds.deviceSecret,
                username: stdLoginUsername,
                password: stdLoginPassword,
                role: 'student',
              }),
            }).catch(() => undefined);
          }
        }

        onAuthenticated(data.token, {
          kind: 'user',
          role: 'student',
          label: data.user.full_name,
          user: data.user,
        });
      } else {
        const data = await apiRequest<{
          token: string;
          username: string;
          studentCode: string;
          user: NonNullable<AuthSession['user']>;
        }>('/api/auth/student/register', {
          method: 'POST',
          body: JSON.stringify({
            fullName: stdFullName,
            phone: stdPhone,
            parentWhatsapp: stdParentWhatsapp,
            parentRelation: stdParentRelation,
            age: Number(stdAge) || 12,
            isKhatem: stdIsKhatem,
            groupId: stdGroupId ? Number(stdGroupId) : null,
            password: stdPassword,
            confirmPassword: stdConfirmPassword,
            deviceProfileId: deviceCreds?.deviceProfileId,
            deviceSecret: deviceCreds?.deviceSecret,
          }),
        });
        setMemoryToken(data.token);
        await onRefreshDeviceAccounts?.().catch(() => undefined);
        setStudentCreated({
          username: data.username,
          studentCode: data.studentCode,
          token: data.token,
          user: data.user,
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'حدث خطأ أثناء العملية.');
    } finally {
      setLoading(false);
    }
  };

  const handleTeacherSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (mode === 'login') {
        const data = await apiRequest<{
          token: string;
          user: NonNullable<AuthSession['user']>;
        }>('/api/auth/teacher/login', {
          method: 'POST',
          body: JSON.stringify({
            username: tchLoginUsername,
            password: tchLoginPassword,
          }),
        });
        onAuthenticated(data.token, {
          kind: 'user',
          role: 'teacher',
          label: data.user.full_name,
          user: data.user,
        });
      } else {
        const data = await apiRequest<{ username: string; message: string }>(
          '/api/auth/teacher/register',
          {
            method: 'POST',
            body: JSON.stringify({
              fullName: tchFullName,
              phone: tchPhone,
              specialization: tchSpecialization,
              experienceYears: Number(tchExperience) || 1,
              password: tchPassword,
              confirmPassword: tchConfirmPassword,
            }),
          }
        );
        setTeacherCreated(data);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'حدث خطأ أثناء العملية.');
    } finally {
      setLoading(false);
    }
  };

  const handleSheikhSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (mode === 'register' && !bootstrap.sheikhExists) {
        const data = await apiRequest<{
          token: string;
          user: NonNullable<AuthSession['user']>;
        }>('/api/auth/sheikh/register', {
          method: 'POST',
          body: JSON.stringify({
            fullName: shFullName,
            phone: shPhone,
            password: shPassword,
            confirmPassword: shConfirmPassword,
          }),
        });
        onRefreshBootstrap();
        onAuthenticated(data.token, {
          kind: 'user',
          role: 'sheikh',
          label: data.user.full_name,
          user: data.user,
        });
      } else {
        const data = await apiRequest<{
          token: string;
          user: NonNullable<AuthSession['user']>;
        }>('/api/auth/sheikh/login', {
          method: 'POST',
          body: JSON.stringify({
            identifier: shIdentifier,
            password: shPassword,
          }),
        });
        onAuthenticated(data.token, {
          kind: 'user',
          role: 'sheikh',
          label: data.user.full_name,
          user: data.user,
        });
      }
    } catch (err) {
      if (err instanceof ApiError && err.code === 'NO_SHEIKH_REGISTERED') {
        onRefreshBootstrap();
        setMode('register');
        setError('لم يتم إنشاء حساب الشيخ المالك بعد. سجّل حساب الشيخ الآن بالبيانات التالية للدخول فوراً.');
      } else if (err instanceof ApiError && err.status === 403 && mode === 'register') {
        onRefreshBootstrap();
        setMode('login');
        setError('حساب الشيخ مسجل بالفعل. أدخل رقم الهاتف أو الاسم الكامل وكلمة المرور للدخول.');
      } else {
        setError(err instanceof Error ? err.message : 'حدث خطأ أثناء العملية.');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleTeamLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const data = await apiRequest<{ token: string; label: string }>('/api/auth/team/login', {
        method: 'POST',
        body: JSON.stringify({
          accessCode: teamAccessCode,
          ...(deviceCreds ? { deviceProfileId: deviceCreds.deviceProfileId, deviceSecret: deviceCreds.deviceSecret } : {}),
        }),
      });
      onAuthenticated(data.token, {
        kind: 'team',
        role: 'team',
        label: data.label,
        user: null,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تسجيل الدخول.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen calm-ambient-bg flex flex-col text-slate-800">
      {/* Calm Minimal Top Bar */}
      <header className="w-full px-5 py-4 sm:px-8">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <div className="h-10 w-10 shrink-0 overflow-hidden rounded-full border border-emerald-200 bg-emerald-50 shadow-xs">
              <img
                src="/assets/aistudio/image_6d330e7c.png"
                alt="الشيخ محمد عمارة السعدني"
                referrerPolicy="no-referrer"
                className="h-full w-full object-cover object-top"
              />
            </div>
            <div className="hidden sm:block">
              <div className="text-sm font-extrabold text-slate-800">
                {bootstrap.academyName || 'إدارة مكتب الشيخ عماره السعدني رحمه الله'}
              </div>
              <div className="text-[11px] text-slate-500">لتحفيظ القرآن الكريم</div>
            </div>
          </div>

          <div className="flex items-center gap-2.5 flex-wrap">
            <button
              type="button"
              onClick={() => {
                setAutoDownloadTour(false);
                setShowTourVideo(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-full bg-sky-600 px-3.5 py-2 text-xs font-bold text-white shadow-xs transition hover:bg-sky-700 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Film className="h-3.5 w-3.5" />
              فيديو شرح المنصة (AI)
            </button>
            <PWAInstallButton />
            {selectedRole !== 'team' && (selectedRole !== 'sheikh' || !bootstrap.sheikhExists) && (
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setMode(mode === 'login' ? 'register' : 'login');
                }}
                className="inline-flex items-center gap-1.5 rounded-full bg-white px-4 py-2 text-xs font-bold text-slate-700 shadow-[0_4px_16px_rgba(15,23,42,0.06)] transition hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Sparkles className="h-3.5 w-3.5 text-amber-500" />
                {mode === 'login' ? 'ما عنديش حساب' : 'عندي حساب بالفعل'}
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Centered Calm White Authentication Card */}
      <main className="flex flex-1 flex-col items-center justify-center px-4 pb-12 pt-2">
        <div className="w-full max-w-[440px] rounded-[28px] bg-white p-7 sm:p-8 shadow-[0_14px_48px_-12px_rgba(15,23,42,0.08)] border border-white">
          {/* Top Centered Soft Pastel Icon Badge */}
          <div className="flex flex-col items-center text-center">
            {selectedRole === 'sheikh' ? (
              <div className="mb-4 h-16 w-16 overflow-hidden rounded-full border-2 border-emerald-200 bg-emerald-50 shadow-xs">
                <img
                  src="/assets/aistudio/image_6d330e7c.png"
                  alt="الشيخ محمد عمارة السعدني"
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-cover object-top"
                />
              </div>
            ) : (
              <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-[#E1F4FD] text-[#0096D6]">
                {selectedRole === 'team' ? (
                  <ShieldCheck className="h-7 w-7" />
                ) : selectedRole === 'teacher' ? (
                  <GraduationCap className="h-7 w-7" />
                ) : (
                  <BookOpen className="h-7 w-7" />
                )}
              </div>
            )}

            <h1 className="text-2xl font-extrabold text-slate-900">
              {selectedRole === 'team' ? 'دخول فريق التطوير' : 'أهلاً بك!'}
            </h1>
            <p className="mt-1 text-xs leading-relaxed text-slate-500">
              {selectedRole === 'team'
                ? 'أدخل رمز الدخول المعتمد لفريق التطوير والدعم الفني'
                : bootstrap.academyName || 'إدارة مكتب الشيخ عماره السعدني رحمه الله'}
            </p>
          </div>

          {/* Saved Accounts on This Device — Prominent 1-Tap Direct Entry */}
          {deviceAccounts.length > 0 && (
            <div className="mt-5 rounded-2xl border border-emerald-200 bg-emerald-50/50 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-extrabold text-emerald-950">
                  الحسابات المسجلة على هذا الجهاز ({deviceAccounts.length})
                </span>
                <span className="text-[11px] font-semibold text-emerald-700">اضغط للدخول فوراً</span>
              </div>
              <div className="space-y-2 max-h-60 overflow-y-auto">
                {deviceAccounts.map((acc) => {
                  const isSwitching = switchingAccountId === acc.id;
                  const isRemoving = removingAccountId === acc.id;
                  const roleLabel =
                    acc.role === 'sheikh'
                      ? 'فضيلة الشيخ'
                      : acc.role === 'teacher'
                      ? 'معلم'
                      : acc.role === 'team'
                      ? 'فريق العمل'
                      : 'طالب';
                  const initial = acc.full_name?.trim().charAt(0) || 'ح';
                  return (
                    <div
                      key={`${acc.role}-${acc.id}`}
                      className="flex items-center gap-2 rounded-xl border border-emerald-100 bg-white p-2 transition hover:border-emerald-400"
                    >
                      <button
                        type="button"
                        disabled={switchingAccountId !== null}
                        onClick={async () => {
                          setError(null);
                          setSwitchingAccountId(acc.id);
                          try {
                            await onQuickSwitchDeviceAccount(acc.id);
                          } catch (err) {
                            setError(err instanceof Error ? err.message : 'تعذر الدخول إلى الحساب.');
                          } finally {
                            setSwitchingAccountId(null);
                          }
                        }}
                        className="flex flex-1 min-w-0 items-center justify-between gap-2.5 text-right cursor-pointer disabled:opacity-60"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          {acc.role === 'sheikh' ? (
                            <img
                              src="/assets/aistudio/image_6d330e7c.png"
                              alt={acc.full_name}
                              referrerPolicy="no-referrer"
                              className="h-9 w-9 shrink-0 rounded-full object-cover object-top border border-emerald-200"
                            />
                          ) : acc.role === 'team' ? (
                            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-violet-100 text-violet-700 border border-violet-200">
                              <ShieldCheck className="h-4 w-4" />
                            </div>
                          ) : (
                            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#E1F4FD] text-xs font-extrabold text-[#0086BA]">
                              {initial}
                            </div>
                          )}
                          <div className="min-w-0">
                            <div className="text-xs font-extrabold text-slate-900 truncate">
                              {acc.full_name}
                            </div>
                            <div className="text-[11px] text-slate-500 truncate">
                              <span>{roleLabel}</span>
                              <span aria-hidden="true"> · </span>
                              {acc.role === 'team' ? (
                                <span>{acc.group_name || 'لوحة الإدارة والدعم الفني'}</span>
                              ) : (
                                <span className="font-mono-num" dir="ltr">
                                  {acc.username || acc.phone || acc.student_code}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                        <span className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-2.5 py-1.5 text-[11px] font-bold text-white shrink-0 whitespace-nowrap">
                          {isSwitching ? (
                            <>
                              <Loader2 className="h-3 w-3 animate-spin" />
                              جاري الدخول...
                            </>
                          ) : (
                            'دخول'
                          )}
                        </span>
                      </button>
                      {onRemoveDeviceAccount && (
                        <button
                          type="button"
                          disabled={isRemoving}
                          onClick={async () => {
                            setRemovingAccountId(acc.id);
                            try {
                              await onRemoveDeviceAccount(acc.id);
                            } finally {
                              setRemovingAccountId(null);
                            }
                          }}
                          title="إزالة من القائمة السريعة"
                          aria-label={`إزالة ${acc.full_name}`}
                          className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer shrink-0"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Calm Account Type Switcher Pills (all 4 roles including Team) */}
          <div className="mt-6 grid grid-cols-4 gap-1.5 rounded-2xl bg-[#F3F6F9] p-1.5">
            {(
              [
                { id: 'student', label: 'طالب' },
                { id: 'teacher', label: 'معلم' },
                { id: 'sheikh', label: 'شيخ' },
                { id: 'team', label: 'فريق العمل' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => selectRoleTab(tab.id)}
                className={`rounded-xl py-2 px-1 text-[11px] sm:text-xs font-bold whitespace-nowrap transition-all cursor-pointer ${
                  selectedRole === tab.id
                    ? 'bg-white text-[#0096D6] shadow-xs'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {authNotice && !error && (
            <div className="mt-4 flex items-center justify-between gap-2 rounded-2xl bg-amber-50 px-4 py-3 text-xs font-semibold text-amber-800 border border-amber-100">
              <span>{authNotice}</span>
              {onClearAuthNotice && (
                <button
                  type="button"
                  onClick={onClearAuthNotice}
                  className="text-amber-700 hover:text-amber-950 font-bold cursor-pointer"
                >
                  ×
                </button>
              )}
            </div>
          )}

          {error && (
            <div className="mt-4 rounded-2xl bg-rose-50 px-4 py-3 text-center text-xs font-semibold text-rose-600">
              {error}
            </div>
          )}

          {/* STUDENT FORM */}
          {selectedRole === 'student' && (
            <>
              {studentCreated ? (
                <div className="mt-5 space-y-4 rounded-2xl bg-emerald-50/70 p-5 border border-emerald-100">
                  <div className="flex items-center gap-2 font-bold text-emerald-900 text-sm">
                    <UserCheck className="h-5 w-5 text-emerald-600" />
                    تم إنشاء وتفعيل حساب الطالب فوراً
                  </div>
                  <p className="text-xs text-emerald-800 leading-relaxed">
                    احتفظ باسم المستخدم التالي للدخول في أي وقت. حسابك مفعّل الآن.
                  </p>
                  <div className="space-y-2">
                    <div className="flex items-center justify-between rounded-xl bg-white p-3 border border-emerald-100">
                      <div>
                        <div className="text-[11px] text-slate-400">اسم المستخدم التلقائي</div>
                        <div className="font-mono-num text-sm font-bold text-slate-900" dir="ltr">
                          {studentCreated.username}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleCopy(studentCreated.username)}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-800 hover:bg-emerald-100 cursor-pointer"
                      >
                        {copiedText === studentCreated.username ? (
                          <>
                            <Check className="h-3.5 w-3.5" /> تم النسخ
                          </>
                        ) : (
                          <>
                            <Copy className="h-3.5 w-3.5" /> نسخ
                          </>
                        )}
                      </button>
                    </div>
                    <div className="rounded-xl bg-white p-3 border border-emerald-100">
                      <div className="text-[11px] text-slate-400">رقم الطالب</div>
                      <div className="font-mono-num text-sm font-bold text-slate-900" dir="ltr">
                        {studentCreated.studentCode}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      onAuthenticated(studentCreated.token, {
                        kind: 'user',
                        role: 'student',
                        label: studentCreated.user?.full_name || studentCreated.username,
                        user: studentCreated.user,
                      })
                    }
                    className="w-full rounded-xl bg-[#00A8E8] py-3 text-sm font-bold text-white shadow-xs transition hover:bg-[#0094CD] cursor-pointer"
                  >
                    الدخول إلى لوحة الطالب الآن
                  </button>
                </div>
              ) : (
                <form onSubmit={handleStudentSubmit} className="mt-5 space-y-4">
                  {mode === 'login' ? (
                    <>
                      <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1.5">
                          الاسم الكامل أو اسم المستخدم أو رقم الهاتف
                        </label>
                        <input
                          type="text"
                          required
                          dir="auto"
                          placeholder="مثال: محمد محمود السعدني أو std_123456"
                          value={stdLoginUsername}
                          onChange={(e) => setStdLoginUsername(e.target.value)}
                          className="w-full rounded-xl border border-slate-200/80 bg-[#F8FAFC] px-3.5 py-2.5 text-sm text-slate-800 placeholder:text-slate-400 focus:border-[#00A8E8] focus:bg-white focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1.5">كلمة المرور</label>
                        <div className="relative">
                          <input
                            type={showPassword ? 'text' : 'password'}
                            required
                            placeholder="اكتب الباسورد"
                            value={stdLoginPassword}
                            onChange={(e) => setStdLoginPassword(e.target.value)}
                            className="w-full rounded-xl border border-slate-200/80 bg-[#F8FAFC] px-3.5 py-2.5 pl-10 text-sm text-slate-800 placeholder:text-slate-400 focus:border-[#00A8E8] focus:bg-white focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => setShowPassword(!showPassword)}
                            className="absolute left-3 top-2.5 text-slate-400 hover:text-slate-600 cursor-pointer"
                            aria-label="إظهار كلمة المرور"
                          >
                            {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                          </button>
                        </div>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="rounded-xl bg-[#F0F9FF] px-3.5 py-2.5 text-[11px] text-sky-800 leading-relaxed">
                        يتم إنشاء اسم مستخدم تلقائياً وتفعيل حساب الطالب فوراً دون انتظار موافقة.
                      </div>
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div>
                          <label className="block text-xs font-bold text-slate-700 mb-1">الاسم الكامل</label>
                          <input
                            type="text"
                            required
                            value={stdFullName}
                            onChange={(e) => setStdFullName(e.target.value)}
                            className="w-full rounded-xl border border-slate-200/80 bg-[#F8FAFC] px-3 py-2 text-sm focus:border-[#00A8E8] focus:bg-white focus:outline-none"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-bold text-slate-700 mb-1">رقم الهاتف</label>
                          <input
                            type="tel"
                            required
                            dir="ltr"
                            value={stdPhone}
                            onChange={(e) => setStdPhone(e.target.value)}
                            className="w-full rounded-xl border border-slate-200/80 bg-[#F8FAFC] px-3 py-2 text-sm focus:border-[#00A8E8] focus:bg-white focus:outline-none"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-bold text-slate-700 mb-1">العمر</label>
                          <input
                            type="number"
                            min={4}
                            max={99}
                            required
                            value={stdAge}
                            onChange={(e) => setStdAge(e.target.value)}
                            className="w-full rounded-xl border border-slate-200/80 bg-[#F8FAFC] px-3 py-2 text-sm focus:border-[#00A8E8] focus:bg-white focus:outline-none"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-bold text-slate-700 mb-1">
                            هل أنت خاتم للقرآن الكريم؟
                          </label>
                          <select
                            value={stdIsKhatem ? 'khatem' : 'not_khatem'}
                            onChange={(e) => setStdIsKhatem(e.target.value === 'khatem')}
                            className="w-full rounded-xl border border-slate-200/80 bg-[#F8FAFC] px-3 py-2 text-sm focus:border-[#00A8E8] focus:bg-white focus:outline-none"
                          >
                            <option value="not_khatem">غير خاتم (حفظ جديد + ماضي)</option>
                            <option value="khatem">خاتم للقرآن الكريم (ماضي فقط)</option>
                          </select>
                        </div>
                      </div>
                      <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">الحلقة</label>
                        <select
                          value={stdGroupId}
                          onChange={(e) => setStdGroupId(e.target.value)}
                          className="w-full rounded-xl border border-slate-200/80 bg-[#F8FAFC] px-3 py-2 text-sm focus:border-[#00A8E8] focus:bg-white focus:outline-none"
                        >
                          <option value="">بدون تحديد حلقة حالياً</option>
                          {bootstrap.groups.map((g) => (
                            <option key={g.id} value={g.id}>
                              {g.name}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="rounded-2xl border border-emerald-200 bg-emerald-50/60 p-3.5 space-y-2.5">
                        <div className="text-[11px] font-extrabold text-emerald-950">
                          ربط رقم واتساب ولي الأمر (الأب أو الأم) لاستلام التقرير الأسبوعي من الشيخ
                        </div>
                        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                          <div>
                            <label className="block text-[11px] font-bold text-slate-700 mb-1">صلة القرابة</label>
                            <select
                              value={stdParentRelation}
                              onChange={(e) => setStdParentRelation(e.target.value as 'الأب' | 'الأم' | 'ولي الأمر')}
                              className="w-full rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs focus:border-[#00A8E8] focus:outline-none"
                            >
                              <option value="الأب">الأب</option>
                              <option value="الأم">الأم</option>
                              <option value="ولي الأمر">ولي الأمر</option>
                            </select>
                          </div>
                          <div className="sm:col-span-2">
                            <label className="block text-[11px] font-bold text-slate-700 mb-1">
                              رقم واتساب {stdParentRelation}
                            </label>
                            <input
                              type="tel"
                              required
                              dir="ltr"
                              placeholder="01012345678"
                              value={stdParentWhatsapp}
                              onChange={(e) => setStdParentWhatsapp(e.target.value)}
                              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-mono-num focus:border-[#00A8E8] focus:outline-none"
                            />
                          </div>
                        </div>
                      </div>
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div>
                          <label className="block text-xs font-bold text-slate-700 mb-1">كلمة المرور</label>
                          <input
                            type="password"
                            required
                            minLength={6}
                            value={stdPassword}
                            onChange={(e) => setStdPassword(e.target.value)}
                            className="w-full rounded-xl border border-slate-200/80 bg-[#F8FAFC] px-3 py-2 text-sm focus:border-[#00A8E8] focus:bg-white focus:outline-none"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-bold text-slate-700 mb-1">تأكيد كلمة المرور</label>
                          <input
                            type="password"
                            required
                            minLength={6}
                            value={stdConfirmPassword}
                            onChange={(e) => setStdConfirmPassword(e.target.value)}
                            className="w-full rounded-xl border border-slate-200/80 bg-[#F8FAFC] px-3 py-2 text-sm focus:border-[#00A8E8] focus:bg-white focus:outline-none"
                          />
                        </div>
                      </div>
                    </>
                  )}
                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full rounded-xl bg-[#00A8E8] py-3 text-sm font-bold text-white shadow-xs transition hover:bg-[#0094CD] disabled:opacity-50 cursor-pointer"
                  >
                    {loading ? 'جاري التنفيذ...' : mode === 'login' ? 'دخول' : 'تسجيل وتفعيل فوري'}
                  </button>
                </form>
              )}
            </>
          )}

          {/* TEACHER FORM */}
          {selectedRole === 'teacher' && (
            <>
              {teacherCreated ? (
                <div className="mt-5 space-y-4 rounded-2xl bg-amber-50/70 p-5 border border-amber-100">
                  <div className="font-bold text-amber-950 text-sm">تم إرسال طلب حساب المعلم</div>
                  <p className="text-xs text-amber-900 leading-relaxed">{teacherCreated.message}</p>
                  <div className="flex items-center justify-between rounded-xl bg-white p-3 border border-amber-100">
                    <div>
                      <div className="text-[11px] text-slate-400">اسم المستخدم التلقائي</div>
                      <div className="font-mono-num text-sm font-bold text-slate-900" dir="ltr">
                        {teacherCreated.username}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleCopy(teacherCreated.username)}
                      className="inline-flex items-center gap-1 rounded-lg bg-amber-50 px-3 py-1.5 text-xs font-bold text-amber-900 hover:bg-amber-100 cursor-pointer"
                    >
                      {copiedText === teacherCreated.username ? (
                        <>
                          <Check className="h-3.5 w-3.5" /> تم النسخ
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5" /> نسخ
                        </>
                      )}
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setTeacherCreated(null);
                      setMode('login');
                      setTchLoginUsername(teacherCreated.username);
                    }}
                    className="w-full rounded-xl bg-[#00A8E8] py-3 text-sm font-bold text-white hover:bg-[#0094CD] cursor-pointer"
                  >
                    الانتقال لصفحة دخول المعلم
                  </button>
                </div>
              ) : (
                <form onSubmit={handleTeacherSubmit} className="mt-5 space-y-4">
                  {mode === 'login' ? (
                    <>
                      <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1.5">
                          الاسم الكامل أو اسم المستخدم أو رقم الهاتف
                        </label>
                        <input
                          type="text"
                          required
                          dir="auto"
                          placeholder="الاسم الكامل أو tch_123456 أو رقم الهاتف"
                          value={tchLoginUsername}
                          onChange={(e) => setTchLoginUsername(e.target.value)}
                          className="w-full rounded-xl border border-slate-200/80 bg-[#F8FAFC] px-3.5 py-2.5 text-sm focus:border-[#00A8E8] focus:bg-white focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1.5">كلمة المرور</label>
                        <div className="relative">
                          <input
                            type={showPassword ? 'text' : 'password'}
                            required
                            placeholder="اكتب الباسورد"
                            value={tchLoginPassword}
                            onChange={(e) => setTchLoginPassword(e.target.value)}
                            className="w-full rounded-xl border border-slate-200/80 bg-[#F8FAFC] px-3.5 py-2.5 pl-10 text-sm focus:border-[#00A8E8] focus:bg-white focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => setShowPassword(!showPassword)}
                            className="absolute left-3 top-2.5 text-slate-400 hover:text-slate-600 cursor-pointer"
                          >
                            {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                          </button>
                        </div>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="rounded-xl bg-[#F8FAFC] px-3.5 py-2.5 text-[11px] text-slate-600">
                        يتم توليد اسم مستخدم تلقائياً، ويظل الحساب بانتظار موافقة الشيخ.
                      </div>
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div>
                          <label className="block text-xs font-bold text-slate-700 mb-1">الاسم الكامل</label>
                          <input
                            type="text"
                            required
                            value={tchFullName}
                            onChange={(e) => setTchFullName(e.target.value)}
                            className="w-full rounded-xl border border-slate-200/80 bg-[#F8FAFC] px-3 py-2 text-sm focus:border-[#00A8E8] focus:bg-white focus:outline-none"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-bold text-slate-700 mb-1">رقم الهاتف</label>
                          <input
                            type="tel"
                            required
                            dir="ltr"
                            value={tchPhone}
                            onChange={(e) => setTchPhone(e.target.value)}
                            className="w-full rounded-xl border border-slate-200/80 bg-[#F8FAFC] px-3 py-2 text-sm focus:border-[#00A8E8] focus:bg-white focus:outline-none"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-bold text-slate-700 mb-1">التخصص / الإجازة</label>
                          <input
                            type="text"
                            required
                            value={tchSpecialization}
                            onChange={(e) => setTchSpecialization(e.target.value)}
                            className="w-full rounded-xl border border-slate-200/80 bg-[#F8FAFC] px-3 py-2 text-sm focus:border-[#00A8E8] focus:bg-white focus:outline-none"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-bold text-slate-700 mb-1">سنوات الخبرة</label>
                          <input
                            type="number"
                            min={0}
                            max={60}
                            required
                            value={tchExperience}
                            onChange={(e) => setTchExperience(e.target.value)}
                            className="w-full rounded-xl border border-slate-200/80 bg-[#F8FAFC] px-3 py-2 text-sm focus:border-[#00A8E8] focus:bg-white focus:outline-none"
                          />
                        </div>
                      </div>
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div>
                          <label className="block text-xs font-bold text-slate-700 mb-1">كلمة المرور</label>
                          <input
                            type="password"
                            required
                            minLength={6}
                            value={tchPassword}
                            onChange={(e) => setTchPassword(e.target.value)}
                            className="w-full rounded-xl border border-slate-200/80 bg-[#F8FAFC] px-3 py-2 text-sm focus:border-[#00A8E8] focus:bg-white focus:outline-none"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-bold text-slate-700 mb-1">تأكيد كلمة المرور</label>
                          <input
                            type="password"
                            required
                            minLength={6}
                            value={tchConfirmPassword}
                            onChange={(e) => setTchConfirmPassword(e.target.value)}
                            className="w-full rounded-xl border border-slate-200/80 bg-[#F8FAFC] px-3 py-2 text-sm focus:border-[#00A8E8] focus:bg-white focus:outline-none"
                          />
                        </div>
                      </div>
                    </>
                  )}
                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full rounded-xl bg-[#00A8E8] py-3 text-sm font-bold text-white shadow-xs transition hover:bg-[#0094CD] disabled:opacity-50 cursor-pointer"
                  >
                    {loading ? 'جاري التنفيذ...' : mode === 'login' ? 'دخول' : 'إرسال طلب التسجيل'}
                  </button>
                </form>
              )}
            </>
          )}

          {/* SHEIKH FORM */}
          {selectedRole === 'sheikh' && (
            <form onSubmit={handleSheikhSubmit} className="mt-5 space-y-4">
              <div className="rounded-xl bg-[#FFFBEB] border border-amber-100 px-3.5 py-2.5 text-[11px] leading-relaxed text-amber-950">
                {!bootstrap.sheikhExists && mode === 'register'
                  ? 'لم يتم إنشاء حساب الشيخ المالك على المنصة بعد — سجّل الاسم الكامل ورقم الهاتف وكلمة المرور الآن للدخول مباشرة إلى لوحة الشيخ.'
                  : 'دخول فضيلة الشيخ المالك: أدخل رقم الهاتف أو الاسم الكامل وكلمة المرور.'}
              </div>

              {!bootstrap.sheikhExists && mode === 'register' ? (
                <>
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1.5">الاسم الكامل للشيخ</label>
                    <input
                      type="text"
                      required
                      placeholder="مثال: الشيخ محمد عمارة السعدني"
                      value={shFullName}
                      onChange={(e) => setShFullName(e.target.value)}
                      className="w-full rounded-xl border border-slate-200/80 bg-[#F8FAFC] px-3.5 py-2.5 text-sm focus:border-[#00A8E8] focus:bg-white focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1.5">رقم الهاتف</label>
                    <input
                      type="tel"
                      required
                      dir="ltr"
                      placeholder="01xxxxxxxxx"
                      value={shPhone}
                      onChange={(e) => setShPhone(e.target.value)}
                      className="w-full rounded-xl border border-slate-200/80 bg-[#F8FAFC] px-3.5 py-2.5 text-sm font-mono-num focus:border-[#00A8E8] focus:bg-white focus:outline-none"
                    />
                  </div>
                </>
              ) : (
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1.5">
                    رقم الهاتف أو الاسم الكامل للشيخ
                  </label>
                  <input
                    type="text"
                    required
                    dir="auto"
                    placeholder="مثال: 010xxxxxxxx أو اسم الشيخ"
                    value={shIdentifier}
                    onChange={(e) => setShIdentifier(e.target.value)}
                    className="w-full rounded-xl border border-slate-200/80 bg-[#F8FAFC] px-3.5 py-2.5 text-sm focus:border-[#00A8E8] focus:bg-white focus:outline-none"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">كلمة المرور</label>
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={6}
                    placeholder="اكتب الباسورد"
                    value={shPassword}
                    onChange={(e) => setShPassword(e.target.value)}
                    className="w-full rounded-xl border border-slate-200/80 bg-[#F8FAFC] px-3.5 py-2.5 pl-10 text-sm focus:border-[#00A8E8] focus:bg-white focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute left-3 top-2.5 text-slate-400 hover:text-slate-600 cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
              {!bootstrap.sheikhExists && mode === 'register' && (
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1.5">تأكيد كلمة المرور</label>
                  <input
                    type="password"
                    required
                    minLength={6}
                    value={shConfirmPassword}
                    onChange={(e) => setShConfirmPassword(e.target.value)}
                    className="w-full rounded-xl border border-slate-200/80 bg-[#F8FAFC] px-3.5 py-2.5 text-sm focus:border-[#00A8E8] focus:bg-white focus:outline-none"
                  />
                </div>
              )}
              <button
                type="submit"
                disabled={loading}
                className="w-full rounded-xl bg-[#00A8E8] py-3 text-sm font-bold text-white shadow-xs transition hover:bg-[#0094CD] disabled:opacity-50 cursor-pointer"
              >
                {loading
                  ? 'جاري التحقق...'
                  : !bootstrap.sheikhExists && mode === 'register'
                  ? 'إنشاء حساب الشيخ والدخول الآن'
                  : 'دخول الشيخ'}
              </button>
            </form>
          )}

          {/* TEAM ACCESS CODE FORM */}
          {selectedRole === 'team' && (
            <form onSubmit={handleTeamLogin} className="mt-5 space-y-4">
              <div className="rounded-xl border border-violet-100 bg-violet-50/60 px-3.5 py-2.5 text-[11px] leading-relaxed text-violet-950">
                {bootstrap.teamAccessEnabled
                  ? 'حساب فريق العمل يستخدم رمز الدخول المعتمد من إدارة المنصة، وسيُحفظ تلقائياً على هذا الجهاز مع حساب الطالب للتبديل بينهما بنقرة واحدة.'
                  : 'تم تعطيل دخول فريق العمل مؤقتاً من إعدادات الأمان لدى فضيلة الشيخ.'}
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">رمز دخول الفريق</label>
                <div className="relative">
                  <KeyRound className="absolute right-3.5 top-3 h-4 w-4 text-slate-400" />
                  <input
                    type="password"
                    required
                    dir="ltr"
                    placeholder="••••••••••••••••"
                    value={teamAccessCode}
                    onChange={(e) => setTeamAccessCode(e.target.value)}
                    className="w-full rounded-xl border border-slate-200/80 bg-[#F8FAFC] pr-10 pl-3.5 py-2.5 text-sm font-mono-num focus:border-[#00A8E8] focus:bg-white focus:outline-none"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={loading || !bootstrap.teamAccessEnabled}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#00A8E8] py-3 text-sm font-bold text-white shadow-xs transition hover:bg-[#0094CD] disabled:opacity-50 cursor-pointer"
              >
                <Lock className="h-4 w-4" />
                {loading ? 'جاري التحقق...' : 'دخول فريق العمل وحفظه على الجهاز'}
              </button>
            </form>
          )}

          {/* Bottom Calm Toggle & Discreet Team Link */}
          {selectedRole !== 'team' && (
            <div className="mt-6 space-y-2.5 text-center">
              {(selectedRole !== 'sheikh' || !bootstrap.sheikhExists) && (
                <div className="text-xs text-slate-500">
                  {mode === 'login' ? 'مش عندك حساب؟ ' : 'عندك حساب بالفعل؟ '}
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setMode(mode === 'login' ? 'register' : 'login');
                    }}
                    className="font-bold text-[#0096D6] hover:underline cursor-pointer"
                  >
                    {mode === 'login' ? 'إنشاء حساب جديد' : 'تسجيل الدخول'}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="mt-5 flex w-full max-w-[440px] flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-2xl border border-sky-200 bg-white/95 px-4 py-3.5 text-right shadow-sm">
          <div className="flex items-center gap-3 min-w-0">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-sky-600 text-white">
              <Film className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <div className="text-xs sm:text-sm font-extrabold text-slate-900">
                فيديو شرح المنصة بالكامل بالذكاء الاصطناعي
              </div>
              <div className="text-[11px] text-slate-500 truncate">
                مشاهدة تفاعلية بالصوت العربي أو تنزيله مباشرة على جهازك
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0 justify-end">
            <button
              type="button"
              onClick={() => {
                setAutoDownloadTour(false);
                setShowTourVideo(true);
              }}
              className="rounded-xl bg-sky-100 px-3 py-2 text-xs font-bold text-sky-800 hover:bg-sky-200 whitespace-nowrap cursor-pointer"
            >
              تشغيل
            </button>
            <button
              type="button"
              onClick={() => {
                setAutoDownloadTour(true);
                setShowTourVideo(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-bold text-white hover:bg-emerald-700 whitespace-nowrap cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" />
              تحميل على الكمبيوتر
            </button>
          </div>
        </div>
        {/* Platform Features Bento Section */}
        <section
          aria-labelledby="platform-features-heading"
          className="mt-10 w-full max-w-5xl border-t border-slate-200/70 pt-8"
        >
          <div className="mb-6 flex flex-col gap-1.5 text-center sm:text-right">
            <h2
              id="platform-features-heading"
              className="text-xl sm:text-2xl font-extrabold text-slate-900"
              style={{ textWrap: 'balance' }}
            >
              مميزات {bootstrap.academyName || 'إدارة مكتب الشيخ عماره السعدني رحمه الله'}
            </h2>
            <p className="text-xs sm:text-sm text-slate-600 max-w-2xl">
              نظام متكامل يجمع بين متابعة الحفظ اليومي، تقارير أولياء الأمور عبر الواتساب، التحفيز بالنقاط، والمساعد الذكي.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
            {/* Block 01 */}
            <div className="md:col-span-7 rounded-2xl border border-slate-200/80 bg-white p-6 flex flex-col justify-between gap-4">
              <div className="flex items-start justify-between gap-4">
                <div className="space-y-1.5">
                  <div className="text-xs font-bold text-[#0086BA] font-mono-num">01. الحلقات والماضي واللوح</div>
                  <h3 className="text-base sm:text-lg font-extrabold text-slate-900">
                    متابعة التسميع اليومي للخاتم وغير الخاتم
                  </h3>
                </div>
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#E1F4FD] text-[#0096D6]">
                  <BookOpen className="h-5 w-5" />
                </div>
              </div>
              <p className="text-xs sm:text-sm leading-relaxed text-slate-600">
                تحديد يومي للماضي واللوح الجديد لكل طالب مع مراعاة مسار الخاتم (ماضي فقط) وغير الخاتم (حفظ جديد وماضي)، ورصد الدرجات وإعادة التسميع تلقائياً لليوم التالي مع تسجيل ورد الغد مباشرة.
              </p>
              <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold text-slate-500 border-t border-slate-100 pt-3">
                <span>فصل الخاتم عن غير الخاتم</span>
                <span aria-hidden="true">·</span>
                <span>ترحيل تلقائي لحالات الإعادة</span>
                <span aria-hidden="true">·</span>
                <span>تنظيم الحلقات والمواعيد</span>
              </div>
            </div>

            {/* Block 02 */}
            <div className="md:col-span-5 rounded-2xl border border-emerald-200/80 bg-emerald-50/40 p-6 flex flex-col justify-between gap-4">
              <div className="flex items-start justify-between gap-4">
                <div className="space-y-1.5">
                  <div className="text-xs font-bold text-emerald-700 font-mono-num">02. ربط الواتساب التلقائي</div>
                  <h3 className="text-base sm:text-lg font-extrabold text-slate-900">
                    تنبيهات الغياب وتقارير أولياء الأمور
                  </h3>
                </div>
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-100 text-emerald-700">
                  <MessageCircle className="h-5 w-5" />
                </div>
              </div>
              <p className="text-xs sm:text-sm leading-relaxed text-slate-700">
                ربط واتساب فضيلة الشيخ لإرسال قائمة الغائبين يومياً الساعة 8:30 صباحاً على جروب الشيخ، وإرسال تقرير أسبوعي مفصل من رقم الشيخ إلى رقم واتساب الأب أو الأم.
              </p>
              <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold text-emerald-900/80 border-t border-emerald-200/60 pt-3">
                <span>تقرير 8:30 صباحاً بتوقيت القاهرة</span>
                <span aria-hidden="true">·</span>
                <span>تقرير أسبوعي لولي الأمر</span>
              </div>
            </div>

            {/* Block 03 */}
            <div className="md:col-span-4 rounded-2xl border border-slate-200/80 bg-white p-5 flex flex-col justify-between gap-3">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="text-xs font-bold text-amber-700 font-mono-num">03. النقاط والمكافآت</div>
                  <h3 className="mt-1 text-base font-extrabold text-slate-900">دفتر نقاط شفاف وجوائز</h3>
                </div>
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-600">
                  <Award className="h-5 w-5" />
                </div>
              </div>
              <p className="text-xs leading-relaxed text-slate-600">
                احتساب دقيق لنقاط الحفظ والمكافآت مقابل خصومات الغياب والتكرار، مع كتالوج جوائز يتيح للطالب طلب المكافأة برصيده.
              </p>
            </div>

            {/* Block 04 */}
            <div className="md:col-span-4 rounded-2xl border border-slate-200/80 bg-white p-5 flex flex-col justify-between gap-3">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="text-xs font-bold text-[#0086BA] font-mono-num">04. المساعد الذكي</div>
                  <h3 className="mt-1 text-base font-extrabold text-slate-900">مساعد صوتي وكتابي بالعربية</h3>
                </div>
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#E1F4FD] text-[#0096D6]">
                  <Sparkles className="h-5 w-5" />
                </div>
              </div>
              <p className="text-xs leading-relaxed text-slate-600">
                محادثة صوتية وكتابية تساعد الطالب على مراجعة الحفظ وأحكام التجويد، وتعين الإدارة على متابعة شؤون الحلقات.
              </p>
            </div>

            {/* Block 05 */}
            <div className="md:col-span-4 rounded-2xl border border-slate-200/80 bg-white p-5 flex flex-col justify-between gap-3">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="text-xs font-bold text-violet-700 font-mono-num">05. تعدد الحسابات</div>
                  <h3 className="mt-1 text-base font-extrabold text-slate-900">التبديل السريع على نفس الجهاز</h3>
                </div>
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-violet-50 text-violet-700">
                  <ArrowLeftRight className="h-5 w-5" />
                </div>
              </div>
              <p className="text-xs leading-relaxed text-slate-600">
                إمكانية إضافة أكثر من حساب (طالب، معلم، شيخ، فريق العمل) على نفس الجهاز والتبديل بينها فوراً مع بقاء جميع الحسابات محفوظة.
              </p>
            </div>

            {/* Block 06 */}
            <div className="md:col-span-12 rounded-2xl border border-slate-200/80 bg-white p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-5">
              <div className="flex items-start gap-3.5 max-w-2xl">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-600">
                  <Trophy className="h-5 w-5" />
                </div>
                <div className="space-y-1">
                  <div className="text-xs font-bold text-slate-500 font-mono-num">
                    06. التنافس والتواصل المباشر والدعم الداخلي
                  </div>
                  <h3 className="text-base font-extrabold text-slate-900">
                    لوحة شرف للطلاب، جروب تفاعلي للمنصة، ودعم فني مباشر
                  </h3>
                  <p className="text-xs sm:text-sm leading-relaxed text-slate-600">
                    متابعة ترتيب الطلاب في لوحة الشرف لتحفيز الهمم، والتواصل عبر جروب المنصة ونظام تذاكر الدعم الفني الداخلي، مع إمكانية تثبيت المنصة كتطبيق على الهاتف والحاسوب.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    selectRoleTab('student');
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                  className="rounded-xl bg-[#00A8E8] px-4 py-2 text-xs font-bold text-white hover:bg-[#0094CD] whitespace-nowrap shrink-0 cursor-pointer"
                >
                  بوابة الطالب
                </button>
                <button
                  type="button"
                  onClick={() => {
                    selectRoleTab('teacher');
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                  className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  بوابة المعلم
                </button>
                <button
                  type="button"
                  onClick={() => {
                    selectRoleTab('sheikh');
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                  className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  بوابة الشيخ
                </button>
              </div>
            </div>
          </div>
        </section>
      </main>
      <PlatformTourVideoModal
        open={showTourVideo}
        initialFocusRole="all"
        autoDownload={autoDownloadTour}
        onClose={() => {
          setShowTourVideo(false);
          setAutoDownloadTour(false);
        }}
      />
    </div>
  );
};
