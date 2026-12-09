import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Edit3,
  ExternalLink,
  FileText,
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
  X,
} from 'lucide-react';
import {
  apiRequest,
  formatArabicDateTime,
  formatCairo12HourTime,
  to12HourParts,
  to24Hour,
} from '../lib/api';
import {
  buildFallbackStudentWeeklyWaMe,
  logWaMeQuickSendBackground,
  normalizeWhatsAppPhoneClient,
} from '../lib/whatsappLinks';
import type { WaMeQuickSendPayload, WhatsAppGroupItem, WhatsAppStatusPayload } from '../types';

interface WhatsAppPanelProps {
  students: Array<{
    id: number;
    full_name: string;
    student_code: string;
    status: string;
    phone?: string | null;
    group_name?: string | null;
    is_khatem?: number;
    points_balance?: number;
    parent_whatsapp?: string | null;
    parent_relation?: string | null;
    parent_whatsapp_linked?: number;
    telegram_chat_id?: string | null;
    telegram_username?: string | null;
    telegram_linked_at?: string | null;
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
  const [greenApiPairingCode, setGreenApiPairingCode] = useState<string | null>(null);
  const [greenApiState, setGreenApiState] = useState<string | null>(null);
  const [greenApiConnectedPhone, setGreenApiConnectedPhone] = useState<string | null>(
    initialStatus?.settings.sheikh_phone || null
  );
  const statusDataRef = useRef<WhatsAppStatusPayload | null>(initialStatus);
  const autoCheckedGreenStateRef = useRef(false);

  const [previewStudentId, setPreviewStudentId] = useState<string>('');
  const [previewText, setPreviewText] = useState<string | null>(null);
  const [sendingSingleStudentId, setSendingSingleStudentId] = useState<number | null>(null);
  const [studentFilter, setStudentFilter] = useState<'all' | 'missing_phone'>('all');
  const [editingStudentPhoneId, setEditingStudentPhoneId] = useState<number | null>(null);
  const [editingPhoneValue, setEditingPhoneValue] = useState('');
  const [editingRelationValue, setEditingRelationValue] = useState('ولي الأمر');
  const [savingStudentPhone, setSavingStudentPhone] = useState(false);
  const [cronResultSummary, setCronResultSummary] = useState<string | null>(null);

  const [testPhone, setTestPhone] = useState('');
  const [testText, setTestText] = useState('رسالة تجريبية من منصة مكتب الشيخ محمد عمارة السعدني لتحفيظ القرآن الكريم.');

  const [telegramBotToken, setTelegramBotToken] = useState('');
  const [editingTelegramToken, setEditingTelegramToken] = useState(false);
  const [telegramSheikhChatId, setTelegramSheikhChatId] = useState(
    initialStatus?.settings.telegram_sheikh_chat_id || ''
  );
  const [telegramEnabled, setTelegramEnabled] = useState(
    initialStatus ? Boolean(initialStatus.settings.telegram_enabled) : false
  );
  const [telegramWebhookUrl, setTelegramWebhookUrl] = useState<string | null>(null);
  const [copiedBotLink, setCopiedBotLink] = useState(false);
  const [sendingTelegramStudentId, setSendingTelegramStudentId] = useState<number | null>(null);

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
      setTelegramSheikhChatId(data.settings.telegram_sheikh_chat_id || '');
      setTelegramEnabled(Boolean(data.settings.telegram_enabled));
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
          void apiRequest<{ ok: boolean; stateInstance: string; connectedPhone?: string | null }>(
            '/api/admin/whatsapp/green-api/state'
          )
            .then((stateRes) => {
              if (stateRes?.stateInstance) {
                setGreenApiState(stateRes.stateInstance);
              }
              if (stateRes?.connectedPhone) {
                setGreenApiConnectedPhone(stateRes.connectedPhone);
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

  // Poll Green-API instance state while QR code or pairing code is awaiting authorization
  useEffect(() => {
    if (!greenApiQrDataUrl && !greenApiPairingCode) return;
    const timer = window.setInterval(async () => {
      try {
        const res = await apiRequest<{ ok: boolean; stateInstance: string; connectedPhone?: string | null }>(
          '/api/admin/whatsapp/green-api/state'
        );
        setGreenApiState(res.stateInstance);
        if (res.connectedPhone) {
          setGreenApiConnectedPhone(res.connectedPhone);
        }
        if (res.stateInstance === 'authorized') {
          setGreenApiQrDataUrl(null);
          setGreenApiPairingCode(null);
          setNotice(
            res.connectedPhone
              ? `تم ربط رقم الواتساب الجديد (+${res.connectedPhone}) ببوابة Green-API بنجاح!`
              : 'تم ربط رقم الواتساب الجديد ببوابة Green-API بنجاح!'
          );
          await loadStatus(false);
          onChanged?.();
        }
      } catch {
        // Ignore transient polling error
      }
    }, 4000);
    return () => window.clearInterval(timer);
  }, [greenApiQrDataUrl, greenApiPairingCode, loadStatus, onChanged]);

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
      setConnectionMode('baileys');
      setGreenApiQrDataUrl(null);
      setGreenApiPairingCode(null);
      setNotice('تم بدء جلسة الربط المباشر — امسح رمز QR من تطبيق واتساب > الأجهزة المرتبطة.');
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
      const hasGreenInputs = Boolean(
        greenApiUrl.trim() &&
          greenApiInstanceId.trim() &&
          (greenApiToken.trim() || statusData?.settings.hasGreenApiToken)
      );
      const useGreenApi =
        connectionMode === 'green_api' ||
        (Boolean(runtime?.serverless) &&
          connectionMode !== 'baileys' &&
          (statusData?.settings.connection_mode === 'green_api' || hasGreenInputs));

      const res = await apiRequest<
        WhatsAppStatusPayload & {
          ok: boolean;
          mode?: string;
          pairingCode?: string | null;
          phone?: string;
        }
      >('/api/admin/whatsapp/pairing-code', {
        method: 'POST',
        body: JSON.stringify({
          phone: pairingPhone,
          mode: useGreenApi ? 'green_api' : 'baileys',
          ...(useGreenApi
            ? {
                green_api_url: greenApiUrl.trim(),
                green_api_instance_id: greenApiInstanceId.trim(),
                ...(greenApiToken.trim() ? { green_api_token: greenApiToken.trim() } : {}),
              }
            : {}),
        }),
      });
      setStatusData(res);
      if (res.mode === 'green_api') {
        setConnectionMode('green_api');
        setGreenApiQrDataUrl(null);
        setGreenApiState('notAuthorized');
        if (res.pairingCode) {
          setGreenApiPairingCode(res.pairingCode);
          await copyPairingCode(res.pairingCode);
          openMobileWhatsApp();
          setNotice(
            `تم تسجيل الخروج من الرقم السابق وتوليد كود ربط للرقم الجديد (+${res.phone || normalizeWhatsAppPhoneClient(pairingPhone)}) — أدخل الكود في واتساب > الأجهزة المرتبطة > ربط برقم الهاتف.`
          );
        }
        onChanged?.();
      } else {
        setConnectionMode('baileys');
        setGreenApiQrDataUrl(null);
        setGreenApiPairingCode(null);
        const code = res.runtime?.pairingCode;
        if (code) {
          await copyPairingCode(code);
          openMobileWhatsApp();
          setNotice(
            'تم توليد كود الربط المباشر ونسخه تلقائياً! سيصلك إشعار من واتساب على الموبايل — اضغط «ربط» وأدخل الكود، وبعدها ستصلك رسالة على الواتساب لاختيار جروب الطلاب.'
          );
        } else {
          setNotice('تم بدء الربط المباشر — يرجى المتابعة في تطبيق واتساب على الهاتف.');
        }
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

      void apiRequest<{ ok: boolean; stateInstance: string; connectedPhone?: string | null }>(
        '/api/admin/whatsapp/green-api/state'
      )
        .then((stateRes) => {
          if (stateRes?.stateInstance) {
            setGreenApiState(stateRes.stateInstance);
            if (stateRes.connectedPhone) {
              setGreenApiConnectedPhone(stateRes.connectedPhone);
            }
            setNotice(
              stateRes.stateInstance === 'authorized'
                ? `تم حفظ بيانات Green-API وتفعيلها${stateRes.connectedPhone ? ` (الرقم المربوط: +${stateRes.connectedPhone})` : ''} — جاهزة للإرسال التلقائي وجلب الجروبات.`
                : `تم حفظ بيانات Green-API وتفعيلها (الحالة الحالية: ${stateRes.stateInstance}). إذا لم يكن الرقم مربوطاً بعد، اضغط «تغيير الرقم / توليد QR جديد» أو اربط برقم الهاتف.`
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
      setGreenApiPairingCode(null);
      setGreenApiQrDataUrl(res.qrCodeDataUrl);
      setGreenApiState(res.stateInstance || 'notAuthorized');
      setNotice('تم تسجيل الخروج من الرقم السابق وتوليد رمز QR جديد — امسحه الآن من هاتفك الجديد مباشرة داخل الصفحة.');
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
      const res = await apiRequest<{ ok: boolean; stateInstance: string; connectedPhone?: string | null }>(
        '/api/admin/whatsapp/green-api/state'
      );
      setGreenApiState(res.stateInstance);
      if (res.connectedPhone) {
        setGreenApiConnectedPhone(res.connectedPhone);
      }
      if (res.stateInstance === 'authorized') {
        setGreenApiQrDataUrl(null);
        setGreenApiPairingCode(null);
        setNotice(
          res.connectedPhone
            ? `حالة Green-API: متصل ومفعل على الرقم +${res.connectedPhone} — جاهز للإرسال وجلب الجروبات.`
            : 'حالة Green-API: متصل ومفعل (authorized) — جاهز للإرسال وجلب الجروبات.'
        );
        await loadStatus(false);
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
      const hasEnteredGreen = Boolean(
        greenApiUrl.trim() &&
          greenApiInstanceId.trim() &&
          (greenApiToken.trim() || statusData?.settings.hasGreenApiToken)
      );
      if (connectionMode === 'green_api' || (connectionMode !== 'webhook' && connectionMode !== 'baileys' && hasEnteredGreen)) {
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
          setConnectionMode('green_api');
          statusDataRef.current = updated;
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
      const fetchedGroups = Array.isArray(res.groups) ? res.groups : [];
      setGroups(fetchedGroups);
      if (fetchedGroups.length > 0) {
        setNotice(
          `تم جلب ${fetchedGroups.length} مجموعة واتساب بنجاح — اختر الجروب المطلوب بالأسفل ثم اضغط حفظ.`
        );
      } else {
        let diagError: string | null = null;
        if (connectionMode === 'green_api' || hasEnteredGreen) {
          const stateRes = await apiRequest<{ ok: boolean; stateInstance: string; connectedPhone?: string | null }>(
            '/api/admin/whatsapp/green-api/state'
          ).catch(() => null);
          if (stateRes?.stateInstance) {
            setGreenApiState(stateRes.stateInstance);
            if (stateRes.connectedPhone) {
              setGreenApiConnectedPhone(stateRes.connectedPhone);
            }
            if (stateRes.stateInstance !== 'authorized') {
              diagError = `منشأة Green-API غير مربوطة برقم واتساب حالياً (الحالة: ${stateRes.stateInstance}). اضغط «تغيير الرقم / توليد QR جديد» وامسح الرمز لتظهر الجروبات.`;
            }
          }
        }
        if (diagError) {
          setError(diagError);
        } else {
          setNotice(
            'لم تعد البوابة أي جروبات بعد — تأكد من وجود جروب واحد على الأقل في تطبيق واتساب، أو أرسل رسالة في الجروب ثم أعد الضغط على «جلب جروبات الواتساب»، أو اكتب معرّف الجروب يدوياً.'
          );
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر جلب المجموعات.');
    } finally {
      setActionLoading(null);
    }
  };

  const handleRunScheduledCronNow = async () => {
    setActionLoading('cron_tick');
    setError(null);
    setNotice(null);
    setCronResultSummary(null);
    try {
      const res = await apiRequest<
        WhatsAppStatusPayload & {
          ok: boolean;
          whatsapp?: {
            cairoTime: string;
            canSend: boolean;
            skippedReason?: string;
            dailyAbsence?: { executed: boolean; skippedReason?: string; error?: string } | null;
            weeklyReports?: {
              executed: boolean;
              skippedReason?: string;
              sentCount: number;
              failedCount: number;
              errors?: Array<{ studentName: string; error: string }>;
            } | null;
          };
          telegram?: {
            enabled: boolean;
            configured: boolean;
            cairoTime: string;
            skippedReason?: string;
            dailyAbsence?: {
              executed: boolean;
              skippedReason?: string;
              sheikhSent: boolean;
              parentAlertsSent: number;
              failedCount: number;
              error?: string;
            } | null;
            weeklyReports?: {
              executed: boolean;
              skippedReason?: string;
              sentCount: number;
              failedCount: number;
              errors?: Array<{ studentName: string; error: string }>;
            } | null;
          };
        }
      >('/api/admin/whatsapp/cron-tick', { method: 'POST' });
      if (res.settings && res.runtime) {
        statusDataRef.current = res;
        setStatusData(res);
      }
      const w = res.whatsapp;
      const t = res.telegram;
      const summaryParts: string[] = [];

      if (w) {
        if (!w.canSend) {
          summaryParts.push(`واتساب: ${w.skippedReason || 'الوضع الحالي غير تلقائي'}`);
        } else {
          const dailyTxt = w.dailyAbsence?.executed
            ? 'الغياب اليومي: تم الإرسال ✓'
            : `الغياب اليومي: ${w.dailyAbsence?.error || w.dailyAbsence?.skippedReason || 'لم يُنفذ'}`;
          const firstWeeklyErr = w.weeklyReports?.errors?.[0];
          const weeklyTxt = w.weeklyReports?.executed
            ? `الأسبوعي: تم إرسال ${w.weeklyReports.sentCount}${
                w.weeklyReports.failedCount ? ` · فشل ${w.weeklyReports.failedCount}` : ''
              }`
            : firstWeeklyErr
            ? `الأسبوعي: فشل (${firstWeeklyErr.studentName}: ${firstWeeklyErr.error})`
            : `الأسبوعي: ${w.weeklyReports?.skippedReason || 'في انتظار الموعد'}`;
          summaryParts.push(`واتساب (${dailyTxt} | ${weeklyTxt})`);
        }
      }

      if (t) {
        if (!t.enabled || !t.configured) {
          summaryParts.push(`تليجرام: ${t.skippedReason || 'غير مفعل'}`);
        } else {
          const tgDaily = t.dailyAbsence?.executed
            ? `الغياب: تم (الشيخ: ${t.dailyAbsence.sheikhSent ? '✓' : '—'} · أولياء الأمور: ${t.dailyAbsence.parentAlertsSent})`
            : `الغياب: ${t.dailyAbsence?.error || t.dailyAbsence?.skippedReason || 'لم يُنفذ'}`;
          const tgWeekly = t.weeklyReports?.executed
            ? `الأسبوعي: تم إرسال ${t.weeklyReports.sentCount}${
                t.weeklyReports.failedCount ? ` · فشل ${t.weeklyReports.failedCount}` : ''
              }`
            : `الأسبوعي: ${t.weeklyReports?.skippedReason || 'في انتظار الموعد'}`;
          summaryParts.push(`تليجرام (${tgDaily} | ${tgWeekly})`);
        }
      }

      const fullSummary = summaryParts.length > 0 ? summaryParts.join(' — ') : 'تم فحص الجدولة بنجاح.';
      setCronResultSummary(fullSummary);

      const firstWaErr = w?.weeklyReports?.errors?.[0];
      const firstTgErr = t?.weeklyReports?.errors?.[0];
      if (w?.dailyAbsence?.error || firstWaErr || t?.dailyAbsence?.error || firstTgErr) {
        setError(
          w?.dailyAbsence?.error ||
            (firstWaErr ? `${firstWaErr.studentName}: ${firstWaErr.error}` : '') ||
            t?.dailyAbsence?.error ||
            (firstTgErr ? `${firstTgErr.studentName}: ${firstTgErr.error}` : '')
        );
      } else if (w && !w.canSend && (!t || !t.enabled || !t.configured)) {
        setError(w.skippedReason || 'الوضع الحالي لا يدعم الإرسال التلقائي.');
      } else {
        setNotice(fullSummary);
      }
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر فحص وتشغيل الجدولة.');
    } finally {
      setActionLoading(null);
    }
  };

  const handleSaveTelegramSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setActionLoading('telegram_setup');
    setError(null);
    setNotice(null);
    try {
      const trimmedToken = telegramBotToken.trim();
      if (!trimmedToken && !statusData?.settings.hasTelegramBotToken) {
        setError('يرجى إدخال TELEGRAM_BOT_TOKEN أولاً (من @BotFather على تليجرام).');
        return;
      }
      const res = await apiRequest<
        WhatsAppStatusPayload & {
          ok: boolean;
          botUsername: string;
          botLink: string;
          webhookUrl: string | null;
          webhookSet: boolean;
          webhookWarning?: string;
        }
      >('/api/admin/telegram/setup', {
        method: 'POST',
        body: JSON.stringify({
          ...(trimmedToken ? { telegram_bot_token: trimmedToken } : {}),
          telegram_sheikh_chat_id: telegramSheikhChatId.trim(),
          telegram_enabled: hasTelegramToken ? telegramEnabled : true,
        }),
      });
      setTelegramBotToken('');
      setEditingTelegramToken(false);
      if (!hasTelegramToken) {
        setTelegramEnabled(true);
      }
      setTelegramWebhookUrl(res.webhookUrl || null);
      statusDataRef.current = res;
      setStatusData(res);
      applySettingsDraft(res);
      if (res.webhookSet) {
        setNotice(
          `تم تفعيل بوت تليجرام (@${res.botUsername}) وربط Webhook بنجاح! شارك الرابط (${res.botLink}) مع أولياء الأمور.`
        );
      } else {
        setNotice(
          res.webhookWarning ||
            `تم التحقق من بوت تليجرام (@${res.botUsername}) وحفظه بنجاح.`
        );
      }
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تفعيل بوت تليجرام.');
    } finally {
      setActionLoading(null);
    }
  };

  const handleSendTelegramDailyAbsenceNow = async () => {
    setActionLoading('tg_daily_now');
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<
        WhatsAppStatusPayload & {
          ok: boolean;
          result: {
            executed: boolean;
            skippedReason?: string;
            sheikhSent: boolean;
            parentAlertsSent: number;
            failedCount: number;
            error?: string;
          };
        }
      >('/api/admin/telegram/send-daily-absence', { method: 'POST' });
      statusDataRef.current = res;
      setStatusData(res);
      const r = res.result;
      setNotice(
        `تم إرسال تنبيهات الغياب عبر تليجرام (الشيخ: ${r.sheikhSent ? 'تم الإرسال ✓' : 'غير مربوط'} · تنبيهات أولياء الأمور: ${r.parentAlertsSent}${
          r.failedCount ? ` · فشل: ${r.failedCount}` : ''
        }).`
      );
      if (r.failedCount > 0 && r.error) {
        setError(r.error);
      }
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إرسال تقارير الغياب على تليجرام.');
    } finally {
      setActionLoading(null);
    }
  };

  const handleSendTelegramWeeklyNow = async (singleStudentId?: number) => {
    setActionLoading(singleStudentId ? 'tg_weekly_single' : 'tg_weekly_all');
    if (singleStudentId) setSendingTelegramStudentId(singleStudentId);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<
        WhatsAppStatusPayload & {
          ok: boolean;
          result: {
            executed: boolean;
            skippedReason?: string;
            totalLinked: number;
            sentCount: number;
            failedCount: number;
            errors?: Array<{ studentName: string; error: string }>;
          };
        }
      >('/api/admin/telegram/send-weekly', {
        method: 'POST',
        body: JSON.stringify(singleStudentId ? { studentId: singleStudentId } : {}),
      });
      statusDataRef.current = res;
      setStatusData(res);
      const r = res.result;
      const firstErr = r.errors?.[0];
      if (r.sentCount === 0) {
        setError(
          firstErr
            ? `${firstErr.studentName}: ${firstErr.error}`
            : r.skippedReason || 'لا يوجد أولياء أمور مربوطون ببوت تليجرام بعد.'
        );
      } else {
        setNotice(
          `تم إرسال ${r.sentCount} تقرير أسبوعي على تليجرام بنجاح` +
            (r.failedCount ? ` · فشل ${r.failedCount}` : '')
        );
        if (r.failedCount > 0 && firstErr) {
          setError(`${firstErr.studentName}: ${firstErr.error}`);
        }
      }
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر الإرسال على تليجرام.');
    } finally {
      setActionLoading(null);
      setSendingTelegramStudentId(null);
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

  const ensureGreenApiActivatedIfNeeded = async () => {
    const hasEnteredGreen = Boolean(
      greenApiUrl.trim() &&
        greenApiInstanceId.trim() &&
        (greenApiToken.trim() || statusData?.settings.hasGreenApiToken)
    );
    if (!hasEnteredGreen) return;
    if (
      statusData?.settings.connection_mode === 'wa_me' ||
      greenApiToken.trim().length > 0 ||
      greenApiUrl.trim() !== (statusData?.settings.green_api_url || '').trim() ||
      greenApiInstanceId.trim() !== (statusData?.settings.green_api_instance_id || '').trim()
    ) {
      const updated = await apiRequest<WhatsAppStatusPayload & { ok: boolean }>(
        '/api/admin/whatsapp/settings',
        {
          method: 'PATCH',
          body: JSON.stringify({
            connection_mode: 'green_api',
            green_api_url: greenApiUrl.trim(),
            green_api_instance_id: greenApiInstanceId.trim(),
            ...(greenApiToken.trim() ? { green_api_token: greenApiToken.trim() } : {}),
          }),
        }
      );
      setGreenApiToken('');
      setEditingGreenToken(false);
      setConnectionMode('green_api');
      statusDataRef.current = updated;
      setStatusData(updated);
      applySettingsDraft(updated);
    }
  };

  const handleSendDailyAbsenceNow = async () => {
    setActionLoading('daily_now');
    setError(null);
    setNotice(null);
    try {
      await ensureGreenApiActivatedIfNeeded();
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
    if (singleStudentId) setSendingSingleStudentId(singleStudentId);
    setError(null);
    setNotice(null);
    try {
      await ensureGreenApiActivatedIfNeeded();
      const res = await apiRequest<
        WhatsAppStatusPayload & {
          ok: boolean;
          result: {
            executed?: boolean;
            skippedReason?: string;
            totalEligible?: number;
            sentCount: number;
            failedCount: number;
            skippedNoParent: number;
            errors?: Array<{ studentName: string; error: string }>;
          };
        }
      >('/api/admin/whatsapp/send-weekly-reports', {
        method: 'POST',
        body: JSON.stringify(singleStudentId ? { studentId: singleStudentId } : {}),
      });
      setStatusData(res);
      const r = res.result;
      const firstErr = r.errors?.[0];
      if (r.sentCount === 0) {
        const detailMsg = firstErr
          ? `لم يتم إرسال أي تقرير — ${firstErr.studentName}: ${firstErr.error}`
          : r.skippedReason ||
            `لم يتم إرسال أي تقرير (بدون رقم واتساب صالح: ${r.skippedNoParent}). تأكد من ربط أرقام أولياء الأمور أو الطلاب.`;
        setError(detailMsg);
      } else {
        setNotice(
          `تم إرسال ${r.sentCount} تقرير أسبوعي بنجاح` +
            (r.failedCount ? ` · فشل ${r.failedCount}` : '') +
            (r.skippedNoParent ? ` · بدون رقم صالح: ${r.skippedNoParent}` : '')
        );
        if (r.failedCount > 0 && firstErr) {
          setError(`فشل الإرسال لـ ${r.failedCount} طالب — أول سبب (${firstErr.studentName}): ${firstErr.error}`);
        }
      }
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إرسال التقارير الأسبوعية.');
    } finally {
      setActionLoading(null);
      setSendingSingleStudentId(null);
    }
  };

  const handleStartEditStudentPhone = (st: WhatsAppPanelProps['students'][number]) => {
    setEditingStudentPhoneId(st.id);
    setEditingPhoneValue(st.parent_whatsapp || st.phone || '');
    setEditingRelationValue(
      st.parent_relation && ['الأب', 'الأم', 'ولي الأمر'].includes(st.parent_relation)
        ? st.parent_relation
        : 'ولي الأمر'
    );
  };

  const handleSaveStudentParentPhone = async (studentId: number) => {
    setSavingStudentPhone(true);
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/admin/users/${studentId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          parentWhatsapp: editingPhoneValue.trim(),
          parentRelation: editingRelationValue,
        }),
      });
      setEditingStudentPhoneId(null);
      setNotice('تم حفظ رقم واتساب ولي الأمر بنجاح.');
      await loadStatus(false);
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ رقم واتساب ولي الأمر.');
    } finally {
      setSavingStudentPhone(false);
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
  const isDedicatedServer = runtime ? !runtime.serverless : false;
  const savedMode = statusData?.settings.connection_mode || (isDedicatedServer ? 'baileys' : 'wa_me');
  const isWaMeActive = savedMode === 'wa_me';
  const connState = runtime?.connectionState || 'disconnected';
  const isConnected = connState === 'connected';
  const activeSendingPhone = greenApiConnectedPhone || runtime?.connectedPhone || statusData?.settings.sheikh_phone || null;
  const hasSavedGreenCreds = Boolean(
    statusData?.settings.green_api_url &&
      statusData?.settings.green_api_instance_id &&
      statusData?.settings.hasGreenApiToken
  );
  const canUseAutoGateway = !isWaMeActive || hasSavedGreenCreds || connectionMode === 'green_api';
  const isGreenModeSelected = connectionMode === 'green_api' || savedMode === 'green_api';
  const displayedPairingCode = greenApiPairingCode || runtime?.pairingCode || null;
  const linkedStudentsCount =
    statusData?.parentStats?.linkedStudents ??
    students.filter((s) => Boolean(s.parent_whatsapp_linked && s.parent_whatsapp)).length;
  const reachableStudentsCount =
    statusData?.parentStats?.reachableStudents ??
    students.filter((s) => s.status === 'active' && Boolean(s.parent_whatsapp || s.phone)).length;
  const activeStudentsCount =
    statusData?.parentStats?.totalActiveStudents ?? students.filter((s) => s.status === 'active').length;
  const telegramLinkedCount =
    statusData?.parentStats?.telegramLinkedStudents ??
    students.filter((s) => s.status === 'active' && Boolean(s.telegram_chat_id)).length;
  const telegramBotUsername = statusData?.settings.telegram_bot_username || '';
  const telegramBotLink = telegramBotUsername ? `https://t.me/${telegramBotUsername}` : '';
  const hasTelegramToken = Boolean(statusData?.settings.hasTelegramBotToken);
  const isTelegramActive = Boolean(statusData?.settings.telegram_enabled && hasTelegramToken);

  const telegramBotCard = (
    <div className="rounded-3xl border border-sky-200 bg-gradient-to-l from-sky-50/80 via-white to-cyan-50/40 p-6 shadow-[0_8px_30px_-10px_rgba(15,23,42,0.05)] space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full bg-[#229ED9] px-3 py-0.5 text-[11px] font-extrabold text-white">
              بوت تليجرام التلقائي · مجاني 100% ويعمل على Vercel + Neon Postgres
            </span>
            {isTelegramActive && telegramBotUsername ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-3 py-0.5 text-[11px] font-extrabold text-emerald-800">
                <CheckCircle2 className="h-3.5 w-3.5" />
                مفعل (@{telegramBotUsername})
              </span>
            ) : (
              <span className="rounded-full bg-slate-100 px-3 py-0.5 text-[11px] font-extrabold text-slate-600">
                غير مفعل بعد
              </span>
            )}
            <span className="inline-flex items-center gap-1 rounded-full bg-sky-100 px-3 py-0.5 text-[11px] font-extrabold text-[#0077A8]">
              <Users className="h-3.5 w-3.5" />
              أولياء الأمور المربوطين على تليجرام: {telegramLinkedCount} / {activeStudentsCount}
            </span>
          </div>
          <h3 className="text-base font-extrabold text-slate-900">
            ربط بوت تليجرام (Telegram Bot) لإرسال تقارير الغياب والتقارير الأسبوعية تلقائياً
          </h3>
          <p className="text-xs text-slate-600 leading-relaxed max-w-3xl">
            أنشئ بوتاً من{' '}
            <span className="font-mono-num font-bold text-[#0077A8]" dir="ltr">
              @BotFather
            </span>{' '}
            وأدخل رمز التوكن بالأسفل ثم اضغط{' '}
            <strong className="text-slate-900">«حفظ وتفعيل Webhook البوت»</strong>. سيرسل النظام رابط البوت ليفتحه ولي الأمر ويضغط{' '}
            <span className="font-mono-num font-bold" dir="ltr">
              /start
            </span>{' '}
            ثم يشارك رقم هاتفه فتربطه المنصة بأبنائه تلقائياً.
          </p>
        </div>
      </div>

      <form onSubmit={handleSaveTelegramSetup} className="space-y-4">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <div>
            <div className="flex items-center justify-between gap-2 mb-1">
              <label className="block text-xs font-bold text-slate-700">
                توكن بوت تليجرام (TELEGRAM_BOT_TOKEN)
              </label>
              {hasTelegramToken && (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-extrabold text-emerald-800">
                  <CheckCircle2 className="h-3 w-3" />
                  محفوظ
                </span>
              )}
            </div>
            {hasTelegramToken && !editingTelegramToken ? (
              <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50/60 px-3 py-2">
                <span className="text-xs font-mono-num tracking-widest text-emerald-900 select-none" dir="ltr">
                  ••••••••••••••••••••••••••••
                </span>
                <button
                  type="button"
                  onClick={() => setEditingTelegramToken(true)}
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
                  placeholder="1234567890:AAHxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
                  value={telegramBotToken}
                  onChange={(e) => setTelegramBotToken(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-xs font-mono-num focus:border-[#229ED9] focus:outline-none"
                />
                {hasTelegramToken && (
                  <button
                    type="button"
                    onClick={() => {
                      setTelegramBotToken('');
                      setEditingTelegramToken(false);
                    }}
                    className="shrink-0 rounded-xl border border-slate-200 bg-white px-2.5 py-2.5 text-[11px] font-bold text-slate-600 hover:bg-slate-50 cursor-pointer"
                  >
                    إلغاء
                  </button>
                )}
              </div>
            )}
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">
              معرّف محادثة / جروب الشيخ على تليجرام (اختياري لملخص الغياب اليومي)
            </label>
            <input
              type="text"
              dir="ltr"
              placeholder="مثال: 123456789 أو -1001234567890 (أو يربط تلقائياً بمشاركة رقم الشيخ)"
              value={telegramSheikhChatId}
              onChange={(e) => setTelegramSheikhChatId(e.target.value)}
              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-xs font-mono-num focus:border-[#229ED9] focus:outline-none"
            />
          </div>
        </div>

        <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-700 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={telegramEnabled || !hasTelegramToken}
            onChange={(e) => setTelegramEnabled(e.target.checked)}
            className="h-4 w-4 accent-[#229ED9]"
          />
          <span>تفعيل الإرسال التلقائي عبر بوت تليجرام في المواعيد المجدولة</span>
        </label>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="submit"
            disabled={actionLoading === 'telegram_setup'}
            className="inline-flex items-center justify-center gap-2 rounded-2xl bg-[#229ED9] px-5 py-2.5 text-xs sm:text-sm font-extrabold text-white shadow-xs hover:bg-[#1C88BC] disabled:opacity-50 cursor-pointer"
          >
            {actionLoading === 'telegram_setup' ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Send className="h-4 w-4" />
            )}
            حفظ وتفعيل Webhook البوت
          </button>

          {hasTelegramToken && (
            <>
              <button
                type="button"
                disabled={actionLoading === 'tg_daily_now'}
                onClick={handleSendTelegramDailyAbsenceNow}
                className="inline-flex items-center justify-center gap-1.5 rounded-2xl border border-sky-200 bg-white px-4 py-2.5 text-xs font-extrabold text-[#0077A8] hover:bg-sky-50 disabled:opacity-50 cursor-pointer"
              >
                {actionLoading === 'tg_daily_now' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Users className="h-3.5 w-3.5" />
                )}
                إرسال غياب اليوم عبر تليجرام
              </button>
              <button
                type="button"
                disabled={actionLoading === 'tg_weekly_all'}
                onClick={() => handleSendTelegramWeeklyNow()}
                className="inline-flex items-center justify-center gap-1.5 rounded-2xl bg-emerald-700 px-4 py-2.5 text-xs font-extrabold text-white hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
              >
                {actionLoading === 'tg_weekly_all' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <FileText className="h-3.5 w-3.5" />
                )}
                إرسال التقارير الأسبوعية على تليجرام للجميع
              </button>
            </>
          )}
        </div>
      </form>

      {telegramBotLink && (
        <div className="rounded-2xl border border-emerald-200 bg-white p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <div className="text-xs font-extrabold text-emerald-950">
              رابط البوت المباشر لأولياء الأمور (انسخه وأرسله في جروب الواتساب):
            </div>
            <div className="font-mono-num text-sm font-extrabold text-[#0077A8] break-all" dir="ltr">
              {telegramBotLink}
            </div>
            <div className="text-[11px] text-slate-500">
              مسار الـ Webhook المربوط تلقائياً:{' '}
              <span className="font-mono-num" dir="ltr">
                {telegramWebhookUrl || `${window.location.origin}/api/telegram/webhook`}
              </span>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                navigator.clipboard?.writeText(telegramBotLink).catch(() => undefined);
                setCopiedBotLink(true);
                window.setTimeout(() => setCopiedBotLink(false), 2500);
              }}
              className="inline-flex items-center gap-1.5 rounded-xl border border-sky-200 bg-sky-50 px-3.5 py-2 text-xs font-extrabold text-[#0077A8] hover:bg-sky-100 cursor-pointer"
            >
              <Copy className="h-3.5 w-3.5" />
              {copiedBotLink ? 'تم نسخ الرابط ✓' : 'نسخ رابط البوت'}
            </button>
            <a
              href={telegramBotLink}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#229ED9] px-3.5 py-2 text-xs font-extrabold text-white hover:bg-[#1C88BC]"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              فتح البوت
            </a>
          </div>
        </div>
      )}
    </div>
  );

  const cloudGatewayCards = (
    <div className="space-y-6">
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
              {activeSendingPhone && (
                <span className="rounded-full bg-slate-100 px-3 py-0.5 text-[11px] font-extrabold text-slate-800 font-mono-num" dir="ltr">
                  الرقم المرسل: +{activeSendingPhone}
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
                onChange={(e) => {
                  setGreenApiUrl(e.target.value);
                  setConnectionMode('green_api');
                }}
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
                onChange={(e) => {
                  setGreenApiInstanceId(e.target.value);
                  setConnectionMode('green_api');
                }}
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
                    onChange={(e) => {
                      setGreenApiToken(e.target.value);
                      setConnectionMode('green_api');
                    }}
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
    </div>
  );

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
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-extrabold text-slate-900">
                  ربط واتساب فضيلة الشيخ والتقارير السريعة والتلقائية
                </h2>
                {isDedicatedServer && (
                  <span className="rounded-full bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 text-[11px] font-extrabold text-emerald-800">
                    سيرفر خاص متواصل · واتساب مدمج 100% بدون بوابات خارجية
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                {isDedicatedServer
                  ? 'اربط رقم فضيلة الشيخ مباشرة من داخل المنصة (كود ربط أو QR) وسيعمل الإرسال التلقائي للغياب اليومي وتقارير أولياء الأمور الأسبوعية ذاتياً على مدار 24 ساعة.'
                  : 'إرسال قائمة الغياب اليومي وتقارير الطلاب الأسبوعية عبر رابط واتساب المباشر (wa.me) مجاناً أو عبر الربط الآلي.'}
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
        {isWaMeActive && hasSavedGreenCreds && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950">
            <div className="font-bold leading-relaxed">
              بيانات بوابة Green-API محفوظة، لكن وضع الإرسال ما زال مضبوطاً على (wa.me) ولذلك لن يعمل الإرسال التلقائي بالجدولة حتى تفعّل بوابة Green-API.
            </div>
            <button
              type="button"
              disabled={actionLoading === 'green_save'}
              onClick={() => void handleSaveGreenApi()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-3.5 py-2 text-xs font-extrabold text-white hover:bg-emerald-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              تفعيل Green-API للإرسال التلقائي الآن
            </button>
          </div>
        )}
      </div>

      {telegramBotCard}

      {!isDedicatedServer && cloudGatewayCards}

      {/* Step 1: Link Sheikh WhatsApp */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="rounded-3xl border border-slate-100 bg-white p-6 shadow-[0_8px_30px_-10px_rgba(15,23,42,0.05)] space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <QrCode className="h-5 w-5 text-emerald-700" />
              <h3 className="text-base font-extrabold text-slate-900">
                1. تغيير / ربط رقم واتساب فضيلة الشيخ المرسل
              </h3>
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

          {activeSendingPhone && (
            <div className="rounded-2xl border border-emerald-200 bg-emerald-50/70 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-bold text-emerald-950">الرقم الحالي الذي يرسل الرسائل والتقارير:</span>
              <span className="font-mono-num font-extrabold text-emerald-800" dir="ltr">
                +{activeSendingPhone}
              </span>
            </div>
          )}

          {isGreenModeSelected ? (
            <div className="rounded-2xl border border-sky-200 bg-sky-50/70 p-3.5 text-xs text-sky-950 leading-relaxed space-y-1">
              <div className="font-extrabold">تغيير رقم الشيخ عبر بوابة Green-API (يعمل على Vercel مباشرة):</div>
              <div>
                أدخل رقم هاتف الشيخ الجديد بالأسفل واضغط «تغيير الرقم بكود ربط» ليصلك كود الربط على نفس الهاتف، أو اضغط «تغيير الرقم / توليد QR جديد» لمسح الرمز من الهاتف الجديد.
              </div>
            </div>
          ) : (
            runtime?.serverless && (
              <div className="rounded-2xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-950 leading-relaxed space-y-1">
                <div className="font-extrabold">ملاحظة الاستضافة السحابية (Vercel Serverless):</div>
                <div>
                  • الخيار المجاني والجاهز فوراً هنا هو <strong>وضع الإرسال السريع (wa.me)</strong> بالأعلى، أو <strong>بوابة Green-API</strong> لتغيير الرقم والإرسال الآلي.
                </div>
                <div>
                  • أما الربط المباشر عبر Baileys فيتطلب خادم Node.js متواصل مثل Render.
                </div>
              </div>
            )
          )}

          {isConnected && !isGreenModeSelected ? (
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
              {/* Primary One-Tap Mobile Linking / Number Switching Flow */}
              <form onSubmit={handlePairingCode} className="rounded-2xl border border-emerald-200 bg-emerald-50/40 p-4 space-y-3">
                <div>
                  <div className="text-xs font-extrabold text-emerald-950">
                    {isGreenModeSelected
                      ? 'تغيير رقم الشيخ بكود ربط على نفس الموبايل (Green-API)'
                      : 'الطريقة الأسرع: الربط المباشر من نفس الموبايل'}
                  </div>
                  <div className="text-[11px] text-slate-600 mt-0.5 leading-relaxed">
                    {isGreenModeSelected
                      ? 'اكتب رقم واتساب الشيخ الجديد واضغط الزر؛ سيتم تسجيل الخروج من الرقم السابق وتوليد كود من 8 أرقام تدخله في واتساب ← الأجهزة المرتبطة ← ربط برقم الهاتف.'
                      : 'اضغط ربط ليفتح الواتساب على موبايلك ويصلك إشعار «ربط جهاز»، وبمجرد إتمام الربط ستصلك رسالة داخل الواتساب لاختيار جروب الطلاب.'}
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
                    {isGreenModeSelected ? 'تغيير الرقم بكود ربط' : 'ربط واتساب الموبايل الآن'}
                  </button>
                </div>
                {displayedPairingCode && (
                  <div className="rounded-xl border border-emerald-200 bg-white p-3.5 text-center space-y-2.5">
                    <div className="text-[11px] font-semibold text-slate-600">
                      كود الربط (تم نسخه تلقائياً — أدخله في واتساب &larr; الأجهزة المرتبطة &larr; ربط جهاز &larr; الربط برقم الهاتف):
                    </div>
                    <div className="flex items-center justify-center gap-2">
                      <div className="font-mono-num text-2xl font-extrabold tracking-widest text-emerald-800 tabular-nums" dir="ltr">
                        {displayedPairingCode}
                      </div>
                      <button
                        type="button"
                        onClick={() => copyPairingCode(displayedPairingCode)}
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
                    disabled={actionLoading === 'qr' || actionLoading === 'green_qr'}
                    onClick={isGreenModeSelected ? handleGreenApiLogoutAndQr : handleStartQr}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-800 hover:bg-slate-100 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {actionLoading === 'qr' || actionLoading === 'green_qr' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <QrCode className="h-3.5 w-3.5 text-emerald-700" />
                    )}
                    {isGreenModeSelected ? 'تغيير الرقم / توليد QR جديد' : 'توليد رمز QR'}
                  </button>
                </div>

                {(greenApiQrDataUrl || runtime?.qrCodeDataUrl) && (
                  <div className="flex flex-col items-center justify-center rounded-2xl bg-white p-4 border border-slate-200">
                    <img
                      src={greenApiQrDataUrl || runtime?.qrCodeDataUrl || ''}
                      alt="WhatsApp QR Code"
                      className="h-52 w-52 rounded-xl border border-slate-100"
                    />
                    <span className="mt-2 text-[11px] font-semibold text-slate-500">
                      امسح الرمز من واتساب الشيخ الجديد خلال دقيقة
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

            {groups.length > 0 ? (
              <div className="space-y-2">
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
                  <option value="">اختر جروب الشيخ من القائمة ({groups.length} جروب)...</option>
                  {groups.map((g) => (
                    <option key={g.jid} value={g.jid}>
                      {g.name} {g.participantsCount > 0 ? `(${g.participantsCount} عضو)` : '(جروب واتساب)'}
                    </option>
                  ))}
                </select>
                <div className="max-h-40 overflow-y-auto space-y-1.5 rounded-xl border border-sky-200/80 bg-white p-2">
                  <div className="text-[11px] font-bold text-slate-500 px-1">
                    الجروبات المتاحة ({groups.length}) — اضغط لاختيار الجروب:
                  </div>
                  {groups.map((g) => {
                    const isSelected = selectedGroupJid === g.jid;
                    return (
                      <button
                        key={g.jid}
                        type="button"
                        onClick={() => {
                          setSelectedGroupJid(g.jid);
                          setSelectedGroupName(g.name);
                        }}
                        className={`w-full flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-right text-xs transition cursor-pointer ${
                          isSelected
                            ? 'border-emerald-400 bg-emerald-50 text-emerald-950 font-extrabold'
                            : 'border-slate-200 bg-slate-50/70 text-slate-800 hover:bg-sky-50'
                        }`}
                      >
                        <span className="truncate">{g.name}</span>
                        <span className="shrink-0 font-mono-num text-[10px] text-slate-500" dir="ltr">
                          {isSelected ? '✓ مختار · ' : ''}
                          {g.jid}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-sky-200 bg-white/70 px-3 py-2 text-[11px] text-slate-600">
                لم تظهر الجروبات بعد — اضغط زر <strong>«جلب جروبات الواتساب»</strong> بالأعلى لجلب كل جروباتك من الواتساب، أو اكتب معرّف الجروب بالأسفل.
              </div>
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
              {isDedicatedServer && (
                <label className="flex items-center gap-1.5 cursor-pointer font-bold text-emerald-800">
                  <input
                    type="radio"
                    name="waMode"
                    checked={connectionMode === 'baileys'}
                    onChange={() => setConnectionMode('baileys')}
                  />
                  ربط مباشر مدمج داخل السيرفر (Baileys — مجاني 100% وموصى به)
                </label>
              )}
              <label className="flex items-center gap-1.5 cursor-pointer font-bold text-emerald-800">
                <input
                  type="radio"
                  name="waMode"
                  checked={connectionMode === 'wa_me'}
                  onChange={() => setConnectionMode('wa_me')}
                />
                الإرسال السريع المباشر (wa.me — يدوي مجاني)
              </label>
              {!isDedicatedServer && (
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="radio"
                    name="waMode"
                    checked={connectionMode === 'baileys'}
                    onChange={() => setConnectionMode('baileys')}
                  />
                  ربط مباشر Baileys (QR / رقم الهاتف)
                </label>
              )}
              <label className="flex items-center gap-1.5 cursor-pointer font-bold text-[#0086BA]">
                <input
                  type="radio"
                  name="waMode"
                  checked={connectionMode === 'green_api'}
                  onChange={() => setConnectionMode('green_api')}
                />
                بوابة Green-API (اختياري)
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

          {cronResultSummary && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-[11px] font-bold text-slate-700 leading-relaxed">
              {cronResultSummary}
            </div>
          )}

          <div className="flex flex-col sm:flex-row gap-2.5">
            <button
              type="submit"
              disabled={actionLoading === 'save'}
              className="flex-1 rounded-2xl bg-emerald-700 py-3 px-4 text-xs sm:text-sm font-bold text-white hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
            >
              {actionLoading === 'save' ? 'جاري الحفظ...' : 'حفظ إعدادات الواتساب والجدولة'}
            </button>
            <button
              type="button"
              disabled={actionLoading === 'cron_tick'}
              onClick={handleRunScheduledCronNow}
              className="inline-flex items-center justify-center gap-1.5 rounded-2xl border border-sky-200 bg-[#F0F9FF] py-3 px-4 text-xs font-extrabold text-[#0077A8] hover:bg-[#E1F4FD] disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              {actionLoading === 'cron_tick' ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Clock className="h-4 w-4" />
              )}
              فحص وتنفيذ الجدولة الآن
            </button>
          </div>
        </form>
      </div>

      {/* Step 3: Daily Absence & Student Weekly Reports via wa.me + Manual Triggers */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="rounded-3xl border border-slate-100 bg-white p-6 shadow-[0_8px_30px_-10px_rgba(15,23,42,0.05)] space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Send className="h-5 w-5 text-emerald-700" />
              <h3 className="text-base font-extrabold text-slate-900">إرسال فوري ومعاينة التقارير</h3>
            </div>
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-3 py-1 text-xs font-bold text-emerald-800">
              <Link2 className="h-3.5 w-3.5" />
              أولياء الأمور المربوطين: {linkedStudentsCount} · متاح الإرسال: {reachableStudentsCount} / {activeStudentsCount}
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

          {canUseAutoGateway && (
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

          {/* Quick wa.me & automatic send list per student */}
          <div className="rounded-2xl border border-slate-200 bg-[#F8FAFC] p-4 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-extrabold text-slate-800">
                إرسال التقرير الأسبوعي لأولياء الأمور (ربط الرقم + إرسال آلي أو wa.me)
              </div>
              <div className="inline-flex rounded-xl border border-slate-200 bg-white p-0.5 text-[11px] font-bold">
                <button
                  type="button"
                  onClick={() => setStudentFilter('all')}
                  className={`rounded-lg px-2.5 py-1 cursor-pointer ${
                    studentFilter === 'all' ? 'bg-emerald-700 text-white' : 'text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  الكل ({students.length})
                </button>
                <button
                  type="button"
                  onClick={() => setStudentFilter('missing_phone')}
                  className={`rounded-lg px-2.5 py-1 cursor-pointer ${
                    studentFilter === 'missing_phone' ? 'bg-amber-600 text-white' : 'text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  بدون رقم ({students.filter((s) => !s.parent_whatsapp && !s.phone).length})
                </button>
              </div>
            </div>
            <div className="max-h-72 overflow-y-auto divide-y divide-slate-200/70 rounded-xl border border-slate-200 bg-white">
              {(() => {
                const visibleStudents =
                  studentFilter === 'missing_phone'
                    ? students.filter((s) => !s.parent_whatsapp && !s.phone)
                    : students;
                if (visibleStudents.length === 0) {
                  return (
                    <div className="p-4 text-center text-xs text-slate-500">
                      {studentFilter === 'missing_phone'
                        ? 'ما شاء الله، جميع الطلاب لديهم أرقام مسجلة!'
                        : 'لا يوجد طلاب مسجلون بعد.'}
                    </div>
                  );
                }
                return visibleStudents.map((st) => {
                  const serverRep = waMeData?.studentReports?.[st.id];
                  const fallbackRep = buildFallbackStudentWeeklyWaMe(st);
                  const rep = serverRep || {
                    studentId: st.id,
                    studentName: st.full_name,
                    studentCode: st.student_code,
                    targetPhone: fallbackRep.targetPhone,
                    phoneSource: st.parent_whatsapp
                      ? ('parent' as const)
                      : st.phone
                      ? ('student' as const)
                      : ('none' as const),
                    parentRelation: st.parent_relation || null,
                    message: fallbackRep.message,
                    waMeUrl: fallbackRep.waMeUrl,
                  };
                  const isEditingThis = editingStudentPhoneId === st.id;
                  const parentNorm = st.parent_whatsapp ? normalizeWhatsAppPhoneClient(st.parent_whatsapp) : '';
                  const studentNorm = st.phone ? normalizeWhatsAppPhoneClient(st.phone) : '';

                  return (
                    <div key={st.id} className="px-3 py-2.5 text-xs space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-bold text-slate-900 truncate flex flex-wrap items-center gap-1.5">
                            <span>{st.full_name}</span>
                            {st.telegram_chat_id ? (
                              <span className="inline-flex items-center gap-0.5 rounded-full bg-sky-100 px-2 py-0.5 text-[10px] font-extrabold text-[#0077A8]">
                                <CheckCircle2 className="h-2.5 w-2.5" />
                                تليجرام مربوط{st.telegram_username ? ` (${st.telegram_username})` : ''}
                              </span>
                            ) : (
                              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-500">
                                تليجرام غير مربوط
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] mt-0.5 flex flex-wrap items-center gap-1.5">
                            {parentNorm ? (
                              <span className="text-emerald-700 font-semibold font-mono-num" dir="ltr">
                                {st.parent_relation || 'ولي الأمر'}: +{parentNorm}
                              </span>
                            ) : studentNorm ? (
                              <span className="text-sky-700 font-semibold font-mono-num" dir="ltr">
                                رقم الطالب (بديل): +{studentNorm}
                              </span>
                            ) : (
                              <span className="text-amber-700 font-bold">بدون رقم ولي أمر أو طالب</span>
                            )}
                            <button
                              type="button"
                              onClick={() => handleStartEditStudentPhone(st)}
                              className="inline-flex items-center gap-0.5 rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-bold text-slate-700 hover:bg-slate-100 cursor-pointer"
                            >
                              <Edit3 className="h-2.5 w-2.5" />
                              {parentNorm ? 'تعديل الرقم' : 'ربط رقم ولي الأمر'}
                            </button>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={sendingTelegramStudentId === st.id || actionLoading === 'tg_weekly_single'}
                            onClick={() => handleSendTelegramWeeklyNow(st.id)}
                            title={
                              st.telegram_chat_id
                                ? 'إرسال التقرير المفصل فوراً عبر بوت تليجرام'
                                : 'اضغط للتجربة — يتطلب ربط ولي الأمر للبوت أولاً'
                            }
                            className="inline-flex items-center gap-1 rounded-lg bg-[#229ED9] px-2.5 py-1.5 text-[11px] font-extrabold text-white hover:bg-[#1C88BC] disabled:opacity-50 cursor-pointer"
                          >
                            {sendingTelegramStudentId === st.id ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Send className="h-3 w-3" />
                            )}
                            إرسال تليجرام
                          </button>
                          {canUseAutoGateway && rep.targetPhone && (
                            <button
                              type="button"
                              disabled={sendingSingleStudentId === st.id || actionLoading === 'weekly_single'}
                              onClick={() => handleSendWeeklyReportsNow(st.id)}
                              className="inline-flex items-center gap-1 rounded-lg bg-[#00A8E8] px-2.5 py-1.5 text-[11px] font-extrabold text-white hover:bg-[#0094CD] disabled:opacity-50 cursor-pointer"
                            >
                              {sendingSingleStudentId === st.id ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Send className="h-3 w-3" />
                              )}
                              إرسال آلي
                            </button>
                          )}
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
                            className="inline-flex items-center gap-1 rounded-lg bg-[#25D366] px-2.5 py-1.5 text-[11px] font-extrabold text-white hover:bg-[#1FB857]"
                          >
                            <MessageCircle className="h-3.5 w-3.5" />
                            إرسال واتساب
                          </a>
                        </div>
                      </div>

                      {isEditingThis && (
                        <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-sky-200 bg-sky-50/60 p-2">
                          <select
                            value={editingRelationValue}
                            onChange={(e) => setEditingRelationValue(e.target.value)}
                            className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[11px] font-bold"
                          >
                            <option value="ولي الأمر">ولي الأمر</option>
                            <option value="الأب">الأب</option>
                            <option value="الأم">الأم</option>
                          </select>
                          <input
                            type="tel"
                            dir="ltr"
                            placeholder="01012345678"
                            value={editingPhoneValue}
                            onChange={(e) => setEditingPhoneValue(e.target.value)}
                            className="flex-1 min-w-[130px] rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-mono-num"
                          />
                          <button
                            type="button"
                            disabled={savingStudentPhone}
                            onClick={() => handleSaveStudentParentPhone(st.id)}
                            className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
                          >
                            <Check className="h-3 w-3" />
                            حفظ
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingStudentPhoneId(null)}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[11px] font-bold text-slate-600 hover:bg-slate-100 cursor-pointer"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      )}
                    </div>
                  );
                });
              })()}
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
                    {s.parent_whatsapp
                      ? `${s.parent_relation || 'ولي الأمر'}: ${s.parent_whatsapp}`
                      : s.phone
                      ? `رقم الطالب: ${s.phone}`
                      : 'غير مربوط برقم واتساب'}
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
              {previewStudentId && (() => {
                const selectedSt = students.find((s) => s.id === Number(previewStudentId));
                const rep =
                  waMeData?.studentReports?.[Number(previewStudentId)] ||
                  (selectedSt ? buildFallbackStudentWeeklyWaMe(selectedSt) : null);
                if (!rep?.waMeUrl) return null;
                return (
                  <a
                    href={rep.waMeUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => {
                      logWaMeQuickSendBackground({
                        jobType: 'weekly_parent_report',
                        recipient: rep.targetPhone || 'wa.me',
                        recipientName: selectedSt?.full_name || 'طالب',
                        studentId: Number(previewStudentId),
                        messageBody: rep.message,
                      });
                    }}
                    className="inline-flex items-center justify-center gap-1 rounded-xl bg-[#25D366] px-3.5 py-2 text-xs font-extrabold text-white hover:bg-[#1FB857]"
                  >
                    <MessageCircle className="h-3.5 w-3.5" />
                    إرسال واتساب
                  </a>
                );
              })()}
              {canUseAutoGateway && (
                <button
                  type="button"
                  disabled={!previewStudentId || actionLoading === 'weekly_single'}
                  onClick={() => handleSendWeeklyReportsNow(Number(previewStudentId))}
                  className="rounded-xl bg-emerald-700 px-3.5 py-2 text-xs font-bold text-white hover:bg-emerald-800 disabled:opacity-40 cursor-pointer"
                >
                  إرسال آلي
                </button>
              )}
              <button
                type="button"
                disabled={!previewStudentId || actionLoading === 'tg_weekly_single'}
                onClick={() => handleSendTelegramWeeklyNow(Number(previewStudentId))}
                className="inline-flex items-center justify-center gap-1 rounded-xl bg-[#229ED9] px-3.5 py-2 text-xs font-bold text-white hover:bg-[#1C88BC] disabled:opacity-40 cursor-pointer"
              >
                <Send className="h-3.5 w-3.5" />
                إرسال تليجرام
              </button>
            </div>
            {previewText && (
              <pre className="whitespace-pre-wrap rounded-xl border border-slate-200 bg-white p-3.5 text-xs leading-relaxed text-slate-800 font-sans">
                {previewText}
              </pre>
            )}
          </div>
        </div>

        {/* Recent WhatsApp & Telegram Message Log */}
        <div className="rounded-3xl border border-slate-100 bg-white p-6 shadow-[0_8px_30px_-10px_rgba(15,23,42,0.05)] space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-extrabold text-slate-900">سجل رسائل الواتساب وتليجرام المرسلة</h3>
            <span className="text-xs font-bold text-slate-500 font-mono-num">
              آخر {statusData?.logs.length || 0} رسالة
            </span>
          </div>

          {(statusData?.logs.length || 0) === 0 ? (
            <div className="rounded-2xl bg-[#F8FAFC] p-6 text-center text-xs text-slate-500">
              لم يتم إرسال رسائل بعد.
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
                          ? 'تقرير تفصيلي فوري للطالب (واتساب)'
                          : log.job_type === 'weekly_parent_report'
                          ? 'تقرير أسبوعي لولي الأمر (واتساب)'
                          : log.job_type === 'telegram_daily_absence_group'
                          ? 'غياب يومي للشيخ (تليجرام)'
                          : log.job_type === 'telegram_daily_absence_parent'
                          ? 'تنبيه غياب لولي الأمر (تليجرام)'
                          : log.job_type === 'telegram_weekly_parent_report'
                          ? 'تقرير أسبوعي لولي الأمر (تليجرام)'
                          : log.job_type === 'telegram_student_instant_report'
                          ? 'تقرير فوري للطالب (تليجرام)'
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

      {isDedicatedServer && (
        <details className="rounded-3xl border border-slate-200 bg-slate-50/70 p-4 shadow-[0_4px_20px_-10px_rgba(15,23,42,0.04)]">
          <summary className="cursor-pointer select-none text-xs font-extrabold text-slate-700 hover:text-slate-900">
            بوابات استضافة سحابية إضافية (Vercel / Green-API / wa.me) — غير مطلوبة على السيرفر الخاص
          </summary>
          <div className="mt-4">{cloudGatewayCards}</div>
        </details>
      )}
    </div>
  );
};
