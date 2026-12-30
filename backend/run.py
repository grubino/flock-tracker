#!/usr/bin/env python3
"""
Simple script to run the Flock Tracker API server
"""
import socket
import uvicorn
from pathlib import Path
import logging
from app.config import settings

logger = logging.getLogger(__name__)

def listening_socket(host: str, port: int) -> socket.socket:
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    sock.bind((host, port))
    return sock


if __name__ == "__main__":
    base = Path(__file__).parent
    cert_path = base / settings.ssl_certfile  # an absolute setting replaces the base
    key_path = base / settings.ssl_keyfile

    ssl_config = {}
    if cert_path.exists() and key_path.exists():
        print(f"Starting server with HTTPS enabled (port {settings.port})")
        ssl_config = {
            "ssl_keyfile": str(key_path),
            "ssl_certfile": str(cert_path)
        }
    else:
        print(f"SSL certificates not found, starting with HTTP (port {settings.port})")

    log_level = "info" if not settings.debug else "debug"

    if settings.debug:
        # Auto-reload, for development. It has no tunnel listener.
        uvicorn.run(
            "app.main:app",
            host=settings.host,
            port=settings.port,
            reload=True,
            reload_excludes=[
                "*.db",
                "*.db-journal",
                "*.db-shm",
                "*.db-wal",
                "*.sqlite",
                "*.sqlite3",
                "*.log",
                "*.tmp",
                ".coverage",
                "coverage.xml",
                "htmlcov/*",
                "__pycache__/*",
                "*.pyc",
            ],
            log_level=log_level,
            **ssl_config
        )
    else:
        sockets = [listening_socket(settings.host, settings.port)]
        if settings.tunnel_port:
            sockets.append(listening_socket("127.0.0.1", settings.tunnel_port))
            print(f"Tunnel listener on 127.0.0.1:{settings.tunnel_port}")
        config = uvicorn.Config("app.main:app", log_level=log_level, **ssl_config)
        uvicorn.Server(config).run(sockets=sockets)
