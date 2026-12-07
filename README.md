# Meta Unified Studio

Node.js multi-account Meta Ads Manager workspace with Campaign Studio, Panel Control, Adset Analyzer, Ad Pusher, and Rules Auto-Pilot.

## Requirements
- **Node.js v20+** (zero `npm install` needed — uses Node built-in modules only).

## Setup (`.env`)
1. Copy `.env.example` to `.env`:
   ```bash
   cp .env.example .env
   ```
2. Fill in your `SESSION_SECRET`, admin credentials (`DEFAULT_ADMIN_USER`, `DEFAULT_USER_PASS`, `ADMIN_PIN`), Drive root IDs (`DRIVE_ROOT_AT`, `DRIVE_ROOT_MT`), and `META_ACCOUNTS_JSON` (or add accounts directly in **Settings (⚙️)** after signing in).

## Run Locally (Windows)
Double-click **`START_STUDIO.bat`**, or run:
```powershell
$env:TZ='Asia/Kolkata'; node server.js
```
Open **`http://localhost:3000`**.

## Run on Mac / Linux
```bash
TZ=Asia/Kolkata node server.js
```
Open **`http://localhost:3000`**.

## Security
- `.env`, `data/`, and `uploads/` are gitignored and never committed.
- Change `SESSION_SECRET`, `DEFAULT_USER_PASS`, and `ADMIN_PIN` before deploying to a shared server.
