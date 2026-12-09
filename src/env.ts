export interface RateLimitOutcome {
  success: boolean;
}

export interface RateLimiterBinding {
  limit(options: { key: string }): Promise<RateLimitOutcome>;
}

export interface Bindings {
  DB: D1Database;
  READ_LIMITER: RateLimiterBinding;
  WRITE_LIMITER: RateLimiterBinding;
  APP_NAME: string;
  APP_VERSION: string;
  API_V1_PREFIX: string;
  DRUPAL_CACHE_TTL_SECONDS: string;
  DRUPAL_HTTP_CACHE_MAX_AGE_SECONDS: string;
  DRUPAL_REQUEST_TIMEOUT_SECONDS: string;
  DRUPAL_MAX_MODULES_PER_REQUEST: string;
}

export interface AppConfig {
  appName: string;
  appVersion: string;
  apiV1Prefix: string;
  cacheTtlSeconds: number;
  httpCacheMaxAgeSeconds: number;
  requestTimeoutSeconds: number;
  maxModulesPerRequest: number;
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (!value) {
    return fallback;
  }
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function getAppConfig(env: Bindings): AppConfig {
  return {
    appName: env.APP_NAME || "Drupal Modules API",
    appVersion: env.APP_VERSION || "1.0.0",
    apiV1Prefix: env.API_V1_PREFIX || "/api/v1",
    cacheTtlSeconds: parsePositiveInt(env.DRUPAL_CACHE_TTL_SECONDS, 1209600),
    httpCacheMaxAgeSeconds: parsePositiveInt(env.DRUPAL_HTTP_CACHE_MAX_AGE_SECONDS, 86400),
    requestTimeoutSeconds: parsePositiveInt(env.DRUPAL_REQUEST_TIMEOUT_SECONDS, 15),
    maxModulesPerRequest: parsePositiveInt(env.DRUPAL_MAX_MODULES_PER_REQUEST, 20),
  };
}
