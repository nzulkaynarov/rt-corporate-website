/** Home page news block: pinned materials (`featured`, «Закрепить» in the CMS) first, the rest keep their order. */
export function pinnedFirst<T extends { data: { featured?: boolean } }>(items: T[], limit: number): T[] {
  return [...items.filter((e) => e.data.featured), ...items.filter((e) => !e.data.featured)].slice(0, limit);
}
