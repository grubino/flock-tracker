#!/bin/bash
set -e

# Install Flock Tracker systemd services
# This script installs and enables all services to run on system startup

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SERVICE_FILES=(
    "redis-flock-tracker.service"
    "llama-server.service"
    "flock-tracker-backend.service"
    "flock-tracker-celery.service"
)

echo "Installing Flock Tracker systemd services..."
echo "============================================="
echo

# Check if running with sudo
if [ "$EUID" -ne 0 ]; then
    echo "Error: This script must be run with sudo"
    echo "Usage: sudo ./install-services.sh"
    exit 1
fi

# These are the old services. They conflict with the sandboxed server and would start in its place.
if systemctl is-enabled --quiet flock-tracker 2> /dev/null; then
    echo "The sandboxed server (flock-tracker) is installed, so this would undo it." >&2
    echo "To update it: sudo scripts/deploy.sh. To go back to the old setup: sudo scripts/rollback.sh" >&2
    exit 1
fi

# Copy service files to systemd directory
for service in "${SERVICE_FILES[@]}"; do
    echo "Installing $service..."
    cp "$SCRIPT_DIR/$service" "/etc/systemd/system/$service"
    chmod 644 "/etc/systemd/system/$service"
done

# Reload systemd daemon
echo
echo "Reloading systemd daemon..."
systemctl daemon-reload

# Enable services
echo
echo "Enabling services for startup..."
for service in "${SERVICE_FILES[@]}"; do
    echo "  Enabling $service"
    systemctl enable "$service"
done

echo
echo "============================================="
echo "Installation complete!"
echo
echo "Services installed and enabled:"
for service in "${SERVICE_FILES[@]}"; do
    echo "  - $service"
done

echo
echo "To start all services now:"
echo "  sudo systemctl start redis-flock-tracker"
echo "  sudo systemctl start llama-server"
echo "  sudo systemctl start flock-tracker-backend"
echo "  sudo systemctl start flock-tracker-celery"
echo
echo "Or start all at once:"
echo "  sudo systemctl start redis-flock-tracker llama-server flock-tracker-backend flock-tracker-celery"
echo
echo "To check status:"
echo "  sudo systemctl status redis-flock-tracker"
echo "  sudo systemctl status llama-server"
echo "  sudo systemctl status flock-tracker-backend"
echo "  sudo systemctl status flock-tracker-celery"
echo
echo "To view logs:"
echo "  sudo journalctl -u redis-flock-tracker -f"
echo "  sudo journalctl -u llama-server -f"
echo "  sudo journalctl -u flock-tracker-backend -f"
echo "  sudo journalctl -u flock-tracker-celery -f"
echo
