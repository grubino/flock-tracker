# Flock Tracker Systemd Services

This directory contains systemd service files to run all Flock Tracker components on system startup.

## Services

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
