"""The settings, read from the same environment variables, with the same defaults, as the Java backend's
application.yml, so every backend starts against the same database and keys with the same environment.
APP_PROFILE=local is the Java ``local`` profile."""

import json
import os
import re
from dataclasses import dataclass, field
from typing import Any
from pathlib import Path
from urllib.parse import quote, urlsplit, urlunsplit

from egradx.grpc import GrpcServerSettings, load_grpc_settings

_BACKEND = Path(__file__).resolve().parents[3] / "backend"


def _env(name: str, fallback: str) -> str:
    value = os.environ.get(name)
    return fallback if value is None else value


def _list(value: str) -> list[str]:
    return [item.strip() for item in value.split(",") if item.strip()]


def _database_url() -> str:
    """A JDBC URL (as the Java backend takes) or a postgresql:// one, as a postgresql:// URL."""
    url = os.environ.get("DATABASE_URL") or _env("DB_URL", "jdbc:postgresql://localhost:5433/egradx_oim")
    if not url.startswith("jdbc:"):
        return url
    parts = urlsplit(url[len("jdbc:"):])
    credentials = f"{quote(_env('DB_USERNAME', 'postgres'), safe='')}:{quote(_env('DB_PASSWORD', 'postgres'), safe='')}"
    return urlunsplit((parts.scheme, f"{credentials}@{parts.hostname}{f':{parts.port}' if parts.port else ''}", parts.path, parts.query, ""))


_SIZE = re.compile(r"\s*(\d+)\s*([KMGT]?B)?\s*", re.IGNORECASE)
_UNITS = {None: 1, "B": 1, "KB": 1024, "MB": 1024 ** 2, "GB": 1024 ** 3, "TB": 1024 ** 4}


def _data_size(value: str) -> int:
    """A size as Spring's DataSize reads one: 25MB, 64KB, or bytes."""
    match = _SIZE.fullmatch(value)
    if not match:
        raise ValueError(f"Not a data size: {value}")
    return int(match.group(1)) * _UNITS[match.group(2).upper() if match.group(2) else None]


_DURATION = re.compile(r"\s*(\d+)\s*(ms|s|m|h|d)?\s*", re.IGNORECASE)
_DURATION_UNITS = {"ms": 0.001, "s": 1, "m": 60, "h": 3600, "d": 86400}


def _duration(value: str) -> float:
    """A duration as Spring reads one, in seconds: 500ms, 5s, 2m, 1h, 1d, or milliseconds."""
    match = _DURATION.fullmatch(value)
    if not match:
        raise ValueError(f"Not a duration: {value}")
    return int(match.group(1)) * _DURATION_UNITS[(match.group(2) or "ms").lower()]


def _oidc_providers() -> dict[str, dict[str, Any]]:
    """Google and Zoho, from GOOGLE_/ZOHO_CLIENT_ID and _SECRET, as the Java backend's application.yml; and any others from
    EGRADX_OIDC_PROVIDERS_JSON, a JSON object of providers by id, each {type?, name, issuer, clientId,
    clientSecret, trustEmail} (``preset`` is still read as ``type``), merged over them (the conformance runner points
    OIM at a stand-in provider with it)."""
    providers: dict[str, dict[str, Any]] = {
        "google": {"type": "google", "clientId": _env("GOOGLE_CLIENT_ID", ""), "clientSecret": _env("GOOGLE_CLIENT_SECRET", "")},
        "zoho": {"type": "zoho", "clientId": _env("ZOHO_CLIENT_ID", ""), "clientSecret": _env("ZOHO_CLIENT_SECRET", "")},
    }
    extra = os.environ.get("EGRADX_OIDC_PROVIDERS_JSON")
    if extra and extra.strip():
        parsed = json.loads(extra)
        if not isinstance(parsed, dict):
            raise ValueError("EGRADX_OIDC_PROVIDERS_JSON must be a JSON object of providers by id")
        providers.update(parsed)
    return providers


@dataclass(frozen=True)
class Config:
    local: bool
    port: int
    database_url: str
    # The Java backend's migrations: one set of files for every backend.
    migrations: Path
    # The Java backend's keys by default, so a token from any backend works on the others.
    keystore_path: Path
    key_passphrase: str
    issuer: str
    access_token_ttl_minutes: float
    refresh_token_ttl_days: float
    role_cache_ttl_seconds: float
    public_url: str
    platform_admin_password: str | None
    # OIM's own message templates: the Java backend's files.
    templates: Path
    email_from: str
    email_from_name: str
    # The application's own mail server, as spring.mail.*: there is one when SPRING_MAIL_HOST is set (docker-compose sets
    # it) or in the local profile (localhost:1025, a mail catcher). Without one, email is "not configured" until an
    # organization stores SMTP settings of its own, as in the Java backend.
    mail_host: str | None
    mail_port: int
    audit_retention: str
    legacy_audit_import_zone: str
    low_stock_channels: list[str]
    seed_admin_password: str
    cors_origins: list[str]
    context_path: str = "/api"
    # As spring.data.web.pageable.
    page_default_size: int = 20
    page_max_size: int = 100
    # As spring.application.name: on every metric and span.
    application_name: str = "egradx-oim"
    # As management.tracing and management.otlp.tracing: the local profile makes spans but exports none.
    tracing_sampling_probability: float = 1.0
    otlp_tracing_endpoint: str = "http://localhost:4318/v1/traces"
    otlp_tracing_export_enabled: bool = True
    # As egradx.auth.signup.mode (docs/auth/sign-in-methods.md): anyone may sign up, with an organization of their own.
    signup_mode: str = "organization"
    # As egradx.auth.oidc.callback-base-url: this server as a provider's redirect reaches it.
    oidc_callback_base_url: str = "http://localhost:8080/api"
    # As egradx.auth.oidc.providers, by id: {type?, name?, issuer?, clientId, clientSecret, trustEmail?}.
    oidc_providers: dict[str, dict[str, Any]] = field(default_factory=dict)
    # As egradx.files.*: uploaded files on local disk (files_root) or in an S3-compatible bucket.
    files_backend: str = "local"
    files_max_size: int = 25 * 1024 * 1024
    files_root: str = "./files"
    files_s3_bucket: str = ""
    files_s3_endpoint: str = ""
    files_s3_path_style: bool = True
    files_s3_access_key: str = ""
    files_s3_secret_key: str = ""
    # The gRPC server probes connect to, on its own port beside the REST one, as Java's spring.grpc.server.*:
    # EGRADX_GRPC_PORT (default 9090), EGRADX_GRPC_HOST, EGRADX_GRPC_TLS_CERTIFICATE and _PRIVATEKEY.
    grpc: GrpcServerSettings = field(default_factory=GrpcServerSettings)
    # As egradx.probe.results.*: a result handler that raises is tried again after the first retry, doubling, and parked
    # after max attempts.
    probe_results_max_attempts: int = 10
    probe_results_first_retry_seconds: float = 5
    # As egradx.probe.scripts.location: the scripts OIM ships, in the folder all three backends share
    # (backend/src/main/resources/probe-scripts), registered at start into every organization with a probe cluster, and
    # when one adds a cluster; a version only when a file changed (docs/probe/scripts-from-files-design.md).
    probe_scripts_location: str = ""
    # As egradx.probe.packs.location and .keys-file: the capability packs OIM offers, from the folder all three backends
    # share (backend/src/main/resources/probe-packs, empty until the EGRADX packs ship), and the publisher keys file
    # ({"publishers": [...], "blocked": [{"keyId": ..., "reason": ...}]}, read at start; by default OIM's own,
    # backend/src/main/resources/probe-pack-keys.json, which trusts OIM's example app key). Packs that are
    # uploaded or installed from a probe's file are kept in file storage.
    probe_packs_location: str = ""
    probe_packs_keys_file: str = ""
    # As spring.servlet.multipart.max-request-size: an uploaded capability pack (POST /api/egradx/probe/packs) may be large,
    # a pack being at most 512 MiB unpacked.
    multipart_max_file_size: int = 520 * 1024 * 1024
    # docs:region redis-config
    # Redis, which egradx-redis makes the instances act as one through, as application.yml's spring.data.redis and
    # egradx.redis: REDIS_HOST (default localhost) and REDIS_PORT (6379). On unless EGRADX_REDIS_ENABLED=false, and off in
    # the local profile, as Java's application-local.yml. Fail-open: an instance that cannot reach Redis carries on alone.
    redis_enabled: bool = True
    redis_host: str = "localhost"
    redis_port: int = 6379
    redis_key_prefix: str = "egradx:"
    # docs:end
    # As application.yml's egradx.license.*: the licence OIM runs on (docs/licensing). EGRADX_LICENSE_ENABLED=false switches
    # licensing off only together with EGRADX_LICENSE_DEVELOPMENT=true; the local profile trusts the TEST keys and installs
    # a development licence, as Java's application-local.yml. EGRADX_LICENSE (the licence's text) is read by the library.
    license_enabled: bool = True
    license_development: bool = False
    license_development_license: bool = False
    license_file: str = ""
    license_portal_url: str = ""
    # As application.yml's egradx.assistant.*: the in-app assistant (docs/assistant). No default model; the scripted fake
    # provider (EGRADX_ASSISTANT_SCRIPTED) is for tests only.
    assistant: Any = None


def _assistant() -> Any:
    """As application.yml's egradx.assistant section, from the same variables with the same defaults. The Node and Python
    backends have no springdoc: the tools' shapes come from OIM's OpenAPI file, generated from the Java backend's."""
    from egradx.assistant import AppKeySettings, AppSettings, AssistantOptions, ModelSettings, Price, ProviderSettings, ProvidersSettings
    from egradx.assistant import CostUnitSettings, ScriptedSettings, TestingSettings

    def optional_int(name: str) -> int | None:
        value = _env(name, "").strip()
        return int(value) if value else None

    resources = _BACKEND / "src" / "main" / "resources"
    return AssistantOptions(
        app=AppSettings(
            name="OIM, order and inventory management",
            purpose="Products, warehouses and their stock, customers, and orders that reserve stock and move through PENDING,"
                    " CONFIRMED, PROCESSING and COMPLETED, or are CANCELLED.",
            links={"order": "/orders/{id}", "product": "/products/{id}", "customer": "/customers", "inventory": "/inventory"}),
        providers=ProvidersSettings(enabled=_list(_env("EGRADX_ASSISTANT_PROVIDERS", "anthropic")),
                                    anthropic=ProviderSettings(api_key=_env("EGRADX_ASSISTANT_ANTHROPIC_API_KEY", "") or None)),
        model=ModelSettings(provider=_env("EGRADX_ASSISTANT_MODEL_PROVIDER", "") or None, chat=_env("EGRADX_ASSISTANT_MODEL_CHAT", "") or None,
                            light=_env("EGRADX_ASSISTANT_MODEL_LIGHT", "") or None),
        app_key=AppKeySettings(monthly_budget=optional_int("EGRADX_ASSISTANT_APP_KEY_MONTHLY_BUDGET"),
                               organization_budget=optional_int("EGRADX_ASSISTANT_APP_KEY_ORGANIZATION_BUDGET")),
        prices={"claude-sonnet-5-5": Price(200, 1000), "claude-haiku-5-5": Price(10, 50), "claude-opus-5-5": Price(400, 2000)},
        cost_unit=CostUnitSettings(currency=_env("EGRADX_ASSISTANT_COST_UNIT_CURRENCY", "USD") or None,
                                   per_currency_unit=int(_env("EGRADX_ASSISTANT_COST_UNIT_PER_CURRENCY_UNIT", "100"))),
        openapi=_env("EGRADX_ASSISTANT_OPENAPI", str(resources / "assistant" / "oim-openapi.json")),
        context_path="/api",
        testing=TestingSettings(ScriptedSettings(
            enabled=_env("EGRADX_ASSISTANT_SCRIPTED", "false").strip().lower() == "true",
            script=_script(_env("EGRADX_ASSISTANT_SCRIPT", str(resources / "assistant" / "scripted-provider.json"))),
            providers=_list(_env("EGRADX_ASSISTANT_SCRIPTED_PROVIDERS", "anthropic")))))


def _script(location: str) -> str:
    """The Java backend's form (classpath:assistant/...) read from its resources folder, as every backend shares it."""
    if location.startswith("classpath:"):
        return str(_BACKEND / "src" / "main" / "resources" / location[len("classpath:"):].lstrip("/"))
    return location.removeprefix("file:")


def load_config() -> Config:
    local = "local" in _list(_env("APP_PROFILE", _env("SPRING_PROFILES_ACTIVE", "")))
    return Config(
        local=local,
        port=int(_env("SERVER_PORT", "8080")),
        database_url=_database_url(),
        migrations=Path(_env("OIM_MIGRATIONS", str(_BACKEND / "src" / "main" / "resources" / "db" / "migration"))),
        keystore_path=Path(_env("EGRADX_KEYSTORE_PATH", str(_BACKEND / "keys"))),
        key_passphrase=_env("EGRADX_KEY_PASSPHRASE", "changeit"),
        issuer=_env("EGRADX_ISSUER_URI", "https://egradx-oim.local"),
        access_token_ttl_minutes=float(_env("EGRADX_ACCESS_TOKEN_TTL_MINUTES", "1440")),
        refresh_token_ttl_days=float(_env("EGRADX_REFRESH_TOKEN_TTL_DAYS", "7")),
        role_cache_ttl_seconds=float(_env("EGRADX_ROLE_CACHE_TTL_SECONDS", "60")),
        public_url=_env("APP_PUBLIC_URL", "http://localhost:5173"),
        platform_admin_password=os.environ.get("EGRADX_AUTH_PLATFORM_ADMIN_PASSWORD"),
        templates=Path(_env("OIM_NOTIFICATION_TEMPLATES", str(_BACKEND / "src" / "main" / "resources" / "notification-templates"))),
        email_from=_env("NOTIFICATION_EMAIL_FROM", "no-reply@egradx-oim.local"),
        email_from_name=_env("NOTIFICATION_EMAIL_FROM_NAME", "Egradx OIM"),
        mail_host=_env("SPRING_MAIL_HOST", "localhost") if os.environ.get("SPRING_MAIL_HOST") or local else None,
        mail_port=int(_env("SPRING_MAIL_PORT", "1025")),
        audit_retention=_env("AUDIT_RETENTION", "7y"),
        legacy_audit_import_zone=_env("AUDIT_LEGACY_IMPORT_ZONE", ""),
        low_stock_channels=_list(_env("LOW_STOCK_CHANNELS", "email,slack,whatsapp,sms,log" if local else "email,slack,whatsapp,sms")),
        seed_admin_password=_env("SEED_ADMIN_PASSWORD", "adminPassword"),
        cors_origins=_list(_env("CORS_ALLOWED_ORIGINS", "http://localhost:5173,http://localhost:3000")),
        tracing_sampling_probability=float(_env("MANAGEMENT_TRACING_SAMPLING_PROBABILITY", "1.0")),
        otlp_tracing_endpoint=_env("MANAGEMENT_OTLP_TRACING_ENDPOINT", "http://localhost:4318/v1/traces"),
        otlp_tracing_export_enabled=_env("MANAGEMENT_OTLP_TRACING_EXPORT_ENABLED", "false" if local else "true") == "true",
        signup_mode=_env("EGRADX_SIGNUP_MODE", "organization"),
        oidc_callback_base_url=_env("EGRADX_OIDC_CALLBACK_BASE_URL", "http://localhost:8080/api"),
        oidc_providers=_oidc_providers(),
        files_backend=_env("EGRADX_FILES_BACKEND", "local"),
        files_max_size=_data_size(_env("EGRADX_FILES_MAX_SIZE", "25MB")),
        files_root=_env("EGRADX_FILES_ROOT", "./files"),
        files_s3_bucket=_env("EGRADX_FILES_S3_BUCKET", ""),
        files_s3_endpoint=_env("EGRADX_FILES_S3_ENDPOINT", ""),
        files_s3_path_style=_env("EGRADX_FILES_S3_PATH_STYLE", "true") == "true",
        files_s3_access_key=_env("EGRADX_FILES_S3_ACCESS_KEY", ""),
        files_s3_secret_key=_env("EGRADX_FILES_S3_SECRET_KEY", ""),
        grpc=load_grpc_settings(),
        probe_results_max_attempts=int(_env("EGRADX_PROBE_RESULTS_MAX_ATTEMPTS", "10")),
        probe_results_first_retry_seconds=_duration(_env("EGRADX_PROBE_RESULTS_FIRST_RETRY", "5s")),
        probe_scripts_location=_env("EGRADX_PROBE_SCRIPTS_LOCATION", str(_BACKEND / "src" / "main" / "resources" / "probe-scripts")),
        probe_packs_location=_env("EGRADX_PROBE_PACKS_LOCATION", str(_BACKEND / "src" / "main" / "resources" / "probe-packs")),
        probe_packs_keys_file=_env("EGRADX_PROBE_PACKS_KEYS_FILE", str(_BACKEND / "src" / "main" / "resources" / "probe-pack-keys.json")),
        multipart_max_file_size=_data_size(_env("EGRADX_MULTIPART_MAX_FILE_SIZE", "520MB")),
        redis_enabled=_env("EGRADX_REDIS_ENABLED", "false" if local else "true") == "true",
        redis_host=_env("REDIS_HOST", "localhost"),
        redis_port=int(_env("REDIS_PORT", "6379")),
        redis_key_prefix=_env("EGRADX_REDIS_KEYPREFIX", "egradx:"),
        license_enabled=_env("EGRADX_LICENSE_ENABLED", "true").strip().lower() != "false",
        license_development=_env("EGRADX_LICENSE_DEVELOPMENT", "true" if local else "false").strip().lower() == "true",
        license_development_license=_env("EGRADX_LICENSE_DEVELOPMENT_LICENSE", "true" if local else "false").strip().lower() == "true",
        license_file=_env("EGRADX_LICENSE_FILE", ""),
        license_portal_url=_env("EGRADX_LICENSE_PORTAL_URL", ""),
        assistant=_assistant(),
    )
