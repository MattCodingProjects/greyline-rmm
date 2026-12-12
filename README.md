# Greyline Monitor

Remote monitoring and management (RMM) platform built for Greyline Group's managed IT service. A Python agent on each endpoint streams telemetry to a Node.js server over Socket.IO, operators act on devices from a React dashboard, and every remote action passes through validation, rate limits, a kill switch, signature checks and a hash-chained audit log.

> Public snapshot of a private repository. Internal planning docs, runbooks and deployment details were removed, and personal and client details were replaced with placeholders.

## What it does

- **Live fleet telemetry:** agents report CPU, memory, swap, load and disk on a heartbeat; the dashboard shows per-device gauges, history charts, processes and installed apps.
- **Remote actions:** a fixed vocabulary of typed actions (kill process, restart service, flush DNS, restart Wi-Fi, app restart/cache/update, disk cleanup, IIS recycle, backup and restore, host isolation). Each type is allowlisted on the server and re-validated on the agent, which runs commands as argv lists with `shell=False`. `wait: true` returns the agent's result inline so an automated caller can reason about it.
- **Signed action provenance:** actions from the automation service, the WhatsApp bot and human operators can carry Ed25519 signatures. The server verifies them, rejects stale or replayed actions, and the agent re-verifies and fails closed on devices with enforcement switched on. Operator keys are non-extractable WebCrypto keys held in the browser.
- **Safety rails:** fleet, company or device kill switch for action dispatch; per-action rate limits; impact metadata (blast radius, reversibility) shown before high-impact actions; an append-only SHA-256 hash-chained audit log with a verify endpoint and optional anchoring to an external service.
- **Detection on the endpoint:** sustained resource-pressure detection, Windows Server health signals (stopped services, event log errors, IIS app pools, low disk), and ransomware detection using canary files plus a mass-change heuristic, with containment actions (host firewall isolation, kill process, release).
- **Endpoint backup:** per-client restic backups with snapshot listing, test restore and restore to staging, guarded so a restore cannot overwrite a backed-up source path.
- **Onboarding:** a self-installing Windows agent with a first-run GUI, one-time enrollment codes, per-device agent tokens (stored hashed), revocation and bootstrap-key rotation.
- **Security workspace:** ingest and LLM-assisted triage for Microsoft Defender EDR and Microsoft 365 email alerts, incident response runbooks and reports, security awareness training packs and a POPIA compliance report.

## Architecture

```
 Endpoints (Windows / macOS)            Linux server                     Browser
+---------------------------+        +---------------------------+     +-------------------+
| client-agent (Python)     | WSS    | server/ (Node, Express,   | API | dashboard/        |
|  telemetry, detection,    |<------>|  Socket.IO)               |<--->| (Vite, React, TS) |
|  action handler, backups  |        |  routes, authz, audit,    |     |  signs operator   |
+---------------------------+        |  provenance, kill switch  |     |  actions          |
                                     |  greyline.json (AES-GCM)  |     +-------------------+
                                     +-------------+-------------+
                                                   | HMAC-signed webhooks / REST
                                       triage + automation services, WhatsApp bot
```

- `server/`: Express REST API and Socket.IO hub. Agents and dashboards connect on separate auth paths. State lives in a single JSON file encrypted with AES-256-GCM.
- `client-agent/`: Python agent run as a LocalSystem service on Windows and a launchd daemon on macOS; built into a single executable with PyInstaller.
- `dashboard/`: operator console with MFA enrollment, action drawer and device, alert, customer, bot, security and software views.
- `install/backup/`: bash and Node scripts plus systemd units for off-site backup of the server database.

## Stack

- **Server:** Node.js, Express 4, Socket.IO 4, bcrypt, express-rate-limit, Nodemailer, Node `crypto` (AES-256-GCM, Ed25519, HMAC-SHA256).
- **Dashboard:** React 18, Vite, TypeScript, Tailwind CSS, Radix UI, Recharts, socket.io-client.
- **Agent:** Python 3, python-socketio, psutil, cryptography, python-nmap, pywin32/WMI on Windows, PyInstaller.
- **Backups:** restic to Cloudflare R2 (S3-compatible).

## How it ran in production

From the deployment configuration:

- Ubuntu 24.04 VPS (Hetzner). The Node server ran as a systemd service bound to `127.0.0.1:3001`.
- Caddy terminated TLS (Let's Encrypt), served the built dashboard as static files and reverse-proxied `/api` and `/socket.io` to the server. `app.set('trust proxy', 1)` matches the single proxy hop.
- The dashboard hostname sat behind Cloudflare Access; agents connected directly over WSS.
- Hourly restic backups of the encrypted DB to R2 ran from systemd timers, with a watchdog timer and a restore script. The host was hardened with ufw, CrowdSec, auditd and AIDE.

## Security notes

- Operator login: bcrypt with a constant-time path for unknown accounts, `httpOnly` + `SameSite=strict` session cookies, TOTP MFA enforced for admin and operator roles, tight rate limit on login routes.
- Route-level scope policy and per-tenant scoping on both REST and socket events.
- Server refuses to start with a weak or placeholder `DB_KEY`, or if an existing DB cannot be decrypted, so a bad key never overwrites real data with an empty store.
- Outbound alert webhooks are signed with HMAC-SHA256 (`x-greyline-signature`).
- Untrusted text sent to the LLM triage path goes through a prompt-safety layer.
- See `SECURITY.md` for the disclosure policy.

## Testing

| Suite | Framework | Test files | Run |
|---|---|---|---|
| Server | Vitest + Supertest | 191 | `cd server && npx vitest run` |
| Dashboard | Vitest + Testing Library (jsdom) | 103 | `cd dashboard && npx vitest run` |
| Agent | pytest | 44 | `cd client-agent && python -m pytest` |
| Backup scripts | bash (needs `restic`) | 8 | `install/backup/test/run-tests.sh` |

Canonical-encoding golden tests keep Ed25519 signing byte-identical across the browser, the Node server and the Python agent.

## Run it locally

```bash
# Server (port 3001). Run from server/ so dotenv finds server/.env
cd server
cp .env.example .env          # set DB_KEY and AGENT_KEY at minimum
npm install
node seed-admin.js            # prompts for the first admin account
npm run dev                   # or: npm start

# Dashboard (port 5173)
cd dashboard
cp .env.example .env          # VITE_SERVER_URL
npm install
npm run dev

# Agent
cd client-agent
cp .env.example .env          # SERVER_URL, AGENT_KEY
pip install -r requirements.txt
python agent.py
```

Server env vars (full list with comments in `server/.env.example`): `DB_KEY`, `AGENT_KEY`, `DASHBOARD_ORIGIN`, `PORT`, `BIND_HOST`, `SMTP_*`, `SECURITY_ALERT_EMAIL`, `ORCHESTRATOR_TOKEN`, `FIXIT_WEBHOOK_URL`, `FIXIT_WEBHOOK_SECRET`, `PSR_BASE_URL`, `PSR_API_KEY`, `PSR_PROVENANCE_KEYS`, `ENFORCE_ADMIN_MFA`, `ENFORCE_ENROLLMENT_CODES`, `LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL`. The agent allows plain `http://` only for localhost.
