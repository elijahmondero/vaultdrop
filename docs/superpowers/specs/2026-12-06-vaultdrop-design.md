# VaultDrop — System & Product Design Specification

**Date:** 2026-12-06  
**Project Directory:** `C:\projects\vaultdrop`  
**Canonical Visual & Mechanics Reference:** [vaultdrop_prototype_from_remote.html](file:///C:/Projects/vaultdrop/vaultdrop_prototype_from_remote.html)  
**Status:** Ready for Approval (builder check completed & synced with recovered remote prototype)

---

## 1. Intent & Why

VaultDrop is a self-funding **TikTok Live interactive boss-vault game** streamed from a Windows PC (OBS / TikTok LIVE Studio). Streamers and viewers team up and compete by sending gifts to crack a shared Boss Vault for two headline rewards:
- **MVP Prize** (highest total damage at the end of the **Overtime Snipe War**)
- **Final Blow Prize** (the exact last hitter who drops Vault HP to `0`)

The flagship Tier 5 vault pairs a **TTU Banner (44,999 coins)** for MVP with a **Whale (2,150 coins)** for Final Blow, plus a `4,851`-coin community networking gifting budget (`netCoins`) for visiting and gifting participating creators. Winners claim their drops live in their own TikTok stream (*"DM us when you go LIVE to claim your drop!"*).

**Why it exists:**
- **Launch phase:** Give smaller creators and viewers a genuine, transparent opportunity to win high-tier gifts like a TikTok Universe (TTU) by pooling together—running safely self-funded even if early net profit is modest.
- **Scale phase:** Progressively scale vault tiers, Overtime Snipe War volume, and operating margins into a reliable, **after-tax profitable** New Zealand creator business with clean **IRD-ready accounting** and verifiable payout proof.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
1. **Clean 9:16 OBS Overlay:** 60fps Canvas 2D overlay served locally on the streaming PC with zero backend controls, zero accounting figures, and zero credentials exposed on stream—faithfully preserving the look, 2-ring crowd scaling, and effects in [vaultdrop_prototype_from_remote.html](file:///C:/Projects/vaultdrop/vaultdrop_prototype_from_remote.html).
2. **Scaling Self-Funding Economy:** Configurable 5-tier reward ladder (`Galaxy → Whale Diving → Interstellar → Lion → TTU Global Banner`) where every tier's HP guarantees self-funding before cracking, and all **Overtime Snipe War** gifts are pure profit margin.
3. **Separate Hosted Admin Portal:** Auth-protected web portal (GitHub Pages + Supabase) accessible from PC or phone to monitor stream reliability, manage live vault controls, track winner & community gift fulfillment (`Pending → Gifted → Verified`), audit every gift, and export IRD accounting CSVs.
4. **True After-Tax NZ IRD Accounting:** Track gross TikTok rewards (NZD), coin swap cost (supporting `In-App Exchange 470 / $5 USD (0.47)` and `Cashout + NZ 15% GST 400 / $5 USD (0.40)`), actual verified payout expenses, pre-tax net cash reserve, configurable NZ marginal income tax + ACC levy set-aside, true after-tax profit, and rolling 12-month turnover against the `NZ$60,000` GST threshold.
5. **High Reliability & Observability:** Zero lost gift or winner records during internet blips, OBS reloads, or PC restarts; live visibility into TikTok connection state, Supabase sync lag, and error alerts.

### Non-Goals
- **No automated gift-sending bots:** Prizes are always gifted manually by the host inside TikTok (avoiding ToS/ban risk), then marked `Gifted` and `Verified` in the Admin Portal.
- **No public viewer accounts or web login:** Viewers participate solely through TikTok Live gifts and likes.
- **No direct IRD API filing:** Produces audit-grade CSV ledgers and tax reserve estimates, not formal tax filings or legal advice.
- **No mobile-only cloud streaming in v1:** Streaming runs from this Windows PC alongside OBS; cloud-hosted TikTok ingestion is out of scope for v1.

### Anti-Goals (Unacceptable Failures)
- **Information leakage on stream:** Any accounting numbers, admin UI, Supabase keys, or raw error logs appearing on the OBS Browser Source.
- **Gift combo double-counting:** Counting TikTok gift streak ticks multiple times, corrupting HP, awarding the wrong MVP/Final Blow, or inflating IRD revenue.
- **Silent data loss:** Dropping a vault crack, winner record, or gift event if Wi-Fi flickers or the local app restarts.
- **Simulated data polluting accounting:** Test/simulator gifts leaking into real IRD CSVs, GST turnover, or real winner payout queues—or accidentally damaging/cracking an active live vault.
- **Accidental under-funded vaults:** Allowing a tier to go live without surfacing if its HP + exchange yield produces negative margin.

---

## 3. Architectural Approaches Considered

1. **Approach A (Selected): Local Node Engine + Hosted Admin Portal (GitHub Pages + Supabase)**
   - Local Node.js service on the streaming Windows PC ingests TikTok Live events, runs the authoritative game engine backed by local SQLite (WAL), serves the clean 9:16 OBS Browser Source over `localhost`, and reliably syncs all audit/accounting records to Supabase via an outbox worker.
   - A separate static Admin Portal hosted on GitHub Pages connects directly to Supabase (Auth + RLS) for accounting, winner fulfillment, observability, and remote stream controls.
   - *Trade-offs:* `$0/mo` hosting (GitHub Pages + Supabase free tier), sub-5ms OBS rendering latency, survives offline blips without losing state or audit data, zero secrets in OBS, accessible from phone anytime. Requires starting one local command (`npm start`) when going live.

2. **Approach B (Rejected): TikFinity Desktop Bridge + Pure Static Frontend (GitHub Pages + Supabase)**
   - Uses third-party TikFinity app for TikTok ingestion; hosted OBS overlay writes directly to Supabase.
   - *Trade-offs:* Less backend code, but ties core streaming to a third-party app, forces the OBS browser source to hold live Supabase write credentials, and lacks local write-ahead persistence if OBS refreshes mid-battle.

3. **Approach C (Rejected): Local-Only All-in-One App + Scheduled Supabase Backup**
   - Runs overlay and admin UI strictly on `localhost` with periodic cloud backups.
   - *Trade-offs:* Simpler auth, but cannot check accounting or mark winner deliveries from a separate hosted portal when away from the streaming PC.

**Decision:** **Approach A** selected by the user, with explicit focus on **reliability and observability**.

---

## 4. System Architecture

```text
┌──────────────────────────────────────────────────────────────────────┐
│                   WINDOWS STREAMING PC (LOCAL)                       │
│                                                                      │
│  TikTok Live Room ──► Gift Ingestion Adapter                         │
│                        ├─ Primary: tiktok-live-connector             │
│                        ├─ Fallback: TikFinity WS (localhost:21213)   │
│                        └─ Sandbox: Built-in Simulator (isolated)     │
│                               │                                      │
│                               ▼                                      │
│                    Authoritative Game Engine                         │
│          (Live Slot + Isolated Sandbox Slot, Combo Dedup,            │
│           Active → 3:00 Overtime Snipe War → Celebrate)              │
│                       │                  │                           │
│           sync write  │                  │ WS push (<5ms)            │
│                       ▼                  ▼                           │
│            Local SQLite (WAL)     Local HTTP/WS Server               │
│            + sync_outbox          http://127.0.0.1:4100/overlay      │
│                       │                  │                           │
│       Outbox Worker   │                  ▼                           │
│       (retry+backoff) │           OBS Browser Source (9:16)          │
│       + Heartbeat 10s │           [PURE GAME UI ONLY]                │
└───────────────────────┼──────────────────────────────────────────────┘
                        │ HTTPS (service_role key in local .env only)
                        ▼
┌──────────────────────────────────────────────────────────────────────┐
│                       SUPABASE (HOSTED BACKEND)                      │
│  Postgres + RLS │ Auth (Admin Only) │ Realtime (admin_commands)      │
└───────────────────────▲──────────────────────────────────────────────┘
                        │ HTTPS + JWT (Admin login via Supabase Auth)
                        ▼
┌──────────────────────────────────────────────────────────────────────┐
│               GITHUB PAGES (HOSTED ADMIN PORTAL SPA)                 │
│  • Live Health & Observability   • Winner & Network Gift Tracker     │
│  • NZ Self-Funding & IRD Ledger  • Gift Audit Log & Remote Controls  │
└──────────────────────────────────────────────────────────────────────┘
```

### 4.1 Local Stream Engine (Windows PC)
- **Runtime:** Node.js (v20+) + TypeScript (builder's call for shared types across engine, overlay, and admin portal).
- **Local HTTP/WS Server (`127.0.0.1:4100`, strictly loopback-bound):**
  - `GET /overlay` — Serves the 60fps 9:16 Canvas 2D OBS Browser Source. Zero Supabase URLs/keys, zero admin UI, zero accounting data.
  - `WS /ws/overlay` — Sends full authoritative state snapshot on connect, then low-latency events (`gift_hit`, `like_update`, `frenzy_start`, `overtime_start`, `vault_finalized`, `skin_changed`, `verified_drop`, `vault_reset`).
  - `GET /healthz` — Local JSON observability endpoint (TikTok adapter state, SQLite health, outbox queue depth, last Supabase sync timestamp, uptime, active slot/vault ID, memory).
- **TikTok Ingestion Layer (Pluggable Adapter Interface):**
  - **Primary (`tiktok-live-connector`):** Connects by TikTok `@username`, auto-reconnects with exponential backoff (`2s → 5s → 15s → 30s` cap), emits normalized `GiftEvent` and `LikeEvent`.
  - **Fallback (`tikfinity-ws`):** Connects to TikFinity local WebSocket (`ws://localhost:21213`) if TikTok signing breaks temporarily—switchable via `.env` or Admin command without changing game logic.
  - **Simulator (`simulator`):** Built-in single-gift, Auto-Crowd Sim, 100-Player TTU Rush, and +250 Likes generator.
- **Strict Live vs. Sandbox Slot Isolation *(Design Call)*:**
  - The engine maintains two completely isolated run slots: a **`live` slot** (`is_simulated = false`) and a **`sandbox` slot** (`is_simulated = true`).
  - Switching to `simulator` adapter pauses and preserves any in-progress `live` vault run intact in SQLite; OBS displays the `sandbox` run (with a subtle `[TEST]` badge only in simulator mode).
  - `simulate_gift` admin commands are **rejected** while the active adapter is live (`tiktok_connector` / `tikfinity`), making it impossible for test hits to pollute IRD totals or crack a live vault.
- **Combo / Streak Deduplication (Critical Correctness Rule):**
  - TikTok fires incremental `gift` ticks during combos (`giftType === 1`, `repeatCount` rising `1 → 2 → ... → N`, ending with `repeatEnd === true`).
  - The engine tracks active streaks by `(tiktokUserId, giftId, streakKey)` and computes `deltaCount = Math.max(0, repeatCount - lastCount)`.
  - Only `deltaCount > 0` deals damage and creates an immutable `gift_events` row (with deterministic `idempotency_key`), animating live while making double-counting impossible.
- **Local SQLite Persistence (`data/vaultdrop.db`, WAL mode):**
  - Commits every gift, state transition, and outbox row inside a single synchronous transaction **before** broadcasting to OBS.
  - On crash/restart, hydrates active `live` run, raider totals, and timers from SQLite so OBS recovers exact HP, phase, and leaderboard within 1 second.

### 4.2 Supabase Backend & Data Model

All tables enforce **Row-Level Security (RLS)**. The `anon` role has **zero** table policies. Only authenticated users listed in `admin_users` can read/write from the Admin Portal. The local engine writes with `SUPABASE_SERVICE_ROLE_KEY` (stored strictly in local `.env`, gitignored).

#### Core Tables
1. **`admin_users`**: `user_id (uuid PK)`, `email`, `created_at` — Explicit allowlist of admin accounts (single owner initially; public signups disabled in Supabase Auth).
2. **`vault_tiers`**: `id (text PK)`, `sort_order`, `name`, `prize_name`, `mvp_coins`, `final_name`, `final_coins`, `net_coins`, `target_hp`, `is_active`, `updated_at`.
3. **`admin_settings`** (singleton `id = 1`):
   - `nzd_per_usd` (numeric, default `1.86`)
   - `exchange_yield_mode` (`inapp | cashout_gst`, default `inapp`)
   - `exchange_yield_rate` (numeric: `0.47` for In-App `470 / $5 USD`, `0.40` for Cashout + NZ 15% GST `400 / $5 USD`)
   - `nz_marginal_tax_rate` (numeric, default `0.33`)
   - `nz_acc_levy_rate` (numeric, default `0.016`)
   - `active_skin` (`christmas | newyear | cyber`, default `christmas`)
   - `active_tier_id` (text, default `galaxy` for launch or `ttu`)
   - `overtime_duration_sec` (integer, default `180` — 3:00 Overtime Snipe War in production; configurable down to `15` in simulator)
   - `celebrate_duration_sec` (integer, default `6`)
   - `auto_rollover_next_vault` (boolean, default `true` — toggleable to require manual `Start Next Vault` gate)
   - `allow_same_user_double_win` (boolean, default `true` — configurable per user preference)
4. **`vault_runs`**:
   - `id (uuid PK)`, `vault_code (text, e.g. VD-001)`, `tier_id`, `tier_snapshot (jsonb)`, `status` (`active | overtime | celebrate | completed | archived`), `is_simulated (boolean)`
   - `target_hp`, `damage_dealt`, `overtime_coins`
   - `mvp_handle`, `mvp_user_id`, `mvp_damage`
   - `final_blow_handle`, `final_blow_user_id`, `final_blow_gift_name`, `final_blow_coins`
   - `fx_nzd_per_usd_snapshot`, `exchange_yield_snapshot`, `tax_rate_snapshot` (frozen at finalization/archive so historical vault summaries never drift)
   - `started_at`, `cracked_at` (when HP hit 0 & Overtime began), `finalized_at` (when Overtime ended & MVP locked), `archived_at`
5. **`gift_events`** (immutable append-only audit log):
   - `id (uuid PK)`, `idempotency_key (text UNIQUE)`, `vault_run_id (uuid FK)`
   - `tiktok_user_id`, `handle`, `gift_id`, `gift_name`, `delta_count`, `unit_coins`, `total_coins`
   - `phase` (`active | overtime`), `is_simulated (boolean)`, `source` (`tiktok_connector | tikfinity | simulator`)
   - `fx_nzd_per_usd_snapshot` (frozen at ingest time so period income & GST turnover stay exact even for uncracked or cross-midnight vaults) *(Design Call)*
   - `occurred_at`, `synced_at`
6. **`winner_payouts`** (fulfillment & IRD deductible expense proof):
   - `id (uuid PK)`, `vault_run_id (uuid FK)`, `role` (`mvp | final_blow | network_bonus`)
   - `winner_handle`, `winner_tiktok_id`, `prize_gift_name`, `prize_coins`
   - `status` (`pending | gifted | verified | void`)
   - `est_swap_usd`, `est_swap_nzd`, `actual_swap_usd`, `actual_swap_nzd`
   - `proof_note` (text — e.g., recipient live room, VOD timestamp, gift confirmation note)
   - `created_at`, `gifted_at`, `verified_at`, `updated_by`
7. **`admin_commands`** (remote control queue):
   - `id (uuid PK)`, `command_type` (`swap_skin | queue_tier | reset_vault | start_next_vault | broadcast_verified_drop | switch_adapter | simulate_gift`), `payload (jsonb)`
   - `status` (`pending | applied | failed`), `error_message`, `created_at`, `applied_at`
8. **`engine_heartbeats`** & **`engine_alerts`** (observability):
   - `engine_heartbeats`: `engine_id (text PK)`, `tiktok_status` (`connected | connecting | reconnecting | disconnected | simulator`), `tiktok_username`, `adapter_mode`, `active_vault_run_id`, `unsynced_outbox_count`, `events_last_min`, `reconnect_count`, `last_gift_at`, `local_uptime_sec`, `app_version`, `updated_at`.
   - `engine_alerts`: `id (uuid PK)`, `severity` (`info | warn | error`), `category` (`tiktok | supabase | game | accounting`), `message`, `context (jsonb)`, `acknowledged (boolean)`, `created_at`.

### 4.3 Hosted Admin Portal (GitHub Pages)
Static SPA deployed to GitHub Pages (Vite + React + TypeScript — builder's call). Connects via public `anon` key + **Supabase Auth login** (RLS enforces admin-only access).

Four core views:
1. **Live Ops & Observability:**
   - Traffic-light health header: Local Engine Heartbeat (green `<20s`, amber `20–45s`, red `>45s`/offline), TikTok Listener state, Outbox Sync Queue depth, Events/min, Reconnect count.
   - Live Vault Monitor (current phase `Active / Overtime Snipe War / Celebrate`, HP or Overtime countdown, top 5 raiders) + remote controls (swap seasonal skin live with zero HP loss, queue next tier, switch adapter, start next vault, safe reset—archiving partial real runs instead of deleting them—and sandbox simulator controls when in simulator mode).
   - Live Alert Feed (`engine_alerts`) with acknowledge actions.
2. **Winner & Network Gift Fulfillment:**
   - Filterable queue (`Pending`, `Gifted`, `Verified`, `Void`, `All`; excludes simulated runs by default).
   - Auto-populated with `mvp` and `final_blow` payouts when a vault finalizes, plus a **`+ Add Network/Bonus Gift`** button so you can log community networking drops funded out of `netCoins` against the same vault run *(Design Call)*.
   - **Mark Gifted:** records `gifted_at`, optional `actual_swap_usd`/`actual_swap_nzd` override, and `proof_note`.
   - **Verify & Broadcast:** marks `verified` and optionally dispatches `broadcast_verified_drop` to add `✅ VERIFIED DROP: @handle won ...` to the live OBS ticker.
   - **Void:** marks `void` (with reason) so unfulfilled/disqualified payouts are cleanly excluded from IRD deductible expenses *(Design Call)*.
3. **NZ Self-Funding & IRD Accounting:**
   - Period filter: Active Vault, Today, This Month, **NZ Tax Year (1 Apr – 31 Mar)**, Custom Range. Strictly excludes `is_simulated = true`.
   - **IRD Accounting Attribution Rules *(Design Call)*:**
     - **Gross Income** is attributed by `gift_events.occurred_at` using each gift's frozen `fx_nzd_per_usd_snapshot` (so active, partial, and cross-midnight/31 Mar vaults are never missed in period totals or GST turnover).
     - **Realized Deductible Prize Expenses** strictly sum **non-void `winner_payouts`** (`mvp` + `final_blow` + logged `network_bonus`), attributed by `gifted_at` (using `actual_swap_nzd` when gifted, or `est_swap_nzd` on `created_at` only in live *projected* preview while `pending`). Unspent `netCoins` planning budget is NOT deducted as an IRD expense unless actually gifted and logged—preventing any mismatch between the P&L CSV and Expense Proof CSV.
   - KPI breakdown:
     - `Coins In (Main / OT)`
     - `Gross Creator Rewards (USD & NZD)`
     - `Prize Budget vs. Actual Payout Cost (USD & NZD)`
     - `Pre-Tax Net Cash Reserve (NZD)`
     - `Estimated NZ Income Tax + ACC Reserve (NZD)` (`max(0, pre_tax_net) × (marginal_rate + acc_rate)`)
     - **`Estimated After-Tax Profit (NZD)`**
     - **Rolling 12-Month Gross Turnover vs. `NZ$60,000` GST Threshold** meter (amber at 75%, red at 90%).
   - **Tier Margin Calculator:** Shows every tier's break-even HP, projected pre-tax reserve, and after-tax profit under current FX, Exchange Yield, and NZ tax bracket—highlighting negative margins in red.
   - **IRD CSV Exports:**
     1. *Vault Run P&L Summary CSV* (per-vault Main/OT coins, gross NZD, realized non-void payout cost, net reserve, est. tax & after-tax profit)
     2. *Winner & Network Prize Expense Proof CSV* (all non-void `winner_payouts` with `@handle`, role, gift, coin cost, swap NZD cost, `gifted_at`, and `proof_note`)
     3. *Itemized Gift Income Audit CSV* (every real `gift_event` with timestamp, `@handle`, coins, phase, and FX snapshot)
4. **Gift Audit Log:**
   - Searchable, paginated read-only ledger of `gift_events` (by `@handle`, vault run, date, phase, real vs. simulated) for resolving viewer disputes.

---

## 5. Game Mechanics & Scaling Reward Economics

### 5.1 Self-Funding Formula (Matching Recovered Prototype)
- **Creator gross revenue:** `gross_usd = (main_coins + overtime_coins) × $0.005` (`gross_nzd = gross_usd × nzd_per_usd`)
- **Exchange yield options:**
  - `In-App Exchange (470 / $5 USD)` → `yieldRate = 0.47` (`94 coins / $1 USD`, `2.128x` break-even)
  - `Cashout + NZ 15% GST (400 / $5 USD)` → `yieldRate = 0.40` (`80 coins / $1 USD`, `2.500x` break-even)
- **Funding cost to swap `coins_owed`:** `cost_usd = coins_owed / (yieldRate × 200)` (`cost_nzd = cost_usd × nzd_per_usd`)
- **Pre-tax net cash reserve:** `pre_tax_nzd = gross_nzd - cost_nzd`
- **After-tax profit:** `after_tax_nzd = pre_tax_nzd - max(0, pre_tax_nzd) × (nz_marginal_tax_rate + nz_acc_levy_rate)`

### 5.2 Exact 5-Tier Scaling Ladder (Recovered from Prototype)
*(Shown at default `1.86` NZD/USD, `In-App Exchange 0.47`, `33%` income tax + `1.6%` ACC; configurable in Admin Portal)*

| Tier | Vault Name | MVP Prize | Final Blow | Network Budget (`netCoins`) | Total Coins Budget | Break-Even HP | Default Target HP | Pre-Tax Reserve at Crack | Est. After-Tax at Crack |
| :--- | :--- | :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| **1** | Galaxy Vault | Galaxy (`1,000`) | Cap (`99`) | `60` | `1,159` | `2,466` | **`2,600`** | `+NZ$1.25` | `+NZ$0.82` |
| **2** | Whale Vault | Whale Diving (`2,150`) | Sunglasses (`199`) | `150` | `2,499` | `5,317` | **`5,600`** | `+NZ$2.63` | `+NZ$1.72` |
| **3** | Interstellar Vault | Interstellar (`10,000`) | Money Gun (`500`) | `800` | `11,300` | `24,043` | **`26,000`** | `+NZ$18.20` | `+NZ$11.90` |
| **4** | Lion Vault | Lion (`29,999`) | Galaxy (`1,000`) | `2,500` | `33,499` | `71,274` | **`78,000`** | `+NZ$62.55` | `+NZ$40.91` |
| **5** | **TTU Vault** | **TTU Banner (`44,999`)** | **Whale (`2,150`)** | `4,851` | **`52,000`** | `110,638` | **`123,000`** | **`+NZ$114.96`** | **`+NZ$75.18`** |

*Note: Base HP intentionally keeps Tiers 1–2 near break-even at launch to maximize crack frequency and build trust, while **Overtime Snipe War** coins on every tier and higher Tiers 3–5 drive scalable after-tax profit. If switching to `Cashout + NZ 15% GST (0.40)`, the Margin Calculator immediately flags tiers whose HP needs raising above `2.5x`.*

### 5.3 Core Gameplay Loop (Recovered 3-Phase State Machine)
1. **`active` Phase (Boss Raid):**
   - `1 Coin = 1 DMG` against `target_hp`.
   - **Dynamic 2-Ring Crowd Stage (capped at 20 on stage for locked 60fps):**
     - `crowdScale` auto-scales: `1–4 raiders → 122%`, `5–6 → 110%`, `7–12 → 92%`, `13–18 → 78%`, `19+ → 70%`.
     - **Inner Ring:** Top 6 leaders (when `<=12` raiders) or Top 8 leaders (when `>12`) by total DMG.
     - **Outer Ring:** Up to 12 most recently active non-inner raiders.
     - Logarithmic avatar radius growth (`15–30px × crowdScale`), gold aura + crown for `#1`, cyan aura for `>=500` DMG.
   - **Spotlights & Community Hype:**
     - `#1` takeover triggers `👑 NEW #1 THRONE: @handle! Dethroned @prev...`.
     - Gifts `>=99` coins trigger `🔥 @handle sent Gift! +X DMG • Go follow @handle!` (cross-promotion for participating creators).
     - **Free Likes Frenzy:** Every `1,000` likes triggers `6s` **Community Frenzy** (`3.2x` seasonal particle speed + boss aura pulse; zero free HP damage so economics stay exact).
   - **Live Theme Swapping:** Swapping `🎄 Xmas` / `🎆 NYE` / `⚡ Cyber` changes visuals live with zero HP or state loss.
2. **`overtime` Phase (`🔥 OVERTIME SNIPE WAR` — 3:00 in production, 15s in simulator):**
   - Triggered the instant `damage_dealt >= target_hp`.
   - **Final Blow is immediately locked** to the exact hitter who cracked the vault; overflow coins roll into `overtime_coins`.
   - **MVP (`#1`) remains LIVE and stealable** throughout the 3:00 countdown—creating a high-tension bidding war where **100% of Overtime coins are pure extra margin**.
   - Deterministic tie-breaker: first raider to reach a tied damage total holds `#1`.
3. **`celebrate` Phase (`🎉 VAULT OPENED!`, ~6s):**
   - Triggered when Overtime reaches `0.0s`: locks final `mvp`, creates `winner_payouts` rows (`mvp` + `final_blow`), freezes `vault_runs` snapshots, appends to Verified Drop ticker, and displays MVP + Final Blow winners with `"DM us when you go LIVE to claim your drop! 🎁"`.
   - When `celebrate` ends, either auto-spawns the next vault (respecting any queued tier change) or pauses for manual `Start Next Vault` depending on `admin_settings.auto_rollover_next_vault`.

---

## 6. Reliability & Observability Design

1. **SQLite WAL + Outbox Pattern (Zero Data Loss):**
   - Local engine writes every `gift_event`, `vault_run` update, and `winner_payout` to local SQLite (`WAL` mode) inside a single synchronous transaction alongside a `sync_outbox` record.
   - Async Sync Worker batches outbox entries to Supabase using idempotent upserts (`ON CONFLICT (idempotency_key) DO NOTHING`).
   - Survives Wi-Fi drops and Supabase hiccups with exponential backoff (`1s → 2s → 4s → ... → 60s`) while OBS runs at an uninterrupted 60fps.
2. **Crash & OBS Reload Recovery:**
   - OBS browser source reload immediately receives the full authoritative state snapshot over `WS /ws/overlay`.
   - Local engine restart reloads the active `live` vault, raider totals, and remaining Overtime timer from SQLite and resumes draining `sync_outbox`.
3. **Command Delivery Resilience:**
   - Local engine subscribes to `admin_commands` via Supabase Realtime **and** polls `status = 'pending'` every 5 seconds as a fallback so remote controls never silently fail.
4. **Structured Observability:**
   - **Local JSONL Logs:** Daily rotated structured logs at `C:\projects\vaultdrop\logs\vaultdrop-YYYY-MM-DD.jsonl` (connections, combo deltas, sync latencies, errors).
   - **Local `/healthz`:** Instant JSON check on loopback.
   - **Cloud Heartbeat & Alerts:** 10s heartbeat to `engine_heartbeats` + alert rows in `engine_alerts` on TikTok disconnect, `unsynced_outbox_count > 10`, or repeated sync failures—surfaced live in the Admin Portal.
   - **Dead-Man Switch Banner:** Admin Portal flags `Local Engine Offline` whenever `now() - heartbeat.updated_at > 45s`.

---

## 7. Security & Secret Handling

- **Local `.env` (gitignored):** Holds `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `TIKTOK_USERNAME`, and optional `TIKFINITY_WS_URL`. Never bundled into OBS overlay or GitHub Pages.
- **GitHub Pages Build:** Contains only `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`. All tables locked behind Supabase Auth + RLS (`admin_users` allowlist).
- **OBS Loopback Binding:** Local HTTP/WS server binds strictly to `127.0.0.1` so devices on the local network cannot reach it.

---

## 8. Left to the Builder (Implementation Discretion)

- Exact monorepo folder structure inside `C:\projects\vaultdrop` (`packages/shared`, `apps/engine`, `apps/admin`, `supabase/migrations`).
- SQLite driver choice (`better-sqlite3` vs. Node 22 built-in `node:sqlite`) and Supabase JS client version.
- GitHub Actions workflow setup for GitHub Pages deployment.
- Admin Portal visual component styling & charting library, provided all 4 views, traffic-light observability header, Tier Margin Calculator, and 3 IRD CSV exports are included.
- Visual polish & refactoring of the OBS Canvas 2D renderer from [vaultdrop_prototype_from_remote.html](file:///C:/Projects/vaultdrop/vaultdrop_prototype_from_remote.html) into clean TypeScript modules while preserving locked 60fps performance and all visual elements.
