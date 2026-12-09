import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Captions,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  Film,
  Loader2,
  MousePointerClick,
  Pause,
  Play,
  RefreshCw,
  Sparkles,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import * as Mp4Muxer from 'mp4-muxer';
import * as WebMMuxer from 'webm-muxer';
import { apiRequest } from '../lib/api';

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

interface PlatformTourVideoModalProps {
  open: boolean;
  initialFocusRole?: TourFocusRole;
  autoDownload?: boolean;
  onClose: () => void;
}

interface HitBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

const FOCUS_OPTIONS: Array<{ id: TourFocusRole; label: string }> = [
  { id: 'all', label: 'شامل لكل أجزاء المنصة' },
  { id: 'sheikh_teacher', label: 'دليل الشيخ والمعلم' },
  { id: 'student', label: 'دليل الطالب' },
  { id: 'team', label: 'أدوات فريق التطوير' },
];

const ADMIN_SIDEBAR_TABS: Array<{ key: TourSceneKey; label: string }> = [
  { key: 'topbar_overview', label: 'لوحة القيادة' },
  { key: 'students_bar', label: 'إدارة الطلاب' },
  { key: 'teachers_groups', label: 'إدارة المعلمين' },
  { key: 'wirds_grading', label: 'الحلقات والتسميع' },
  { key: 'attendance_cron', label: 'الحضور والغياب' },
  { key: 'points_rewards', label: 'النقاط والمكافآت' },
  { key: 'ai_voice_control', label: 'المساعد الذكي' },
  { key: 'community_support_team', label: 'الدعم والأمان والفريق' },
];

const CANVAS_W = 1280;
const CANVAS_H = 720;

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

const EXPORT_FPS = 24;
const EXPORT_AUDIO_SAMPLE_RATE = 48_000;

type FastExportPlan =
  | {
      kind: 'mp4';
      ext: 'mp4';
      mime: 'video/mp4';
      videoCodec: string;
      audioCodec: 'mp4a.40.2';
    }
  | {
      kind: 'webm';
      ext: 'webm';
      mime: 'video/webm';
      videoCodec: string;
      muxerVideoCodec: 'V_VP9' | 'V_VP8';
      audioCodec: 'opus';
    };

async function detectFastWebCodecsPlan(): Promise<FastExportPlan | null> {
  if (
    typeof VideoEncoder === 'undefined' ||
    typeof AudioEncoder === 'undefined' ||
    typeof VideoFrame === 'undefined' ||
    typeof AudioData === 'undefined'
  ) {
    return null;
  }

  try {
    const aacSupport = await AudioEncoder.isConfigSupported({
      codec: 'mp4a.40.2',
      sampleRate: EXPORT_AUDIO_SAMPLE_RATE,
      numberOfChannels: 2,
      bitrate: 128_000,
    });
    if (aacSupport.supported) {
      const h264Candidates = ['avc1.4d002a', 'avc1.420028', 'avc1.42E01E', 'avc1.42001f'];
      for (const codec of h264Candidates) {
        const vSupport = await VideoEncoder.isConfigSupported({
          codec,
          width: CANVAS_W,
          height: CANVAS_H,
          bitrate: 2_600_000,
          framerate: EXPORT_FPS,
        });
        if (vSupport.supported) {
          return {
            kind: 'mp4',
            ext: 'mp4',
            mime: 'video/mp4',
            videoCodec: codec,
            audioCodec: 'mp4a.40.2',
          };
        }
      }
    }

    const opusSupport = await AudioEncoder.isConfigSupported({
      codec: 'opus',
      sampleRate: EXPORT_AUDIO_SAMPLE_RATE,
      numberOfChannels: 2,
      bitrate: 96_000,
    });
    if (opusSupport.supported) {
      const webmCandidates: Array<{ codec: string; muxerVideoCodec: 'V_VP9' | 'V_VP8' }> = [
        { codec: 'vp09.00.10.08', muxerVideoCodec: 'V_VP9' },
        { codec: 'vp8', muxerVideoCodec: 'V_VP8' },
      ];
      for (const item of webmCandidates) {
        const vSupport = await VideoEncoder.isConfigSupported({
          codec: item.codec,
          width: CANVAS_W,
          height: CANVAS_H,
          bitrate: 2_600_000,
          framerate: EXPORT_FPS,
        });
        if (vSupport.supported) {
          return {
            kind: 'webm',
            ext: 'webm',
            mime: 'video/webm',
            videoCodec: item.codec,
            muxerVideoCodec: item.muxerVideoCodec,
            audioCodec: 'opus',
          };
        }
      }
    }
  } catch {
    return null;
  }

  return null;
}

async function resampleToStereo48k(
  buffer: AudioBuffer | null,
  fallbackDurationSec: number
): Promise<{ left: Float32Array; right: Float32Array }> {
  const targetSamples = Math.max(
    1,
    Math.round((buffer ? buffer.duration : fallbackDurationSec) * EXPORT_AUDIO_SAMPLE_RATE)
  );
  if (!buffer) {
    const silence = new Float32Array(targetSamples);
    return { left: silence, right: silence };
  }
  const OfflineCtx =
    window.OfflineAudioContext ||
    (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext }).webkitOfflineAudioContext;
  if (!OfflineCtx) {
    const ch0 = buffer.getChannelData(0).slice();
    const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1).slice() : ch0;
    return { left: ch0, right: ch1 };
  }
  const offline = new OfflineCtx(2, targetSamples, EXPORT_AUDIO_SAMPLE_RATE);
  const src = offline.createBufferSource();
  src.buffer = buffer;
  src.connect(offline.destination);
  src.start(0);
  const rendered = await offline.startRendering();
  return {
    left: rendered.getChannelData(0),
    right: rendered.numberOfChannels > 1 ? rendered.getChannelData(1) : rendered.getChannelData(0),
  };
}

function triggerBrowserDownload(url: string, filename: string) {
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

function easeInOutCubic(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function wrapArabicLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const test = current ? `${current} ${word}` : word;
    if (ctx.measureText(test).width <= maxWidth) {
      current = test;
    } else {
      if (current) lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function getSceneAccent(sceneKey: TourSceneKey): string {
  switch (sceneKey) {
    case 'intro_auth':
      return '#0284C7';
    case 'topbar_overview':
      return '#059669';
    case 'students_bar':
      return '#065F46';
    case 'wirds_grading':
      return '#0EA5E9';
    case 'teachers_groups':
      return '#047857';
    case 'attendance_cron':
      return '#D97706';
    case 'points_rewards':
      return '#7C3AED';
    case 'ai_voice_control':
      return '#0891B2';
    case 'student_portal':
      return '#16A34A';
    case 'community_support_team':
      return '#E11D48';
  }
}

function drawButtonElement(
  ctx: CanvasRenderingContext2D,
  box: HitBox,
  label: string,
  opts: {
    fill: string;
    textFill?: string;
    border?: string;
    font?: string;
    radius?: number;
    active?: boolean;
    clicked?: boolean;
  }
) {
  const {
    fill,
    textFill = '#FFFFFF',
    border,
    font = '700 13px Cairo, sans-serif',
    radius = 9,
    active = false,
    clicked = false,
  } = opts;

  ctx.save();
  drawRoundedRect(ctx, box.x, box.y, box.w, box.h, radius);
  ctx.fillStyle = fill;
  ctx.fill();

  if (border || active) {
    ctx.lineWidth = active ? 2.5 : 1.2;
    ctx.strokeStyle = active ? '#0EA5E9' : border || '#CBD5E1';
    ctx.stroke();
  }

  if (active) {
    drawRoundedRect(ctx, box.x - 4, box.y - 4, box.w + 8, box.h + 8, radius + 3);
    ctx.strokeStyle = clicked ? 'rgba(16, 185, 129, 0.85)' : 'rgba(14, 165, 233, 0.72)';
    ctx.lineWidth = 2.5;
    ctx.stroke();
  }

  ctx.direction = 'rtl';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = font;
  ctx.fillStyle = textFill;
  ctx.fillText(label, box.x + box.w / 2, box.y + box.h / 2 + 1);
  ctx.restore();
}

function drawCardBox(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  title?: string,
  accentBorder?: string
) {
  ctx.save();
  drawRoundedRect(ctx, x, y, w, h, 12);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.lineWidth = accentBorder ? 2 : 1.2;
  ctx.strokeStyle = accentBorder || '#E2E8F0';
  ctx.stroke();

  if (title) {
    ctx.direction = 'rtl';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'alphabetic';
    ctx.font = '800 14px Cairo, sans-serif';
    ctx.fillStyle = '#0F172A';
    ctx.fillText(title, x + w - 16, y + 24);
  }
  ctx.restore();
}

function drawMockPlatformUI(
  ctx: CanvasRenderingContext2D,
  scene: PlatformTourScene,
  stepIdx: number,
  localT: number,
  tSec: number,
  isSpeaking: boolean
): { hitBoxes: Record<string, HitBox>; sidebarTabBox: HitBox | null } {
  const hitBoxes: Record<string, HitBox> = {};
  let sidebarTabBox: HitBox | null = null;
  const activeTargetId = scene.buttonSteps[stepIdx]?.targetId || '';
  const stepClicked = localT >= 0.28;

  const isFocused = (id: string) => activeTargetId === id;
  const isActivated = (id: string) => activeTargetId === id && stepClicked;

  // Browser outer container inside 1280x720 stage
  const winX = 36;
  const winY = 64;
  const winW = 1208;
  const winH = 486;

  ctx.save();
  drawRoundedRect(ctx, winX, winY, winW, winH, 16);
  ctx.fillStyle = '#F7F8F6';
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = '#334155';
  ctx.stroke();

  // Clip inside browser window
  ctx.save();
  drawRoundedRect(ctx, winX, winY, winW, winH, 16);
  ctx.clip();

  // Browser chrome strip
  ctx.fillStyle = '#E2E8F0';
  ctx.fillRect(winX, winY, winW, 30);
  ['#EF4444', '#F59E0B', '#10B981'].forEach((c, i) => {
    ctx.beginPath();
    ctx.arc(winX + 20 + i * 16, winY + 15, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = c;
    ctx.fill();
  });

  drawRoundedRect(ctx, winX + 340, winY + 5, 528, 20, 6);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.direction = 'ltr';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '600 11px "IBM Plex Mono", monospace';
  ctx.fillStyle = '#475569';
  ctx.fillText('https://dar-alquran.academy · ' + scene.sidebarLabel, winX + winW / 2, winY + 15);

  const bodyTop = winY + 30;

  // === SCENE 1: AUTH PORTAL ===
  if (scene.sceneKey === 'intro_auth') {
    const authGrad = ctx.createLinearGradient(winX, bodyTop, winX + winW, winY + winH);
    authGrad.addColorStop(0, '#EFF6FF');
    authGrad.addColorStop(0.5, '#F8FAFC');
    authGrad.addColorStop(1, '#ECFDF5');
    ctx.fillStyle = authGrad;
    ctx.fillRect(winX, bodyTop, winW, winH - 30);

    // Center Auth Card
    const cardW = 540;
    const cardH = 428;
    const cardX = winX + (winW - cardW) / 2;
    const cardY = bodyTop + 14;
    drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 20);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.strokeStyle = '#E2E8F0';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Academy Header inside Auth Card
    drawRoundedRect(ctx, cardX + cardW / 2 - 19, cardY + 14, 38, 38, 11);
    ctx.fillStyle = '#E0F2FE';
    ctx.fill();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '800 18px Cairo, sans-serif';
    ctx.fillStyle = '#0284C7';
    ctx.fillText('📖', cardX + cardW / 2, cardY + 34);

    ctx.direction = 'rtl';
    ctx.font = '800 19px Cairo, sans-serif';
    ctx.fillStyle = '#0F172A';
    ctx.fillText('أهلاً بك في إدارة مكتب الشيخ عماره السعدني رحمه الله', cardX + cardW / 2, cardY + 69);

    // Role Tabs Group (targetId: role_tabs)
    const tabsBox: HitBox = { x: cardX + 28, y: cardY + 86, w: cardW - 56, h: 40 };
    hitBoxes.role_tabs = tabsBox;
    drawRoundedRect(ctx, tabsBox.x, tabsBox.y, tabsBox.w, tabsBox.h, 11);
    ctx.fillStyle = '#F1F5F9';
    ctx.fill();
    if (isFocused('role_tabs')) {
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#0284C7';
      ctx.stroke();
    }

    const roleTabs = ['طالب', 'معلم', 'الشيخ', 'فريق العمل'];
    const activeTabIdx = isFocused('role_tabs') && stepClicked ? Math.floor(tSec * 1.3) % 4 : 0;
    const tw = (tabsBox.w - 16) / 4;
    roleTabs.forEach((lbl, idx) => {
      const tx = tabsBox.x + tabsBox.w - 6 - (idx + 1) * tw + (idx === 0 ? 0 : 0);
      const isAct = idx === activeTabIdx;
      drawRoundedRect(ctx, tx, tabsBox.y + 4, tw - 4, tabsBox.h - 8, 8);
      ctx.fillStyle = isAct ? '#FFFFFF' : 'transparent';
      ctx.fill();
      if (isAct) {
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = '#0284C7';
        ctx.stroke();
      }
      ctx.font = '700 13px Cairo, sans-serif';
      ctx.fillStyle = isAct ? '#0F172A' : '#64748B';
      ctx.fillText(lbl, tx + (tw - 4) / 2, tabsBox.y + tabsBox.h / 2 + 1);
    });

    // Auth Inputs + Eye icon (targetId: auth_inputs)
    const inputsBox: HitBox = { x: cardX + 28, y: cardY + 138, w: cardW - 56, h: 98 };
    hitBoxes.auth_inputs = inputsBox;
    drawRoundedRect(ctx, inputsBox.x - 4, inputsBox.y - 4, inputsBox.w + 8, inputsBox.h + 8, 12);
    if (isFocused('auth_inputs')) {
      ctx.fillStyle = 'rgba(14, 165, 233, 0.06)';
      ctx.fill();
      ctx.strokeStyle = '#0EA5E9';
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    // Username input
    drawRoundedRect(ctx, inputsBox.x, inputsBox.y + 2, inputsBox.w, 38, 9);
    ctx.fillStyle = '#F8FAFC';
    ctx.fill();
    ctx.strokeStyle = '#CBD5E1';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.textAlign = 'right';
    ctx.font = '600 13px Cairo, sans-serif';
    ctx.fillStyle = '#334155';
    ctx.fillText(
      activeTabIdx === 1 ? 'tch_mahmoud_01' : activeTabIdx === 2 ? 'الشيخ محمد عمارة' : 'std_123456  (عبد الرحمن محمد)',
      inputsBox.x + inputsBox.w - 14,
      inputsBox.y + 22
    );

    // Password input + eye button
    drawRoundedRect(ctx, inputsBox.x, inputsBox.y + 52, inputsBox.w, 38, 9);
    ctx.fillStyle = '#F8FAFC';
    ctx.fill();
    ctx.strokeStyle = '#CBD5E1';
    ctx.stroke();
    const showPwd = isActivated('auth_inputs');
    ctx.fillStyle = showPwd ? '#0284C7' : '#475569';
    ctx.fillText(showPwd ? 'Quran@2026  (كلمة المرور ظاهرة)' : '••••••••••', inputsBox.x + inputsBox.w - 14, inputsBox.y + 72);
    ctx.textAlign = 'left';
    ctx.font = '700 13px Cairo, sans-serif';
    ctx.fillStyle = showPwd ? '#0284C7' : '#64748B';
    ctx.fillText(showPwd ? '👁 إخفاء' : '👁 إظهار', inputsBox.x + 12, inputsBox.y + 72);

    // Login submit & New account buttons (targetId: login_submit)
    const loginArea: HitBox = { x: cardX + 28, y: cardY + 246, w: cardW - 56, h: 72 };
    hitBoxes.login_submit = loginArea;
    drawButtonElement(
      ctx,
      { x: loginArea.x, y: loginArea.y, w: loginArea.w, h: 40 },
      isActivated('login_submit') ? 'جاري فتح اللوحة وحفظ الجلسة ✓' : 'دخول إلى المنصة',
      {
        fill: isActivated('login_submit') ? '#059669' : '#0284C7',
        font: '800 15px Cairo, sans-serif',
        active: isFocused('login_submit'),
        clicked: isActivated('login_submit'),
      }
    );
    ctx.textAlign = 'center';
    ctx.font = '700 12px Cairo, sans-serif';
    ctx.fillStyle = '#0284C7';
    ctx.fillText('مش عندك حساب؟ إنشاء حساب طالب جديد  ·  دخول فريق العمل', cardX + cardW / 2, loginArea.y + 58);

    // Quick accounts + Tour + PWA install (targetId: quick_accounts)
    const quickBox: HitBox = { x: cardX + 28, y: cardY + 328, w: cardW - 56, h: 86 };
    hitBoxes.quick_accounts = quickBox;
    drawRoundedRect(ctx, quickBox.x, quickBox.y, quickBox.w, quickBox.h, 12);
    ctx.fillStyle = '#F8FAFC';
    ctx.fill();
    ctx.strokeStyle = isFocused('quick_accounts') ? '#0EA5E9' : '#E2E8F0';
    ctx.lineWidth = isFocused('quick_accounts') ? 2.5 : 1;
    ctx.stroke();

    ctx.textAlign = 'right';
    ctx.font = '700 11.5px Cairo, sans-serif';
    ctx.fillStyle = '#475569';
    ctx.fillText('الحسابات المرتبطة على الجهاز (حتى 3 طلاب) + تثبيت التطبيق:', quickBox.x + quickBox.w - 12, quickBox.y + 18);

    drawButtonElement(ctx, { x: quickBox.x + quickBox.w - 155, y: quickBox.y + 34, w: 143, h: 36 }, 'عبد الرحمن (std_123)', {
      fill: '#ECFDF5',
      textFill: '#065F46',
      border: '#A7F3D0',
      font: '700 11.5px Cairo, sans-serif',
      clicked: isActivated('quick_accounts'),
    });
    drawButtonElement(ctx, { x: quickBox.x + quickBox.w - 306, y: quickBox.y + 34, w: 143, h: 36 }, 'يوسف أحمد (std_456)', {
      fill: '#ECFDF5',
      textFill: '#065F46',
      border: '#A7F3D0',
      font: '700 11.5px Cairo, sans-serif',
    });
    drawButtonElement(ctx, { x: quickBox.x + 12, y: quickBox.y + 34, w: 158, h: 36 }, '🎬 فيديو الشرح / 📲 تثبيت', {
      fill: '#E0F2FE',
      textFill: '#0369A1',
      border: '#BAE6FD',
      font: '700 11.5px Cairo, sans-serif',
    });

    ctx.restore();
    ctx.restore();
    return { hitBoxes, sidebarTabBox };
  }

  // === ALL LOGGED-IN SCENES: HEADER + SIDEBAR + WORKSPACE ===
  // Platform Top Header
  const headerH = 50;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(winX, bodyTop, winW, headerH);
  ctx.fillStyle = '#E2E8F0';
  ctx.fillRect(winX, bodyTop + headerH - 1, winW, 1);

  const isStudentScreen = scene.sceneKey === 'student_portal';
  // Right brand logo & title inside header
  drawRoundedRect(ctx, winX + winW - 52, bodyTop + 9, 34, 34, 9);
  ctx.fillStyle = '#065F46';
  ctx.fill();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '800 15px Cairo, sans-serif';
  ctx.fillStyle = '#FFFFFF';
  ctx.fillText('📖', winX + winW - 35, bodyTop + 26);

  ctx.direction = 'rtl';
  ctx.textAlign = 'right';
  ctx.font = '800 14px Cairo, sans-serif';
  ctx.fillStyle = '#0F172A';
  ctx.fillText('إدارة مكتب الشيخ عماره السعدني رحمه الله', winX + winW - 62, bodyTop + 19);
  ctx.font = '600 11px Cairo, sans-serif';
  ctx.fillStyle = '#64748B';
  ctx.fillText(
    isStudentScreen ? 'الطالب: عبد الرحمن محمد (std_123456)' : 'فضيلة الشيخ محمد عمارة السعدني · المالك',
    winX + winW - 62,
    bodyTop + 37
  );

  // Header Action Buttons (especially targeted in topbar_overview)
  const topTourBox: HitBox = { x: winX + 412, y: bodyTop + 9, w: 138, h: 32 };
  const topNotifBox: HitBox = { x: winX + 308, y: bodyTop + 9, w: 96, h: 32 };
  const topRefreshBox: HitBox = { x: winX + 220, y: bodyTop + 9, w: 80, h: 32 };
  const topAddLogoutBox: HitBox = { x: winX + 20, y: bodyTop + 9, w: 192, h: 32 };

  if (!isStudentScreen) {
    hitBoxes.top_tour = topTourBox;
    hitBoxes.top_notif = topNotifBox;
    hitBoxes.top_refresh = topRefreshBox;
    hitBoxes.top_add_logout = topAddLogoutBox;

    drawButtonElement(ctx, topTourBox, '🎬 فيديو شرح المنصة', {
      fill: '#E0F2FE',
      textFill: '#0369A1',
      border: '#BAE6FD',
      font: '700 11.5px Cairo, sans-serif',
      active: isFocused('top_tour'),
      clicked: isActivated('top_tour'),
    });
    drawButtonElement(ctx, topNotifBox, '🔔 إشعارات', {
      fill: isActivated('top_notif') ? '#FEF3C7' : '#F8FAFC',
      textFill: isActivated('top_notif') ? '#92400E' : '#334155',
      border: '#E2E8F0',
      font: '700 11.5px Cairo, sans-serif',
      active: isFocused('top_notif'),
      clicked: isActivated('top_notif'),
    });
    drawButtonElement(ctx, topRefreshBox, isActivated('top_refresh') ? '↻ جاري التحديث' : '↻ تحديث', {
      fill: '#F8FAFC',
      textFill: '#334155',
      border: '#E2E8F0',
      font: '700 11.5px Cairo, sans-serif',
      active: isFocused('top_refresh'),
      clicked: isActivated('top_refresh'),
    });

    // Combined Add account + Logout container
    drawButtonElement(
      ctx,
      { x: topAddLogoutBox.x + 86, y: topAddLogoutBox.y, w: 106, h: 32 },
      '+ إضافة حساب',
      {
        fill: '#ECFDF5',
        textFill: '#065F46',
        border: '#A7F3D0',
        font: '700 11px Cairo, sans-serif',
        active: isFocused('top_add_logout'),
      }
    );
    drawButtonElement(
      ctx,
      { x: topAddLogoutBox.x, y: topAddLogoutBox.y, w: 78, h: 32 },
      'خروج ⇠',
      {
        fill: '#FFF1F2',
        textFill: '#BE123C',
        border: '#FECDD3',
        font: '700 11px Cairo, sans-serif',
        active: isFocused('top_add_logout'),
      }
    );
  } else {
    // Student Portal Top Header Switcher & Actions
    const stdSwitcherBox: HitBox = { x: winX + 266, y: bodyTop + 9, w: 174, h: 32 };
    hitBoxes.btn_std_switcher = stdSwitcherBox;
    drawButtonElement(ctx, stdSwitcherBox, '⇄ تبديل الحساب (3/3)', {
      fill: isActivated('btn_std_switcher') ? '#065F46' : '#ECFDF5',
      textFill: isActivated('btn_std_switcher') ? '#FFFFFF' : '#065F46',
      border: '#A7F3D0',
      font: '700 12px Cairo, sans-serif',
      active: isFocused('btn_std_switcher'),
      clicked: isActivated('btn_std_switcher'),
    });
    drawButtonElement(ctx, { x: winX + 114, y: bodyTop + 9, w: 144, h: 32 }, '🎬 فيديو شرح المنصة', {
      fill: '#E0F2FE',
      textFill: '#0369A1',
      border: '#BAE6FD',
      font: '700 11.5px Cairo, sans-serif',
    });
    drawButtonElement(ctx, { x: winX + 20, y: bodyTop + 9, w: 86, h: 32 }, 'خروج ⇠', {
      fill: '#FFF1F2',
      textFill: '#BE123C',
      border: '#FECDD3',
      font: '700 11.5px Cairo, sans-serif',
    });
  }

  // Right Sidebar
  const sidebarW = 216;
  const sidebarX = winX + winW - sidebarW;
  const workspaceTop = bodyTop + headerH;
  const workspaceH = winY + winH - workspaceTop;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(sidebarX, workspaceTop, sidebarW, workspaceH);
  ctx.fillStyle = '#E2E8F0';
  ctx.fillRect(sidebarX, workspaceTop, 1.5, workspaceH);

  if (isStudentScreen) {
    const stdTabs = [
      'لوحة الطالب',
      'الماضي واللوح (2)',
      'النقاط والحضور',
      'المكافآت والجوائز',
      'جروب المنصة',
      'الدعم الفني',
      'المساعد الذكي',
      'الإشعارات · حسابي',
    ];
    const tabsContainer: HitBox = { x: sidebarX + 12, y: workspaceTop + 14, w: sidebarW - 24, h: stdTabs.length * 36 + 10 };
    hitBoxes.btn_std_tabs = tabsContainer;
    const focusedTabIdx = isFocused('btn_std_tabs') && stepClicked ? Math.floor(tSec * 1.4) % stdTabs.length : isFocused('btn_std_redeem') ? 3 : 0;
    stdTabs.forEach((lbl, idx) => {
      const ty = workspaceTop + 18 + idx * 36;
      const act = idx === focusedTabIdx;
      drawRoundedRect(ctx, sidebarX + 14, ty, sidebarW - 28, 30, 8);
      ctx.fillStyle = act ? '#065F46' : '#F8FAFC';
      ctx.fill();
      if (isFocused('btn_std_tabs') && act) {
        ctx.strokeStyle = '#0EA5E9';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      ctx.textAlign = 'right';
      ctx.font = act ? '800 12px Cairo, sans-serif' : '600 12px Cairo, sans-serif';
      ctx.fillStyle = act ? '#FFFFFF' : '#334155';
      ctx.fillText(lbl, sidebarX + sidebarW - 26, ty + 15);
    });
    sidebarTabBox = { x: sidebarX + 14, y: workspaceTop + 18, w: sidebarW - 28, h: 30 };
  } else {
    ADMIN_SIDEBAR_TABS.forEach((item, idx) => {
      const ty = workspaceTop + 16 + idx * 44;
      const isActiveTab = item.key === scene.sceneKey;
      const box: HitBox = { x: sidebarX + 12, y: ty, w: sidebarW - 24, h: 36 };
      if (isActiveTab) sidebarTabBox = box;
      drawRoundedRect(ctx, box.x, box.y, box.w, box.h, 9);
      ctx.fillStyle = isActiveTab ? '#065F46' : '#F8FAFC';
      ctx.fill();
      if (isActiveTab) {
        ctx.strokeStyle = '#10B981';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.font = isActiveTab ? '800 12.5px Cairo, sans-serif' : '600 12px Cairo, sans-serif';
      ctx.fillStyle = isActiveTab ? '#FFFFFF' : '#334155';
      ctx.fillText(item.label, box.x + box.w - 14, box.y + box.h / 2 + 1);
    });
  }

  // Main Left Workspace Area
  const wsX = winX + 18;
  const wsY = workspaceTop + 14;
  const wsW = sidebarX - winX - 36;
  const wsH = workspaceH - 28;

  // === SCENE 2: TOPBAR & OVERVIEW ===
  if (scene.sceneKey === 'topbar_overview') {
    const kpis = [
      { label: 'إجمالي الطلاب النشطين', val: '42 طالب', color: '#065F46' },
      { label: 'المعلمون المعتمدون', val: '8 معلمين', color: '#0284C7' },
      { label: 'حضور اليوم', val: '94%', color: '#059669' },
      { label: 'إجمالي النقاط', val: '12,480', color: '#D97706' },
    ];
    const kw = (wsW - 36) / 4;
    kpis.forEach((k, i) => {
      const kx = wsX + (3 - i) * (kw + 12);
      drawCardBox(ctx, kx, wsY, kw, 86);
      ctx.textAlign = 'right';
      ctx.font = '600 12px Cairo, sans-serif';
      ctx.fillStyle = '#64748B';
      ctx.fillText(k.label, kx + kw - 14, wsY + 30);
      ctx.font = '800 22px Cairo, sans-serif';
      ctx.fillStyle = k.color;
      ctx.fillText(k.val, kx + kw - 14, wsY + 64);
    });

    drawCardBox(ctx, wsX, wsY + 104, wsW, wsH - 104, 'ملخص الشريط العلوي ولوحة القيادة السريعة');
    const infoBannerY = wsY + 146;
    drawRoundedRect(ctx, wsX + 18, infoBannerY, wsW - 36, 56, 10);
    ctx.fillStyle = isActivated('top_notif') ? '#FEF3C7' : isActivated('top_refresh') ? '#ECFDF5' : '#F8FAFC';
    ctx.fill();
    ctx.strokeStyle = '#E2E8F0';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.textAlign = 'right';
    ctx.font = '700 14px Cairo, sans-serif';
    ctx.fillStyle = '#0F172A';
    const bannerTxt = isActivated('top_tour')
      ? 'تم فتح نافذة «فيديو شرح المنصة بالذكاء الاصطناعي» لتوضيح كل الأزرار.'
      : isActivated('top_notif')
      ? 'نافذة الجرس مفتوحة: إرسال إشعار فوري لجميع الطلاب أو لحلقة محددة.'
      : isActivated('top_refresh')
      ? 'تم تحديث كافة الأرقام وسجلات التسميع والحضور مباشرة من الخادم ✓'
      : isActivated('top_add_logout')
      ? 'خيارات الجلسة: فتح بوابة الحسابات لإضافة حساب آخر أو تسجيل خروج آمن.'
      : 'يشير مؤشر الذكاء الاصطناعي أعلى الشاشة إلى أزرار التنقل الرئيسية بالمنصة.';
    ctx.fillText(bannerTxt, wsX + wsW - 34, infoBannerY + 33);

    // Quick summary bars
    const rows = [
      'آخر نشاط: رصد تسميع الطالب يوسف أحمد (اللوح: سورة لقمان — الدرجة 10/10)',
      'تجدد الدورة اليومية: الساعة 3:00 صباحاً بتوقيت القاهرة التلقائي',
      'التحديث اللحظي WebSocket: متصل ومفعل بين الشيخ والمعلمين والطلاب',
    ];
    rows.forEach((r, idx) => {
      const ry = wsY + 220 + idx * 46;
      drawRoundedRect(ctx, wsX + 18, ry, wsW - 36, 38, 9);
      ctx.fillStyle = '#F8FAFC';
      ctx.fill();
      ctx.font = '600 13px Cairo, sans-serif';
      ctx.fillStyle = '#334155';
      ctx.fillText(r, wsX + wsW - 32, ry + 23);
    });
  }

  // === SCENE 3: STUDENTS BAR ===
  else if (scene.sceneKey === 'students_bar') {
    // Top Add Student Card (btn_add_student)
    drawCardBox(ctx, wsX, wsY, wsW, 130, 'نموذج إضافة طالب جديد وتوليد الكود تلقائياً');
    const fields = ['الاسم: حمزة خالد السعدني', 'الهاتف: 01098765432', 'العمر: 11 سنة', 'خاتم للقرآن: لا | حلقة الفجر'];
    const fw = (wsW - 60) / 4;
    fields.forEach((f, idx) => {
      const fx = wsX + 16 + (3 - idx) * (fw + 9);
      drawRoundedRect(ctx, fx, wsY + 38, fw, 32, 8);
      ctx.fillStyle = '#F8FAFC';
      ctx.fill();
      ctx.strokeStyle = '#CBD5E1';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.textAlign = 'right';
      ctx.font = '600 11.5px Cairo, sans-serif';
      ctx.fillStyle = '#334155';
      ctx.fillText(f, fx + fw - 10, wsY + 58);
    });

    const addBtnBox: HitBox = { x: wsX + 16, y: wsY + 80, w: wsW - 32, h: 36 };
    hitBoxes.btn_add_student = addBtnBox;
    drawButtonElement(
      ctx,
      addBtnBox,
      isActivated('btn_add_student') ? 'تم إنشاء حساب الطالب وتفعيله بكود STD-409 ✓' : '+ إضافة طالب وتفعيله فوراً في المنصة',
      {
        fill: isActivated('btn_add_student') ? '#059669' : '#065F46',
        font: '800 13px Cairo, sans-serif',
        active: isFocused('btn_add_student'),
        clicked: isActivated('btn_add_student'),
      }
    );

    // Student Bar Card (btn_open_wirds, btn_att_present_absent, btn_att_excused_actions)
    drawCardBox(ctx, wsX, wsY + 144, wsW, wsH - 144, 'قائمة الطلاب — أزرار التسميع والحضور السريع من الشريط');

    const attState = isActivated('btn_att_excused_actions')
      ? 'excused'
      : isActivated('btn_att_present_absent')
      ? 'absent'
      : 'present';
    const ptsText = attState === 'absent' ? '320 نقطة (-20 خصم)' : attState === 'excused' ? '340 نقطة (+20 استرداد)' : '340 نقطة';

    // Row 1 (Interactive Student Bar)
    const rowY = wsY + 186;
    drawRoundedRect(ctx, wsX + 16, rowY, wsW - 32, 92, 12);
    ctx.fillStyle = '#F8FAFC';
    ctx.fill();
    ctx.strokeStyle = '#CBD5E1';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    ctx.textAlign = 'right';
    ctx.font = '800 15px Cairo, sans-serif';
    ctx.fillStyle = '#0F172A';
    ctx.fillText('عبد الرحمن محمد السعدني   (std_123456 · غير خاتم)', wsX + wsW - 30, rowY + 26);

    ctx.font = '700 12.5px Cairo, sans-serif';
    ctx.fillStyle = attState === 'absent' ? '#BE123C' : '#065F46';
    ctx.fillText(`الرصيد: ${ptsText}  ·  حلقة الفجر`, wsX + wsW - 30, rowY + 50);

    // Action buttons on row 1
    const wirdsBtn: HitBox = { x: wsX + wsW - 196, y: rowY + 58, w: 166, h: 28 };
    const presAbsBtn: HitBox = { x: wsX + wsW - 378, y: rowY + 58, w: 172, h: 28 };
    const excActBtn: HitBox = { x: wsX + 28, y: rowY + 58, w: 320, h: 28 };

    hitBoxes.btn_open_wirds = wirdsBtn;
    hitBoxes.btn_att_present_absent = presAbsBtn;
    hitBoxes.btn_att_excused_actions = excActBtn;

    drawButtonElement(ctx, wirdsBtn, '📖 تقييم الماضي واللوح', {
      fill: '#0284C7',
      font: '700 11.5px Cairo, sans-serif',
      active: isFocused('btn_open_wirds'),
      clicked: isActivated('btn_open_wirds'),
    });

    drawButtonElement(
      ctx,
      { x: presAbsBtn.x + 88, y: presAbsBtn.y, w: 84, h: 28 },
      '✓ حاضر',
      {
        fill: attState === 'present' ? '#059669' : '#E2E8F0',
        textFill: attState === 'present' ? '#FFFFFF' : '#334155',
        font: '700 11.5px Cairo, sans-serif',
        active: isFocused('btn_att_present_absent'),
      }
    );
    drawButtonElement(
      ctx,
      { x: presAbsBtn.x, y: presAbsBtn.y, w: 82, h: 28 },
      '✕ غائب -20',
      {
        fill: attState === 'absent' ? '#E11D48' : '#FFE4E6',
        textFill: attState === 'absent' ? '#FFFFFF' : '#BE123C',
        font: '700 11px Cairo, sans-serif',
        active: isFocused('btn_att_present_absent'),
        clicked: isActivated('btn_att_present_absent'),
      }
    );

    drawButtonElement(
      ctx,
      { x: excActBtn.x + 210, y: excActBtn.y, w: 110, h: 28 },
      'بعذر (+20 عكسي)',
      {
        fill: attState === 'excused' ? '#0284C7' : '#E0F2FE',
        textFill: attState === 'excused' ? '#FFFFFF' : '#0369A1',
        font: '700 11px Cairo, sans-serif',
        active: isFocused('btn_att_excused_actions'),
        clicked: isActivated('btn_att_excused_actions'),
      }
    );
    drawButtonElement(
      ctx,
      { x: excActBtn.x + 92, y: excActBtn.y, w: 110, h: 28 },
      '⏸ إيقاف / تفعيل',
      {
        fill: '#FEF3C7',
        textFill: '#92400E',
        font: '700 11px Cairo, sans-serif',
        active: isFocused('btn_att_excused_actions'),
      }
    );
    drawButtonElement(
      ctx,
      { x: excActBtn.x, y: excActBtn.y, w: 84, h: 28 },
      '🗑 حذف',
      {
        fill: '#FFF1F2',
        textFill: '#BE123C',
        border: '#FECDD3',
        font: '700 11px Cairo, sans-serif',
        active: isFocused('btn_att_excused_actions'),
      }
    );

    // Row 2 preview
    const row2Y = rowY + 106;
    drawRoundedRect(ctx, wsX + 16, row2Y, wsW - 32, 62, 11);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.strokeStyle = '#E2E8F0';
    ctx.stroke();
    ctx.textAlign = 'right';
    ctx.font = '700 13.5px Cairo, sans-serif';
    ctx.fillStyle = '#334155';
    ctx.fillText('يوسف أحمد محمود (std_456 · خاتم للقرآن)  —  الرصيد: 410 نقطة  —  الحالة: حاضر اليوم ✓', wsX + wsW - 30, row2Y + 35);
  }

  // === SCENE 4: WIRDS GRADING ===
  else if (scene.sceneKey === 'wirds_grading') {
    const isKhatemDemo = isActivated('btn_toggle_khatem');
    drawCardBox(ctx, wsX, wsY, wsW, wsH, 'بطاقة التسميع اليومي — الطالب: عبد الرحمن محمد');

    const khatemBtn: HitBox = { x: wsX + 20, y: wsY + 10, w: 230, h: 30 };
    hitBoxes.btn_toggle_khatem = khatemBtn;
    drawButtonElement(
      ctx,
      khatemBtn,
      isKhatemDemo ? 'الحالة: خاتم (ماضي فقط ✓)' : 'تبديل: غير خاتم ⇄ خاتم',
      {
        fill: isKhatemDemo ? '#059669' : '#FEF3C7',
        textFill: isKhatemDemo ? '#FFFFFF' : '#92400E',
        border: '#FCD34D',
        font: '700 11.5px Cairo, sans-serif',
        active: isFocused('btn_toggle_khatem'),
        clicked: isActivated('btn_toggle_khatem'),
      }
    );

    // Draft add row (btn_add_wird_draft)
    const draftGroup: HitBox = { x: wsX + 18, y: wsY + 52, w: wsW - 36, h: 52 };
    hitBoxes.btn_add_wird_draft = draftGroup;
    drawRoundedRect(ctx, draftGroup.x, draftGroup.y, draftGroup.w, draftGroup.h, 10);
    ctx.fillStyle = '#F8FAFC';
    ctx.fill();
    ctx.strokeStyle = isFocused('btn_add_wird_draft') ? '#0EA5E9' : '#E2E8F0';
    ctx.lineWidth = isFocused('btn_add_wird_draft') ? 2 : 1;
    ctx.stroke();

    drawButtonElement(ctx, { x: draftGroup.x + draftGroup.w - 170, y: draftGroup.y + 10, w: 158, h: 32 }, '+ إضافة ماضي للمراجعة', {
      fill: '#065F46',
      font: '700 11.5px Cairo, sans-serif',
      active: isFocused('btn_add_wird_draft'),
    });
    drawButtonElement(
      ctx,
      { x: draftGroup.x + draftGroup.w - 340, y: draftGroup.y + 10, w: 160, h: 32 },
      isKhatemDemo ? 'اللوح مخفي (طالب خاتم)' : '+ إضافة لوح جديد',
      {
        fill: isKhatemDemo ? '#E2E8F0' : '#0284C7',
        textFill: isKhatemDemo ? '#94A3B8' : '#FFFFFF',
        font: '700 11.5px Cairo, sans-serif',
      }
    );
    drawButtonElement(
      ctx,
      { x: draftGroup.x + 14, y: draftGroup.y + 10, w: 184, h: 32 },
      isActivated('btn_add_wird_draft') ? 'تم الإرسال لصفحة الطالب ✓' : 'حفظ وإرسال لجدول الطالب',
      {
        fill: isActivated('btn_add_wird_draft') ? '#059669' : '#0F172A',
        font: '700 11.5px Cairo, sans-serif',
        clicked: isActivated('btn_add_wird_draft'),
      }
    );

    // Active Wird Grading Card
    const wirdCardY = wsY + 118;
    drawRoundedRect(ctx, wsX + 18, wirdCardY, wsW - 36, 178, 12);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.strokeStyle = '#CBD5E1';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    ctx.textAlign = 'right';
    ctx.font = '800 15px Cairo, sans-serif';
    ctx.fillStyle = '#0F172A';
    ctx.fillText('اللوح الحالي: سورة لقمان (الآيات 1 – 19)  ·  الحالة: بانتظار التقييم', wsX + wsW - 36, wirdCardY + 28);

    // Grades 10 / 9 / 8 / 7 (btn_grade_numbers)
    const gradesGroup: HitBox = { x: wsX + wsW - 380, y: wirdCardY + 50, w: 344, h: 48 };
    hitBoxes.btn_grade_numbers = gradesGroup;
    const numGrades = ['10', '9', '8', '7'];
    numGrades.forEach((g, idx) => {
      const gx = gradesGroup.x + (3 - idx) * 88;
      const chosen = isActivated('btn_grade_numbers') && idx === 0;
      drawButtonElement(ctx, { x: gx, y: gradesGroup.y, w: 80, h: 46 }, `${g} / 10`, {
        fill: chosen ? '#059669' : '#ECFDF5',
        textFill: chosen ? '#FFFFFF' : '#065F46',
        border: '#A7F3D0',
        font: '800 15px Cairo, sans-serif',
        active: isFocused('btn_grade_numbers'),
        clicked: chosen,
      });
    });

    // Repeat + Tomorrow input + Delete (btn_grade_repeat_next)
    const repeatNextBox: HitBox = { x: wsX + 34, y: wirdCardY + 50, w: wsW - 432, h: 112 };
    hitBoxes.btn_grade_repeat_next = repeatNextBox;
    drawButtonElement(
      ctx,
      { x: repeatNextBox.x + repeatNextBox.w - 134, y: repeatNextBox.y, w: 134, h: 46 },
      '↻ إعادة (للغد)',
      {
        fill: isActivated('btn_grade_repeat_next') ? '#E11D48' : '#FFE4E6',
        textFill: isActivated('btn_grade_repeat_next') ? '#FFFFFF' : '#BE123C',
        border: '#FECDD3',
        font: '800 13px Cairo, sans-serif',
        active: isFocused('btn_grade_repeat_next'),
        clicked: isActivated('btn_grade_repeat_next'),
      }
    );
    drawButtonElement(
      ctx,
      { x: repeatNextBox.x, y: repeatNextBox.y, w: repeatNextBox.w - 146, h: 46 },
      '🗑 حذف الورد',
      {
        fill: '#F8FAFC',
        textFill: '#64748B',
        border: '#CBD5E1',
        font: '700 12px Cairo, sans-serif',
        active: isFocused('btn_grade_repeat_next'),
      }
    );

    drawRoundedRect(ctx, repeatNextBox.x, repeatNextBox.y + 58, repeatNextBox.w, 42, 9);
    ctx.fillStyle = '#F8FAFC';
    ctx.fill();
    ctx.strokeStyle = isFocused('btn_grade_repeat_next') ? '#0EA5E9' : '#CBD5E1';
    ctx.stroke();
    ctx.textAlign = 'right';
    ctx.font = '600 12px Cairo, sans-serif';
    ctx.fillStyle = '#334155';
    ctx.fillText('خانة حفظ الغد: سورة لقمان (20 – 34) + حفظ وإرسال تلقائياً', repeatNextBox.x + repeatNextBox.w - 12, repeatNextBox.y + 82);

    // Feedback strip inside card
    drawRoundedRect(ctx, wsX + 34, wirdCardY + 112, 344, 48, 9);
    ctx.fillStyle = isActivated('btn_grade_repeat_next')
      ? '#FFF1F2'
      : isActivated('btn_grade_numbers')
      ? '#ECFDF5'
      : '#F0F9FF';
    ctx.fill();
    ctx.font = '700 12.5px Cairo, sans-serif';
    ctx.fillStyle = isActivated('btn_grade_repeat_next') ? '#BE123C' : '#065F46';
    ctx.fillText(
      isActivated('btn_grade_repeat_next')
        ? 'تم رصد (إعادة) وترحيل الورد تلقائياً للغد ↻'
        : isActivated('btn_grade_numbers')
        ? 'تم رصد 10/10 وإضافة +15 نقطة حفظ للطالب ✓'
        : 'اضغط درجة التسميع أو زر إعادة لترحيل الغد',
      wsX + 362,
      wirdCardY + 140
    );
  }

  // === SCENE 5: TEACHERS & GROUPS & REGISTRATION ===
  else if (scene.sceneKey === 'teachers_groups') {
    // Top Left/Right Split
    const halfW = (wsW - 14) / 2;

    // Right Card: Teachers Approve
    drawCardBox(ctx, wsX + halfW + 14, wsY, halfW, 184, 'اعتماد وإدارة المعلمين');
    drawRoundedRect(ctx, wsX + halfW + 28, wsY + 42, halfW - 28, 70, 10);
    ctx.fillStyle = '#FFFBEB';
    ctx.fill();
    ctx.strokeStyle = '#FDE68A';
    ctx.stroke();
    ctx.textAlign = 'right';
    ctx.font = '700 13px Cairo, sans-serif';
    ctx.fillStyle = '#0F172A';
    ctx.fillText('طلب انضمام: أ. محمود عبد الله (قراءات)', wsX + wsW - 24, wsY + 68);
    ctx.font = '600 11.5px Cairo, sans-serif';
    ctx.fillStyle = '#92400E';
    ctx.fillText('الحالة: ' + (isActivated('btn_teacher_approve') ? 'مفعل ونشط الآن ✓' : 'معلق بانتظار اعتماد الشيخ'), wsX + wsW - 24, wsY + 94);

    const approveBox: HitBox = { x: wsX + halfW + 28, y: wsY + 124, w: halfW - 28, h: 42 };
    hitBoxes.btn_teacher_approve = approveBox;
    drawButtonElement(ctx, { x: approveBox.x + 124, y: approveBox.y, w: approveBox.w - 124, h: 38 }, isActivated('btn_teacher_approve') ? 'تم تفعيل المعلم ✓' : '✓ اعتماد وتفعيل المعلم', {
      fill: '#059669',
      font: '700 12px Cairo, sans-serif',
      active: isFocused('btn_teacher_approve'),
      clicked: isActivated('btn_teacher_approve'),
    });
    drawButtonElement(ctx, { x: approveBox.x, y: approveBox.y, w: 114, h: 38 }, 'تعليق / حذف', {
      fill: '#FFF1F2',
      textFill: '#BE123C',
      border: '#FECDD3',
      font: '700 11.5px Cairo, sans-serif',
      active: isFocused('btn_teacher_approve'),
    });

    // Left Card: Create Group
    drawCardBox(ctx, wsX, wsY, halfW, 184, 'إنشاء حلقة تحفيظ جديدة');
    drawRoundedRect(ctx, wsX + 16, wsY + 42, halfW - 32, 68, 10);
    ctx.fillStyle = '#F8FAFC';
    ctx.fill();
    ctx.strokeStyle = '#E2E8F0';
    ctx.stroke();
    ctx.textAlign = 'right';
    ctx.font = '600 12px Cairo, sans-serif';
    ctx.fillStyle = '#334155';
    ctx.fillText('اسم الحلقة: حلقة الإمام نافع · المعلم: أ. محمود', wsX + halfW - 28, wsY + 68);
    ctx.fillText('الأيام: السبت، الإثنين، الأربعاء · الهدف: صفحتان', wsX + halfW - 28, wsY + 92);

    const grpBox: HitBox = { x: wsX + 16, y: wsY + 124, w: halfW - 32, h: 38 };
    hitBoxes.btn_create_group = grpBox;
    drawButtonElement(ctx, grpBox, isActivated('btn_create_group') ? 'تم إنشاء الحلقة بنجاح ✓' : '+ إنشاء حلقة جديدة', {
      fill: isActivated('btn_create_group') ? '#059669' : '#0284C7',
      font: '700 12.5px Cairo, sans-serif',
      active: isFocused('btn_create_group'),
      clicked: isActivated('btn_create_group'),
    });

    // Bottom Row: Custom task + Registration Toggles
    drawCardBox(ctx, wsX + halfW + 14, wsY + 198, halfW, wsH - 198, 'التسميع المخصص والواجبات');
    const taskBox: HitBox = { x: wsX + halfW + 28, y: wsY + 242, w: halfW - 28, h: 86 };
    hitBoxes.btn_assign_task = taskBox;
    drawButtonElement(ctx, { x: taskBox.x, y: taskBox.y, w: taskBox.w, h: 38 }, '📖 تسجيل تسميع مخصص بالآيات والتكرار', {
      fill: '#ECFDF5',
      textFill: '#065F46',
      border: '#A7F3D0',
      font: '700 12px Cairo, sans-serif',
      active: isFocused('btn_assign_task'),
      clicked: isActivated('btn_assign_task'),
    });
    drawButtonElement(ctx, { x: taskBox.x, y: taskBox.y + 46, w: taskBox.w, h: 38 }, '📝 إرسال واجب وتكليف للحلقة كاملة', {
      fill: '#065F46',
      font: '700 12px Cairo, sans-serif',
      active: isFocused('btn_assign_task'),
    });

    drawCardBox(ctx, wsX, wsY + 198, halfW, wsH - 198, 'إدارة فتح وإغلاق التسجيل الفوري');
    const regBox: HitBox = { x: wsX + 16, y: wsY + 242, w: halfW - 32, h: 86 };
    hitBoxes.btn_reg_toggles = regBox;
    const regOpen = !isActivated('btn_reg_toggles');
    drawButtonElement(
      ctx,
      { x: regBox.x, y: regBox.y, w: regBox.w, h: 38 },
      regOpen ? '☑ تسجيل الطلاب مفتوح  ·  ☑ تسجيل المعلمين مفتوح' : '☒ تسجيل الطلاب مغلق مؤقتاً (حفظ الإعدادات ✓)',
      {
        fill: regOpen ? '#ECFDF5' : '#FFF1F2',
        textFill: regOpen ? '#065F46' : '#BE123C',
        border: regOpen ? '#A7F3D0' : '#FECDD3',
        font: '700 11.5px Cairo, sans-serif',
        active: isFocused('btn_reg_toggles'),
        clicked: isActivated('btn_reg_toggles'),
      }
    );
    drawButtonElement(ctx, { x: regBox.x, y: regBox.y + 46, w: regBox.w, h: 38 }, 'حفظ حالة التسجيل', {
      fill: '#0F172A',
      font: '700 12px Cairo, sans-serif',
      active: isFocused('btn_reg_toggles'),
    });
  }

  // === SCENE 6: ATTENDANCE & 3 AM CRON ===
  else if (scene.sceneKey === 'attendance_cron') {
    // 3 AM Cron Banner (btn_cron_cycle)
    const cronBox: HitBox = { x: wsX, y: wsY, w: wsW, h: 64 };
    hitBoxes.btn_cron_cycle = cronBox;
    drawRoundedRect(ctx, cronBox.x, cronBox.y, cronBox.w, cronBox.h, 12);
    ctx.fillStyle = '#FFFBEB';
    ctx.fill();
    ctx.strokeStyle = isFocused('btn_cron_cycle') ? '#0EA5E9' : '#FCD34D';
    ctx.lineWidth = isFocused('btn_cron_cycle') ? 2.5 : 1.5;
    ctx.stroke();
    ctx.textAlign = 'right';
    ctx.font = '800 14.5px Cairo, sans-serif';
    ctx.fillStyle = '#92400E';
    ctx.fillText('🕒 الدورة اليومية التلقائية: تتجدد صفحة اليوم الدراسي الساعة 3:00 صباحاً بتوقيت القاهرة', cronBox.x + cronBox.w - 20, cronBox.y + 25);
    ctx.font = '600 12px Cairo, sans-serif';
    ctx.fillStyle = '#B45309';
    ctx.fillText('تاريخ اليوم الدراسي الفعلي يتم تحديثه تلقائياً مع رصد الغياب والعطلات بدون تدخل يدوي', cronBox.x + cronBox.w - 20, cronBox.y + 47);

    const halfW = (wsW - 14) / 2;
    // Right Card: Mark Attendance by Date (btn_mark_attendance)
    drawCardBox(ctx, wsX + halfW + 14, wsY + 78, halfW, 160, 'تسجيل الحضور والغياب بتاريخ محدد');
    ctx.textAlign = 'right';
    ctx.font = '600 12px Cairo, sans-serif';
    ctx.fillStyle = '#334155';
    ctx.fillText('الطالب: عبد الرحمن محمد · التاريخ: اليوم · الحالة: بعذر', wsX + wsW - 24, wsY + 124);
    ctx.fillText('السبب: ظرف أسري موثق', wsX + wsW - 24, wsY + 148);
    const markAttBox: HitBox = { x: wsX + halfW + 28, y: wsY + 178, w: halfW - 28, h: 42 };
    hitBoxes.btn_mark_attendance = markAttBox;
    drawButtonElement(ctx, markAttBox, isActivated('btn_mark_attendance') ? 'تم اعتماد الحضور وتحديث النقاط ✓' : 'اعتماد حالة الحضور والغياب', {
      fill: '#065F46',
      font: '700 12.5px Cairo, sans-serif',
      active: isFocused('btn_mark_attendance'),
      clicked: isActivated('btn_mark_attendance'),
    });

    // Left Card: Official Holiday (btn_add_holiday)
    drawCardBox(ctx, wsX, wsY + 78, halfW, 160, 'العطلات الرسمية المعفاة من الغياب');
    ctx.textAlign = 'right';
    ctx.font = '600 12px Cairo, sans-serif';
    ctx.fillStyle = '#334155';
    ctx.fillText('المناسبة: إجازة عيد الفطر المبارك', wsX + halfW - 24, wsY + 124);
    ctx.fillText('يُستثنى التاريخ تلقائياً من خصم الغياب (-20)', wsX + halfW - 24, wsY + 148);
    const holBox: HitBox = { x: wsX + 16, y: wsY + 178, w: halfW - 32, h: 42 };
    hitBoxes.btn_add_holiday = holBox;
    drawButtonElement(ctx, holBox, isActivated('btn_add_holiday') ? 'تمت إضافة العطلة الرسمية ✓' : '+ إضافة عطلة رسمية', {
      fill: '#D97706',
      font: '700 12.5px Cairo, sans-serif',
      active: isFocused('btn_add_holiday'),
      clicked: isActivated('btn_add_holiday'),
    });

    // Bottom Ledger Table (btn_absence_ledger)
    const ledgerBox: HitBox = { x: wsX, y: wsY + 250, w: wsW, h: wsH - 250 };
    hitBoxes.btn_absence_ledger = ledgerBox;
    drawCardBox(ctx, ledgerBox.x, ledgerBox.y, ledgerBox.w, ledgerBox.h, 'دفتر خصومات الغياب والمعاملات العكسية', isFocused('btn_absence_ledger') ? '#0EA5E9' : undefined);
    drawRoundedRect(ctx, ledgerBox.x + 16, ledgerBox.y + 38, ledgerBox.w - 32, 34, 8);
    ctx.fillStyle = '#ECFDF5';
    ctx.fill();
    ctx.textAlign = 'right';
    ctx.font = '700 12px Cairo, sans-serif';
    ctx.fillStyle = '#065F46';
    ctx.fillText('عبد الرحمن محمد · غياب ثم بعذر ← خصم (-20 نقطة) ← تم الاسترداد (+20 عكسي) ✓', ledgerBox.x + ledgerBox.w - 28, ledgerBox.y + 59);
  }

  // === SCENE 7: POINTS & REWARDS ===
  else if (scene.sceneKey === 'points_rewards') {
    const halfW = (wsW - 14) / 2;

    // Points Adjust Card (btn_points_adjust)
    drawCardBox(ctx, wsX + halfW + 14, wsY, halfW, 178, 'تسجيل معاملة النقاط (مكافأة / تكرار -5)');
    ctx.textAlign = 'right';
    ctx.font = '600 12px Cairo, sans-serif';
    ctx.fillStyle = '#334155';
    ctx.fillText('الطالب: يوسف أحمد · النوع: مكافأة تشجيعية (+15 نقطة)', wsX + wsW - 24, wsY + 52);
    ctx.fillText('السبب: إتقان المراجعة الأسبوعية كاملة', wsX + wsW - 24, wsY + 78);
    const ptsAdjBox: HitBox = { x: wsX + halfW + 28, y: wsY + 116, w: halfW - 28, h: 44 };
    hitBoxes.btn_points_adjust = ptsAdjBox;
    drawButtonElement(ctx, ptsAdjBox, isActivated('btn_points_adjust') ? 'تم تسجيل النقاط وإخطار الطالب ✓' : 'تسجيل معاملة النقاط الآن', {
      fill: '#7C3AED',
      font: '700 12.5px Cairo, sans-serif',
      active: isFocused('btn_points_adjust'),
      clicked: isActivated('btn_points_adjust'),
    });

    // Create Reward Card (btn_create_reward)
    drawCardBox(ctx, wsX, wsY, halfW, 178, 'إضافة مكافأة جديدة للكتالوج بالصورة');
    ctx.textAlign = 'right';
    ctx.font = '600 12px Cairo, sans-serif';
    ctx.fillStyle = '#334155';
    ctx.fillText('اسم الجائزة: مصحف تجويد فاخر · التكلفة: 200 نقطة', wsX + halfW - 24, wsY + 52);
    ctx.fillText('المخزون: 10 قطع متاحة · صورة مرفقة ✓', wsX + halfW - 24, wsY + 78);
    const crRewBox: HitBox = { x: wsX + 16, y: wsY + 116, w: halfW - 32, h: 44 };
    hitBoxes.btn_create_reward = crRewBox;
    drawButtonElement(ctx, crRewBox, isActivated('btn_create_reward') ? 'تمت إضافة الجائزة للكتالوج ✓' : '+ إضافة مكافأة جديدة', {
      fill: '#065F46',
      font: '700 12.5px Cairo, sans-serif',
      active: isFocused('btn_create_reward'),
      clicked: isActivated('btn_create_reward'),
    });

    // Bottom: Pending Reward Requests + Delete Reward
    drawCardBox(ctx, wsX, wsY + 192, wsW, wsH - 192, 'طلبات استبدال المكافآت وإدارة الجوائز');
    const rowY = wsY + 234;
    drawRoundedRect(ctx, wsX + 16, rowY, wsW - 32, 68, 10);
    ctx.fillStyle = '#F8FAFC';
    ctx.fill();
    ctx.strokeStyle = '#E2E8F0';
    ctx.stroke();

    ctx.textAlign = 'right';
    ctx.font = '700 13px Cairo, sans-serif';
    ctx.fillStyle = '#0F172A';
    ctx.fillText(
      isActivated('btn_reward_approve_reject')
        ? 'طلب الطالب عبد الرحمن: مصحف تجويد (200 نقطة) — تم الاعتماد وخصم النقاط ✓'
        : 'طلب الطالب عبد الرحمن: مصحف تجويد فاخر (200 نقطة)',
      wsX + wsW - 28,
      rowY + 26
    );

    const appRejBox: HitBox = { x: wsX + wsW - 280, y: rowY + 34, w: 252, h: 28 };
    hitBoxes.btn_reward_approve_reject = appRejBox;
    drawButtonElement(ctx, { x: appRejBox.x + 130, y: appRejBox.y, w: 122, h: 28 }, '✓ اعتماد وتسليم', {
      fill: '#059669',
      font: '700 11.5px Cairo, sans-serif',
      active: isFocused('btn_reward_approve_reject'),
      clicked: isActivated('btn_reward_approve_reject'),
    });
    drawButtonElement(ctx, { x: appRejBox.x, y: appRejBox.y, w: 120, h: 28 }, '✕ رفض الطلب', {
      fill: '#FFE4E6',
      textFill: '#BE123C',
      font: '700 11.5px Cairo, sans-serif',
      active: isFocused('btn_reward_approve_reject'),
    });

    const delRewBox: HitBox = { x: wsX + 28, y: rowY + 34, w: 148, h: 28 };
    hitBoxes.btn_delete_reward = delRewBox;
    drawButtonElement(ctx, delRewBox, '🗑 حذف الجائزة', {
      fill: '#FFF1F2',
      textFill: '#BE123C',
      border: '#FECDD3',
      font: '700 11.5px Cairo, sans-serif',
      active: isFocused('btn_delete_reward'),
      clicked: isActivated('btn_delete_reward'),
    });
  }

  // === SCENE 8: AI VOICE CONTROL ===
  else if (scene.sceneKey === 'ai_voice_control') {
    drawCardBox(ctx, wsX, wsY, wsW, wsH, 'المساعد الصوتي الذكي التفاعلي وقواعد التحكم');

    // Waveform banner
    drawRoundedRect(ctx, wsX + 18, wsY + 42, wsW - 36, 94, 12);
    ctx.fillStyle = '#0F172A';
    ctx.fill();
    const bars = 28;
    const bwArea = wsW - 140;
    const gap = bwArea / bars;
    for (let i = 0; i < bars; i++) {
      const h = (isSpeaking || isActivated('btn_ai_mic') || isActivated('btn_ai_speak_mute'))
        ? 14 + 48 * Math.abs(Math.sin(tSec * 5.2 + i * 0.45))
        : 10 + 16 * Math.abs(Math.sin(tSec * 2 + i * 0.4));
      drawRoundedRect(ctx, wsX + 70 + i * gap, wsY + 89 - h / 2, Math.max(5, gap * 0.55), h, 3);
      ctx.fillStyle = '#22D3EE';
      ctx.fill();
    }

    // Mic + Send/Quick + Speak/Mute buttons
    const micBox: HitBox = { x: wsX + wsW - 216, y: wsY + 150, w: 198, h: 42 };
    const quickBox: HitBox = { x: wsX + 276, y: wsY + 150, w: wsW - 510, h: 42 };
    const speakBox: HitBox = { x: wsX + 18, y: wsY + 150, w: 244, h: 42 };

    hitBoxes.btn_ai_mic = micBox;
    hitBoxes.btn_ai_send_quick = quickBox;
    hitBoxes.btn_ai_speak_mute = speakBox;

    drawButtonElement(ctx, micBox, isActivated('btn_ai_mic') ? '🎙 جاري الاستماع لصوتك...' : '🎙 تحدث بالميكروفون', {
      fill: isActivated('btn_ai_mic') ? '#E11D48' : '#0891B2',
      font: '700 12px Cairo, sans-serif',
      active: isFocused('btn_ai_mic'),
      clicked: isActivated('btn_ai_mic'),
    });

    drawButtonElement(ctx, quickBox, '⚡ أوامر سريعة (ملخص اليوم / تعديل نقاط) + إرسال', {
      fill: '#ECFDF5',
      textFill: '#065F46',
      border: '#A7F3D0',
      font: '700 12px Cairo, sans-serif',
      active: isFocused('btn_ai_send_quick'),
      clicked: isActivated('btn_ai_send_quick'),
    });

    drawButtonElement(ctx, speakBox, isActivated('btn_ai_speak_mute') ? '🔊 جاري نطق الرد بالعربية...' : '🔊 سماع الرد / 🔇 إيقاف', {
      fill: '#E0F2FE',
      textFill: '#0369A1',
      border: '#BAE6FD',
      font: '700 11.5px Cairo, sans-serif',
      active: isFocused('btn_ai_speak_mute'),
      clicked: isActivated('btn_ai_speak_mute'),
    });

    // AI Rules Save card
    const rulesBox: HitBox = { x: wsX + 18, y: wsY + 210, w: wsW - 36, h: 112 };
    hitBoxes.btn_ai_rules_save = rulesBox;
    drawRoundedRect(ctx, rulesBox.x, rulesBox.y, rulesBox.w, rulesBox.h, 11);
    ctx.fillStyle = '#F8FAFC';
    ctx.fill();
    ctx.strokeStyle = isFocused('btn_ai_rules_save') ? '#0EA5E9' : '#CBD5E1';
    ctx.lineWidth = isFocused('btn_ai_rules_save') ? 2.5 : 1;
    ctx.stroke();

    ctx.textAlign = 'right';
    ctx.font = '700 13px Cairo, sans-serif';
    ctx.fillStyle = '#0F172A';
    ctx.fillText('إدارة قواعد المساعد الذكي (للشيخ وفريق العمل): ☑ المساعد مفعّل · ☑ السماح بتنفيذ أوامر الشيخ', rulesBox.x + rulesBox.w - 16, rulesBox.y + 32);
    drawButtonElement(ctx, { x: rulesBox.x + 16, y: rulesBox.y + 56, w: 196, h: 38 }, isActivated('btn_ai_rules_save') ? 'تم حفظ القواعد ✓' : 'حفظ إعدادات المساعد', {
      fill: '#065F46',
      font: '700 12px Cairo, sans-serif',
      active: isFocused('btn_ai_rules_save'),
      clicked: isActivated('btn_ai_rules_save'),
    });
  }

  // === SCENE 9: STUDENT PORTAL & 3-ACCOUNT SWITCHER ===
  else if (scene.sceneKey === 'student_portal') {
    const showSwitcherModal = isFocused('btn_std_add_remove') || (isFocused('btn_std_switcher') && stepClicked);

    // KPI Cards
    const sKpis = [
      { label: 'رصيد النقاط الحالي', val: '340 نقطة', c: '#065F46' },
      { label: 'مقارئ اليوم المعلقة', val: '2 (ماضي + لوح)', c: '#0284C7' },
      { label: 'نسبة الالتزام والحضور', val: '96%', c: '#D97706' },
    ];
    const skw = (wsW - 24) / 3;
    sKpis.forEach((k, i) => {
      const kx = wsX + (2 - i) * (skw + 12);
      drawCardBox(ctx, kx, wsY, skw, 78);
      ctx.textAlign = 'right';
      ctx.font = '600 11.5px Cairo, sans-serif';
      ctx.fillStyle = '#64748B';
      ctx.fillText(k.label, kx + skw - 14, wsY + 26);
      ctx.font = '800 18px Cairo, sans-serif';
      ctx.fillStyle = k.c;
      ctx.fillText(k.val, kx + skw - 14, wsY + 56);
    });

    // Student Rewards Card (btn_std_redeem)
    drawCardBox(ctx, wsX, wsY + 92, wsW, wsH - 92, 'كتالوج المكافآت والجوائز المتاحة للطالب');
    const rewCards = [
      { title: 'مصحف تجويد فاخر', cost: '200 نقطة', ok: true },
      { title: 'رحلة ترفيهية للمتفوقين', cost: '300 نقطة', ok: true },
    ];
    const rcw = (wsW - 44) / 2;
    rewCards.forEach((rc, idx) => {
      const rx = wsX + 16 + (1 - idx) * (rcw + 12);
      const ry = wsY + 134;
      drawRoundedRect(ctx, rx, ry, rcw, 168, 12);
      ctx.fillStyle = '#F8FAFC';
      ctx.fill();
      ctx.strokeStyle = '#E2E8F0';
      ctx.stroke();

      ctx.textAlign = 'right';
      ctx.font = '800 15px Cairo, sans-serif';
      ctx.fillStyle = '#0F172A';
      ctx.fillText(rc.title, rx + rcw - 16, ry + 36);
      ctx.font = '700 13px Cairo, sans-serif';
      ctx.fillStyle = '#7C3AED';
      ctx.fillText(`التكلفة: ${rc.cost}  ·  رصيدك يكفي ✓`, rx + rcw - 16, ry + 68);

      const btnBox: HitBox = { x: rx + 16, y: ry + 106, w: rcw - 32, h: 42 };
      if (idx === 0) hitBoxes.btn_std_redeem = btnBox;
      drawButtonElement(
        ctx,
        btnBox,
        idx === 0 && isActivated('btn_std_redeem') ? 'تم إرسال طلب الجائزة للإدارة ✓' : '🎁 طلب الجائزة الآن',
        {
          fill: idx === 0 && isActivated('btn_std_redeem') ? '#059669' : '#065F46',
          font: '800 13px Cairo, sans-serif',
          active: idx === 0 && isFocused('btn_std_redeem'),
          clicked: idx === 0 && isActivated('btn_std_redeem'),
        }
      );
    });

    // Always register btn_std_add_remove box in case modal opens
    const modalW = 460;
    const modalH = 264;
    const modalX = wsX + (wsW - modalW) / 2;
    const modalY = wsY + 42;
    const addRemoveBox: HitBox = { x: modalX + 20, y: modalY + 196, w: modalW - 40, h: 48 };
    hitBoxes.btn_std_add_remove = addRemoveBox;

    if (showSwitcherModal) {
      ctx.fillStyle = 'rgba(15, 23, 42, 0.45)';
      ctx.fillRect(wsX, wsY, wsW, wsH);

      drawCardBox(ctx, modalX, modalY, modalW, modalH, 'تبديل الحسابات على الجهاز (بحد أقصى 3 طلاب)', '#065F46');
      const siblings = ['1) عبد الرحمن محمد (الحساب النشط)', '2) يوسف محمد (std_456) · تبديل فوري', '3) عمر محمد (std_789) · تبديل فوري'];
      siblings.forEach((s, i) => {
        const sy = modalY + 44 + i * 44;
        drawRoundedRect(ctx, modalX + 20, sy, modalW - 40, 36, 8);
        ctx.fillStyle = i === 0 ? '#ECFDF5' : '#F8FAFC';
        ctx.fill();
        ctx.strokeStyle = i === 0 ? '#10B981' : '#E2E8F0';
        ctx.stroke();
        ctx.textAlign = 'right';
        ctx.font = '700 12.5px Cairo, sans-serif';
        ctx.fillStyle = '#0F172A';
        ctx.fillText(s, modalX + modalW - 34, sy + 22);
      });

      drawButtonElement(ctx, { x: addRemoveBox.x + 150, y: addRemoveBox.y, w: addRemoveBox.w - 150, h: 42 }, '+ إضافة حساب طالب آخر', {
        fill: '#0284C7',
        font: '700 12.5px Cairo, sans-serif',
        active: isFocused('btn_std_add_remove'),
        clicked: isActivated('btn_std_add_remove'),
      });
      drawButtonElement(ctx, { x: addRemoveBox.x, y: addRemoveBox.y, w: 138, h: 42 }, '✕ إزالة حساب', {
        fill: '#FFF1F2',
        textFill: '#BE123C',
        border: '#FECDD3',
        font: '700 12.5px Cairo, sans-serif',
        active: isFocused('btn_std_add_remove'),
      });
    }
  }

  // === SCENE 10: COMMUNITY, SUPPORT, SECURITY & TEAM TOOLS ===
  else if (scene.sceneKey === 'community_support_team') {
    const halfW = (wsW - 14) / 2;

    // Card 1: Community & Support (btn_community_support)
    drawCardBox(ctx, wsX + halfW + 14, wsY, halfW, 160, 'جروب المنصة الجماعي والدعم الفني');
    const commBox: HitBox = { x: wsX + halfW + 28, y: wsY + 48, w: halfW - 28, h: 94 };
    hitBoxes.btn_community_support = commBox;
    drawButtonElement(ctx, { x: commBox.x, y: commBox.y, w: commBox.w, h: 42 }, '💬 فتح جروب المنصة العام (رسائل وصور)', {
      fill: '#059669',
      font: '700 12px Cairo, sans-serif',
      active: isFocused('btn_community_support'),
      clicked: isActivated('btn_community_support'),
    });
    drawButtonElement(ctx, { x: commBox.x, y: commBox.y + 50, w: commBox.w, h: 42 }, '🛠 تواصل مع دعم المنصة (تذكرة بالصورة)', {
      fill: '#E0F2FE',
      textFill: '#0369A1',
      border: '#BAE6FD',
      font: '700 12px Cairo, sans-serif',
      active: isFocused('btn_community_support'),
    });

    // Card 2: Settings & Team Code Rotation (btn_settings_security)
    drawCardBox(ctx, wsX, wsY, halfW, 160, 'إعدادات المنصة وتدوير رمز فريق العمل');
    const secBox: HitBox = { x: wsX + 16, y: wsY + 48, w: halfW - 32, h: 94 };
    hitBoxes.btn_settings_security = secBox;
    drawButtonElement(ctx, { x: secBox.x, y: secBox.y, w: secBox.w, h: 42 }, '💾 حفظ اسم المنصة وقيم النقاط', {
      fill: '#065F46',
      font: '700 12px Cairo, sans-serif',
      active: isFocused('btn_settings_security'),
    });
    drawButtonElement(ctx, { x: secBox.x, y: secBox.y + 50, w: secBox.w, h: 42 }, isActivated('btn_settings_security') ? 'تم تدوير رمز الفريق بنجاح ✓' : '🔑 تدوير أو تعطيل رمز فريق العمل', {
      fill: '#FEF3C7',
      textFill: '#92400E',
      border: '#FCD34D',
      font: '700 12px Cairo, sans-serif',
      active: isFocused('btn_settings_security'),
      clicked: isActivated('btn_settings_security'),
    });

    // Card 3: Team Dev Tools (btn_team_tools)
    drawCardBox(ctx, wsX + halfW + 14, wsY + 174, halfW, wsH - 174, 'أدوات فريق التطوير');
    const teamToolsBox: HitBox = { x: wsX + halfW + 28, y: wsY + 218, w: halfW - 28, h: 100 };
    hitBoxes.btn_team_tools = teamToolsBox;
    drawButtonElement(ctx, { x: teamToolsBox.x, y: teamToolsBox.y, w: teamToolsBox.w, h: 42 }, '👤 معاينة حساب طالب لحل مشكلته', {
      fill: '#F1F5F9',
      textFill: '#0F172A',
      border: '#CBD5E1',
      font: '700 12px Cairo, sans-serif',
      active: isFocused('btn_team_tools'),
      clicked: isActivated('btn_team_tools'),
    });
    drawButtonElement(ctx, { x: teamToolsBox.x, y: teamToolsBox.y + 50, w: teamToolsBox.w, h: 42 }, '🗄 قاعدة البيانات PostgreSQL · سجل التدقيق', {
      fill: '#ECFDF5',
      textFill: '#065F46',
      border: '#A7F3D0',
      font: '700 12px Cairo, sans-serif',
      active: isFocused('btn_team_tools'),
    });

    // Card 4: Platform Maintenance Lock (btn_team_lock)
    const isLocked = isActivated('btn_team_lock');
    drawCardBox(ctx, wsX, wsY + 174, halfW, wsH - 174, 'قفل المنصة وقت الصيانة والتحديثات', isLocked ? '#E11D48' : undefined);
    ctx.textAlign = 'right';
    ctx.font = '700 12.5px Cairo, sans-serif';
    ctx.fillStyle = isLocked ? '#BE123C' : '#059669';
    ctx.fillText(
      isLocked ? 'الحالة الآن: المنصة مغلقة مؤقتاً للصيانة 🔒' : 'الحالة الآن: المنصة تعمل بشكل طبيعي ✓',
      wsX + halfW - 24,
      wsY + 228
    );
    const lockBox: HitBox = { x: wsX + 16, y: wsY + 258, w: halfW - 32, h: 48 };
    hitBoxes.btn_team_lock = lockBox;
    drawButtonElement(ctx, lockBox, isLocked ? '🔓 إلغاء قفل المنصة وفتحها' : '🔒 قفل المنصة للتحديثات فوراً', {
      fill: isLocked ? '#059669' : '#E11D48',
      font: '800 13px Cairo, sans-serif',
      active: isFocused('btn_team_lock'),
      clicked: isActivated('btn_team_lock'),
    });
  }

  ctx.restore(); // unclip browser
  ctx.restore(); // restore outer

  return { hitBoxes, sidebarTabBox };
}

function drawAICursor(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  clickPulse: number,
  isClicking: boolean
) {
  ctx.save();

  // Click Ripple Ring
  if (clickPulse > 0 && clickPulse < 1) {
    const r = 10 + clickPulse * 38;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(14, 165, 233, ${1 - clickPulse})`;
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(x, y, r * 0.58, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(16, 185, 129, ${(1 - clickPulse) * 0.85})`;
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  // Pointer tip at (x, y)
  const scale = isClicking ? 0.88 : 1;
  ctx.translate(x, y);
  ctx.scale(scale, scale);

  // Drop shadow
  ctx.shadowColor = 'rgba(2, 6, 23, 0.45)';
  ctx.shadowBlur = 10;
  ctx.shadowOffsetX = 2;
  ctx.shadowOffsetY = 4;

  // Classic crisp pointer path
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(0, 26);
  ctx.lineTo(7, 20);
  ctx.lineTo(13, 30);
  ctx.lineTo(17, 28);
  ctx.lineTo(11, 18);
  ctx.lineTo(20, 17);
  ctx.closePath();
  ctx.fillStyle = '#0F172A';
  ctx.fill();
  ctx.lineWidth = 2.2;
  ctx.strokeStyle = '#FFFFFF';
  ctx.stroke();

  // Floating AI Badge attached next to pointer
  ctx.shadowBlur = 6;
  drawRoundedRect(ctx, 18, 20, 44, 21, 7);
  ctx.fillStyle = '#0284C7';
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = '#FFFFFF';
  ctx.stroke();

  ctx.shadowBlur = 0;
  ctx.direction = 'ltr';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '800 11px "IBM Plex Mono", sans-serif';
  ctx.fillStyle = '#FFFFFF';
  ctx.fillText('AI', 40, 31);

  ctx.restore();
}

function renderVideoFrame(
  ctx: CanvasRenderingContext2D,
  script: PlatformTourScript,
  sceneIndex: number,
  sceneElapsedSec: number,
  sceneDurationSec: number,
  showSubtitles: boolean,
  isSpeaking: boolean
) {
  const scene = script.scenes[sceneIndex];
  if (!scene) return;
  const accent = getSceneAccent(scene.sceneKey);
  const progress = Math.min(1, Math.max(0, sceneElapsedSec / Math.max(1, sceneDurationSec)));

  const steps = scene.buttonSteps || [];
  const stepsCount = Math.max(1, steps.length);
  const stepDur = Math.max(1, sceneDurationSec) / stepsCount;
  const rawStepPos = (sceneElapsedSec / Math.max(0.5, sceneDurationSec)) * stepsCount;
  const stepIdx = Math.min(stepsCount - 1, Math.max(0, Math.floor(rawStepPos)));
  const localT = Math.min(1, Math.max(0, (sceneElapsedSec - stepIdx * stepDur) / Math.max(0.5, stepDur)));
  const activeStep = steps[stepIdx];

  // Outer studio frame backdrop
  const bg = ctx.createLinearGradient(0, 0, CANVAS_W, CANVAS_H);
  bg.addColorStop(0, '#09111F');
  bg.addColorStop(1, '#0F172A');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

  // Top Studio Header Bar (y: 12..56)
  ctx.save();
  ctx.direction = 'rtl';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'alphabetic';
  ctx.font = '800 20px Cairo, sans-serif';
  ctx.fillStyle = '#F8FAFC';
  ctx.fillText(scene.title.slice(0, 62), CANVAS_W - 38, 34);

  ctx.font = '600 12.5px Cairo, sans-serif';
  ctx.fillStyle = '#94A3B8';
  ctx.fillText(`${script.title}  ·  ${scene.badge}`, CANVAS_W - 38, 54);

  // Top-left counters (Scene X/Y & Button A/4)
  drawRoundedRect(ctx, 36, 16, 250, 36, 10);
  ctx.fillStyle = 'rgba(30, 41, 59, 0.92)';
  ctx.fill();
  ctx.strokeStyle = accent;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '700 13.5px Cairo, sans-serif';
  ctx.fillStyle = '#E2E8F0';
  ctx.fillText(
    `مشهد ${sceneIndex + 1}/${script.scenes.length}  ·  زر ${stepIdx + 1}/${stepsCount}`,
    36 + 125,
    35
  );
  ctx.restore();

  // Render authentic Light-Mode Platform UI Window
  const { hitBoxes, sidebarTabBox } = drawMockPlatformUI(
    ctx,
    scene,
    stepIdx,
    localT,
    sceneElapsedSec,
    isSpeaking
  );

  // Compute smooth AI Cursor Coordinates between hitboxes
  const getBoxAnchor = (box?: HitBox | null): { x: number; y: number } => {
    if (!box) return { x: 640, y: 310 };
    return {
      x: box.x + Math.min(box.w * 0.28, 36),
      y: box.y + box.h * 0.56,
    };
  };

  const currTargetBox = activeStep ? hitBoxes[activeStep.targetId] : undefined;
  const prevStep = stepIdx > 0 ? steps[stepIdx - 1] : undefined;
  const prevBox = prevStep ? hitBoxes[prevStep.targetId] : sidebarTabBox;

  const fromPt = getBoxAnchor(prevBox);
  const toPt = getBoxAnchor(currTargetBox);

  // Move cursor during first 28% of step duration
  const moveT = easeInOutCubic(Math.min(1, localT / 0.28));
  const gentleFloat = localT > 0.35 ? Math.sin(sceneElapsedSec * 3.5) * 2.2 : 0;
  const cursorX = fromPt.x + (toPt.x - fromPt.x) * moveT;
  const cursorY = fromPt.y + (toPt.y - fromPt.y) * moveT + gentleFloat;
  const isClicking = localT >= 0.25 && localT <= 0.34;
  const clickRippleProgress = localT >= 0.27 && localT <= 0.62 ? (localT - 0.27) / 0.35 : 0;

  drawAICursor(ctx, cursorX, cursorY, clickRippleProgress, isClicking);

  // Bottom Active Button Spotlight Card (y: 558..618)
  ctx.save();
  drawRoundedRect(ctx, 36, 558, CANVAS_W - 72, 60, 12);
  ctx.fillStyle = '#111C35';
  ctx.fill();
  ctx.strokeStyle = accent;
  ctx.lineWidth = 1.6;
  ctx.stroke();

  if (activeStep) {
    // Spotlight badge on far right
    drawRoundedRect(ctx, CANVAS_W - 36 - 166, 570, 152, 36, 9);
    ctx.fillStyle = accent;
    ctx.fill();
    ctx.direction = 'rtl';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '800 13px Cairo, sans-serif';
    ctx.fillStyle = '#FFFFFF';
    ctx.fillText(`الزر المشروح (${stepIdx + 1}/${stepsCount})`, CANVAS_W - 36 - 90, 589);

    // Button title & detailed explanation
    ctx.textAlign = 'right';
    ctx.textBaseline = 'alphabetic';
    ctx.font = '800 15px Cairo, sans-serif';
    ctx.fillStyle = '#7DD3FC';
    ctx.fillText(activeStep.buttonLabel, CANVAS_W - 36 - 182, 583);

    ctx.font = '500 13.5px Cairo, sans-serif';
    ctx.fillStyle = '#E2E8F0';
    const expLines = wrapArabicLines(ctx, activeStep.explanation, CANVAS_W - 268);
    ctx.fillText(expLines[0] || '', CANVAS_W - 36 - 182, 606);
  }

  // Bottom Captions Bar (y: 624..686)
  if (showSubtitles && scene.narration) {
    drawRoundedRect(ctx, 36, 624, CANVAS_W - 72, 62, 12);
    ctx.fillStyle = 'rgba(2, 6, 23, 0.88)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.direction = 'rtl';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.font = '600 15.5px Cairo, sans-serif';
    ctx.fillStyle = '#F8FAFC';
    const subLines = wrapArabicLines(ctx, scene.narration, CANVAS_W - 140);
    const maxStart = Math.max(0, subLines.length - 2);
    const startLine = Math.min(maxStart, Math.floor(progress * Math.max(1, subLines.length - 1)));
    const visible = subLines.slice(startLine, startLine + 2);
    visible.forEach((line, idx) => {
      ctx.fillText(line, CANVAS_W / 2, 649 + idx * 24);
    });
  }

  // Bottom RTL Segmented Timeline Bar (y: 696)
  const barY = 696;
  const barTotalW = CANVAS_W - 72;
  const gap = 8;
  const segW = (barTotalW - gap * (script.scenes.length - 1)) / script.scenes.length;
  for (let i = 0; i < script.scenes.length; i++) {
    const sx = CANVAS_W - 36 - (i + 1) * segW - i * gap;
    drawRoundedRect(ctx, sx, barY, segW, 9, 4.5);
    ctx.fillStyle = 'rgba(148, 163, 184, 0.25)';
    ctx.fill();
    const fillRatio = i < sceneIndex ? 1 : i === sceneIndex ? progress : 0;
    if (fillRatio > 0) {
      drawRoundedRect(ctx, sx + segW * (1 - fillRatio), barY, segW * fillRatio, 9, 4.5);
      ctx.fillStyle = accent;
      ctx.fill();
    }
  }
  ctx.restore();
}

export const PlatformTourVideoModal: React.FC<PlatformTourVideoModalProps> = ({
  open,
  initialFocusRole = 'all',
  autoDownload = false,
  onClose,
}) => {
  const [focusRole, setFocusRole] = useState<TourFocusRole>(initialFocusRole);
  const [script, setScript] = useState<PlatformTourScript | null>(null);
  const [generatingScript, setGeneratingScript] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [sceneIndex, setSceneIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [showSubtitles, setShowSubtitles] = useState(true);
  const [loadingAudioForScene, setLoadingAudioForScene] = useState<number | null>(null);
  const [sceneElapsedSec, setSceneElapsedSec] = useState(0);
  const [sceneDurationSec, setSceneDurationSec] = useState(21);

  const audioCacheRef = useRef<Map<string, string>>(new Map());
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rafRef = useRef<number | null>(null);

  const sceneElapsedRef = useRef(0);
  const sceneDurationRef = useRef(21);
  const usingFallbackClockRef = useRef(true);
  const pendingSeekSecRef = useRef<number | null>(null);

  // Video export state
  const [exporting, setExporting] = useState(false);
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [exportProgress, setExportProgress] = useState(0);
  const [exportedFile, setExportedFile] = useState<{
    url: string;
    filename: string;
    sizeMb: string;
    cacheKey: string;
  } | null>(null);
  const exportCancelledRef = useRef(false);
  const autoDownloadTriggeredRef = useRef(false);

  useEffect(() => {
    return () => {
      if (exportedFile?.url) {
        URL.revokeObjectURL(exportedFile.url);
      }
    };
  }, [exportedFile]);

  const stopAudio = useCallback(() => {
    if (audioElRef.current) {
      audioElRef.current.pause();
      audioElRef.current.onended = null;
      audioElRef.current = null;
    }
    usingFallbackClockRef.current = true;
  }, []);

  const fetchSceneAudioBase64 = useCallback(async (scene: PlatformTourScene): Promise<string> => {
    const cached = audioCacheRef.current.get(scene.id);
    if (cached) return cached;
    const res = await apiRequest<{ audioBase64: string; audioMimeType: string }>(
      '/api/ai/tour-video/audio',
      {
        method: 'POST',
        body: JSON.stringify({ text: scene.narration }),
      }
    );
    if (!res.audioBase64) {
      throw new Error('تعذر جلب التعليق الصوتي للمشهد.');
    }
    audioCacheRef.current.set(scene.id, res.audioBase64);
    return res.audioBase64;
  }, []);

  const [audioFailureOfferSilent, setAudioFailureOfferSilent] = useState(false);

  const generateScript = useCallback(
    async (role: TourFocusRole, forceRefresh = false) => {
      stopAudio();
      setIsPlaying(false);
      setAutoplayBlocked(false);
      setGeneratingScript(true);
      setError(null);
      setAudioFailureOfferSilent(false);
      audioCacheRef.current.clear();
      try {
        const res = await apiRequest<PlatformTourScript>('/api/ai/tour-video/script', {
          method: 'POST',
          body: JSON.stringify({ focusRole: role, forceRefresh }),
        });
        setScript(res);
        setSceneIndex(0);
        sceneElapsedRef.current = 0;
        const firstDur = res.scenes[0]?.durationHintSec || 21;
        sceneDurationRef.current = firstDur;
        setSceneElapsedSec(0);
        setSceneDurationSec(firstDur);
        pendingSeekSecRef.current = null;
        setIsPlaying(true);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'تعذر توليد فيديو الشرح بالذكاء الاصطناعي.');
      } finally {
        setGeneratingScript(false);
      }
    },
    [stopAudio]
  );

  const wasOpenRef = useRef(false);

  // Sync open / initialFocusRole
  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;

    if (justOpened) {
      autoDownloadTriggeredRef.current = false;
      if (!script && !generatingScript) {
        setFocusRole(initialFocusRole);
        void generateScript(initialFocusRole);
      } else if (script) {
        pendingSeekSecRef.current = 0;
        sceneElapsedRef.current = 0;
        setSceneElapsedSec(0);
        setSceneIndex(0);
        setIsPlaying(true);
      }
    }
    if (!open) {
      stopAudio();
      setIsPlaying(false);
      exportCancelledRef.current = true;
      autoDownloadTriggeredRef.current = false;
    }
  }, [open, initialFocusRole, script, generatingScript, generateScript, stopAudio]);

  // Play active scene narration when playing + sceneIndex changes
  useEffect(() => {
    if (!open || !script || !isPlaying) {
      stopAudio();
      return;
    }

    const currentScene = script.scenes[sceneIndex];
    if (!currentScene) return;

    let cancelled = false;
    stopAudio();
    usingFallbackClockRef.current = true;

    const initialSeek = pendingSeekSecRef.current ?? 0;
    pendingSeekSecRef.current = null;

    sceneElapsedRef.current = initialSeek;
    sceneDurationRef.current = currentScene.durationHintSec || 21;
    setSceneElapsedSec(initialSeek);
    setSceneDurationSec(currentScene.durationHintSec || 21);
    setLoadingAudioForScene(sceneIndex);

    (async () => {
      try {
        const b64 = await fetchSceneAudioBase64(currentScene);
        if (cancelled) return;
        setLoadingAudioForScene(null);

        const audio = new Audio(`data:audio/wav;base64,${b64}`);
        audio.muted = isMuted;
        audioElRef.current = audio;

        audio.onloadedmetadata = () => {
          if (!cancelled && Number.isFinite(audio.duration) && audio.duration > 1) {
            sceneDurationRef.current = audio.duration;
            setSceneDurationSec(audio.duration);
          }
        };

        audio.onended = () => {
          if (cancelled) return;
          if (sceneIndex + 1 < script.scenes.length) {
            sceneElapsedRef.current = 0;
            setSceneIndex((prev) => prev + 1);
          } else {
            setIsPlaying(false);
            sceneElapsedRef.current = 0;
            setSceneElapsedSec(0);
          }
        };

        // Sync audio start offset to whatever visual progress already elapsed while TTS fetched
        if (sceneElapsedRef.current > 0.3 && Number.isFinite(audio.duration) && sceneElapsedRef.current < audio.duration) {
          audio.currentTime = sceneElapsedRef.current;
        }

        await audio.play();
        if (cancelled) return;
        usingFallbackClockRef.current = false;
        setAutoplayBlocked(false);

        const nextScene = script.scenes[sceneIndex + 1];
        if (nextScene && !audioCacheRef.current.has(nextScene.id)) {
          void fetchSceneAudioBase64(nextScene).catch(() => undefined);
        }
      } catch (err) {
        if (!cancelled) {
          setLoadingAudioForScene(null);
          const msg = err instanceof Error ? err.message : String(err);
          const isAutoplayBlocked =
            (err instanceof DOMException && err.name === 'NotAllowedError') ||
            /notallowed|interact|autoplay/i.test(msg);
          if (isAutoplayBlocked) {
            setAutoplayBlocked(true);
          }
          // CRITICAL: Keep fallback timer clock running so the AI cursor & video play smoothly!
          usingFallbackClockRef.current = true;
        }
      }
    })();

    return () => {
      cancelled = true;
      stopAudio();
    };
  }, [open, script, sceneIndex, isPlaying, fetchSceneAudioBase64, stopAudio]);

  // Keep mute toggle reactive on active Audio element without restarting playback
  useEffect(() => {
    if (audioElRef.current) {
      audioElRef.current.muted = isMuted;
    }
  }, [isMuted]);

  const handleEnableSoundNow = () => {
    setAutoplayBlocked(false);
    setIsMuted(false);
    if (audioElRef.current) {
      audioElRef.current.muted = false;
      audioElRef.current.currentTime = Math.min(
        sceneElapsedRef.current,
        Number.isFinite(audioElRef.current.duration) ? Math.max(0, audioElRef.current.duration - 0.5) : sceneElapsedRef.current
      );
      audioElRef.current
        .play()
        .then(() => {
          usingFallbackClockRef.current = false;
        })
        .catch(() => undefined);
    } else if (script) {
      pendingSeekSecRef.current = sceneElapsedRef.current;
      setIsPlaying(false);
      setTimeout(() => setIsPlaying(true), 20);
    }
  };

  // Animation loop with seamless fallback timer + audio sync
  useEffect(() => {
    if (!open || !script) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let alive = true;
    let lastTs = performance.now();
    let lastShownBucket = -1;

    const tick = (now: number) => {
      if (!alive) return;
      const dt = Math.min(0.1, Math.max(0, (now - lastTs) / 1000));
      lastTs = now;

      let elapsed = sceneElapsedRef.current;
      let dur = sceneDurationRef.current;

      if (isPlaying) {
        if (!usingFallbackClockRef.current && audioElRef.current && !audioElRef.current.paused) {
          elapsed = audioElRef.current.currentTime || 0;
          if (Number.isFinite(audioElRef.current.duration) && audioElRef.current.duration > 1) {
            dur = audioElRef.current.duration;
            sceneDurationRef.current = dur;
          }
          sceneElapsedRef.current = elapsed;
        } else {
          elapsed = elapsed + dt;
          sceneElapsedRef.current = elapsed;
          if (elapsed >= dur) {
            if (sceneIndex + 1 < script.scenes.length) {
              sceneElapsedRef.current = 0;
              setSceneIndex((prev) => prev + 1);
            } else {
              sceneElapsedRef.current = 0;
              setSceneElapsedSec(0);
              setIsPlaying(false);
            }
          }
        }

        const bucket = Math.floor(elapsed * 2);
        if (bucket !== lastShownBucket) {
          lastShownBucket = bucket;
          setSceneElapsedSec(elapsed);
        }
      }

      renderVideoFrame(
        ctx,
        script,
        sceneIndex,
        Math.min(elapsed, dur),
        dur,
        showSubtitles,
        isPlaying && !isMuted && !usingFallbackClockRef.current
      );
      rafRef.current = requestAnimationFrame(tick);
    };

    void document.fonts.ready.then(() => {
      if (alive) {
        lastTs = performance.now();
        rafRef.current = requestAnimationFrame(tick);
      }
    });

    return () => {
      alive = false;
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, [open, script, sceneIndex, isPlaying, isMuted, showSubtitles]);

  const jumpToButtonStep = (targetSceneIdx: number, btnIdx: number) => {
    if (!script || exporting) return;
    const targetScene = script.scenes[targetSceneIdx];
    if (!targetScene) return;
    const count = Math.max(1, targetScene.buttonSteps?.length || 4);
    const estimatedDur = targetSceneIdx === sceneIndex ? sceneDurationRef.current : targetScene.durationHintSec || 21;
    const targetTime = Math.max(0.05, (btnIdx / count) * estimatedDur + 0.08);

    if (targetSceneIdx === sceneIndex) {
      sceneElapsedRef.current = targetTime;
      setSceneElapsedSec(targetTime);
      if (audioElRef.current && Number.isFinite(audioElRef.current.duration)) {
        audioElRef.current.currentTime = Math.min(targetTime, Math.max(0, audioElRef.current.duration - 0.5));
      }
      if (!isPlaying) {
        pendingSeekSecRef.current = targetTime;
        setIsPlaying(true);
      }
    } else {
      pendingSeekSecRef.current = targetTime;
      sceneElapsedRef.current = targetTime;
      setSceneElapsedSec(targetTime);
      setSceneIndex(targetSceneIdx);
      setIsPlaying(true);
    }
  };

  const handleExportVideo = useCallback(
    async (allowSilent = false) => {
      if (!script || exporting) return;

      const currentCacheKey = `${script.focusRole}:${showSubtitles ? 'sub' : 'nosub'}:${allowSilent ? 'silent' : 'audio'}:${script.scenes.length}`;
      if (exportedFile && exportedFile.cacheKey === currentCacheKey) {
        triggerBrowserDownload(exportedFile.url, exportedFile.filename);
        setExportStatus(`تم تنزيل الفيديو (${exportedFile.sizeMb} MB) على جهازك بنجاح!`);
        setExportProgress(100);
        return;
      }

      stopAudio();
      setIsPlaying(false);
      setError(null);
      setAudioFailureOfferSilent(false);
      setExporting(true);
      exportCancelledRef.current = false;
      setExportProgress(2);
      setExportStatus(
        allowSilent
          ? 'جاري تجهيز الفيديو الصامت...'
          : 'جاري تجهيز التعليق الصوتي بالذكاء الاصطناعي لجميع المشاهد...'
      );

      let audioCtx: AudioContext | null = null;
      try {
        await document.fonts.ready;
        const AudioCtxClass =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        audioCtx = new AudioCtxClass();
        if (audioCtx.state === 'suspended') {
          await audioCtx.resume();
        }

        const decodedScenes: Array<{ scene: PlatformTourScene; buffer: AudioBuffer | null; duration: number }> =
          new Array(script.scenes.length);

        let scenesWithAudio = 0;
        if (allowSilent) {
          for (let i = 0; i < script.scenes.length; i++) {
            const sc = script.scenes[i];
            decodedScenes[i] = { scene: sc, buffer: null, duration: sc.durationHintSec || 20 };
          }
          setExportProgress(28);
        } else {
          for (let i = 0; i < script.scenes.length; i++) {
            if (exportCancelledRef.current) return;
            const sc = script.scenes[i];
            setExportStatus(`تجهيز الصوت العربي للمشهد ${i + 1} من ${script.scenes.length}...`);
            try {
              const wasInClientCache = audioCacheRef.current.has(sc.id);
              const b64 = await fetchSceneAudioBase64(sc);
              const bytes = base64ToUint8Array(b64);
              const copyBuffer = new ArrayBuffer(bytes.byteLength);
              new Uint8Array(copyBuffer).set(bytes);
              const audioBuf = await audioCtx.decodeAudioData(copyBuffer);
              decodedScenes[i] = { scene: sc, buffer: audioBuf, duration: audioBuf.duration };
              scenesWithAudio += 1;
              if (!wasInClientCache && i + 1 < script.scenes.length) {
                await new Promise((r) => setTimeout(r, 350));
              }
            } catch (ttsErr) {
              const ttsMsg =
                ttsErr instanceof Error
                  ? ttsErr.message
                  : 'تعذر جلب التعليق الصوتي العربي من الخادم.';
              setAudioFailureOfferSilent(true);
              setExportStatus(null);
              throw new Error(ttsMsg);
            }
            if (!exportCancelledRef.current) {
              setExportProgress(2 + Math.round(((i + 1) / script.scenes.length) * 28));
            }
          }
        }

        if (exportCancelledRef.current) return;

        const offscreen = document.createElement('canvas');
        offscreen.width = CANVAS_W;
        offscreen.height = CANVAS_H;
        const offCtx = offscreen.getContext('2d');
        if (!offCtx) throw new Error('تعذر تهيئة محرك الرسم لتصدير الفيديو.');

        const fastPlan = await detectFastWebCodecsPlan();
        let finalBlob: Blob | null = null;
        let fileExt: 'mp4' | 'webm' = 'mp4';

        if (fastPlan) {
          try {
            setExportStatus(
              fastPlan.kind === 'mp4'
                ? 'جاري تجهيز ملف الفيديو مع الصوت بصيغة MP4...'
                : 'جاري تجهيز ملف الفيديو مع الصوت بصيغة WebM...'
            );

            const resampledStereo: Array<{ left: Float32Array; right: Float32Array }> = [];
            for (let i = 0; i < decodedScenes.length; i++) {
              if (exportCancelledRef.current) return;
              const entry = decodedScenes[i];
              resampledStereo.push(await resampleToStereo48k(entry.buffer, entry.duration));
            }

            let encoderError: Error | null = null;

            const mp4Target = fastPlan.kind === 'mp4' ? new Mp4Muxer.ArrayBufferTarget() : null;
            const webmTarget = fastPlan.kind === 'webm' ? new WebMMuxer.ArrayBufferTarget() : null;

            const mp4Muxer =
              fastPlan.kind === 'mp4' && mp4Target
                ? new Mp4Muxer.Muxer({
                    target: mp4Target,
                    video: {
                      codec: 'avc',
                      width: CANVAS_W,
                      height: CANVAS_H,
                      frameRate: EXPORT_FPS,
                    },
                    audio: {
                      codec: 'aac',
                      numberOfChannels: 2,
                      sampleRate: EXPORT_AUDIO_SAMPLE_RATE,
                    },
                    fastStart: 'in-memory',
                    firstTimestampBehavior: 'offset',
                  })
                : null;

            const webmMuxer =
              fastPlan.kind === 'webm' && webmTarget
                ? new WebMMuxer.Muxer({
                    target: webmTarget,
                    video: {
                      codec: fastPlan.muxerVideoCodec,
                      width: CANVAS_W,
                      height: CANVAS_H,
                      frameRate: EXPORT_FPS,
                    },
                    audio: {
                      codec: 'A_OPUS',
                      numberOfChannels: 2,
                      sampleRate: EXPORT_AUDIO_SAMPLE_RATE,
                    },
                    firstTimestampBehavior: 'offset',
                  })
                : null;

            const videoEncoder = new VideoEncoder({
              output: (chunk, meta) => {
                if (mp4Muxer) mp4Muxer.addVideoChunk(chunk, meta);
                else if (webmMuxer) webmMuxer.addVideoChunk(chunk, meta);
              },
              error: (err) => {
                encoderError = err instanceof Error ? err : new Error('تعذر ترميز إطارات الفيديو.');
              },
            });

            const audioEncoder = new AudioEncoder({
              output: (chunk, meta) => {
                if (mp4Muxer) mp4Muxer.addAudioChunk(chunk, meta);
                else if (webmMuxer) webmMuxer.addAudioChunk(chunk, meta);
              },
              error: (err) => {
                encoderError = err instanceof Error ? err : new Error('تعذر ترميز الصوت العربي.');
              },
            });

            videoEncoder.configure({
              codec: fastPlan.videoCodec,
              width: CANVAS_W,
              height: CANVAS_H,
              bitrate: 2_600_000,
              framerate: EXPORT_FPS,
              ...(fastPlan.videoCodec.startsWith('avc1') ? { avc: { format: 'avc' } } : {}),
            });

            audioEncoder.configure({
              codec: fastPlan.audioCodec,
              sampleRate: EXPORT_AUDIO_SAMPLE_RATE,
              numberOfChannels: 2,
              bitrate: fastPlan.kind === 'mp4' ? 128_000 : 96_000,
            });

            // Encode stereo f32-planar audio frames aligned with cumulative timestamps
            let sampleOffset = 0;
            const chunkFrames = 2048;
            for (let i = 0; i < resampledStereo.length; i++) {
              if (exportCancelledRef.current || encoderError) break;
              const { left, right } = resampledStereo[i];
              for (let pos = 0; pos < left.length; pos += chunkFrames) {
                if (exportCancelledRef.current || encoderError) break;
                const end = Math.min(pos + chunkFrames, left.length);
                const framesLen = end - pos;
                const planar = new Float32Array(framesLen * 2);
                planar.set(left.subarray(pos, end), 0);
                planar.set(right.subarray(pos, end), framesLen);
                const audioData = new AudioData({
                  format: 'f32-planar',
                  sampleRate: EXPORT_AUDIO_SAMPLE_RATE,
                  numberOfChannels: 2,
                  numberOfFrames: framesLen,
                  timestamp: Math.round((sampleOffset / EXPORT_AUDIO_SAMPLE_RATE) * 1_000_000),
                  data: planar,
                });
                try {
                  audioEncoder.encode(audioData);
                } finally {
                  audioData.close();
                }
                sampleOffset += framesLen;
                if (audioEncoder.encodeQueueSize > 16) {
                  await new Promise((r) => setTimeout(r, 2));
                }
              }
            }

            // Encode video frames as fast as CPU allows (15x+ faster than real-time)
            const totalDurationSec = decodedScenes.reduce(
              (sum, _entry, idx) => sum + resampledStereo[idx].left.length / EXPORT_AUDIO_SAMPLE_RATE,
              0
            );
            const totalFramesAll = Math.max(1, Math.round(totalDurationSec * EXPORT_FPS));
            let globalFrame = 0;

            for (let i = 0; i < decodedScenes.length; i++) {
              if (exportCancelledRef.current || encoderError) break;
              const entry = decodedScenes[i];
              const exactDuration = resampledStereo[i].left.length / EXPORT_AUDIO_SAMPLE_RATE;
              const sceneFrames = Math.max(1, Math.round(exactDuration * EXPORT_FPS));
              setExportStatus(`جاري إنشاء المشهد ${i + 1} من ${decodedScenes.length} (${fastPlan.ext.toUpperCase()})...`);

              for (let f = 0; f < sceneFrames; f++) {
                if (exportCancelledRef.current || encoderError) break;
                const elapsedInScene = (f / sceneFrames) * exactDuration;
                renderVideoFrame(
                  offCtx,
                  script,
                  i,
                  elapsedInScene,
                  exactDuration,
                  showSubtitles,
                  Boolean(entry.buffer)
                );

                const timestampUs = Math.round((globalFrame / EXPORT_FPS) * 1_000_000);
                const durationUs = Math.round(1_000_000 / EXPORT_FPS);
                const frame = new VideoFrame(offscreen, {
                  timestamp: timestampUs,
                  duration: durationUs,
                });
                try {
                  videoEncoder.encode(frame, { keyFrame: globalFrame % (EXPORT_FPS * 2) === 0 });
                } finally {
                  frame.close();
                }
                globalFrame += 1;

                while (videoEncoder.encodeQueueSize >= 8 && !encoderError && !exportCancelledRef.current) {
                  await new Promise((r) => setTimeout(r, 4));
                }
                if (f % 8 === 0) {
                  setExportProgress(30 + Math.round((globalFrame / totalFramesAll) * 66));
                  await new Promise((r) => setTimeout(r, 0));
                }
              }
            }

            if (exportCancelledRef.current) {
              try {
                videoEncoder.close();
                audioEncoder.close();
              } catch {
                // ignore
              }
              return;
            }
            if (encoderError) throw encoderError;

            setExportProgress(97);
            setExportStatus('جاري تجميع وحفظ ملف الفيديو النهائي...');
            await videoEncoder.flush();
            await audioEncoder.flush();
            videoEncoder.close();
            audioEncoder.close();

            if (mp4Muxer && mp4Target) {
              mp4Muxer.finalize();
              finalBlob = new Blob([mp4Target.buffer], { type: 'video/mp4' });
              fileExt = 'mp4';
            } else if (webmMuxer && webmTarget) {
              webmMuxer.finalize();
              finalBlob = new Blob([webmTarget.buffer], { type: 'video/webm' });
              fileExt = 'webm';
            }
          } catch (webCodecsErr) {
            console.warn('WebCodecs export failed, falling back to MediaRecorder:', webCodecsErr);
            finalBlob = null;
          }
        }

      // Safe fallback to MediaRecorder if WebCodecs is unavailable or unsupported
      if (!finalBlob && !exportCancelledRef.current) {
        if (typeof MediaRecorder === 'undefined') {
          throw new Error('متصفحك الحالي لا يدعم تصدير الفيديو المباشر.');
        }

        const canvasStream = offscreen.captureStream(24);
        const audioDest = audioCtx.createMediaStreamDestination();
        const combinedStream = new MediaStream([
          ...canvasStream.getVideoTracks(),
          ...audioDest.stream.getAudioTracks(),
        ]);

        const mimeCandidates = [
          { mime: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', ext: 'mp4' as const, type: 'video/mp4' },
          { mime: 'video/mp4', ext: 'mp4' as const, type: 'video/mp4' },
          { mime: 'video/webm;codecs=vp9,opus', ext: 'webm' as const, type: 'video/webm' },
          { mime: 'video/webm;codecs=vp8,opus', ext: 'webm' as const, type: 'video/webm' },
          { mime: 'video/webm', ext: 'webm' as const, type: 'video/webm' },
        ];
        const chosen = mimeCandidates.find((c) => MediaRecorder.isTypeSupported(c.mime));
        fileExt = chosen?.ext || 'webm';

        const recorder = chosen
          ? new MediaRecorder(combinedStream, { mimeType: chosen.mime, videoBitsPerSecond: 2_800_000 })
          : new MediaRecorder(combinedStream, { videoBitsPerSecond: 2_800_000 });

        const chunks: BlobPart[] = [];
        recorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) chunks.push(ev.data);
        };

        const recordingDone = new Promise<Blob>((resolve, reject) => {
          recorder.onstop = () =>
            resolve(new Blob(chunks, { type: chosen?.type || recorder.mimeType || 'video/webm' }));
          recorder.onerror = () => reject(new Error('حدث خطأ أثناء تسجيل ملف الفيديو.'));
        });

        recorder.start(250);
        const totalDuration = decodedScenes.reduce((acc, s) => acc + s.duration, 0);

        for (let i = 0; i < decodedScenes.length; i++) {
          if (exportCancelledRef.current) {
            recorder.stop();
            return;
          }
          const { buffer, duration } = decodedScenes[i];
          setExportStatus(`جاري تسجيل المشهد ${i + 1} من ${decodedScenes.length}...`);

          let src: AudioBufferSourceNode | null = null;
          if (buffer) {
            src = audioCtx.createBufferSource();
            src.buffer = buffer;
            src.connect(audioDest);
            src.start();
          }

          const startedAt = performance.now();

          await new Promise<void>((resolve) => {
            let finished = false;
            const drawStep = () => {
              if (finished) return;
              if (exportCancelledRef.current) {
                finished = true;
                clearInterval(bgTimer);
                try {
                  src?.stop();
                } catch {
                  // ignore
                }
                resolve();
                return;
              }
              const elapsed = (performance.now() - startedAt) / 1000;
              renderVideoFrame(
                offCtx,
                script,
                i,
                Math.min(elapsed, duration),
                duration,
                showSubtitles,
                Boolean(buffer)
              );
              const pastDone =
                decodedScenes.slice(0, i).reduce((a, b) => a + b.duration, 0) +
                Math.min(elapsed, duration);
              setExportProgress(30 + Math.round((pastDone / Math.max(1, totalDuration)) * 68));
              if (elapsed >= duration) {
                finished = true;
                clearInterval(bgTimer);
                resolve();
              }
            };
            const bgTimer = window.setInterval(drawStep, 1000 / 24);
            drawStep();
          });
        }

        setExportProgress(99);
        setExportStatus('جاري حفظ ملف الفيديو النهائي...');
        recorder.stop();
        finalBlob = await recordingDone;
      }

        if (!exportCancelledRef.current && finalBlob) {
          if (exportedFile?.url) {
            URL.revokeObjectURL(exportedFile.url);
          }
          const url = URL.createObjectURL(finalBlob);
          const filename = `منصة-دار-القرآن-شرح-تفاعلي.${fileExt}`;
          const sizeMb = (finalBlob.size / (1024 * 1024)).toFixed(1);
          setExportedFile({ url, filename, sizeMb, cacheKey: currentCacheKey });
          triggerBrowserDownload(url, filename);
          setExportProgress(100);
          setExportStatus(
            allowSilent
              ? `تم تنزيل الفيديو الصامت (${sizeMb} MB · ${fileExt.toUpperCase()})`
              : `تم تجهيز وتنزيل الفيديو بالصوت العربي (${scenesWithAudio}/${script.scenes.length} مشاهد · ${sizeMb} MB · ${fileExt.toUpperCase()}) بنجاح!`
          );
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'تعذر تصدير ملف الفيديو.');
      } finally {
        if (audioCtx) {
          void audioCtx.close().catch(() => undefined);
        }
        setExporting(false);
      }
    },
    [script, exporting, showSubtitles, exportedFile, stopAudio, fetchSceneAudioBase64]
  );

  useEffect(() => {
    if (open && autoDownload && script && !generatingScript && !exporting && !autoDownloadTriggeredRef.current) {
      autoDownloadTriggeredRef.current = true;
      void handleExportVideo();
    }
  }, [open, autoDownload, script, generatingScript, exporting, handleExportVideo]);

  const formattedTime = useMemo(() => {
    const formatSec = (s: number) => {
      const clean = Math.max(0, Math.floor(s));
      const m = Math.floor(clean / 60);
      const rem = clean % 60;
      return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
    };
    return `${formatSec(sceneElapsedSec)} / ${formatSec(sceneDurationSec)}`;
  }, [sceneElapsedSec, sceneDurationSec]);

  if (!open) return null;

  const activeScene = script?.scenes[sceneIndex];
  const stepsCount = Math.max(1, activeScene?.buttonSteps?.length || 4);
  const currentStepIdx = Math.min(
    stepsCount - 1,
    Math.max(0, Math.floor((sceneElapsedSec / Math.max(0.5, sceneDurationSec)) * stepsCount))
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-3 sm:p-5 backdrop-blur-xs">
      <div className="flex max-h-[95vh] w-full max-w-6xl flex-col overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-2xl">
        {/* Top Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-5 py-3.5">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-sky-600 text-white">
              <Film className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2 className="truncate text-sm sm:text-base font-extrabold text-slate-900">
                فيديو جولة الذكاء الاصطناعي داخل المنصة
              </h2>
              <p className="truncate text-[11px] sm:text-xs text-slate-500">
                نموذج الذكاء الاصطناعي يتنقل داخل الشاشات ويضغط ويشرح كل زر بالتفصيل
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <select
              value={focusRole}
              disabled={generatingScript || exporting}
              onChange={(e) => {
                const next = e.target.value as TourFocusRole;
                setFocusRole(next);
                void generateScript(next);
              }}
              className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 outline-none focus:border-sky-500"
            >
              {FOCUS_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>

            <button
              type="button"
              disabled={generatingScript || exporting}
              onClick={() => void generateScript(focusRole, true)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-100 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 text-sky-600 ${generatingScript ? 'animate-spin' : ''}`} />
              إعادة التوليد
            </button>

            <button
              type="button"
              disabled={!script || generatingScript || exporting}
              onClick={() => void handleExportVideo(false)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-emerald-700 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              {exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
              {exporting ? 'جاري تجهيز الفيديو...' : 'تنزيل الفيديو على الكمبيوتر'}
            </button>

            <button
              type="button"
              onClick={() => {
                exportCancelledRef.current = true;
                stopAudio();
                onClose();
              }}
              className="rounded-xl border border-slate-200 bg-white p-1.5 text-slate-500 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
              aria-label="إغلاق"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Main Workspace: Stage + Chapter & Button Deck */}
        <div className="flex flex-1 flex-col overflow-y-auto lg:flex-row lg:overflow-hidden">
          {/* Interactive HD Stage */}
          <div className="flex flex-1 flex-col bg-slate-950 p-4 sm:p-5">
            {error && (
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-500/40 bg-rose-950/70 px-4 py-2.5 text-xs font-semibold text-rose-100">
                <span>{error}</span>
                {audioFailureOfferSilent && !exporting && (
                  <button
                    type="button"
                    onClick={() => void handleExportVideo(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-200 px-3 py-1 text-[11px] font-extrabold text-slate-900 hover:bg-white cursor-pointer shrink-0"
                  >
                    <Download className="h-3.5 w-3.5" />
                    تنزيل الفيديو بدون صوت مؤقتاً
                  </button>
                )}
              </div>
            )}

            {autoplayBlocked && !error && (
              <div className="mb-3 flex items-center justify-between gap-3 rounded-xl border border-amber-400/40 bg-amber-950/75 px-4 py-2 text-xs font-semibold text-amber-100">
                <span>المتصفح كتم الصوت مؤقتاً عند التشغيل التلقائي — الشرح المرئي يعمل الآن، اضغط لتشغيل الصوت.</span>
                <button
                  type="button"
                  onClick={handleEnableSoundNow}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-amber-400 px-3 py-1 text-xs font-extrabold text-slate-950 hover:bg-amber-300 shrink-0 cursor-pointer"
                >
                  <Volume2 className="h-3.5 w-3.5" />
                  تشغيل الصوت
                </button>
              </div>
            )}

            {exportStatus && (
              <div className="mb-3 rounded-xl border border-emerald-500/40 bg-emerald-950/80 px-4 py-2.5 text-xs font-semibold text-emerald-100 flex flex-wrap items-center justify-between gap-3">
                <span className="flex items-center gap-2">
                  {exporting ? (
                    <Loader2 className="h-4 w-4 animate-spin shrink-0" />
                  ) : (
                    <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                  )}
                  {exportStatus}
                </span>
                <div className="flex items-center gap-2.5">
                  <span className="font-mono tabular-nums text-emerald-300">{exportProgress}%</span>
                  {exporting && (
                    <button
                      type="button"
                      onClick={() => {
                        exportCancelledRef.current = true;
                        setExportStatus('تم إلغاء تجهيز الفيديو.');
                      }}
                      className="rounded-lg border border-rose-400/50 bg-rose-950/80 px-2.5 py-1 text-[11px] font-bold text-rose-200 hover:bg-rose-900 cursor-pointer"
                    >
                      إلغاء
                    </button>
                  )}
                  {!exporting && exportedFile && (
                    <a
                      href={exportedFile.url}
                      download={exportedFile.filename}
                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 px-3 py-1 text-[11px] font-extrabold text-slate-950 hover:bg-emerald-400"
                    >
                      <Download className="h-3.5 w-3.5" />
                      حفظ الملف ({exportedFile.sizeMb} MB)
                    </a>
                  )}
                </div>
              </div>
            )}

            <div className="relative flex-1 flex items-center justify-center rounded-2xl border border-slate-800 bg-[#09111F] overflow-hidden">
              {generatingScript || !script ? (
                <div className="flex flex-col items-center justify-center py-20 text-center px-6">
                  <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-sky-500/15 text-sky-400 mb-4">
                    <Sparkles className="h-7 w-7 animate-spin" />
                  </div>
                  <div className="text-base font-extrabold text-white">
                    جاري تجهيز جولة نموذج الذكاء الاصطناعي داخل المنصة...
                  </div>
                  <p className="mt-1.5 text-xs text-slate-400 max-w-md">
                    يقوم المساعد برسم الشاشات وتحديد إحداثيات كل زر مع إعداد الشرح الصوتي العربي المفصل.
                  </p>
                </div>
              ) : (
                <>
                  <canvas
                    ref={canvasRef}
                    width={CANVAS_W}
                    height={CANVAS_H}
                    className="h-auto w-full max-h-[56vh] aspect-video object-contain"
                  />
                  {loadingAudioForScene === sceneIndex && isPlaying && (
                    <div className="absolute top-3 left-3 inline-flex items-center gap-2 rounded-xl bg-slate-900/90 border border-slate-700 px-3 py-1.5 text-xs font-bold text-sky-300">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      جاري تجهيز الصوت العربي...
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Playback Controls Bar */}
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900/90 px-4 py-2.5 text-white">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={!script || generatingScript || exporting}
                  onClick={() => setIsPlaying((p) => !p)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-xs font-extrabold text-white hover:bg-sky-500 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                >
                  {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                  {isPlaying ? 'إيقاف مؤقت' : 'تشغيل الجولة'}
                </button>

                <button
                  type="button"
                  disabled={!script || sceneIndex === 0 || exporting}
                  onClick={() => {
                    pendingSeekSecRef.current = 0;
                    sceneElapsedRef.current = 0;
                    setSceneIndex((i) => Math.max(0, i - 1));
                  }}
                  className="rounded-xl border border-slate-700 bg-slate-800 p-2 text-slate-200 hover:bg-slate-700 cursor-pointer disabled:opacity-40"
                  title="المشهد السابق"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>

                <button
                  type="button"
                  disabled={!script || sceneIndex >= (script?.scenes.length || 1) - 1 || exporting}
                  onClick={() => {
                    pendingSeekSecRef.current = 0;
                    sceneElapsedRef.current = 0;
                    setSceneIndex((i) => Math.min((script?.scenes.length || 1) - 1, i + 1));
                  }}
                  className="rounded-xl border border-slate-700 bg-slate-800 p-2 text-slate-200 hover:bg-slate-700 cursor-pointer disabled:opacity-40"
                  title="المشهد التالي"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>

                <span className="px-2 font-mono text-xs tabular-nums text-slate-300">
                  {formattedTime}
                </span>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowSubtitles((s) => !s)}
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold whitespace-nowrap cursor-pointer ${
                    showSubtitles
                      ? 'border-sky-500/60 bg-sky-500/15 text-sky-300'
                      : 'border-slate-700 bg-slate-800 text-slate-300'
                  }`}
                >
                  <Captions className="h-3.5 w-3.5" />
                  الترجمة النصية
                </button>

                <button
                  type="button"
                  onClick={() => {
                    if (autoplayBlocked) {
                      handleEnableSoundNow();
                    } else {
                      setIsMuted((m) => !m);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-bold text-slate-200 hover:bg-slate-700 whitespace-nowrap cursor-pointer"
                >
                  {isMuted || autoplayBlocked ? (
                    <VolumeX className="h-3.5 w-3.5 text-rose-400" />
                  ) : (
                    <Volume2 className="h-3.5 w-3.5 text-emerald-400" />
                  )}
                  {autoplayBlocked ? 'اضغط لتشغيل الصوت' : isMuted ? 'مكتوم' : 'الصوت مفعّل'}
                </button>
              </div>
            </div>
          </div>

          {/* Right Side Deck: Chapters & Interactive Button Steps */}
          <aside className="w-full lg:w-96 shrink-0 border-t lg:border-t-0 lg:border-r border-slate-200 bg-[#F8FAFC] p-4 flex flex-col overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-slate-200">
              <span className="text-xs font-extrabold text-slate-800">فصول الجولة وأزرار كل شاشة</span>
              {script && (
                <span className="font-mono text-xs font-bold tabular-nums text-sky-700">
                  {String(sceneIndex + 1).padStart(2, '0')} / {String(script.scenes.length).padStart(2, '0')}
                </span>
              )}
            </div>

            <div className="mt-3 space-y-2.5 flex-1 overflow-y-auto">
              {(script?.scenes || []).map((sc, idx) => {
                const active = idx === sceneIndex;
                return (
                  <div
                    key={sc.id}
                    className={`rounded-2xl border transition ${
                      active
                        ? 'border-sky-500 bg-white shadow-sm ring-1 ring-sky-200'
                        : 'border-slate-200 bg-white/80 hover:border-slate-300'
                    }`}
                  >
                    <button
                      type="button"
                      disabled={exporting}
                      onClick={() => {
                        pendingSeekSecRef.current = 0;
                        sceneElapsedRef.current = 0;
                        setSceneIndex(idx);
                        setIsPlaying(true);
                      }}
                      className="w-full text-right p-3 cursor-pointer"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-extrabold text-sky-700">
                          {idx + 1}. {sc.sidebarLabel || sc.badge}
                        </span>
                        <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                          {sc.durationHintSec}ث
                        </span>
                      </div>
                      <div className="mt-0.5 text-xs font-extrabold text-slate-900 leading-snug">
                        {sc.title}
                      </div>
                    </button>

                    {/* Detailed clickable button steps inside the active chapter */}
                    {active && sc.buttonSteps?.length > 0 && (
                      <div className="border-t border-slate-100 px-3 pb-3 pt-2.5 space-y-1.5">
                        <div className="flex items-center gap-1.5 text-[11px] font-bold text-slate-500 pb-0.5">
                          <MousePointerClick className="h-3.5 w-3.5 text-sky-600" />
                          <span>اضغط على أي زر للانتقال لشرحه مباشرة:</span>
                        </div>
                        {sc.buttonSteps.map((btnStep, bIdx) => {
                          const isCurrentBtn = bIdx === currentStepIdx;
                          return (
                            <button
                              key={btnStep.targetId}
                              type="button"
                              disabled={exporting}
                              onClick={() => jumpToButtonStep(idx, bIdx)}
                              className={`w-full text-right rounded-xl border p-2.5 transition cursor-pointer ${
                                isCurrentBtn
                                  ? 'border-emerald-500 bg-emerald-50/70'
                                  : 'border-slate-100 bg-slate-50 hover:bg-slate-100'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span
                                  className={`text-[11.5px] font-extrabold ${
                                    isCurrentBtn ? 'text-emerald-900' : 'text-slate-800'
                                  }`}
                                >
                                  {bIdx + 1}. {btnStep.buttonLabel}
                                </span>
                                {isCurrentBtn && (
                                  <span className="text-[10px] font-bold text-emerald-700 shrink-0">
                                    يشرح الآن
                                  </span>
                                )}
                              </div>
                              <p className="mt-1 text-[11px] text-slate-600 leading-relaxed">
                                {btnStep.explanation}
                              </p>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
};
