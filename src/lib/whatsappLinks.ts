import { apiRequest } from './api';

const ARABIC_DIGIT_MAP: Record<string, string> = {
  '٠': '0',
  '١': '1',
  '٢': '2',
  '٣': '3',
  '٤': '4',
  '٥': '5',
  '٦': '6',
  '٧': '7',
  '٨': '8',
  '٩': '9',
  '۰': '0',
  '۱': '1',
  '۲': '2',
  '۳': '3',
  '۴': '4',
  '۵': '5',
  '۶': '6',
  '۷': '7',
  '۸': '8',
  '۹': '9',
};

export function normalizeWhatsAppPhoneClient(raw: string | null | undefined): string {
  const converted = String(raw || '').replace(/[٠-٩۰-۹]/g, (ch) => ARABIC_DIGIT_MAP[ch] ?? ch);
  let digits = converted.replace(/[^\d]/g, '');
  if (!digits || /^0+$/.test(digits)) return '';
  if (digits.startsWith('00')) {
    digits = digits.slice(2);
  }
  if (/^2001[0125]\d{8}$/.test(digits)) {
    digits = `2${digits.slice(2)}`;
  }
  if (/^01[0125]\d{8}$/.test(digits)) {
    digits = `2${digits}`;
  } else if (/^1[0125]\d{8}$/.test(digits)) {
    digits = `20${digits}`;
  }
  return digits;
}

export function buildWaMeUrlClient(phone: string | null | undefined, message: string): string {
  const clean = normalizeWhatsAppPhoneClient(phone);
  const encoded = encodeURIComponent(message);
  if (/^\d{10,15}$/.test(clean)) {
    return `https://wa.me/${clean}?text=${encoded}`;
  }
  return `https://wa.me/?text=${encoded}`;
}

export function buildFallbackDailyAbsenceWaMe(params: {
  todayCairo: string;
  students: Array<{
    id: number;
    student_code: string;
    full_name: string;
    group_name?: string | null;
    status: string;
    must_attend?: number;
  }>;
  todayAttendance: Array<{ student_id: number; status: string }>;
  holidayTitle?: string | null;
}): { message: string; waMeUrl: string; absentCount: number; presentCount: number } {
  const attMap = new Map<number, string>(params.todayAttendance.map((a) => [a.student_id, a.status]));
  const activeMustAttend = params.students.filter(
    (s) => s.status === 'active' && (s.must_attend === undefined || Number(s.must_attend) === 1)
  );
  const absentList: Array<{
    id: number;
    student_code: string;
    full_name: string;
    group_name?: string | null;
    tag: string;
  }> = [];
  let presentCount = 0;
  let excusedCount = 0;

  for (const st of activeMustAttend) {
    const status = attMap.get(st.id);
    if (status === 'absent') {
      absentList.push({ ...st, tag: 'غائب مسجل' });
    } else if (status === 'present') {
      presentCount++;
    } else if (status === 'excused') {
      excusedCount++;
    } else {
      absentList.push({ ...st, tag: 'لم يحضر بعد' });
    }
  }

  const dayLabel = new Intl.DateTimeFormat('ar-EG', {
    timeZone: 'Africa/Cairo',
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  }).format(new Date());

  const lines: string[] = [
    `🕌 *مكتب الشيخ محمد عمارة السعدني لتحفيظ القرآن الكريم*`,
    `📋 *تقرير الغياب اليومي*`,
    `📅 ${dayLabel} (${params.todayCairo})`,
    params.holidayTitle ? `⚠️ ملاحظة: اليوم مسجل كعطلة رسمية (${params.holidayTitle})` : '',
    ``,
    `📊 *ملخص الحضور:*`,
    `• إجمالي الطلاب الملتزمين: ${activeMustAttend.length}`,
    `• الحاضرون: ${presentCount}`,
    `• غياب بعذر: ${excusedCount}`,
    `• *الغائبون / لم يحضروا حتى الآن: ${absentList.length}*`,
    ``,
  ].filter((l) => l !== '');

  if (absentList.length === 0) {
    lines.push('✅ *ما شاء الله! جميع الطلاب حضروا اليوم ولا توجد أي حالات غياب.*');
  } else {
    lines.push('📌 *قائمة الطلاب الغائبين اليوم:*');
    absentList.forEach((st, idx) => {
      lines.push(
        `${idx + 1}. *${st.full_name}* (${st.student_code}) — ${st.group_name || 'بدون حلقة'} [${st.tag}]`
      );
    });
  }

  const message = lines.join('\n');
  return {
    message,
    waMeUrl: buildWaMeUrlClient(null, message),
    absentCount: absentList.length,
    presentCount,
  };
}

export function buildFallbackStudentWeeklyWaMe(student: {
  id: number;
  full_name: string;
  student_code: string;
  phone?: string | null;
  parent_whatsapp?: string | null;
  parent_relation?: string | null;
  group_name?: string | null;
  is_khatem?: number;
  points_balance?: number;
}): { message: string; waMeUrl: string; targetPhone: string } {
  const greetingTitle =
    student.parent_relation === 'الطالب نفسه'
      ? `الطالب الفاضل / ${student.full_name}`
      : student.parent_relation === 'الأم'
      ? 'الأم الفاضلة / والدة الطالب'
      : student.parent_relation === 'الأب'
      ? 'الأب الفاضل / والد الطالب'
      : 'ولي أمر الطالب الفاضل';

  const message = [
    `🕌 *مكتب الشيخ محمد عمارة السعدني لتحفيظ القرآن الكريم*`,
    `📑 *التقرير الأسبوعي لمتابعة الطالب*`,
    ``,
    `السلام عليكم ورحمة الله وبركاته، ${greetingTitle}:`,
    `👤 *الطالب:* ${student.full_name} (${student.student_code})`,
    `📖 *المسار:* ${student.is_khatem ? 'خاتم للقرآن الكريم (ماضي)' : 'حفظ ومراجعة (ماضي ولوح)'}`,
    `📚 *الحلقة:* ${student.group_name || 'غير محددة'}`,
    `⭐ *الرصيد الحالي للنقاط:* *${Number(student.points_balance || 0)} نقطة*`,
    ``,
    `نسأل الله أن يبارك في الطالب ويجعله من أهل القرآن وخاصته 🌿`,
    `— إدارة مكتب الشيخ محمد عمارة السعدني`,
  ].join('\n');

  const rawTarget = student.parent_whatsapp || student.phone || '';
  const targetPhone = normalizeWhatsAppPhoneClient(rawTarget);
  return {
    message,
    targetPhone,
    waMeUrl: buildWaMeUrlClient(targetPhone, message),
  };
}

export function logWaMeQuickSendBackground(params: {
  jobType: 'daily_absence_group' | 'weekly_parent_report';
  recipient: string;
  recipientName: string;
  studentId?: number | null;
  messageBody: string;
}): void {
  apiRequest('/api/admin/whatsapp/log-wa-me', {
    method: 'POST',
    keepalive: true,
    body: JSON.stringify(params),
  }).catch(() => undefined);
}
