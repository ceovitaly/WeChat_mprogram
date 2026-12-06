# 2Night Beta 5.0

- Work only in this `v5/` directory. Original Beta files and all Alpha files are read-only sources. The original Beta worktrees contain user changes; never reset or stage them.
- `apps/admin` and `apps/guest` are independently openable Mini Programs with their original AppIDs; both share *production* CloudBase. Do not deploy, authenticate to cloud, modify production, upload Preview or publish. Run only local builds and tests authorized for the current accepted stage.
- Payments, callback, merchant credentials, CHECKIN_SECRET and QR cryptography are protected. Never commit secrets, local private configs or data exports. Stage explicit paths and scan staged changes with Gitleaks.
- Read `docs/PROGRESS.md` before resuming; record real results and blockers after each phase. Maintain one implementation of each reusable rule; keep WeChat OpenID and the unique 2Night QR, ticket, Counter and reporting rules.
- A source-only Git push is not a deployment. Do not enable database cleanup or incompatible schema changes in the shared environment. Test and staged rollout require owner consent.
- For any third-party source, verify license and pin version/SHA in `docs/THIRD_PARTY_NOTICES.md` before copying. Keep third-party licenses and do not install dependencies without review.

## FILE OPERATIONS FIRST — постоянное правило
- Приоритет: KEEP → COPY → IMPORT → EXTRACT → PATCH → MERGE → GENERATE. Не генерировать заново существующий файл или готовый стандартный компонент; новый код писать лишь когда подходящего решения нет. Для небольших изменений — точечный patch.
- «Копировать код» означает физически переносить содержимое существующих файлов, а не воспроизводить его моделью. Использовать `cp`, `rsync`, `git clone/worktree/archive/show`, `shutil.copy/copytree`; для повторяющихся замен — автоматизированные `sed`/Python, затем проверка diff. Не переписывать целый файл ради нескольких строк.
- Open Source: проверить лицензию и совместимость, клонировать донорский репозиторий в отдельную локальную директорию (не в рабочие приложения), найти нужный исходный файл, физически скопировать и лишь затем точечно адаптировать импорты, зависимости, API, конфигурацию и стили. Полностью подходящий файл оставлять без изменений; функцию извлекать программно из исходника, не перепечатывать. Указать версию/SHA и уведомления об авторстве; не запускать непроверенные сторонние скрипты.
- Tencent TDesign и TDesign Starter Retail: использовать реальные готовые компоненты/страницы, а не генерировать визуальные аналоги. При переносе Alpha → V5 копировать/перемещать файлы или извлекать функции и выполнять автоматизированный рефакторинг; Alpha остаётся только для чтения.
- Экономить контекст: поиск и выборочное чтение вместо загрузки всего репозитория; команды и скрипты для механики, модель — для решений, интеграции и проверки. Продолжать независимые задачи при локальных блокерах.

## Stage gate
- Follow `MASTER_EXECUTION_PLAN.md`: finish only the current stage, safely push `beta-5` to `ceovitaly/WeChat_mprogram`, then stop for independent acceptance. Do not begin the next stage without owner confirmation.
- Stage 1 changes instructions and tooling documentation only. `origin` points to a different repository; use the approved repository URL explicitly without changing remotes or other branches.
