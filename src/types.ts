export type UserRole = 'team' | 'sheikh' | 'teacher' | 'student';

export interface AuthUser {
  id: number;
  student_code?: string | null;
  role: 'sheikh' | 'teacher' | 'student';
  full_name: string;
  phone?: string | null;
  username?: string | null;
  status: 'active' | 'pending' | 'suspended';
  specialization?: string | null;
  experience_years?: number | null;
  age?: number | null;
  memorization_level?: string | null;
  is_khatem?: number;
  group_id?: number | null;
  avatar_url?: string | null;
  must_attend?: number;
  parent_whatsapp?: string | null;
  parent_relation?: string | null;
  parent_whatsapp_linked?: number;
}

export interface StudentWird {
  id: number;
  student_id: number;
  wird_type: 'madi' | 'lawh';
  content_title: string;
  notes?: string | null;
  target_date: string;
  status: 'pending' | 'graded';
  grade?: string | null;
  numeric_score?: number | null;
  is_repeat_carryover: number;
  parent_wird_id?: number | null;
  next_assigned: number;
  assigned_by_label: string;
  graded_by_label?: string | null;
  graded_at?: string | null;
  created_at: string;
  student_name?: string;
  student_code?: string;
  is_khatem?: number;
}

export interface AuthSession {
  kind: 'team' | 'user';
  role: UserRole;
  label: string;
  user: AuthUser | null;
  impersonation?: {
    sessionId: number;
    studentId: number;
    studentName: string;
  } | null;
}

export interface DeviceAccount {
  id: number;
  role: 'sheikh' | 'teacher' | 'student' | 'team';
  student_code: string;
  full_name: string;
  username: string;
  phone?: string | null;
  avatar_url: string | null;
  status: string;
  group_name: string | null;
  added_at: string;
  last_switched_at: string;
}

export interface BootstrapData {
  sheikhExists: boolean;
  academyName: string;
  studentRegistrationOpen: boolean;
  teacherRegistrationOpen: boolean;
  maintenanceMode: boolean;
  aiEnabled: boolean;
  teamAccessEnabled: boolean;
  persistentDbConfigured?: boolean;
  dbEngine?: 'postgresql' | 'sqlite';
  groups: Array<{ id: number; name: string; schedule_days: string }>;
}

export interface PointsTransaction {
  id: number;
  student_id: number;
  category:
    | 'memorization'
    | 'repetition_deduction'
    | 'absence_deduction'
    | 'reward'
    | 'admin_adjustment'
    | 'reversal';
  amount: number;
  attendance_date: string | null;
  reference_id: string | null;
  reason: string;
  created_by_role: string;
  created_by_label: string;
  reversed_transaction_id: number | null;
  created_at: string;
}

export interface PointsSummary {
  balance: number;
  memorizationPoints: number;
  repetitionDeductions: number;
  absenceDeductions: number;
  rewards: number;
  adminAdjustments: number;
  reversals: number;
  transactions: PointsTransaction[];
}

export interface SupportAttachment {
  id?: number;
  file_name?: string;
  fileName?: string;
  mime_type?: string;
  mimeType?: string;
  data_url?: string;
  dataUrl?: string;
  size_bytes?: number;
  sizeBytes?: number;
}

export interface SupportMessage {
  id: number;
  conversation_id: number;
  sender_role: 'student' | 'team' | 'sheikh';
  sender_user_id: number | null;
  sender_label: string;
  body: string;
  is_read_by_student: number;
  is_read_by_team: number;
  created_at: string;
  attachments?: SupportAttachment[];
}

export interface SupportConversation {
  id: number;
  student_id: number;
  student_name?: string;
  student_code?: string;
  student_username?: string;
  subject: string;
  status: 'open' | 'resolved';
  assigned_to: string | null;
  last_message_at: string;
  last_message?: string;
  unread_count?: number;
  created_at: string;
}

export interface PlatformSettings {
  id: number;
  academy_name: string;
  daily_memorization_points: number;
  repetition_deduction_points: number;
  absence_deduction_points: number;
  auto_absence_enabled: number;
  auto_absence_hour_cairo: number;
  student_registration_open: number;
  teacher_registration_open: number;
  ai_enabled: number;
  ai_allow_points_modification: number;
  ai_allow_admin_operations: number;
  ai_system_rules: string;
  maintenance_mode: number;
  updated_at: string;
}

export interface LeaderboardEntry {
  id: number;
  rank: number;
  student_code: string;
  full_name: string;
  group_id: number | null;
  group_name: string | null;
  is_khatem: number;
  status: 'active' | 'suspended' | string;
  avatar_url: string | null;
  points_balance: number;
  memorization_points: number;
  rewards_points: number;
  deduction_points: number;
  present_days: number;
}

export interface LeaderboardPayload {
  entries: LeaderboardEntry[];
  groups: Array<{ id: number; name: string }>;
  currentUserId: number | null;
  summary: {
    totalStudents: number;
    activeStudents: number;
    highestPoints: number;
    averagePoints: number;
    currentStudentRank: number | null;
    currentStudentPoints: number | null;
  };
}

export interface WhatsAppGroupItem {
  jid: string;
  name: string;
  participantsCount: number;
}

export interface WhatsAppSettings {
  id: number;
  connection_mode: 'baileys' | 'webhook' | 'wa_me' | 'green_api';
  webhook_url: string;
  hasWebhookToken: boolean;
  green_api_url: string;
  green_api_instance_id: string;
  hasGreenApiToken: boolean;
  telegram_enabled?: boolean;
  hasTelegramBotToken?: boolean;
  telegram_bot_username?: string;
  telegram_sheikh_chat_id?: string;
  telegram_last_daily_absence_date?: string | null;
  telegram_last_weekly_report_week_key?: string | null;
  sheikh_phone: string | null;
  target_group_jid: string | null;
  target_group_name: string | null;
  daily_absence_enabled: boolean;
  daily_absence_hour: number;
  daily_absence_minute: number;
  last_daily_absence_sent_date: string | null;
  weekly_reports_enabled: boolean;
  weekly_reports_day: number;
  weekly_reports_hour: number;
  last_weekly_report_week_key: string | null;
  updated_at: string;
}

export interface WhatsAppLogItem {
  id: number;
  job_type: string;
  recipient: string;
  recipient_name: string | null;
  student_id: number | null;
  message_body: string;
  status: 'sent' | 'failed';
  error_message: string | null;
  sent_at: string;
}

export interface WhatsAppStatusPayload {
  runtime: {
    connectionState: 'disconnected' | 'connecting' | 'qr_ready' | 'pairing_ready' | 'connected';
    qrCodeDataUrl: string | null;
    pairingCode: string | null;
    connectedPhone: string | null;
    connectedName: string | null;
    lastError: string | null;
    serverless: boolean;
    persistentStorageReady?: boolean;
    groups: WhatsAppGroupItem[];
  };
  settings: WhatsAppSettings;
  parentStats: {
    linkedStudents: number;
    reachableStudents?: number;
    telegramLinkedStudents?: number;
    totalActiveStudents: number;
  };
  logs: WhatsAppLogItem[];
}

export interface WaMeStudentReportItem {
  studentId: number;
  studentName: string;
  studentCode: string;
  targetPhone: string;
  phoneSource: 'parent' | 'student' | 'none';
  parentRelation: string | null;
  message: string;
  waMeUrl: string;
}

export interface WaMeQuickSendPayload {
  connectionMode: 'baileys' | 'webhook' | 'wa_me' | 'green_api';
  dailyAbsence: {
    date: string;
    absentCount: number;
    unmarkedCount: number;
    presentCount: number;
    excusedCount: number;
    totalMustAttend: number;
    holidayTitle: string | null;
    scheduledTime12: string;
    absentStudents: Array<{
      id: number;
      student_code: string;
      full_name: string;
      group_name: string | null;
      status: 'absent' | 'unmarked';
    }>;
    message: string;
    waMeUrl: string;
    sheikhSelfWaMeUrl: string | null;
  };
  studentReports: Record<number, WaMeStudentReportItem>;
}


