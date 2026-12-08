import crypto from 'node:crypto';
import { GoogleGenAI, ThinkingLevel, Type, type Content, type FunctionDeclaration } from '@google/genai';
import { db, logAudit, logTechnical } from './db.ts';
import { createNotification, markStudentAttendance } from './pointsAndAttendance.ts';
import { getAcademyDateString, hashSecret, normalizePhone } from './security.ts';

function getApiKey(): string | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') return null;
  return apiKey;
}

let cachedAi: GoogleGenAI | null = null;
let cachedTtsAi: GoogleGenAI | null = null;

function getAiClient(): GoogleGenAI | null {
  const apiKey = getApiKey();
  if (!apiKey) return null;
  if (!cachedAi) {
    cachedAi = new GoogleGenAI({
      apiKey,
      httpOptions: {
        timeout: 45_000,
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedAi;
}

function getTtsClient(): GoogleGenAI | null {
  const apiKey = getApiKey();
  if (!apiKey) return null;
  if (!cachedTtsAi) {
    // speechMetadata and speechConfig require v1beta (SDK 3.0+ defaults to v1).
    cachedTtsAi = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        timeout: 45_000,
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedTtsAi;
}

export interface ExecutedAIAction {
  tool: string;
  label: string;
  ok: boolean;
  summary: string;
}

export interface AIChatHistoryItem {
  role: 'user' | 'assistant';
  text: string;
}

function addDaysToDateStr(dateStr: string, days: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!m) {
    return new Date(Date.now() + days * 86400_000).toISOString().slice(0, 10);
  }
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days));
  return dt.toISOString().slice(0, 10);
}

async function resolveStudent(identifier: string | number | undefined) {
  if (identifier === undefined || identifier === null) return null;
  const raw = String(identifier).trim();
  if (!raw) return null;
  if (/^\d+$/.test(raw)) {
    const byId = await db.get<{
      id: number;
      student_code: string;
      full_name: string;
      username: string;
      status: string;
      group_id: number | null;
      is_khatem: number;
    }>("SELECT id, student_code, full_name, username, status, group_id, is_khatem FROM users WHERE id = ? AND role = 'student'", Number(raw));
    if (byId) return byId;
  }
  const exact = await db.get<{
    id: number;
    student_code: string;
    full_name: string;
    username: string;
    status: string;
    group_id: number | null;
    is_khatem: number;
  }>(
    "SELECT id, student_code, full_name, username, status, group_id, is_khatem FROM users WHERE role = 'student' AND (LOWER(student_code) = LOWER(?) OR LOWER(username) = LOWER(?) OR full_name = ?)",
    raw,
    raw,
    raw
  );
  if (exact) return exact;
  return await db.get<{
    id: number;
    student_code: string;
    full_name: string;
    username: string;
    status: string;
    group_id: number | null;
    is_khatem: number;
  }>(
    "SELECT id, student_code, full_name, username, status, group_id, is_khatem FROM users WHERE role = 'student' AND full_name LIKE ? ORDER BY id ASC LIMIT 1",
    `%${raw}%`
  );
}

async function resolveTeacher(identifier: string | number | undefined) {
  if (identifier === undefined || identifier === null) return null;
  const raw = String(identifier).trim();
  if (!raw) return null;
  if (/^\d+$/.test(raw)) {
    const byId = await db.get<{
      id: number;
      full_name: string;
      username: string;
      status: string;
      specialization: string | null;
    }>("SELECT id, full_name, username, status, specialization FROM users WHERE id = ? AND role = 'teacher'", Number(raw));
    if (byId) return byId;
  }
  const exact = await db.get<{
    id: number;
    full_name: string;
    username: string;
    status: string;
    specialization: string | null;
  }>(
    "SELECT id, full_name, username, status, specialization FROM users WHERE role = 'teacher' AND (LOWER(username) = LOWER(?) OR full_name = ?)",
    raw,
    raw
  );
  if (exact) return exact;
  return await db.get<{
    id: number;
    full_name: string;
    username: string;
    status: string;
    specialization: string | null;
  }>(
    "SELECT id, full_name, username, status, specialization FROM users WHERE role = 'teacher' AND full_name LIKE ? ORDER BY id ASC LIMIT 1",
    `%${raw}%`
  );
}

async function resolveGroup(identifier: string | number | undefined) {
  if (identifier === undefined || identifier === null) return null;
  const raw = String(identifier).trim();
  if (!raw) return null;
  if (/^\d+$/.test(raw)) {
    const byId = await db.get<{ id: number; name: string }>('SELECT id, name FROM groups WHERE id = ?', Number(raw));
    if (byId) return byId;
  }
  return await db.get<{ id: number; name: string }>('SELECT id, name FROM groups WHERE name LIKE ? LIMIT 1', `%${raw}%`);
}

async function generateUniqueUsername(prefix: 'tch' | 'std'): Promise<string> {
  for (let i = 0; i < 20; i++) {
    const num = crypto.randomInt(100000, 999999);
    const candidate = `${prefix}_${num}`;
    const exists = await db.get('SELECT id FROM users WHERE username = ?', candidate);
    if (!exists) return candidate;
  }
  return `${prefix}_${Date.now().toString().slice(-6)}`;
}

async function generateUniqueStudentCode(): Promise<string> {
  const row = await db.get<{ c: number }>("SELECT COUNT(*) as c FROM users WHERE role = 'student'");
  const count = Number(row?.c || 0);
  let seq = 1001 + count;
  for (let i = 0; i < 50; i++) {
    const code = `STD-${seq + i}`;
    const exists = await db.get('SELECT id FROM users WHERE student_code = ?', code);
    if (!exists) return code;
  }
  return `STD-${Date.now().toString().slice(-5)}`;
}

const SHEIKH_TOOL_DECLARATIONS: FunctionDeclaration[] = [
  {
    name: 'get_platform_snapshot',
    description: 'جلب أحدث حالة للمنصة: الإعدادات، قائمة الطلاب مع رصيدهم وحضورهم اليوم، قائمة المعلمين، الحلقات، العطلات، وطلبات الجوائز.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        includePendingWirds: {
          type: Type.BOOLEAN,
          description: 'تضمين الأوراد المعلقة (الماضي واللوح) للطلاب',
        },
      },
    },
  },
  {
    name: 'update_platform_settings',
    description: 'تحديث أي من إعدادات المنصة العامة أو إعدادات النقاط أو التسجيل أو الصيانة أو صلاحيات الذكاء الاصطناعي بأمر الشيخ.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        academy_name: { type: Type.STRING, description: 'اسم المنصة' },
        daily_memorization_points: { type: Type.INTEGER, description: 'نقاط الحفظ اليومي' },
        repetition_deduction_points: { type: Type.INTEGER, description: 'خصم التكرار المعتمد' },
        absence_deduction_points: { type: Type.INTEGER, description: 'خصم الغياب المؤكد' },
        student_registration_open: { type: Type.BOOLEAN, description: 'فتح أو إغلاق تسجيل الطلاب الجدد' },
        teacher_registration_open: { type: Type.BOOLEAN, description: 'فتح أو إغلاق تسجيل المعلمين الجدد' },
        ai_enabled: { type: Type.BOOLEAN, description: 'تفعيل أو إيقاف المساعد الذكي' },
        ai_allow_points_modification: { type: Type.BOOLEAN, description: 'السماح بتعديل النقاط عبر المساعد' },
        ai_allow_admin_operations: { type: Type.BOOLEAN, description: 'السماح بالعمليات الإدارية عبر المساعد' },
        ai_system_rules: { type: Type.STRING, description: 'القواعد والتعليمات الموجهة للمساعد الذكي' },
        maintenance_mode: { type: Type.BOOLEAN, description: 'تفعيل أو إيقاف وضع الصيانة' },
      },
    },
  },
  {
    name: 'create_student',
    description: 'إضافة حساب طالب جديد وتفعيله فوراً في المنصة.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        fullName: { type: Type.STRING, description: 'الاسم الكامل للطالب' },
        phone: { type: Type.STRING, description: 'رقم هاتف الطالب أو ولي الأمر' },
        password: { type: Type.STRING, description: 'كلمة المرور (6 أحرف على الأقل)' },
        age: { type: Type.INTEGER, description: 'عمر الطالب' },
        isKhatem: { type: Type.BOOLEAN, description: 'هل الطالب خاتم للقرآن الكريم (ماضي فقط) أم غير خاتم' },
        groupNameOrId: { type: Type.STRING, description: 'اسم الحلقة أو رقمها (اختياري)' },
      },
      required: ['fullName', 'phone', 'password'],
    },
  },
  {
    name: 'update_student',
    description: 'تعديل بيانات طالب أو تفعيله أو إيقافه أو تغيير حالته (خاتم/غير خاتم) أو نقله لحلقة أخرى.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        studentIdentifier: { type: Type.STRING, description: 'اسم الطالب أو كوده (STD-...) أو معرفه الرقمي' },
        fullName: { type: Type.STRING },
        phone: { type: Type.STRING },
        age: { type: Type.INTEGER },
        status: { type: Type.STRING, description: 'active أو suspended' },
        isKhatem: { type: Type.BOOLEAN },
        mustAttend: { type: Type.BOOLEAN },
        groupNameOrId: { type: Type.STRING, description: 'اسم الحلقة أو رقمها، أو none لإزالة الحلقة' },
      },
      required: ['studentIdentifier'],
    },
  },
  {
    name: 'delete_student',
    description: 'حذف حساب طالب نهائياً من المنصة بأمر الشيخ.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        studentIdentifier: { type: Type.STRING, description: 'اسم الطالب أو كوده أو معرفه' },
      },
      required: ['studentIdentifier'],
    },
  },
  {
    name: 'adjust_student_points',
    description: 'إضافة أو خصم نقاط لطالب معين مع تسجيل السبب في دفتر النقاط.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        studentIdentifier: { type: Type.STRING, description: 'اسم الطالب أو كوده أو معرفه' },
        amount: { type: Type.INTEGER, description: 'عدد النقاط (موجب للإضافة، سالب للخصم)' },
        reason: { type: Type.STRING, description: 'سبب التعديل' },
        category: { type: Type.STRING, description: 'reward أو admin_adjustment أو memorization أو repetition_deduction' },
      },
      required: ['studentIdentifier', 'amount', 'reason'],
    },
  },
  {
    name: 'mark_student_attendance',
    description: 'تسجيل أو تصحيح حضور أو غياب أو عذر لطالب (الغياب يخصم 20 نقطة تلقائياً والحضور/بعذر يستردها إن كان مخصوماً).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        studentIdentifier: { type: Type.STRING, description: 'اسم الطالب أو كوده أو معرفه' },
        status: { type: Type.STRING, description: 'present أو absent أو excused' },
        attendanceDate: { type: Type.STRING, description: 'التاريخ YYYY-MM-DD (افتراضياً اليوم الدراسي الحالي)' },
        reason: { type: Type.STRING, description: 'ملاحظة أو سبب (اختياري)' },
      },
      required: ['studentIdentifier', 'status'],
    },
  },
  {
    name: 'assign_student_wird',
    description: 'تحديد ماضي أو لوح جديد لطالب للتسميع (الطالب الخاتم ماضي فقط).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        studentIdentifier: { type: Type.STRING, description: 'اسم الطالب أو كوده أو معرفه' },
        wirdType: { type: Type.STRING, description: 'madi للماضي أو lawh للوح' },
        contentTitle: { type: Type.STRING, description: 'مقدار الماضي أو اللوح (مثال: سورة يس كاملة أو البقرة 1-50)' },
        notes: { type: Type.STRING, description: 'ملاحظات (اختياري)' },
        targetDate: { type: Type.STRING, description: 'موعد التسميع YYYY-MM-DD (افتراضياً غداً)' },
      },
      required: ['studentIdentifier', 'wirdType', 'contentTitle'],
    },
  },
  {
    name: 'grade_student_wird',
    description: 'رصد درجة ورد معلق لطالب (10 أو 9 أو 8 أو 7 أو إعادة).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        studentIdentifier: { type: Type.STRING, description: 'اسم الطالب أو كوده أو معرفه' },
        wirdType: { type: Type.STRING, description: 'madi أو lawh (اختياري لتصفية أحدث ورد معلق)' },
        wirdId: { type: Type.INTEGER, description: 'معرف الورد إن كان معروفاً' },
        grade: { type: Type.STRING, description: '10 أو 9 أو 8 أو 7 أو إعادة' },
      },
      required: ['studentIdentifier', 'grade'],
    },
  },
  {
    name: 'create_teacher',
    description: 'إضافة حساب معلم جديد في المنصة.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        fullName: { type: Type.STRING, description: 'اسم المعلم الكامل' },
        phone: { type: Type.STRING, description: 'رقم الهاتف' },
        password: { type: Type.STRING, description: 'كلمة المرور (6 أحرف على الأقل)' },
        specialization: { type: Type.STRING, description: 'التخصص أو الإجازة' },
        experienceYears: { type: Type.INTEGER, description: 'سنوات الخبرة' },
        activateImmediately: { type: Type.BOOLEAN, description: 'تفعيل المعلم فوراً أم جعله بانتظار الموافقة' },
      },
      required: ['fullName', 'phone', 'password'],
    },
  },
  {
    name: 'update_teacher',
    description: 'اعتماد معلم معلق أو إيقافه أو تفعيله أو تعديل بياناته وتخصصه.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        teacherIdentifier: { type: Type.STRING, description: 'اسم المعلم أو اسم المستخدم (tch_...) أو معرفه، أو all_pending لاعتماد كل المعلقين' },
        status: { type: Type.STRING, description: 'active أو pending أو suspended' },
        fullName: { type: Type.STRING },
        phone: { type: Type.STRING },
        specialization: { type: Type.STRING },
      },
      required: ['teacherIdentifier'],
    },
  },
  {
    name: 'delete_teacher',
    description: 'حذف حساب معلم من المنصة بأمر الشيخ.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        teacherIdentifier: { type: Type.STRING, description: 'اسم المعلم أو اسم المستخدم أو معرفه' },
      },
      required: ['teacherIdentifier'],
    },
  },
  {
    name: 'manage_group',
    description: 'إنشاء أو تعديل أو حذف حلقة قرآنية وتعيين معلم لها.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        action: { type: Type.STRING, description: 'create أو update أو delete' },
        groupIdentifier: { type: Type.STRING, description: 'اسم الحلقة الحالية أو رقمها (عند التعديل أو الحذف)' },
        name: { type: Type.STRING, description: 'اسم الحلقة' },
        teacherIdentifier: { type: Type.STRING, description: 'اسم المعلم أو معرفه (اختياري)' },
        scheduleDays: { type: Type.STRING, description: 'أيام الحلقة مثال: السبت,الإثنين,الأربعاء' },
        dailyTargetPages: { type: Type.NUMBER, description: 'عدد الصفحات اليومي المستهدف' },
      },
      required: ['action'],
    },
  },
  {
    name: 'manage_holiday',
    description: 'إضافة أو حذف عطلة رسمية.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        action: { type: Type.STRING, description: 'add أو delete' },
        holidayDate: { type: Type.STRING, description: 'YYYY-MM-DD' },
        title: { type: Type.STRING, description: 'مسمى العطلة' },
      },
      required: ['action', 'holidayDate'],
    },
  },
  {
    name: 'send_notification',
    description: 'إرسال إشعار فوري للطلاب أو المعلمين أو طالب محدد.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        targetType: { type: Type.STRING, description: 'students أو teachers أو student' },
        studentIdentifier: { type: Type.STRING, description: 'مطلوب إذا كان targetType هو student' },
        title: { type: Type.STRING, description: 'عنوان الإشعار' },
        body: { type: Type.STRING, description: 'نص الإشعار' },
      },
      required: ['targetType', 'title', 'body'],
    },
  },
];

async function executeSheikhTool(
  toolName: string,
  args: Record<string, unknown>,
  actor: { role: 'sheikh' | 'team'; userId?: number | null; label: string; allowPointsModification?: boolean }
): Promise<{ result: Record<string, unknown>; actionLog: ExecutedAIAction }> {
  const now = new Date().toISOString();
  const todayAcademy = getAcademyDateString();

  try {
    if (
      actor.role === 'team' &&
      !actor.allowPointsModification &&
      (toolName === 'adjust_student_points' || toolName === 'mark_student_attendance')
    ) {
      throw new Error('صلاحية تعديل النقاط أو الحضور عبر المساعد معطلة لفريق العمل في الإعدادات.');
    }
    switch (toolName) {
      case 'get_platform_snapshot': {
        const settings = await db.get('SELECT * FROM platform_settings WHERE id = 1');
        const students = await db.all(
          `SELECT u.id, u.student_code, u.full_name, u.phone, u.username, u.status, u.is_khatem, u.group_id, u.must_attend,
                  g.name as group_name,
                  COALESCE((SELECT SUM(amount) FROM points_transactions pt WHERE pt.student_id = u.id), 0) as points_balance,
                  (SELECT status FROM attendance_records ar WHERE ar.student_id = u.id AND ar.attendance_date = ? LIMIT 1) as today_attendance
           FROM users u
           LEFT JOIN groups g ON g.id = u.group_id
           WHERE u.role = 'student'
           ORDER BY u.id DESC
           LIMIT 100`,
          todayAcademy
        );
        const teachers = await db.all(
          `SELECT id, full_name, phone, username, status, specialization, experience_years
           FROM users WHERE role = 'teacher' ORDER BY id DESC LIMIT 100`
        );
        const groups = await db.all(
          `SELECT g.id, g.name, g.teacher_id, t.full_name as teacher_name, g.schedule_days, g.daily_target_pages
           FROM groups g LEFT JOIN users t ON t.id = g.teacher_id ORDER BY g.id ASC`
        );
        const holidays = await db.all('SELECT id, holiday_date, title FROM official_holidays ORDER BY holiday_date DESC LIMIT 20');
        const pendingWirds = args.includePendingWirds
          ? await db.all(
              `SELECT w.id, w.student_id, u.full_name as student_name, w.wird_type, w.content_title, w.target_date
               FROM student_wirds w JOIN users u ON u.id = w.student_id
               WHERE w.status = 'pending' ORDER BY w.target_date ASC LIMIT 60`
            )
          : [];

        return {
          result: { todayAcademy, settings, students, teachers, groups, holidays, pendingWirds },
          actionLog: { tool: toolName, label: 'قراءة حالة المنصة', ok: true, summary: 'تم جلب أحدث بيانات المنصة والطلاب والمعلمين' },
        };
      }

      case 'update_platform_settings': {
        const current = (await db.get<Record<string, unknown>>('SELECT * FROM platform_settings WHERE id = 1')) || {};
        const toIntFlag = (val: unknown, fallback: unknown) =>
          val === undefined ? Number(fallback ?? 0) : val ? 1 : 0;

        await db.run(
          `UPDATE platform_settings SET
            academy_name = ?,
            daily_memorization_points = ?,
            repetition_deduction_points = ?,
            absence_deduction_points = ?,
            student_registration_open = ?,
            teacher_registration_open = ?,
            ai_enabled = ?,
            ai_allow_points_modification = ?,
            ai_allow_admin_operations = ?,
            ai_system_rules = ?,
            maintenance_mode = ?,
            updated_at = ?
          WHERE id = 1`,
          typeof args.academy_name === 'string' && args.academy_name.trim()
            ? args.academy_name.trim()
            : current.academy_name,
          args.daily_memorization_points !== undefined
            ? Number(args.daily_memorization_points)
            : Number(current.daily_memorization_points ?? 15),
          args.repetition_deduction_points !== undefined
            ? Number(args.repetition_deduction_points)
            : Number(current.repetition_deduction_points ?? 5),
          args.absence_deduction_points !== undefined
            ? Number(args.absence_deduction_points)
            : Number(current.absence_deduction_points ?? 20),
          toIntFlag(args.student_registration_open, current.student_registration_open),
          toIntFlag(args.teacher_registration_open, current.teacher_registration_open),
          toIntFlag(args.ai_enabled, current.ai_enabled),
          toIntFlag(args.ai_allow_points_modification, current.ai_allow_points_modification),
          toIntFlag(args.ai_allow_admin_operations, current.ai_allow_admin_operations),
          typeof args.ai_system_rules === 'string' && args.ai_system_rules.trim()
            ? args.ai_system_rules.trim()
            : current.ai_system_rules,
          toIntFlag(args.maintenance_mode, current.maintenance_mode),
          now
        );

        await logAudit({
          actorType: 'ai',
          actorId: actor.userId ?? null,
          actorLabel: `${actor.label} (أمر للذكاء الاصطناعي)`,
          action: 'ai_updated_platform_settings',
          targetType: 'platform_settings',
          targetId: 1,
          details: JSON.stringify(args),
        });

        const updated = await db.get('SELECT * FROM platform_settings WHERE id = 1');
        return {
          result: { ok: true, settings: updated },
          actionLog: { tool: toolName, label: 'تحديث إعدادات المنصة', ok: true, summary: 'تم تحديث إعدادات المنصة بأمر الشيخ' },
        };
      }

      case 'create_student': {
        const fullName = typeof args.fullName === 'string' ? args.fullName.trim() : '';
        const phone = normalizePhone(String(args.phone || ''));
        const password = typeof args.password === 'string' ? args.password : '';
        if (fullName.length < 3 || phone.length < 7 || password.length < 6) {
          throw new Error('بيانات إنشاء الطالب غير مكتملة (الاسم 3+ أحرف، الهاتف 7+ أرقام، كلمة المرور 6+ أحرف).');
        }
        const group = args.groupNameOrId ? await resolveGroup(String(args.groupNameOrId)) : null;
        const isKhatem = Boolean(args.isKhatem);
        const username = await generateUniqueUsername('std');
        const studentCode = await generateUniqueStudentCode();

        const info = await db.run(
          `INSERT INTO users (
            student_code, role, full_name, phone, username, password_hash, status,
            age, memorization_level, is_khatem, group_id, must_attend, created_at, updated_at
          ) VALUES (?, 'student', ?, ?, ?, ?, 'active', ?, ?, ?, ?, 1, ?, ?)`,
          studentCode,
          fullName,
          phone,
          username,
          hashSecret(password),
          Number(args.age) || 12,
          isKhatem ? 'خاتم للقرآن الكريم' : 'غير خاتم',
          isKhatem ? 1 : 0,
          group ? group.id : null,
          now,
          now
        );

        await logAudit({
          actorType: 'ai',
          actorId: actor.userId ?? null,
          actorLabel: `${actor.label} (أمر للذكاء الاصطناعي)`,
          action: 'ai_created_student',
          targetType: 'student',
          targetId: Number(info.lastInsertRowid),
          details: `${fullName} (${studentCode} · ${username})`,
        });

        return {
          result: { ok: true, id: Number(info.lastInsertRowid), fullName, studentCode, username },
          actionLog: { tool: toolName, label: 'إضافة طالب جديد', ok: true, summary: `تم إضافة الطالب ${fullName} (${studentCode})` },
        };
      }

      case 'update_student': {
        const student = await resolveStudent(String(args.studentIdentifier || ''));
        if (!student) throw new Error('لم يتم العثور على الطالب المطلوب.');

        if (typeof args.status === 'string' && ['active', 'suspended'].includes(args.status)) {
          await db.run('UPDATE users SET status = ?, updated_at = ? WHERE id = ?', args.status, now, student.id);
        }
        if (typeof args.fullName === 'string' && args.fullName.trim().length >= 3) {
          await db.run('UPDATE users SET full_name = ?, updated_at = ? WHERE id = ?', args.fullName.trim(), now, student.id);
        }
        if (typeof args.phone === 'string' && normalizePhone(args.phone).length >= 7) {
          await db.run('UPDATE users SET phone = ?, updated_at = ? WHERE id = ?', normalizePhone(args.phone), now, student.id);
        }
        if (args.age !== undefined && Number(args.age) >= 4) {
          await db.run('UPDATE users SET age = ?, updated_at = ? WHERE id = ?', Number(args.age), now, student.id);
        }
        if (typeof args.isKhatem === 'boolean') {
          await db.run(
            'UPDATE users SET is_khatem = ?, memorization_level = ?, updated_at = ? WHERE id = ?',
            args.isKhatem ? 1 : 0,
            args.isKhatem ? 'خاتم للقرآن الكريم' : 'غير خاتم',
            now,
            student.id
          );
        }
        if (typeof args.mustAttend === 'boolean') {
          await db.run('UPDATE users SET must_attend = ?, updated_at = ? WHERE id = ?', args.mustAttend ? 1 : 0, now, student.id);
        }
        if (args.groupNameOrId !== undefined) {
          if (args.groupNameOrId === 'none' || args.groupNameOrId === '') {
            await db.run('UPDATE users SET group_id = NULL, updated_at = ? WHERE id = ?', now, student.id);
          } else {
            const grp = await resolveGroup(String(args.groupNameOrId));
            if (!grp) throw new Error('الحلقة المطلوبة غير موجودة.');
            await db.run('UPDATE users SET group_id = ?, updated_at = ? WHERE id = ?', grp.id, now, student.id);
          }
        }

        await logAudit({
          actorType: 'ai',
          actorId: actor.userId ?? null,
          actorLabel: `${actor.label} (أمر للذكاء الاصطناعي)`,
          action: 'ai_updated_student',
          targetType: 'student',
          targetId: student.id,
          details: `${student.full_name}: ${JSON.stringify(args)}`,
        });

        return {
          result: { ok: true, studentId: student.id, fullName: student.full_name },
          actionLog: { tool: toolName, label: 'تحديث بيانات طالب', ok: true, summary: `تم تحديث بيانات الطالب ${student.full_name}` },
        };
      }

      case 'delete_student': {
        const student = await resolveStudent(String(args.studentIdentifier || ''));
        if (!student) throw new Error('لم يتم العثور على الطالب المطلوب.');
        await db.run('DELETE FROM users WHERE id = ?', student.id);
        await logAudit({
          actorType: 'ai',
          actorId: actor.userId ?? null,
          actorLabel: `${actor.label} (أمر للذكاء الاصطناعي)`,
          action: 'ai_deleted_student',
          targetType: 'student',
          targetId: student.id,
          details: `حذف الطالب: ${student.full_name}`,
        });
        return {
          result: { ok: true, deletedName: student.full_name },
          actionLog: { tool: toolName, label: 'حذف طالب', ok: true, summary: `تم حذف حساب الطالب ${student.full_name}` },
        };
      }

      case 'adjust_student_points': {
        const student = await resolveStudent(String(args.studentIdentifier || ''));
        if (!student) throw new Error('لم يتم العثور على الطالب المطلوب.');
        const amount = Number(args.amount);
        const reason = typeof args.reason === 'string' && args.reason.trim() ? args.reason.trim() : 'تعديل نقاط بأمر الشيخ';
        if (!Number.isInteger(amount) || amount === 0) throw new Error('قيمة النقاط يجب أن تكون رقماً صحيحاً غير صفري.');
        const allowedCats = ['reward', 'admin_adjustment', 'memorization', 'repetition_deduction'];
        const cat = allowedCats.includes(String(args.category)) ? String(args.category) : 'admin_adjustment';

        await db.run(
          `INSERT INTO points_transactions (
            student_id, category, amount, attendance_date, reference_id, reason,
            created_by_role, created_by_id, created_by_label, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, 'sheikh', ?, ?, ?)`,
          student.id,
          cat,
          amount,
          todayAcademy,
          `ai:${student.id}:${Date.now()}:${crypto.randomInt(1000, 9999)}`,
          reason,
          actor.userId ?? null,
          `${actor.label} (عبر المساعد الذكي)`,
          now
        );

        await createNotification({
          userId: student.id,
          title: amount > 0 ? `إضافة ${amount} نقطة` : `خصم ${Math.abs(amount)} نقطة`,
          body: reason,
          type: amount > 0 ? 'success' : 'warning',
        });

        await logAudit({
          actorType: 'ai',
          actorId: actor.userId ?? null,
          actorLabel: `${actor.label} (أمر للذكاء الاصطناعي)`,
          action: 'ai_adjusted_points',
          targetType: 'student',
          targetId: student.id,
          details: `${student.full_name}: ${amount > 0 ? '+' : ''}${amount} (${reason})`,
        });

        return {
          result: { ok: true, studentName: student.full_name, amount, reason },
          actionLog: {
            tool: toolName,
            label: 'تعديل نقاط طالب',
            ok: true,
            summary: `${amount > 0 ? '+' : ''}${amount} نقطة للطالب ${student.full_name}`,
          },
        };
      }

      case 'mark_student_attendance': {
        const student = await resolveStudent(String(args.studentIdentifier || ''));
        if (!student) throw new Error('لم يتم العثور على الطالب المطلوب.');
        const status = String(args.status) as 'present' | 'absent' | 'excused';
        if (!['present', 'absent', 'excused'].includes(status)) throw new Error('الحالة غير صالحة.');
        const dateStr =
          typeof args.attendanceDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(args.attendanceDate)
            ? args.attendanceDate
            : todayAcademy;
        const result = await markStudentAttendance({
          studentId: student.id,
          attendanceDate: dateStr,
          status,
          reason: typeof args.reason === 'string' ? args.reason.trim() : 'بأمر الشيخ عبر المساعد الذكي',
          recordedByRole: actor.role,
          recordedById: actor.userId ?? null,
          recordedByLabel: `${actor.label} (بالمساعد الذكي)`,
        });
        const statusAr = status === 'present' ? 'حاضر' : status === 'absent' ? 'غائب' : 'بعذر';
        return {
          result: { ok: true, studentName: student.full_name, date: dateStr, ...result },
          actionLog: { tool: toolName, label: 'تسجيل الحضور والغياب', ok: true, summary: `${student.full_name}: ${statusAr} (${dateStr})` },
        };
      }

      case 'assign_student_wird': {
        const student = await resolveStudent(String(args.studentIdentifier || ''));
        if (!student) throw new Error('لم يتم العثور على الطالب المطلوب.');
        const wirdType = args.wirdType === 'lawh' ? 'lawh' : 'madi';
        if (student.is_khatem && wirdType === 'lawh') {
          throw new Error('الطالب خاتم للقرآن الكريم ويُضاف له (ماضي) فقط.');
        }
        const contentTitle = typeof args.contentTitle === 'string' ? args.contentTitle.trim() : '';
        if (!contentTitle) throw new Error('يرجى تحديد مقدار الماضي أو اللوح.');
        const targetDate =
          typeof args.targetDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(args.targetDate)
            ? args.targetDate
            : addDaysToDateStr(todayAcademy, 1);

        const info = await db.run(
          `INSERT INTO student_wirds (
            student_id, wird_type, content_title, notes, target_date, status,
            is_repeat_carryover, parent_wird_id, next_assigned,
            assigned_by_role, assigned_by_id, assigned_by_label, created_at
          ) VALUES (?, ?, ?, ?, ?, 'pending', 0, NULL, 0, ?, ?, ?, ?)`,
          student.id,
          wirdType,
          contentTitle,
          typeof args.notes === 'string' ? args.notes.trim() || null : null,
          targetDate,
          actor.role,
          actor.userId ?? null,
          `${actor.label} (بالمساعد الذكي)`,
          now
        );

        const typeAr = wirdType === 'madi' ? 'ماضي' : 'لوح';
        await createNotification({
          userId: student.id,
          title: 'تم تحديد حفظك الجديد للتسميع',
          body: `${typeAr}: ${contentTitle}`,
          type: 'info',
        });

        await logAudit({
          actorType: 'ai',
          actorId: actor.userId ?? null,
          actorLabel: `${actor.label} (أمر للذكاء الاصطناعي)`,
          action: 'ai_assigned_wird',
          targetType: 'student',
          targetId: student.id,
          details: `${student.full_name}: ${typeAr} - ${contentTitle}`,
        });

        return {
          result: { ok: true, id: Number(info.lastInsertRowid), studentName: student.full_name, wirdType, contentTitle, targetDate },
          actionLog: { tool: toolName, label: 'تحديد ماضي/لوح', ok: true, summary: `${typeAr} للطالب ${student.full_name}: ${contentTitle}` },
        };
      }

      case 'grade_student_wird': {
        const student = await resolveStudent(String(args.studentIdentifier || ''));
        if (!student) throw new Error('لم يتم العثور على الطالب المطلوب.');
        const rawGrade = String(args.grade || '').trim();
        const normalized =
          rawGrade === 'repeat' || rawGrade === 'إعادة'
            ? 'إعادة'
            : ['10', '9', '8', '7'].includes(rawGrade)
            ? rawGrade
            : null;
        if (!normalized) throw new Error('الدرجة يجب أن تكون 10 أو 9 أو 8 أو 7 أو إعادة.');

        let wird: {
          id: number;
          student_id: number;
          wird_type: 'madi' | 'lawh';
          content_title: string;
          notes: string | null;
          target_date: string;
          status: string;
        } | undefined;

        if (args.wirdId) {
          wird = await db.get('SELECT * FROM student_wirds WHERE id = ? AND student_id = ?', Number(args.wirdId), student.id);
        } else if (args.wirdType === 'madi' || args.wirdType === 'lawh') {
          wird = await db.get(
            "SELECT * FROM student_wirds WHERE student_id = ? AND wird_type = ? AND status = 'pending' ORDER BY target_date ASC, id ASC LIMIT 1",
            student.id,
            args.wirdType
          );
        } else {
          wird = await db.get(
            "SELECT * FROM student_wirds WHERE student_id = ? AND status = 'pending' ORDER BY target_date ASC, id ASC LIMIT 1",
            student.id
          );
        }
        if (!wird || wird.status === 'graded') {
          throw new Error('لا يوجد ورد معلق بانتظار التقييم لهذا الطالب.');
        }

        const isRepeat = normalized === 'إعادة';
        const numericScore = isRepeat ? 0 : Number(normalized);
        const nextTargetDate = addDaysToDateStr(wird.target_date >= todayAcademy ? wird.target_date : todayAcademy, 1);
        const typeLabel = wird.wird_type === 'madi' ? 'الماضي' : 'اللوح';
        const settings = await db.get<{ daily_memorization_points: number }>(
          'SELECT daily_memorization_points FROM platform_settings WHERE id = 1'
        );
        const earnedPoints = isRepeat ? 0 : Number(settings?.daily_memorization_points || 15);

        await db.transaction(async (tx) => {
          await tx.run(
            `UPDATE student_wirds
             SET status = 'graded', grade = ?, numeric_score = ?, next_assigned = ?,
                 graded_by_role = ?, graded_by_id = ?, graded_by_label = ?, graded_at = ?
             WHERE id = ?`,
            normalized,
            numericScore,
            isRepeat ? 1 : 0,
            actor.role,
            actor.userId ?? null,
            `${actor.label} (بالمساعد الذكي)`,
            now,
            wird!.id
          );

          if (isRepeat) {
            await tx.run(
              `INSERT INTO student_wirds (
                student_id, wird_type, content_title, notes, target_date, status,
                is_repeat_carryover, parent_wird_id, next_assigned,
                assigned_by_role, assigned_by_id, assigned_by_label, created_at
              ) VALUES (?, ?, ?, ?, ?, 'pending', 1, ?, 0, ?, ?, ?, ?)`,
              student.id,
              wird!.wird_type,
              wird!.content_title,
              wird!.notes,
              nextTargetDate,
              wird!.id,
              actor.role,
              actor.userId ?? null,
              `${actor.label} (بالمساعد الذكي)`,
              now
            );
          } else {
            await tx.run(
              `INSERT INTO memorization_records (
                student_id, group_id, surah_name, ayah_from, ayah_to, pages_count, grade, score,
                repetition_count, notes, recorded_date, recorded_by_role, recorded_by_id, recorded_by_label, created_at
              ) VALUES (?, ?, ?, 1, 1, 1, ?, ?, 0, ?, ?, ?, ?, ?, ?)`,
              student.id,
              student.group_id,
              `${typeLabel}: ${wird!.content_title}`,
              `${numericScore}/10`,
              numericScore * 10,
              wird!.notes || '',
              todayAcademy,
              actor.role,
              actor.userId ?? null,
              `${actor.label} (بالمساعد الذكي)`,
              now
            );

            await tx.run(
              `INSERT INTO points_transactions (
                student_id, category, amount, attendance_date, reference_id, reason,
                created_by_role, created_by_id, created_by_label, created_at
              ) VALUES (?, 'memorization', ?, ?, ?, ?, ?, ?, ?, ?)`,
              student.id,
              earnedPoints,
              todayAcademy,
              `wird:${wird!.id}`,
              `تسميع ${typeLabel} (${wird!.content_title}) — الدرجة ${numericScore}/10`,
              actor.role,
              actor.userId ?? null,
              `${actor.label} (بالمساعد الذكي)`,
              now
            );
          }
        });

        await createNotification({
          userId: student.id,
          title: isRepeat ? `إعادة تسميع ${typeLabel}` : `تقييم ${typeLabel}: ${numericScore}/10`,
          body: isRepeat
            ? `تم رصد (إعادة) في ${typeLabel} "${wird.content_title}" وترحيله لليوم التالي.`
            : `أحسنت! حصلت على ${numericScore}/10 في ${typeLabel} "${wird.content_title}" (+${earnedPoints} نقطة).`,
          type: isRepeat ? 'warning' : 'success',
        });

        await logAudit({
          actorType: 'ai',
          actorId: actor.userId ?? null,
          actorLabel: `${actor.label} (أمر للذكاء الاصطناعي)`,
          action: 'ai_graded_wird',
          targetType: 'student_wird',
          targetId: wird.id,
          details: `${student.full_name} — ${typeLabel}: ${normalized}`,
        });

        return {
          result: { ok: true, studentName: student.full_name, wirdTitle: wird.content_title, grade: normalized },
          actionLog: { tool: toolName, label: 'رصد درجة التسميع', ok: true, summary: `${student.full_name} (${typeLabel}): ${normalized}` },
        };
      }

      case 'create_teacher': {
        const fullName = typeof args.fullName === 'string' ? args.fullName.trim() : '';
        const phone = normalizePhone(String(args.phone || ''));
        const password = typeof args.password === 'string' ? args.password : '';
        if (fullName.length < 3 || phone.length < 7 || password.length < 6) {
          throw new Error('بيانات المعلم غير مكتملة.');
        }
        const username = await generateUniqueUsername('tch');
        const status = args.activateImmediately === false ? 'pending' : 'active';
        const info = await db.run(
          `INSERT INTO users (
            role, full_name, phone, username, password_hash, status,
            specialization, experience_years, created_at, updated_at
          ) VALUES ('teacher', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          fullName,
          phone,
          username,
          hashSecret(password),
          status,
          typeof args.specialization === 'string' && args.specialization.trim() ? args.specialization.trim() : 'تحفيظ وتجويد',
          Number(args.experienceYears) || 1,
          now,
          now
        );

        await logAudit({
          actorType: 'ai',
          actorId: actor.userId ?? null,
          actorLabel: `${actor.label} (أمر للذكاء الاصطناعي)`,
          action: 'ai_created_teacher',
          targetType: 'teacher',
          targetId: Number(info.lastInsertRowid),
          details: `${fullName} (${username})`,
        });

        return {
          result: { ok: true, id: Number(info.lastInsertRowid), fullName, username, status },
          actionLog: { tool: toolName, label: 'إضافة معلم', ok: true, summary: `تم إضافة المعلم ${fullName} (${username})` },
        };
      }

      case 'update_teacher': {
        const ident = String(args.teacherIdentifier || '').trim();
        if (ident === 'all_pending') {
          const info = await db.run(
            "UPDATE users SET status = 'active', updated_at = ? WHERE role = 'teacher' AND status = 'pending'",
            now
          );
          await logAudit({
            actorType: 'ai',
            actorId: actor.userId ?? null,
            actorLabel: `${actor.label} (أمر للذكاء الاصطناعي)`,
            action: 'ai_approved_all_pending_teachers',
            targetType: 'teacher',
            details: `عدد المعتمدين: ${info.changes}`,
          });
          return {
            result: { ok: true, approvedCount: info.changes },
            actionLog: { tool: toolName, label: 'اعتماد المعلمين', ok: true, summary: `تم اعتماد وتفعيل (${info.changes}) معلم معلق` },
          };
        }

        const teacher = await resolveTeacher(ident);
        if (!teacher) throw new Error('لم يتم العثور على المعلم المطلوب.');

        if (typeof args.status === 'string' && ['active', 'pending', 'suspended'].includes(args.status)) {
          await db.run('UPDATE users SET status = ?, updated_at = ? WHERE id = ?', args.status, now, teacher.id);
        }
        if (typeof args.fullName === 'string' && args.fullName.trim().length >= 3) {
          await db.run('UPDATE users SET full_name = ?, updated_at = ? WHERE id = ?', args.fullName.trim(), now, teacher.id);
        }
        if (typeof args.phone === 'string' && normalizePhone(args.phone).length >= 7) {
          await db.run('UPDATE users SET phone = ?, updated_at = ? WHERE id = ?', normalizePhone(args.phone), now, teacher.id);
        }
        if (typeof args.specialization === 'string' && args.specialization.trim()) {
          await db.run('UPDATE users SET specialization = ?, updated_at = ? WHERE id = ?', args.specialization.trim(), now, teacher.id);
        }

        await logAudit({
          actorType: 'ai',
          actorId: actor.userId ?? null,
          actorLabel: `${actor.label} (أمر للذكاء الاصطناعي)`,
          action: 'ai_updated_teacher',
          targetType: 'teacher',
          targetId: teacher.id,
          details: `${teacher.full_name}: ${JSON.stringify(args)}`,
        });

        return {
          result: { ok: true, teacherId: teacher.id, fullName: teacher.full_name },
          actionLog: { tool: toolName, label: 'تحديث بيانات معلم', ok: true, summary: `تم تحديث حالة/بيانات المعلم ${teacher.full_name}` },
        };
      }

      case 'delete_teacher': {
        const teacher = await resolveTeacher(String(args.teacherIdentifier || ''));
        if (!teacher) throw new Error('لم يتم العثور على المعلم المطلوب.');
        await db.run('DELETE FROM users WHERE id = ?', teacher.id);
        await logAudit({
          actorType: 'ai',
          actorId: actor.userId ?? null,
          actorLabel: `${actor.label} (أمر للذكاء الاصطناعي)`,
          action: 'ai_deleted_teacher',
          targetType: 'teacher',
          targetId: teacher.id,
          details: `حذف المعلم: ${teacher.full_name}`,
        });
        return {
          result: { ok: true, deletedName: teacher.full_name },
          actionLog: { tool: toolName, label: 'حذف معلم', ok: true, summary: `تم حذف المعلم ${teacher.full_name}` },
        };
      }

      case 'manage_group': {
        const action = String(args.action || 'create');
        if (action === 'create') {
          const name = typeof args.name === 'string' ? args.name.trim() : '';
          if (!name) throw new Error('يرجى تحديد اسم الحلقة.');
          const teacher = args.teacherIdentifier ? await resolveTeacher(String(args.teacherIdentifier)) : null;
          const info = await db.run(
            `INSERT INTO groups (name, teacher_id, schedule_days, description, daily_target_pages, created_at)
             VALUES (?, ?, ?, '', ?, ?)`,
            name,
            teacher ? teacher.id : null,
            typeof args.scheduleDays === 'string' && args.scheduleDays.trim() ? args.scheduleDays.trim() : 'السبت,الإثنين,الأربعاء',
            Number(args.dailyTargetPages) || 1,
            now
          );
          await logAudit({
            actorType: 'ai',
            actorId: actor.userId ?? null,
            actorLabel: `${actor.label} (أمر للذكاء الاصطناعي)`,
            action: 'ai_created_group',
            targetType: 'group',
            targetId: Number(info.lastInsertRowid),
            details: name,
          });
          return {
            result: { ok: true, id: Number(info.lastInsertRowid), name },
            actionLog: { tool: toolName, label: 'إنشاء حلقة', ok: true, summary: `تم إنشاء حلقة ${name}` },
          };
        }

        const grp = await resolveGroup(String(args.groupIdentifier || args.name || ''));
        if (!grp) throw new Error('لم يتم العثور على الحلقة.');

        if (action === 'delete') {
          await db.run('DELETE FROM groups WHERE id = ?', grp.id);
          return {
            result: { ok: true, deletedGroup: grp.name },
            actionLog: { tool: toolName, label: 'حذف حلقة', ok: true, summary: `تم حذف حلقة ${grp.name}` },
          };
        }

        if (typeof args.name === 'string' && args.name.trim()) {
          await db.run('UPDATE groups SET name = ? WHERE id = ?', args.name.trim(), grp.id);
        }
        if (args.teacherIdentifier) {
          const teacher = await resolveTeacher(String(args.teacherIdentifier));
          if (!teacher) throw new Error('المعلم المحدد غير موجود.');
          await db.run('UPDATE groups SET teacher_id = ? WHERE id = ?', teacher.id, grp.id);
        }
        if (typeof args.scheduleDays === 'string' && args.scheduleDays.trim()) {
          await db.run('UPDATE groups SET schedule_days = ? WHERE id = ?', args.scheduleDays.trim(), grp.id);
        }
        if (args.dailyTargetPages !== undefined) {
          await db.run('UPDATE groups SET daily_target_pages = ? WHERE id = ?', Number(args.dailyTargetPages) || 1, grp.id);
        }
        return {
          result: { ok: true, groupId: grp.id, name: grp.name },
          actionLog: { tool: toolName, label: 'تحديث حلقة', ok: true, summary: `تم تحديث حلقة ${grp.name}` },
        };
      }

      case 'manage_holiday': {
        const action = String(args.action || 'add');
        const holidayDate = String(args.holidayDate || '').trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(holidayDate)) throw new Error('صيغة التاريخ يجب أن تكون YYYY-MM-DD.');
        if (action === 'delete') {
          await db.run('DELETE FROM official_holidays WHERE holiday_date = ?', holidayDate);
          return {
            result: { ok: true, holidayDate },
            actionLog: { tool: toolName, label: 'حذف عطلة رسمية', ok: true, summary: `تم حذف عطلة ${holidayDate}` },
          };
        }
        const title = typeof args.title === 'string' && args.title.trim() ? args.title.trim() : 'عطلة رسمية';
        await db.run('INSERT INTO official_holidays (holiday_date, title, created_at) VALUES (?, ?, ?)', holidayDate, title, now);
        return {
          result: { ok: true, holidayDate, title },
          actionLog: { tool: toolName, label: 'إضافة عطلة رسمية', ok: true, summary: `عطلة ${title} (${holidayDate})` },
        };
      }

      case 'send_notification': {
        const targetType = String(args.targetType || 'students');
        const title = typeof args.title === 'string' ? args.title.trim() : '';
        const body = typeof args.body === 'string' ? args.body.trim() : '';
        if (!title || !body) throw new Error('يرجى تحديد عنوان ونص الإشعار.');

        let recipients: Array<{ id: number; role: string }> = [];
        if (targetType === 'student') {
          const st = await resolveStudent(String(args.studentIdentifier || ''));
          if (!st) throw new Error('لم يتم العثور على الطالب المحدد.');
          recipients = [{ id: st.id, role: 'student' }];
        } else if (targetType === 'teachers') {
          recipients = await db.all<{ id: number; role: string }>(
            "SELECT id, role FROM users WHERE role = 'teacher' AND status = 'active'"
          );
        } else {
          recipients = await db.all<{ id: number; role: string }>(
            "SELECT id, role FROM users WHERE role = 'student' AND status = 'active'"
          );
        }

        for (const r of recipients) {
          await createNotification({ userId: r.id, targetRole: r.role, title, body, type: 'info' });
        }

        await logAudit({
          actorType: 'ai',
          actorId: actor.userId ?? null,
          actorLabel: `${actor.label} (أمر للذكاء الاصطناعي)`,
          action: 'ai_sent_notification',
          targetType,
          details: `${title} (${recipients.length})`,
        });

        return {
          result: { ok: true, count: recipients.length },
          actionLog: { tool: toolName, label: 'إرسال إشعار', ok: true, summary: `تم إرسال إشعار إلى ${recipients.length} مستخدم` },
        };
      }

      default:
        throw new Error(`الأداة ${toolName} غير مدعومة.`);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      result: { ok: false, error: msg },
      actionLog: { tool: toolName, label: toolName, ok: false, summary: msg },
    };
  }
}

function mapGeminiErrorMessage(err: unknown, context: 'chat' | 'transcribe'): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (/API_KEY|API key|401|403|PERMISSION_DENIED|UNAUTHENTICATED/i.test(msg)) {
    return 'مفتاح الذكاء الاصطناعي غير صالح أو غير مفعّل على الخادم (GEMINI_API_KEY).';
  }
  if (/429|RESOURCE_EXHAUSTED|quota/i.test(msg)) {
    return 'تم استهلاك الحصة المتاحة حالياً لمساعد الذكاء الاصطناعي، يرجى المحاولة بعد قليل أو ترقية المفتاح.';
  }
  if (/timeout|ETIMEDOUT|ABORT|DEADLINE_EXCEEDED/i.test(msg)) {
    return 'استغرق المساعد وقتاً أطول من المعتاد، يرجى إعادة المحاولة برسالة أقصر.';
  }
  if (/404|NOT_FOUND/i.test(msg)) {
    return 'نموذج الذكاء الاصطناعي المطلوب غير متاح حالياً على الخادم.';
  }
  if (context === 'transcribe') {
    return msg.includes('واضح') ? msg : 'تعذر تحويل الصوت إلى نص حالياً، يرجى التأكد من وضوح الصوت أو الكتابة نصياً.';
  }
  return 'تعذر الحصول على رد من المساعد الذكي حالياً. يرجى المحاولة مرة أخرى.';
}

export async function transcribeArabicVoice(params: {
  audioBase64: string;
  mimeType: string;
}): Promise<string> {
  const ai = getAiClient();
  if (!ai) {
    throw new Error('خدمة الذكاء الاصطناعي غير متصلة بمفتاح API على الخادم حالياً.');
  }

  const models = ['gemini-3.5-transcribe', 'gemini-4-hydrogen', 'gemini-3.1-flash-lite'] as const;
  let lastErr: unknown = null;

  for (const modelName of models) {
    try {
      const response = await ai.models.generateContent({
        model: modelName,
        contents: [
          {
            role: 'user',
            parts: [
              {
                inlineData: {
                  mimeType: params.mimeType || 'audio/webm',
                  data: params.audioBase64,
                },
              },
              {
                text: 'استخرج النص العربي المنطوق في هذا التسجيل بدقة تامة دون أي إضافات أو شرح، مع مراعاة مصطلحات تحفيظ القرآن الكريم (مثل: الماضي، اللوح، التسميع، الغياب، الحضور، النقاط، المعلمين، الطلاب، إعدادات المنصة).',
              },
            ],
          },
        ],
      });
      const text = response.text?.trim() || '';
      if (!text) {
        throw new Error('لم يتم التعرف على كلام واضح في التسجيل الصوتي.');
      }
      return text;
    } catch (err) {
      lastErr = err;
      const errStr = String(err);
      if (err instanceof Error && err.message.includes('واضح')) {
        throw err;
      }
      if (/401|403|API_KEY|API key/i.test(errStr)) {
        break;
      }
    }
  }

  await logTechnical('error', 'gemini_transcribe', 'فشل تحويل الصوت إلى نص', String(lastErr));
  throw new Error(mapGeminiErrorMessage(lastErr, 'transcribe'));
}

function cleanTextForSpeech(text: string, maxChars = 1200): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[*_`#>~]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxChars);
}

const memTtsCache = new Map<string, string>();

function extractRetryDelayMs(errText: string): number | null {
  const m = /retry(?:\s+in|\s*delay["':\s]+)\s*(\d+(?:\.\d+)?)s/i.exec(errText);
  if (!m) return null;
  const secs = Number(m[1]);
  return Number.isFinite(secs) && secs >= 0 ? Math.round(secs * 1000) : null;
}

export async function synthesizeArabicSpeechDetailed(
  text: string,
  maxChars = 1200
): Promise<{ audioBase64: string | null; errorStatus?: number; errorMessage?: string }> {
  const ttsAi = getTtsClient();
  if (!ttsAi) {
    return {
      audioBase64: null,
      errorStatus: 400,
      errorMessage: 'خدمة التعليق الصوتي بالذكاء الاصطناعي غير متصلة بمفتاح API على الخادم.',
    };
  }

  const spokenText = cleanTextForSpeech(text, maxChars);
  if (!spokenText) {
    return { audioBase64: null, errorStatus: 400, errorMessage: 'نص التعليق الصوتي فارغ.' };
  }

  const cacheKey = crypto.createHash('sha256').update(spokenText).digest('hex');
  const memHit = memTtsCache.get(cacheKey);
  if (memHit) {
    return { audioBase64: memHit };
  }

  try {
    const dbHit = await db.get<{ audio_base64: string }>(
      'SELECT audio_base64 FROM tts_audio_cache WHERE cache_key = ?',
      cacheKey
    );
    if (dbHit?.audio_base64) {
      if (memTtsCache.size >= 80) {
        const firstKey = memTtsCache.keys().next().value;
        if (firstKey) memTtsCache.delete(firstKey);
      }
      memTtsCache.set(cacheKey, dbHit.audio_base64);
      return { audioBase64: dbHit.audio_base64 };
    }
  } catch {
    // Ignore DB cache read errors and proceed to live TTS
  }

  const ttsModels = ['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts'] as const;
  let sawQuotaExhausted = false;
  let lastErrText = '';

  for (const modelName of ttsModels) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await ttsAi.models.generateContent({
          model: modelName,
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text: spokenText,
                  speechMetadata: {
                    style: 'Warm, respectful, clear Modern Standard Arabic assistant voice',
                  },
                },
              ],
            },
          ],
          config: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: 'Kore' },
              },
            },
          },
        });

        const base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
        if (base64Audio) {
          if (memTtsCache.size >= 80) {
            const firstKey = memTtsCache.keys().next().value;
            if (firstKey) memTtsCache.delete(firstKey);
          }
          memTtsCache.set(cacheKey, base64Audio);
          await db
            .run(
              `INSERT INTO tts_audio_cache (cache_key, model_name, audio_base64, created_at)
               VALUES (?, ?, ?, ?)
               ON CONFLICT (cache_key) DO UPDATE SET
                 model_name = EXCLUDED.model_name,
                 audio_base64 = EXCLUDED.audio_base64,
                 created_at = EXCLUDED.created_at`,
              cacheKey,
              modelName,
              base64Audio,
              new Date().toISOString()
            )
            .catch(() => undefined);
          return { audioBase64: base64Audio };
        }
      } catch (err) {
        const errText = String(err);
        lastErrText = errText;
        const is429 = /429|RESOURCE_EXHAUSTED|quota/i.test(errText);
        if (is429) {
          sawQuotaExhausted = true;
          const isDaily = /PerDay|daily/i.test(errText);
          const delayMs = extractRetryDelayMs(errText);
          if (!isDaily && attempt === 0 && delayMs !== null && delayMs <= 12_000) {
            await new Promise((r) => setTimeout(r, Math.min(delayMs + 600, 8_000)));
            continue;
          }
          break;
        }
        if (attempt === 0 && /503|UNAVAILABLE|timeout|ECONNRESET/i.test(errText)) {
          await new Promise((r) => setTimeout(r, 900));
          continue;
        }
        break;
      }
    }
  }

  await logTechnical('warn', 'gemini_tts', 'تعذر توليد الصوت الردي من النص', lastErrText);

  if (sawQuotaExhausted) {
    return {
      audioBase64: null,
      errorStatus: 429,
      errorMessage:
        'انتهت الحصة المجانية اليومية لتوليد الصوت العربي (Gemini TTS). يرجى ترقية مفتاح API من Settings > Secrets إلى الفئة المدفوعة أو المحاولة بعد تجدد الحصة.',
    };
  }

  return {
    audioBase64: null,
    errorStatus: 400,
    errorMessage: 'تعذر توليد التعليق الصوتي لهذا المشهد حالياً.',
  };
}

export async function synthesizeArabicSpeech(text: string, maxChars = 1200): Promise<string | null> {
  const res = await synthesizeArabicSpeechDetailed(text, maxChars);
  return res.audioBase64;
}

function buildAlternatingContents(
  history: AIChatHistoryItem[] | undefined,
  prompt: string
): Content[] {
  const normalized: Content[] = [];
  if (Array.isArray(history)) {
    for (const h of history.slice(-10)) {
      if (!h || typeof h.text !== 'string') continue;
      const text = h.text.trim();
      if (!text) continue;
      const role: 'user' | 'model' = h.role === 'assistant' ? 'model' : 'user';
      if (normalized.length === 0 && role !== 'user') {
        // Gemini requires the conversation history to start with a user turn
        continue;
      }
      const prev = normalized[normalized.length - 1];
      if (prev && prev.role === role) {
        const prevText = prev.parts?.[0] && 'text' in prev.parts[0] ? String(prev.parts[0].text || '') : '';
        prev.parts = [{ text: prevText ? `${prevText}\n${text}` : text }];
      } else {
        normalized.push({ role, parts: [{ text }] });
      }
    }
  }
  const cleanPrompt = prompt.trim();
  const last = normalized[normalized.length - 1];
  if (last && last.role === 'user') {
    const prevText = last.parts?.[0] && 'text' in last.parts[0] ? String(last.parts[0].text || '') : '';
    if (prevText !== cleanPrompt) {
      last.parts = [{ text: prevText ? `${prevText}\n${cleanPrompt}` : cleanPrompt }];
    }
  } else {
    normalized.push({ role: 'user', parts: [{ text: cleanPrompt }] });
  }
  return normalized;
}

export async function askQuranAssistant(params: {
  prompt: string;
  userRole: 'student' | 'teacher' | 'sheikh' | 'team';
  userId?: number | null;
  userLabel: string;
  history?: AIChatHistoryItem[];
}): Promise<{ reply: string; model: string; actionsExecuted: ExecutedAIAction[] }> {
  const settings = await db.get<{
    academy_name: string;
    ai_enabled: number;
    ai_allow_points_modification: number;
    ai_allow_admin_operations: number;
    ai_system_rules: string;
  }>(`
    SELECT academy_name, ai_enabled, ai_allow_points_modification, ai_allow_admin_operations, ai_system_rules
    FROM platform_settings WHERE id = 1
  `);

  if (!settings || (!settings.ai_enabled && params.userRole !== 'sheikh')) {
    throw new Error('المساعد الذكي معطّل حالياً من قِبل إدارة المنصة.');
  }

  const ai = getAiClient();
  if (!ai) {
    throw new Error('خدمة الذكاء الاصطناعي غير متصلة بمفتاح API على الخادم حالياً.');
  }

  const canExecuteSheikhCommands =
    params.userRole === 'sheikh' || (params.userRole === 'team' && Boolean(settings.ai_allow_admin_operations));
  const allowPointsModification =
    params.userRole === 'sheikh' || Boolean(settings.ai_allow_points_modification);

  const todayAcademy = getAcademyDateString();
  const permissionRules = canExecuteSheikhCommands
    ? [
        settings.ai_system_rules,
        `أنت الآن المساعد الذكي التنفيذي المعتمد تحت أمر فضيلة الشيخ (${params.userLabel}) مالك «${settings.academy_name}».`,
        `التاريخ الدراسي الحالي بتوقيت القاهرة: ${todayAcademy} (اليوم يتجدد الساعة 3:00 صباحاً).`,
        'لديك صلاحية كاملة بأمر الشيخ لتنفيذ الأوامر الفعلية على إعدادات المنصة كلها والطلاب والمعلمين والحلقات والنقاط والحضور والأوراد (الماضي واللوح) والعطلات والإشعارات عبر الأدوات المتاحة.',
        'عندما يطلب منك الشيخ تعديل أي إعداد أو إدارة طالب أو معلم أو حضور أو نقاط أو ماضي/لوح: نفّذ الأداة فوراً ولا تكتفِ بالكلام، وإذا احتجت معرفة الأسماء أو المعرفات الحالية استدعِ get_platform_snapshot أولاً ثم نفّذ التعديل المطلوب، ثم أكّد للشيخ بإيجاز ووضوح ما تم تنفيذه فعلياً.',
        'تكلم دائماً باللغة العربية الفصحى المبسطة والواضحة والمناسبة للعرض النصي والصوتي.',
      ].join('\n')
    : [
        settings.ai_system_rules,
        'ممنوع منعاً باتاً تعديل نقاط الطلاب أو تنفيذ أي عمليات إدارية على المنصة أو الطلاب أو المعلمين.',
        `أنت تخاطب الآن مستخدماً بصلاحية: ${params.userLabel}. أجب دائماً باللغة العربية الواضحة.`,
      ].join('\n');

  const candidateModels = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'] as const;
  let lastErr: unknown = null;

  for (const modelName of candidateModels) {
    const contents = buildAlternatingContents(params.history, params.prompt);
    const actionsExecuted: ExecutedAIAction[] = [];

    try {
      let reply = '';
      const tools = canExecuteSheikhCommands ? [{ functionDeclarations: SHEIKH_TOOL_DECLARATIONS }] : undefined;

      for (let step = 0; step < 6; step++) {
        const response = await ai.models.generateContent({
          model: modelName,
          contents,
          config: {
            systemInstruction: permissionRules,
            ...(modelName === 'gemini-4-hydrogen'
              ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
              : {}),
            ...(tools ? { tools } : {}),
          },
        });

        const candidateContent = response.candidates?.[0]?.content;
        const calls = response.functionCalls;

        if (canExecuteSheikhCommands && calls && calls.length > 0 && candidateContent) {
          contents.push(candidateContent);
          const functionResponseParts = [];
          for (const call of calls) {
            const toolName = call.name || '';
            const toolArgs = (call.args || {}) as Record<string, unknown>;
            const execRes = await executeSheikhTool(toolName, toolArgs, {
              role: params.userRole === 'team' ? 'team' : 'sheikh',
              userId: params.userId,
              label: params.userLabel,
              allowPointsModification,
            });
            actionsExecuted.push(execRes.actionLog);
            functionResponseParts.push({
              functionResponse: {
                id: call.id,
                name: toolName,
                response: execRes.result,
              },
            });
          }
          contents.push({ role: 'user', parts: functionResponseParts });
          continue;
        }

        reply = response.text?.trim() || (actionsExecuted.length > 0 ? '' : 'تم استلام رسالتك بنجاح.');
        break;
      }

      if (!reply) {
        reply =
          actionsExecuted.length > 0
            ? `تم تنفيذ الإجراءات التالية بأمركم: ${actionsExecuted.map((a) => a.summary).join('، ')}.`
            : 'لم يتم استلام نص من المساعد الذكي.';
      }

      await logAudit({
        actorType: 'ai',
        actorId: params.userId ?? null,
        actorLabel: params.userLabel,
        action: actionsExecuted.length > 0 ? 'ai_command_executed' : 'ai_assistant_query',
        targetType: params.userRole,
        details: `${params.prompt.slice(0, 120)}${
          actionsExecuted.length > 0 ? ` | إجراءات: ${actionsExecuted.map((a) => a.tool).join(',')}` : ''
        }`,
      });

      return { reply, model: modelName, actionsExecuted };
    } catch (err) {
      lastErr = err;
      const errStr = String(err);
      // Do not fall back if tools were already mutated or if auth key itself is invalid
      if (actionsExecuted.length > 0 || /401|403|API_KEY|API key/i.test(errStr)) {
        break;
      }
    }
  }

  await logTechnical('error', 'gemini_ai', 'فشل استدعاء نموذج المساعد الذكي', String(lastErr));
  throw new Error(mapGeminiErrorMessage(lastErr, 'chat'));
}

export type TourSceneKey =
  | 'intro_auth'
  | 'topbar_overview'
  | 'students_bar'
  | 'wirds_grading'
  | 'teachers_groups'
  | 'attendance_cron'
  | 'points_rewards'
  | 'ai_voice_control'
  | 'student_portal'
  | 'community_support_team';

export type TourFocusRole = 'all' | 'sheikh_teacher' | 'student' | 'team';

export interface TourButtonStep {
  targetId: string;
  buttonLabel: string;
  explanation: string;
}

export interface PlatformTourScene {
  id: string;
  sceneKey: TourSceneKey;
  sidebarLabel: string;
  title: string;
  badge: string;
  summaryPoints: string[];
  buttonSteps: TourButtonStep[];
  narration: string;
  durationHintSec: number;
}

export interface PlatformTourScript {
  title: string;
  subtitle: string;
  focusRole: TourFocusRole;
  model: string;
  scriptSource?: 'gemini_live' | 'curated_fallback';
  modelNotice?: string | null;
  scenes: PlatformTourScene[];
}

const VALID_SCENE_KEYS: TourSceneKey[] = [
  'intro_auth',
  'topbar_overview',
  'students_bar',
  'wirds_grading',
  'teachers_groups',
  'attendance_cron',
  'points_rewards',
  'ai_voice_control',
  'student_portal',
  'community_support_team',
];

const SIDEBAR_LABELS: Record<TourSceneKey, string> = {
  intro_auth: 'بوابة الدخول',
  topbar_overview: 'لوحة القيادة',
  students_bar: 'إدارة الطلاب',
  wirds_grading: 'الحلقات والتسميع',
  teachers_groups: 'إدارة المعلمين',
  attendance_cron: 'الحضور والغياب',
  points_rewards: 'النقاط والمكافآت',
  ai_voice_control: 'المساعد الذكي',
  student_portal: 'لوحة الطالب',
  community_support_team: 'الدعم والأمان والفريق',
};

const CANONICAL_BUTTON_STEPS: Record<TourSceneKey, TourButtonStep[]> = {
  intro_auth: [
    {
      targetId: 'role_tabs',
      buttonLabel: 'تبويبات الصلاحيات (طالب · معلم · شيخ · فريق العمل)',
      explanation: 'تختار من هنا نوع حسابك قبل الدخول؛ الطالب بكود STD، والمعلم بكود tch_، والشيخ بالاسم والهاتف، وفريق العمل برمز التطوير.',
    },
    {
      targetId: 'auth_inputs',
      buttonLabel: 'حقول الدخول وأيقونة العين لكلمة المرور',
      explanation: 'اكتب اسم المستخدم أو كود الطالب أو رقم الهاتف مع كلمة المرور، واضغط أيقونة العين لإظهار كلمة المرور والتأكد منها قبل الدخول.',
    },
    {
      targetId: 'login_submit',
      buttonLabel: 'زر «دخول» وزر «إنشاء حساب جديد»',
      explanation: 'زر دخول يفتح لوحتك فوراً مع حفظ الجلسة، بينما زر إنشاء حساب جديد ينقلك لتسجيل طالب جديد أو تقديم طلب انضمام معلم.',
    },
    {
      targetId: 'quick_accounts',
      buttonLabel: 'الحسابات المرتبطة و«فيديو الشرح» و«تثبيت التطبيق»',
      explanation: 'تظهر هنا حسابات الطلاب المرتبطة على نفس الجهاز (حتى 3 حسابات) للدخول بنقرة واحدة، مع أزرار تثبيت التطبيق ومشاهدة فيديو الشرح.',
    },
  ],
  topbar_overview: [
    {
      targetId: 'top_tour',
      buttonLabel: 'زر «فيديو شرح المنصة»',
      explanation: 'زر أزرق ثابت في أعلى المنصة يفتح هذا الدليل التفاعلي بالذكاء الاصطناعي لتصفح شرح كل زر في أي وقت.',
    },
    {
      targetId: 'top_notif',
      buttonLabel: 'زر جرس الإشعارات',
      explanation: 'للشيخ وفريق العمل؛ يفتح نافذة إرسال إشعار فوري للجميع أو لحلقة معينة أو لطالب محدد ويصل في نفس اللحظة.',
    },
    {
      targetId: 'top_refresh',
      buttonLabel: 'زر «تحديث»',
      explanation: 'يعيد تحميل أحدث الإحصائيات والطلاب والحضور والنقاط مباشرة من الخادم مع استمرار التحديث التلقائي المباشر.',
    },
    {
      targetId: 'top_add_logout',
      buttonLabel: 'زرا «إضافة حساب» و«خروج»',
      explanation: 'زر إضافة حساب يرجعك لبوابة الدخول لفتح حساب آخر على المنصة، وزر خروج ينهي جلستك الحالية بأمان تام.',
    },
  ],
  students_bar: [
    {
      targetId: 'btn_add_student',
      buttonLabel: 'نموذج وزر «إضافة طالب وتفعيله فوراً»',
      explanation: 'أدخل اسم الطالب وهاتفه وعمره واختر هل هو خاتم للقرآن أم لا وحلقته، وبالضغط يتم إنشاء كوده واسم مستخدمه وتفعيله فوراً.',
    },
    {
      targetId: 'btn_open_wirds',
      buttonLabel: 'زر «تقييم الماضي واللوح» على شريط الطالب',
      explanation: 'بضغطة على أي طالب أو هذا الزر تُفتح بطاقة التسميع اليومي الخاصة به مباشرة لوضع أوراده ورصد درجاته.',
    },
    {
      targetId: 'btn_att_present_absent',
      buttonLabel: 'زرا الحضور السريع: «حاضر» و«غائب (-20)»',
      explanation: 'سجل حضور الطالب أو غيابه من نفس الشريط بضغطة واحدة؛ وعند اختيار غائب يُخصم 20 نقطة تلقائياً من رصيده.',
    },
    {
      targetId: 'btn_att_excused_actions',
      buttonLabel: 'أزرار «بعذر» و«إيقاف / تفعيل» و«حذف»',
      explanation: 'زر بعذر يوثق العذر ويسترد الـ20 نقطة المخصومة تلقائياً بالمعاملة العكسية، وتتيح أزرار الحالة تعليق الحساب أو تفعيله.',
    },
  ],
  wirds_grading: [
    {
      targetId: 'btn_toggle_khatem',
      buttonLabel: 'زر تبديل حالة الطالب «خاتم / غير خاتم»',
      explanation: 'يحوّل مسار الطالب بنقرة واحدة؛ فالطالب الخاتم يظهر له قسم الماضي للمراجعة فقط، وغير الخاتم يظهر له الماضي واللوح معاً.',
    },
    {
      targetId: 'btn_add_wird_draft',
      buttonLabel: 'أزرار «إضافة ماضي» و«إضافة لوح جديد» و«حفظ وإرسال»',
      explanation: 'تضيف بها أكثر من مقطع تسميع في نفس اليوم مع ملاحظات وتاريخ مستهدف، ثم تضغط حفظ وإرسال ليظهر فوراً في صفحة الطالب.',
    },
    {
      targetId: 'btn_grade_numbers',
      buttonLabel: 'أزرار رصد الدرجة السريعة «10 / 9 / 8 / 7»',
      explanation: 'ترصد درجة الطالب فورياً وتضيف نقاط الحفظ اليومي لحسابه مع تسجيل المقيّم وتوقيت التقييم تلقائياً.',
    },
    {
      targetId: 'btn_grade_repeat_next',
      buttonLabel: 'زر «إعادة» وخانة «حفظ الغد» وزر «حذف»',
      explanation: 'اختيار «إعادة» يرحّل نفس المقرر تلقائياً ليوم الغد دون حذف السجل، وتساعدك خانة الغد في كتابة المقرر التالي مباشرة.',
    },
  ],
  teachers_groups: [
    {
      targetId: 'btn_teacher_approve',
      buttonLabel: 'أزرار «اعتماد وتفعيل» و«تعليق / حذف» المعلمين',
      explanation: 'في تبويب إدارة المعلمين يعتمد الشيخ طلبات المعلمين الجدد لتفعيل دخولهم، أو يعلق أي حساب عند الحاجة.',
    },
    {
      targetId: 'btn_create_group',
      buttonLabel: 'نموذج وزر «إنشاء حلقة جديدة»',
      explanation: 'أنشئ حلقة تحفيظ وحدد المعلم المسؤول وأيام الانعقاد والهدف اليومي من الصفحات ليختارها الطلاب عند التسجيل.',
    },
    {
      targetId: 'btn_assign_task',
      buttonLabel: 'أزرار «تسجيل تسميع مخصص» و«إرسال واجب»',
      explanation: 'من تبويب الحلقات يمكنك تسجيل تسميع مخصص بالآيات والتكرار أو إرسال واجب وتكليف لحلقة كاملة أو طالب معين.',
    },
    {
      targetId: 'btn_reg_toggles',
      buttonLabel: 'مفاتيح «فتح تسجيل الطلاب والمعلمين» وزر «حفظ»',
      explanation: 'من تبويب إدارة التسجيل تفتح أو تغلق استقبال حسابات جديدة للطلاب أو المعلمين بضغطة واحدة وتُحفظ فوراً.',
    },
  ],
  attendance_cron: [
    {
      targetId: 'btn_cron_cycle',
      buttonLabel: 'مؤشر الدورة اليومية (تجدد تلقائي 3:00 صباحاً بتوقيت القاهرة)',
      explanation: 'تتجدد صفحة اليوم الدراسي تلقائياً الساعة الثالثة فجراً بتوقيت القاهرة لبدء تسجيل حضور وتسميع اليوم الجديد بدقة.',
    },
    {
      targetId: 'btn_mark_attendance',
      buttonLabel: 'نموذج وزر «اعتماد الحضور والغياب بالتاريخ»',
      explanation: 'اختر الطالب والتاريخ والحالة (حاضر أو غائب أو بعذر) واكتب السبب ثم اضغط اعتماد لتحديث السجل والنقاط فوراً.',
    },
    {
      targetId: 'btn_add_holiday',
      buttonLabel: 'نموذج وزر «إضافة عطلة رسمية»',
      explanation: 'سجل تواريخ الإجازات والأعياد الرسمية ليتم استثناء هذه الأيام تلقائياً من احتساب الغياب على جميع الطلاب.',
    },
    {
      targetId: 'btn_absence_ledger',
      buttonLabel: 'جدول «دفتر خصومات الغياب والمعاملات العكسية»',
      explanation: 'يعرض بشفافية كل خصم (-20 نقطة) مع توضيح ما إذا كان نشطاً أو تم استرداده (+20 نقطة) بعد تقديم العذر.',
    },
  ],
  points_rewards: [
    {
      targetId: 'btn_points_adjust',
      buttonLabel: 'نموذج «تسجيل معاملة النقاط» واستعراض السجل',
      explanation: 'أضف مكافأة تشجيعية أو خصم تكرار (-5) أو تعديل إداري لأي طالب مع كتابة السبب والاطلاع على كشف نقاطه الكامل.',
    },
    {
      targetId: 'btn_create_reward',
      buttonLabel: 'نموذج وزر «إضافة مكافأة جديدة» مع صورة',
      explanation: 'أضف جائزة جديدة لكتالوج المنصة مع تحديد قيمتها بالنقاط وعدد القطع المتاحة وإرفاق صورة توضيحية لها.',
    },
    {
      targetId: 'btn_reward_approve_reject',
      buttonLabel: 'أزرار «اعتماد» و«رفض» طلبات المكافآت',
      explanation: 'عند طلب الطالب لجائزة يظهر طلبه هنا؛ وبالضغط على اعتماد تُخصم النقاط وتُحجز الجائزة، أو رفض لإعادة النقاط للطالب.',
    },
    {
      targetId: 'btn_delete_reward',
      buttonLabel: 'زر «حذف الجائزة»',
      explanation: 'لإزالة أي جائزة انتهت كميتها أو لم تعد متاحة في المتجر من قائمة المكافآت الظاهرة للطلاب.',
    },
  ],
  ai_voice_control: [
    {
      targetId: 'btn_ai_mic',
      buttonLabel: 'زر «الميكروفون» (الإدخال الصوتي العربي)',
      explanation: 'اضغط وتحدث بالعربية بصوتك مباشرة؛ يقوم النموذج بتفريغ كلامك نصياً وتنفيذه كسؤال تجويد أو أمر إداري للشيخ.',
    },
    {
      targetId: 'btn_ai_send_quick',
      buttonLabel: 'زر «إرسال» وأزرار «الأوامر السريعة الجاهزة»',
      explanation: 'اختصر الوقت بضغط أوامر جاهزة مثل عرض ملخص اليوم أو تعديل نقاط أو تحضير طالب، فينفذ الذكاء الاصطناعي الأداة فعلياً.',
    },
    {
      targetId: 'btn_ai_speak_mute',
      buttonLabel: 'زرا «سماع الرد صوتياً» و«إيقاف القراءة»',
      explanation: 'يحول رد المساعد الذكي إلى صوت عربي طبيعي مسموع، ويمكنك كتمه أو إعادة سماعه في أي وقت.',
    },
    {
      targetId: 'btn_ai_rules_save',
      buttonLabel: 'مفاتيح «تفعيل المساعد» وقواعده وزر «حفظ»',
      explanation: 'من إدارة المساعد الذكي يتحكم الشيخ والفريق في تشغيل المساعد وتعديل تعليماته العامة وصلاحيات تنفيذ الأوامر.',
    },
  ],
  student_portal: [
    {
      targetId: 'btn_std_tabs',
      buttonLabel: 'شريط تبويبات الطالب السريعة',
      explanation: 'يتنقل الطالب بين لوحة الطالب، الماضي واللوح، النقاط والحضور، المكافآت، جروب المنصة، الدعم الفني، الإشعارات، وحسابي.',
    },
    {
      targetId: 'btn_std_redeem',
      buttonLabel: 'زر «طلب الجائزة الآن» في صفحة المكافآت',
      explanation: 'يستعرض الطالب الجوائز المتاحة وعدد نقاطها، وبضغطة زر يرسل طلب استبدال جائزة فور اكتمال رصيده.',
    },
    {
      targetId: 'btn_std_switcher',
      buttonLabel: 'زر «تبديل الحساب (3/3)»',
      explanation: 'ميزة مخصصة للأسرة لربط حتى 3 حسابات طلاب على نفس الهاتف والتبديل بين حسابات الأبناء بلمسة واحدة دون خروج.',
    },
    {
      targetId: 'btn_std_add_remove',
      buttonLabel: 'أزرار «إضافة حساب طالب آخر» و«إزالة»',
      explanation: 'تتيح ربط حساب طالب جديد بنفس الجهاز (بحد أقصى 3 حسابات) أو إزالة حساب مرتبط بنقرة واحدة.',
    },
  ],
  community_support_team: [
    {
      targetId: 'btn_community_support',
      buttonLabel: 'زرا «جروب المنصة» و«تواصل مع دعم المنصة»',
      explanation: 'جروب المنصة يجمع الطلاب والمعلمين والشيخ بالرسائل والصور الفورية، وزر الدعم يفتح تذكرة مباشرة لفريق التطوير.',
    },
    {
      targetId: 'btn_settings_security',
      buttonLabel: 'أزرار «حفظ الإعدادات» و«تدوير رمز فريق التطوير»',
      explanation: 'لضبط اسم المنصة وقيم نقاط الحفظ والتكرار والغياب، بينما ينفرد الشيخ المالك بزر تدوير أو تعطيل رمز فريق العمل.',
    },
    {
      targetId: 'btn_team_tools',
      buttonLabel: 'أزرار فريق التطوير (معاينة طالب · قاعدة البيانات · سجل التدقيق)',
      explanation: 'تتيح لفريق العمل معاينة حساب أي طالب لحل مشكلته بتوثيق كامل، وفحص اتصال قاعدة PostgreSQL السحابية وسجل التدقيق.',
    },
    {
      targetId: 'btn_team_lock',
      buttonLabel: 'زر «قفل المنصة للتحديثات / إلغاء القفل»',
      explanation: 'زر طوارئ وصيانة لفريق العمل يغلق المنصة أمام المستخدمين مؤقتاً أثناء التحديثات ويعيد فتحها فوراً عند الانتهاء.',
    },
  ],
};

function buildCuratedPlatformTourScript(
  academyName: string,
  focusRole: TourFocusRole
): PlatformTourScript {
  const allScenes: PlatformTourScene[] = [
    {
      id: 'scene_1_intro_auth',
      sceneKey: 'intro_auth',
      sidebarLabel: SIDEBAR_LABELS.intro_auth,
      title: 'بوابة الدخول وتبويبات الصلاحيات والحسابات السريعة',
      badge: 'الشاشة الأولى',
      summaryPoints: [
        'اختيار تبويب الطالب أو المعلم أو الشيخ أو فريق العمل',
        'حقول الدخول مع أيقونة إظهار كلمة المرور وإنشاء حساب جديد',
        'الدخول السريع حتى 3 طلاب على الجهاز وتثبيت التطبيق PWA',
      ],
      buttonSteps: CANONICAL_BUTTON_STEPS.intro_auth,
      narration:
        'أهلاً بكم في جولة نموذج الذكاء الاصطناعي داخل منصة دار القرآن الكريم. نبدأ من بوابة الدخول: في الأعلى أربعة أزرار للتبويب بين الطالب والمعلم والشيخ وفريق العمل. بعد كتابة بياناتك وتجربة أيقونة العين لإظهار كلمة المرور، تضغط زر دخول أو زر إنشاء حساب جديد، كما تجد بالأسفل أزرار الدخول السريع لثلاثة حسابات طلاب وزر تثبيت التطبيق وزر فيديو الشرح.',
      durationHintSec: 22,
    },
    {
      id: 'scene_2_topbar_overview',
      sceneKey: 'topbar_overview',
      sidebarLabel: SIDEBAR_LABELS.topbar_overview,
      title: 'الشريط العلوي وأزرار التنقل في لوحة القيادة',
      badge: 'الشريط العلوي',
      summaryPoints: [
        'زر فيديو شرح المنصة وجرس إرسال الإشعارات الفورية',
        'زر تحديث الأرقام والبيانات مباشرة من الخادم',
        'زرا إضافة حساب آخر وتسجيل الخروج الآمن',
      ],
      buttonSteps: CANONICAL_BUTTON_STEPS.topbar_overview,
      narration:
        'بعد الدخول ننتقل إلى الشريط العلوي للوحة القيادة: أول زر هو فيديو شرح المنصة لفتح هذا الدليل، وبجانبه زر جرس الإشعارات لإرسال تنبيه فوري للطلاب أو الحلقات. ثم زر تحديث لجلب أحدث الإحصائيات، وأخيراً زر إضافة حساب لفتح حساب آخر بسهولة وزر خروج لإنهاء الجلسة بأمان.',
      durationHintSec: 20,
    },
    {
      id: 'scene_3_students_bar',
      sceneKey: 'students_bar',
      sidebarLabel: SIDEBAR_LABELS.students_bar,
      title: 'تبويب إدارة الطلاب وأزرار التحضير السريع من الشريط',
      badge: 'إدارة الطلاب',
      summaryPoints: [
        'نموذج إضافة طالب جديد وتوليد كوده وتفعيله فوراً',
        'فتح بطاقة الماضي واللوح مباشرة من شريط اسم الطالب',
        'أزرار حاضر وغائب (-20) وبعذر (+20 عكسي) وإيقاف الحساب',
      ],
      buttonSteps: CANONICAL_BUTTON_STEPS.students_bar,
      narration:
        'نضغط من القائمة الجانبية على إدارة الطلاب: من الأعلى نملأ نموذج إضافة طالب جديد ونحدد هل هو خاتم للقرآن وحلقته ثم نضغط إنشاء وتفعيل فوراً. وعلى شريط كل طالب نجد زر تقييم الماضي واللوح، وبجانبه ثلاثة أزرار سريعة للحضور: حاضر، وغائب الذي يخصم عشرين نقطة، وبعذر الذي يستردها تلقائياً، إضافة لأزرار الإيقاف والحذف.',
      durationHintSec: 22,
    },
    {
      id: 'scene_4_wirds_grading',
      sceneKey: 'wirds_grading',
      sidebarLabel: SIDEBAR_LABELS.wirds_grading,
      title: 'بطاقة التسميع اليومي (الماضي واللوح والدرجات والإعادة)',
      badge: 'التسميع اليومي',
      summaryPoints: [
        'زر تبديل حالة الطالب بين خاتم (ماضي فقط) وغير خاتم',
        'أزرار إضافة مقاطع الماضي واللوح وإرسالها لجدول الطالب',
        'أزرار 10، 9، 8، 7 وزر إعادة للترحيل التلقائي للغد',
      ],
      buttonSteps: CANONICAL_BUTTON_STEPS.wirds_grading,
      narration:
        'عند فتح بطاقة التسميع للطالب نرى زر تبديل حالة خاتم أو غير خاتم ليُخفي اللوح الجديد تلقائياً عن الخاتم. بعدها نستخدم أزرار إضافة ماضي وإضافة لوح جديد ثم حفظ وإرسال. وعند سماع التلاوة نضغط مباشرة على أزرار الدرجات من عشرة إلى سبعة، أو نضغط زر إعادة ليرحّل المقرر تلقائياً ليوم الغد، مع خانة كتابة حفظ الغد وزر الحذف.',
      durationHintSec: 23,
    },
    {
      id: 'scene_5_teachers_groups',
      sceneKey: 'teachers_groups',
      sidebarLabel: SIDEBAR_LABELS.teachers_groups,
      title: 'إدارة المعلمين والحلقات وإعدادات فتح التسجيل',
      badge: 'المعلمون والحلقات',
      summaryPoints: [
        'أزرار اعتماد وتفعيل المعلمين الجدد أو تعليقهم',
        'إنشاء الحلقات وتعيين المعلم وهدف الصفحات اليومي',
        'مفاتيح فتح وغلق تسجيل الطلاب والمعلمين الفوري',
      ],
      buttonSteps: CANONICAL_BUTTON_STEPS.teachers_groups,
      narration:
        'نقلب الآن إلى إدارة المعلمين والحلقات: يضغط الشيخ على زر اعتماد وتفعيل لقبول المعلمين الجدد، ثم في تبويب الحلقات نضغط إنشاء حلقة جديدة لتحديد اسمها ومعلمها وأيامها، كما تتيح أزرار التسميع المخصص والواجب متابعة إضافية. وفي تبويب إدارة التسجيل نجد مفاتيح فتح أو إغلاق تسجيل الطلاب والمعلمين وزر حفظ.',
      durationHintSec: 21,
    },
    {
      id: 'scene_6_attendance_cron',
      sceneKey: 'attendance_cron',
      sidebarLabel: SIDEBAR_LABELS.attendance_cron,
      title: 'إدارة الحضور والغياب والعطلات وتجدد 3 صباحاً',
      badge: 'الحضور والعطلات',
      summaryPoints: [
        'تجدد اليوم الدراسي تلقائياً الساعة 3:00 صباحاً بتوقيت القاهرة',
        'نموذج تسجيل الحضور والغياب بتاريخ محدد وسبب واضح',
        'إضافة العطلات الرسمية ودفتر خصومات الغياب العكسية',
      ],
      buttonSteps: CANONICAL_BUTTON_STEPS.attendance_cron,
      narration:
        'في تبويب الحضور والغياب تتجدد صفحة اليوم الدراسي تلقائياً الساعة الثالثة صباحاً بتوقيت القاهرة. نختار الطالب والتاريخ والحالة ثم نضغط زر اعتماد الحالة. وبالأسفل نستخدم نموذج إضافة عطلة رسمية حتى لا يُحتسب غياب في الإجازات، ويظهر دفتر خصومات الغياب لتتبع كل خصم وكل معاملة استرداد عكسية.',
      durationHintSec: 21,
    },
    {
      id: 'scene_7_points_rewards',
      sceneKey: 'points_rewards',
      sidebarLabel: SIDEBAR_LABELS.points_rewards,
      title: 'أزرار إدارة النقاط وكتالوج الجوائز واعتماد المكافآت',
      badge: 'النقاط والمكافآت',
      summaryPoints: [
        'منح نقاط المكافأة أو خصم التكرار (-5) مع كشف السجل',
        'إضافة جائزة جديدة بصورة وتكلفة نقاط ومخزون محدد',
        'أزرار اعتماد أو رفض طلبات المكافآت وحذف الجائزة',
      ],
      buttonSteps: CANONICAL_BUTTON_STEPS.points_rewards,
      narration:
        'ننتقل لتبويب إدارة النقاط والمكافآت: نحدد الطالب ونوع المعاملة سواء مكافأة أو خصم تكرار خمس نقاط أو تعديل إداري ثم نضغط تسجيل المعاملة. وفي تبويب الجوائز نضيف مكافأة جديدة بصورة ونحدد تكلفتها بالنقاط، وعندما يطلب الطالب جائزة نضغط زر اعتماد لخصم نقاطه أو رفض لإلغاء الطلب، مع توفر زر حذف الجائزة.',
      durationHintSec: 22,
    },
    {
      id: 'scene_8_ai_voice_control',
      sceneKey: 'ai_voice_control',
      sidebarLabel: SIDEBAR_LABELS.ai_voice_control,
      title: 'المساعد الصوتي الذكي وأزرار التحكم بالقواعد',
      badge: 'المساعد الذكي',
      summaryPoints: [
        'زر الميكروفون للتحدث بالعربية وتفريغ الصوت فوراً',
        'أزرار الإرسال والأوامر السريعة التنفيذية للشيخ',
        'تشغيل الرد صوتياً ومفاتيح إدارة وقواعد المساعد',
      ],
      buttonSteps: CANONICAL_BUTTON_STEPS.ai_voice_control,
      narration:
        'في قسم المساعد الذكي نضغط زر الميكروفون للتحدث بالعربية مباشرة، أو نختار من أزرار الأوامر السريعة الجاهزة ثم نضغط إرسال فينفذ المساعد أوامر الشيخ فعلياً على المنصة. كما يتيح زر سماع الرد صوتياً الاستماع للإجابة بصوت عربي واضح، ومن الإعدادات نضبط مفاتيح تفعيل المساعد وقواعده ثم نضغط حفظ.',
      durationHintSec: 21,
    },
    {
      id: 'scene_9_student_portal',
      sceneKey: 'student_portal',
      sidebarLabel: SIDEBAR_LABELS.student_portal,
      title: 'جولة في لوحة الطالب وتبديل حتى 3 حسابات على الجهاز',
      badge: 'بوابة الطالب',
      summaryPoints: [
        'تبويبات الماضي واللوح والنقاط والحضور والإشعارات وحسابي',
        'زر طلب الجائزة الآن من كتالوج المكافآت',
        'زر تبديل الحساب للتنقل بين 3 طلاب على نفس الجهاز',
      ],
      buttonSteps: CANONICAL_BUTTON_STEPS.student_portal,
      narration:
        'والآن نقلب داخل واجهة الطالب: يرى الطالب في الأعلى وفي القائمة أزرار لوحة الطالب والماضي واللوح والنقاط والحضور والإشعارات وحسابي. وفي صفحة المكافآت يضغط زر طلب الجائزة الآن عند اكتمال نقاطه. كما يوجد زر تبديل الحساب لفتح نافذة التنقل السريع بين حتى ثلاثة إخوة على نفس الهاتف بأزرار إضافة حساب وإزالة.',
      durationHintSec: 22,
    },
    {
      id: 'scene_10_community_support_team',
      sceneKey: 'community_support_team',
      sidebarLabel: SIDEBAR_LABELS.community_support_team,
      title: 'جروب المنصة والدعم الفني والأمان وأزرار فريق التطوير',
      badge: 'الدعم والفريق',
      summaryPoints: [
        'أزرار جروب المنصة الجماعي وفتح تذاكر دعم الطلاب بالصور',
        'حفظ إعدادات المنصة وتدوير رمز فريق العمل من حساب الشيخ',
        'أدوات الفريق: معاينة طالب وقاعدة PostgreSQL وزر قفل المنصة',
      ],
      buttonSteps: CANONICAL_BUTTON_STEPS.community_support_team,
      narration:
        'في المحطة الأخيرة نستعرض زر جروب المنصة للدردشة الجماعية وزر تواصل مع دعم المنصة لرفع المشكلات بالصور. ومن إعدادات الأمان ينفرد الشيخ بزر تدوير أو تعطيل رمز فريق العمل. وأخيراً يملك فريق التطوير أزرار معاينة حساب الطالب، وفحص قاعدة البيانات السحابية، وسجل التدقيق، وزر قفل المنصة للتحديثات عند الصيانة.',
      durationHintSec: 23,
    },
  ];

  const sceneByKey = new Map(allScenes.map((s) => [s.sceneKey, s]));
  const pick = (keys: TourSceneKey[]) => keys.map((k) => sceneByKey.get(k)!).filter(Boolean);

  const selected =
    focusRole === 'student'
      ? pick([
          'intro_auth',
          'student_portal',
          'wirds_grading',
          'attendance_cron',
          'points_rewards',
          'ai_voice_control',
          'community_support_team',
        ])
      : focusRole === 'sheikh_teacher'
      ? pick([
          'intro_auth',
          'topbar_overview',
          'students_bar',
          'wirds_grading',
          'teachers_groups',
          'attendance_cron',
          'points_rewards',
          'ai_voice_control',
          'community_support_team',
        ])
      : focusRole === 'team'
      ? pick([
          'intro_auth',
          'topbar_overview',
          'students_bar',
          'ai_voice_control',
          'community_support_team',
        ])
      : allScenes;

  return {
    title: `جولة نموذج الذكاء الاصطناعي في ${academyName}`,
    subtitle: 'شرح تفاعلي بالصوت والمؤشر الذكي لكل شاشة وكل زر في المنصة بالتفصيل',
    focusRole,
    model: 'gemini-3.8-flash-lite-tts',
    scriptSource: 'curated_fallback',
    modelNotice: null,
    scenes: selected,
  };
}

export async function generatePlatformTourScript(params: {
  focusRole?: TourFocusRole;
  forceRefresh?: boolean;
}): Promise<PlatformTourScript> {
  const ai = getAiClient();
  const settings = await db.get<{ academy_name: string }>(
    'SELECT academy_name FROM platform_settings WHERE id = 1'
  );
  const academyName =
    settings?.academy_name || 'منصة مكتب الشيخ محمد عمارة السعدني لتحفيظ القرآن الكريم';

  const focusRole: TourFocusRole =
    params.focusRole && ['all', 'sheikh_teacher', 'student', 'team'].includes(params.focusRole)
      ? params.focusRole
      : 'all';

  if (!params.forceRefresh) {
    try {
      const cachedRow = await db.get<{ script_json: string }>(
        'SELECT script_json FROM tour_script_cache WHERE focus_role = ?',
        focusRole
      );
      if (cachedRow?.script_json) {
        const parsedCached = JSON.parse(cachedRow.script_json) as PlatformTourScript;
        if (parsedCached && Array.isArray(parsedCached.scenes) && parsedCached.scenes.length > 0) {
          return parsedCached;
        }
      }
    } catch {
      // Ignore corrupt cache
    }
  }

  const curatedBase = buildCuratedPlatformTourScript(academyName, focusRole);
  if (!ai) {
    return curatedBase;
  }

  const targetKeys = curatedBase.scenes.map((s) => s.sceneKey);

  const buttonsCatalog = targetKeys
    .map((key) => {
      const steps = CANONICAL_BUTTON_STEPS[key]
        .map((b) => `  - targetId="${b.targetId}" | الزر="${b.buttonLabel}" | المعنى="${b.explanation}"`)
        .join('\n');
      return `الشاشة [${key}] (${SIDEBAR_LABELS[key]}):\n${steps}`;
    })
    .join('\n\n');

  const systemPrompt = [
    `أنت نموذج الذكاء الاصطناعي المرشد داخل «${academyName}».`,
    'تظهر في فيديو تفاعلي وأنت تتنقل فعلياً بمؤشر الذكاء الاصطناعي داخل شاشات المنصة الحقيقية، تضغط على التبويبات والأزرار واحداً تلو الآخر وتشرح وظيفة كل زر للمستخدم بالتفصيل وبأسلوب عربي فصيح واضح ومباشر.',
    'الالتزام الصارم بترتيب الشاشات والأزرار التالية دون اختراع أزرار غير موجودة:',
    buttonsCatalog,
    'لكل مشهد من المشاهد المطلوبة:',
    '1) اكتب title واضحاً بالعربية، وbadge من كلمتين.',
    '2) اكتب summaryPoints من 3 نقاط مختصرة.',
    '3) أرجع buttonSteps بنفس targetId المحددة لتلك الشاشة وبنفس الترتيب، مع buttonLabel دقيق وexplanation من 15 إلى 28 كلمة تشرح ما يحدث عند الضغط على الزر.',
    '4) اكتب narration (60 إلى 95 كلمة عربية مضبوطة وسلسة بدون رموز تنسيق أو إيموجي) تتحدث فيه بصيغة المرشد الذي يضغط على الأزرار واحداً تلو الآخر ويشرح كل زر بالتفصيل.',
  ].join('\n');

  try {
    const candidateModels = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'] as const;
    let usedModel: string = candidateModels[0];
    let rawText = '';
    let lastModelErr: unknown = null;

    for (const candidateModel of candidateModels) {
      try {
        const response = await ai.models.generateContent({
          model: candidateModel,
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text: `أنشئ سيناريو الفيديو التفاعلي للشاشات التالية بالترتيب الدقيق: ${targetKeys.join(', ')}. ركز على شرح كل زر بالضغط عليه خطوة بخطوة.`,
                },
              ],
            },
          ],
          config: {
            systemInstruction: systemPrompt,
            thinkingConfig:
              candidateModel === 'gemini-4-hydrogen'
                ? { thinkingLevel: ThinkingLevel.LOW }
                : undefined,
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                subtitle: { type: Type.STRING },
                scenes: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      sceneKey: {
                        type: Type.STRING,
                        enum: VALID_SCENE_KEYS,
                      },
                      title: { type: Type.STRING },
                      badge: { type: Type.STRING },
                      summaryPoints: {
                        type: Type.ARRAY,
                        items: { type: Type.STRING },
                      },
                      buttonSteps: {
                        type: Type.ARRAY,
                        items: {
                          type: Type.OBJECT,
                          properties: {
                            targetId: { type: Type.STRING },
                            buttonLabel: { type: Type.STRING },
                            explanation: { type: Type.STRING },
                          },
                          required: ['targetId', 'buttonLabel', 'explanation'],
                        },
                      },
                      narration: { type: Type.STRING },
                      durationHintSec: { type: Type.INTEGER },
                    },
                    required: ['sceneKey', 'title', 'badge', 'summaryPoints', 'buttonSteps', 'narration', 'durationHintSec'],
                  },
                },
              },
              required: ['title', 'subtitle', 'scenes'],
            },
          },
        });
        rawText = response.text?.trim() || '';
        if (rawText) {
          usedModel = candidateModel;
          break;
        }
      } catch (modelErr) {
        lastModelErr = modelErr;
      }
    }

    if (!rawText) {
      throw lastModelErr || new Error('لم يُرجع الذكاء الاصطناعي نصاً.');
    }

    const parsed = JSON.parse(rawText) as {
      title?: string;
      subtitle?: string;
      scenes?: Array<Partial<PlatformTourScene>>;
    };

    if (!Array.isArray(parsed.scenes) || parsed.scenes.length === 0) {
      return curatedBase;
    }

    const generatedByKey = new Map<TourSceneKey, Partial<PlatformTourScene>>();
    for (const s of parsed.scenes) {
      if (s.sceneKey && VALID_SCENE_KEYS.includes(s.sceneKey as TourSceneKey)) {
        generatedByKey.set(s.sceneKey as TourSceneKey, s);
      }
    }

    const mergedScenes: PlatformTourScene[] = curatedBase.scenes.map((fallbackScene, idx) => {
      const aiScene = generatedByKey.get(fallbackScene.sceneKey);
      if (!aiScene) return fallbackScene;

      const canonicalSteps = CANONICAL_BUTTON_STEPS[fallbackScene.sceneKey];
      const aiStepById = new Map(
        (Array.isArray(aiScene.buttonSteps) ? aiScene.buttonSteps : [])
          .filter((b): b is TourButtonStep => Boolean(b && typeof b.targetId === 'string'))
          .map((b) => [b.targetId, b])
      );

      const mergedSteps: TourButtonStep[] = canonicalSteps.map((canon) => {
        const aiBtn = aiStepById.get(canon.targetId);
        return {
          targetId: canon.targetId,
          buttonLabel:
            aiBtn?.buttonLabel && aiBtn.buttonLabel.trim().length > 2
              ? aiBtn.buttonLabel.trim().slice(0, 80)
              : canon.buttonLabel,
          explanation:
            aiBtn?.explanation && aiBtn.explanation.trim().length > 8
              ? aiBtn.explanation.trim().slice(0, 220)
              : canon.explanation,
        };
      });

      const points = Array.isArray(aiScene.summaryPoints)
        ? aiScene.summaryPoints
            .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
            .map((p) => p.trim().slice(0, 90))
            .slice(0, 3)
        : [];

      const narration =
        typeof aiScene.narration === 'string' && aiScene.narration.trim().length > 20
          ? cleanTextForSpeech(aiScene.narration, 1150)
          : fallbackScene.narration;

      return {
        id: `scene_${idx + 1}_${fallbackScene.sceneKey}`,
        sceneKey: fallbackScene.sceneKey,
        sidebarLabel: SIDEBAR_LABELS[fallbackScene.sceneKey],
        title:
          typeof aiScene.title === 'string' && aiScene.title.trim()
            ? aiScene.title.trim().slice(0, 85)
            : fallbackScene.title,
        badge:
          typeof aiScene.badge === 'string' && aiScene.badge.trim()
            ? aiScene.badge.trim().slice(0, 40)
            : fallbackScene.badge,
        summaryPoints: points.length > 0 ? points : fallbackScene.summaryPoints,
        buttonSteps: mergedSteps,
        narration,
        durationHintSec: Math.max(16, Math.min(36, Number(aiScene.durationHintSec) || fallbackScene.durationHintSec)),
      };
    });

    const finalScript: PlatformTourScript = {
      title:
        typeof parsed.title === 'string' && parsed.title.trim()
          ? parsed.title.trim()
          : curatedBase.title,
      subtitle:
        typeof parsed.subtitle === 'string' && parsed.subtitle.trim()
          ? parsed.subtitle.trim()
          : curatedBase.subtitle,
      focusRole,
      model: usedModel,
      scriptSource: 'gemini_live',
      modelNotice: null,
      scenes: mergedScenes,
    };

    await db
      .run(
        `INSERT INTO tour_script_cache (focus_role, script_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT (focus_role) DO UPDATE SET
           script_json = EXCLUDED.script_json,
           updated_at = EXCLUDED.updated_at`,
        focusRole,
        JSON.stringify(finalScript),
        new Date().toISOString()
      )
      .catch(() => undefined);

    return finalScript;
  } catch (err) {
    const errText = String(err);
    await logTechnical('warn', 'gemini_tour_video', 'استخدام السيناريو الإرشادي المعتمد مع التعليق الصوتي الذكي', errText);
    return curatedBase;
  }
}

export class TourAudioError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
  }
}

export async function synthesizeTourSceneAudio(text: string): Promise<string> {
  const cleaned = cleanTextForSpeech(text, 1250);
  if (!cleaned) {
    throw new TourAudioError('نص التعليق الصوتي فارغ.', 400);
  }
  const result = await synthesizeArabicSpeechDetailed(cleaned, 1250);
  if (!result.audioBase64) {
    throw new TourAudioError(
      result.errorMessage || 'تعذر توليد التعليق الصوتي لهذا المشهد حالياً.',
      result.errorStatus || 400
    );
  }
  return result.audioBase64;
}

