/**
 * Lead form logic (pure, unit-tested in tests/lead.test.ts). The form sends leads to the RailTech CRM:
 *   GET  {endpoint}/token → { token, expires_at, min_fill_seconds }
 *   POST {endpoint}       → 202 { lead_id, request_number, telegram_url? }  |  422 { error: 'validation_failed', details: { reason } }  |  429
 * Contract: RailTech_Platform packages/contracts/openapi/crm.yaml (docs/ARCHITECTURE.md §5).
 */
import type { Lang } from '../i18n';
import type { Visit } from './visit';

export interface LeadInput {
  name: string;
  company: string;
  /** Required: every lead has a written reply channel. */
  email: string;
  /** Optional; sent only when filled in and valid. */
  phone: string;
  text: string;
  /** Where the visitor wants the reply: e-mail (default) or Telegram (the CRM returns a one-time bot link). */
  replyTo: ReplyChannel;
  consent: boolean;
  /** Who writes: a customer (supply, engineering) or a manufacturer/partner; '' = not chosen. */
  role: LeadRole;
  /** Honeypot: hidden field that people never fill. */
  website: string;
}

export type LeadRole = '' | 'customer' | 'partner';
export type ReplyChannel = 'email' | 'telegram';

export interface LeadPayload {
  name: string;
  company?: string;
  phone?: string;
  email: string;
  text: string;
  language: Lang;
  form_token: string;
  consent: true;
  website: string;
  reply_to: ReplyChannel;
  /** Source facts the CRM keeps with the lead (optional in the contract). */
  form?: string;
  page?: string;
  referrer?: string;
  utm?: Record<string, string>;
  landing_language?: string;
}

export type FieldError = 'required' | 'emailRequired' | 'phone' | 'email' | 'consent';
export type FieldName = 'name' | 'email' | 'phone' | 'text' | 'consent';
export type FieldErrors = Partial<Record<FieldName, FieldError>>;
/** Order of the fields in the form: the first one with an error gets the focus. */
export const FIELD_ORDER: readonly FieldName[] = ['name', 'email', 'phone', 'text', 'consent'];

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
/** What may stand in a phone number: digits, a leading +, spaces, dashes, dots and brackets. */
const PHONE_CHARS = /^\+?[\d\s().-]+$/;
const UZ_CODE = '998';
const UZ_LOCAL_DIGITS = 9;

/**
 * Normalises a phone number to E.164 (`+998901234567`) or returns null. Same rules as the CRM
 * (`normalize_phone_e164`): Uzbekistan = `+998` and exactly 9 digits (a bare 9-digit local number gets `+998`,
 * the local «8 90 …» form is rejected), other countries need a code and 8–15 digits. A leading «00» counts as the
 * international prefix only with 10+ digits after it. Only ASCII digits: `\d` without the `u` flag is [0-9], so Arabic-Indic
 * and other digits are refused.
 */
export function normalizePhone(raw: string): string | null {
  const value = raw.trim();
  if (!PHONE_CHARS.test(value)) return null;
  let digits = value.replace(/\D/g, '');
  if (!value.startsWith('+')) {
    // «00» is the international prefix only when a full number follows (10+ digits): «00 90 123 45 67» is not
    // «+90 123…», it is a mistyped local number — rejected, as in the CRM.
    if (digits.startsWith('00')) {
      if (digits.length - 2 < 10) return null;
      digits = digits.slice(2);
    } else if (digits.length === UZ_LOCAL_DIGITS) digits = UZ_CODE + digits;
    else if (digits.startsWith('8') && digits.length === UZ_LOCAL_DIGITS + 1) return null;
  }
  if (digits.startsWith(UZ_CODE) && digits.length !== UZ_CODE.length + UZ_LOCAL_DIGITS) return null;
  return /^[1-9]\d{7,14}$/.test(digits) ? `+${digits}` : null;
}

export function validateLead(input: LeadInput): FieldErrors {
  const errors: FieldErrors = {};
  if (!input.name.trim()) errors.name = 'required';
  const email = input.email.trim();
  if (!email) errors.email = 'emailRequired';
  else if (!EMAIL.test(email)) errors.email = 'email';
  if (input.phone.trim() && !normalizePhone(input.phone)) errors.phone = 'phone';
  if (!input.text.trim()) errors.text = 'required';
  if (!input.consent) errors.consent = 'consent';
  return errors;
}

/**
 * The request body. `visit` (src/utils/visit.ts) adds where the visit came from: first page, external referrer, utm
 * marks; `currentPage` is used when the visit was not recorded. `form` names the form and the role chosen in it.
 */
export function buildPayload(input: LeadInput, lang: Lang, formToken: string, visit: Visit | null = null, currentPage = ''): LeadPayload {
  const phone = input.phone.trim() ? normalizePhone(input.phone) : null;
  const page = (visit?.landing || currentPage).slice(0, 1024);
  const utm = visit && Object.keys(visit.utm).length ? visit.utm : undefined;
  return {
    name: input.name.trim().slice(0, 255),
    ...(input.company.trim() ? { company: input.company.trim().slice(0, 255) } : {}),
    email: input.email.trim().slice(0, 255),
    ...(phone ? { phone } : {}),
    text: input.text.trim().slice(0, 4000),
    language: lang,
    form_token: formToken,
    consent: true,
    website: input.website,
    reply_to: input.replyTo === 'telegram' ? 'telegram' : 'email',
    form: input.role ? `site-${input.role}` : 'site',
    ...(page ? { page } : {}),
    ...(visit?.referrer ? { referrer: visit.referrer.slice(0, 1024) } : {}),
    ...(utm ? { utm } : {}),
    ...(visit?.lang ? { landing_language: visit.lang.slice(0, 8) } : {}),
  };
}

/** Outcome of the POST, mapped to a UI message key in src/data/cms/ui/form.json. */
export type SubmitOutcome = 'success' | 'tooFast' | 'expired' | 'rate' | 'invalid' | 'network' | 'field';

export interface SubmitResult {
  outcome: SubmitOutcome;
  /** `field`: the CRM refused one input — show the message at it, not a general failure. */
  field?: FieldName;
  error?: FieldError;
  /** `success`: the number the CRM gave the request (e.g. L-0042). */
  requestNumber?: string;
  /**
   * `success`: one-time link that binds a bot chat to this lead (only when the visitor chose Telegram and the CRM
   * gave one). Only the CRM issues it; it is kept in memory only — never logged, stored or put into the page address.
   */
  telegramUrl?: string;
}

/** Only an https link to Telegram is accepted as the bot link; anything else is dropped (the e-mail screen is shown). */
const TELEGRAM_LINK = /^https:\/\/t\.me\/[^\s"'<>]+$/;

/** CRM `details.reason` → the field and the message shown at it. */
const REASON_FIELD: Record<string, { field: FieldName; error: FieldError }> = {
  invalid_phone: { field: 'phone', error: 'phone' },
  invalid_email: { field: 'email', error: 'email' },
  email_required: { field: 'email', error: 'emailRequired' },
  // Before the CRM update: «phone or e-mail» was required; e-mail is the required field now.
  contact_required: { field: 'email', error: 'emailRequired' },
  consent_required: { field: 'consent', error: 'consent' },
};
/** Schema errors (`details.field`) for fields the form has. */
const SCHEMA_FIELD: Record<string, { field: FieldName; error: FieldError }> = {
  name: { field: 'name', error: 'required' },
  text: { field: 'text', error: 'required' },
  phone: { field: 'phone', error: 'phone' },
  email: { field: 'email', error: 'email' },
  consent: { field: 'consent', error: 'consent' },
};

export function outcomeFromResponse(status: number, body: unknown): SubmitResult {
  const data = body as { request_number?: unknown; telegram_url?: unknown; details?: { reason?: string; field?: string } } | null;
  if (status === 202 || status === 200 || status === 201) {
    const number = data?.request_number;
    const link = data?.telegram_url;
    return {
      outcome: 'success',
      ...(typeof number === 'string' && number ? { requestNumber: number.slice(0, 32) } : {}),
      ...(typeof link === 'string' && link.length <= 512 && TELEGRAM_LINK.test(link) ? { telegramUrl: link } : {}),
    };
  }
  if (status === 429) return { outcome: 'rate' };
  if (status === 422) {
    const reason = data?.details?.reason;
    if (reason === 'form_too_fast') return { outcome: 'tooFast' };
    if (reason === 'form_token_expired' || reason === 'form_token_invalid') return { outcome: 'expired' };
    const hit = (reason && REASON_FIELD[reason]) || (data?.details?.field && SCHEMA_FIELD[data.details.field]);
    if (hit) return { outcome: 'field', ...hit };
    return { outcome: 'invalid' };
  }
  return { outcome: 'network' };
}

/**
 * What the screen after sending says: the e-mail text, or — when Telegram was chosen and the CRM gave the bot link —
 * the Telegram text with «Открыть Telegram». Without the link (spam filter, known contact, older CRM) it is the e-mail text.
 */
export function successView(replyTo: ReplyChannel, telegramUrl?: string): { text: 'form.success.textEmail' | 'form.success.textTelegram'; telegramUrl?: string } {
  return replyTo === 'telegram' && telegramUrl ? { text: 'form.success.textTelegram', telegramUrl } : { text: 'form.success.textEmail' };
}
