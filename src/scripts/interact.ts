/**
 * Small interactions (bundled into every page by BaseLayout.astro). All progressive: without JavaScript every panel
 * and every contact is still on the page.
 *
 * 1. Switchers: `[data-switch]` holds `[data-switch-tab]` buttons and the same number of `[data-switch-panel]` blocks;
 *    one panel is shown at a time. `data-switch="tabs"` is a tab list (arrow keys, aria-selected), `"steps"` is a
 *    stepper (aria-current). The root gets `.is-live` and `--switch-progress` (0…1) for the connecting line.
 * 2. Copy: `[data-copy]` copies its value and shows `data-copied` in its `[data-copy-label]` for two seconds.
 * 3. Filters and 4. table of contents: see below.
 */
for (const root of document.querySelectorAll<HTMLElement>('[data-switch]')) {
  const tabs = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-switch-tab]'));
  const panels = Array.from(root.querySelectorAll<HTMLElement>('[data-switch-panel]'));
  if (!tabs.length || tabs.length !== panels.length) continue;
  const asTabs = root.dataset.switch === 'tabs';
  const select = (i: number, focus = false) => {
    tabs.forEach((tab, k) => {
      tab.classList.toggle('is-now', k === i);
      tab.classList.toggle('is-done', k < i);
      if (asTabs) {
        tab.setAttribute('aria-selected', String(k === i));
        tab.tabIndex = k === i ? 0 : -1;
      } else if (k === i) tab.setAttribute('aria-current', 'step');
      else tab.removeAttribute('aria-current');
    });
    panels.forEach((panel, k) => (panel.hidden = k !== i));
    root.style.setProperty('--switch-progress', String(tabs.length > 1 ? i / (tabs.length - 1) : 0));
    if (focus) tabs[i].focus();
  };
  tabs.forEach((tab, i) => {
    tab.disabled = false;
    tab.addEventListener('click', () => select(i));
    if (!asTabs) return;
    tab.addEventListener('keydown', (e) => {
      const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (!step) return;
      e.preventDefault();
      select((i + step + tabs.length) % tabs.length, true);
    });
  });
  root.classList.add('is-live');
  select(Math.max(0, Number(root.dataset.switchStart) || 0));
}

for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-copy]')) {
  const label = btn.querySelector<HTMLElement>('[data-copy-label]');
  const idle = label?.textContent || '';
  let timer = 0;
  btn.hidden = !navigator.clipboard;
  btn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(btn.dataset.copy || '');
    } catch {
      return;
    }
    btn.classList.add('is-copied');
    if (label) label.textContent = btn.dataset.copied || idle;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      btn.classList.remove('is-copied');
      if (label) label.textContent = idle;
    }, 2000);
  });
}

/* 3. Filters: `[data-filter="<list id>"]` holds `[data-filter-value]` chips; items of the list carry
      `data-filter-key`. An empty value shows everything. The list gets `.is-filtered` anew on every change, so its
      items can fade in (the component's CSS). The state changes at once: nothing waits for an animation. */
for (const group of document.querySelectorAll<HTMLElement>('[data-filter]')) {
  const list = document.getElementById(group.dataset.filter || '');
  if (!list) continue;
  const chips = Array.from(group.querySelectorAll<HTMLButtonElement>('[data-filter-value]'));
  const items = Array.from(list.querySelectorAll<HTMLElement>('[data-filter-key]'));
  chips.forEach((chip) =>
    chip.addEventListener('click', () => {
      const value = chip.dataset.filterValue || '';
      chips.forEach((c) => c.setAttribute('aria-pressed', String(c === chip)));
      items.forEach((item) => (item.hidden = !!value && item.dataset.filterKey !== value));
      list.classList.remove('is-filtered');
      void list.offsetWidth; // restart the fade
      list.classList.add('is-filtered');
    }),
  );
  group.hidden = false;
}

/* 4. Table of contents: the link of the section being read gets `.is-current` (`[data-toc]`). */
for (const toc of document.querySelectorAll<HTMLElement>('[data-toc]')) {
  const links = Array.from(toc.querySelectorAll<HTMLAnchorElement>('a[href^="#"]'));
  const heads = links.map((a) => document.getElementById(decodeURIComponent(a.hash.slice(1))));
  if (heads.some((h) => !h)) continue;
  const mark = () => {
    // The current section is the last heading that has passed the upper third of the screen.
    const line = window.innerHeight / 3;
    let current = 0;
    heads.forEach((h, i) => {
      if (h!.getBoundingClientRect().top <= line) current = i;
    });
    links.forEach((a, i) => {
      a.classList.toggle('is-current', i === current);
      if (i === current) a.setAttribute('aria-current', 'location');
      else a.removeAttribute('aria-current');
    });
  };
  let queued = false;
  window.addEventListener(
    'scroll',
    () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        mark();
      });
    },
    { passive: true },
  );
  mark();
}
