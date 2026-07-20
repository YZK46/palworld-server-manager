# Web Deployment Guide

Deploy the Palworld Server Manager as a web application on a remote Linux VPS, accessed via browser. This mode removes the Electron desktop shell and runs the Next.js standalone server directly, behind a reverse proxy with HTTPS.

## Prerequisites

- **Node.js >= 22.5** (check with `node -v`)
- **git**
- **A Palworld dedicated server** already installed (or willing to install via SteamCMD through the manager)
- **Nginx or Caddy** (for HTTPS reverse proxy)
- **A domain name** (strongly recommended for HTTPS; an IP works but limits cookie security)

## Quick Start

### 1. Clone and build

```bash
git clone -b feature/web-deployment https://github.com/<your-user>/palworld-server-manager.git
cd palworld-server-manager
npm ci
npm run build:web
```

`npm run build:web` runs `next build` + `scripts/prepare-standalone.js`, producing the self-contained server in `dist-standalone/`.

### 2. Create a persistent data directory

The manager stores its database, SteamCMD, logs, backups, and session secret under one directory. Keep it **outside the project tree** so `git pull` and rebuilds don't touch your data.

```bash
mkdir -p /opt/palworld-manager-data
```

### 3. First run and admin password setup

```bash
PALWORLD_MANAGER_DATA_DIR=/opt/palworld-manager-data npm run start:web
```

Open `http://<VPS-IP>:4317` in your browser. You'll be redirected to `/login` and asked to set an admin password. This password gates all future access.

Press Ctrl+C to stop after setting the password.

### 4. Run as a systemd service

Create `/etc/systemd/system/palworld-manager.service`:

```ini
[Unit]
Description=Palworld Server Manager (web)
After=network.target

[Service]
Type=simple
User=<your-linux-user>
WorkingDirectory=/home/<your-linux-user>/palworld-server-manager
Environment=PALWORLD_MANAGER_DATA_DIR=/opt/palworld-manager-data
Environment=PORT=4317
Environment=HOSTNAME=127.0.0.1
ExecStart=/usr/bin/node scripts/start-web.js
Restart=on-failure
RestartSec=5
# Hardening
ProtectSystem=strict
ReadWritePaths=/opt/palworld-manager-data
PrivateTmp=true
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
```

Key points:
- `HOSTNAME=127.0.0.1` binds only to localhost. Nginx reverse-proxies from the public interface. This prevents direct internet access to port 4317.
- `ReadWritePaths` lets the service write to the data dir even with `ProtectSystem=strict`.
- Replace `<your-linux-user>` with the actual user that owns the Palworld server install.

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now palworld-manager
sudo systemctl status palworld-manager   # should show "active (running)"
```

### 5. Nginx reverse proxy + HTTPS

Install Nginx and Certbot:

```bash
sudo apt install nginx certbot python3-certbot-nginx
```

Create `/etc/nginx/sites-available/palworld-manager`:

```nginx
server {
    listen 80;
    server_name your-domain.com;

    # Allow large file uploads (mods, save archives can be 100MB+)
    client_max_body_size 500M;

    location / {
        proxy_pass http://127.0.0.1:4317;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # SSE (Server-Sent Events) for live log/chat streaming
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_buffering off;
        proxy_read_timeout 86400s;
    }
}
```

```bash
sudo ln -s /etc/nginx/sites-available/palworld-manager /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx

# Issue HTTPS certificate
sudo certbot --nginx -d your-domain.com
```

Without a domain, you can use a self-signed certificate (browsers will warn) or skip HTTPS, but **the login cookie will not be marked Secure** and may be sent over plain HTTP.

### 6. Firewall

```bash
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw allow 22/tcp   # SSH
sudo ufw enable
```

Port 4317 is not opened to the internet. Nginx listens on 443 and proxies to localhost:4317.

### 7. First browser visit

Open `https://your-domain.com` in a browser. You'll see the login page. Enter the admin password you set in step 3. You're in.

---

## Adopting an Existing Palworld Server

If you already have a Palworld dedicated server running on this machine (e.g. via systemd), you can have the manager take over its lifecycle.

**Do this during a maintenance window.** The manager will rewrite a few fields in `PalWorldSettings.ini` (ports, admin password, REST API config) when you adopt.

### Steps

1. **Stop your existing Palworld service:**
   ```bash
   sudo systemctl stop palworld-server   # or whatever your service is called
   ```

2. **Open the manager UI** and click "Add World" → "Use Existing Install".

3. **Enter the install path** (e.g. `~/palworld-server` or `/home/steam/PalworldServer`). The manager will detect `PalServer.sh` and validate the install.

4. **Set the ports to match your existing config:**
   - Game port, Query port, REST API port must match what your existing `PalWorldSettings.ini` had. The manager writes these into the INI on every start, so mismatches would cause the server to bind to different ports than players expect.

5. **Check "Keep existing admin password"** to preserve your current `AdminPassword` from the INI. This avoids breaking your REST API auth.

6. **Click "Add This Server"**. The manager registers the world profile. You can now start/stop/restart it from the web UI.

7. **Disable your old systemd service** (so it doesn't conflict):
   ```bash
   sudo systemctl disable --now palworld-server
   ```

8. **In the manager's Admin tab**, enable:
   - **Autostart** — the manager will start this world when it boots
   - **Crash Guard** — auto-restart on crash (default on)

9. **Update your systemd unit** for the manager (step 4 above) so `palworld-manager` starts at boot and is the sole process manager.

### Rollback

If something goes wrong:

```bash
# Stop the manager
sudo systemctl stop palworld-manager

# Re-enable and start your old service
sudo systemctl enable --now palworld-server
```

Your old INI and save files are untouched (the manager only rewrites a few network/auth fields).

---

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `PALWORLD_MANAGER_DATA_DIR` | `<project>/.data` | Where DB, SteamCMD, logs, backups, session secret live |
| `PORT` | `4317` | HTTP port for the web server |
| `HOSTNAME` | `0.0.0.0` | Bind address. Use `127.0.0.1` when behind a reverse proxy |
| `PALWORLD_SQLITE_BACKEND` | `wasm` | Forced to `wasm` by `start-web.js`. Do not change |
| `PALWORLD_APP_VERSION` | `package.json` version | Shown in the UI for update checks |

---

## Updating the Manager

```bash
cd palworld-server-manager
git pull
npm ci
npm run build:web
sudo systemctl restart palworld-manager
```

The data directory (`/opt/palworld-manager-data`) is untouched by rebuilds.

---

## Security Notes

- **Always use HTTPS** in production. The login cookie is `HttpOnly + SameSite=Strict`, but without `Secure` (HTTPS only), it can be intercepted over plain HTTP.
- The admin password is hashed with scrypt (N=16384, r=8, p=1). There is no rate limiting at the application level — put fail2ban in front of Nginx if you need brute-force protection.
- The session token is a signed (HMAC-SHA256) cookie with a 7-day expiry. Restarting the manager does not invalidate sessions (the signing key persists in a file).
- Port 4317 should never be exposed directly to the internet. Always proxy through Nginx.
- There is a single admin account. There are no user roles or multiple accounts.

---

## Docker (Optional, Not Yet Implemented)

A Dockerfile is not provided yet. The main blocker is that the manager spawns the Palworld game server as a child process, which requires the game binary, SteamCMD, and potentially Wine in the same container. This makes the image large and complex.

For now, run the manager directly on the host alongside the game server. Docker support may be added in a future version.
