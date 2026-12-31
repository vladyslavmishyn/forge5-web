# forge5-web

Registration and team portal for **Forge5**, the Five Colleges of Ohio hackathon at Kenyon.
Students register, form cross-discipline teams, request equipment, cast a peer vote and see results.
Organizers run the event phases and the equipment desk from an admin view.

- **Web:** React 19 + Vite + TypeScript (`web/`) — the approved design, ported class-for-class.
- **API:** Express 5 + PostgreSQL (`server/`), one Node process serves `/api/*` and the built SPA.
- **Shared:** `shared/constants.ts` (fields, skills, institutions, phases) used by both.

## Local setup

Requirements: Node 22+, PostgreSQL 14+.

```sh
npm install
createdb forge5                 # and `createdb forge5_test` for tests
cp .env.example .env            # then set ADMIN_PASSWORD (≥ 16 chars)
npm run dev                     # API on :3000 (tsx watch) + Vite on :5173 (proxies /api)
npm run seed:demo               # optional: the six demo projects from the mock
```

Open http://localhost:5173. Without Gmail OAuth or `SMTP_URL`, emails — including sign-in links — are printed to the
API console in development.

| Script | What it does |
|---|---|
| `npm run dev` | API + Vite dev servers |
| `npm run build` | Clean `dist/`, build the SPA to `dist/web`, compile the server to `dist/server`, copy migrations |
| `npm start` | Run the built server (`dist/server/src/index.js`, loads `.env` if present) |
| `npm run migrate` | Apply pending SQL migrations (also done automatically at startup) |
| `npm run seed:demo` | Dev only: insert demo projects/members if no projects exist (refuses in production) |
| `npm run typecheck` | Type-check web and server |

Migrations are plain SQL files in `server/migrations/NNN_name.sql`, applied in order at startup inside
a transaction under a Postgres advisory lock and recorded in `schema_migrations`.

## Environment variables

| Variable | Required | Default | Notes |
|---|---|---|---|
| `DATABASE_URL` | yes | — | `postgres://user:pass@host:5432/db` |
| `DATABASE_SSL` | no | `false` | `true` → TLS with certificate verification |
| `PORT` | no | `3000` | |
| `NODE_ENV` | no | — | `production` enables secure cookies, HSTS, required email configuration, stricter checks |
| `APP_URL` | prod | `http://localhost:5173` in dev | Public origin; used for email links and the CSRF Origin check |
| `TRUST_PROXY` | no | `0` | Reverse-proxy hops (Render/Heroku/nginx: `1`) so rate limits see the real client IP |
| `ADMIN_PASSWORD` | no | — | ≥ 16 chars. Unset/short → admin sign-in disabled (production refuses a short one) |
| `SMTP_URL` | alternative to Gmail | — | nodemailer URL, e.g. `smtps://user:pass@smtp.example.com:465` |
| `MAIL_FROM` | prod | `Forge5 <no-reply@localhost>` | From header |

## How sign-in works

Any email domain is welcome. Use a single email address without a display name.

There are no passwords for students. Registering creates the account and signs that browser in (30-day
session cookie). The confirmation email contains the rules and a link `APP_URL/signin#token=…` (valid 48 h)
that confirms the email and signs in on any device. "Email me a sign-in link" sends a 20-minute, single-use
link. The token lives in the URL fragment, so it never reaches server logs or `Referer`; the page redeems it
with a POST (mail scanners that prefetch GET links cannot burn it).

Under **Projects**, select **Request to join** to apply, or withdraw a pending request. Creators review applications in **Requests**. Approval adds the applicant to the roster and clears their other requests. Creators must stay until their teammates leave.

Only confirmed accounts can manage teams, request equipment or vote. Recover access by requesting a new sign-in link. Redeeming a link ends previous sessions and invalidates older links. Production requires HTTPS, MAIL_FROM and either [Kenyon Gmail OAuth](docs/kenyon-gmail.md) or SMTP_URL.

## Admin usage

Use **Organizer desk → Add participant** during registration or build after confirming the participant’s consent. The account is verified immediately without a confirmation email. The participant can request a normal sign-in link.

Creators can close or reopen new applications under **Projects → Requests**. Organizers can change **Accept new join requests** under **Teams → Edit**. Closing a team hides its open seats and blocks new applications. Existing requests can still be withdrawn or reviewed, and organizers can still assign members.

Under **Teams**, choose **New project** or **Edit** to manage project details, capacity, the roster and the creator who reviews applications. Only verified participants without another team can be added. Empty projects can be saved without a creator. Changes take effect together when you save during registration or build.

Under **Registrations → Edit → Team**, choose a project or **No team** and save. During registration and build, organizers can assign verified participants directly. Assignment clears pending applications. The first person assigned to an empty project becomes its creator. Removing the last member here keeps the project available for reassignment.

The organizer desk shows searchable registrations, teams, the latest 200 email attempts and equipment requests. It refreshes every 15 seconds while visible.

1. Go to `/admin` and enter `ADMIN_PASSWORD` (12-hour admin session, separate from any student session).
2. The header then shows the phase control: **1 · Register → 2 · Build → 3 · Vote → 4 · Results**.
   - Register/Build: registration, project creation, join requests, decisions, departures and equipment requests are open.
   - Vote: teams lock, each student casts up to 3 votes (not for their own team).
   - Results: the tally is revealed. Vote counts are never exposed before this phase.
3. The **Admin** tab lists equipment pick lists per team — **Print pick lists** prints them,
   **Mark returned** releases the stock. **Download registrations CSV** exports all registrations
   (formula-injection safe). **Admin sign-out** ends the admin session.

## Deploy

**Render (one click):** New → Blueprint → select this repo. `render.yaml` creates the web service and a
Postgres database, generates `ADMIN_PASSWORD`, and sets `TRUST_PROXY=1`. Then set `APP_URL` to the
service's public URL (and Gmail or SMTP settings) and redeploy.

**Docker:**

```sh
docker build -t forge5 .
docker run -p 3000:3000 \
  -e NODE_ENV=production -e APP_URL=https://forge5.example.com \
  -e DATABASE_URL=postgres://… -e ADMIN_PASSWORD=… -e SMTP_URL=… -e MAIL_FROM=… \
  -e TRUST_PROXY=1 forge5
```

Put it behind HTTPS (cookies are `Secure` in production). Migrations run on boot.

## Security notes

- Session and sign-in tokens are 256-bit random values; only SHA-256 hashes are stored.
- Cookies: `HttpOnly`, `SameSite=Lax`, `Secure` in production. Admin and student sessions use separate cookies.
- CSRF: every non-GET `/api` request must be `Content-Type: application/json` with an `Origin` equal to `APP_URL`.
- Strict CSP (no inline scripts or styles), HSTS in production, `Referrer-Policy: no-referrer`.
- `GET /api/state` is public and contains only project titles/pitches and member names + colleges — never
  emails, diet, skills, majors, verification status or votes.
- Rate limits per IP on the API, registration, sign-in links (also per email), link redemption and admin login.
- Logs never contain request bodies, cookies, tokens or email addresses (the dev-only console mailer excepted).

## Registration release checks

The event runs February 20, 2027 from 9 a.m. to 6 p.m. Eastern. Solo registrations and recruitment are open. Two confirmed members are required to order equipment, appear on the ballot and rank in results. Return equipment before dropping below two. The team action limit is 30 requests per confirmed account per minute. In-memory limits assume a single Node instance.

With Gmail or SMTP configured, the running API checks every minute for verified attendees during the 24 hours before the event. Each pass claims up to 20 reminders. Failed attempts retry after ten minutes. A crash after mail service acceptance but before PostgreSQL records delivery can cause a duplicate. Verify SMTPUTF8 support for international mailboxes.

1. Use an isolated database whose name ends in `_test`. Set both `DATABASE_URL` and `TEST_DATABASE_URL` to it. The test suite truncates data. Run `npm ci`, `npm run migrate`, `npm run typecheck`, `npm run build` and `npm test`. The SMTP test runs on loopback only.
2. Run [the restore drill](docs/backup-restore.md). Separately verify managed backup retention, recover a recent snapshot into an isolated database and compare registration and membership counts. Keep workers disconnected from restored data.
3. Before public registration, test the approved staging build over HTTPS with its own database, SMTP credentials, verified sender and authorized inboxes. Register with a personal address. Check the received confirmation, correct host and date, protected-action rejection before verification, successful redemption and rejected replay. Recover from another browser and check that the first session ends.
4. In an isolated staging test with only approved synthetic users, invoke `sendReminders` with an injected time inside the window. Confirm inbox delivery for verified users only and no repeat on a second run. Record timestamps and outcomes without tokens, addresses or credentials. Confirm the service can stay awake throughout the delivery window.
