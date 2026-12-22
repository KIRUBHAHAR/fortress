# Fortress v12.1 — 100% Freeware Phone Deployment Guide

## Total Monthly Cost: ₹0
- **UI Hosting:** GitHub Pages **or** Cloudflare Pages (Free forever)
- **Private Broker Bridge:** Cloudflare Workers Free Tier (100,000 req/day; terminal uses ~3,000/day)
- **Session Storage:** Cloudflare Workers KV Free Tier (100,000 reads/day, 1,000 writes/day)
- **Optional LLM Watchlist:** Hugging Face Free Serverless API (`HF_TOKEN` optional — dashboard runs 100% standalone without any LLM key!)

---

## Step 1: Host the Dashboard UI (GitHub Pages OR Cloudflare Pages)
1. Create a public GitHub repo named `fortress` (no secrets ever go into these files!).
2. Upload `index.html` and `test_connection.html` to the root of the repo.
3. **Option A (GitHub Pages):** Repo Settings → Pages → Deploy from branch `main`, `/ (root)` → Save. Your URL is `https://USERNAME.github.io/fortress/`.
4. **Option B (Cloudflare Pages — Recommended):** Cloudflare Dashboard → Workers & Pages → Create → Pages → Connect your `fortress` GitHub repo → Build command: *(blank)*, Output directory: `/` → Deploy. Your URL is `https://fortress.pages.dev`.

---

## Step 2: Deploy the Private Cloudflare Worker (`worker.js`)
1. Cloudflare Dashboard → Workers & Pages → Create Worker → name it `fortress-bridge` → Deploy.
2. Click **Edit Code** → replace all code with `worker.js` → Deploy.
3. Go to **Storage & Databases → Workers KV** → Create namespace `fortress-session`.
4. Open `fortress-bridge` → **Bindings** → Add KV namespace binding → Variable name: `SESSION` (exact) → select `fortress-session` → Save.

---

## Step 3: Add Encrypted Secrets in Cloudflare
Open `fortress-bridge` → **Settings → Variables and Secrets** → Add:

| Variable Name | Type | Value |
|---|---|---|
| `ANGEL_API_KEY` | Secret | Your Angel One SmartAPI Key |
| `ANGEL_CLIENT` | Secret | Your Angel One Client Code |
| `ANGEL_MPIN` | Secret | Your 4-digit Angel One MPIN |
| `ANGEL_TOTP_SECRET` | Secret | Your Base32 TOTP secret (text behind QR code) |
| `APP_PASS` | Secret | A new 20+ character random passphrase you create |
| `ALLOW_ORIGIN` | Text | `https://USERNAME.github.io` OR `https://fortress.pages.dev` (lowercase, no trailing slash, no `/fortress`) |
| `LLM_PROVIDER` | Text *(Optional)* | `hf` (default free) or `openai` |
| `HF_TOKEN` | Secret *(Optional)* | Your free Hugging Face token (leave blank to run 100% standalone!) |

Click **Deploy** after saving.

---

## Step 4: Verify Before Using
1. Open `test_connection.html` on your phone, enter your Worker URL + `APP_PASS`, and tap **Test Live Nifty 50 Quote**.
2. Confirm `OK — LIVE CONNECTED` with Exchange Time matching your phone clock.
3. Open `index.html` on your phone, connect once, download the daily Scrip Master (tap **Sync Master** once per morning on Wi-Fi), and paper-trade 100+ logged signals in the built-in Journal before risking live capital.
