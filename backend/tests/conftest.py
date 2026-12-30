import os

# Settings are read on import, so these have to come before anything from the app. The
# defaults apply only when the environment (CI, for one) does not already provide them.
os.environ.setdefault("SECRET_KEY", "test-only-secret-key-not-used-anywhere-real")
os.environ.setdefault("DATABASE_URL", "sqlite:///:memory:")

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool
from fastapi.testclient import TestClient

# Import models FIRST to ensure they're registered with SQLAlchemy before creating engine
from app.models import *
from app.database.database import Base, get_db
from app.main import app
from app.services.login_limiter import login_limiter


# A private in-memory database for each test process. StaticPool keeps the one connection
# that holds it, so every session sees the same data.
engine = create_engine(
    "sqlite://",
    connect_args={"check_same_thread": False},
    poolclass=StaticPool,
)
TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


@pytest.fixture(scope="function")
def db():
    """Create a fresh database for each test"""
    Base.metadata.create_all(bind=engine)
    db = TestingSessionLocal()
    try:
        yield db
    finally:
        db.close()
        Base.metadata.drop_all(bind=engine)


@pytest.fixture(scope="function")
def client(db):
    """Create a test client with database override"""
    def override_get_db():
        try:
            yield db
        finally:
            pass

    app.dependency_overrides[get_db] = override_get_db

    yield TestClient(app)

    app.dependency_overrides.clear()


@pytest.fixture(autouse=True)
def fresh_login_limits():
    """Keep one test's failed logins from counting against the next."""
    login_limiter.reset()
