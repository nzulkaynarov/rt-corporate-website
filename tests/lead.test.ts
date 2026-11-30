import { describe, expect, it } from 'vitest';
import { buildPayload, normalizePhone, outcomeFromResponse, successView, validateLead, type LeadInput } from '../src/utils/lead';
import { readVisit, recordVisit, visitFrom, VISIT_KEY } from '../src/utils/visit';

const filled: LeadInput = { name: 'Алишер', company: 'Завод', email: 'a.karimov@example.uz', phone: '+998 90 118-90-00', text: 'Нужны датчики', replyTo: 'email', consent: true, role: '', website: '' };

// Same table as the CRM (apps/crm/backend/tests/unit/domain/test_lead_sources.py): both sides must agree.
describe('normalizePhone', () => {
  it.each([
    ['+998 90 123-45-67', '+998901234567'],
    ['998901234567', '+998901234567'],
    ['00998901234567', '+998901234567'],
    ['0049 30 1234 5678', '+493012345678'],
    ['90 123 45 67', '+998901234567'],
    ['(90) 123-45-67', '+998901234567'],
    ['+998-(90)-123-45-67', '+998901234567'],
    ['+7 (999) 123-45-67', '+79991234567'],
    ['+380 44 123 45 67', '+380441234567'],
    ['+1 650 555 0100', '+16505550100'],
  ])('accepts %s', (raw, expected) => {
    expect(normalizePhone(raw)).toBe(expected);
  });
  it.each([
    '+998 90 118 90 0', // 11 digits: one missing
    '+998 90 123 45 678', // 13 digits: one extra
    '998 90 123 45',
    '8 90 123 45 67', // local trunk prefix 8
    '0 90 123 45 67',
    '12345',
    '+0998901234567',
    '00 90 123 45 67', // «00» + 9 digits: not an international number (was turned into +901234567)
    '00 12 345 678',
    '+٩٩٨ ٩٠ ١٢٣ ٤٥ ٦٧', // Arabic-Indic digits
    '+۹۹۸۹۰۱۲۳۴۵۶۷', // Extended Arabic-Indic (Persian) digits
    '+९९८९०१२३४५६७', // Devanagari digits
    '+998 90 123-45-67 доб. 12',
    'abc',
  ])('rejects %s', (raw) => {
    expect(normalizePhone(raw)).toBeNull();
    expect(validateLead({ ...filled, phone: raw }).phone).toBe('phone');
  });
});

describe('validateLead', () => {
  it('passes a complete form', () => {
    expect(validateLead(filled)).toEqual({});
  });
  it('requires name, e-mail, text and consent', () => {
    expect(validateLead({ ...filled, name: ' ', email: ' ', text: '', consent: false })).toEqual({
      name: 'required',
      email: 'emailRequired',
      text: 'required',
      consent: 'consent',
    });
  });
  it('does not send without an e-mail, even with a phone', () => {
    expect(validateLead({ ...filled, email: '' })).toEqual({ email: 'emailRequired' });
  });
  it('checks the e-mail format', () => {
    expect(validateLead({ ...filled, email: 'name@' })).toEqual({ email: 'email' });
    expect(validateLead({ ...filled, email: 'name@company' })).toEqual({ email: 'email' });
  });
  it('the phone is optional, but checked when filled in', () => {
    expect(validateLead({ ...filled, phone: '' })).toEqual({});
    expect(validateLead({ ...filled, phone: '   ' })).toEqual({});
    expect(validateLead({ ...filled, phone: '12-34' })).toEqual({ phone: 'phone' });
  });
  it('does not require the company', () => {
    expect(validateLead({ ...filled, company: '' })).toEqual({});
  });
});

describe('buildPayload', () => {
  it('matches the CRM contract (crm.yaml: leads/web)', () => {
    expect(buildPayload(filled, 'ru', 'tok')).toEqual({
      name: 'Алишер',
      company: 'Завод',
      email: 'a.karimov@example.uz',
      phone: '+998901189000',
      text: 'Нужны датчики',
      language: 'ru',
      form_token: 'tok',
      consent: true,
      website: '',
      reply_to: 'email',
      form: 'site',
    });
  });
  it('always sends the e-mail and the reply channel', () => {
    const p = buildPayload({ ...filled, email: '  a@b.uz ', replyTo: 'telegram' }, 'uz', 't');
    expect(p.email).toBe('a@b.uz');
    expect(p.reply_to).toBe('telegram');
  });
  it('sends the phone only when it is filled in and recognised', () => {
    expect(buildPayload({ ...filled, phone: '' }, 'ru', 't')).not.toHaveProperty('phone');
    expect(buildPayload({ ...filled, phone: '12-34' }, 'ru', 't')).not.toHaveProperty('phone');
    expect(buildPayload({ ...filled, phone: '90 123 45 67' }, 'ru', 't').phone).toBe('+998901234567');
  });
  it('adds the role and where the visit came from (CRM source fields)', () => {
    const visit = { landing: '/news/partner-grabba/', referrer: 'https://www.google.com', utm: { utm_source: 'telegram' }, lang: 'uz' };
    expect(buildPayload({ ...filled, role: 'partner' }, 'ru', 't', visit, '/contacts/')).toMatchObject({
      form: 'site-partner',
      page: '/news/partner-grabba/',
      referrer: 'https://www.google.com',
      utm: { utm_source: 'telegram' },
      landing_language: 'uz',
    });
  });
  it('without a recorded visit sends the current page and no empty source fields', () => {
    const p = buildPayload(filled, 'ru', 't', null, '/contacts/');
    expect(p.page).toBe('/contacts/');
    expect(p).not.toHaveProperty('referrer');
    expect(p).not.toHaveProperty('utm');
  });
  it('omits empty optional fields and passes the honeypot through', () => {
    const p = buildPayload({ ...filled, company: '', phone: '', website: 'spam' }, 'en', 't');
    expect(p).not.toHaveProperty('company');
    expect(p).not.toHaveProperty('phone');
    expect(p.website).toBe('spam');
  });
  it('trims text to the CRM limit', () => {
    expect(buildPayload({ ...filled, text: 'x'.repeat(5000) }, 'ru', 't').text).toHaveLength(4000);
  });
});

describe('outcomeFromResponse', () => {
  it('maps CRM answers to UI messages', () => {
    expect(outcomeFromResponse(202, { lead_id: 1 })).toEqual({ outcome: 'success' });
    expect(outcomeFromResponse(429, null)).toEqual({ outcome: 'rate' });
    expect(outcomeFromResponse(422, { details: { reason: 'form_too_fast' } })).toEqual({ outcome: 'tooFast' });
    expect(outcomeFromResponse(422, { details: { reason: 'form_token_expired' } })).toEqual({ outcome: 'expired' });
    expect(outcomeFromResponse(422, { details: {} })).toEqual({ outcome: 'invalid' });
    expect(outcomeFromResponse(500, null)).toEqual({ outcome: 'network' });
  });
  it('keeps the request number the CRM returns', () => {
    expect(outcomeFromResponse(202, { lead_id: 42, request_number: 'L-0042' })).toEqual({ outcome: 'success', requestNumber: 'L-0042' });
    expect(outcomeFromResponse(202, { lead_id: null })).toEqual({ outcome: 'success' });
  });
  it('shows a refused input at its field, not as a general failure', () => {
    expect(outcomeFromResponse(422, { details: { reason: 'invalid_phone', field: 'phone' } })).toEqual({ outcome: 'field', field: 'phone', error: 'phone' });
    expect(outcomeFromResponse(422, { details: { reason: 'invalid_email' } })).toEqual({ outcome: 'field', field: 'email', error: 'email' });
    expect(outcomeFromResponse(422, { details: { reason: 'email_required' } })).toEqual({ outcome: 'field', field: 'email', error: 'emailRequired' });
    // The CRM before its update still says «phone or e-mail required»: shown at the e-mail field.
    expect(outcomeFromResponse(422, { details: { reason: 'contact_required' } })).toEqual({ outcome: 'field', field: 'email', error: 'emailRequired' });
    expect(outcomeFromResponse(422, { details: { field: 'email' } })).toEqual({ outcome: 'field', field: 'email', error: 'email' });
    expect(outcomeFromResponse(422, { details: { reason: 'consent_required' } })).toEqual({ outcome: 'field', field: 'consent', error: 'consent' });
    expect(outcomeFromResponse(422, { details: { field: 'name' } })).toEqual({ outcome: 'field', field: 'name', error: 'required' });
  });
});

describe('reply channel (screen after sending)', () => {
  const link = 'https://t.me/railtech_bot?start=lead_abc123';
  it('keeps the one-time Telegram link the CRM returns', () => {
    expect(outcomeFromResponse(202, { lead_id: 42, request_number: 'L-0042', telegram_url: link })).toEqual({ outcome: 'success', requestNumber: 'L-0042', telegramUrl: link });
  });
  it('survives a missing, empty or foreign link', () => {
    for (const telegram_url of [null, undefined, '', 'javascript:alert(1)', 'http://t.me/x', 'https://evil.example/t.me/x', 42]) {
      expect(outcomeFromResponse(202, { lead_id: 1, telegram_url })).toEqual({ outcome: 'success' });
    }
  });
  it('«На почту»: the e-mail text, no button', () => {
    expect(successView('email', link)).toEqual({ text: 'form.success.textEmail' });
  });
  it('«В Telegram» with the link: the Telegram text and the button to that link', () => {
    expect(successView('telegram', link)).toEqual({ text: 'form.success.textTelegram', telegramUrl: link });
  });
  it('«В Telegram» without the link: the e-mail screen, no error', () => {
    expect(successView('telegram', undefined)).toEqual({ text: 'form.success.textEmail' });
  });
});

describe('visit source (src/utils/visit.ts)', () => {
  it('keeps the first page, an external referrer as origin only and only utm_* marks', () => {
    const v = visitFrom('https://railtech.uz/en/services/supply/?utm_source=tg&utm_campaign=nov&gclid=x&role=partner', 'https://www.google.com/search?q=secret', 'en');
    expect(v).toEqual({ landing: '/en/services/supply/', referrer: 'https://www.google.com', utm: { utm_source: 'tg', utm_campaign: 'nov' }, lang: 'en' });
  });
  it('ignores the site itself as a referrer', () => {
    expect(visitFrom('https://railtech.uz/contacts/', 'https://railtech.uz/', 'ru').referrer).toBe('');
  });
  it('records once per tab and reads back safely', () => {
    const m = new Map<string, string>();
    const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
    recordVisit(store, visitFrom('https://railtech.uz/news/', '', 'ru'));
    recordVisit(store, visitFrom('https://railtech.uz/contacts/', '', 'ru'));
    expect(readVisit(store)?.landing).toBe('/news/');
    m.set(VISIT_KEY, '{broken');
    expect(readVisit(store)).toBeNull();
    expect(readVisit(undefined)).toBeNull();
  });
});
