# Deploying Meta Unified Studio on Google Cloud (GCP)

## Recommended Architecture
Use **1 always-on GCP Compute Engine VM** (`e2-small` or `e2-medium`, Ubuntu 22.04/24.04) in **`asia-south1` (Mumbai)** with a persistent disk.
Why a single VM instead of Cloud Run:
- Keeps the **24/7 Rules Auto-Pilot** scheduler alive even when nobody has a browser tab open.
- Preserves **SSE live streams**, **shared per-account locks**, **per-account API call counters**, and `data/store.json` + `data/rules-store.json` across team members.

---

## Option 1: Direct Node + PM2 + Caddy (Fastest)
1. **Create VM** in GCP Console (`asia-south1-a`, Ubuntu 24.04 LTS, Allow HTTP & HTTPS traffic).
2. **SSH into the VM** and install Node.js 20, PM2, and Caddy:
   ```bash
   curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
   sudo apt-get install -y nodejs caddy
   sudo npm install -g pm2
   ```
3. **Upload `meta-studio/`** to `/opt/meta-studio`, copy `.env.example` to `.env`, and configure `SESSION_SECRET`, admin credentials, Drive root IDs, and `META_ACCOUNTS_JSON` (plus optional `GOOGLE_DRIVE_API_KEY`).
4. **Start with PM2** (keeps `TZ=Asia/Kolkata` and auto-restarts on reboot):
   ```bash
   cd /opt/meta-studio
   pm2 start ecosystem.config.js
   pm2 save
   pm2 startup
   ```
5. **Enable HTTPS** by updating `Caddyfile` with your domain and copying it to `/etc/caddy/Caddyfile`, then:
   ```bash
   sudo systemctl reload caddy
   ```

## Option 2: Docker Compose / Container on VM
```bash
docker build -t meta-unified-studio .
docker run -d --name meta-studio --restart unless-stopped \
  -p 127.0.0.1:3000:3000 \
  --env-file /opt/meta-studio/.env \
  -v /opt/meta-studio/data:/app/data \
  -v /opt/meta-studio/uploads:/app/uploads \
  meta-unified-studio
```

---

## First-Time Team Security Checklist
1. Open `https://your-domain` and sign in with the `DEFAULT_ADMIN_USER` / `DEFAULT_USER_PASS` configured in `.env`.
2. Open **Settings (⚙️) → Team & API Limits**:
   - Update your **Admin PIN** (`ADMIN_PIN` in `.env` or inside Settings).
   - Add unique team member accounts (`operator` / `admin` roles).
3. Verify the **API Call Counter** thresholds (`70%` warn / `85%` stop or hourly call cap).
