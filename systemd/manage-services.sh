#!/bin/bash

# Convenience script to manage all Flock Tracker services

SERVICES=(
    "redis-flock-tracker"
    "llama-server"
    "flock-tracker-backend"
    "flock-tracker-celery"
)

show_usage() {
    cat << EOF
Flock Tracker Service Manager

Usage: $0 <command>

Commands:
    start       Start all services
    stop        Stop all services
    restart     Restart all services
    status      Show status of all services
    logs        Show logs for all services (press Ctrl+C to exit)
    enable      Enable all services for automatic startup
    disable     Disable automatic startup

Examples:
    $0 start        # Start all services
    $0 status       # Check status
    $0 logs         # View live logs

Individual service commands:
    sudo systemctl start redis-flock-tracker
    sudo systemctl status flock-tracker-backend
    sudo journalctl -u flock-tracker-celery -f
EOF
}

check_sudo() {
    if [ "$EUID" -ne 0 ]; then
        echo "Error: This command requires sudo"
        echo "Usage: sudo $0 $1"
        exit 1
    fi
}

start_services() {
    check_sudo "start"
    echo "Starting Flock Tracker services..."
    for service in "${SERVICES[@]}"; do
        echo "  Starting $service..."
        systemctl start "$service"
    done
    echo "Done!"
    echo
    echo "Run '$0 status' to check service status"
}

stop_services() {
    check_sudo "stop"
    echo "Stopping Flock Tracker services..."
    # Stop in reverse order
    for ((i=${#SERVICES[@]}-1; i>=0; i--)); do
        service="${SERVICES[$i]}"
        echo "  Stopping $service..."
        systemctl stop "$service"
    done
    echo "Done!"
}

restart_services() {
    check_sudo "restart"
    echo "Restarting Flock Tracker services..."
    for service in "${SERVICES[@]}"; do
        echo "  Restarting $service..."
        systemctl restart "$service"
    done
    echo "Done!"
    echo
    echo "Run '$0 status' to check service status"
}

status_services() {
    echo "Flock Tracker Service Status:"
    echo "=============================="
    echo
    for service in "${SERVICES[@]}"; do
        status=$(systemctl is-active "$service" 2>/dev/null || echo "inactive")
        enabled=$(systemctl is-enabled "$service" 2>/dev/null || echo "disabled")

        if [ "$status" = "active" ]; then
            status_color="\033[0;32m" # Green
        else
            status_color="\033[0;31m" # Red
        fi

        if [ "$enabled" = "enabled" ]; then
            enabled_color="\033[0;32m" # Green
        else
            enabled_color="\033[0;33m" # Yellow
        fi

        printf "%-35s ${status_color}%-10s\033[0m ${enabled_color}%s\033[0m\n" \
            "$service:" "$status" "($enabled)"
    done
    echo
    echo "For detailed status: sudo systemctl status <service-name>"
    echo "For logs: sudo journalctl -u <service-name> -f"
}

show_logs() {
    check_sudo "logs"
    echo "Showing logs for all services (press Ctrl+C to exit)..."
    echo "========================================================="
    echo
    journalctl -u redis-flock-tracker -u llama-server -u flock-tracker-backend -u flock-tracker-celery -f
}

enable_services() {
    check_sudo "enable"
    echo "Enabling Flock Tracker services for automatic startup..."
    for service in "${SERVICES[@]}"; do
        echo "  Enabling $service..."
        systemctl enable "$service"
    done
    echo "Done! Services will start automatically on system boot."
}

disable_services() {
    check_sudo "disable"
    echo "Disabling automatic startup for Flock Tracker services..."
    for service in "${SERVICES[@]}"; do
        echo "  Disabling $service..."
        systemctl disable "$service"
    done
    echo "Done! Services will not start automatically on system boot."
    echo "They are still running. Use '$0 stop' to stop them now."
}

# Main command dispatcher
case "$1" in
    start)
        start_services
        ;;
    stop)
        stop_services
        ;;
    restart)
        restart_services
        ;;
    status)
        status_services
        ;;
    logs)
        show_logs
        ;;
    enable)
        enable_services
        ;;
    disable)
        disable_services
        ;;
    help|--help|-h|"")
        show_usage
        ;;
    *)
        echo "Error: Unknown command '$1'"
        echo
        show_usage
        exit 1
        ;;
esac
