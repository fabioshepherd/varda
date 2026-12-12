# syntax=docker/dockerfile:1
# Immagine del container `pokedex` (backend web + frontend compilato), arm64 per la Pi.
# Build dalla radice del repository: docker build -f web/Dockerfile .

# --- frontend -------------------------------------------------------------------------
FROM node:24-alpine AS frontend
WORKDIR /src
COPY web/frontend/package.json web/frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/frontend/ ./
RUN npm run build && npm run check:size

# --- backend: dipendenze in un venv con uv ---------------------------------------------
FROM python:3.13-slim AS backend
RUN pip install --no-cache-dir --root-user-action=ignore uv==0.11.32
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never
WORKDIR /app
COPY web/pyproject.toml web/uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project
COPY web/src ./src
RUN uv sync --frozen --no-dev --no-editable

# --- immagine finale: niente uv, niente node, utente non root ---------------------------
FROM python:3.13-slim
COPY --from=backend /app/.venv /app/.venv
COPY --from=frontend /src/dist /app/static
ENV PATH=/app/.venv/bin:$PATH \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    POKEDEX_HOST=0.0.0.0 \
    POKEDEX_PORT=8080 \
    POKEDEX_STATIC_DIR=/app/static
USER 10001:10001
EXPOSE 8080
# /healthz è l'unica rotta senza login e risponde solo "ok"
HEALTHCHECK --interval=60s --timeout=5s --start-period=15s --retries=3 \
    CMD ["python", "-c", "import urllib.request as u; u.urlopen('http://127.0.0.1:8080/healthz', timeout=4)"]
# un solo processo uvicorn (un worker), porta 8080 su tutte le interfacce del container
CMD ["python", "-m", "pokedex_web"]
