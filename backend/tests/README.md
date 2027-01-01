# Backend Tests

## Setup

```bash
pip install -r requirements-dev.txt
```

## Running Tests

From `backend/`:

```bash
pytest                                      # everything
pytest tests/test_services/test_ai_receipts.py
pytest -k receipt
pytest --cov=app --cov-report=html          # then open htmlcov/index.html
```

Settings in `backend/.env` apply to the tests too, and `DEBUG=true` or `CORS_ORIGINS=*` there makes
some security tests fail. To run them as CI does:

```bash
DEBUG=false CORS_ORIGINS=https://localhost REDIS_URL= ADMIN_PASSWORD= pytest
```

The AI tests use a stand-in for OpenRouter, so they need no key and no network.

`tests/test_services/test_ai_database.py` checks what the AI's database roles can and cannot do. It runs
only when `AI_ROLES_TEST_URL` names a superuser on a PostgreSQL server you can throw away (it needs
`psql`), and skips if that server already has the roles:

```bash
docker run --rm -d -p 127.0.0.1:55432:5432 -e POSTGRES_PASSWORD=test postgres:16
AI_ROLES_TEST_URL=postgresql://postgres:test@localhost:55432/postgres pytest tests/test_services/test_ai_database.py
```

## Layout

- `tests/conftest.py` - shared fixtures: `db` (a fresh database per test) and `client` (FastAPI TestClient)
- `tests/test_api/` - API endpoint tests
- `tests/test_services/` - service and worker tests
