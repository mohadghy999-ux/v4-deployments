import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  FileText,
  Copy,
  ExternalLink,
  KeyRound,
  Link2,
  Loader2,
  MessageCircle,
  QrCode,
  RefreshCw,
  Send,
  Smartphone,
  Unlink,
  Users,
  Webhook,
} from 'lucide-react';
import {
  apiRequest,
  formatArabicDateTime,
  formatCairo12HourTime,
  to12HourParts,
  to24Hour,
} from '../lib/api';
import { logWaMeQuickSendBackground } from '../lib/whatsappLinks';
import type { WaMeQuickSendPayload, WhatsAppGroupItem, WhatsAppStatusPayload } from '../types';

interface WhatsAppPanelProps {
  students: Array<{
    id: number;
    full_name: string;
    student_code: string;
    status: string;
    parent_whatsapp?: string | null;
    parent_relation?: string | null;
    parent_whatsapp_linked?: number;
  }>;
  defaultSheikhPhone?: string | null;
  initialStatus?: WhatsAppStatusPayload | null;
  onChanged?: () => void;
}

const WEEK_DAYS = [
  { value: 0, label: 'الأحد' },
  { value: 1, label: 'الإثنين' },
  { value: 2, label: 'الثلاثاء' },
  { value: 3, label: 'الأربعاء' },
  { value: 4, label: 'الخميس' },
  { value: 5, label: 'الجمعة' },
  { value: 6, label: 'السبت' },
];

export const WhatsAppPanel: React.FC<WhatsAppPanelProps> = ({
  students,
  defaultSheikhPhone,
  initialStatus = null,
  onChanged,
}) => {
  const [statusData, setStatusData] = useState<WhatsAppStatusPayload | null>(initialStatus);
  const [waMeData, setWaMeData] = useState<WaMeQuickSendPayload | null>(null);
  const [groups, setGroups] = useState<WhatsAppGroupItem[]>(
    Array.isArray(initialStatus?.runtime?.groups) ? initialStatus.runtime.groups : []
  );
  const [loading, setLoading] = useState(!initialStatus);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [pairingPhone, setPairingPhone] = useState(
    initialStatus?.settings.sheikh_phone || defaultSheikhPhone || ''
  );
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedCronUrl, setCopiedCronUrl] = useState(false);
  const [selectedGroupJid, setSelectedGroupJid] = useState(initialStatus?.settings.target_group_jid || '');
  const [selectedGroupName, setSelectedGroupName] = useState(initialStatus?.settings.target_group_name || '');
  const [dailyEnabled, setDailyEnabled] = useState(
    initialStatus ? Boolean(initialStatus.settings.daily_absence_enabled) : true
  );
  const [dailyHour, setDailyHour] = useState(Number(initialStatus?.settings.daily_absence_hour ?? 8));
  const [dailyMinute, setDailyMinute] = useState(Number(initialStatus?.settings.daily_absence_minute ?? 30));
  const [weeklyEnabled, setWeeklyEnabled] = useState(
    initialStatus ? Boolean(initialStatus.settings.weekly_reports_enabled) : true
  );
  const [weeklyDay, setWeeklyDay] = useState(Number(initialStatus?.settings.weekly_reports_day ?? 5));
  const [weeklyHour, setWeeklyHour] = useState(Number(initialStatus?.settings.weekly_reports_hour ?? 18));
  const [connectionMode, setConnectionMode] = useState<'baileys' | 'webhook' | 'wa_me' | 'green_api'>(
    initialStatus?.settings.connection_mode === 'green_api'
      ? 'green_api'
      : initialStatus?.settings.connection_mode === 'webhook'
      ? 'webhook'
      : initialStatus?.settings.connection_mode === 'baileys'
      ? 'baileys'
      : 'wa_me'
  );
  const [webhookUrl, setWebhookUrl] = useState(initialStatus?.settings.webhook_url || '');
  const [webhookToken, setWebhookToken] = useState('');
  const [greenApiUrl, setGreenApiUrl] = useState(
    initialStatus?.settings.green_api_url || 'https://api.green-api.com'
  );
  const [greenApiInstanceId, setGreenApiInstanceId] = useState(
    initialStatus?.settings.green_api_instance_id || ''
  );
  const [greenApiToken, setGreenApiToken] = useState('');
  const [editingGreenToken, setEditingGreenToken] = useState(false);
  const [greenApiQrDataUrl, setGreenApiQrDataUrl] = useState<string | null>(null);
  const [greenApiState, setGreenApiState] = useState<string | null>(null);
  const statusDataRef = useRef<WhatsAppStatusPayload | null>(initialStatus);
  const autoCheckedGreenStateRef = useRef(false);

  const [previewStudentId, setPreviewStudentId] = useState<string>('');
  const [previewText, setPreviewText] = useState<string | null>(null);

  const [testPhone, setTestPhone] = useState('');
  const [testText, setTestText] = useState('رسالة تجريبية من منصة مكتب الشيخ محمد عمارة السعدني لتحفيظ القرآن الكريم.');

  const applySettingsDraft = useCallback(
    (data: WhatsAppStatusPayload) => {
      setPairingPhone((prev) => prev || data.settings.sheikh_phone || defaultSheikhPhone || '');
      setSelectedGroupJid(data.settings.target_group_jid || '');
      setSelectedGroupName(data.settings.target_group_name || '');
      setDailyEnabled(Boolean(data.settings.daily_absence_enabled));
      setDailyHour(Number(data.settings.daily_absence_hour ?? 8));
      setDailyMinute(Number(data.settings.daily_absence_minute ?? 30));
      setWeeklyEnabled(Boolean(data.settings.weekly_reports_enabled));
      setWeeklyDay(Number(data.settings.weekly_reports_day ?? 5));
      setWeeklyHour(Number(data.settings.weekly_reports_hour ?? 18));
      setConnectionMode(
        data.settings.connection_mode === 'green_api'
          ? 'green_api'
          : data.settings.connection_mode === 'webhook'
          ? 'webhook'
          : data.settings.connection_mode === 'wa_me'
          ? 'wa_me'
          : 'baileys'
      );
      setWebhookUrl(data.settings.webhook_url || '');
      setGreenApiUrl(data.settings.green_api_url || 'https://api.green-api.com');
      setGreenApiInstanceId(data.settings.green_api_instance_id || '');
    },
    [defaultSheikhPhone]
  );

  const loadStatus = useCallback(
    async (syncDraft = false, retryOnFail = true) => {
      try {
        const [res, linksRes] = await Promise.all([
          apiRequest<WhatsAppStatusPayload>('/api/admin/whatsapp/status'),
          apiRequest<WaMeQuickSendPayload>('/api/admin/whatsapp/wa-me-links').catch(() => null),
        ]);
        statusDataRef.current = res;
        setStatusData(res);
        setError(null);
        if (linksRes) {
          setWaMeData(linksRes);
        }
        if (Array.isArray(res.runtime.groups) && res.runtime.groups.length > 0) {
          setGroups(res.runtime.groups);
        }
        if (syncDraft) {
          applySettingsDraft(res);
        }
        if (
          !autoCheckedGreenStateRef.current &&
          res.settings.connection_mode === 'green_api' &&
          res.settings.green_api_url &&
          res.settings.green_api_instance_id &&
          res.settings.hasGreenApiToken
        ) {
          autoCheckedGreenStateRef.current = true;
          void apiRequest<{ ok: boolean; stateInstance: string }>('/api/admin/whatsapp/green-api/state')
            .then((stateRes) => {
              if (stateRes?.stateInstance) {
                setGreenApiState(stateRes.stateInstance);
              }
            })
            .catch(() => undefined);
        }
      } catch (err) {
        if (retryOnFail && !statusDataRef.current) {
          window.setTimeout(() => {
            void loadStatus(syncDraft, false);
          }, 1500);
          return;
        }
        if (!statusDataRef.current) {
          setError(err instanceof Error ? err.message : 'تعذر تحميل حالة الواتساب.');
        }
      } finally {
        setLoading(false);
      }
    },
    [applySettingsDraft]
  );

  useEffect(() => {
    void loadStatus(true);
  }, [loadStatus]);

  // Poll every 3 seconds while waiting for QR scan or pairing code confirmation (Baileys)
  useEffect(() => {
    const st = statusData?.runtime.connectionState;
    if (st !== 'connecting' && st !== 'qr_ready' && st !== 'pairing_ready') return;
    const timer = window.setInterval(() => {
      void loadStatus(false);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [statusData?.runtime.connectionState, loadStatus]);

  // Poll Green-API instance state while QR code is displayed inside the page
  useEffect(() => {
    if (!greenApiQrDataUrl) return;
    const timer = window.setInterval(async () => {
      try {
        const res = await apiRequest<{ ok: boolean; stateInstance: string }>(
          '/api/admin/whatsapp/green-api/state'
        );
        setGreenApiState(res.stateInstance);
        if (res.stateInstance === 'authorized') {
          setGreenApiQrDataUrl(null);
          setNotice('تم مسح الـ QR وربط رقم الواتساب الجديد ببوابة Green-API بنجاح!');
          await loadStatus(false);
          onChanged?.();
        }
      } catch {
        // Ignore transient polling error
      }
    }, 4000);
    return () => window.clearInterval(timer);
  }, [greenApiQrDataUrl, loadStatus, onChanged]);

  const handleStartQr = async () => {
    setActionLoading('qr');
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<WhatsAppStatusPayload & { ok: boolean }>(
        '/api/admin/whatsapp/connect-qr',
        { method: 'POST' }
      );
      setStatusData(res);
      setNotice('تم بدء جلسة الربط — امسح رمز QR من تطبيق واتساب > الأجهزة المرتبطة.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر توليد رمز QR.');
    } finally {
      setActionLoading(null);
    }
  };

  const copyPairingCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 3000);
    } catch {
      // Clipboard API may be blocked in some WebViews
    }
  };

  const openMobileWhatsApp = () => {
    const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    if (isMobile) {
      window.location.href = 'whatsapp://';
    }
  };

  const handlePairingCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setActionLoading('pairing');
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<WhatsAppStatusPayload & { ok: boolean }>(
        '/api/admin/whatsapp/pairing-code',
        {
          method: 'POST',
          body: JSON.stringify({ phone: pairingPhone }),
        }
      );
      setStatusData(res);
      const code = res.runtime?.pairingCode;
      if (code) {
        await copyPairingCode(code);
        openMobileWhatsApp();
        setNotice(
          'تم توليد كود الربط ونسخه تلقائياً! سيصلك إشعار من واتساب على الموبايل — اضغط «ربط» وأدخل الكود، وبعدها ستصلك رسالة على الواتساب لاختيار جروب الطلاب.'
        );
      } else {
        setNotice('تم بدء الربط — يرجى المتابعة في تطبيق واتساب على الهاتف.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر توليد كود الربط.');
    } finally {
      setActionLoading(null);
    }
  };

  const handleDisconnect = async () => {
    setActionLoading('disconnect');
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<WhatsAppStatusPayload & { ok: boolean }>('/api/admin/whatsapp/disconnect', {
        method: 'POST',
      });
      setStatusData(res);
      setGroups([]);
      setNotice('تم فصل ارتباط واتساب الشيخ بنجاح.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر فصل الاتصال.');
    } finally {
      setActionLoading(null);
    }
  };

  const handleSaveGreenApi = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setActionLoading('green_save');
    setError(null);
    setNotice(null);
    try {
      const trimmedUrl = greenApiUrl.trim();
      const trimmedId = greenApiInstanceId.trim();
      if (!trimmedUrl || !trimmedId || (!greenApiToken.trim() && !statusData?.settings.hasGreenApiToken)) {
        setError('يرجى إدخال apiUrl و idInstance و apiTokenInstance أولاً.');
        return;
      }
      const res = await apiRequest<WhatsAppStatusPayload & { ok: boolean }>(
        '/api/admin/whatsapp/settings',
        {
          method: 'PATCH',
          body: JSON.stringify({
            connection_mode: 'green_api',
            green_api_url: trimmedUrl,
            green_api_instance_id: trimmedId,
            ...(greenApiToken.trim() ? { green_api_token: greenApiToken.trim() } : {}),
          }),
        }
      );
      setGreenApiToken('');
      setEditingGreenToken(false);
      setConnectionMode('green_api');
      statusDataRef.current = res;
      setStatusData(res);
      applySettingsDraft(res);
      setNotice('تم حفظ بيانات Green-API وتفعيلها بنجاح. جاري التحقق من حالة الربط...');
      setActionLoading(null);
      onChanged?.();

      void apiRequest<{ ok: boolean; stateInstance: string }>(
        '/api/admin/whatsapp/green-api/state'
      )
        .then((stateRes) => {
          if (stateRes?.stateInstance) {
            setGreenApiState(stateRes.stateInstance);
            setNotice(
              stateRes.stateInstance === 'authorized'
                ? 'تم حفظ بيانات Green-API وتفعيلها — الحالة متصلة وجاهزة للإرسال التلقائي وجلب الجروبات.'
                : `تم حفظ بيانات Green-API وتفعيلها (الحالة الحالية: ${stateRes.stateInstance}). إذا لم يكن الرقم مربوطاً بعد، اضغط «تغيير الرقم / توليد QR جديد».`
            );
          }
        })
        .catch(() => undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ بيانات Green-API.');
    } finally {
      setActionLoading(null);
    }
  };

  const handleGreenApiLogoutAndQr = async () => {
    setActionLoading('green_qr');
    setError(null);
    setNotice(null);
    try {
      const trimmedUrl = greenApiUrl.trim();
      const trimmedId = greenApiInstanceId.trim();
      if (!trimmedUrl || !trimmedId || (!greenApiToken.trim() && !statusData?.settings.hasGreenApiToken)) {
        setError('يرجى إدخال خانات Green-API الثلاثة (apiUrl و idInstance و apiTokenInstance) أولاً.');
        return;
      }
      const res = await apiRequest<
        WhatsAppStatusPayload & {
          ok: boolean;
          qrCodeDataUrl: string;
          stateInstance: string;
        }
      >('/api/admin/whatsapp/green-api/logout-qr', {
        method: 'POST',
        body: JSON.stringify({
          green_api_url: trimmedUrl,
          green_api_instance_id: trimmedId,
          ...(greenApiToken.trim() ? { green_api_token: greenApiToken.trim() } : {}),
        }),
      });
      setGreenApiToken('');
      setEditingGreenToken(false);
      setConnectionMode('green_api');
      statusDataRef.current = res;
      setStatusData(res);
      applySettingsDraft(res);
      setGreenApiQrDataUrl(res.qrCodeDataUrl);
      setGreenApiState(res.stateInstance || 'notAuthorized');
      setNotice('تم تسجيل الخروج وتوليد رمز QR جديد — امسحه الآن من هاتفك الجديد مباشرة داخل الصفحة.');
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر استدعاء logout وتوليد QR من Green-API.');
    } finally {
      setActionLoading(null);
    }
  };

  const handleCheckGreenApiState = async () => {
    setActionLoading('green_state');
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ ok: boolean; stateInstance: string }>(
        '/api/admin/whatsapp/green-api/state'
      );
      setGreenApiState(res.stateInstance);
      if (res.stateInstance === 'authorized') {
        setGreenApiQrDataUrl(null);
        setNotice('حالة Green-API: متصل ومفعل (authorized) — جاهز للإرسال وجلب الجروبات.');
      } else {
        setNotice(`حالة المنشأة في Green-API حالياً: ${res.stateInstance}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر فحص حالة Green-API.');
    } finally {
      setActionLoading(null);
    }
  };

  const handleRefreshGroups = async () => {
    setActionLoading('groups');
    setError(null);
    setNotice(null);
    try {
      if (connectionMode === 'green_api') {
        const trimmedUrl = greenApiUrl.trim();
        const trimmedId = greenApiInstanceId.trim();
        if (!trimmedUrl || !trimmedId || (!greenApiToken.trim() && !statusData?.settings.hasGreenApiToken)) {
          setError('يرجى إدخال بيانات Green-API (apiUrl و idInstance و apiTokenInstance) أولاً قبل جلب الجروبات.');
          return;
        }
        const savedUrl = (statusData?.settings.green_api_url || '').trim();
        const savedId = (statusData?.settings.green_api_instance_id || '').trim();
        if (
          statusData?.settings.connection_mode !== 'green_api' ||
          trimmedUrl !== savedUrl ||
          trimmedId !== savedId ||
          greenApiToken.trim().length > 0
        ) {
          const updated = await apiRequest<WhatsAppStatusPayload & { ok: boolean }>(
            '/api/admin/whatsapp/settings',
            {
              method: 'PATCH',
              body: JSON.stringify({
                connection_mode: 'green_api',
                green_api_url: trimmedUrl,
                green_api_instance_id: trimmedId,
                ...(greenApiToken.trim() ? { green_api_token: greenApiToken.trim() } : {}),
              }),
            }
          );
          setGreenApiToken('');
          setStatusData(updated);
          applySettingsDraft(updated);
        }
      } else if (connectionMode === 'webhook') {
        const trimmedUrl = webhookUrl.trim();
        if (!trimmedUrl) {
          setError('يرجى إدخال رابط بوابة Webhook أولاً قبل جلب الجروبات.');
          return;
        }
        const savedUrl = (statusData?.settings.webhook_url || '').trim();
        if (
          statusData?.settings.connection_mode !== 'webhook' ||
          trimmedUrl !== savedUrl ||
          webhookToken.trim().length > 0
        ) {
          const updated = await apiRequest<WhatsAppStatusPayload & { ok: boolean }>(
            '/api/admin/whatsapp/settings',
            {
              method: 'PATCH',
              body: JSON.stringify({
                connection_mode: 'webhook',
                webhook_url: trimmedUrl,
                ...(webhookToken.trim() ? { webhook_token: webhookToken.trim() } : {}),
              }),
            }
          );
          setWebhookToken('');
          setStatusData(updated);
          applySettingsDraft(updated);
        }
      }

      const res = await apiRequest<{ groups: WhatsAppGroupItem[] }>('/api/admin/whatsapp/groups');
      setGroups(res.groups || []);
      setNotice(
        res.groups.length > 0
          ? `تم جلب ${res.groups.length} مجموعة واتساب بنجاح.`
          : 'لم يتم العثور على جروبات واتساب في الحساب.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر جلب المجموعات.');
    } finally {
      setActionLoading(null);
    }
  };

  const handleSendGroupMenuToWhatsApp = async () => {
    setActionLoading('group_menu');
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<WhatsAppStatusPayload & { ok: boolean; groupsCount: number }>(
        '/api/admin/whatsapp/send-group-menu',
        { method: 'POST' }
      );
      setStatusData(res);
      setNotice(
        `تم إرسال قائمة الجروبات (${res.groupsCount}) إلى محادثتك على الواتساب — افتح الواتساب وأرسل رقم الجروب لاختياره تلقائياً.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إرسال القائمة إلى الواتساب.');
    } finally {
      setActionLoading(null);
    }
  };

  const handleActivateWaMeMode = async () => {
    setActionLoading('activate_wa_me');
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<WhatsAppStatusPayload & { ok: boolean }>('/api/admin/whatsapp/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          connection_mode: 'wa_me',
          ...(pairingPhone.trim() ? { sheikh_phone: pairingPhone.trim() } : {}),
        }),
      });
      setStatusData(res);
      applySettingsDraft(res);
      setNotice('تم تفعيل وضع الإرسال السريع عبر رابط واتساب المباشر (wa.me) مجاناً! يعمل الآن بدون خادم Baileys أو بوابات خارجية.');
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تفعيل وضع wa.me.');
    } finally {
      setActionLoading(null);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setActionLoading('save');
    setError(null);
    setNotice(null);
    try {
      const chosen = groups.find((g) => g.jid === selectedGroupJid);
      const groupNameToSave = chosen?.name || selectedGroupName;
      const res = await apiRequest<WhatsAppStatusPayload & { ok: boolean }>('/api/admin/whatsapp/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          connection_mode: connectionMode,
          ...(pairingPhone.trim() ? { sheikh_phone: pairingPhone.trim() } : {}),
          webhook_url: webhookUrl,
          ...(webhookToken.trim() ? { webhook_token: webhookToken.trim() } : {}),
          ...(connectionMode === 'green_api' || greenApiInstanceId.trim()
            ? {
                green_api_url: greenApiUrl.trim(),
                green_api_instance_id: greenApiInstanceId.trim(),
              }
            : {}),
          ...(greenApiToken.trim() ? { green_api_token: greenApiToken.trim() } : {}),
          target_group_jid: selectedGroupJid,
          target_group_name: groupNameToSave,
          daily_absence_enabled: dailyEnabled,
          daily_absence_hour: dailyHour,
          daily_absence_minute: dailyMinute,
          weekly_reports_enabled: weeklyEnabled,
          weekly_reports_day: weeklyDay,
          weekly_reports_hour: weeklyHour,
        }),
      });
      setWebhookToken('');
      setGreenApiToken('');
      setEditingGreenToken(false);
      statusDataRef.current = res;
      setStatusData(res);
      applySettingsDraft(res);
      setNotice('تم حفظ إعدادات الواتساب وجدولة التقارير بنجاح.');
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ الإعدادات.');
    } finally {
      setActionLoading(null);
    }
  };

  const handleSendDailyAbsenceNow = async () => {
    setActionLoading('daily_now');
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<
        WhatsAppStatusPayload & {
          ok: boolean;
          result: {
            executed: boolean;
            skippedReason?: string;
            absentCount?: number;
            presentCount?: number;
          };
        }
      >('/api/admin/whatsapp/send-daily-absence', { method: 'POST' });
      setStatusData(res);
      setNotice(`تم إرسال تقرير الغياب اليومي لجروب الشيخ بنجاح (الغائبون: ${res.result?.absentCount ?? 0}).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إرسال تقرير الغياب.');
    } finally {
      setActionLoading(null);
    }
  };

  const handleSendWeeklyReportsNow = async (singleStudentId?: number) => {
    setActionLoading(singleStudentId ? 'weekly_single' : 'weekly_all');
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<
        WhatsAppStatusPayload & {
          ok: boolean;
          result: {
            sentCount: number;
            failedCount: number;
            skippedNoParent: number;
          };
        }
      >('/api/admin/whatsapp/send-weekly-reports', {
        method: 'POST',
        body: JSON.stringify(singleStudentId ? { studentId: singleStudentId } : {}),
      });
      setStatusData(res);
      const r = res.result;
      setNotice(
        `تم إرسال ${r.sentCount} تقرير أسبوعي بنجاح` +
          (r.failedCount ? ` · فشل ${r.failedCount}` : '') +
          (r.skippedNoParent ? ` · بدون رقم ولي أمر: ${r.skippedNoParent}` : '')
      );
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إرسال التقارير الأسبوعية.');
    } finally {
      setActionLoading(null);
    }
  };

  const handlePreviewWeekly = async () => {
    if (!previewStudentId) return;
    setActionLoading('preview');
    setError(null);
    try {
      const res = await apiRequest<{ message: string }>(`/api/admin/whatsapp/preview-weekly/${previewStudentId}`);
      setPreviewText(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر معاينة التقرير.');
    } finally {
      setActionLoading(null);
    }
  };

  const handleSendTest = async (e: React.FormEvent) => {
    e.preventDefault();
    setActionLoading('test');
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<WhatsAppStatusPayload & { ok: boolean }>('/api/admin/whatsapp/test-message', {
        method: 'POST',
        body: JSON.stringify({ target: testPhone, message: testText }),
      });
      setStatusData(res);
      setNotice('تم إرسال الرسالة التجريبية بنجاح.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إرسال الرسالة التجريبية.');
    } finally {
      setActionLoading(null);
    }
  };

  if (loading && !statusData) {
    return (
      <div className="rounded-3xl bg-white p-10 text-center text-sm text-slate-500 border border-slate-100">
        جاري تحميل إعدادات ربط الواتساب...
      </div>
    );
  }

  const runtime = statusData?.runtime;
  const savedMode = statusData?.settings.connection_mode || 'wa_me';
  const isWaMeActive = savedMode === 'wa_me';
  const connState = runtime?.connectionState || 'disconnected';
  const isConnected = connState === 'connected';
  const linkedStudentsCount =
    statusData?.parentStats?.linkedStudents ??
    students.filter((s) => Boolean(s.parent_whatsapp_linked && s.parent_whatsapp)).length;
  const activeStudentsCount =
    statusData?.parentStats?.totalActiveStudents ?? students.filter((s) => s.status === 'active').length;

  return (
    <div className="space-y-6">
      {/* Header & Connection Summary */}
      <div className="rounded-3xl border border-slate-100 bg-white p-6 shadow-[0_8px_30px_-10px_rgba(15,23,42,0.05)]">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div
              className={`flex h-12 w-12 items-center justify-center rounded-2xl ${
                isConnected || isWaMeActive ? 'bg-emerald-100 text-emerald-700' : 'bg-sky-50 text-[#0096D6]'
              }`}
            >
              <MessageCircle className="h-6 w-6" />
            </div>
            <div>
              <h2 className="text-lg font-extrabold text-slate-900">
                ربط واتساب فضيلة الشيخ والتقارير السريعة والتلقائية
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                إرسال قائمة الغياب اليومي وتقارير الطلاب الأسبوعية عبر رابط واتساب المباشر (wa.me) مجاناً أو عبر الربط الآلي.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-extrabold ${
                isConnected || isWaMeActive
                  ? 'bg-emerald-100 text-emerald-800'
                  : savedMode === 'green_api' &&
                    statusData?.settings.green_api_url &&
                    statusData?.settings.green_api_instance_id &&
                    statusData?.settings.hasGreenApiToken
                  ? 'bg-emerald-100 text-emerald-800'
                  : savedMode === 'webhook' && statusData?.settings.webhook_url
                  ? 'bg-sky-100 text-sky-800'
                  : connState === 'qr_ready' || connState === 'pairing_ready' || connState === 'connecting'
                  ? 'bg-amber-100 text-amber-800'
                  : 'bg-slate-100 text-slate-600'
              }`}
            >
              {isWaMeActive ? (
                <>
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  وضع الإرسال السريع (wa.me) نشط ومجاني
                </>
              ) : savedMode === 'green_api' &&
                statusData?.settings.green_api_url &&
                statusData?.settings.green_api_instance_id &&
                statusData?.settings.hasGreenApiToken ? (
                <>
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  بوابة Green-API مفعلة
                  {greenApiState === 'authorized' ? ' (متصلة)' : ''}
                </>
              ) : isConnected ? (
                <>
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  متصل ({runtime?.connectedName || runtime?.connectedPhone || 'واتساب الشيخ'})
                </>
              ) : savedMode === 'webhook' && statusData?.settings.webhook_url ? (
                <>
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  بوابة Webhook مفعلة
                </>
              ) : connState === 'qr_ready' ? (
                'بانتظار مسح رمز QR'
              ) : connState === 'pairing_ready' ? (
                'بانتظار إدخال كود الربط'
              ) : connState === 'connecting' ? (
                'جاري الاتصال...'
              ) : (
                'غير متصل بعد'
              )}
            </span>
            <button
              type="button"
              onClick={() => loadStatus(false)}
              className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              تحديث الحالة
            </button>
          </div>
        </div>

        {notice && (
          <div className="mt-4 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-bold text-emerald-900">
            {notice}
          </div>
        )}
        {error && (
          <div className="mt-4 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-bold text-rose-800">
            {error}
          </div>
        )}
        {runtime?.lastError && !error && !isWaMeActive && (
          <div className="mt-4 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-semibold text-amber-900">
            تنبيه الاتصال: {runtime.lastError}
          </div>
        )}
      </div>

      {/* Free Direct wa.me Mode Highlight Card (Works on Vercel Serverless) */}
      <div className="rounded-3xl border border-emerald-200 bg-gradient-to-l from-emerald-50/80 via-white to-sky-50/60 p-6 shadow-[0_8px_30px_-10px_rgba(15,23,42,0.05)] space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-emerald-600 px-3 py-0.5 text-[11px] font-extrabold text-white">
                مجاني 100% · متوافق مع Vercel Serverless
              </span>
              {isWaMeActive && (
                <span className="rounded-full bg-emerald-100 px-3 py-0.5 text-[11px] font-extrabold text-emerald-800">
                  الوضع المفعل حالياً
                </span>
              )}
            </div>
            <h3 className="text-base font-extrabold text-slate-900">
              وضع الإرسال السريع عبر رابط واتساب المباشر (wa.me)
            </h3>
            <p className="text-xs text-slate-600 leading-relaxed max-w-3xl">
              يضيف زر <strong className="text-emerald-800">«إرسال واتساب»</strong> بجانب قائمة الغياب اليومي وبجانب اسم كل طالب لإرسال التقرير الأسبوعي؛ وعند الضغط عليه يفتح تطبيق واتساب (<span className="font-mono-num" dir="ltr">https://wa.me/...</span>) مباشرة برسالة التقرير مكتوبة ومنسقة بالكامل وجاهزة للإرسال فوراً بدون خادم Baileys أو بوابات مدفوعة.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {!isWaMeActive && (
              <button
                type="button"
                disabled={actionLoading === 'activate_wa_me'}
                onClick={handleActivateWaMeMode}
                className="inline-flex items-center gap-1.5 rounded-2xl bg-[#25D366] px-4 py-2.5 text-xs font-extrabold text-white shadow-xs hover:bg-[#1FB857] disabled:opacity-50 cursor-pointer"
              >
                <MessageCircle className="h-4 w-4" />
                {actionLoading === 'activate_wa_me' ? 'جاري التفعيل...' : 'تفعيل وضع الإرسال السريع (wa.me)'}
              </button>
            )}
            {waMeData?.dailyAbsence?.waMeUrl && (
              <a
                href={waMeData.dailyAbsence.waMeUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() =>
                  logWaMeQuickSendBackground({
                    jobType: 'daily_absence_group',
                    recipient: 'wa.me (قائمة الغياب اليومي)',
                    recipientName: 'قائمة الغياب اليومي',
                    messageBody: waMeData.dailyAbsence.message,
                  })
                }
                className="inline-flex items-center gap-1.5 rounded-2xl bg-emerald-700 px-4 py-2.5 text-xs font-extrabold text-white shadow-xs hover:bg-emerald-800"
              >
                <ExternalLink className="h-4 w-4" />
                إرسال واتساب (قائمة الغياب اليومي)
              </a>
            )}
          </div>
        </div>
      </div>

      {/* Dedicated Green-API Gateway Card (3 inputs + Logout/QR inside page + Cron Info) */}
      <div className="rounded-3xl border border-sky-200 bg-white p-6 shadow-[0_8px_30px_-10px_rgba(15,23,42,0.05)] space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-[#0096D6] px-3 py-0.5 text-[11px] font-extrabold text-white">
                بوابة Green-API الرسمية · تعمل على Vercel
              </span>
              {savedMode === 'green_api' && (
                <span className="rounded-full bg-emerald-100 px-3 py-0.5 text-[11px] font-extrabold text-emerald-800">
                  الوضع المفعل حالياً
                </span>
              )}
              {greenApiState && (
                <span
                  className={`rounded-full px-3 py-0.5 text-[11px] font-extrabold ${
                    greenApiState === 'authorized'
                      ? 'bg-emerald-100 text-emerald-800'
                      : 'bg-amber-100 text-amber-800'
                  }`}
                >
                  حالة المنشأة: {greenApiState === 'authorized' ? 'متصلة (authorized)' : greenApiState}
                </span>
              )}
            </div>
            <h3 className="text-base font-extrabold text-slate-900">
              إعداد بوابة Green-API وتغيير رقم الواتساب (QR داخل المنصة)
            </h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              أدخل بيانات منشأتك من لوحة Green-API لتشغيل الإرسال التلقائي، جلب جروبات الواتساب، ومسار الجدولة{' '}
              <span className="font-mono-num" dir="ltr">/api/cron/run</span>، أو اضغط{' '}
              <strong className="text-slate-900">«تغيير الرقم / توليد QR جديد»</strong> لمسح الرمز من هاتف جديد مباشرة هنا.
            </p>
          </div>
          {statusData?.settings.hasGreenApiToken && (
            <button
              type="button"
              disabled={actionLoading === 'green_state'}
              onClick={handleCheckGreenApiState}
              className="inline-flex items-center gap-1.5 rounded-xl border border-sky-200 bg-sky-50 px-3 py-1.5 text-xs font-bold text-[#0086BA] hover:bg-sky-100 disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${actionLoading === 'green_state' ? 'animate-spin' : ''}`} />
              فحص حالة الربط
            </button>
          )}
        </div>

        {runtime?.serverless && runtime.persistentStorageReady === false && (
          <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-semibold text-amber-900 leading-relaxed">
            تنبيه: الخادم السحابي يعمل حالياً بدون ربط قاعدة بيانات PostgreSQL دائمة (STORAGE_URL أو POSTGRES_URL)، لذلك قد تُفقد الإعدادات عند إعادة تشغيل الخادم أو تسجيل الدخول لاحقاً.
          </div>
        )}

        <form onSubmit={handleSaveGreenApi} className="space-y-4">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                رابط الخادم (apiUrl)
              </label>
              <input
                type="url"
                required
                dir="ltr"
                placeholder="https://api.green-api.com"
                value={greenApiUrl}
                onChange={(e) => setGreenApiUrl(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-[#F8FAFC] px-3 py-2.5 text-xs font-mono-num focus:border-[#0096D6] focus:bg-white focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                معرّف المنشأة (idInstance)
              </label>
              <input
                type="text"
                required
                dir="ltr"
                placeholder="7103123456"
                value={greenApiInstanceId}
                onChange={(e) => setGreenApiInstanceId(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-[#F8FAFC] px-3 py-2.5 text-xs font-mono-num focus:border-[#0096D6] focus:bg-white focus:outline-none"
              />
            </div>
            <div>
              <div className="flex items-center justify-between gap-2 mb-1">
                <label className="block text-xs font-bold text-slate-700">
                  رمز التوكن (apiTokenInstance)
                </label>
                {statusData?.settings.hasGreenApiToken && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-extrabold text-emerald-800">
                    <CheckCircle2 className="h-3 w-3" />
                    محفوظ
                  </span>
                )}
              </div>
              {statusData?.settings.hasGreenApiToken && !editingGreenToken ? (
                <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50/60 px-3 py-2">
                  <span className="text-xs font-mono-num tracking-widest text-emerald-900 select-none" dir="ltr">
                    ••••••••••••••••••••
                  </span>
                  <button
                    type="button"
                    onClick={() => setEditingGreenToken(true)}
                    className="shrink-0 rounded-lg border border-emerald-300 bg-white px-2.5 py-1 text-[11px] font-bold text-emerald-800 hover:bg-emerald-50 cursor-pointer"
                  >
                    تغيير التوكن
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-1.5">
                  <input
                    type="password"
                    dir="ltr"
                    placeholder={
                      statusData?.settings.hasGreenApiToken
                        ? 'أدخل التوكن الجديد أو اضغط إلغاء'
                        : 'أدخل apiTokenInstance'
                    }
                    value={greenApiToken}
                    onChange={(e) => setGreenApiToken(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 bg-[#F8FAFC] px-3 py-2.5 text-xs font-mono-num focus:border-[#0096D6] focus:bg-white focus:outline-none"
                  />
                  {statusData?.settings.hasGreenApiToken && (
                    <button
                      type="button"
                      onClick={() => {
                        setGreenApiToken('');
                        setEditingGreenToken(false);
                      }}
                      className="shrink-0 rounded-xl border border-slate-200 bg-white px-2.5 py-2.5 text-[11px] font-bold text-slate-600 hover:bg-slate-50 cursor-pointer"
                    >
                      إلغاء
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="submit"
              disabled={actionLoading === 'green_save'}
              className="inline-flex items-center justify-center gap-2 rounded-2xl bg-emerald-700 px-5 py-2.5 text-xs sm:text-sm font-extrabold text-white hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
            >
              {actionLoading === 'green_save' ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <CheckCircle2 className="h-4 w-4" />
              )}
              حفظ وتفعيل بوابة Green-API
            </button>

            <button
              type="button"
              disabled={actionLoading === 'green_qr'}
              onClick={handleGreenApiLogoutAndQr}
              className="inline-flex items-center justify-center gap-2 rounded-2xl border border-sky-200 bg-[#F0F9FF] px-5 py-2.5 text-xs sm:text-sm font-extrabold text-[#0077A8] hover:bg-[#E1F4FD] disabled:opacity-50 cursor-pointer"
            >
              {actionLoading === 'green_qr' ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <QrCode className="h-4 w-4" />
              )}
              تغيير الرقم / توليد QR جديد
            </button>

            <button
              type="button"
              onClick={() => {
                const url = `${window.location.origin}/api/cron/run`;
                navigator.clipboard?.writeText(url).catch(() => undefined);
                setCopiedCronUrl(true);
                setTimeout(() => setCopiedCronUrl(false), 2000);
              }}
              className="inline-flex items-center gap-1.5 rounded-2xl border border-slate-200 bg-slate-50 px-4 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-100 cursor-pointer"
            >
              <Copy className="h-3.5 w-3.5" />
              {copiedCronUrl ? 'تم نسخ رابط /api/cron/run' : 'نسخ رابط الجدولة /api/cron/run'}
            </button>
          </div>
        </form>

        {greenApiQrDataUrl && (
          <div className="rounded-2xl border-2 border-emerald-200 bg-emerald-50/40 p-5 flex flex-col items-center justify-center text-center space-y-3">
            <div className="text-sm font-extrabold text-emerald-950">
              امسح رمز الـ QR من تطبيق واتساب على الهاتف الجديد
            </div>
            <p className="text-xs text-slate-600 max-w-md">
              افتح واتساب على هاتفك الجديد ← الأجهزة المرتبطة ← ربط جهاز ← وجّه الكاميرا نحو الرمز التالي. سيتم تحديث الحالة تلقائياً فور المسح.
            </p>
            <div className="rounded-2xl border border-slate-200 bg-white p-3 shadow-xs">
              <img
                src={greenApiQrDataUrl}
                alt="Green-API WhatsApp QR Code"
                className="h-60 w-60 rounded-xl object-contain"
              />
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                disabled={actionLoading === 'green_qr'}
                onClick={handleGreenApiLogoutAndQr}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                تحديث صورة QR
              </button>
              <button
                type="button"
                disabled={actionLoading === 'green_state'}
                onClick={handleCheckGreenApiState}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-3.5 py-2 text-xs font-bold text-white hover:bg-emerald-800 cursor-pointer"
              >
                تحقق من إتمام الربط الآن
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Step 1: Link Sheikh WhatsApp */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="rounded-3xl border border-slate-100 bg-white p-6 shadow-[0_8px_30px_-10px_rgba(15,23,42,0.05)] space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <QrCode className="h-5 w-5 text-emerald-700" />
              <h3 className="text-base font-extrabold text-slate-900">1. ربط حساب واتساب الشيخ (اختياري للوضع الآلي)</h3>
            </div>
            {isConnected && (
              <button
                type="button"
                disabled={actionLoading === 'disconnect'}
                onClick={handleDisconnect}
                className="inline-flex items-center gap-1 rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-bold text-rose-700 hover:bg-rose-100 cursor-pointer"
              >
                <Unlink className="h-3.5 w-3.5" />
                فصل الارتباط
              </button>
            )}
          </div>

          {runtime?.serverless && (
            <div className="rounded-2xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-950 leading-relaxed space-y-1">
              <div className="font-extrabold">ملاحظة الاستضافة السحابية (Vercel Serverless):</div>
              <div>
                • الخيار المجاني والجاهز فوراً هنا هو <strong>وضع الإرسال السريع (wa.me)</strong> بالأعلى — يعمل بدون خادم Baileys أو بوابات خارجية.
              </div>
              <div>
                • أما الربط الآلي في الخلفية عبر Baileys فيتطلب خادم Node.js متواصل مثل Render، أو بوابة HTTP Webhook خارجية.
              </div>
            </div>
          )}

          {isConnected ? (
            <div className="rounded-2xl border border-emerald-200 bg-emerald-50/60 p-4 space-y-2">
              <div className="text-sm font-extrabold text-emerald-950">
                واتساب فضيلة الشيخ مربوط وجاهز للإرسال التلقائي
              </div>
              {runtime?.connectedPhone && (
                <div className="text-xs text-emerald-800 font-mono-num" dir="ltr">
                  +{runtime.connectedPhone}
                </div>
              )}
              {runtime?.connectedName && (
                <div className="text-xs text-emerald-800">الاسم الظاهر: {runtime.connectedName}</div>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              {/* Primary One-Tap Mobile Linking Flow */}
              <form onSubmit={handlePairingCode} className="rounded-2xl border border-emerald-200 bg-emerald-50/40 p-4 space-y-3">
                <div>
                  <div className="text-xs font-extrabold text-emerald-950">
                    الطريقة الأسرع: الربط المباشر من نفس الموبايل
                  </div>
                  <div className="text-[11px] text-slate-600 mt-0.5 leading-relaxed">
                    اضغط ربط ليفتح الواتساب على موبايلك ويصلك إشعار «ربط جهاز»، وبمجرد إتمام الربط ستصلك رسالة داخل الواتساب لاختيار جروب الطلاب.
                  </div>
                </div>
                <div className="flex flex-col sm:flex-row gap-2">
                  <div className="relative flex-1">
                    <Smartphone className="absolute right-3 top-2.5 h-4 w-4 text-slate-400" />
                    <input
                      type="tel"
                      required
                      dir="ltr"
                      placeholder="01012345678"
                      value={pairingPhone}
                      onChange={(e) => setPairingPhone(e.target.value)}
                      className="w-full rounded-xl border border-slate-200 bg-white pr-9 pl-3 py-2 text-sm font-mono-num focus:border-emerald-600 focus:outline-none"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={actionLoading === 'pairing'}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-700 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-800 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {actionLoading === 'pairing' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <KeyRound className="h-3.5 w-3.5" />
                    )}
                    ربط واتساب الموبايل الآن
                  </button>
                </div>
                {runtime?.pairingCode && (
                  <div className="rounded-xl border border-emerald-200 bg-white p-3.5 text-center space-y-2.5">
                    <div className="text-[11px] font-semibold text-slate-600">
                      كود الربط (تم نسخه تلقائياً — أدخله عند ظهور إشعار واتساب واضغط ربط):
                    </div>
                    <div className="flex items-center justify-center gap-2">
                      <div className="font-mono-num text-2xl font-extrabold tracking-widest text-emerald-800 tabular-nums" dir="ltr">
                        {runtime.pairingCode}
                      </div>
                      <button
                        type="button"
                        onClick={() => copyPairingCode(runtime.pairingCode!)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-100 whitespace-nowrap cursor-pointer"
                      >
                        <Copy className="h-3 w-3" />
                        {copiedCode ? 'تم النسخ' : 'نسخ'}
                      </button>
                    </div>
                    <a
                      href="whatsapp://"
                      className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#25D366] px-4 py-2.5 text-xs font-extrabold text-white hover:bg-[#1FB857] whitespace-nowrap"
                    >
                      <ExternalLink className="h-4 w-4" />
                      فتح تطبيق واتساب على الموبايل الآن
                    </a>
                  </div>
                )}
              </form>

              {/* Secondary QR Method (for linking from a second screen/laptop) */}
              <div className="rounded-2xl border border-slate-200 bg-[#F8FAFC] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-extrabold text-slate-900">الطريقة البديلة: مسح رمز QR (من شاشة أخرى)</div>
                    <div className="text-[11px] text-slate-500">
                      افتح واتساب &larr; الأجهزة المرتبطة &larr; ربط جهاز &larr; امسح الرمز
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={actionLoading === 'qr'}
                    onClick={handleStartQr}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-800 hover:bg-slate-100 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {actionLoading === 'qr' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <QrCode className="h-3.5 w-3.5 text-emerald-700" />
                    )}
                    توليد رمز QR
                  </button>
                </div>

                {runtime?.qrCodeDataUrl && (
                  <div className="flex flex-col items-center justify-center rounded-2xl bg-white p-4 border border-slate-200">
                    <img
                      src={runtime.qrCodeDataUrl}
                      alt="WhatsApp QR Code"
                      className="h-52 w-52 rounded-xl border border-slate-100"
                    />
                    <span className="mt-2 text-[11px] font-semibold text-slate-500">
                      امسح الرمز من واتساب الشيخ خلال دقيقة
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Quick Test Message */}
          <form onSubmit={handleSendTest} className="border-t border-slate-100 pt-4 space-y-2.5">
            <div className="text-xs font-bold text-slate-700">اختبار إرسال رسالة من رقم الشيخ</div>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                dir="ltr"
                required
                placeholder="01xxxxxxxxx"
                value={testPhone}
                onChange={(e) => setTestPhone(e.target.value)}
                className="flex-1 rounded-xl border border-slate-200 bg-[#F8FAFC] px-3 py-2 text-xs font-mono-num"
              />
              <button
                type="submit"
                disabled={actionLoading === 'test'}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-bold text-slate-800 hover:bg-slate-50 cursor-pointer"
              >
                <Send className="h-3.5 w-3.5 text-emerald-700" />
                إرسال رسالة تجريبية
              </button>
            </div>
            <input
              type="text"
              value={testText}
              onChange={(e) => setTestText(e.target.value)}
              className="w-full rounded-xl border border-slate-200 bg-[#F8FAFC] px-3 py-2 text-xs"
            />
          </form>
        </div>

        {/* Step 2: Daily 8:30 AM Absence Group & Weekly Schedule Settings */}
        <form
          onSubmit={handleSaveSettings}
          className="rounded-3xl border border-slate-100 bg-white p-6 shadow-[0_8px_30px_-10px_rgba(15,23,42,0.05)] space-y-5"
        >
          <div className="flex items-center gap-2">
            <Clock className="h-5 w-5 text-[#0096D6]" />
            <h3 className="text-base font-extrabold text-slate-900">
              2. جروب الشيخ للغياب (8:30 صباحاً) وتقارير أولياء الأمور الأسبوعية
            </h3>
          </div>

          {/* Sheikh Group Picker */}
          <div className="rounded-2xl border border-sky-100 bg-[#F6FAFD] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-extrabold text-slate-900">جروب الشيخ للغياب اليومي</span>
              <div className="flex flex-wrap items-center gap-2">
                {isConnected && (
                  <button
                    type="button"
                    disabled={actionLoading === 'group_menu'}
                    onClick={handleSendGroupMenuToWhatsApp}
                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-3 py-1 text-xs font-bold text-white hover:bg-emerald-800 whitespace-nowrap cursor-pointer"
                  >
                    <MessageCircle className="h-3.5 w-3.5" />
                    {actionLoading === 'group_menu' ? 'جاري الإرسال...' : 'اختيار الجروب من الواتساب'}
                  </button>
                )}
                <button
                  type="button"
                  disabled={actionLoading === 'groups'}
                  onClick={handleRefreshGroups}
                  className="inline-flex items-center gap-1 rounded-lg bg-white border border-sky-200 px-3 py-1 text-xs font-bold text-[#0086BA] hover:bg-sky-50 whitespace-nowrap cursor-pointer"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${actionLoading === 'groups' ? 'animate-spin' : ''}`} />
                  جلب جروبات الواتساب
                </button>
              </div>
            </div>

            {groups.length > 0 && (
              <select
                value={selectedGroupJid}
                onChange={(e) => {
                  const jid = e.target.value;
                  setSelectedGroupJid(jid);
                  const found = groups.find((g) => g.jid === jid);
                  if (found) setSelectedGroupName(found.name);
                }}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm"
              >
                <option value="">اختر جروب الشيخ من القائمة...</option>
                {groups.map((g) => (
                  <option key={g.jid} value={g.jid}>
                    {g.name} {g.participantsCount > 0 ? `(${g.participantsCount} عضو)` : '(جروب واتساب)'}
                  </option>
                ))}
              </select>
            )}

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <input
                type="text"
                dir="ltr"
                placeholder="معرّف الجروب (مثال: 120363...@g.us)"
                value={selectedGroupJid}
                onChange={(e) => setSelectedGroupJid(e.target.value)}
                className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-mono-num"
              />
              <input
                type="text"
                placeholder="اسم الجروب (اختياري)"
                value={selectedGroupName}
                onChange={(e) => setSelectedGroupName(e.target.value)}
                className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <label className="flex items-center gap-2 text-xs font-bold text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={dailyEnabled}
                  onChange={(e) => setDailyEnabled(e.target.checked)}
                />
                إرسال قائمة الغياب يومياً تلقائياً
              </label>
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <span>الساعة (بتوقيت القاهرة):</span>
                <select
                  aria-label="ساعة الإرسال اليومي (نظام 12 ساعة)"
                  value={to12HourParts(dailyHour).hour12}
                  onChange={(e) =>
                    setDailyHour(to24Hour(Number(e.target.value), to12HourParts(dailyHour).period))
                  }
                  className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-center font-mono-num"
                >
                  {[12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
                <span>:</span>
                <input
                  type="number"
                  aria-label="دقائق الإرسال اليومي"
                  min={0}
                  max={59}
                  value={dailyMinute}
                  onChange={(e) => setDailyMinute(Math.min(59, Math.max(0, Number(e.target.value) || 0)))}
                  className="w-14 rounded-lg border border-slate-200 bg-white px-2 py-1 text-center font-mono-num"
                />
                <select
                  aria-label="الفترة (صباحاً أو مساءً)"
                  value={to12HourParts(dailyHour).period}
                  onChange={(e) =>
                    setDailyHour(
                      to24Hour(to12HourParts(dailyHour).hour12, e.target.value as 'AM' | 'PM')
                    )
                  }
                  className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-bold text-slate-800"
                >
                  <option value="AM">صباحاً</option>
                  <option value="PM">مساءً</option>
                </select>
                <span className="text-[11px] font-semibold text-sky-700 font-mono-num">
                  ({formatCairo12HourTime(dailyHour, dailyMinute)})
                </span>
              </div>
            </div>
            {statusData?.settings.last_daily_absence_sent_date && (
              <div className="text-[11px] text-slate-500">
                آخر إرسال يومي للغياب:{' '}
                <span className="font-mono-num">{statusData.settings.last_daily_absence_sent_date}</span>
              </div>
            )}
          </div>

          {/* Weekly Reports Config */}
          <div className="rounded-2xl border border-emerald-100 bg-emerald-50/40 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex items-center gap-2 text-xs font-extrabold text-emerald-950 cursor-pointer">
                <input
                  type="checkbox"
                  checked={weeklyEnabled}
                  onChange={(e) => setWeeklyEnabled(e.target.checked)}
                />
                إرسال التقرير الأسبوعي المفصل لأولياء الأمور (من رقم الشيخ لرقم الأب/الأم)
              </label>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-[11px] font-bold text-slate-600 mb-1">يوم الإرسال الأسبوعي</label>
                <select
                  value={weeklyDay}
                  onChange={(e) => setWeeklyDay(Number(e.target.value))}
                  className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs"
                >
                  {WEEK_DAYS.map((d) => (
                    <option key={d.value} value={d.value}>
                      {d.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-600 mb-1">
                  ساعة الإرسال (12 ساعة بتوقيت القاهرة)
                </label>
                <div className="flex items-center gap-2">
                  <select
                    aria-label="ساعة التقرير الأسبوعي (نظام 12 ساعة)"
                    value={to12HourParts(weeklyHour).hour12}
                    onChange={(e) =>
                      setWeeklyHour(to24Hour(Number(e.target.value), to12HourParts(weeklyHour).period))
                    }
                    className="flex-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-mono-num"
                  >
                    {[12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((h) => (
                      <option key={h} value={h}>
                        {h}:00
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="فترة التقرير الأسبوعي (صباحاً أو مساءً)"
                    value={to12HourParts(weeklyHour).period}
                    onChange={(e) =>
                      setWeeklyHour(
                        to24Hour(to12HourParts(weeklyHour).hour12, e.target.value as 'AM' | 'PM')
                      )
                    }
                    className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-slate-800"
                  >
                    <option value="AM">صباحاً</option>
                    <option value="PM">مساءً</option>
                  </select>
                </div>
              </div>
            </div>
            {statusData?.settings.last_weekly_report_week_key && (
              <div className="text-[11px] text-slate-500">
                آخر أسبوع تم إرسال تقاريره:{' '}
                <span className="font-mono-num">{statusData.settings.last_weekly_report_week_key}</span>
              </div>
            )}
          </div>

          {/* Mode Selector (wa.me Free Serverless / Baileys / Webhook) */}
          <div className="rounded-2xl border border-slate-200 bg-[#F8FAFC] p-3.5 text-xs space-y-3">
            <div className="font-extrabold text-slate-800 flex items-center gap-1.5">
              <Webhook className="h-4 w-4 text-emerald-700" />
              وضع الإرسال المعتمد
            </div>
            <div className="flex flex-wrap gap-3">
              <label className="flex items-center gap-1.5 cursor-pointer font-bold text-emerald-800">
                <input
                  type="radio"
                  name="waMode"
                  checked={connectionMode === 'wa_me'}
                  onChange={() => setConnectionMode('wa_me')}
                />
                الإرسال السريع المباشر (wa.me — مجاني لـ Vercel)
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer font-bold text-[#0086BA]">
                <input
                  type="radio"
                  name="waMode"
                  checked={connectionMode === 'green_api'}
                  onChange={() => setConnectionMode('green_api')}
                />
                بوابة Green-API (إرسال آلي وجدولة عبر السحابة)
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="radio"
                  name="waMode"
                  checked={connectionMode === 'baileys'}
                  onChange={() => setConnectionMode('baileys')}
                />
                ربط مباشر Baileys (QR / رقم الهاتف)
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="radio"
                  name="waMode"
                  checked={connectionMode === 'webhook'}
                  onChange={() => setConnectionMode('webhook')}
                />
                بوابة HTTP Webhook خارجية أخرى
              </label>
            </div>
            {connectionMode === 'green_api' && (
              <div className="rounded-xl border border-sky-200 bg-sky-50/70 p-3 text-[11px] leading-relaxed text-sky-950 space-y-1">
                <div className="font-extrabold">الإعداد المفعل: بوابة Green-API</div>
                <div>
                  • يتم استخدام بيانات <span className="font-mono-num" dir="ltr">apiUrl / idInstance / apiTokenInstance</span> المدخلة بالأعلى لإرسال تقارير الغياب والتقارير الأسبوعية وجلب الجروبات ومسار{' '}
                  <span className="font-mono-num" dir="ltr">/api/cron/run</span> تلقائياً.
                </div>
              </div>
            )}
            {connectionMode === 'webhook' && (
              <div className="space-y-2.5 pt-1">
                <input
                  type="url"
                  dir="ltr"
                  placeholder="https://your-gateway.example/sendMessage"
                  value={webhookUrl}
                  onChange={(e) => setWebhookUrl(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-mono-num"
                />
                <input
                  type="password"
                  dir="ltr"
                  placeholder={
                    statusData?.settings.hasWebhookToken
                      ? 'الرمز محفوظ (اتركه فارغاً للإبقاء عليه)'
                      : 'Bearer Token / apiTokenInstance (اختياري)'
                  }
                  value={webhookToken}
                  onChange={(e) => setWebhookToken(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-mono-num"
                />
              </div>
            )}
          </div>

          <button
            type="submit"
            disabled={actionLoading === 'save'}
            className="w-full rounded-2xl bg-emerald-700 py-3 text-xs sm:text-sm font-bold text-white hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
          >
            {actionLoading === 'save' ? 'جاري الحفظ...' : 'حفظ إعدادات الواتساب والجدولة'}
          </button>
        </form>
      </div>

      {/* Step 3: Daily Absence & Student Weekly Reports via wa.me + Manual Triggers */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="rounded-3xl border border-slate-100 bg-white p-6 shadow-[0_8px_30px_-10px_rgba(15,23,42,0.05)] space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Send className="h-5 w-5 text-emerald-700" />
              <h3 className="text-base font-extrabold text-slate-900">إرسال فوري ومعاينة التقارير</h3>
            </div>
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-3 py-1 text-xs font-bold text-emerald-800">
              <Link2 className="h-3.5 w-3.5" />
              أولياء الأمور المربوطين: {linkedStudentsCount} / {activeStudentsCount}
            </span>
          </div>

          {/* Direct wa.me Daily Absence Card */}
          {waMeData?.dailyAbsence && (
            <div className="rounded-2xl border border-emerald-200 bg-emerald-50/50 p-4 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-extrabold text-emerald-950">
                    قائمة الغياب اليومي ({waMeData.dailyAbsence.date})
                  </div>
                  <div className="text-[11px] text-slate-600 mt-0.5">
                    حاضر: {waMeData.dailyAbsence.presentCount} · غائب / لم يحضر:{' '}
                    {waMeData.dailyAbsence.absentCount + waMeData.dailyAbsence.unmarkedCount}
                  </div>
                </div>
                <a
                  href={waMeData.dailyAbsence.waMeUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() =>
                    logWaMeQuickSendBackground({
                      jobType: 'daily_absence_group',
                      recipient: 'wa.me (قائمة الغياب اليومي)',
                      recipientName: 'قائمة الغياب اليومي',
                      messageBody: waMeData.dailyAbsence.message,
                    })
                  }
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#25D366] px-3.5 py-2 text-xs font-extrabold text-white shadow-2xs hover:bg-[#1FB857]"
                >
                  <MessageCircle className="h-3.5 w-3.5" />
                  إرسال واتساب
                </a>
              </div>
              {waMeData.dailyAbsence.absentStudents.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {waMeData.dailyAbsence.absentStudents.slice(0, 8).map((st) => (
                    <span
                      key={st.id}
                      className="rounded-lg border border-rose-200 bg-white px-2 py-0.5 text-[11px] font-bold text-rose-800"
                    >
                      {st.full_name}
                    </span>
                  ))}
                  {waMeData.dailyAbsence.absentStudents.length > 8 && (
                    <span className="text-[11px] font-bold text-slate-500">
                      +{waMeData.dailyAbsence.absentStudents.length - 8} آخرين
                    </span>
                  )}
                </div>
              )}
            </div>
          )}

          {!isWaMeActive && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <button
                type="button"
                disabled={actionLoading === 'daily_now'}
                onClick={handleSendDailyAbsenceNow}
                className="flex items-center justify-center gap-2 rounded-2xl border border-sky-200 bg-[#F0F9FF] py-3 px-4 text-xs font-extrabold text-[#0086BA] hover:bg-[#E1F4FD] disabled:opacity-50 cursor-pointer"
              >
                <Users className="h-4 w-4" />
                {actionLoading === 'daily_now' ? 'جاري الإرسال...' : 'إرسال غياب اليوم لجروب الشيخ آلياً'}
              </button>
              <button
                type="button"
                disabled={actionLoading === 'weekly_all'}
                onClick={() => handleSendWeeklyReportsNow()}
                className="flex items-center justify-center gap-2 rounded-2xl bg-[#00A8E8] py-3 px-4 text-xs font-extrabold text-white hover:bg-[#0094CD] disabled:opacity-50 cursor-pointer"
              >
                <FileText className="h-4 w-4" />
                {actionLoading === 'weekly_all' ? 'جاري الإرسال...' : 'إرسال التقارير الأسبوعية آلياً للجميع'}
              </button>
            </div>
          )}

          {/* Quick wa.me list per student */}
          <div className="rounded-2xl border border-slate-200 bg-[#F8FAFC] p-4 space-y-2.5">
            <div className="text-xs font-extrabold text-slate-800">
              إرسال التقرير الأسبوعي عبر رابط واتساب (wa.me) لكل طالب
            </div>
            <div className="max-h-56 overflow-y-auto divide-y divide-slate-200/70 rounded-xl border border-slate-200 bg-white">
              {students.length === 0 ? (
                <div className="p-4 text-center text-xs text-slate-500">لا يوجد طلاب مسجلون بعد.</div>
              ) : (
                students.map((st) => {
                  const rep = waMeData?.studentReports?.[st.id];
                  return (
                    <div key={st.id} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                      <div className="min-w-0">
                        <div className="font-bold text-slate-900 truncate">{st.full_name}</div>
                        <div className="text-[11px] text-slate-500 font-mono-num" dir="ltr">
                          {rep?.targetPhone
                            ? `+${rep.targetPhone}`
                            : st.parent_whatsapp || 'اختيار الرقم من واتساب'}
                        </div>
                      </div>
                      {rep?.waMeUrl && (
                        <a
                          href={rep.waMeUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={() =>
                            logWaMeQuickSendBackground({
                              jobType: 'weekly_parent_report',
                              recipient: rep.targetPhone || 'wa.me',
                              recipientName: st.full_name,
                              studentId: st.id,
                              messageBody: rep.message,
                            })
                          }
                          className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#25D366] px-2.5 py-1.5 text-[11px] font-extrabold text-white hover:bg-[#1FB857]"
                        >
                          <MessageCircle className="h-3.5 w-3.5" />
                          إرسال واتساب
                        </a>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Preview / Single student send */}
          <div className="rounded-2xl border border-slate-200 bg-[#F8FAFC] p-4 space-y-3">
            <div className="text-xs font-bold text-slate-800">معاينة أو إرسال التقرير الأسبوعي لطالب محدد</div>
            <div className="flex flex-col sm:flex-row gap-2">
              <select
                value={previewStudentId}
                onChange={(e) => setPreviewStudentId(e.target.value)}
                className="flex-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs"
              >
                <option value="">اختر طالباً للمعاينة أو الإرسال...</option>
                {students.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.full_name} ({s.student_code}) —{' '}
                    {s.parent_whatsapp_linked && s.parent_whatsapp
                      ? `${s.parent_relation || 'ولي الأمر'}: ${s.parent_whatsapp}`
                      : 'غير مربوط بواتساب ولي الأمر'}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={!previewStudentId || actionLoading === 'preview'}
                onClick={handlePreviewWeekly}
                className="rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
              >
                معاينة النص
              </button>
              {previewStudentId && waMeData?.studentReports?.[Number(previewStudentId)]?.waMeUrl && (
                <a
                  href={waMeData.studentReports[Number(previewStudentId)].waMeUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => {
                    const rep = waMeData.studentReports[Number(previewStudentId)];
                    logWaMeQuickSendBackground({
                      jobType: 'weekly_parent_report',
                      recipient: rep.targetPhone || 'wa.me',
                      recipientName: rep.studentName,
                      studentId: rep.studentId,
                      messageBody: rep.message,
                    });
                  }}
                  className="inline-flex items-center justify-center gap-1 rounded-xl bg-[#25D366] px-3.5 py-2 text-xs font-extrabold text-white hover:bg-[#1FB857]"
                >
                  <MessageCircle className="h-3.5 w-3.5" />
                  إرسال واتساب
                </a>
              )}
              {!isWaMeActive && (
                <button
                  type="button"
                  disabled={!previewStudentId || actionLoading === 'weekly_single'}
                  onClick={() => handleSendWeeklyReportsNow(Number(previewStudentId))}
                  className="rounded-xl bg-emerald-700 px-3.5 py-2 text-xs font-bold text-white hover:bg-emerald-800 disabled:opacity-40 cursor-pointer"
                >
                  إرسال آلي
                </button>
              )}
            </div>
            {previewText && (
              <pre className="whitespace-pre-wrap rounded-xl border border-slate-200 bg-white p-3.5 text-xs leading-relaxed text-slate-800 font-sans">
                {previewText}
              </pre>
            )}
          </div>
        </div>

        {/* Recent WhatsApp Message Log */}
        <div className="rounded-3xl border border-slate-100 bg-white p-6 shadow-[0_8px_30px_-10px_rgba(15,23,42,0.05)] space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-extrabold text-slate-900">سجل رسائل الواتساب المرسلة</h3>
            <span className="text-xs font-bold text-slate-500 font-mono-num">
              آخر {statusData?.logs.length || 0} رسالة
            </span>
          </div>

          {(statusData?.logs.length || 0) === 0 ? (
            <div className="rounded-2xl bg-[#F8FAFC] p-6 text-center text-xs text-slate-500">
              لم يتم إرسال رسائل واتساب بعد.
            </div>
          ) : (
            <div className="max-h-80 overflow-y-auto divide-y divide-slate-100 text-xs">
              {statusData?.logs.map((log) => (
                <div key={log.id} className="py-3 space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                          log.status === 'sent'
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-rose-100 text-rose-700'
                        }`}
                      >
                        {log.status === 'sent' ? 'تم الإرسال' : 'تعذر الإرسال'}
                      </span>
                      <span className="font-bold text-slate-900">
                        {log.job_type === 'daily_absence_group'
                          ? 'غياب يومي (جروب الشيخ)'
                          : log.job_type === 'student_instant_report'
                          ? 'تقرير تفصيلي فوري للطالب'
                          : log.job_type === 'weekly_parent_report'
                          ? 'تقرير أسبوعي لولي الأمر'
                          : 'قائمة اختيار / اختبار'}
                      </span>
                      {log.recipient_name && <span className="text-slate-600">· {log.recipient_name}</span>}
                    </div>
                    <span className="text-[11px] text-slate-400">{formatArabicDateTime(log.sent_at)}</span>
                  </div>
                  <div className="font-mono-num text-[11px] text-slate-500" dir="ltr">
                    {log.recipient}
                  </div>
                  {log.error_message && <div className="text-[11px] text-rose-600">{log.error_message}</div>}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
