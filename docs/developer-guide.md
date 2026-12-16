# Developer guide

Everything technical about Novel Architect: the ways it can run, setting up accounts and cloud sync, the account server, building the Android app, the command-line tool, and the tests. For what the app does and how to use it, see the [README](../README.md).

- [Ways to run it](#ways-to-run-it)
- [Accounts and cloud sync for the website and the app](#accounts-and-cloud-sync-for-the-website-and-the-app)
- [Single-user local server](#single-user-local-server) and [account-based server](#account-based-server)
- [The Android app](#the-android-app) and [building it yourself](#build-the-android-app-yourself)
- [Generate a plan from the command line](#generate-a-plan-from-the-command-line)
- [Test](#test)
- [README screenshots](#readme-screenshots)
- [Project structure](#project-structure)
- [The planning method](#the-planning-method)

## Ways to run it

| | Where projects are stored | Accounts | Use it for |
|---|---|---|---|
| [Live demo](https://jonathanjiwu.github.io/novel_planner/) (GitHub Pages) | This browser (IndexedDB); with [accounts set up](#accounts-and-cloud-sync-for-the-website-and-the-app), the person's account | Optional: profiles in this browser, or accounts (email, Google, GitHub) through a free Supabase project | Trying the planner, or using it anywhere |
| [Android app](#the-android-app) | This phone; with accounts set up, the person's account (synced, and usable offline) | Same as the website | Planning anywhere, offline |
| `python web_app.py` | `novel_project.json` on your computer | None (single user) | Personal use on your own machine |
| `uvicorn app:app` | Your account (SQLite or Supabase); this browser until you sign in | Optional real accounts | Anything shared or used across devices |

### The website (GitHub Pages)

**Live website: [https://jonathanjiwu.github.io/novel_planner/](https://jonathanjiwu.github.io/novel_planner/)**

Anyone can start planning immediately; the project is saved in this browser. Signing in is optional: the live site uses this repository's Supabase project ([`web/supabase-config.json`](../web/supabase-config.json)), so an account keeps the project in sync across devices (see [Accounts and cloud sync](#accounts-and-cloud-sync-for-the-website-and-the-app)). With that file emptied, the site falls back to profiles kept in this browser only. **Print or save as PDF** opens the browser's print dialog with a print-ready version of the plan.

Projects saved by the first version of the demo are restored automatically (a backup copy stays in the browser's storage).

Publishing: pushes to `main` run [`deploy.yml`](../.github/workflows/deploy.yml), which runs the full test suite, builds the static site, deploys it to GitHub Pages, and smoke-tests the live URL. (Repository **Settings › Pages › Build and deployment** must be set to **GitHub Actions**.)

### Accounts and cloud sync for the website and the app

The website and the Android app can use a free [Supabase](https://supabase.com) project directly for accounts and storage; no server of ours runs anywhere. Without one (an empty `web/supabase-config.json`), they use profiles kept in the browser or on the phone. With it:

- Planning still starts without an account. Signing in (email and password, a sign-in link by email, Google, or GitHub) moves the work done so far into the account, as described for the account server.
- Each account has one project, kept in sync across devices. Every save carries the revision it was based on, so a device that fell behind is told and the writer chooses which version to keep.
- A copy stays on the device, so the project opens and keeps saving offline and syncs when the connection returns. Signing out removes that copy.
- In the Android app, Google and GitHub sign-in open in the phone's browser (providers do not allow signing in inside apps) and return to the app by the link `io.github.jonathanjiwu.novelarchitect://login-callback`.

Setting it up (about 15 minutes):

1. Create a project on the [Supabase free plan](https://supabase.com/pricing) (50,000 monthly active users and a 500 MB database; a free project pauses after a week without activity and is restarted from the dashboard).
2. In the **SQL Editor**, run [`supabase_schema.sql`](../supabase_schema.sql). It is safe to run again after upgrading; version 1.2 adds the `save_my_project` and `load_my_project` functions the website and app use.
3. Under **Authentication › URL Configuration**, set the Site URL to `https://jonathanjiwu.github.io/novel_planner/` and add these Redirect URLs: `https://jonathanjiwu.github.io/novel_planner/` and `io.github.jonathanjiwu.novelarchitect://login-callback`.
4. Email: Supabase's built-in email service only delivers to members of your Supabase organization's team, at most 2 emails an hour; anyone else who signs up or asks for a sign-in link is told the site can't send them email yet. To open email sign-up to everyone, add an SMTP service (for example Resend, Brevo, or Amazon SES, which have free tiers) under **Authentication › Emails › SMTP Settings**, and keep **Confirm email** on. Google and GitHub sign-in need no email at all.
5. To offer GitHub, create an OAuth App (GitHub **Settings › Developer settings › OAuth Apps**) with the callback URL `https://<project-ref>.supabase.co/auth/v1/callback`, then enter its client ID and secret under **Authentication › Sign In / Providers › GitHub**. For Google, create an OAuth client of type *Web application* in the Google Cloud console with the same redirect URI and enter it under **Google**.
6. From **Project Settings › API Keys**, copy the project URL and the **publishable** key (or the legacy `anon` key; never a secret or `service_role` key) into [`web/supabase-config.json`](../web/supabase-config.json):

   ```json
   {
     "supabase_url": "https://<project-ref>.supabase.co",
     "supabase_anon_key": "sb_publishable_...",
     "oauth_providers": "github,google"
   }
   ```

   Leave `oauth_providers` empty to show a button for each provider turned on in the Supabase dashboard (`google`, `github`, `apple`, `facebook`): turning one on later needs no change to the site or the app. Or list the ones to show, such as `"github,google"`. The publishable key is meant to be public: Row Level Security and the two database functions keep every account to its own project.
7. Push to `main`: the website redeploys with accounts on. Rebuild the APK (see [Build it yourself](#build-the-android-app-yourself)) so the app includes the same file.

### Single-user local server

```bash
python -m pip install -r requirements.txt
python web_app.py            # then open http://127.0.0.1:8000
```

The project is saved in `novel_project.json` (use `--project-file PATH` to choose another file). There are no accounts, so keep the server on `127.0.0.1`.

### Account-based server

```bash
python -m pip install -r requirements.txt
AUTH_REQUIRED=true python -m uvicorn app:app --host 127.0.0.1 --port 8000
```

With no Supabase settings, accounts and projects are stored in SQLite at `NOVEL_PLANNER_DB` (default `novel_planner.db` in the project folder). See [`.env.example`](../.env.example) for every setting.

Signing in is optional. Visitors plan right away with their project kept in their own browser, and the app offers sign-in at natural moments (after their first saved work, or after an export) without interrupting them. When they sign in, their work moves into the account: blank answers are filled, nothing in the account is overwritten, and any answer that differs is kept as tentative material to review. Visitors can also export; the server renders the project they send without storing it (rate-limited). `AUTH_REQUIRED=true` means the server stores projects only for signed-in accounts.

- Passwords are hashed with scrypt; sessions are signed tokens that can be revoked (signing out ends the session on the server).
- Failed logins and registrations are rate-limited.
- Every save carries the revision it was based on; a save from an outdated tab is rejected and the writer chooses which version to keep.
- Schema changes are applied by numbered migrations when the server starts. Before migrating an existing database, the server writes a backup next to it (`<database>.backup-v<old version>-<timestamp>`).

#### Administrators

Addresses listed in `ADMIN_EMAILS` can open **Database admin** to list projects (owner, title, last update) and delete them. With built-in accounts, those addresses cannot be registered from the website. Create them on the server instead:

```bash
python manage.py create-user you@example.com      # prompts for a password
python manage.py set-password you@example.com     # reset a password and sign out its sessions
python manage.py list-users
python manage.py backup                           # timestamped copy of the database
python manage.py migrate                          # apply migrations (also happens at startup)
```

#### Deploying to Render

[`render.yaml`](../render.yaml) describes the service: a persistent disk at `/var/data` for the SQLite database (persistent disks need a paid Render instance), `AUTH_REQUIRED=true`, and a generated `AUTH_SECRET`.

1. Create the service from `render.yaml` (Render **Blueprints**), then set `ADMIN_EMAILS`.
2. In the Render service, copy the **Deploy Hook** URL and add it to this GitHub repository as the Actions secret `RENDER_DEPLOY_HOOK_URL`.
3. Optionally add the repository variable `RENDER_SERVICE_URL` (for example `https://novel-architect.onrender.com`).
4. Open the Render **Shell** and create your administrator account with `python manage.py create-user`.

[`deploy-render.yml`](../.github/workflows/deploy-render.yml) then deploys every `main` commit that passed the tests. With `RENDER_SERVICE_URL` set, it waits until `/api/health` reports the new commit before reporting success. Without the secret, the workflow reports that nothing was deployed.

Behind Render's proxy all requests can appear to come from a few addresses, which makes the per-address login limits shared. If you know your proxy's address range, set uvicorn's `FORWARDED_ALLOW_IPS` so real client addresses are used.

#### Using Supabase instead of SQLite

1. Create a Supabase project and run [`supabase_schema.sql`](../supabase_schema.sql) in the SQL editor. The script is idempotent: run it again after upgrading Novel Architect (version 1.1 adds the `revision` column and its trigger; 1.2 adds the functions used by the website and the app without a server).
2. Configure Auth providers and redirect URLs; use a real SMTP provider for confirmation and magic-link emails. Keep **Confirm email** enabled, since administrator access is granted by email address.
3. For each OAuth provider, add `https://<project-ref>.supabase.co/auth/v1/callback` as the callback URL, and add `PUBLIC_APP_URL` under **Authentication › URL Configuration**.
4. Set `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` (server only), and `PUBLIC_APP_URL`.

Row Level Security limits each user to their own project; the admin page uses the service-role key on the server. The browser loads the Supabase client library only in this mode (pinned version with a Subresource Integrity hash). Tokens are verified with the project's JWKS (asymmetric signing keys).

Never place service-role keys, `AUTH_SECRET`, or SMTP credentials in the browser or commit them to the repository.

## The Android app

The released APK and its checksum are in [`releases/`](../releases/README.md); installing it is described in the README under [Get the Android app](../README.md#get-the-android-app).

### How the app behaves

- The same planner as the website, laid out for phones: a menu drawer for stages and settings, large type, finger-sized controls, and Android's Back button (it closes the editor, menu, or dialog, steps back through the pages you visited, then leaves the app).
- Works offline with no account and no server: nothing leaves the phone. Optional profiles (menu › **Profiles**) keep separate projects for people who share a phone. With [accounts set up](#accounts-and-cloud-sync-for-the-website-and-the-app), the menu offers **Sign in** instead (email, sign-in link, Google, GitHub), and the project syncs with the website and other devices while staying usable offline.
- Speaking and long writing: answer fields grow as you type, and **Speak or type your answer** (on the capture box, **Speak or type**) opens a full-screen space above the keyboard with the question and its guidance. Tap the keyboard's microphone (Gboard voice typing or Rambler, for example) and talk; your words are saved as they arrive, and **Next question** moves a round on without leaving that space.
- The screen stays on while the app is open, so the phone doesn't lock mid-thought (menu › **Screen** turns this off). This needs no permission, and it stops as soon as you leave the app or press the power button.
- Saving, page by page: each field is stored on the phone the moment you type it, and the project saves within half a second, at once when you change pages, when the app goes to the background, and before Back leaves the app. If Android stops the app before a save finishes, the next start restores what you typed (an older draft never overwrites newer work; it is kept as material to review).
- **Export writing plan** opens Android's save screen (Downloads, Drive, …); **Print or save as PDF** opens Android's print screen, which offers **Save as PDF**.
- Your work lives in the app's storage: uninstalling the app or clearing its storage deletes it, so export your plan regularly.

### Build the Android app yourself

The app is a [Capacitor](https://capacitorjs.com/) wrapper around `web/`, so it runs the same code as the website. You need Node 22, JDK 21, and the Android SDK (platform 36).

```bash
npm ci
npm run android:sync                    # copy web/ into android/
cd android && ./gradlew assembleDebug   # android/app/build/outputs/apk/debug/app-debug.apk
```

For a signed release, copy [`android/keystore.properties.example`](../android/keystore.properties.example) to `android/keystore.properties` (git-ignored) and fill it in, or set `NOVEL_ARCHITECT_KEYSTORE`, `NOVEL_ARCHITECT_KEYSTORE_PASSWORD`, `NOVEL_ARCHITECT_KEY_ALIAS`, and `NOVEL_ARCHITECT_KEY_PASSWORD`; then run `./gradlew assembleRelease`. Keep the keystore and its password safe and out of the repository: Android only installs an update over the app if it is signed with the same key.

[`android.yml`](../.github/workflows/android.yml) builds and lints the app for every change to `web/` or `android/` and uploads the debug APK as an artifact. To have it build a signed release APK as well, add the repository secrets `NOVEL_ARCHITECT_KEYSTORE_BASE64` (the keystore file, base64-encoded) and `NOVEL_ARCHITECT_KEYSTORE_PASSWORD`.

The native pieces are small: [`NovelArchitectPlugin.java`](../android/app/src/main/java/io/github/jonathanjiwu/novelarchitect/NovelArchitectPlugin.java) saves exported files, prints, and colors the system bars; `@capacitor/app` provides the Back button and pause events. `npm run android:assets` regenerates the launcher icons and splash screen from the mark in `web/favicon.svg`.

## Generate a plan from the command line

```bash
python novel_architect.py --demo --output novel_plan.md          # sample blueprint
python novel_architect.py --interactive --output my_novel_plan.md
```

## Test

```bash
python -m pip install -r requirements-dev.txt
python -m pytest -q                 # unit, API, database, export, and server tests

npm ci                              # browser tests (Playwright)
npx playwright install chromium
npm test                            # browser-logic unit tests + end-to-end journeys
```

The end-to-end suite starts real servers (local, account-based, and the static Pages build) and drives Chromium through the main journeys: autosave and reload, imports, conflicts between tabs, sign-in and sign-out, expired sessions, administration, exports, themes, and the phone layout. `tests/e2e/blueprint.test.mjs` covers idea fates, alternatives, the consistency checks, one question at a time, and the Master Blueprint page. Set `PYTHON` if your Python interpreter is not `python3`.

`tests/e2e/cloud.test.mjs` runs the website and the Android app with accounts turned on against [`tests/e2e/fake-supabase.mjs`](../tests/e2e/fake-supabase.mjs), a stand-in for Supabase's Auth and database API: signing up and in, Google/GitHub sign-in (completed and cancelled), sign-in and confirmation links, syncing and conflicts between two devices, privacy between accounts, expired sessions, offline use, and the Android app's browser sign-in. The database functions themselves are tested on PostgreSQL by `tests/test_supabase_schema.py`.

`tests/e2e/mobile.test.mjs` runs the static build (the files the Android app packages) on emulated phones (Pixel 7 and a 360 × 640 screen): text sizes and touch targets on every page, the menu drawer, long answers and the full-screen editor, answering by voice (dictation arrives the way voice keyboards send it, as compositions through Chromium's input-method interface, and must never be interrupted), keeping the screen on (with the browser's wake lock simulated), saving on page changes and when the app is hidden, recovery after the renderer is killed mid-save, and a full close-and-reopen with a persistent browser profile. With Capacitor's bridge simulated in the page, it also checks the Android Back button, pause saving, keeping the screen on, export through the save screen, and printing.

`tests/test_supabase_schema.py` applies the Supabase schema to a real PostgreSQL database when `NOVEL_PLANNER_TEST_POSTGRES_DSN` is set (CI provides one).

## README screenshots

The pictures in the README (`docs/images/`) are made by `npm run screenshots`. It serves the static build with accounts off, so it never reaches the live Supabase project, and loads an original sample novel, *The Salt Archive* ([`sample-novel.mjs`](../scripts/readme-screenshots/sample-novel.mjs)). It then takes the screenshots in Chromium, frames them ([`capture.mjs`](../scripts/readme-screenshots/capture.mjs)), and compresses them ([`compress.py`](../scripts/readme-screenshots/compress.py)). The top image comes in a light and a dark version, and the README shows the one that matches the reader's GitHub theme.

Run it after visible changes to the app, look over the images, and commit the ones that changed. It needs Playwright's Chromium (as for the browser tests) and Python with Pillow, which comes with `requirements.txt`; set `PYTHON` if your interpreter is not `python3`.

## Project structure

- [`novel_architect.py`](../novel_architect.py): planning model, question catalog, and command-line application
- [`planner_content.py`](../planner_content.py): stage guides and the question bank
- [`project_data.py`](../project_data.py): the project document format, limits, and validation
- [`exports.py`](../exports.py): the Master Blueprint as Markdown and PDF
- [`readiness.py`](../readiness.py): the Ready to Write Chapter One? assessment and the consistency checks' review state
- [`web_app.py`](../web_app.py): single-user local server
- [`app.py`](../app.py): production API (FastAPI)
- [`auth.py`](../auth.py), [`auth_store.py`](../auth_store.py): sessions, built-in accounts, migrations
- [`store.py`](../store.py): project storage (SQLite or Supabase)
- [`manage.py`](../manage.py): operator commands
- [`web/`](../web/): browser application (`app.js`, `planner-logic.js`, `styles.css`) and static data; also the Android app's content. [`web/supabase-config.json`](../web/supabase-config.json) turns on accounts; [`web/vendor/`](../web/vendor/) holds the Supabase client library
- [`android/`](../android/), [`capacitor.config.json`](../capacitor.config.json): the Android app (Capacitor project); [`releases/`](../releases/): the built APK
- [`scripts/android-assets.mjs`](../scripts/android-assets.mjs): generates the Android icons and splash screen
- [`scripts/readme-screenshots/`](../scripts/readme-screenshots/): makes the README screenshots in [`docs/images/`](images/)
- [`docs/`](./): this guide and the README images
- [`fonts/`](../fonts/): DejaVu Sans for PDF exports (see `fonts/LICENSE-DejaVu.txt`)
- [`tests/`](../tests/): Python tests; [`tests/js/`](../tests/js/) and [`tests/e2e/`](../tests/e2e/): browser tests

## The planning method

The planner follows [`readme.txt`](../readme.txt) as its blueprint: the five planning statuses (essential, important, optional, deferred, intentionally unknown) are explained in the app, and the project overview and every export end with a **Ready to Write Chapter One?** assessment and a pre-drafting checklist, built only from your own decisions.

The questions, stage guides, and blueprint parts live in [`planner_content.py`](../planner_content.py) and [`novel_architect.py`](../novel_architect.py); `python generate_static_assets.py` writes them to `web/*.json` for the browser, and a test keeps the two in step.
