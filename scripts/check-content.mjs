#!/usr/bin/env node
/**
 * Content quality gate for RailTech (used by AI content agents, the PR workflow and the
 * Claude Code hook). Checks Markdown entries in src/content/** and CMS JSON in src/data/cms/**
 * against docs/content/* rules.
 *
 *   npm run check:content                      # whole site
 *   node scripts/check-content.mjs --files a.md b.json   # only these files (hook / quick loop)
 *   node scripts/check-content.mjs --strict    # warnings fail too (use before opening a PR)
 *   node scripts/check-content.mjs --ru-only   # RU-first stage: missing UZ/EN are counted, not errors
 *
 * ERRORS (exit 1): missing UZ/EN translation of a translatable field, Cyrillic in an UZ/EN
 * field, UZ/EN identical to RU, forbidden glossary variants, broken local image/file paths,
 * placeholders (TODO, lorem…), bad slug/SKU, status ↔ statusKey mismatch, invalid dates.
 * WARNINGS: SEO length limits, short texts, placeholder document links, future dates,
 * untranslated strings in CMS JSON.
 *
 * Translations live in `uz` / `en` locale blocks (src/i18n/blocks.mjs). The rules below read a flat view where
 * `uz.steps[0].title` is `steps[0].title_uz`; messages name the block path again (`uz.steps[0].title`).
 */
import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import { localize, toSuffixed } from '../src/i18n/blocks.mjs';
import { FACT_TOKENS, TOKEN_RE, factsFrom } from '../src/i18n/facts.mjs';

const args = process.argv.slice(2);
const STRICT = args.includes('--strict');
/** RU-first stage (owner approves Russian texts, translation follows in one pass): missing UZ/EN are only counted. */
const STAGE_FILE = 'src/data/content-stage.json';
const STAGE = fs.existsSync(STAGE_FILE) ? JSON.parse(fs.readFileSync(STAGE_FILE, 'utf8')) : {};
/** RU-first stage: on with --ru-only or while src/data/content-stage.json has "ruOnly": true (one switch for CI, hook and make). */
const RU_ONLY = args.includes('--ru-only') || STAGE.ruOnly === true;
/** Sections still in Russian on /uz/ and /en/ (e.g. ["news"]): their UZ/EN values are counted, not required. */
const RU_ONLY_SECTIONS = new Set(STAGE.ruOnlySections || []);
// Partner articles are published in «Новости» (/news/partner-<id>/), so they follow the news section.
const sectionOfFile = (file) => file.split(path.sep).join('/').replace(/^src\/content\/partners\//, 'src/content/news/');
/**
 * «Новости» (news entries, partner articles) may be published in Russian first: an untranslated locale is shown in
 * Russian, noindex and out of the sitemap (src/utils/stage.ts → entryLangs), so its missing UZ/EN are counted, not
 * errors. Everything else (services, site texts, partner tile names) must be trilingual in the same change.
 */
const ruOnlyFile = (file) => sectionOfFile(file).startsWith('src/content/news/') || [...RU_ONLY_SECTIONS].some((s) => sectionOfFile(file).startsWith(`src/content/${s}/`));
const pendingTranslation = new Map(); // file → number of missing UZ/EN values
const missingTr = (file, msg) => {
  if (RU_ONLY || ruOnlyFile(file)) pendingTranslation.set(file, (pendingTranslation.get(file) || 0) + 1);
  else err(file, msg);
};
const onlyIdx = args.indexOf('--files');
const ONLY = onlyIdx >= 0 ? args.slice(onlyIdx + 1).filter((a) => !a.startsWith('--')).map((f) => path.relative(process.cwd(), path.resolve(f))) : null;

const errors = [];
const warnings = [];
const err = (file, msg) => errors.push(`${file}: ${msg}`);
const warn = (file, msg) => warnings.push(`${file}: ${msg}`);

const CYR = /[А-Яа-яЁё]/;
const PLACEHOLDER = /\b(TODO|TBD|FIXME|lorem ipsum|XXX)\b|\?\?\?/i;
const LANGS = ['uz', 'en'];

// ---------------------------------------------------------------------------
// Glossary: forbidden variants come from docs/content/GLOSSARY.md (single source of truth).
// Table rows: | RU | UZ | EN | Запрещено (UZ/EN) | … — 4th column: comma-separated forbidden variants.
// ---------------------------------------------------------------------------
const forbidden = [];
const GLOSSARY = 'docs/content/GLOSSARY.md';
if (fs.existsSync(GLOSSARY)) {
  for (const line of fs.readFileSync(GLOSSARY, 'utf8').split('\n')) {
    const cells = line.split('|').map((c) => c.trim());
    if (cells.length < 6 || /^-+$/.test(cells[1]) || cells[1] === 'RU') continue;
    for (const variant of (cells[4] || '').split(',').map((v) => v.replace(/`/g, '').trim()).filter((v) => v && v !== '—')) {
      forbidden.push({ variant, use: `${cells[2]} / ${cells[3]}`, re: new RegExp(`(^|[^\\p{L}])${variant.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[^\\p{L}])`, 'iu') });
    }
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const isEmpty = (v) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && v.length === 0);
const publicPathExists = (p) => fs.existsSync(path.join('public', decodeURI(p.split(/[?#]/)[0])));

function checkText(file, where, value, lang) {
  if (typeof value !== 'string') return;
  if (PLACEHOLDER.test(value)) err(file, `${where}: placeholder text (${value.match(PLACEHOLDER)[0]})`);
  if (lang && lang !== 'ru') {
    // Product / organisation designations stay in the original: upper-case Cyrillic codes
    // (ДПС-01, БС-ДПС, СГМА.468179.001-01, САУТ-ЦМ/НСП) and «НПО САУТ»-style names are allowed.
    // Lower-case Cyrillic words mean untranslated text.
    const rest = value.replace(/«[^»]*»/g, (m) => (/[а-яё]/.test(m) ? m : ' ')).replace(/[А-ЯЁ0-9][А-ЯЁ0-9.\-\/]*/g, ' ');
    if (/[а-яё]/.test(rest)) err(file, `${where}: Cyrillic words in a ${lang.toUpperCase()} field ("${value.slice(0, 60)}…") — translate them (upper-case designations like ДПС-01 are allowed)`);
    for (const f of forbidden) if (f.re.test(value)) err(file, `${where}: forbidden term "${f.variant}" — use the glossary term (${f.use})`);
    if (lang === 'uz' && /[ʻʼ’‘]/.test(value)) warn(file, `${where}: use the plain apostrophe ' in Uzbek (o', g', ma'lumot), not ʻ ’ ‘`);
  }
}

// ---------------------------------------------------------------------------
// Company facts (src/i18n/facts.mjs): texts say {phone}, {email}… and the site fills in company.json values.
// ---------------------------------------------------------------------------
const COMPANY_FILE = 'src/data/cms/company.json';
const COMPANY = fs.existsSync(COMPANY_FILE) ? JSON.parse(fs.readFileSync(COMPANY_FILE, 'utf8')) : {};
const tokensOf = (v) => [...String(v ?? '').matchAll(TOKEN_RE)].map((m) => m[1]).sort();
/** Literal values that must be written as tokens (language-neutral ones; addresses vary in form and stay a style rule). */
const FACT_LITERALS = (() => {
  const f = factsFrom(localize(COMPANY, 'ru'));
  return ['email', 'cabinet', 'phone', 'inn', 'site'].filter((k) => f[k]).map((k) => ({ token: k, literal: f[k] }));
})();
function checkTokens(file, where, value) {
  if (typeof value !== 'string') return;
  for (const t of tokensOf(value)) if (!Object.hasOwn(FACT_TOKENS, t)) err(file, `${where}: unknown substitution {${t}} — known: ${Object.keys(FACT_TOKENS).map((k) => `{${k}}`).join(', ')}`);
}
/** A company fact typed as text (phone, e-mail, INN, domains) — must be a token so that it changes in one place. */
function checkFactLiterals(file, where, value) {
  if (typeof value !== 'string') return;
  let rest = value;
  for (const { token, literal } of FACT_LITERALS) {
    if (rest.includes(literal)) err(file, `${where}: «${literal}» is typed as text — write {${token}} (the value comes from ${COMPANY_FILE})`);
    rest = rest.split(literal).join(' ');
  }
}
/** A translation keeps the same substitutions as the RU text. */
function sameTokens(file, where, ru, v) {
  const a = tokensOf(ru).join(','); const b = tokensOf(v).join(',');
  if (a !== b) err(file, `${where}: substitutions differ from RU (${a || 'none'} vs ${b || 'none'}) — keep {…} untranslated`);
}

/** A translatable field: RU present → UZ and EN must exist, be real translations, pass text checks. */
function trilingual(file, obj, field, where = field, { optional = false } = {}) {
  const ru = obj?.[field];
  if (isEmpty(ru)) {
    if (!optional) err(file, `${where}: RU value is required`);
    for (const l of LANGS) if (!isEmpty(obj?.[`${field}_${l}`])) warn(file, `${where}_${l} is set but RU ${field} is empty`);
    return;
  }
  checkText(file, where, Array.isArray(ru) ? ru.join(' ') : ru, 'ru');
  for (const l of LANGS) {
    const v = obj?.[`${field}_${l}`];
    if (isEmpty(v)) { missingTr(file, `${where}_${l}: missing ${l.toUpperCase()} translation`); continue; }
    if (Array.isArray(ru)) {
      if (!Array.isArray(v)) { err(file, `${where}_${l}: must be a list like ${field}`); continue; }
      if (v.length !== ru.length) err(file, `${where}_${l}: ${v.length} items, RU has ${ru.length}`);
      v.forEach((item, i) => checkText(file, `${where}_${l}[${i}]`, item, l));
      continue;
    }
    if (/[а-яё]/.test(String(ru).replace(/«[^»]*»/g, ' ')) && String(v).trim() === String(ru).trim()) err(file, `${where}_${l}: identical to RU (not translated)`);
    sameTokens(file, `${where}_${l}`, ru, v);
    checkText(file, `${where}_${l}`, v, l);
  }
}

/** Trilingual fields inside list items (attributes, steps, documents…). */
function trilingualList(file, list, fields, where) {
  (list || []).forEach((item, i) => fields.forEach((f) => trilingual(file, item, f, `${where}[${i}].${f}`)));
}

function checkSeo(file, d) {
  const title = (v) => v && v.length > 60 && warn(file, `seoTitle is ${v.length} chars (≤ 60)`);
  const desc = (v) => v && (v.length > 160 || v.length < 70) && warn(file, `seoDescription is ${v.length} chars (70–160)`);
  if (!isEmpty(d.seoTitle)) { trilingual(file, d, 'seoTitle'); ['', '_uz', '_en'].forEach((s) => title(d[`seoTitle${s}`])); }
  if (!isEmpty(d.seoDescription)) { trilingual(file, d, 'seoDescription'); ['', '_uz', '_en'].forEach((s) => desc(d[`seoDescription${s}`])); }
}

function checkMedia(file, d) {
  for (const key of ['image']) {
    const p = d[key];
    if (p && p.startsWith('/') && !publicPathExists(p)) err(file, `${key}: file public${p} does not exist`);
  }
  for (const key of ['images', 'gallery']) {
    (d[key] || []).forEach((item, i) => {
      const p = typeof item === 'string' ? item : item?.image;
      if (p && p.startsWith('/') && !publicPathExists(p)) err(file, `${key}[${i}]: file public${p} does not exist`);
      if (item && typeof item === 'object' && !item.alt) warn(file, `${key}[${i}]: no photo description (alt)`);
    });
  }
  (d.documents || []).forEach((doc, i) => {
    if (!doc.file) return err(file, `documents[${i}].file is required`);
    if (doc.file.startsWith('/') && !publicPathExists(doc.file)) err(file, `documents[${i}].file: public${doc.file} does not exist`);
    if (/^https?:\/\/(www\.)?railtech\.uz\/?$/i.test(doc.file)) warn(file, `documents[${i}].file is a placeholder link (${doc.file}) — attach the real PDF or remove the document`);
  });
}

function checkBody(file, d, body, minRu) {
  const ruLen = body.trim().length;
  if (!ruLen) err(file, 'Markdown body (RU) is empty');
  else if (ruLen < minRu) warn(file, `RU body is only ${ruLen} chars (≥ ${minRu} recommended)`);
  checkText(file, 'body', body, 'ru');
  for (const l of LANGS) {
    const v = d[`body_${l}`];
    if (isEmpty(v)) missingTr(file, `body_${l}: missing ${l.toUpperCase()} translation of the article body`);
    else {
      checkText(file, `body_${l}`, v, l);
      if (ruLen && v.trim().length < ruLen * 0.5) warn(file, `body_${l} is much shorter than the RU body (${v.trim().length} vs ${ruLen} chars) — partial translation?`);
    }
  }
}

/** `lang` (maintained by the CMS) must list every locale block, otherwise the CMS hides that translation. */
function checkLocales(file, data) {
  const enabled = Array.isArray(data.lang) ? data.lang : ['ru'];
  for (const l of LANGS) {
    if (data[l] && !enabled.includes(l)) err(file, `${l}: translation block exists but "lang" does not list "${l}" — add it (the CMS shows the locale as disabled)`);
    if (data[l] !== undefined && (typeof data[l] !== 'object' || Array.isArray(data[l]))) err(file, `${l}: must be an object with translated fields`);
  }
}

// ---------------------------------------------------------------------------
// Collections
// ---------------------------------------------------------------------------
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function readMd(file) {
  const raw = fs.readFileSync(file, 'utf8');
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) throw new Error('no front matter');
  // CORE schema: an unquoted date written by the CMS (date: 2026-04-20) stays the string the rules expect.
  const data = yaml.load(m[1], { schema: yaml.CORE_SCHEMA }) || {};
  checkLocales(file, data);
  return { data: toSuffixed(data), body: m[2] || '' };
}

// Positioning guard (docs/ARCHITECTURE.md §1): general texts must not narrow RailTech to one industry.
// Applies to services and CMS JSON; news / partner articles may state facts about a partner or an event.
const POSITIONING = [
  /UzTE16M/i, /ТЭП70/i, /3ЭС5К/i, /\bВЛ[68]0/i, /ЭР9Е/i, /ТЭ10М/i, /ЧМЭ3/i, /ТЭМ2/i, /O['`’]z-(Y|ELR)\b/i,
  /локомотив/i, /подвижн\S* состав/i, /\bж\/д\b/i, /железнодорожн/i, /\brail(way)? electronics\b/i,
];
function checkPositioning(file, where, value) {
  if (typeof value !== 'string') return;
  const hit = POSITIONING.find((re) => re.test(value));
  if (hit) err(file, `${where}: «${value.match(hit)[0]}» narrows the company to one industry — keep general texts industry-neutral (docs/ARCHITECTURE.md §1)`);
}
function walkStrings(node, where, fn) {
  if (typeof node === 'string') return fn(where, node);
  if (Array.isArray(node)) return node.forEach((v, i) => walkStrings(v, `${where}[${i}]`, fn));
  if (node && typeof node === 'object') for (const [k, v] of Object.entries(node)) walkStrings(v, where ? `${where}.${k}` : k, fn);
}

// Dealer-status basis (owner decision, docs/STATUS.md §2.4): the manufacturer's document is shown to a customer on
// request only — its number, date, term, appendix and the issuer's registration numbers are never published.
const STATUS_BASIS = [/свидетельств\S*\s*№/i, /\bОГРН\b/, /Приложени\S*\s*№/i, /guvohnoma/i, /certificate\s+No\.?\s*\d/i, /действует до \d/i];
function checkStatusBasis(file, where, value) {
  if (typeof value !== 'string') return;
  const hit = STATUS_BASIS.find((re) => re.test(value));
  if (hit) err(file, `${where}: «${value.match(hit)[0]}» — the basis of a dealer status is not published (docs/STATUS.md §2.4)`);
}

const PARTNERS_DIR = 'src/content/partners';
const mdNames = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.endsWith('.md')).map((n) => n.replace(/\.md$/, '')) : []);
const partnerIds = new Set(mdNames(PARTNERS_DIR));
/** Partners that have a logo (front matter `logo:`), for news that show it instead of a cover (`logoCover`). */
const partnerLogos = new Set([...partnerIds].filter((id) => /^logo:\s*(?!''|"")\S/m.test(fs.readFileSync(path.join(PARTNERS_DIR, `${id}.md`), 'utf8'))));
const serviceSlugs = new Set(mdNames('src/content/services'));
const NEWS_TYPES = ['news', 'article', 'project'];
const COUNTRIES_FILE = 'src/data/cms/ui/countries.json';
const COUNTRY_CODES = new Set(fs.existsSync(COUNTRIES_FILE) ? JSON.parse(fs.readFileSync(COUNTRIES_FILE, 'utf8')).strings.map((s) => s.key.replace(/^country\./, '')) : []);

/** Shared rules of a «Новости» material (news entries and partner articles). */
function checkArticle(file, d, body) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(d.date || '')) || Number.isNaN(Date.parse(d.date))) err(file, `date "${d.date}" must be YYYY-MM-DD`);
  else if (Date.parse(d.date) > Date.now() + 864e5) warn(file, `date ${d.date} is in the future`);
  ['title', 'summary'].forEach((f) => trilingual(file, d, f));
  trilingual(file, d, 'coverAlt', 'coverAlt', { optional: true });
  if (d.summary && (d.summary.length < 70 || d.summary.length > 300)) warn(file, `summary is ${d.summary.length} chars (70–300; it is the meta description fallback)`);
  for (const f of ['cover', 'cover_uz', 'cover_en']) if (d[f]?.startsWith('/') && !publicPathExists(d[f])) err(file, `${f}: file public${d[f]} does not exist`);
  checkBody(file, d, body, 600);
  walkStrings({ ...d, body }, '', (where, v) => { checkStatusBasis(file, where, v); checkTokens(file, where, v); });
  for (const s of ['', '_uz', '_en']) if (/\|\s*RailTech\s*$/.test(d[`seoTitle${s}`] || '')) warn(file, `seoTitle${s}: « | RailTech» is added by the site — remove it`);
}

const RULES = {
  services(file, d, body) {
    if (!['customers', 'partners'].includes(d.audience)) err(file, 'audience must be "customers" or "partners"');
    ['title', 'summary', 'lead'].forEach((f) => trilingual(file, d, f));
    trilingualList(file, d.highlights, ['label', 'value'], 'highlights');
    trilingualList(file, d.steps, ['title', 'text'], 'steps');
    trilingualList(file, d.benefits, ['title', 'text'], 'benefits');
    trilingualList(file, d.requirements, ['title', 'text'], 'requirements');
    trilingualList(file, d.faq, ['q', 'a'], 'faq');
    if (!d.steps?.length) warn(file, 'no steps («Как работаем»)');
    if (body.trim()) checkBody(file, d, body, 0);
    walkStrings({ ...d, body }, '', (where, v) => !/_(uz|en)$/.test(where.split('.').pop()) && checkPositioning(file, where, v));
    walkStrings({ ...d, body }, '', (where, v) => { checkTokens(file, where, v); checkFactLiterals(file, where, v); });
    if (body.trim()) for (const l of LANGS) if (d[`body_${l}`]) sameTokens(file, `body_${l}`, body, d[`body_${l}`]);
    for (const s of ['', '_uz', '_en']) if (/\|\s*RailTech\s*$/.test(d[`seoTitle${s}`] || '')) warn(file, `seoTitle${s}: « | RailTech» is added by the site — remove it`);
  },
  news(file, d, body) {
    if (!NEWS_TYPES.includes(d.type)) err(file, `type must be one of ${NEWS_TYPES.join(', ')} (articles about partners live in ${PARTNERS_DIR})`);
    (d.partners || []).forEach((id) => { if (!partnerIds.has(id)) err(file, `partners: unknown partner "${id}" (file names in ${PARTNERS_DIR})`); });
    (d.services || []).forEach((s) => { if (!serviceSlugs.has(s)) err(file, `services: unknown service "${s}"`); });
    const slug = path.basename(file, '.md');
    if (slug.startsWith('partner-') && partnerIds.has(slug.slice('partner-'.length))) err(file, `the route /news/${slug}/ belongs to the partner article — rename the file`);
    if (d.logoCover && (d.partners || []).length !== 1) err(file, 'logoCover: needs exactly one partner — its logo is shown on the card');
    else if (d.logoCover && !d.cover && !partnerLogos.has(d.partners[0])) err(file, `logoCover: partner "${d.partners[0]}" has no logo — add it to the partner or switch logoCover off`);
    if (!d.cover && !d.logoCover) warn(file, 'no cover photo — shown as a text card');
    checkArticle(file, d, body);
  },
  // One record = tile on the home page + article at /news/partner-<id>/ (src/utils/feed.ts).
  partners(file, d, body) {
    if (!['dealer', 'direct'].includes(d.status)) err(file, 'status must be "dealer" or "direct"');
    if (!COUNTRY_CODES.has(d.country)) err(file, `country "${d.country}": choose a country from the list (country.<code> in ${COUNTRIES_FILE})`);
    // The tile is shown in every language: a Cyrillic brand or legal name needs UZ and EN now, whatever the news stage.
    for (const f of ['name', 'legalName']) {
      if (isEmpty(d[f])) { err(file, `${f}: RU value is required`); continue; }
      checkText(file, f, d[f], 'ru');
      for (const l of LANGS) {
        const v = d[`${f}_${l}`];
        if (!isEmpty(v)) checkText(file, `${f}_${l}`, v, l);
        else if (CYR.test(d[f].replace(/«[^»]*»/g, ''))) err(file, `${f}_${l}: missing ${l.toUpperCase()} — the tile is shown on every language`);
      }
    }
    if (!body.trim() || isEmpty(d.title)) { warn(file, 'no article yet (title and text) — the tile is not a link'); return; }
    checkArticle(file, d, body);
  },
};

const CONTENT = 'src/content';
for (const col of Object.keys(RULES)) {
  const dir = path.join(CONTENT, col);
  if (!fs.existsSync(dir)) continue;
  for (const name of fs.readdirSync(dir).filter((n) => n.endsWith('.md')).sort()) {
    const file = path.join(dir, name);
    const slug = name.replace(/\.md$/, '');
    let entry;
    try { entry = readMd(file); } catch (e) { err(file, `cannot parse: ${e.message}`); continue; }
    // Duplicates (sku/code) need the full set, so every file is parsed; only reported files are filtered below.
    if (!SLUG.test(slug)) err(file, `file name "${name}" must be lower-case latin, digits and hyphens (it becomes the URL)`);
    if (typeof entry.data.order !== 'undefined' && typeof entry.data.order !== 'number') err(file, 'order must be a number');
    RULES[col](file, entry.data, entry.body);
    checkSeo(file, entry.data);
    checkMedia(file, entry.data);
  }
}

// ---------------------------------------------------------------------------
// CMS JSON (site texts) — translations should exist; UZ/EN must never contain Cyrillic.
// ---------------------------------------------------------------------------
function walkJson(file, node, where) {
  if (Array.isArray(node)) return node.forEach((v, i) => walkJson(file, v, `${where}[${i}]`));
  if (!node || typeof node !== 'object') return;
  for (const [k, v] of Object.entries(node)) {
    const at = where ? `${where}.${k}` : k;
    if (typeof v === 'string') {
      const lang = k.match(/_(uz|en)$/)?.[1];
      checkTokens(file, at, v);
      if (!file.endsWith('company.json')) checkFactLiterals(file, at, v);
      if (lang && typeof node[k.replace(/_(uz|en)$/, '')] === 'string') sameTokens(file, at, node[k.replace(/_(uz|en)$/, '')], v);
      if (lang) checkText(file, at, v, lang);
      else if (CYR.test(v)) {
        checkText(file, at, v, 'ru');
        for (const l of LANGS) if (isEmpty(node[`${k}_${l}`])) (RU_ONLY ? missingTr : warn)(file, `${at}_${l}: missing ${l.toUpperCase()} translation`);
      }
    } else walkJson(file, v, at);
  }
}
const CMS = 'src/data/cms';
for (const name of fs.readdirSync(CMS).filter((n) => n.endsWith('.json'))) {
  const file = path.join(CMS, name);
  let data;
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { err(file, e.message); continue; }
  checkLocales(file, data);
  data = toSuffixed(data);
  walkJson(file, data, '');
  if (name !== 'legal.json') walkStrings(data, '', (where, v) => checkPositioning(file, where, v));
}
const UI = path.join(CMS, 'ui');
for (const name of fs.existsSync(UI) ? fs.readdirSync(UI).filter((n) => n.endsWith('.json')) : []) {
  const file = path.join(UI, name);
  let data;
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { err(file, e.message); continue; }
  for (const s of data.strings || []) {
    // internal Telegram/e-mail labels for the sales team; language names are endonyms (empty UZ/EN = the RU value)
    const ruOnly = /^(lead\.message|lang)\./.test(s.key);
    checkText(file, s.key, s.ru, 'ru');
    checkPositioning(file, s.key, s.ru);
    for (const l of LANGS) {
      if (isEmpty(s[l])) { if (!ruOnly && CYR.test(s.ru || '')) (RU_ONLY ? missingTr : warn)(file, `${s.key}: missing ${l.toUpperCase()}`); }
      else checkText(file, `${s.key}.${l}`, s[l], l);
    }
  }
}

// ---------------------------------------------------------------------------
const pick = (list) => (ONLY ? list.filter((m) => ONLY.some((f) => m.startsWith(`${f}:`))) : list);
/** Flat names back to locale-block paths: `steps[0].title_uz` → `uz.steps[0].title`, `body_en` → `en.body`. */
const blockPath = (msg) => msg.replace(/([A-Za-z][\w.[\]]*?)_(uz|en)(?=[:\s]|$)/g, '$2.$1');
const outErrors = pick(errors).map(blockPath);
const outWarnings = pick(warnings).map(blockPath);
const failed = outErrors.length > 0 || (STRICT && outWarnings.length > 0);

const pendingFiles = [...pendingTranslation.keys()].filter((f) => !ONLY || ONLY.includes(f));
if (pendingFiles.length) {
  const total = pendingFiles.reduce((n, f) => n + pendingTranslation.get(f), 0);
  console.warn(`[check-content] ${total} UZ/EN value(s) await translation in ${pendingFiles.length} file(s): «Новости» materials (shown in Russian and noindex until translated) or the RU-first stage (src/data/content-stage.json)`);
}
if (outWarnings.length) {
  console.warn(`[check-content] ${outWarnings.length} warning(s):`);
  outWarnings.forEach((w) => console.warn(`  ! ${w}`));
}
if (outErrors.length) {
  console.error(`[check-content] ${outErrors.length} error(s):`);
  outErrors.forEach((e) => console.error(`  - ${e}`));
}
if (failed) {
  console.error(`[check-content] FAILED${STRICT && !outErrors.length ? ' (--strict: warnings count as errors)' : ''}. Rules: docs/content/README.md`);
  process.exit(1);
}
console.log(`[check-content] OK — ${outErrors.length} errors, ${outWarnings.length} warnings${ONLY ? ` (in ${ONLY.length} file(s))` : ''}`);
