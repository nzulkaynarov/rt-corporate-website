import { defineConfig } from 'astro/config';
import preact from '@astrojs/preact';
import sitemap from '@astrojs/sitemap';

const isCustomDomain = Boolean(process.env.CUSTOM_DOMAIN);
const base = isCustomDomain ? '/' : '/rt-corporate-website';

import { REDIRECTS } from './src/utils/redirects.mjs';
import stage from './src/data/content-stage.json' with { type: 'json' };
import { newsRouteLocales } from './src/i18n/entry-langs.mjs';

/** Not in the sitemap: CMS panel, v1 → v2 redirect pages (src/pages/[...legacy].astro), untranslated UZ/EN pages
 * (whole site while ruOnly, or sections listed in ruOnlySections — same rule as src/utils/stage.ts). */
// Redirect pages are built as directories, so their routes always end with a slash (also /pages/privacy.html → …html/).
const LEGACY = Object.keys(REDIRECTS).map((from) => (from.endsWith('/') ? from : `${from}/`));
/** «Новости» materials not yet translated into some locale (src/i18n/blocks.mjs → translatedLocales). */
const NEWS_LOCALES = newsRouteLocales();
const isExcluded = (pathname) => {
  const noBase = pathname.replace(/^\/rt-corporate-website/, '') || '/';
  const lang = (noBase.match(/^\/(uz|en)\//) || [])[1];
  const route = lang ? noBase.slice(lang.length + 1) : noBase;
  // UZ/EN pages that still show Russian text → kept out of the sitemap (and noindex in BaseLayout).
  const ruOnlyRoute = stage.ruOnly === true || (stage.ruOnlySections || []).includes(route.split('/')[1] || '');
  const untranslated = Boolean(lang) && NEWS_LOCALES.has(route) && !NEWS_LOCALES.get(route).includes(lang);
  return route === '/admin/' || route === '/404/' || LEGACY.includes(route) || (ruOnlyRoute && Boolean(lang)) || untranslated;
};

export default defineConfig({
  site: isCustomDomain ? 'https://railtech.uz' : 'https://nzulkaynarov.github.io',
  base,
  output: 'static',
  // Keep the spaces between inline elements as written (the Astro 7 default 'jsx' glues neighbouring words together).
  compressHTML: true,
  // The dev-server toolbar (black pill at the bottom) is off: owner reviews the site in dev mode.
  devToolbar: { enabled: false },
  vite: {
    plugins: [
      {
        // @fontsource ships `font-display: swap`: the first frame of every page is drawn with the fallback font and
        // the header menu jumps when Montserrat arrives. `optional` + preload (BaseLayout) uses the font from the first
        // frame; if it is not ready in ~100 ms the page keeps the fallback (no jump) and the next page has the font.
        name: 'railtech-font-display-optional',
        enforce: 'pre',
        transform(code, id) {
          if (id.includes('@fontsource') && id.endsWith('.css')) return code.replace(/font-display:\s*swap/g, 'font-display: optional');
        },
      },
    ],
  },
  integrations: [
    preact(),
    sitemap({
      filter: (page) => !isExcluded(new URL(page).pathname),
      // ru has no URL prefix; /uz/… and /en/… are linked as hreflang alternates
      i18n: {
        defaultLocale: 'ru',
        locales: { ru: 'ru', uz: 'uz', en: 'en' },
      },
    }),
  ],
});
