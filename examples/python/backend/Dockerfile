# Build: python scripts/get_wheels.py && docker build -t notes .
FROM python:3.13-slim
COPY --from=ghcr.io/astral-sh/uv:0.12.21 /uv /usr/local/bin/uv
WORKDIR /app
COPY pyproject.toml ./
COPY egradx-wheels egradx-wheels
RUN uv sync --no-dev --no-install-project
COPY . .
RUN uv sync --no-dev
# A local keystore, made on first start. The signing keys themselves live in the database, sealed with
# EGRADX_KEY_PASSPHRASE: every instance needs the same passphrase, and none needs this folder from another.
ENV EGRADX_KEYSTORE_PATH=/app/keys
# Listen on every interface: 127.0.0.1, the default outside a container, is unreachable from outside it.
ENV HOST=0.0.0.0
EXPOSE 8080
CMD ["uv", "run", "--no-dev", "python", "-m", "notes"]
