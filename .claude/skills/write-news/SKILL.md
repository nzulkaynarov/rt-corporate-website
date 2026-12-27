---
name: write-news
description: Write or update a RailTech «Новости» item — news, article or project (src/content/news, type news/article/project) — in Russian, Uzbek and English (an untranslated item is shown in Russian and noindex on /uz/ and /en/), from a brief and verifiable sources, with internal links, then validate. Use for any request to write a news item, article, case/project or event report. For a manufacturer profile use add-partner.
---

# Новость, статья или проект

Бриф: $ARGUMENTS. Сначала прочитай `docs/ARCHITECTURE.md` §1–3, затем `docs/content/README.md`,
`docs/content/STYLE_GUIDE.md` (§2 позиционирование, §3 факты, §5 структура) и `docs/content/SEO.md`.

1. **Тип.** `news` для события, `article` для практической статьи, `project` для кейса «задача, решение, результат».
   Статья о производителе пишется скилом `add-partner`.
2. **Дубли.** `grep -ril "<тема>" src/content/news/`. Если материал на эту тему уже есть, дополни его, а не создавай второй.
3. **Факты.** Только из брифа или официальных источников. Источники перечисляются в PR; в материале — одна ссылка на сайт-источник (в тексте, на словах, к которым она
   относится, или в `### Источники`), без перечня страниц одного сайта.
   Должности и названия бери как в источнике. Роль RailTech пиши только подтверждённую. Цен нет. Номер и дату документа
   о дилерском статусе не публикуем. Если данных нет, вынеси вопрос в PR, а не пиши догадку.
4. **Файл.** `docs/content/templates/news.md` → `src/content/news/<slug>.md` (slug по SEO.md §4).
   Поля: `type`, `date` (`YYYY-MM-DD`), `title`, `summary` (70–300 знаков), `partners` (id из
   `src/content/partners`, если материал о партнёре), `services` (если материал об услуге), `featured` (по умолчанию false).
   `cover` необязателен: это своё фото или фото с разрешения в `public/images/news/<slug>.jpg`, плюс `coverAlt`.
   Нет фото, а новость о самом производителе (не о событии) — `logoCover: true`: на карточке его логотип.
5. **Текст RU.** Тело ≥ 600 знаков, короткие предложения, разделы с `###`, структура по STYLE_GUIDE §5.
   Статья: 2–5 внутренних ссылок маршрутами (`/services/supply/`, `/news/<slug>/`). Отрасль упоминается только как факт
   события или партнёра, без обобщений о RailTech.
6. **Три языка.** Переведи материал в том же изменении: `title`, `summary`, `seoTitle`/`seoDescription` (если есть),
   `coverAlt`, подписи галереи и `body` в блоках `uz:` / `en:`, `lang: [ru, uz, en]` (скил `translate-content`, GLOSSARY).
   Без перевода страница UZ/EN покажет русский и будет закрыта от поиска. Правишь русский — обнови и перевод.
7. **Проверка.** `node scripts/check-content.mjs --files src/content/news/<slug>.md`, затем `make check`.
   Предупреждение «no cover photo» допустимо, укажи его в PR. Дальше скилы `content-qa` → `content-pr`.
