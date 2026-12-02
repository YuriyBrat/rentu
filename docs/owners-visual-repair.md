# Відновлення /owners — 2026-12-02

## Причина

Дефект відтворено на `http://localhost:3000/owners`, 1440×1000 і 390×844.
Dev-сервер повертав HTML з посиланнями на dev-чанки, але чотири з них
повертали 404: `main-app.js`, `app-pages-internals.js`, `app/layout.js`,
`app/not-found.js`. У резервній копії старого `.next` цих файлів немає;
натомість у `static/chunks` лежать production-файли з хешами.

Це наслідок попередніх перевірок build/dev зі спільним каталогом `.next`.
Клієнтський React не запускався, тому hydration і обробники згоди не
працювали, а Framer Motion залишав Reveal-блоки у серверному початковому
стані `opacity: 0; transform: translateY(25px)`. Висота секцій зберігалася,
що виглядало як велика порожня область. Це не додаткова висота cookies
або CSS `visibility: hidden`.

## Порівняння коду

База: `fe27ae3` — останній коміт перед незакоміченими змінами Ads.
`git diff HEAD -- app/owners/owners.module.css app/layout.jsx` порожній.
Reveal, IntersectionObserver, ResizeObserver і розмітка секцій у
`OwnersLanding.jsx` також не змінювалися під час інтеграції Ads.
Тодішній diff цього компонента стосується тільки submit та ідентифікатора
конверсії. Чиста production-збірка тих самих поточних джерел на порту
3108 пройшла візуальні перевірки без змін CSS чи компонента.

## Мінімальне виправлення

Зупинено тільки dev-сервер цього проєкту та тимчасовий QA-сервер.
Пошкоджений `.next` переміщено без видалення до
`node_modules/.cache/owners-next-before-repair`.
Dev-сервер знову запущено на порту 3000 з чистим `.next`.
Виробничий код, дизайн, форма, CRM, Telegram і Ads не змінені.

Build надалі потрібно виконувати в окремій копії джерел або після
зупинки dev-сервера: build і dev не повинні перезаписувати один `.next`.

## Підтвердження

Новий `scripts/owners-qa/visual.cjs` перевіряє звичайні та зменшені
анімації, прокрутку до шести секцій, hydration, помилки JS/завантаження
чанків та «Лише необхідне» на десктопі й мобільному. Він блокує
відправлення форм і запити зовнішніх трекерів.

```powershell
node scripts/owners-qa/visual.cjs --url http://localhost:3000 --label after-localhost --assert
node scripts/owners-qa/visual.cjs --url http://localhost:3000 --label after-reduced-motion --reduced --assert
node --test tests
```

Обидві браузерні перевірки пройшли: hydration працює, банер прибирається,
усі шість заголовків/батьківських блоків видимі після прокрутки, помилок
JavaScript і 404 чанків немає. Чотири колишні 404 тепер повертають 200.
62/62 тести пройшли; відстеження Ads збережено.

Висота сторінки до вибору згоди не змінилася: 6863 px на десктопі та
8797 px на мобільному. Після «Лише необхідне» вона зменшується тільки на
висоту банера: відповідно до 6784 та 8670 px.

Локальні скриншоти та JSON-звіти збережено в
`node_modules/.cache/owners-visual/`:

- `before-localhost-*.png`, `before-localhost.json` — дефект до відновлення.
- `clean-production-*.png`, `clean-production.json` — ті самі джерела в чистій збірці.
- `after-localhost-*.png`, `after-localhost.json` — відновлений dev-сервер.
- `after-reduced-motion-*.png`, `after-reduced-motion.json` — reduced motion.

Deploy, push і merge не виконувалися. Відновлений dev-сервер залишається
доступним на `http://localhost:3000/owners`.
