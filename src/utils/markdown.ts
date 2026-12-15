/**
 * Markdown bodies of collection entries (RU file body, uz.body, en.body) → HTML for the page language.
 *
 * Content authors write internal links as language-neutral routes (`/catalog/rt-saf-001/`,
 * docs/content/SEO.md §5) and images as public paths (`/images/...`). Here they become
 * BASE- and language-prefixed (localeHref / withBase), external links open in a new tab.
 * Links to other sites carry `noreferrer`; links to the company's own subdomains (NAC, Cabinet) keep the
 * referrer, so their analytics see visits from this site.
 *
 * What editors can use in a body (docs/content/README.md → «Оформление текста»):
 * - quote `> …`, lists, tables, subheadings `###`;
 * - image `![описание](/images/uploads/x.jpg "подпись")` → <figure> with a caption (the title);
 * - several images in one paragraph (one after another) → a small gallery grid;
 * - footnote `текст[^1]` + `[^1]: пояснение` → numbered notes at the end of the text.
 */
import { Marked } from 'marked';
import markedFootnote from 'marked-footnote';
import { localeHref, type Lang } from '../i18n';
import { t } from '../i18n/ui';
import { withBase } from './url';
import { company } from './company';

const parsers = new Map<Lang, Marked>();
function parser(lang: Lang): Marked {
  let m = parsers.get(lang);
  if (!m) {
    m = new Marked().use(
      markedFootnote({
        description: t(lang, 'prose.footnotes'),
        backRefLabel: t(lang, 'prose.footnoteBack', { n: '{0}' }),
        headingClass: 'visually-hidden',
        prefixId: 'note-',
      }),
    );
    parsers.set(lang, m);
  }
  return m;
}

const IMG = /<img\b[^>]*>/g;
/** `<p>` holding only images: one → <figure> with the title as caption; several → gallery grid. */
function figures(html: string): string {
  return html.replace(/<p>((?:\s*<img\b[^>]*>\s*)+)<\/p>/g, (_m, inner: string) => {
    const imgs = inner.match(IMG) || [];
    const figure = (img: string) => {
      const title = img.match(/\btitle="([^"]*)"/)?.[1];
      const clean = img.replace(/\s*\btitle="[^"]*"/, '').replace(/<img\b/, '<img loading="lazy" decoding="async"');
      return `<figure class="fig">${clean}${title ? `<figcaption>${title}</figcaption>` : ''}</figure>`;
    };
    const html = imgs.map(figure).join('');
    return imgs.length > 1 ? `<div class="fig-grid">${html}</div>` : html;
  });
}

/** A link to the company's own domain or one of its subdomains (company.json → siteDomain). */
function isOwnHost(href: string): boolean {
  const own = String(company.siteDomain || '').toLowerCase();
  if (!own) return false;
  try {
    const host = new URL(href).hostname.toLowerCase();
    return host === own || host.endsWith(`.${own}`);
  } catch {
    return false;
  }
}

export function localizeHtml(html: string, lang: Lang): string {
  return html
    .replace(/<a\b([^>]*?)\bhref="([^"]*)"([^>]*)>/g, (_m, before: string, href: string, after: string) => {
      if (href.startsWith('/') && !href.startsWith('//')) return `<a${before}href="${localeHref(href, lang)}"${after}>`;
      if (/^https?:\/\//i.test(href) && !/\btarget=/.test(before + after)) {
        return `<a${before}href="${href}"${after} target="_blank" rel="${isOwnHost(href) ? 'noopener' : 'noopener noreferrer'}">`;
      }
      return `<a${before}href="${href}"${after}>`;
    })
    .replace(/<img\b([^>]*?)\bsrc="(\/[^"/][^"]*)"/g, (_m, before: string, src: string) => `<img${before}src="${withBase(src)}"`);
}

export async function renderBody(markdown: string | undefined, lang: Lang): Promise<string> {
  if (!markdown?.trim()) return '';
  return localizeHtml(figures(await parser(lang).parse(markdown)), lang);
}

/**
 * Editors write article sections as `###` (docs/content templates). Right under the page <h1> that skips a level
 * (h1 → h3) for screen readers, so a body without any `##` is lifted one level: h3 → h2, h4 → h3.
 */
export function liftHeadings(html: string): string {
  if (/<h2[\s>]/.test(html)) return html;
  return html.replace(/<(\/?)h([34])([\s>])/g, (_m, slash: string, n: string, rest: string) => `<${slash}h${+n - 1}${rest}`);
}

export interface TocItem {
  id: string;
  text: string;
}

/**
 * Gives every section heading (`##`, `###`) of rendered HTML an anchor id (`s-1`, `s-2`, … — stable in any language)
 * and returns the list for «На странице» (src/components/ui/Toc.astro). Headings that already have an id
 * (footnotes) are left alone.
 */
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
/** HTML entities of rendered text → characters (the result is plain text, escaped again where it is printed). */
function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, code: string) => {
    if (code[0] !== '#') return ENTITIES[code.toLowerCase()] ?? m;
    const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
    return Number.isFinite(n) ? String.fromCodePoint(n) : m;
  });
}

export function withToc(html: string): { html: string; toc: TocItem[] } {
  const toc: TocItem[] = [];
  const out = html.replace(/<(h[23])>([\s\S]*?)<\/\1>/g, (_m, tag: string, inner: string) => {
    const id = `s-${toc.length + 1}`;
    toc.push({ id, text: decodeEntities(inner.replace(/<[^>]+>/g, '')).trim() });
    return `<${tag} id="${id}">${inner}</${tag}>`;
  });
  return { html: out, toc };
}
