import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Award, Crown, Medal, RefreshCw, Search, Trophy, Users } from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { LeaderboardEntry, LeaderboardPayload } from '../types';

interface LeaderboardPanelProps {
  realtimeTick?: number;
  onSelectStudent?: (studentId: number) => void;
}

export const LeaderboardPanel: React.FC<LeaderboardPanelProps> = ({
  realtimeTick = 0,
  onSelectStudent,
}) => {
  const [payload, setPayload] = useState<LeaderboardPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [groupFilter, setGroupFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active'>('all');
  const [khatemFilter, setKhatemFilter] = useState<'all' | 'khatem' | 'non_khatem'>('all');

  const loadLeaderboard = useCallback(async (isManual = false) => {
    if (isManual) setRefreshing(true);
    setError(null);
    try {
      const data = await apiRequest<LeaderboardPayload>('/api/leaderboard');
      setPayload(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل لوحة الشرف وترتيب الطلاب.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadLeaderboard(false);
  }, [loadLeaderboard, realtimeTick]);

  const filteredEntries = useMemo(() => {
    const entries = payload?.entries || [];
    const q = searchQuery.trim().toLowerCase();

    return entries.filter((item) => {
      if (statusFilter === 'active' && item.status !== 'active') {
        return false;
      }
      if (groupFilter === 'none' && item.group_id !== null) {
        return false;
      }
      if (groupFilter !== 'all' && groupFilter !== 'none' && String(item.group_id || '') !== groupFilter) {
        return false;
      }
      if (khatemFilter === 'khatem' && !item.is_khatem) {
        return false;
      }
      if (khatemFilter === 'non_khatem' && Boolean(item.is_khatem)) {
        return false;
      }
      if (q) {
        const matchName = item.full_name.toLowerCase().includes(q);
        const matchCode = item.student_code.toLowerCase().includes(q);
        const matchGroup = (item.group_name || '').toLowerCase().includes(q);
        if (!matchName && !matchCode && !matchGroup) return false;
      }
      return true;
    });
  }, [payload?.entries, searchQuery, groupFilter, statusFilter, khatemFilter]);

  const hasActiveFilters =
    searchQuery.trim().length > 0 ||
    groupFilter !== 'all' ||
    statusFilter !== 'all' ||
    khatemFilter !== 'all';

  const resetFilters = () => {
    setSearchQuery('');
    setGroupFilter('all');
    setStatusFilter('all');
    setKhatemFilter('all');
  };

  // Top 3 from overall platform ranking (when no restrictive search hides them, or top 3 of active view)
  const topThree: LeaderboardEntry[] = useMemo(() => {
    return (payload?.entries || []).slice(0, 3);
  }, [payload?.entries]);

  const currentStudent = useMemo(() => {
    if (!payload?.currentUserId) return null;
    const idx = payload.entries.findIndex((e) => e.id === payload.currentUserId);
    if (idx === -1) return null;
    const entry = payload.entries[idx];
    const entryAbove = idx > 0 ? payload.entries.slice(0, idx).reverse().find((e) => e.points_balance > entry.points_balance) : null;
    const pointsToNext = entryAbove ? entryAbove.points_balance - entry.points_balance : 0;
    return { entry, pointsToNext, entryAbove };
  }, [payload]);

  const renderPodiumCard = (entry: LeaderboardEntry, spotIndex: number) => {
    const isFirst = spotIndex === 0;
    const isSecond = spotIndex === 1;
    const isCurrentUser = payload?.currentUserId === entry.id;

    const palette = isFirst
      ? {
          ring: 'border-amber-200 bg-gradient-to-b from-amber-50/70 via-white to-white',
          medalBg: 'bg-amber-100 text-amber-700',
          scoreColor: 'text-amber-700',
          orderClass: 'md:order-2 md:-mt-3',
          label: 'المركز الأول',
          icon: <Crown className="h-5 w-5" />,
        }
      : isSecond
      ? {
          ring: 'border-slate-200 bg-gradient-to-b from-slate-50/90 via-white to-white',
          medalBg: 'bg-slate-100 text-slate-700',
          scoreColor: 'text-slate-800',
          orderClass: 'md:order-1',
          label: 'المركز الثاني',
          icon: <Medal className="h-5 w-5" />,
        }
      : {
          ring: 'border-orange-200/80 bg-gradient-to-b from-orange-50/60 via-white to-white',
          medalBg: 'bg-orange-100 text-orange-700',
          scoreColor: 'text-orange-700',
          orderClass: 'md:order-3',
          label: 'المركز الثالث',
          icon: <Award className="h-5 w-5" />,
        };

    return (
      <div
        key={entry.id}
        className={`rounded-3xl border p-5 transition ${palette.ring} ${palette.orderClass} ${
          isCurrentUser ? 'ring-2 ring-[#00A8E8]/50' : ''
        }`}
      >
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className={`flex h-10 w-10 items-center justify-center rounded-2xl ${palette.medalBg}`}>
              {palette.icon}
            </div>
            <div>
              <div className="text-xs font-bold text-slate-500">{palette.label}</div>
              <div className="font-mono-num text-xs font-bold text-slate-700">#{entry.rank}</div>
            </div>
          </div>
          <div className="text-left">
            <div className={`font-mono-num text-2xl font-extrabold ${palette.scoreColor}`}>
              {entry.points_balance}
            </div>
            <div className="text-[11px] font-semibold text-slate-500">نقطة</div>
          </div>
        </div>

        <div className="mt-4 pt-4 border-t border-slate-100">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-base font-extrabold text-slate-900 truncate">
                {entry.full_name}
                {isCurrentUser && (
                  <span className="mr-1.5 text-xs font-bold text-[#0086BA]">(أنت)</span>
                )}
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                <span className="font-mono-num" dir="ltr">
                  {entry.student_code || `#${entry.id}`}
                </span>
                <span aria-hidden="true">·</span>
                <span>{entry.group_name || 'بدون حلقة'}</span>
                <span aria-hidden="true">·</span>
                <span>{entry.is_khatem ? 'خاتم' : 'غير خاتم'}</span>
              </div>
            </div>
          </div>

          <div className="mt-3 flex items-center justify-between text-xs text-slate-600">
            <span>
              نقاط الحفظ:{' '}
              <strong className="font-mono-num text-emerald-700">+{entry.memorization_points}</strong>
            </span>
            <span>
              أيام الحضور:{' '}
              <strong className="font-mono-num text-slate-800">{entry.present_days}</strong>
            </span>
          </div>
        </div>
      </div>
    );
  };

  if (loading && !payload) {
    return (
      <div className="space-y-5">
        <div className="rounded-3xl border border-slate-100 bg-white p-6 shadow-[0_8px_30px_-10px_rgba(15,23,42,0.05)]">
          <div className="h-6 w-52 animate-pulse rounded-lg bg-slate-100" />
          <div className="mt-2 h-4 w-72 animate-pulse rounded-lg bg-slate-50" />
          <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-3">
            {[1, 2, 3].map((n) => (
              <div key={n} className="h-32 animate-pulse rounded-2xl bg-slate-50" />
            ))}
          </div>
        </div>
        <div className="rounded-3xl border border-slate-100 bg-white p-6 shadow-[0_8px_30px_-10px_rgba(15,23,42,0.05)] space-y-3">
          {[1, 2, 3, 4, 5].map((n) => (
            <div key={n} className="h-11 animate-pulse rounded-xl bg-slate-50" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Header & Summary Strip */}
      <div className="rounded-3xl border border-slate-100 bg-white p-5 sm:p-6 shadow-[0_8px_30px_-10px_rgba(15,23,42,0.05)]">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-50 text-amber-600 shrink-0">
              <Trophy className="h-6 w-6" />
            </div>
            <div>
              <h1 className="text-lg sm:text-xl font-extrabold text-slate-900">
                لوحة الشرف وترتيب طلاب المنصة
              </h1>
              <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                <span>جميع الطلاب مرتبين تلقائياً حسب إجمالي النقاط</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono-num">
                  إجمالي الطلاب: {payload?.summary.totalStudents ?? 0}
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono-num">
                  أعلى رصيد: {payload?.summary.highestPoints ?? 0} نقطة
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono-num">
                  المتوسط العام: {payload?.summary.averagePoints ?? 0} نقطة
                </span>
              </div>
            </div>
          </div>

          <button
            type="button"
            disabled={refreshing}
            onClick={() => loadLeaderboard(true)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 text-[#00A8E8] ${refreshing ? 'animate-spin' : ''}`} />
            تحديث الترتيب
          </button>
        </div>

        {/* Personal Rank Banner for logged-in student */}
        {currentStudent && (
          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-sky-200/80 bg-[#F0F9FF] px-4 py-3.5">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#00A8E8] font-mono-num text-sm font-extrabold text-white shrink-0">
                #{currentStudent.entry.rank}
              </div>
              <div>
                <div className="text-sm font-extrabold text-slate-900">
                  ترتيبك الحالي على المنصة: المركز {currentStudent.entry.rank} من أصل{' '}
                  <span className="font-mono-num">{payload?.summary.totalStudents || 0}</span> طالب
                </div>
                <div className="mt-0.5 text-xs text-slate-600">
                  {currentStudent.entry.rank === 1
                    ? 'ما شاء الله! تتصدر قائمة طلاب المنصة حالياً، واصل الحفظ والمراجعة.'
                    : currentStudent.pointsToNext > 0
                    ? `يفصلك ${currentStudent.pointsToNext} نقطة عن المركز المتقدم (${currentStudent.entryAbove?.full_name}).`
                    : 'نقاطك متساوية مع المركز السابق، كل نقطة جديدة ترفع ترتيبك.'}
                </div>
              </div>
            </div>
            <div className="text-left">
              <div className="font-mono-num text-xl font-extrabold text-[#0086BA]">
                {currentStudent.entry.points_balance} نقطة
              </div>
              <div className="text-[11px] font-semibold text-slate-500">رصيدك الحالي</div>
            </div>
          </div>
        )}
      </div>

      {error && (
        <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-semibold text-rose-800">
          {error}
        </div>
      )}

      {/* Top 3 Podium */}
      {topThree.length > 0 && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3 md:items-end pt-1">
          {topThree.map((entry, idx) => renderPodiumCard(entry, idx))}
        </div>
      )}

      {/* Search, Filter Bar & Full Ranked Leaderboard Table */}
      <div className="rounded-3xl border border-slate-100 bg-white p-5 sm:p-6 shadow-[0_8px_30px_-10px_rgba(15,23,42,0.05)] space-y-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="relative flex-1 max-w-md">
            <Search className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="ابحث باسم الطالب، الكود (STD-...) أو اسم الحلقة..."
              className="w-full rounded-xl border border-slate-200 bg-[#F8FAFC] pr-10 pl-3.5 py-2 text-xs sm:text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#00A8E8] focus:bg-white focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Group filter */}
            <select
              value={groupFilter}
              onChange={(e) => setGroupFilter(e.target.value)}
              aria-label="تصفية حسب الحلقة"
              className="rounded-xl border border-slate-200 bg-[#F8FAFC] px-3 py-2 text-xs font-semibold text-slate-700 focus:border-[#00A8E8] focus:bg-white focus:outline-none"
            >
              <option value="all">جميع الحلقات</option>
              <option value="none">بدون حلقة</option>
              {(payload?.groups || []).map((g) => (
                <option key={g.id} value={String(g.id)}>
                  {g.name}
                </option>
              ))}
            </select>

            {/* Khatem filter */}
            <div className="inline-flex items-center gap-1 rounded-xl bg-slate-100 p-1">
              {[
                { id: 'all' as const, label: 'الكل' },
                { id: 'khatem' as const, label: 'خاتم' },
                { id: 'non_khatem' as const, label: 'غير خاتم' },
              ].map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setKhatemFilter(opt.id)}
                  className={`rounded-lg px-2.5 py-1.5 text-xs font-bold transition whitespace-nowrap cursor-pointer ${
                    khatemFilter === opt.id
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {/* Active / All status filter */}
            <div className="inline-flex items-center gap-1 rounded-xl bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => setStatusFilter('all')}
                className={`rounded-lg px-2.5 py-1.5 text-xs font-bold transition whitespace-nowrap cursor-pointer ${
                  statusFilter === 'all'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                جميع الطلاب
              </button>
              <button
                type="button"
                onClick={() => setStatusFilter('active')}
                className={`rounded-lg px-2.5 py-1.5 text-xs font-bold transition whitespace-nowrap cursor-pointer ${
                  statusFilter === 'active'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                النشطين فقط
              </button>
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between text-xs text-slate-500 border-b border-slate-100 pb-3">
          <div className="flex items-center gap-1.5">
            <Users className="h-3.5 w-3.5 text-slate-400" />
            <span>
              المعروض:{' '}
              <strong className="font-mono-num text-slate-800">{filteredEntries.length}</strong> من أصل{' '}
              <strong className="font-mono-num text-slate-800">{payload?.entries.length ?? 0}</strong> طالب
            </span>
          </div>
          {hasActiveFilters && (
            <button
              type="button"
              onClick={resetFilters}
              className="font-bold text-[#0086BA] hover:underline cursor-pointer"
            >
              إعادة ضبط التصفية
            </button>
          )}
        </div>

        {filteredEntries.length === 0 ? (
          <div className="rounded-2xl bg-[#F8FAFC] p-10 text-center space-y-3">
            <p className="text-sm font-semibold text-slate-600">
              {payload?.entries.length === 0
                ? 'لا يوجد طلاب مسجلون في المنصة حتى الآن.'
                : 'لا توجد نتائج مطابقة للبحث أو عوامل التصفية الحالية.'}
            </p>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetFilters}
                className="rounded-xl bg-[#00A8E8] px-4 py-2 text-xs font-bold text-white hover:bg-[#0094CD] cursor-pointer"
              >
                عرض جميع الطلاب
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-right text-sm">
              <thead className="border-b border-slate-200 text-xs font-bold text-slate-500">
                <tr>
                  <th className="py-3 px-3 whitespace-nowrap">الترتيب</th>
                  <th className="py-3 px-3 whitespace-nowrap">الطالب</th>
                  <th className="py-3 px-3 whitespace-nowrap">الحلقة</th>
                  <th className="py-3 px-3 whitespace-nowrap">نقاط الحفظ</th>
                  <th className="py-3 px-3 whitespace-nowrap">المكافآت</th>
                  <th className="py-3 px-3 whitespace-nowrap">أيام الحضور</th>
                  <th className="py-3 px-3 whitespace-nowrap">إجمالي النقاط</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredEntries.map((entry) => {
                  const isCurrentUser = payload?.currentUserId === entry.id;
                  const rankTone =
                    entry.rank === 1
                      ? 'bg-amber-100 text-amber-800'
                      : entry.rank === 2
                      ? 'bg-slate-200/80 text-slate-800'
                      : entry.rank === 3
                      ? 'bg-orange-100 text-orange-800'
                      : 'bg-slate-100 text-slate-600';

                  return (
                    <tr
                      key={entry.id}
                      onClick={() => onSelectStudent?.(entry.id)}
                      className={`transition-colors ${
                        onSelectStudent ? 'cursor-pointer' : ''
                      } ${
                        isCurrentUser
                          ? 'bg-[#F0F9FF] hover:bg-[#E0F2FE]/80'
                          : 'hover:bg-slate-50/90'
                      }`}
                    >
                      <td className="py-3 px-3 whitespace-nowrap">
                        <span
                          className={`inline-flex h-8 min-w-8 items-center justify-center rounded-lg px-2 font-mono-num text-xs font-extrabold ${rankTone}`}
                        >
                          #{entry.rank}
                        </span>
                      </td>

                      <td className="py-3 px-3">
                        <div className="flex items-center gap-3 min-w-[200px]">
                          <div
                            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl font-bold text-sm ${
                              isCurrentUser
                                ? 'bg-[#00A8E8] text-white'
                                : 'bg-slate-100 text-slate-700'
                            }`}
                          >
                            {entry.full_name.trim().charAt(0) || 'ط'}
                          </div>
                          <div className="min-w-0">
                            <div className="font-bold text-slate-900 truncate">
                              {entry.full_name}
                              {isCurrentUser && (
                                <span className="mr-1.5 text-xs font-extrabold text-[#0086BA]">
                                  (حسابك)
                                </span>
                              )}
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                              <span className="font-mono-num" dir="ltr">
                                {entry.student_code || `#${entry.id}`}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span>{entry.is_khatem ? 'خاتم' : 'غير خاتم'}</span>
                              {entry.status !== 'active' && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="font-semibold text-rose-700">موقوف</span>
                                </>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>

                      <td className="py-3 px-3 text-xs font-medium text-slate-700 whitespace-nowrap">
                        {entry.group_name || 'بدون حلقة'}
                      </td>

                      <td className="py-3 px-3 font-mono-num text-xs font-bold text-emerald-700 whitespace-nowrap" dir="ltr">
                        +{entry.memorization_points}
                      </td>

                      <td className="py-3 px-3 font-mono-num text-xs font-bold text-sky-700 whitespace-nowrap" dir="ltr">
                        +{entry.rewards_points}
                      </td>

                      <td className="py-3 px-3 font-mono-num text-xs font-semibold text-slate-700 whitespace-nowrap">
                        {entry.present_days} يوم
                      </td>

                      <td className="py-3 px-3 whitespace-nowrap">
                        <span
                          className={`font-mono-num text-sm font-extrabold ${
                            entry.points_balance > 0
                              ? 'text-slate-900'
                              : entry.points_balance < 0
                              ? 'text-rose-700'
                              : 'text-slate-500'
                          }`}
                          dir="ltr"
                        >
                          {entry.points_balance} نقطة
                        </span>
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
  );
};
