import type { Request } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';

const DEFAULT_SECRET_PATH = '/gestion-waaxtu-x9k2p7m4';
const MAX_FAILED_ATTEMPTS = 3;
const LOCKOUT_DURATION_MS = 15 * 60 * 1000; // 15 minutes
const HONEYPOT_BAN_DURATION_MS = 24 * 60 * 60 * 1000; // 24 hours

interface AttemptRecord {
  count: number;
  blockedUntil: number | null;
  lastAttemptAt: number;
}

const attemptStore = new Map<string, AttemptRecord>();
const honeypotBanStore = new Map<string, number>();

const BLOCKED_PROBE_PREFIXES = [
  '/admin',
  '/wp-admin',
  '/dashboard',
  '/login-admin',
  '/administrator',
  '/phpmyadmin',
  '/.env',
  '/.git',
];

export function getAdminSecretPath(): string {
  const raw = (
    process.env.ADMIN_SECRET_PATH ||
    process.env.VITE_ADMIN_SECRET_PATH ||
    DEFAULT_SECRET_PATH
  ).trim();
  const normalized = raw.startsWith('/') ? raw : `/${raw}`;
  const clean = normalized.replace(/\/+$/, '');
  if (!clean || clean === '/admin' || clean.startsWith('/admin/')) {
    return DEFAULT_SECRET_PATH;
  }
  return clean;
}

export function isBlockedAdminProbePath(pathname: string): boolean {
  const lower = pathname.toLowerCase().replace(/\/+$/, '') || '/';
  // Bloquer tous les dotfiles (.env, .env.local, .git, .DS_Store, etc.) sauf .well-known
  if (
    lower.split('/').some((seg) => seg.startsWith('.') && seg !== '.well-known')
  ) {
    return true;
  }
  return BLOCKED_PROBE_PREFIXES.some(
    (prefix) => lower === prefix || lower.startsWith(`${prefix}/`)
  );
}

export function getClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  if (Array.isArray(forwarded) && forwarded.length > 0) {
    return forwarded[0].split(',')[0].trim();
  }
  return req.socket?.remoteAddress || req.ip || 'unknown';
}

export async function logSecurityAudit(
  supabaseAdmin: SupabaseClient | null,
  params: {
    ipAddress: string;
    userEmail?: string;
    userId?: string;
    eventType: string;
    details: string;
    userAgent?: string;
  }
): Promise<void> {
  if (!supabaseAdmin) return;
  try {
    await supabaseAdmin.from('audit_logs').insert({
      ip_address: params.ipAddress,
      user_email: params.userEmail || null,
      user_id: params.userId || null,
      event_type: params.eventType,
      details: params.details,
      user_agent: params.userAgent || '',
    });
  } catch (err) {
    console.error('Audit log insert failed:', err);
  }
}

export function checkAdminLoginBlock(
  ip: string,
  email?: string
): { blocked: boolean; retryAfterSeconds?: number; reason?: string } {
  const now = Date.now();

  const bannedUntil = honeypotBanStore.get(ip);
  if (bannedUntil && bannedUntil > now) {
    return {
      blocked: true,
      retryAfterSeconds: Math.ceil((bannedUntil - now) / 1000),
      reason: 'Session bloquée pour activité suspecte.',
    };
  }
  if (bannedUntil && bannedUntil <= now) {
    honeypotBanStore.delete(ip);
  }

  const keys = email ? [ip, `${ip}:${email}`] : [ip];
  for (const key of keys) {
    const rec = attemptStore.get(key);
    if (rec?.blockedUntil && rec.blockedUntil > now) {
      return {
        blocked: true,
        retryAfterSeconds: Math.ceil((rec.blockedUntil - now) / 1000),
        reason: 'Trop de tentatives échouées. Réessayez dans 15 minutes.',
      };
    }
    if (rec?.blockedUntil && rec.blockedUntil <= now) {
      attemptStore.delete(key);
    }
  }

  return { blocked: false };
}

export async function recordAdminLoginFailure(
  ip: string,
  email: string,
  userAgent: string,
  supabaseAdmin: SupabaseClient | null
): Promise<{ blockedNow: boolean; remainingAttempts: number; retryAfterSeconds?: number }> {
  const now = Date.now();
  const key = ip;
  const existing = attemptStore.get(key);
  const count = (existing && (!existing.blockedUntil || existing.blockedUntil <= now) ? existing.count : 0) + 1;

  if (count >= MAX_FAILED_ATTEMPTS) {
    const blockedUntil = now + LOCKOUT_DURATION_MS;
    attemptStore.set(key, { count, blockedUntil, lastAttemptAt: now });
    await logSecurityAudit(supabaseAdmin, {
      ipAddress: ip,
      userEmail: email,
      eventType: 'admin_login_blocked',
      details: `Blocage 15 minutes après ${count} échecs de connexion admin.`,
      userAgent,
    });
    return {
      blockedNow: true,
      remainingAttempts: 0,
      retryAfterSeconds: Math.ceil(LOCKOUT_DURATION_MS / 1000),
    };
  }

  attemptStore.set(key, { count, blockedUntil: null, lastAttemptAt: now });
  await logSecurityAudit(supabaseAdmin, {
    ipAddress: ip,
    userEmail: email,
    eventType: 'admin_login_failed',
    details: `Échec de connexion admin (${count}/${MAX_FAILED_ATTEMPTS}).`,
    userAgent,
  });

  return {
    blockedNow: false,
    remainingAttempts: MAX_FAILED_ATTEMPTS - count,
  };
}

export async function recordHoneypotTrigger(
  ip: string,
  email: string,
  userAgent: string,
  supabaseAdmin: SupabaseClient | null
): Promise<void> {
  honeypotBanStore.set(ip, Date.now() + HONEYPOT_BAN_DURATION_MS);
  await logSecurityAudit(supabaseAdmin, {
    ipAddress: ip,
    userEmail: email || undefined,
    eventType: 'honeypot_triggered',
    details: 'Champ piège website_url rempli par un bot. IP bannie.',
    userAgent,
  });
}

export function resetAdminLoginFailures(ip: string, email?: string): void {
  attemptStore.delete(ip);
  if (email) {
    attemptStore.delete(`${ip}:${email}`);
  }
}
