const DEFAULT_SECRET_PATH = '/gestion-waaxtu-x9k2p7m4';

export function getAdminSecretPath(): string {
  const raw = (import.meta.env.VITE_ADMIN_SECRET_PATH || DEFAULT_SECRET_PATH).trim();
  const normalized = raw.startsWith('/') ? raw : `/${raw}`;
  const clean = normalized.replace(/\/+$/, '');
  if (!clean || clean === '/admin' || clean.startsWith('/admin/')) {
    return DEFAULT_SECRET_PATH;
  }
  return clean;
}

const BLOCKED_PROBE_PREFIXES = [
  '/admin',
  '/wp-admin',
  '/dashboard',
  '/login-admin',
  '/administrator',
  '/phpmyadmin',
];

export function normalizePathname(pathname: string): string {
  const clean = pathname.toLowerCase().replace(/\/+$/, '');
  return clean || '/';
}

export function isSecretAdminPath(pathname: string): boolean {
  return normalizePathname(pathname) === getAdminSecretPath().toLowerCase();
}

export function isBlockedProbePath(pathname: string): boolean {
  const clean = normalizePathname(pathname);
  return BLOCKED_PROBE_PREFIXES.some(
    (prefix) => clean === prefix || clean.startsWith(`${prefix}/`)
  );
}
