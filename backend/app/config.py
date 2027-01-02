from datetime import date
from typing import List, Optional
from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

MIN_SECRET_KEY_LENGTH = 32
# Values that have appeared in this repository, so they are public.
PLACEHOLDER_SECRET_KEYS = {
    "your-secret-key-here",
    "your-secret-key-change-this-in-production",
}


class Settings(BaseSettings):
    # hide_input_in_errors: a failed check must not print the database password into the log.
    model_config = SettingsConfigDict(env_file=".env", extra="ignore", hide_input_in_errors=True)

    # Database settings
    database_url: str = "sqlite:///./flock_tracker.db"

    # Redis
    redis_url: Optional[str] = None

    # Server settings
    host: str = "0.0.0.0"
    port: int = 8000
    debug: bool = False
    ssl_certfile: str = "certs/cert.pem"
    ssl_keyfile: str = "certs/key.pem"
    # Second listener, on loopback only, that the ngrok tunnel forwards to. Requests arriving
    # on it get the restricted rules in app/tunnel.py. Unset means no tunnel listener.
    tunnel_port: Optional[int] = None

    # CORS settings. "https://localhost" is the Android app.
    cors_origins: str = "https://localhost"

    # Security settings
    secret_key: str = ""
    algorithm: str = "HS256"
    access_token_expire_minutes: int = 30

    # Application settings
    app_name: str = "Flock Tracker API"
    version: str = "1.0.0"

    # Admin user settings
    admin_password: str = ""

    # Uploading receipts and having them read, and questions about the farm in plain words. Both
    # need the AI worker (scripts/setup-ai.sh); the server itself calls no model.
    receipt_uploads_enabled: bool = False
    agent_enabled: bool = False

    # Sending expenses to Wave. Needs the Wave worker (scripts/setup-wave.sh), which holds the token.
    wave_enabled: bool = False
    # Expenses dated before this are never listed: they may already be in Wave.
    wave_start_date: Optional[date] = None

    @model_validator(mode="after")
    def require_strong_secret_key(self):
        if (
            len(self.secret_key) < MIN_SECRET_KEY_LENGTH
            or self.secret_key in PLACEHOLDER_SECRET_KEYS
        ):
            raise ValueError(
                f"SECRET_KEY must be a random value of at least {MIN_SECRET_KEY_LENGTH} characters. "
                "Generate one with: python -c 'import secrets; print(secrets.token_urlsafe(48))'"
            )
        return self

    def get_cors_origins_list(self) -> List[str]:
        """Convert comma-separated CORS origins string to list"""
        return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]


settings = Settings()
