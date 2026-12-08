import { db, logAudit, logTechnical } from './db.ts';
import { getCairoHourMinute } from './security.ts';
import { broadcastNotificationToUser } from './realtime.ts';

export interface PointsSummary {
  balance: number;
  memorizationPoints: number;
  repetitionDeductions: number;
  absenceDeductions: number;
  rewards: number;
  adminAdjustments: number;
  reversals: number;
  transactions: Array<{
    id: number;
    student_id: number;
    category: string;
    amount: number;
    attendance_date: string | null;
    reference_id: string | null;
    reason: string;
    created_by_role: string;
    created_by_label: string;
    reversed_transaction_id: number | null;
    created_at: string;
  }>;
}

export async function getStudentPointsSummary(studentId: number): Promise<PointsSummary> {
  const agg = (await db.get<Omit<PointsSummary, 'transactions'>>(
    `SELECT
      COALESCE(SUM(amount), 0) AS "balance",
      COALESCE(SUM(CASE WHEN category = 'memorization' THEN amount ELSE 0 END), 0) AS "memorizationPoints",
      COALESCE(SUM(CASE WHEN category = 'repetition_deduction' THEN amount ELSE 0 END), 0) AS "repetitionDeductions",
      COALESCE(SUM(CASE WHEN category = 'absence_deduction' THEN amount ELSE 0 END), 0) AS "absenceDeductions",
      COALESCE(SUM(CASE WHEN category = 'reward' THEN amount ELSE 0 END), 0) AS "rewards",
      COALESCE(SUM(CASE WHEN category = 'admin_adjustment' THEN amount ELSE 0 END), 0) AS "adminAdjustments",
      COALESCE(SUM(CASE WHEN category = 'reversal' THEN amount ELSE 0 END), 0) AS "reversals"
    FROM points_transactions
    WHERE student_id = ?`,
    studentId
  )) || {
    balance: 0,
    memorizationPoints: 0,
    repetitionDeductions: 0,
    absenceDeductions: 0,
    rewards: 0,
    adminAdjustments: 0,
    reversals: 0,
  };

  const transactions = await db.all<PointsSummary['transactions'][number]>(
    `SELECT id, student_id, category, amount, attendance_date, reference_id, reason,
            created_by_role, created_by_label, reversed_transaction_id, created_at
     FROM points_transactions
     WHERE student_id = ?
     ORDER BY created_at DESC, id DESC`,
    studentId
  );

  return {
    balance: Number(agg.balance || 0),
    memorizationPoints: Number(agg.memorizationPoints || 0),
    repetitionDeductions: Number(agg.repetitionDeductions || 0),
    absenceDeductions: Number(agg.absenceDeductions || 0),
    rewards: Number(agg.rewards || 0),
    adminAdjustments: Number(agg.adminAdjustments || 0),
    reversals: Number(agg.reversals || 0),
    transactions,
  };
}

export async function createNotification(params: {
  userId: number;
  targetRole?: string;
  title: string;
  body: string;
  type?: string;
}): Promise<void> {
  const now = new Date().toISOString();
  const info = await db.run(
    `INSERT INTO notifications (user_id, target_role, title, body, type, is_read, created_at)
     VALUES (?, ?, ?, ?, ?, 0, ?)`,
    params.userId,
    params.targetRole ?? 'student',
    params.title,
    params.body,
    params.type ?? 'info',
    now
  );

  broadcastNotificationToUser(params.userId, {
    id: info.lastInsertRowid,
    user_id: params.userId,
    title: params.title,
    body: params.body,
    type: params.type ?? 'info',
    is_read: 0,
    created_at: now,
  });
}

export async function markStudentAttendance(params: {
  studentId: number;
  attendanceDate: string;
  status: 'present' | 'absent' | 'excused';
  reason?: string;
  recordedByRole: 'sheikh' | 'teacher' | 'team' | 'system';
  recordedById?: number | null;
  recordedByLabel: string;
  isAuto?: boolean;
  impersonationSessionId?: number | null;
}): Promise<{
  status: string;
  deductionApplied: boolean;
  alreadyDeducted: boolean;
  reversalApplied: boolean;
}> {
  const result = await db.transaction(async (tx) => {
    const now = new Date().toISOString();
    const settings = await tx.get<{ absence_deduction_points: number }>(
      'SELECT absence_deduction_points FROM platform_settings WHERE id = 1'
    );
    const deductionAmount = -Math.abs(settings?.absence_deduction_points || 20);

    const existingAttendance = await tx.get<{ id: number; status: string }>(
      `SELECT id, status FROM attendance_records
       WHERE student_id = ? AND attendance_date = ?`,
      params.studentId,
      params.attendanceDate
    );

    if (existingAttendance) {
      await tx.run(
        `UPDATE attendance_records
         SET status = ?, reason = ?, recorded_by_role = ?, recorded_by_label = ?, is_auto = ?, updated_at = ?
         WHERE id = ?`,
        params.status,
        params.reason ?? null,
        params.recordedByRole,
        params.recordedByLabel,
        params.isAuto ? 1 : 0,
        now,
        existingAttendance.id
      );
    } else {
      await tx.run(
        `INSERT INTO attendance_records (
          student_id, attendance_date, status, reason, recorded_by_role, recorded_by_label, is_auto, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        params.studentId,
        params.attendanceDate,
        params.status,
        params.reason ?? null,
        params.recordedByRole,
        params.recordedByLabel,
        params.isAuto ? 1 : 0,
        now,
        now
      );
    }

    let deductionApplied = false;
    let alreadyDeducted = false;
    let reversalApplied = false;

    if (params.status === 'absent') {
      const activeAbsence = await tx.get<{ id: number }>(
        `SELECT id FROM absence_deduction_transactions
         WHERE student_id = ? AND attendance_date = ? AND status = 'active'`,
        params.studentId,
        params.attendanceDate
      );

      if (activeAbsence) {
        alreadyDeducted = true;
      } else {
        const priorRow = await tx.get<{ c: number }>(
          `SELECT COUNT(*) as c FROM absence_deduction_transactions
           WHERE student_id = ? AND attendance_date = ?`,
          params.studentId,
          params.attendanceDate
        );
        const priorCount = Number(priorRow?.c || 0);

        const uniqueKey =
          priorCount === 0
            ? `${params.studentId}:${params.attendanceDate}`
            : `${params.studentId}:${params.attendanceDate}:v${priorCount + 1}`;
        const referenceId = `absence_deduct:${uniqueKey}`;
        const reasonText =
          params.reason && params.reason.trim().length > 0
            ? `خصم غياب مؤكد (${params.attendanceDate}) — ${params.reason}`
            : `خصم غياب مؤكد بتاريخ ${params.attendanceDate}`;

        const txInfo = await tx.run(
          `INSERT INTO points_transactions (
            student_id, category, amount, attendance_date, reference_id, reason,
            created_by_role, created_by_id, created_by_label, created_at
          ) VALUES (?, 'absence_deduction', ?, ?, ?, ?, ?, ?, ?, ?)`,
          params.studentId,
          deductionAmount,
          params.attendanceDate,
          referenceId,
          reasonText,
          params.recordedByRole,
          params.recordedById ?? null,
          params.recordedByLabel,
          now
        );

        const txId = Number(txInfo.lastInsertRowid);
        await tx.run(
          `INSERT INTO absence_deduction_transactions (
            student_id, attendance_date, transaction_id, unique_deduction_key,
            amount, status, recorded_by, reason, created_at
          ) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
          params.studentId,
          params.attendanceDate,
          txId,
          uniqueKey,
          deductionAmount,
          params.recordedByLabel,
          params.reason ?? null,
          now
        );

        deductionApplied = true;
      }
    } else {
      const activeAbsence = await tx.get<{ id: number; transaction_id: number; amount: number }>(
        `SELECT id, transaction_id, amount FROM absence_deduction_transactions
         WHERE student_id = ? AND attendance_date = ? AND status = 'active'`,
        params.studentId,
        params.attendanceDate
      );

      if (activeAbsence) {
        const reversalAmount = Math.abs(activeAbsence.amount);
        const statusAr = params.status === 'present' ? 'حاضر' : 'غياب بعذر مقبول';
        const reversalRef = `absence_reversal:${activeAbsence.id}:${Date.now()}`;
        const reversalReason = `معاملة عكسية لتصحيح الغياب بتاريخ ${params.attendanceDate} إلى (${statusAr})${
          params.reason ? ` — ${params.reason}` : ''
        }`;

        const revTx = await tx.run(
          `INSERT INTO points_transactions (
            student_id, category, amount, attendance_date, reference_id, reason,
            created_by_role, created_by_id, created_by_label, reversed_transaction_id, created_at
          ) VALUES (?, 'reversal', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          params.studentId,
          reversalAmount,
          params.attendanceDate,
          reversalRef,
          reversalReason,
          params.recordedByRole,
          params.recordedById ?? null,
          params.recordedByLabel,
          activeAbsence.transaction_id,
          now
        );

        await tx.run(
          `UPDATE absence_deduction_transactions
           SET status = 'reversed', reversal_transaction_id = ?, reversed_at = ?
           WHERE id = ?`,
          Number(revTx.lastInsertRowid),
          now,
          activeAbsence.id
        );

        reversalApplied = true;
      }
    }

    return {
      status: params.status,
      deductionApplied,
      alreadyDeducted,
      reversalApplied,
    };
  });

  await logAudit({
    actorType: params.recordedByRole,
    actorId: params.recordedById ?? null,
    actorLabel: params.recordedByLabel,
    action: `attendance_${params.status}`,
    targetType: 'student',
    targetId: params.studentId,
    details: `التاريخ: ${params.attendanceDate} | خصم: ${result.deductionApplied ? 'نعم' : 'لا'} | عكس: ${
      result.reversalApplied ? 'نعم' : 'لا'
    }`,
    impersonationSessionId: params.impersonationSessionId ?? null,
  });

  if (result.deductionApplied) {
    await createNotification({
      userId: params.studentId,
      title: 'خصم غياب مؤكد (20 نقطة)',
      body: `تم تسجيل غياب بتاريخ ${params.attendanceDate} وخصم 20 نقطة من رصيدك.${
        params.reason ? ` السبب: ${params.reason}` : ''
      }`,
      type: 'warning',
    });
  } else if (result.reversalApplied) {
    await createNotification({
      userId: params.studentId,
      title: 'استرداد نقاط الغياب (20 نقطة)',
      body: `تم تصحيح حالة حضورك بتاريخ ${params.attendanceDate} وإضافة معاملة عكسية بقيمة +20 نقطة إلى رصيدك.`,
      type: 'success',
    });
  }

  return result;
}

export async function runAutoAbsenceJob(options?: {
  forceRun?: boolean;
  targetDate?: string;
  actorLabel?: string;
}): Promise<{
  executed: boolean;
  skippedReason?: string;
  date: string;
  checkedStudents: number;
  newAbsencesRecorded: number;
  alreadyMarkedOrPresent: number;
}> {
  const cairo = getCairoHourMinute();
  const targetDate = options?.targetDate || cairo.dateStr;
  const settings = await db.get<{ auto_absence_enabled: number; auto_absence_hour_cairo: number }>(
    `SELECT auto_absence_enabled, auto_absence_hour_cairo FROM platform_settings WHERE id = 1`
  );

  if (!options?.forceRun) {
    if (!settings?.auto_absence_enabled) {
      return {
        executed: false,
        skippedReason: 'الغياب التلقائي معطل في الإعدادات',
        date: targetDate,
        checkedStudents: 0,
        newAbsencesRecorded: 0,
        alreadyMarkedOrPresent: 0,
      };
    }
    const targetHour = settings.auto_absence_hour_cairo ?? 8;
    if (cairo.hour < targetHour) {
      const h12 = targetHour % 12 === 0 ? 12 : targetHour % 12;
      const period = targetHour >= 12 ? 'مساءً' : 'صباحاً';
      return {
        executed: false,
        skippedReason: `لم يحن موعد الفحص التلقائي (${h12}:00 ${period} بتوقيت القاهرة)`,
        date: targetDate,
        checkedStudents: 0,
        newAbsencesRecorded: 0,
        alreadyMarkedOrPresent: 0,
      };
    }
  }

  const holiday = await db.get<{ title: string }>(
    'SELECT title FROM official_holidays WHERE holiday_date = ?',
    targetDate
  );
  if (holiday) {
    return {
      executed: false,
      skippedReason: `عطلة رسمية: ${holiday.title}`,
      date: targetDate,
      checkedStudents: 0,
      newAbsencesRecorded: 0,
      alreadyMarkedOrPresent: 0,
    };
  }

  const students = await db.all<{ id: number }>(
    `SELECT id FROM users
     WHERE role = 'student' AND status = 'active' AND must_attend = 1`
  );

  let newAbsencesRecorded = 0;
  let alreadyMarkedOrPresent = 0;

  for (const s of students) {
    const hasAttendance = await db.get(
      `SELECT id FROM attendance_records WHERE student_id = ? AND attendance_date = ?`,
      s.id,
      targetDate
    );

    const hasRecitation = await db.get(
      `SELECT id FROM memorization_records WHERE student_id = ? AND recorded_date = ?`,
      s.id,
      targetDate
    );

    if (hasAttendance || hasRecitation) {
      alreadyMarkedOrPresent++;
      continue;
    }

    const res = await markStudentAttendance({
      studentId: s.id,
      attendanceDate: targetDate,
      status: 'absent',
      reason: 'غياب تلقائي بعد الساعة 8:00 صباحاً بتوقيت القاهرة لعدم تسجيل حضور أو تسميع',
      recordedByRole: 'system',
      recordedById: null,
      recordedByLabel: options?.actorLabel || 'المجدول التلقائي (8:00 صباحاً بتوقيت القاهرة)',
      isAuto: true,
    });

    if (res.deductionApplied) {
      newAbsencesRecorded++;
    } else {
      alreadyMarkedOrPresent++;
    }
  }

  await logTechnical(
    'info',
    'auto_absence_scheduler',
    `تشغيل فحص الغياب التلقائي لتاريخ ${targetDate}`,
    `طلاب مفحوصون: ${students.length}، حالات غياب جديدة: ${newAbsencesRecorded}، معفى/مسجل مسبقاً: ${alreadyMarkedOrPresent}`
  );

  return {
    executed: true,
    date: targetDate,
    checkedStudents: students.length,
    newAbsencesRecorded,
    alreadyMarkedOrPresent,
  };
}

let schedulerStarted = false;
export function startCairoAbsenceScheduler(): void {
  // Auto-absence deduction is intentionally disabled: points are deducted only when Sheikh/Teacher marks absent.
  schedulerStarted = true;
}

