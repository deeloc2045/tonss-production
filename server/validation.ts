export type ValidationResult<T> =
  | { success: true; data: T }
  | { success: false; error: string };

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function rejectUnknownKeys(
  obj: Record<string, unknown>,
  allowedKeys: readonly string[]
): string | null {
  for (const key of Object.keys(obj)) {
    if (!allowedKeys.includes(key)) {
      return `Champ non autorisé: ${key}`;
    }
  }
  return null;
}

export interface AdminLoginInput {
  email: string;
  password: string;
  website_url?: string;
  totpCode?: string;
}

export function validateAdminLoginPayload(
  body: unknown
): ValidationResult<AdminLoginInput> {
  if (!isPlainObject(body)) {
    return { success: false, error: 'Payload JSON invalide.' };
  }

  const unknownKeyError = rejectUnknownKeys(body, [
    'email',
    'password',
    'website_url',
    'totpCode',
  ]);
  if (unknownKeyError) {
    return { success: false, error: unknownKeyError };
  }

  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  const website_url =
    typeof body.website_url === 'string' ? body.website_url.trim() : '';
  const totpCode =
    typeof body.totpCode === 'string' ? body.totpCode.trim() : undefined;

  if (!email || email.length > 254 || !EMAIL_REGEX.test(email)) {
    return { success: false, error: 'Adresse email invalide.' };
  }

  if (!password || password.length < 6 || password.length > 256) {
    return { success: false, error: 'Mot de passe invalide.' };
  }

  if (totpCode !== undefined && totpCode !== '' && !/^\d{6}$/.test(totpCode)) {
    return { success: false, error: 'Code 2FA invalide (6 chiffres attendus).' };
  }

  return {
    success: true,
    data: {
      email,
      password,
      website_url,
      totpCode: totpCode || undefined,
    },
  };
}

export interface InviteClientInput {
  email: string;
}

export function validateInviteClientPayload(
  body: unknown
): ValidationResult<InviteClientInput> {
  if (!isPlainObject(body)) {
    return { success: false, error: 'Payload JSON invalide.' };
  }

  const unknownKeyError = rejectUnknownKeys(body, ['email']);
  if (unknownKeyError) {
    return { success: false, error: unknownKeyError };
  }

  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (!email || email.length > 254 || !EMAIL_REGEX.test(email)) {
    return { success: false, error: 'Adresse email invalide.' };
  }

  return { success: true, data: { email } };
}

export function validateUuidParam(id: unknown): ValidationResult<string> {
  if (typeof id !== 'string' || !UUID_REGEX.test(id.trim())) {
    return { success: false, error: 'Identifiant utilisateur invalide.' };
  }
  return { success: true, data: id.trim() };
}

export interface SendEmailInput {
  name: string;
  email: string;
  phone?: string;
  service?: string;
  budget?: string;
  message: string;
}

export function validateSendEmailPayload(
  body: unknown
): ValidationResult<SendEmailInput> {
  if (!isPlainObject(body)) {
    return { success: false, error: 'Payload JSON invalide.' };
  }

  const unknownKeyError = rejectUnknownKeys(body, [
    'name',
    'email',
    'phone',
    'service',
    'budget',
    'message',
  ]);
  if (unknownKeyError) {
    return { success: false, error: unknownKeyError };
  }

  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const phone = typeof body.phone === 'string' ? body.phone.trim() : '';
  const service = typeof body.service === 'string' ? body.service.trim() : '';
  const budget = typeof body.budget === 'string' ? body.budget.trim() : '';
  const message = typeof body.message === 'string' ? body.message.trim() : '';

  if (!name || name.length > 120) {
    return { success: false, error: 'Nom invalide (1 à 120 caractères).' };
  }
  if (!email || email.length > 254 || !EMAIL_REGEX.test(email)) {
    return { success: false, error: 'Adresse email invalide.' };
  }
  if (phone.length > 40) {
    return { success: false, error: 'Numéro de téléphone trop long.' };
  }
  if (service.length > 120) {
    return { success: false, error: 'Service invalide.' };
  }
  if (budget.length > 80) {
    return { success: false, error: 'Budget invalide.' };
  }
  if (!message || message.length > 5000) {
    return { success: false, error: 'Message invalide (1 à 5000 caractères).' };
  }

  return {
    success: true,
    data: { name, email, phone, service, budget, message },
  };
}

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
