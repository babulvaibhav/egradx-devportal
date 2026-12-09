import { fileURLToPath } from 'node:url';
import { maxLifetimeDaysFromEnv } from '@babulvaibhav/egradx-probe-service';

/**
 * The settings, read from the same environment variables, with the same defaults, as the Java backend's
 * application.yml, so either backend starts against the same database and keys with the same
 * environment. APP_PROFILE=local is the Java `local` profile.
 */
const env = (name: string, fallback: string) => process.env[name] ?? fallback;
const list = (value: string) => value.split(',').map((item) => item.trim()).filter(Boolean);

/** A duration as Spring reads one: 500ms, 5s, 2m, 1h, 1d, or milliseconds. */
function duration(value: string): number {
  const match = /^\s*(\d+)\s*(ms|s|m|h|d)?\s*$/i.exec(value);
  if (!match) {
    throw new Error(`Not a duration: ${value}`);
  }
  const unit = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[(match[2] ?? 'ms').toLowerCase() as 'ms'];
  return Number(match[1]) * unit;
}

/** A size as Spring reads a DataSize: 520MB, 10KB, 2GB, or bytes (B); units of 1024. */
function dataSize(value: string): number {
  const match = /^\s*(\d+)\s*(B|KB|MB|GB|TB)?\s*$/i.exec(value);
  if (!match) {
    throw new Error(`Not a size: ${value}`);
  }
  const unit = { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3, tb: 1024 ** 4 }[(match[2] ?? 'B').toLowerCase() as 'b'];
  return Number(match[1]) * unit;
}

/** A whole number as Spring binds a Long, or null when the variable is empty. */
function optionalNumber(value: string): number | null {
  if (!value.trim()) {
    return null;
  }
  if (!/^\s*-?\d+\s*$/.test(value)) {
    throw new Error(`Not a whole number: ${value}`);
  }
  return Number(value);
}

const backend = (path: string) => fileURLToPath(new URL(`../../backend/${path}`, import.meta.url));

/** A JDBC URL (as the Java backend takes) or a postgres:// one, as a postgres:// URL. */
function databaseUrl(): string {
  const url = process.env.DATABASE_URL ?? env('DB_URL', 'jdbc:postgresql://localhost:5433/egradx_oim');
  if (!url.startsWith('jdbc:')) {
    return url;
  }
  const parsed = new URL(url.slice('jdbc:'.length));
  parsed.username = encodeURIComponent(env('DB_USERNAME', 'postgres'));
  parsed.password = encodeURIComponent(env('DB_PASSWORD', 'postgres'));
  return parsed.toString();
}

type OidcProvider = { type?: string | null; name?: string | null; issuer?: string | null; clientId?: string | null; clientSecret?: string | null;
  trustEmail?: boolean | null };

/**
 * The sign-in providers, as application.yml's egradx.auth.oidc.providers: Google and Zoho from their client ids and
 * secrets (left out, with a warning, until both are set), and any others from EGRADX_OIDC_PROVIDERS_JSON, a JSON object
 * of providers by id, each { name, issuer, clientId, clientSecret, trustEmail, type? } (type defaults to oidc; the
 * former name preset is still read).
 */
function oidcProviders(): Record<string, OidcProvider> {
  const extra = process.env.EGRADX_OIDC_PROVIDERS_JSON?.trim();
  const parsed = (extra ? JSON.parse(extra) : {}) as Record<string, OidcProvider & { preset?: string | null }>;
  const others = Object.fromEntries(Object.entries(parsed).map(([id, { preset, ...provider }]) => [id, { ...provider, type: provider.type ?? preset }]));
  return {
    google: { type: 'google', clientId: env('GOOGLE_CLIENT_ID', ''), clientSecret: env('GOOGLE_CLIENT_SECRET', '') },
    zoho: { type: 'zoho', clientId: env('ZOHO_CLIENT_ID', ''), clientSecret: env('ZOHO_CLIENT_SECRET', '') },
    ...others,
  };
}

const local = list(env('APP_PROFILE', env('SPRING_PROFILES_ACTIVE', ''))).includes('local');

export const config = {
  local,
  /** As spring.application.name: on every metric and span. */
  applicationName: 'egradx-oim',
  port: Number(env('SERVER_PORT', '8080')),
  contextPath: '/api',
  databaseUrl: databaseUrl(),
  /** The Java backend's migrations: one set of files for both. */
  migrations: env('OIM_MIGRATIONS', backend('src/main/resources/db/migration')),
  /** The Java backend's keys by default, so a token from either backend works on the other. */
  keystorePath: env('EGRADX_KEYSTORE_PATH', backend('keys')),
  keyPassphrase: env('EGRADX_KEY_PASSPHRASE', 'changeit'),
  issuer: env('EGRADX_ISSUER_URI', 'https://egradx-oim.local'),
  accessTokenTtlMinutes: Number(env('EGRADX_ACCESS_TOKEN_TTL_MINUTES', '1440')),
  refreshTokenTtlDays: Number(env('EGRADX_REFRESH_TOKEN_TTL_DAYS', '7')),
  roleCacheTtlSeconds: Number(env('EGRADX_ROLE_CACHE_TTL_SECONDS', '60')),
  publicUrl: env('APP_PUBLIC_URL', 'http://localhost:5173'),
  /** Anyone may sign up, and gets a new organization of their own to administer; `invitation` for joining only by invitation. */
  signupMode: env('EGRADX_SIGNUP_MODE', 'organization') as 'invitation' | 'organization',
  /** This server as a provider's redirect reaches it: the redirect URI is {this}/egradx/auth/oidc/{id}/callback. */
  oidcCallbackBaseUrl: env('EGRADX_OIDC_CALLBACK_BASE_URL', 'http://localhost:8080/api'),
  oidcProviders: oidcProviders(),
  platformAdminPassword: process.env.EGRADX_AUTH_PLATFORM_ADMIN_PASSWORD,
  /** OIM's own message templates: the Java backend's files. */
  templates: env('OIM_NOTIFICATION_TEMPLATES', backend('src/main/resources/notification-templates')),
  emailFrom: env('NOTIFICATION_EMAIL_FROM', 'no-reply@egradx-oim.local'),
  emailFromName: env('NOTIFICATION_EMAIL_FROM_NAME', 'Egradx OIM'),
  /**
   * The application's own mail server, as spring.mail.*: there is one when SPRING_MAIL_HOST is set (docker-compose sets
   * it) or in the local profile (localhost:1025, a mail catcher). Without one, email is "not configured" until an
   * organization stores SMTP settings of its own, as in the Java backend.
   */
  mail: process.env.SPRING_MAIL_HOST || local
    ? { host: env('SPRING_MAIL_HOST', 'localhost'), port: Number(env('SPRING_MAIL_PORT', '1025')) }
    : null,
  auditRetention: env('AUDIT_RETENTION', '7y'),
  legacyAuditImportZone: env('AUDIT_LEGACY_IMPORT_ZONE', ''),
  lowStockChannels: list(env('LOW_STOCK_CHANNELS', local ? 'email,slack,whatsapp,sms,log' : 'email,slack,whatsapp,sms')),
  seedAdminPassword: env('SEED_ADMIN_PASSWORD', 'adminPassword'),
  corsOrigins: list(env('CORS_ALLOWED_ORIGINS', 'http://localhost:5173,http://localhost:3000')),
  /**
   * Uploaded files (egradx-file-storage), as application.yml's egradx.files: on local disk in ./files, or in an
   * S3-compatible bucket with EGRADX_FILES_BACKEND=s3 and the EGRADX_FILES_S3_* settings.
   */
  files: {
    backend: env('EGRADX_FILES_BACKEND', 'local') as 'local' | 's3',
    maxSize: env('EGRADX_FILES_MAX_SIZE', '25MB'),
    root: env('EGRADX_FILES_ROOT', './files'),
    s3: {
      bucket: env('EGRADX_FILES_S3_BUCKET', ''),
      endpoint: env('EGRADX_FILES_S3_ENDPOINT', '') || null,
      pathStyle: env('EGRADX_FILES_S3_PATH_STYLE', 'true') === 'true',
      accessKey: env('EGRADX_FILES_S3_ACCESS_KEY', '') || null,
      secretKey: env('EGRADX_FILES_S3_SECRET_KEY', '') || null,
    },
  },
  /**
   * As application.yml's egradx.probe.results: a result handler that throws is tried again after firstRetry, doubling,
   * and parked after maxAttempts.
   */
  probeResults: {
    maxAttempts: Number(env('EGRADX_PROBE_RESULTS_MAX_ATTEMPTS', '10')),
    firstRetryMs: duration(env('EGRADX_PROBE_RESULTS_FIRST_RETRY', '5s')),
  },
  /**
   * As application.yml's egradx.probe.scripts.location: the scripts OIM ships, the Java backend's
   * src/main/resources/probe-scripts (one folder for every backend), registered at startup into every organization with
   * a probe cluster, and when one adds a cluster; a version only when a file changed (docs/probe/scripts-from-files-design.md).
   */
  probeScriptsLocation: env('EGRADX_PROBE_SCRIPTS_LOCATION', backend('src/main/resources/probe-scripts')),
  /** As egradx.probe.tokens.max-lifetime: the longest a probe token may be given, in days (90 unless raised, at most 365). */
  probeTokenMaxLifetimeDays: maxLifetimeDaysFromEnv(process.env.EGRADX_PROBE_TOKENS_MAX_LIFETIME),
  /**
   * As application.yml's egradx.probe.packs: the capability packs OIM offers come from its probe-packs folder (the Java
   * backend's src/main/resources/probe-packs, one folder for every backend) and from those administrators upload or
   * probes bring from a file (kept in file storage). Only whoever runs OIM decides which publishers every probe trusts:
   * their keys and the blocked ones go in the keys file, read at start (docs/probe/7c-hub-notes.md): by default OIM's own,
   * the Java backend's src/main/resources/probe-pack-keys.json (OIM's example app key, which signs the ITSM pack).
   */
  probePacksLocation: env('EGRADX_PROBE_PACKS_LOCATION', backend('src/main/resources/probe-packs')),
  probePacksKeysFile: env('EGRADX_PROBE_PACKS_KEYS_FILE', backend('src/main/resources/probe-pack-keys.json')) || null,
  /** As spring.servlet.multipart.max-file-size: uploaded capability packs may be large (a pack is at most 512 MiB). */
  multipartMaxFileSize: dataSize(env('EGRADX_MULTIPART_MAX_FILE_SIZE', '520MB')),
  // docs:region redis-config
  /**
   * Redis, which egradx-redis makes the instances act as one through, as application.yml's spring.data.redis and
   * egradx.redis: REDIS_HOST (default localhost) and REDIS_PORT (6379). On unless EGRADX_REDIS_ENABLED=false, and off in
   * the local profile, as Java's application-local.yml. Fail-open: an instance that cannot reach Redis carries on alone.
   */
  redis: {
    enabled: env('EGRADX_REDIS_ENABLED', local ? 'false' : 'true') === 'true',
    host: env('REDIS_HOST', 'localhost'),
    port: Number(env('REDIS_PORT', '6379')),
    keyPrefix: env('EGRADX_REDIS_KEYPREFIX', 'egradx:'),
  },
  // docs:end
  /**
   * The in-app assistant, as application.yml's egradx.assistant (docs/assistant/assistant-design-proposal.md): no model is
   * chosen by default, so it says it isn't set up until a provider and a model are chosen, here or by the organization.
   * The application's own Anthropic key is optional (EGRADX_ASSISTANT_ANTHROPIC_API_KEY); an organization may add its
   * own. The tools' shapes come from OIM's API as the Java backend's springdoc describes it (the Java backend's
   * src/main/resources/assistant/oim-openapi.json). EGRADX_ASSISTANT_SCRIPTED=true answers from the scripted fake provider
   * (tests only: no network, no key).
   */
  assistant: {
    app: {
      name: 'OIM, order and inventory management',
      purpose: 'Products, warehouses and their stock, customers, and orders that reserve stock and move through PENDING,'
        + ' CONFIRMED, PROCESSING and COMPLETED, or are CANCELLED.',
      links: { order: '/orders/{id}', product: '/products/{id}', customer: '/customers', inventory: '/inventory' },
    },
    providersEnabled: list(env('EGRADX_ASSISTANT_PROVIDERS', 'anthropic')),
    anthropicApiKey: env('EGRADX_ASSISTANT_ANTHROPIC_API_KEY', '') || null,
    model: {
      provider: env('EGRADX_ASSISTANT_MODEL_PROVIDER', '') || null,
      chat: env('EGRADX_ASSISTANT_MODEL_CHAT', '') || null,
      light: env('EGRADX_ASSISTANT_MODEL_LIGHT', '') || null,
    },
    appKeyMonthlyBudget: optionalNumber(env('EGRADX_ASSISTANT_APP_KEY_MONTHLY_BUDGET', '')),
    appKeyOrganizationBudget: optionalNumber(env('EGRADX_ASSISTANT_APP_KEY_ORGANIZATION_BUDGET', '')),
    costUnit: {
      currency: env('EGRADX_ASSISTANT_COST_UNIT_CURRENCY', 'USD') || null,
      perCurrencyUnit: Number(env('EGRADX_ASSISTANT_COST_UNIT_PER_CURRENCY_UNIT', '100')),
    },
    prices: {
      'claude-sonnet-5-5': { input: 200, output: 1000 },
      'claude-haiku-5-5': { input: 10, output: 50 },
      'claude-opus-5-5': { input: 400, output: 2000 },
    },
    openapi: env('EGRADX_ASSISTANT_OPENAPI', backend('src/main/resources/assistant/oim-openapi.json')),
    scripted: env('EGRADX_ASSISTANT_SCRIPTED', 'false') === 'true',
    script: env('EGRADX_ASSISTANT_SCRIPT', backend('src/main/resources/assistant/scripted-provider.json')),
    scriptedProviders: list(env('EGRADX_ASSISTANT_SCRIPTED_PROVIDERS', 'anthropic')),
  },
  /**
   * Licensing, as application.yml's egradx.license.*: no licence means no work, except sign-in, one's own account and
   * the Licence page (docs/licensing). The local profile trusts the published TEST keys and installs a development
   * licence (every feature, no limits), as Java's application-local.yml; EGRADX_LICENSE_DEVELOPMENT_LICENSE=false starts
   * at "Licence not found" to activate from a development licensing portal. EGRADX_LICENSE_ENABLED=false switches
   * licensing off only together with EGRADX_LICENSE_DEVELOPMENT=true; elsewhere it is ignored with a warning.
   */
  license: {
    enabled: env('EGRADX_LICENSE_ENABLED', 'true') !== 'false',
    development: env('EGRADX_LICENSE_DEVELOPMENT', local ? 'true' : 'false') === 'true',
    developmentLicense: env('EGRADX_LICENSE_DEVELOPMENT_LICENSE', local ? 'true' : 'false') === 'true',
    file: env('EGRADX_LICENSE_FILE', ''),
    portalUrl: env('EGRADX_LICENSE_PORTAL_URL', ''),
  },
  /** As spring.data.web.pageable. */
  pageable: { defaultSize: 20, maxSize: 100 },
  /** As management.tracing and management.opentelemetry.tracing.export.otlp: the local profile makes spans but exports none. */
  tracing: {
    samplingProbability: Number(env('MANAGEMENT_TRACING_SAMPLING_PROBABILITY', '1.0')),
    otlpEndpoint: env('MANAGEMENT_OTLP_TRACING_ENDPOINT', 'http://localhost:4318/v1/traces'),
    exportEnabled: env('MANAGEMENT_OTLP_TRACING_EXPORT_ENABLED', local ? 'false' : 'true') === 'true',
  },
};
