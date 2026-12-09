import { useCallback, useEffect, useState } from 'react';
import {
  ApiError,
  apiRequest,
  loadStoredDeviceCredentials,
  saveStoredDeviceCredentials,
  setImpersonationId,
  setMaintenanceHandler,
  setMemoryToken,
  setUnauthorizedHandler,
} from './lib/api';
import type { AuthSession, AuthUser, BootstrapData, DeviceAccount } from './types';
import { useRealtime } from './hooks/useRealtime';
import { AuthPortal } from './components/AuthPortal';
import { StudentDashboard } from './components/StudentDashboard';
import { AdminDashboard } from './components/AdminDashboard';
import { OfflineBanner } from './components/PWAInstallButton';
import { MaintenanceLockScreen } from './components/MaintenanceLockScreen';

export default function App() {
  const [bootstrap, setBootstrap] = useState<BootstrapData | null>(null);
  const [bootstrapError, setBootstrapError] = useState<string | null>(null);
  const [session, setSession] = useState<AuthSession | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [tokenVersion, setTokenVersion] = useState(0);
  const [realtimeTick, setRealtimeTick] = useState(0);
  const [deviceCreds, setDeviceCreds] = useState<{ deviceProfileId: string; deviceSecret: string } | null>(null);
  const [deviceAccounts, setDeviceAccounts] = useState<DeviceAccount[]>([]);

  const loadBootstrap = useCallback(async () => {
    setBootstrapError(null);
    try {
      const data = await apiRequest<BootstrapData>('/api/public/bootstrap');
      setBootstrap(data);
    } catch (err) {
      setBootstrapError(
        err instanceof Error
          ? err.message
          : 'تعذر الاتصال بخادم المنصة. تأكد من تشغيل الخادم الخلفي وقاعدة البيانات.'
      );
    }
  }, []);

  const initDeviceProfile = useCallback(async () => {
    const stored = loadStoredDeviceCredentials();
    const isStandalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;
    const platform = isStandalone ? 'pwa' : /mobile|android|iphone|ipad/i.test(navigator.userAgent) ? 'mobile' : 'desktop';

    const res = await apiRequest<{
      deviceProfileId: string;
      deviceSecret: string;
      accounts: DeviceAccount[];
    }>('/api/student-devices/init', {
      method: 'POST',
      body: JSON.stringify({
        deviceProfileId: stored?.deviceProfileId,
        deviceSecret: stored?.deviceSecret,
        deviceLabel: platform === 'pwa' ? 'تطبيق PWA' : platform === 'mobile' ? 'هاتف محمول' : 'حاسوب مكتبي',
        platform,
      }),
    });

    const creds = { deviceProfileId: res.deviceProfileId, deviceSecret: res.deviceSecret };
    saveStoredDeviceCredentials(creds);
    setDeviceCreds(creds);
    setDeviceAccounts(res.accounts || []);
    return creds;
  }, []);

  const [sessionRestored, setSessionRestored] = useState(false);

  const restoreSession = useCallback(async () => {
    try {
      const me = await apiRequest<AuthSession & { token?: string | null }>('/api/auth/me');
      if (me.token) {
        setMemoryToken(me.token);
      }
      setSession({
        kind: me.kind,
        role: me.role,
        label: me.label,
        user: me.user,
        impersonation: me.impersonation ?? null,
      });
      if (me.impersonation?.sessionId) {
        setImpersonationId(me.impersonation.sessionId);
      }
      setTokenVersion((v) => v + 1);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setMemoryToken(null);
        setImpersonationId(null);
        setSession(null);
      } else if (err instanceof ApiError && err.code === 'EPHEMERAL_STORAGE') {
        setMemoryToken(null);
        setImpersonationId(null);
        setSession(null);
        setAuthNotice(err.message);
      }
    } finally {
      setSessionRestored(true);
    }
  }, []);

  useEffect(() => {
    setUnauthorizedHandler((msg) => {
      setSession(null);
      setImpersonationId(null);
      setTokenVersion((v) => v + 1);
      setAuthNotice(msg || 'انتهت صلاحية الجلسة، يرجى إعادة تسجيل الدخول.');
    });
    setMaintenanceHandler(() => {
      loadBootstrap();
    });
    return () => {
      setUnauthorizedHandler(null);
      setMaintenanceHandler(null);
    };
  }, [loadBootstrap]);

  useEffect(() => {
    loadBootstrap();
    initDeviceProfile().catch(() => undefined);
    restoreSession();
  }, [loadBootstrap, initDeviceProfile, restoreSession]);

  useEffect(() => {
    if (!bootstrap?.maintenanceMode || session?.role === 'team') return;
    const timer = window.setInterval(() => {
      loadBootstrap();
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [bootstrap?.maintenanceMode, session?.role, loadBootstrap]);

  useRealtime(
    session ? (session.kind === 'team' ? 'team' : 'user') : null,
    tokenVersion,
    (evt) => {
      if (evt.type === 'platform:maintenance') {
        const payload = evt.payload as { maintenanceMode?: boolean } | undefined;
        if (typeof payload?.maintenanceMode === 'boolean') {
          setBootstrap((prev) => (prev ? { ...prev, maintenanceMode: payload.maintenanceMode! } : prev));
        }
        loadBootstrap();
        return;
      }
      if (evt.type === 'support:poll') {
        loadBootstrap();
        setRealtimeTick((t) => t + 1);
        return;
      }
      if (
        evt.type.startsWith('support:') ||
        evt.type.startsWith('community:') ||
        evt.type === 'notification:new' ||
        evt.type === 'platform:data_changed'
      ) {
        setRealtimeTick((t) => t + 1);
      }
    }
  );

  const linkCurrentUserToDevice = useCallback(
    async (creds: { deviceProfileId: string; deviceSecret: string }) => {
      try {
        const res = await apiRequest<{ ok: boolean; accounts: DeviceAccount[] }>('/api/device-accounts/link-current', {
          method: 'POST',
          body: JSON.stringify({
            deviceProfileId: creds.deviceProfileId,
            deviceSecret: creds.deviceSecret,
          }),
        });
        if (res.accounts) {
          setDeviceAccounts(res.accounts);
        }
      } catch {
        // Ignore background device linking failure
      }
    },
    []
  );

  useEffect(() => {
    if (!sessionRestored || !deviceCreds) return;
    if (!session || session.impersonation) return;
    if (session.kind === 'user' && !session.user?.id) return;
    void linkCurrentUserToDevice(deviceCreds);
  }, [sessionRestored, deviceCreds, session?.kind, session?.user?.id, session?.impersonation, linkCurrentUserToDevice]);

  const handleAuthenticated = async (token: string, nextSession: AuthSession) => {
    setAuthNotice(null);
    setMemoryToken(token);
    setImpersonationId(null);
    setSession(nextSession);
    setTokenVersion((v) => v + 1);
    const creds = await initDeviceProfile();
    await linkCurrentUserToDevice(creds);
  };

  const handleUpdateSessionUser = (updatedUser: AuthUser) => {
    setSession((prev) =>
      prev
        ? {
            ...prev,
            label: updatedUser.full_name,
            user: updatedUser,
          }
        : prev
    );
  };

  const handleSwitchDeviceAccount = async (targetStudentId: number) => {
    const creds = deviceCreds || (await initDeviceProfile());
    const targetAccount = deviceAccounts.find((a) => a.id === targetStudentId);
    const isTeamTarget = targetStudentId === -1 || targetAccount?.role === 'team';
    const res = await apiRequest<{
      token: string;
      role?: AuthSession['role'];
      label?: string;
      user: AuthSession['user'];
      accounts: DeviceAccount[];
    }>('/api/student-devices/switch', {
      method: 'POST',
      body: JSON.stringify({
        deviceProfileId: creds.deviceProfileId,
        deviceSecret: creds.deviceSecret,
        targetStudentId,
        ...(isTeamTarget ? { targetRole: 'team' } : {}),
      }),
    });
    setMemoryToken(res.token);
    setImpersonationId(null);
    setDeviceAccounts(res.accounts);
    if (res.role === 'team' || !res.user) {
      setSession({
        kind: 'team',
        role: 'team',
        label: res.label || 'فريق التطوير والدعم الفني',
        user: null,
      });
    } else {
      setSession({
        kind: 'user',
        role: res.user.role,
        label: res.user.full_name,
        user: res.user,
      });
    }
    setTokenVersion((v) => v + 1);
  };

  const handleAddDeviceAccount = async (
    username: string,
    password: string,
    role?: 'student' | 'teacher' | 'sheikh' | 'team'
  ) => {
    const creds = deviceCreds || (await initDeviceProfile());
    const callAdd = (activeCreds: { deviceProfileId: string; deviceSecret: string }) =>
      apiRequest<{
        token: string;
        role?: AuthSession['role'];
        label?: string;
        user: AuthSession['user'];
        accounts: DeviceAccount[];
      }>('/api/student-devices/add-account', {
        method: 'POST',
        body: JSON.stringify({
          deviceProfileId: activeCreds.deviceProfileId,
          deviceSecret: activeCreds.deviceSecret,
          username,
          password,
          ...(role === 'team' ? { accessCode: password } : {}),
          ...(role ? { role } : {}),
        }),
      });

    let res: {
      token: string;
      role?: AuthSession['role'];
      label?: string;
      user: AuthSession['user'];
      accounts: DeviceAccount[];
    };
    try {
      res = await callAdd(creds);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401 && err.message.includes('تعريف الجهاز')) {
        saveStoredDeviceCredentials({ deviceProfileId: '', deviceSecret: '' });
        const freshCreds = await initDeviceProfile();
        res = await callAdd(freshCreds);
      } else {
        throw err;
      }
    }
    setMemoryToken(res.token);
    setImpersonationId(null);
    setDeviceAccounts(res.accounts);
    if (res.role === 'team' || !res.user) {
      setSession({
        kind: 'team',
        role: 'team',
        label: res.label || 'فريق التطوير والدعم الفني',
        user: null,
      });
    } else {
      setSession({
        kind: 'user',
        role: res.user.role,
        label: res.user.full_name,
        user: res.user,
      });
    }
    setTokenVersion((v) => v + 1);
  };

  const handleRemoveDeviceAccount = async (studentId: number) => {
    if (!deviceCreds) return;
    const isTeamTarget = studentId === -1;
    const res = await apiRequest<{ accounts: DeviceAccount[] }>('/api/student-devices/remove-account', {
      method: 'POST',
      body: JSON.stringify({
        deviceProfileId: deviceCreds.deviceProfileId,
        deviceSecret: deviceCreds.deviceSecret,
        studentId,
        ...(isTeamTarget ? { role: 'team' } : {}),
      }),
    });
    setDeviceAccounts(res.accounts);
    if ((isTeamTarget && session?.kind === 'team') || (!isTeamTarget && session?.user?.id === studentId)) {
      await handleLogout();
    }
  };

  const handleStartImpersonation = async (studentId: number, reason: string) => {
    const res = await apiRequest<{
      impersonationSessionId: number;
      studentId: number;
      studentName: string;
    }>('/api/team/impersonate/start', {
      method: 'POST',
      body: JSON.stringify({ studentId, reason }),
    });
    setImpersonationId(res.impersonationSessionId);
    setSession((prev) =>
      prev
        ? {
            ...prev,
            impersonation: {
              sessionId: res.impersonationSessionId,
              studentId: res.studentId,
              studentName: res.studentName,
            },
          }
        : prev
    );
  };

  const handleEndImpersonation = async () => {
    if (session?.impersonation) {
      await apiRequest('/api/team/impersonate/end', {
        method: 'POST',
        body: JSON.stringify({ impersonationSessionId: session.impersonation.sessionId }),
      }).catch(() => undefined);
    }
    setImpersonationId(null);
    setSession((prev) => (prev ? { ...prev, impersonation: null } : prev));
  };

  const handleLogout = async () => {
    await apiRequest('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
    setMemoryToken(null);
    setImpersonationId(null);
    setSession(null);
    setTokenVersion((v) => v + 1);
    void initDeviceProfile().catch(() => undefined);
  };

  const handleExitToAccountPortal = async () => {
    await handleLogout();
    setAuthNotice('اختر نوع الحساب الذي تريد إضافته أو تسجيل الدخول إليه (طالب، معلم، شيخ، أو فريق العمل).');
  };

  if (!bootstrap || !sessionRestored) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F7F8F6] px-4 text-sm text-slate-600" dir="rtl">
        {bootstrapError ? (
          <div className="max-w-md w-full rounded-2xl border border-rose-200 bg-white p-6 text-center shadow-sm space-y-3">
            <p className="font-bold text-rose-700">تعذر تحميل بيانات المنصة</p>
            <p className="text-xs leading-6 text-slate-600">{bootstrapError}</p>
            <button
              type="button"
              onClick={() => {
                loadBootstrap();
                initDeviceProfile().catch(() => undefined);
              }}
              className="rounded-xl bg-emerald-700 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-800 cursor-pointer"
            >
              إعادة المحاولة
            </button>
          </div>
        ) : (
          <span>جاري تهيئة إدارة مكتب الشيخ عماره السعدني رحمه الله...</span>
        )}
      </div>
    );
  }

  const isLockedForCurrentUser = Boolean(bootstrap.maintenanceMode) && session?.role !== 'team';

  return (
    <>
      {isLockedForCurrentUser ? (
        <MaintenanceLockScreen
          academyName={bootstrap.academyName}
          hasUserSession={Boolean(session)}
          onRefreshStatus={loadBootstrap}
          onLogout={session ? handleLogout : undefined}
          onTeamAuthenticated={handleAuthenticated}
        />
      ) : !session ? (
        <AuthPortal
          bootstrap={bootstrap}
          deviceAccounts={deviceAccounts}
          deviceCreds={deviceCreds}
          authNotice={authNotice}
          onClearAuthNotice={() => setAuthNotice(null)}
          onAuthenticated={handleAuthenticated}
          onQuickSwitchDeviceAccount={handleSwitchDeviceAccount}
          onRefreshDeviceAccounts={initDeviceProfile}
          onRemoveDeviceAccount={handleRemoveDeviceAccount}
          onRefreshBootstrap={loadBootstrap}
        />
      ) : session.role === 'student' || session.impersonation ? (
        <StudentDashboard
          session={session}
          deviceAccounts={deviceAccounts}
          deviceCreds={deviceCreds}
          groups={bootstrap.groups}
          realtimeTick={realtimeTick}
          onSwitchAccount={handleSwitchDeviceAccount}
          onAddDeviceAccount={handleAddDeviceAccount}
          onRemoveDeviceAccount={handleRemoveDeviceAccount}
          onUpdateUser={handleUpdateSessionUser}
          onEndImpersonation={session.impersonation ? handleEndImpersonation : undefined}
          onExitToAccountPortal={handleExitToAccountPortal}
          onLogout={handleLogout}
        />
      ) : (
        <AdminDashboard
          session={session}
          deviceAccounts={deviceAccounts}
          realtimeTick={realtimeTick}
          persistentDbConfigured={bootstrap.persistentDbConfigured}
          onRefreshBootstrap={loadBootstrap}
          onUpdateUser={handleUpdateSessionUser}
          onSwitchAccount={handleSwitchDeviceAccount}
          onAddDeviceAccount={handleAddDeviceAccount}
          onRemoveDeviceAccount={handleRemoveDeviceAccount}
          onStartImpersonation={handleStartImpersonation}
          onExitToAccountPortal={handleExitToAccountPortal}
          onLogout={handleLogout}
        />
      )}
      <OfflineBanner />
    </>
  );
}
