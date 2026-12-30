# Flock Tracker Systemd Services

## Sandboxed server (use this one)

The server runs as `flocktracker`, an account that cannot log in, inside a systemd sandbox: a read-only
system, no home directories, no Docker, and outbound connections only to PostgreSQL, Redis and the camera.
The ngrok tunnel, if used, runs as a second account that can reach only ngrok and the server.

| What | Where |
|---|---|
| Code and Python environment (root's) | `/opt/flock-tracker` |
| Settings, certificate, firewall rules, tunnel config | `/etc/flock-tracker` |
| Uploads | `/var/lib/flock-tracker/uploads` |
| Services | `flock-tracker`, `flock-tracker-firewall`, `flock-tracker-ngrok`, `redis-flock-tracker` |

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

```bash
sudo scripts/rollback.sh
```

This restarts the old services from the old checkout with the old Python environment. It works only while
that checkout still has the old code, so update it after you are satisfied with the new server.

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

Through the tunnel there is no admin, registration, live video, AI query or web pages, and customer
accounts are refused.

### Day to day

```bash
sudo journalctl -u flock-tracker -f
sudo systemctl restart flock-tracker                 # after editing /etc/flock-tracker/flock-tracker.env
sudo systemctl reload flock-tracker-firewall         # after editing /etc/flock-tracker/firewall.nft
```

A new camera, or a camera with a new address, must be added to `firewall.nft`.

### Receipt scanning

Off: the app does not offer receipt uploads and the server refuses them. Stored receipts can still be
viewed. Turning it back on needs `RECEIPT_UPLOADS_ENABLED=true`, an app and web build with
`VITE_RECEIPT_UPLOADS_ENABLED=true`, and a sandboxed Celery worker with the libraries in
`requirements-ocr.txt`, which has not been written.

## Old setup (development layout)

The rest of this page describes the earlier services, which run from a checkout in a home directory, the
backend as root. Do not expose them to the internet. `flock-tracker-backend` and `flock-tracker-celery`
must be stopped while the sandboxed server runs.

This directory also contains systemd service files to run those components on system startup.

### Services

1. **redis-flock-tracker.service** - Redis server (Docker container)
2. **llama-server.service** - llama.cpp server for LLM inference
3. **flock-tracker-backend.service** - FastAPI backend server
4. **flock-tracker-celery.service** - Celery workers for async tasks

## Prerequisites

- Ubuntu server with systemd
- Docker installed (for Redis)
- Python virtual environment at `/home/greg/.flock-tracker-python-env`
- Models directory at `/home/greg/models`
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
sudo systemctl start llama-server
sudo systemctl start flock-tracker-backend
sudo systemctl start flock-tracker-celery
```

Or start all at once:

```bash
sudo systemctl start redis-flock-tracker llama-server flock-tracker-backend flock-tracker-celery
```

## Checking Status

Check individual service status:

```bash
sudo systemctl status redis-flock-tracker
sudo systemctl status llama-server
sudo systemctl status flock-tracker-backend
sudo systemctl status flock-tracker-celery
```

## Viewing Logs

View real-time logs:

```bash
# Redis logs
sudo journalctl -u redis-flock-tracker -f

# llama.cpp logs
sudo journalctl -u llama-server -f

# Backend logs
sudo journalctl -u flock-tracker-backend -f

# Celery logs
sudo journalctl -u flock-tracker-celery -f
```

View recent logs (last 100 lines):

```bash
sudo journalctl -u flock-tracker-backend -n 100
```

## Stopping Services

Stop all services:

```bash
sudo systemctl stop flock-tracker-celery
sudo systemctl stop flock-tracker-backend
sudo systemctl stop llama-server
sudo systemctl stop redis-flock-tracker
```

## Restarting Services

Restart individual services:

```bash
sudo systemctl restart flock-tracker-backend
sudo systemctl restart flock-tracker-celery
```

## Disabling Auto-Start

To prevent services from starting on boot:

```bash
sudo systemctl disable redis-flock-tracker
sudo systemctl disable llama-server
sudo systemctl disable flock-tracker-backend
sudo systemctl disable flock-tracker-celery
```

## Configuration

### llama-server.service

Edit the service file to change the model:

```bash
sudo nano /etc/systemd/system/llama-server.service
```

Change the `MODEL_FILE` environment variable:

```ini
Environment="MODEL_FILE=/home/greg/models/YourModel.gguf"
```

After editing, reload and restart:

```bash
sudo systemctl daemon-reload
sudo systemctl restart llama-server
```

### Backend and Celery

Both services load environment variables from `/home/greg/flock-tracker/.env`.
Edit that file to change configuration like database URL, ports, etc.

After changing `.env`, restart the services:

```bash
sudo systemctl restart flock-tracker-backend
sudo systemctl restart flock-tracker-celery
```

## Service Dependencies

The services are configured with dependencies:

- **Backend** requires Redis and PostgreSQL
- **Celery** requires Redis and optionally llama-server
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
ls -la /home/greg/models/
```

### Python environment issues

Verify Python environment:

```bash
/home/greg/.flock-tracker-python-env/bin/python --version
/home/greg/.flock-tracker-python-env/bin/pip list | grep celery
```

## Uninstalling Services

To completely remove the services:

```bash
# Stop all services
sudo systemctl stop redis-flock-tracker llama-server flock-tracker-backend flock-tracker-celery

# Disable services
sudo systemctl disable redis-flock-tracker llama-server flock-tracker-backend flock-tracker-celery

# Remove service files
sudo rm /etc/systemd/system/redis-flock-tracker.service
sudo rm /etc/systemd/system/llama-server.service
sudo rm /etc/systemd/system/flock-tracker-backend.service
sudo rm /etc/systemd/system/flock-tracker-celery.service

# Reload systemd
sudo systemctl daemon-reload
```

## Monitoring

Check if services are enabled for startup:

```bash
systemctl is-enabled redis-flock-tracker
systemctl is-enabled llama-server
systemctl is-enabled flock-tracker-backend
systemctl is-enabled flock-tracker-celery
```

Check if services are running:

```bash
systemctl is-active redis-flock-tracker
systemctl is-active llama-server
systemctl is-active flock-tracker-backend
systemctl is-active flock-tracker-celery
```

View all Flock Tracker services:

```bash
systemctl list-units "redis-flock-tracker*" "llama-server*" "flock-tracker-*"
```
