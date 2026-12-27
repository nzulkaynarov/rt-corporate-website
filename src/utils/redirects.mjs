/**
 * Old address → new page, one map for the redirect pages (src/pages/[...legacy].astro) and the sitemap filter
 * (astro.config.mjs). Two sources: the generated v1 list (src/data/legacy-redirects.json, not edited) and the
 * editor's list from /admin (src/data/cms/redirects.json), which wins when both name the same address.
 */
import legacy from '../data/legacy-redirects.json' with { type: 'json' };
import edited from '../data/cms/redirects.json' with { type: 'json' };

/** @type {Record<string, string>} */
export const REDIRECTS = {
  ...legacy.redirects,
  ...Object.fromEntries((edited.redirects || []).map((r) => [r.from, r.to])),
};
