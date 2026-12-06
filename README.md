# VaultDrop — TikTok Live Vault Boss, OBS Overlay & NZ IRD Admin Portal

Local-first Windows engine for interactive **VaultBoss** TikTok Live gift raids paired with a zero-cost **GitHub Pages** Admin Portal backed by **Supabase** Auth + Row Level Security.

- **`packages/shared`**: Shared TypeScript contracts, 5 vault tiers, NZ IRD accounting math (`Pacific/Auckland` tax year `1 Apr – 31 Mar`, rolling `NZ$60,000` GST threshold, `0.47` / `0.40` exchange yields), and RFC-4180 formula-safe CSV builders.
- **`apps/engine`**: Local Windows Node.js engine (SQLite WAL state & outbox, JSONL logs, TikTok Live / TikFinity / `[SIM]` Simulator adapters, `127.0.0.1:4100` OBS Canvas overlay + WebSocket, and Supabase background sync/command worker).
- **`apps/admin`**: Static React + Tailwind v4 SPA (`base: './'`) for Live Ops, Winner Fulfillment, NZ IRD Accounting & CSV Exports, and Gift Audit Log.

---

## 1. Prerequisites

- **Windows 10/11** with **Node.js 22+** (`node -v` >= `22.0.0`) and npm
- **Supabase** project (free tier works; Auth + Postgres + Realtime)
- **GitHub** repository (for GitHub Pages Admin Portal deployment)
- **OBS Studio** or **TikTok LIVE Studio**

---

## 2. Supabase Setup

1. **Apply the database migration:**
   - Open your Supabase project → **SQL Editor** (or use Supabase CLI) and run [`supabase/migrations/20261207000000_vaultdrop_init.sql`](supabase/migrations/20261207000000_vaultdrop_init.sql).
   - This creates all tables (`admin_users`, `vault_tiers`, `admin_settings`, `vault_runs`, `gift_events`, `winner_payouts`, `admin_commands`, `engine_heartbeats`, `engine_alerts`), enables strict RLS (`public.is_admin()`), adds `admin_commands` to `supabase_realtime`, and seeds the 5 default vault tiers + singleton `admin_settings` row (`id = 1`).
2. **Disable public signups:**
   - In Supabase Dashboard → **Authentication → Providers → Email** (and **Sign In / Providers** settings), disable **"Allow new users to sign up"** so only manually provisioned operators can log in.
3. **Create your admin user & allowlist UUID:**
   - In Supabase Dashboard → **Authentication → Users → Add user** (email + password, auto-confirm enabled).
   - Copy the new user's **UUID** and insert it into `public.admin_users`:
     ```sql
     INSERT INTO public.admin_users (user_id, email)
     VALUES ('<YOUR-AUTH-USER-UUID>', 'operator@example.com');
     ```

---

## 3. Local Windows Engine Setup

From the repository root in PowerShell:

1. **Install dependencies:**
   ```powershell
   npm install
   ```
2. **Create `.env` from `.env.example`:**
   ```powershell
   Copy-Item .env.example .env
   ```
3. **Edit `.env`** and fill in your credentials & ingestion mode:
   - `SUPABASE_URL` — Your Supabase Project URL (`https://<project-ref>.supabase.co`)
   - `SUPABASE_SERVICE_ROLE_KEY` — Your Supabase `service_role` secret key (**keep strictly in local `.env`; never put this in `apps/admin` or GitHub secrets**)
   - `TIKTOK_USERNAME` — Creator TikTok handle (without or with `@`, e.g. `yourcreatorhandle`) when using live mode
   - `ADAPTER_MODE` — One of:
     - `simulator` — Safe `[SIM]` sandbox (isolated from real IRD ledgers & Supabase sync)
     - `tiktok_connector` — Primary live TikTok gift stream via `tiktok-live-connector`
     - `tikfinity` — Local TikFinity WebSocket fallback (`TIKFINITY_WS_URL=ws://localhost:21213`)
4. **Build and run the engine:**
   - **Development mode (watch/tsx):**
     ```powershell
     npm run build --workspace=packages/shared
     npm run dev:engine
     ```
   - **Production build & start:**
     ```powershell
     npm run build
     npm run start:engine
     ```

> **Local durability:** All vault runs, gift events, payouts, and pending Supabase sync rows persist locally in `data/vaultdrop.db` (SQLite WAL) and rotating JSONL logs in `logs/`. If internet drops mid-stream, the overlay keeps running and queued events flush automatically when connectivity returns.

---

## 4. OBS Browser Source Setup (OBS Studio / TikTok LIVE Studio)

The local engine serves the transparent 9:16 canvas overlay strictly on loopback (`127.0.0.1:4100` by default).

1. In **OBS Studio** (or **TikTok LIVE Studio**), add a **Browser Source**:
   - **URL:** `http://127.0.0.1:4100/overlay` (append `?sfx=1` → `http://127.0.0.1:4100/overlay?sfx=1` to enable procedural Web Audio sound effects)
   - **Dimensions:** `1080 × 1920` (full vertical canvas; scales cleanly from the native `380 × 676` 9:16 stage) or `380 × 676`
   - **Recommended OBS options:** Check **"Shutdown source when not visible"** = off (keep active during stream) and leave custom CSS empty (`background: transparent` is built in).
2. **Verify local health telemetry:**
   - Open `http://127.0.0.1:4100/healthz` in a browser or PowerShell (`Invoke-RestMethod http://127.0.0.1:4100/healthz`) to inspect adapter connection status, active vault code/phase, outbox queue depth, connected overlay clients, and memory RSS.

---

## 5. GitHub Pages Admin Portal Deployment

The Admin Portal is a static Vite SPA (`apps/admin`, `base: './'`) authenticated via Supabase Auth + `public.admin_users` RLS. It uses **only** the public anon key.

1. In your GitHub repository → **Settings → Secrets and variables → Actions**, add two repository secrets:
   - `VITE_SUPABASE_URL` — Same Supabase Project URL (`https://<project-ref>.supabase.co`)
   - `VITE_SUPABASE_ANON_KEY` — Your Supabase **anon / public** key
2. In **Settings → Pages → Build and deployment**, set **Source** to **GitHub Actions**.
3. Push to `main` (or trigger **Deploy Admin Portal to GitHub Pages** manually via **Actions → Run workflow**).
   - Workflow file: [`.github/workflows/deploy-admin.yml`](.github/workflows/deploy-admin.yml) builds `@vaultdrop/shared` and `apps/admin`, then deploys `apps/admin/dist` via `actions/upload-pages-artifact@v3` and `actions/deploy-pages@v4`.

For local Admin Portal testing against Supabase:

```powershell
Copy-Item apps/admin/.env.example apps/admin/.env
# Fill VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in apps/admin/.env
npm run build --workspace=packages/shared
npm run dev --workspace=apps/admin
```

---

## Verification Commands

```powershell
npx vitest run
npm run build --workspace=packages/shared
npm run build:engine
npm run build:admin
```
