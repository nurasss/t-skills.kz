# AGENTS.md — T-Skills (t-skills.kz)

Руководство для ИИ-агентов и разработчиков. Сначала прочитайте раздел
«Текущее состояние и открытые задачи» — там то, на чём остановилась работа.
Последнее обновление: 2026-12-17.

---

## 1. Что это за продукт

**T-Skills** — платформа оценки сильных сторон и профориентации для Казахстана
(RU/KK). Не реализация Gallup/CliftonStrengths, не диагноз; оценки помечены
как непроверенные (`normStatus=unvalidated`), процентилей нет.

Два основных потока:

- **Взрослый тест** — парные сравнения, 25 черт, детерминированный скоринг,
  до 8 уточняющих вопросов, карьерные рекомендации, отчёт (веб + PDF).
  Требует аккаунт.
- **Подростковый тест (`/teen`)** — 75 парных сравнений + 8 уточнений + выбор
  ценностей/предметов, подбор из каталога профессий (активна teen v6, каталог ENT v9 — 67 профессий).
  Работает **анонимно, целиком в браузере**; PDF тоже собирается в браузере.

Плюс: личный кабинет, админ-консоль (`/admin`: пользователи, роли, CMS,
промокоды, заказы, аудит, версии тестов), оплата взрослого теста через BCC
(**включена**, но доступ после оплаты пока не открывается — §10.1),
вход через Google, экспорт/удаление данных, retention-cron.

---

## 2. Где работает прод

| Что | Значение |
|---|---|
| Хостинг | **Cloudflare Workers, бесплатный тариф (Free, $0)** |
| Worker | `orbita-30-production` (env `production` в `wrangler.jsonc`) |
| Домены | `https://t-skills.kz`, `https://www.t-skills.kz` (custom domains) |
| Технический адрес | нет: `workers_dev: false` для production (с 2026-12-12) |
| База | Cloudflare D1 `orbita30-production` (binding `DB`) |
| Файлы | Cloudflare R2 `orbita30-production` (binding `BUCKET`) |
| DNS | полностью на Cloudflare |
| Cron | `0 2 * * *` — retention sweep (`RETENTION_DRY_RUN=true`) |
| Текущая версия | `09a62c60-76c8-4c82-853d-0270effe0ff8` (2026-12-12, платный тест; в запросе BCC — CLIENT_IP, M_INFO, LANG, `dbf256b`) |
| Точка отката | `25f2524c-181b-4d54-90a1-2c7ee588ab3a` (платный тест без CLIENT_IP/M_INFO); бесплатный режим — `2e1b3698` |

Откат: `npx wrangler rollback 25f2524c-181b-4d54-90a1-2c7ee588ab3a --config wrangler.jsonc --env production`

`wrangler secret put` сам создаёт новую версию Worker — после него текущая
версия в таблице меняется.

Есть ещё env `staging` (Worker `orbita-30-staging`, свои D1/R2) — сейчас не
используется активно.

**Старый VPS** (`kz-vps`, IP — у владельца сервера, в репозиторий не записываем; Docker + Caddy + SQLite) раньше
обслуживал t-skills.kz. README и часть документов (`docs/VPS_DEPLOY.md`,
`DEPLOYMENT_EVIDENCE.md`, `RUNBOOKS.md`) всё ещё описывают VPS как прод —
**это устарело**. На 2026-12-11 VPS жив (SSH открыт), но контейнер приложения
остановлен (Caddy отдаёт 502). На нём остались старые аккаунты — см. §10.

---

## 3. ГЛАВНОЕ ОГРАНИЧЕНИЕ: бесплатный Workers = 10 мс CPU на запрос

Любой запрос, который тратит больше ~10 мс процессорного времени, Cloudflare
может оборвать (ошибка 1102) — **до** того, как код успеет что-то сохранить.
Ожидание I/O (D1, R2, fetch) в CPU не считается.

Замеры (2026-12-11, Node):

| Операция | CPU |
|---|---|
| Взрослый PDF (pdf-lib + сабсет 3 шрифтов) | 600–1000 мс |
| Подростковый PDF | 150–450 мс |
| PBKDF2-SHA256, 100 000 итераций | ~15 мс |
| Скоринг + JSON отчёта | ~0 мс |

Поэтому:

- **PDF собираются только в браузере** (`lib/pdf-generator.ts`,
  `lib/teen-pdf.ts`, шрифты `public/fonts/*.ttf` через `lib/pdf-fonts.ts`).
  Сервер PDF не генерирует. Не возвращайте PDF на сервер.
- **Медленное хеширование пароля — в браузере** (`lib/password-proof.ts`),
  сервер делает один SHA-256 (`lib/password.ts`). Не добавляйте серверный
  PBKDF2/bcrypt/scrypt/argon2.
- Перед добавлением на сервер криптографии, рендеринга, сжатия (zip/gzip),
  разбора больших JSON — оцените CPU против 10 мс; при сомнении — делайте на
  клиенте или в фоне.
- **Размер бандла Worker ≤ 3 МБ gzip.** Сейчас ~1,65 МБ (код) / ~2,0 МБ общий
  upload. Тяжёлые библиотеки, нужные только клиенту, подключайте через
  `await import()` из клиентских компонентов.
- WebCrypto в Workers **не поддерживает PBKDF2 > 100 000 итераций** (бросает
  исключение) — поэтому хеши со старого VPS (600k) на Workers не проверяются.
- Лимиты Free: 100 000 запросов/день, D1 — 5 млн чтений и 100 000 записей в
  день, subrequests — 50 на запрос.

Время SSR-страниц на реальном Cloudflare не измерено (локально 45–58 мс
wall-time вместе с I/O). Проверить: Cloudflare Dashboard → Workers →
`orbita-30-production` → Metrics (CPU time, ошибки «Exceeded CPU»). Если
упираемся — кэшировать анонимные статические страницы (лендинг, legal,
методология).

---

## 4. Стек

- **Next.js 16 + React 19**, собирается через **vinext** (Vite 8 + RSC)
  → Worker (`worker/index.ts`, `dist/server`, статика `dist/client`).
- **Cloudflare**: Workers, D1 (SQLite), R2. Конфиг: `wrangler.jsonc`.
- **Альтернативные цели сборки** (сейчас не прод): VPS (Node + SQLite через
  Nitro: `nitro/`, `deploy/vps/`, `lib/node-store-node.ts`), Vercel (превью).
- TypeScript 5.9 (strict), Tailwind 4, zod, drizzle (только миграции, SQL в
  `drizzle/*.sql`), pdf-lib + @pdf-lib/fontkit (клиент), nodemailer (только VPS).
- Node **22.13.x** по `engines` (CI использует 22.13.0). Локально тесты
  проходят и на Node 24/26.

---

## 5. Структура репозитория

```
app/                     Next.js App Router
  api/                   ~67 route handlers (auth, assessments, reports, admin, payments, telemetry…)
  admin/                 админ-консоль (admin-console.tsx, cms-studio.tsx, ops-panels.tsx…)
  auth/auth-form.tsx     вход/регистрация/сброс пароля (тут считается password proof)
  views/                 презентационные view (assessment, results, teen, checkout, account…)
  orbita-app.tsx         клиентская оболочка; orbita-view-router.tsx — роутинг view
  orbita-api.ts          apiJson + CSRF, ApiClientError
hooks/use-orbita-controller.ts   оркестрация взрослого флоу (в т.ч. downloadReport → PDF в браузере)
lib/
  durable-store.ts       ВСЯ работа с D1/R2 для пользовательских данных (~3600 строк)
  admin-store.ts         данные админки
  assessment-engine.ts   скоринг, замороженные ID версий
  t-skills/              активный банк, скоринг, карьера, v5-контракт, teen/
  password.ts            серверное хранение паролей (proof-sha256)
  password-proof.ts      клиентский PBKDF2 600k → proof
  pdf-generator.ts       взрослый PDF (браузер)
  teen-pdf.ts            подростковый PDF (браузер) + валидация payload
  pdf-fonts.ts           URL шрифтов /fonts/*.ttf и загрузка байтов
  email.ts               письма (resend | smtp), HTML-шаблон RU/KK
  bcc-payment.ts         Банк ЦентрКредит (MPI, P_SIGN, NOTIFY_URL, CLIENT_IP, M_INFO)
  google-oauth.ts, google-account.ts   вход через Google
  security-headers.ts    CSP с nonce, заголовки безопасности
  server-auth.ts         isAdmin / isAdminAsync (роль, allowlist, RBAC)
  request-validation.ts  zod-схемы запросов
db/index.ts              getRuntimeEnv(), getD1(), getR2(); тип OrbitaRuntimeEnv
db/schema.ts             схема drizzle (справочно)
drizzle/                 SQL-миграции 0000…0029 (общие для D1 и VPS SQLite)
worker/index.ts          entry Worker: CSP nonce, заголовки, scheduled retention
public/fonts/            Roboto 400/700, Lora 400 — шрифты PDF (статика)
scripts/                 проверки, smoke-тесты, импорт, деплой VPS
tests/                   node:test (unit/property/fault), tests/integration, tests/browser (Playwright)
deploy/vps/              Dockerfile, docker-compose (app + mail), Caddyfile — для старого VPS
docs/                    ADR, архитектура, деплой (частично устарело — см. §2)
```

---

## 6. Ключевые механизмы

### Аутентификация (`AUTH_PROVIDER=app-password`)
- Сессии — opaque-токены в D1, cookie `__Host-` в проде; CSRF + same-origin на
  мутирующих запросах; rate limit по IP+email (`AUTH_RATE_LIMIT_SECRET`).
- **Пароли (с 2026-12-11):** браузер считает
  `proof = PBKDF2-SHA256(password, salt="t-skills/password-proof/v1:"+lower(trim(email)), 600000)`
  и шлёт `password_proof` (base64url, 43 символа) вместе с `password`
  (plaintext нужен только для проверки длины 12–128 байт). Сервер хранит
  `proof-sha256$v1$<salt>$<SHA-256(salt||proof)>`.
- Легаси-хеши `pbkdf2-sha256$v1$<iter>$…`:
  - ≤100k итераций — проверяются один раз на сервере и при успешном входе
    заменяются на proof-формат;
  - 600k (с VPS) на Workers проверить нельзя → логин отвечает
    `403 PASSWORD_RESET_REQUIRED`, форма сама переключается на «Забыли пароль?».
- Регистрация требует подтверждения e-mail (без него логин → `EMAIL_NOT_VERIFIED`).
- Защита от захвата аккаунта до регистрации владельца: регистрация ставит
  HttpOnly-cookie `orbita_verify` = SHA-256 токена подтверждения. Ссылка
  входит в аккаунт **только в этом браузере**; в любом другом — e-mail
  подтверждается, пароль заменяется непригодным (`disabled$…`), сессии
  отзываются и выдаётся ссылка сброса (`/auth?mode=reset&verified=1#token=…`).
  Повторная регистрация/повторное письмо аннулируют прежние ссылки
  (`createAuthToken`). Проверка: `npm run test:auth-local` (17 проверок).
- `EMAIL_PROVIDER=log` — только локально: печатает письма в лог Worker.
- HTTP → HTTPS: Worker отвечает 308 на любой `http://` не-loopback запрос.

### Вход через Google (с 2026-12-12, в проде включён; OAuth-приложение в режиме Testing)
- OpenID Connect, code flow + PKCE + nonce + state; скоупы только
  `openid email`. Код: `lib/google-oauth.ts` (запуск, обмен кода, проверка
  ID-токена RS256 по JWKS, iss/aud/exp/nonce/email_verified),
  `lib/google-account.ts` (поиск/создание пользователя),
  `app/api/auth/google/start|callback`. Состояние потока — HttpOnly-cookie
  `orbita_google` на 10 минут; токены Google не хранятся.
- Таблица `auth_identities` (миграция `0029`), удаляется при удалении аккаунта.
- Связывание: известный `sub` → этот пользователь; тот же e-mail и аккаунт
  подтверждён → привязка (пароль не трогаем); тот же e-mail, **не
  подтверждён** → почта подтверждается, пароль заменяется непригодным,
  ссылки и сессии отзываются (защита от захвата); новый e-mail → аккаунт
  только с согласием (`consent=1` с формы регистрации), иначе
  `CONSENT_REQUIRED` → форма регистрации.
- Аккаунт через Google без пароля; пароль можно задать через «Забыли пароль?».
- Включение: `GOOGLE_CLIENT_ID` (var), секрет `GOOGLE_CLIENT_SECRET`
  (пользователь сам: `wrangler secret put`), добавить его в
  `secrets.required`, `GOOGLE_LOGIN_ENABLED=true`. Валидатор проверяет формат
  client id и запрещает `GOOGLE_OAUTH_TEST_BASE`. Redirect URI в Google Cloud:
  `https://t-skills.kz/api/auth/google/callback`.
- Проверка: `npm run test:google-local` (24 проверки, поддельный Google).
- Сброс пароля: форма спрашивает e-mail (он — соль proof); сервер сверяет его
  с владельцем токена.
- Регистрация открыта: `PUBLIC_SIGNUP_ENABLED=true`, `REGISTRATION_MODE=hybrid`.

### Администраторы
Админ, если выполнено любое:
1. `users.role = 'admin'` в D1;
2. e-mail или user id в секрете **`ORBITA_ADMIN_USER_IDS`** (через запятую);
3. активная запись в `admin_role_assignments` (RBAC).

`ORBITA_ADMIN_USER_IDS` — **только секрет**, не var (личные данные; к тому же
секрет и var с одним именем конфликтуют: Cloudflare error 10053). Валидатор
деплоя отклоняет его в `vars`.

### Отчёты и PDF
- `POST /api/assessments/[id]/complete` → скоринг → `report_json` в D1,
  статус `COMPLETE`, `pdf_key = NULL`. PDF не генерируется.
- `pdf_available` = отчёт готов (браузер может собрать PDF).
- Клиент: `downloadReport()` в `hooks/use-orbita-controller.ts` →
  `import("@/lib/pdf-generator")` → Blob → скачивание. Подростки:
  `app/views/teen/teen-flow-view.tsx` → `renderTeenPdf`.
- Легаси-эндпоинты `/api/reports/[id]/download-link` и `/download` отдают
  только PDF, сохранённые старыми версиями (`storedPdfAvailable`).
- `/api/teen/pdf` **удалён**.

### Версии тестов
ID версий (`lib/assessment-engine.ts`, `lib/t-skills/versions.ts`,
`lib/t-skills/teen/taxonomy.ts`) неизменяемы: менять поведение — только новой
версией + миграцией. Код поддерживает teen v1…v6 (v6 = каталог ENT v9,
миграция `0028`). Какая версия активна — решает таблица `assessment_versions`
(публикуется из админки).

### Почта (`lib/email.ts`)
- `EMAIL_PROVIDER` = `resend` (по умолчанию) или `smtp` (только VPS, nodemailer).
- Нужны `EMAIL_FROM` и (для resend) секрет `RESEND_API_KEY`. Без `EMAIL_FROM`
  в проде письма бросают `EmailDeliveryError` (регистрация отвечает 202, но
  письмо не уходит).

### Оплата
Production: `PAYMENTS_ENABLED=true`, `ENTITLEMENT_MODE=payment`,
`PAYMENT_PROVIDER=bcc`; цена взрослого теста 10 000 ₸. Подростковый тест
бесплатный и анонимный.
Код BCC: шлюз по умолчанию `https://3dsecure.bcc.kz/webview` (переопределяется
`BCC_GATEWAY_URL`), `MERCH_GMT=0` (TIMESTAMP в UTC), `CURRENCY` — числовой
ISO-код (`398`; `BCC_CURRENCY_FORMAT=alpha` → `KZT`), колбэк банка
нормализуется обратно в `KZT`. `NOTIFY_URL` всегда с явным портом
(`bccNotifyUrl`). CSP `form-action` разрешает порты шлюзов BCC. Секреты
`BCC_MAC_KEY`, `BCC_TERMINAL_ID` на проде есть, `BCC_MERCHANT_ID` — var в
`wrangler.jsonc`. Доступ открывает только подписанный колбэк банка на
`/api/payments/webhook`; `/thank-you` лишь показывает статус заказа из D1.
Возвраты из админки — только Stripe; по BCC возврат делается в кабинете
банка, колбэк `TRTYPE=14` обрабатывается. Флаг `payments_enabled` в таблице
D1 `feature_flags` (админка) перекрывает `PAYMENTS_ENABLED`.
Локальная проверка всего потока (без банка): `npm run build && npm run test:bcc-local`.

### Безопасность
CSP с nonce (nonce передаётся в обработчики через заголовок запроса
`Content-Security-Policy`), CSRF, same-origin, HSTS, rate limits, подписанные
токены (`PDF_SIGNING_SECRET` используется и для BCC-редиректа),
`ORBITA_INTERNAL_TOKEN` для `/internal/*`.

---

## 7. Разработка на этой машине (Windows + OneDrive) — ВАЖНО

Репозиторий лежит в OneDrive: `C:\Users\shugi\OneDrive\Рабочий стол\gallup 2`.
**`npm install`/`npm ci` внутри OneDrive падают** (OneDrive блокирует
символические ссылки в `node_modules`). Там остался частичный
`node_modules/next` от неудачной установки — он в `.gitignore`, его можно удалить.

Рабочая схема: редактировать в OneDrive-репозитории, а ставить зависимости,
тестировать, собирать и деплоить — в клоне **вне OneDrive**:

```powershell
git clone "C:\Users\shugi\OneDrive\Рабочий стол\gallup 2" C:\dev\t-skills-build
cd C:\dev\t-skills-build
npm ci --include=dev --include=optional --no-audit --no-fund
```

Перенос незакоммиченных правок в клон (из Git Bash):

```bash
cd "/c/Users/shugi/OneDrive/Рабочий стол/gallup 2"
git add -A -N .   # чтобы новые файлы попали в diff
git diff HEAD --binary -- . ':!scripts/*.sh' ':!*.xlsx' ':!.claude' > /c/dev/changes.patch
cd /c/dev/t-skills-build && git checkout -- . && git apply --whitespace=nowarn /c/dev/changes.patch
```

Либо коммитить в OneDrive-репо и делать `git pull` в клоне.

**Не коммитьте** `scripts/build-verified.sh`, `deploy-vps-v5.sh`,
`install-ci.sh`, `install-pnpm.sh`, `sites-env.sh`: в рабочем дереве у них
изменился только режим файла 100755 → 100644 (артефакт Windows). Вернуть:
`git checkout -- scripts/*.sh`.

---

## 8. Команды

В клоне вне OneDrive:

| Что | Команда |
|---|---|
| Юнит-тесты (279 шт., ~1 мин) | `npm test` |
| Один файл | `npx tsx --test tests/auth.test.ts` |
| Типы | `npx tsc --noEmit` |
| Линт | `npm run lint` |
| Мёртвый код | `npm run dead-code` (много старых находок вне PDF/паролей) |
| Сборка | `npm run build` → `dist/server`, `dist/client` |
| Локальный Worker | `npm start -- --port 8799` (нужны миграции, см. ниже) |
| E2E smoke (строит сам, ~3 мин; активную teen-версию берёт из миграций) | `npm run test:e2e` |
| Браузерные (Playwright) | `npm run test:browser` (нужен `npx playwright install chromium`) |
| Валидатор деплоя | `npm run deploy:config-check` (сейчас падает — см. §10) |
| Импорт аккаунтов с VPS | `node scripts/import-vps-accounts.mjs --db app.db --out vps-accounts.sql` |

Локальный Worker: dev-переменные через `--var`, например
`npm start -- --port 8799 --var APP_ENV:development --var ORBITA_ENV:development --var PUBLIC_SIGNUP_ENABLED:true --var TEEN_BANK_ENABLED:true --var AUTH_RATE_LIMIT_SECRET:local`.
Миграции для локальной D1 (`.wrangler/state`):

```bash
cat drizzle/0*.sql > ../migrations.sql
npx wrangler d1 execute DB --local --config dist/server/wrangler.json --persist-to .wrangler/state --file ../migrations.sql
```

На Windows работающий `npm start` блокирует `dist/` — остановите его перед
`npm run build`/`test:e2e`.

---

## 9. Деплой в прод (вручную)

**GitHub Actions не работает** (на 2026-12-11 задачи не стартуют: «account is
locked due to a billing issue»; на `main` — `startup_failure` с октября).
Вместо него — **локальный CI/CD** `scripts/ci/local-ci.mjs` (только node, git,
gh; запускать можно прямо из OneDrive-репозитория):

| Что | Команда |
|---|---|
| Проверить ветку/PR | `npm run ci:verify -- --ref pr:1` (или `--ref main`, `--ref <sha>`) |
| Следить за PR и main | `npm run ci:watch` (в отдельной вкладке терминала) |
| Деплой в прод | `npm run ci:deploy` (из `main`; ветку — с `--allow-branch`) |

- Рабочая копия — `C:\dev\t-skills-ci` (свой клон GitHub, `git clean` перед
  каждым прогоном, `npm ci` только при смене `package-lock.json`), логи —
  `C:\dev\t-skills-ci-logs\<время>-<sha>\`.
- Шаги: install → typecheck → unit → lint → build → bcc-local → auth-local → google-local → e2e →
  deploy-config (последний пока не блокирует — нет юр. значений).
- Результат пишется в GitHub как commit status `local-ci` и `local-ci/<шаг>`
  — видно в PR как проверки. Нужен `gh auth login`.
- `watch` берёт только PR из этого репозитория, **не из форков** (код PR
  исполняется на этой машине с доступом к wrangler).
- `deploy`: verify → `wrangler whoami` → ожидающие миграции D1 (показывает,
  печатает time-travel точку) → подтверждение вводом `deploy <sha>` →
  `wrangler deploy --message "local-cd <sha>"` → smoke прода → при провале
  smoke — **автоматический `wrangler rollback`** на прежнюю версию (миграции
  не откатываются). Статус `local-cd/production`. Флаг `--yes` пропускает
  подтверждение — агенту использовать только с явного согласия пользователя.
- Не автоматизировано: прохождение `/teen` и скачивание PDF в браузере.

`deploy-production.yml` требует ветку `main`, зелёный CI и Cloudflare
Access-токены — не используется. Ручной деплой (то же, что делает `ci:deploy`),
из клона вне OneDrive, только с явного согласия пользователя:

```bash
npx wrangler whoami                       # нужен вход в аккаунт сайта; иначе `npx wrangler login`
                                          # (OAuth: пользователь сам подтверждает в браузере)
npm run build
npx wrangler d1 migrations list DB --remote --config wrangler.jsonc --env production   # «No migrations to apply»?
npx wrangler d1 migrations apply DB --remote --config wrangler.jsonc --env production  # если есть новые
npx wrangler deploy --config wrangler.jsonc --env production
npx wrangler deployments status --config wrangler.jsonc --env production
```

- Wrangler **сам проверяет `secrets.required`**: если секрет из списка не
  задан, деплой отменяется (ничего не меняется).
- Секреты (только имена): `npx wrangler secret list --config wrangler.jsonc --env production`.
  Сейчас: `AUTH_RATE_LIMIT_SECRET`, `BCC_MAC_KEY`, `BCC_TERMINAL_ID`,
  `GOOGLE_CLIENT_SECRET`, `ORBITA_ADMIN_USER_IDS`, `ORBITA_INTERNAL_TOKEN`,
  `PDF_SIGNING_SECRET`, `RESEND_API_KEY` (проверено 2026-12-17).
- Секрет ставит пользователь сам (значения не должны проходить через агента):
  `npx wrangler secret put <NAME> --config wrangler.jsonc --env production`.
- После деплоя проверить: `/`, `/teen`, `/auth`, `/api/health` (200,
  `status: ok`), `/fonts/Roboto_400Regular.ttf` (200), `POST /api/teen/pdf`
  (404); пройти `/teen` до конца и скачать PDF (должен начинаться с `%PDF`).
- Чтение прод-БД (только SELECT, без персональных данных в выводе):
  `npx wrangler d1 execute DB --remote --config wrangler.jsonc --env production --json --command "SELECT count(*) FROM users"`.
- Перед любой записью в прод-БД — точка восстановления:
  `npx wrangler d1 time-travel info DB --config wrangler.jsonc --env production`.

---

## 10. Текущее состояние и открытые задачи (на 2026-12-17)

### Коротко
- Прод: версия `09a62c60` = коммит `dbf256b`. `main` впереди: `d1bc362`
  (оптимизации) **не задеплоен**.
- **Главная проблема:** взрослый тест платный, но банк не присылает NOTIFY,
  поэтому оплативший не получает доступ (п. 1).
- D1 прода: 10 пользователей, 0 заказов `PAID`, 8 `PAYMENT_PENDING`,
  таблица `products` пустая.

### Сделано
| Когда | Что | Коммиты |
|---|---|---|
| 12-11 | PDF и хеширование паролей перенесены в браузер, скрипт импорта с VPS | `0c73343`, `ee1c6e9` |
| 12-11 | Почта через Resend: домен Verified, письма доходят | `f604d69` |
| 12-11 | Подготовка BCC, локальный CI/CD вместо GitHub Actions, PR №1 слит в `main` | `7576c4c`, `e22d11a`, `e9d6247` |
| 12-11 | e2e берёт активную teen-версию из миграций | `510e15c` |
| 12-12 | Безопасность: захват аккаунта до регистрации, HTTP→HTTPS, `workers.dev` выключен, Next.js 16.5.1 | `9d51611` |
| 12-12 | Вход через Google (миграция `0029`), включён в проде, проверен пользователем | `b3596e5`, `ba0bda9` |
| 12-12 | Взрослый тест платный через BCC | `4c14fa3` |
| 12-12 | `/thank-you` показывает реальный статус заказа, а не всегда «оплачено» | `6c3e8a2` |
| 12-12 | В запросе BCC: `CLIENT_IP`, `M_INFO`, `LANG`, уникальный `MERCH_RN_ID` | `dbf256b` |
| 12-13 | Оптимизация teen-потока, общий CSRF-fetch, исправлена проверка кластеров Mercury | `d1bc362` |

Решение: база остаётся на D1, на Supabase не переходим (2026-12-12).

### 1) Оплата BCC: нет NOTIFY — блокер №1
Известно:
- Merchant ID `OPRPOST90040501`, TID `90040501` (видны в форме оплаты).
  Шлюз наш запрос принимает, значит подпись и MAC-ключ верные. Реально
  открывается `3dsecure.bcc.kz:5443/cgi-bin/cgi_link`.
- У банка есть минимальная сумма операции (значения — в переписке с банком);
  ниже неё приходит код 57.
- Две оплаты по 50 ₸ (заказы `700928325028`, `100069967966`) в банке прошли,
  но NOTIFY не пришёл: заказы `PAYMENT_PENDING`, доступ не выдан.
- Cloudflare Browser Integrity Check блокировал не-браузерные клиенты (403,
  код 1010). Для `/api/payments/webhook` он отключён правилом Configuration
  Rules «BCC payment webhook: allow bank server». Это не помогло: запросов
  банка нет и в Security → Events, то есть банк NOTIFY_URL не вызывает.
- Банк спросил, отправляли ли «данные на подключение notify»: похоже, notify
  включается у них отдельно. Данные отправлены в чат 2026-12-12; ответа на
  момент записи нет.
- Телефона и `billAddrLine1` в `M_INFO` нет, сайт их не собирает.

Дальше:
1. Получить ответ банка. Если нужна форма подключения — заполнить.
2. Если notify не включат — запрашивать статус самим (`TRTYPE=90`), нужна
   спецификация банка.
3. Сверить в кабинете банка **три заказа по 10 000 ₸** (два от 12-12, один от
   12-14): если деньги списаны, выдать доступ через `/admin` или вернуть.
   По двум оплатам 50 ₸ — то же.
4. После починки: оплата на небольшую сумму → `PAID` и доступ → возврат в
   кабинете банка → `REFUNDED`.

Пользователь 2026-12-12 решил оставить тест платным, несмотря на проблему.
Временная цена — строка в D1 `products` (`test_id='t-skills'`,
`amount_minor`); без неё 10 000 ₸. Если понадобится заново собрать MAC-ключ из
компонентов, пользователь сам запускает
`node scripts/bcc-set-secrets.mjs --terminal 90040501`.

### 2) Выкатить `d1bc362`
Прошло: типы, 279 тестов, сборка, bcc/auth/google-local, e2e; подбор профессий
совпал со старым кодом на 433 892 комбинациях. **Не проверено:** `/teen` в
браузере, а логика этой страницы переписана. Пройти тест до конца, скачать PDF,
затем `npm run ci:deploy` с согласия пользователя.

### 3) Сделать платным подростковый тест
Пользователь просил, не начато. Сейчас `/teen` анонимный и считается целиком в
браузере, поэтому нужны вход в аккаунт и проверка доступа на сервере. Имеет
смысл после п. 1.

### 4) Юридические документы и Google
- Черновик политики: `docs/legal/privacy-policy-draft.md`. Нужны реквизиты
  оператора от пользователя и проверка юриста; на `/privacy` пока заглушка.
- Google отклонил проверку бренда из-за этой заглушки, OAuth-приложение в
  режиме Testing (входят только тестовые пользователи). После публикации
  политики: Branding → «I have fixed», затем Publish app.
- `npm run deploy:config-check` не проходит: не заданы `SECURITY_CONTACT_EMAIL`,
  `SUPPORT_CONTACT`, `LEGAL_*`, `LEGAL_DOCUMENTS_APPROVED=false`. Последний
  прогон также показал `DEPLOY_CONFIG_EMAIL_FROM_MISSING`. В локальном CI этот
  шаг не блокирует. Значения юрлица не выдумывать.
- Открытый вопрос: требования РК о хранении персональных данных в стране (D1
  находится в Европе) — к юристу.

### 5) Вернуть старые аккаунты (с VPS)
Все аккаунты/тесты/отчёты до переезда — только в SQLite на старом VPS
(IP у владельца; Docker-том `vps_tskills-data` → `/data/app.db`; бэкапы
`/opt/t-skills-backups/*.tgz`, `~/t-skills-backups/app-pre-teen-20260926.db`).
У текущего пользователя SSH-доступа нет — нужен владелец сервера или хостинг.

1. Владелец на VPS:
   `docker run --rm -v vps_tskills-data:/data -v /root:/out ubuntu tar czf /out/tskills-data-export.tgz -C /data .`
   и скачать: `scp <user>@<vps-ip>:/root/tskills-data-export.tgz .`
   (логин может быть не `root`). Архив содержит ПДн и хеши — не пересылать по
   почте/мессенджерам.
2. Распаковать, взять `app.db` (+ `app.db-wal`/`-shm`, если есть — держать
   рядом).
3. `node scripts/import-vps-accounts.mjs --db app.db --out vps-accounts.sql`
   (только чтение исходника; печатает число строк по таблицам и число
   легаси-хешей). Скрипт: `INSERT OR IGNORE`, пропускает удалённых, пропускает
   пользователей, чей e-mail уже есть в D1, и строки без родителей по FK;
   повторный запуск ничего не меняет. Покрыт `tests/vps-account-import.test.ts`.
4. `npx wrangler d1 time-travel info DB …` → записать bookmark.
5. `npx wrangler d1 execute DB --remote --config wrangler.jsonc --env production --file vps-accounts.sql`
6. Проверить количества; удалить `vps-accounts.sql` и архив.
7. Перенесённые пользователи при входе получат «задайте новый пароль» →
   письмо сброса (почта работает).

Если VPS недоступен — снимки/бэкапы у хостинг-провайдера.

### 6) Безопасность и DNS — делает пользователь
- **Репозиторий GitHub публичный** — сделать приватным (в истории — IP VPS,
  личный e-mail, детали инфраструктуры).
- Cloudflare: **Always Use HTTPS** и **Rate limiting rule** на `/api/*`
  (иначе можно исчерпать дневные лимиты Free).
- 2FA на Cloudflare, GitHub, Resend.
- DNS: по две записи TXT у `resend._domainkey` и `_dmarc` (проверено
  2026-12-17). Удалить старый DKIM прежнего аккаунта Resend и лишний
  `_dmarc`, иначе письма могут попадать в спам.
- Старый VPS: закрыть SSH или выключить после переноса аккаунтов.

### 7) Второй администратор
Его e-mail в секрете `ORBITA_ADMIN_USER_IDS`; зарегистрировался ли он — не
проверено. Ему нужно зарегистрироваться самому и подтвердить e-mail по письму.
Вручную в БД почту подтверждать только если пользователь подтвердил, что
аккаунт создал именно этот человек: иначе админом станет тот, кто первым займёт
адрес.

### 8) Известные проблемы (не блокеры)
- `zod` 3.x: advisory про исчерпание памяти лечится только v4 (смягчено
  лимитами размера тела запроса).
- Нет `/.well-known/security.txt`.
- `BCC_eCommerce_TestCases_T-Skills.xlsx` (не в git) собран старой версией
  `scripts/run_bcc_test_cases.py`, которая без ответа шлюза писала «успех».
  Банк эти тест-кейсы принял, но как доказательство они ненадёжны.
- Образ `t-skills-mail:vps` не имеет исходников сборки в репозитории.
- README/RUNBOOKS/DEPLOYMENT_EVIDENCE описывают VPS как прод — устарело.
- Старые клиенты с закэшированным JS при входе получат 422 (нет
  `password_proof`) — решается обновлением страницы.

---

## 11. Правила работы

- Язык общения с пользователем — **русский**. Код, идентификаторы, коммиты — английский.
- **Деплой, запись в прод-БД, изменение секретов/DNS — только с явного
  согласия пользователя.** Чтение (status, secret list, SELECT count) — можно.
- Секреты и ключи никогда не печатать, не коммитить и не вводить за
  пользователя: `wrangler secret put` он выполняет сам.
- Не коммитить ПДн: e-mail админов, реальные адреса юрлица (пока не
  утверждены), дампы БД, `*.sql`-экспорт, архивы с VPS, `.xlsx` с тестами банка.
- Перед коммитом: `npx tsc --noEmit`, `npm test`, `npm run lint` в клоне вне OneDrive.
- Коммиты в стиле conventional commits (`fix(…)`, `feat(…)`, `docs(…)`).
- Не коммитить смену режима `scripts/*.sh`, `.claude/`, `node_modules/`.
- Не менять существующие ID версий тестов и не переписывать применённые миграции.
- Любую новую серверную нагрузку соотносить с лимитом 10 мс CPU (§3).
- Новые переменные окружения: добавить в `db/index.ts` (`OrbitaRuntimeEnv`),
  `.env.example`, `wrangler.jsonc` (vars или `secrets.required`) и, если это
  обязательное для прода значение, — в `scripts/validate-deployment-config.mjs`.
