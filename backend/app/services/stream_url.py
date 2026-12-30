"""Camera addresses are handed to FFmpeg, which will open much more than cameras."""
import ipaddress
import socket
from typing import Optional
from urllib.parse import urlsplit, urlunsplit

ALLOWED_SCHEMES = ("rtsp", "rtsps", "rtmp", "rtmps")


def check_stream_url(url: str) -> Optional[str]:
    """Return why this address is not allowed, or None if it is."""
    try:
        parts = urlsplit(url)
        host = parts.hostname
    except ValueError:
        return "That is not a valid address"
    if parts.scheme.lower() not in ALLOWED_SCHEMES or not host:
        return "The stream address must start with rtsp:// or rtmp://"
    try:
        addresses = {info[4][0] for info in socket.getaddrinfo(host, None)}
    except (socket.gaierror, UnicodeError):
        return None  # cannot be looked up, so it cannot be opened either
    for address in addresses:
        ip = ipaddress.ip_address(address.split("%")[0])
        if ip.is_loopback or ip.is_link_local or ip.is_unspecified:
            return "The stream address must be a camera on the network, not this server"
    return None


def hide_credentials(url: str) -> str:
    """The same address without any user:password@ part."""
    try:
        parts = urlsplit(url)
    except ValueError:
        return url
    if "@" not in parts.netloc:
        return url
    return urlunsplit(parts._replace(netloc=parts.netloc.rsplit("@", 1)[1]))
