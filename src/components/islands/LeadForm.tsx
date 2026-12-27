/**
 * Lead form → RailTech CRM (docs/ARCHITECTURE.md §5). The only island of the site (Preact).
 * Logic lives in src/utils/lead.ts (unit-tested); this file is the UI.
 * Without JavaScript the form is not interactive, so the alternatives (Telegram, phone, e-mail) are always rendered.
 */
import type { TargetedEvent } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { makeT, type Lang } from '../../i18n';
import formUi from '../../data/cms/ui/form.json';
import { FIELD_ORDER, buildPayload, outcomeFromResponse, successView, validateLead, type FieldErrors, type FieldName, type LeadInput, type LeadRole, type ReplyChannel, type SubmitOutcome } from '../../utils/lead';
import { readVisit } from '../../utils/visit';

const t = makeT([formUi]);

interface Props {
  lang: Lang;
  endpoint: string;
  privacyHref: string;
  newClientUrl: string;
  telegramUrl?: string;
  phone?: string;
  phoneHref?: string;
  email?: string;
  /** id prefix — two forms on one page must not share ids */
  idPrefix?: string;
}

type Status = 'idle' | 'sending' | Exclude<SubmitOutcome, 'field'>;

const EMPTY: LeadInput = { name: '', company: '', email: '', phone: '', text: '', replyTo: 'email', consent: false, role: '', website: '' };

/** ?role=customer|partner in the link (service pages pass it) preselects the role. */
function roleFromUrl(): LeadRole {
  try {
    const r = new URLSearchParams(window.location.search).get('role');
    return r === 'customer' || r === 'partner' ? r : '';
  } catch {
    return '';
  }
}

function sessionStore(): Storage | undefined {
  try {
    return window.sessionStorage;
  } catch {
    return undefined;
  }
}

export default function LeadForm(props: Props) {
  const { lang, endpoint, privacyHref, newClientUrl, telegramUrl, phone, phoneHref, email, idPrefix = 'lead' } = props;
  const tr = (key: string) => t(lang, key);
  const [values, setValues] = useState<LeadInput>(EMPTY);
  const [errors, setErrors] = useState<FieldErrors>({});
  /** Fields the visitor has filled in and left without an error: marked as accepted. */
  const [ok, setOk] = useState<Partial<Record<FieldName, boolean>>>({});
  const [status, setStatus] = useState<Status>('idle');
  const [requestNumber, setRequestNumber] = useState('');
  /** What the screen after sending shows: the address the reply goes to and, for Telegram, the one-time bot link. */
  const [sent, setSent] = useState<{ email: string; replyTo: ReplyChannel; telegramUrl?: string } | null>(null);
  const token = useRef<{ token: string; minFill: number; at: number } | null>(null);

  async function loadToken() {
    try {
      const res = await fetch(`${endpoint.replace(/\/$/, '')}/token`, { headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error(String(res.status));
      const data = await res.json();
      token.current = { token: data.token, minFill: Number(data.min_fill_seconds || 0), at: Date.now() };
    } catch {
      token.current = null;
    }
  }

  useEffect(() => {
    loadToken();
    const role = roleFromUrl();
    if (role) setValues((v) => ({ ...v, role }));
  }, []);

  const id = (name: string) => `${idPrefix}-${name}`;
  const setRole = (role: LeadRole) => () => setValues((v) => ({ ...v, role }));
  const setReplyTo = (replyTo: ReplyChannel) => () => setValues((v) => ({ ...v, replyTo }));
  const set = (name: keyof LeadInput) => (e: TargetedEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const value = name === 'consent' ? (e.currentTarget as HTMLInputElement).checked : e.currentTarget.value;
    setValues((v) => ({ ...v, [name]: value }));
    if (errors[name as FieldName]) setErrors((er) => ({ ...er, [name]: undefined }));
    if (ok[name as FieldName]) setOk((o) => ({ ...o, [name]: false }));
  };
  /** Leaving a filled-in field checks it at once; an empty field waits for «Отправить». */
  const blur = (name: 'name' | 'email' | 'phone' | 'text') => () => {
    if (!values[name].trim()) return;
    const problem = validateLead(values)[name];
    if (problem) setErrors((er) => ({ ...er, [name]: problem }));
    setOk((o) => ({ ...o, [name]: !problem }));
  };

  async function onSubmit(e: SubmitEvent) {
    e.preventDefault();
    const found = validateLead(values);
    setErrors(found);
    if (Object.keys(found).length) {
      const first = FIELD_ORDER.find((k) => found[k]);
      if (first) document.getElementById(id(first))?.focus();
      return;
    }
    setStatus('sending');
    if (!token.current) await loadToken();
    if (!token.current) {
      setStatus('network');
      return;
    }
    const wait = token.current.minFill * 1000 - (Date.now() - token.current.at);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(buildPayload(values, lang, token.current.token, readVisit(sessionStore()), window.location.pathname)),
      });
      const body = await res.json().catch(() => null);
      const result = outcomeFromResponse(res.status, body);
      const { outcome } = result;
      if (outcome === 'field' && result.field && result.error) {
        // The CRM refused one input: say so at the field instead of a general «could not send».
        setStatus('idle');
        setErrors({ [result.field]: result.error });
        document.getElementById(id(result.field))?.focus();
        await loadToken();
        return;
      }
      setStatus(outcome === 'field' ? 'invalid' : outcome);
      if (outcome === 'success') {
        setRequestNumber(result.requestNumber || '');
        setSent({ email: values.email.trim(), replyTo: values.replyTo, telegramUrl: result.telegramUrl });
        setValues({ ...EMPTY, role: values.role });
        setOk({});
      }
      if (outcome === 'expired' || outcome === 'tooFast') await loadToken();
    } catch {
      setStatus('network');
    }
  }

  const err = (name: FieldName) =>
    errors[name] ? (
      <span class="lf__err" id={id(`${name}-err`)}>
        {tr(`form.error.${errors[name]}`)}
      </span>
    ) : null;
  const described = (name: FieldName) => (errors[name] ? id(`${name}-err`) : undefined);

  if (status === 'success') {
    const view = successView(sent?.replyTo || 'email', sent?.telegramUrl);
    return (
      <div class="lf lf--done" role="status" aria-live="polite">
        <svg class="lf__check" width="44" height="44" viewBox="0 0 44 44" aria-hidden="true">
          <circle cx="22" cy="22" r="22" />
          <path d="M13 22.5l6 6 12-13" pathLength={1} />
        </svg>
        <p class="lf__done-title">{requestNumber ? t(lang, 'form.success.titleNumber', { number: requestNumber }) : tr('form.success.title')}</p>
        <p>{t(lang, view.text, { email: sent?.email || '' })}</p>
        {view.telegramUrl && (
          <a class="btn btn--primary lf__tg" href={view.telegramUrl} target="_blank" rel="noopener noreferrer">
            {tr('form.success.openTelegram')}
          </a>
        )}
      </div>
    );
  }

  const alternatives = (
    <ul class="lf__alt">
      {telegramUrl && (
        <li>
          <a href={telegramUrl} rel="noopener">{tr('form.alt.telegram')}</a>
        </li>
      )}
      {phone && (
        <li>
          <a href={phoneHref}>{phone}</a>
        </li>
      )}
      {email && (
        <li>
          <a href={`mailto:${email}`}>{email}</a>
        </li>
      )}
      <li>
        <a href={newClientUrl}>{tr('form.alt.newClient')}</a>
      </li>
    </ul>
  );

  return (
    <form class="lf" onSubmit={onSubmit} novalidate aria-label={tr('form.aria')}>
      <fieldset class="lf__role">
        <legend>{tr('form.role.legend')}</legend>
        <div class="lf__role-opts">
          {(['customer', 'partner'] as const).map((r) => (
            <label key={r} class="lf__opt" for={id(`role-${r}`)}>
              <input id={id(`role-${r}`)} type="radio" name="role" value={r} checked={values.role === r} onChange={setRole(r)} />
              <span>{tr(`form.role.${r}`)}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <div class="lf__two">
        <label for={id('name')}>
          {tr('form.name')}
          <input id={id('name')} name="name" type="text" autocomplete="name" placeholder={tr('form.namePh')} value={values.name} onBlur={blur('name')} data-ok={(ok.name && !errors.name) || undefined} onInput={set('name')} aria-invalid={!!errors.name} aria-describedby={described('name')} />
          {err('name')}
        </label>
        <label for={id('company')}>
          {tr('form.company')}
          <input id={id('company')} name="company" type="text" autocomplete="organization" placeholder={tr('form.companyPh')} value={values.company} onInput={set('company')} />
        </label>
      </div>
      <div class="lf__two">
        <label for={id('email')}>
          {tr('form.email')}
          <input id={id('email')} name="email" type="email" inputmode="email" autocomplete="email" spellcheck={false} placeholder={tr('form.emailPh')} value={values.email} onBlur={blur('email')} data-ok={(ok.email && !errors.email) || undefined} onInput={set('email')} aria-required="true" aria-invalid={!!errors.email} aria-describedby={described('email')} />
          {err('email')}
        </label>
        <label for={id('phone')}>
          {tr('form.phone')}
          <input id={id('phone')} name="phone" type="tel" autocomplete="tel" placeholder={tr('form.phonePh')} value={values.phone} onBlur={blur('phone')} data-ok={(ok.phone && !errors.phone) || undefined} onInput={set('phone')} aria-invalid={!!errors.phone} aria-describedby={described('phone')} />
          {err('phone')}
        </label>
      </div>
      <label for={id('text')}>
        {tr('form.text')}
        <textarea id={id('text')} name="text" rows={4} placeholder={tr('form.textPh')} value={values.text} onBlur={blur('text')} data-ok={(ok.text && !errors.text) || undefined} onInput={set('text')} aria-invalid={!!errors.text} aria-describedby={described('text')} />
        {err('text')}
      </label>
      <fieldset class="lf__role">
        <legend>{tr('form.replyTo.legend')}</legend>
        <div class="lf__role-opts">
          {(['email', 'telegram'] as const).map((r) => (
            <label key={r} class="lf__opt" for={id(`reply-${r}`)}>
              <input id={id(`reply-${r}`)} type="radio" name="replyTo" value={r} checked={values.replyTo === r} onChange={setReplyTo(r)} />
              <span>{tr(`form.replyTo.${r}`)}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <div class="lf__trap" aria-hidden="true">
        <label for={id('website')}>Website</label>
        <input id={id('website')} name="website" type="text" tabindex={-1} autocomplete="off" value={values.website} onInput={set('website')} />
      </div>
      <label class="lf__chk" for={id('consent')}>
        <input id={id('consent')} name="consent" type="checkbox" checked={values.consent} onChange={set('consent')} aria-invalid={!!errors.consent} aria-describedby={described('consent')} />
        <span>
          {tr('form.consent')} <a href={privacyHref}>{tr('form.privacy')}</a>
        </span>
      </label>
      {err('consent')}
      <button class="btn btn--primary lf__submit" type="submit" disabled={status === 'sending'}>
        {status === 'sending' && <span class="lf__spin" aria-hidden="true" />}
        {status === 'sending' ? tr('form.sending') : tr('form.submit')}
      </button>
      <div aria-live="polite">
        {status !== 'idle' && status !== 'sending' && (
          <div class="lf__fail" role="alert">
            <p>{tr(`form.error.${status}`)}</p>
            {(status === 'network' || status === 'rate') && alternatives}
          </div>
        )}
      </div>
    </form>
  );
}
