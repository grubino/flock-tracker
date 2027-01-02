# Flock Tracker Systemd Services

## Sandboxed server (use this one)

The server runs as `flocktracker`, an account that cannot log in, inside a systemd sandbox: a read-only
system, no home directories, no Docker, and outbound connections only to PostgreSQL, Redis and the camera.
The ngrok tunnel, if used, runs as a second account that can reach only ngrok and the server. The AI worker,
if used, runs as a third, and is the only one that holds the OpenRouter key.

| What | Where |
|---|---|
| Code and Python environment (root's) | `/opt/flock-tracker` |
| Settings, certificate, firewall rules, tunnel config | `/etc/flock-tracker` |
| Uploads | `/var/lib/flock-tracker/uploads` |
| Services | `flock-tracker`, `flock-tracker-firewall`, `flock-tracker-ngrok`, `flock-tracker-ai`, `flock-tracker-ai-firewall`, `redis-flock-tracker` |

Read a script before running it with `sudo`.

### First time

```bash
cd frontend && npm install && npm run build && cd ..   # web pages; frontend/.env sets their server address
sudo scripts/install-server.sh                          # asks before switching from the old services
sudo scripts/check-server.sh                            # must say "All checks passed"
```

### Updating

```bash
cd frontend && npm run build && cd .. && sudo scripts/deploy.sh
```

`deploy.sh` installs exactly the library versions in `backend/requirements.lock`. To update them, build a
clean environment from `requirements.txt`, run the tests and `pip-audit`, and `pip freeze` into that file.

### Going back

Before an update, keep a copy of what is running:

```bash
sudo rm -rf /opt/flock-tracker.prev && sudo cp -a /opt/flock-tracker /opt/flock-tracker.prev
```

To return to it:

```bash
sudo systemctl stop flock-tracker
sudo systemctl disable --now flock-tracker-ai          # if installed; an older copy may not have it
sudo mv /opt/flock-tracker /opt/flock-tracker.bad
sudo mv /opt/flock-tracker.prev /opt/flock-tracker
sudo systemctl start flock-tracker
```

`scripts/rollback.sh` is older: it goes back to the services that ran from a home directory, and works only
while that checkout still has the code from before the sandbox.

### The tunnel

Use it only after the LAN server has run well for a few days.

1. In the ngrok dashboard turn on two-factor login. Install the agent: <https://ngrok.com/download/linux>.
2. Set new passwords for the admin and staff accounts (12 characters or more) and remove accounts you
   do not recognise. Old, short passwords keep working until changed.
3. `sudo scripts/setup-tunnel.sh`, then build the app as in [frontend/README.md](../frontend/README.md#android-app).
4. `sudo systemctl start flock-tracker-ngrok`, then `scripts/check-tunnel.sh <your domain>`. Also try the app
   on mobile data.
5. Only if everything passes: `sudo systemctl enable flock-tracker-ngrok`.

**Off switch:** `sudo systemctl disable --now flock-tracker-ngrok`. The LAN keeps working.

Through the tunnel there is no admin, registration, live video or web pages, and customer accounts are
refused.

### Day to day

```bash
sudo journalctl -u flock-tracker -f
sudo systemctl restart flock-tracker                 # after editing /etc/flock-tracker/flock-tracker.env
sudo systemctl reload flock-tracker-firewall         # after editing /etc/flock-tracker/firewall.nft
```

A new camera, or a camera with a new address, must be added to `firewall.nft`.

### AI: receipt reading and questions

Off until set up. A photographed receipt fills in an expense for you to check and save, and questions about
the farm's records can be asked in plain words. Both use DeepSeek V4.1 Flash through OpenRouter.

The server still cannot reach the internet. It queues the work, and `flock-tracker-ai` does it, running as
`flockai`, with its own firewall (localhost PostgreSQL, Redis and DNS, and public port 443) and two database
logins: one records what was read on a receipt, the other can only read the farm's records (not users,
customers, orders or camera settings).

1. At <https://openrouter.ai>: create a key with a credit limit, and in the privacy settings allow only
   zero-data-retention endpoints and leave logging off.
2. Update the server (`sudo scripts/deploy.sh`), then `sudo scripts/setup-ai.sh`, which asks for the key.
3. `sudo scripts/check-server.sh` must say "All checks passed".
4. Set `RECEIPT_UPLOADS_ENABLED=true` and `AGENT_ENABLED=true` in `/etc/flock-tracker/flock-tracker.env`,
   `sudo systemctl restart flock-tracker`, and build the web and Android apps with
   `VITE_RECEIPT_UPLOADS_ENABLED=true` and `VITE_AGENT_ENABLED=true`.

**Off switch:** `sudo systemctl disable --now flock-tracker-ai`, and set the two settings to `false`.

**What leaves the machine:** receipt pictures, shop names, the questions asked, the layout of the farm tables
and the rows a question looks up. The firewall limits the worker by port, not by site, so a compromised
worker could send what its database logins can read anywhere on port 443.

A new table is closed to the AI until it is added to both `backend/app/ai/questions.py` and
`systemd/ai-db-roles.sql`, and `setup-ai.sh` is run again.

The model can be changed with `AI_MODEL` in `/etc/flock-tracker/ai.env`. It must accept pictures, structured
output and tools, with zero data retention.

### Wave: sending expenses to the books

Off until set up. The admin's Wave page lists expenses paid from accounts Wave does not import (to review
and send) and those paid from accounts it does (to match by hand, never sent). Wave's API cannot read,
change or delete what is there, so later corrections are made in Wave; the page points them out.

The server still cannot reach the internet. It marks records as queued, and `flock-tracker-wave` sends them,
running as `flockwave`, with its own firewall (localhost PostgreSQL and DNS, and public port 443) and a
database login that sees only the `wave_*` tables.

1. In Wave's developer portal, create an app and a full access token. **It has the full rights of your Wave
   login, every business included.** Revoke it there if the machine is ever suspect.
2. `sudo scripts/backup-db.sh && sudo scripts/migrate.sh`, then `sudo scripts/deploy.sh`.
3. `sudo scripts/setup-wave.sh`, which asks for the token and which business to use.
4. `sudo scripts/check-server.sh` must say "All checks passed".
5. Add `WAVE_ENABLED=true` and `WAVE_START_DATE=YYYY-MM-DD` to `/etc/flock-tracker/flock-tracker.env`,
   `sudo systemctl restart flock-tracker`, build the web app with
   `VITE_WAVE_ENABLED=true` and deploy again. Rebuild the Android app too, for "Paid from".
6. On the Wave page: refresh from Wave, choose a Wave category for each of ours, and add the paying accounts.

Set the start date to the first day whose expenses are not in Wave yet.

**Off switch:** `sudo systemctl disable --now flock-tracker-wave`, and set `WAVE_ENABLED=false`.

## Old setup (development layout)

The rest of this page describes the earlier services, which run from a checkout in a home directory, the
backend as root. Do not expose them to the internet. `flock-tracker-backend` (and `flock-tracker-celery`,
if an earlier version installed it) must be stopped while the sandboxed server runs.

This directory also contains systemd service files to run those components on system startup.

### Services

1. **redis-flock-tracker.service** - Redis server (Docker container)
2. **flock-tracker-backend.service** - FastAPI backend server

## Prerequisites

- Ubuntu server with systemd
- Docker installed (for Redis)
- Python virtual environment at `/home/greg/.flock-tracker-python-env`
- PostgreSQL database running

## Installation

Run the installation script with sudo:

```bash
cd /home/greg/flock-tracker/systemd
sudo ./install-services.sh
```

This will:
- Copy service files to `/etc/systemd/system/`
- Reload systemd daemon
- Enable all services for automatic startup

## Starting Services

Start all services:

```bash
sudo systemctl start redis-flock-tracker
sudo systemctl start flock-tracker-backend
```

Or start all at once:

```bash
sudo systemctl start redis-flock-tracker flock-tracker-backend
```

## Checking Status

Check individual service status:

```bash
sudo systemctl status redis-flock-tracker
sudo systemctl status flock-tracker-backend
```

## Viewing Logs

View real-time logs:

```bash
# Redis logs
sudo journalctl -u redis-flock-tracker -f

# Backend logs
sudo journalctl -u flock-tracker-backend -f

```

View recent logs (last 100 lines):

```bash
sudo journalctl -u flock-tracker-backend -n 100
```

## Stopping Services

Stop all services:

```bash
sudo systemctl stop flock-tracker-backend
sudo systemctl stop redis-flock-tracker
```

## Restarting Services

Restart individual services:

```bash
sudo systemctl restart flock-tracker-backend
```

## Disabling Auto-Start

To prevent services from starting on boot:

```bash
sudo systemctl disable redis-flock-tracker
sudo systemctl disable flock-tracker-backend
```

## Configuration

### Backend

The service loads environment variables from `/home/greg/flock-tracker/.env`.
Edit that file to change configuration like database URL, ports, etc.

After changing `.env`, restart the service:

```bash
sudo systemctl restart flock-tracker-backend
```

## Service Dependencies

The services are configured with dependencies:

- **Backend** requires Redis and PostgreSQL
- Services will start in the correct order automatically

## Troubleshooting

### Service fails to start

Check the logs for errors:

```bash
sudo journalctl -u service-name -n 50
```

### Redis container issues

Check Docker containers:

```bash
docker ps -a
```

Remove stuck container:

```bash
docker rm -f redis-flock-tracker
sudo systemctl start redis-flock-tracker
```

### Permission issues

Ensure the `greg` user has permission to access all required directories:

```bash
ls -la /home/greg/flock-tracker/
ls -la /home/greg/.flock-tracker-python-env/
```

### Python environment issues

Verify Python environment:

```bash
/home/greg/.flock-tracker-python-env/bin/python --version
/home/greg/.flock-tracker-python-env/bin/pip list
```

## Uninstalling Services

To completely remove the services:

```bash
# Stop all services
sudo systemctl stop redis-flock-tracker flock-tracker-backend

# Disable services
sudo systemctl disable redis-flock-tracker flock-tracker-backend

# Remove service files
sudo rm /etc/systemd/system/redis-flock-tracker.service
sudo rm /etc/systemd/system/flock-tracker-backend.service

# Reload systemd
sudo systemctl daemon-reload
```

## Monitoring

Check if services are enabled for startup:

```bash
systemctl is-enabled redis-flock-tracker
systemctl is-enabled flock-tracker-backend
```

Check if services are running:

```bash
systemctl is-active redis-flock-tracker
systemctl is-active flock-tracker-backend
```

View all Flock Tracker services:

```bash
systemctl list-units "redis-flock-tracker*" "flock-tracker-*"
```
