# The server and the web app in one image. Build from the repository root:
#   docker build -f Dockerfile.app -t flock-tracker .
# (backend/Dockerfile is the API alone, used by render.yaml.)

FROM node:20-slim AS web
WORKDIR /src/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
# Public values, compiled into the pages. Leave VITE_API_URL empty to use the serving address.
ARG VITE_API_URL=""
ARG VITE_GOOGLE_CLIENT_ID=""
RUN npm run build   # writes to /src/backend/static

FROM python:3.12-slim
WORKDIR /app
COPY backend/requirements.lock ./
RUN pip install --no-cache-dir -r requirements.lock
COPY backend/app ./app
COPY backend/generated ./generated
COPY backend/alembic ./alembic
COPY backend/alembic.ini backend/run.py ./
COPY --from=web /src/backend/static ./static
RUN useradd --system --no-create-home app && mkdir uploads && chown app uploads
USER app
# Mount storage here, or uploaded photos are lost when the container is replaced
VOLUME /app/uploads
ENV PYTHONUNBUFFERED=1
EXPOSE 8000
# Needs DATABASE_URL, SECRET_KEY and REDIS_URL. PORT changes the port.
CMD ["python", "run.py"]
