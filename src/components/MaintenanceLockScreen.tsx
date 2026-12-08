import React, { useState } from 'react';
import { KeyRound, Lock, LogOut, RefreshCw, ShieldAlert, Wrench } from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { AuthSession } from '../types';

interface MaintenanceLockScreenProps {
  academyName: string;
  hasUserSession: boolean;
  onRefreshStatus: () => void;
  onLogout?: () => void;
  onTeamAuthenticated: (token: string, session: AuthSession) => void;
}

export const MaintenanceLockScreen: React.FC<MaintenanceLockScreenProps> = ({
  academyName,
  hasUserSession,
  onRefreshStatus,
  onLogout,
  onTeamAuthenticated,
}) => {
  const [showTeamUnlock, setShowTeamUnlock] = useState(false);
  const [teamCode, setTeamCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleCheck = async () => {
    setChecking(true);
    try {
      await onRefreshStatus();
    } finally {
      setChecking(false);
    }
  };

  const handleTeamLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await apiRequest<{
        token: string;
        role: 'team';
        label: string;
      }>('/api/auth/team/login', {
        method: 'POST',
        body: JSON.stringify({ accessCode: teamCode }),
      });

      onTeamAuthenticated(res.token, {
        kind: 'team',
        role: 'team',
        label: res.label,
        user: null,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'رمز دخول فريق العمل غير صحيح.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen calm-ambient-bg flex items-center justify-center px-4 py-10" dir="rtl">
      <div className="w-full max-w-lg rounded-3xl border border-amber-200/80 bg-white/95 p-7 sm:p-9 shadow-[0_24px_60px_-15px_rgba(15,23,42,0.12)] text-center space-y-5">
        <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-amber-50 text-amber-600 border border-amber-200">
          <Wrench className="h-8 w-8" />
        </div>

        <div className="space-y-2">
          <div className="inline-flex items-center gap-1.5 rounded-full bg-rose-50 px-3 py-1 text-xs font-bold text-rose-700">
            <Lock className="h-3.5 w-3.5" />
            المنصة مغلقة مؤقتاً للتحديثات
          </div>
          <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900">{academyName}</h1>
          <p className="text-sm leading-7 text-slate-600">
            يقوم فريق العمل حالياً بإجراء تحديثات وتحسينات على المنصة. تم إغلاق الدخول مؤقتاً للحفاظ على سلامة البيانات، وسيتم إعادة فتح المنصة فور الانتهاء.
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
          <button
            type="button"
            onClick={handleCheck}
            disabled={checking}
            className="inline-flex items-center gap-2 rounded-xl bg-[#00A8E8] px-5 py-2.5 text-xs sm:text-sm font-bold text-white shadow-xs hover:bg-[#0094CD] disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`h-4 w-4 ${checking ? 'animate-spin' : ''}`} />
            {checking ? 'جاري التحقق...' : 'تحديث حالة المنصة'}
          </button>

          {hasUserSession && onLogout && (
            <button
              type="button"
              onClick={onLogout}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs sm:text-sm font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              <LogOut className="h-4 w-4 text-rose-500" />
              تسجيل الخروج
            </button>
          )}
        </div>

        <div className="border-t border-slate-100 pt-4">
          {!showTeamUnlock ? (
            <button
              type="button"
              onClick={() => setShowTeamUnlock(true)}
              className="text-xs font-semibold text-slate-400 hover:text-slate-700 underline underline-offset-4 cursor-pointer"
            >
              دخول فريق العمل لإلغاء القفل
            </button>
          ) : (
            <form onSubmit={handleTeamLogin} className="mt-2 space-y-3 text-right">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-700">
                  <ShieldAlert className="h-4 w-4 text-sky-600" />
                  بوابة فريق العمل (مسموح أثناء التحديثات)
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setShowTeamUnlock(false);
                    setError(null);
                  }}
                  className="text-[11px] font-semibold text-slate-400 hover:text-slate-600 cursor-pointer"
                >
                  إخفاء
                </button>
              </div>
              {error && (
                <div className="rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">{error}</div>
              )}
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <KeyRound className="absolute right-3 top-2.5 h-4 w-4 text-slate-400" />
                  <input
                    type="password"
                    required
                    dir="ltr"
                    placeholder="أدخل رمز دخول فريق العمل"
                    value={teamCode}
                    onChange={(e) => setTeamCode(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 bg-[#F8FAFC] pr-9 pl-3 py-2 text-sm font-mono-num focus:border-[#00A8E8] focus:bg-white focus:outline-none"
                  />
                </div>
                <button
                  type="submit"
                  disabled={loading}
                  className="rounded-xl bg-slate-900 px-4 py-2 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                >
                  {loading ? 'دخول...' : 'دخول الفريق'}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
