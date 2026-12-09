import { createRoute, OpenAPIHono } from "@hono/zod-openapi";
import type { Context } from "hono";
import { createDb } from "../../db/client";
import { getAppConfig, type Bindings, type RateLimiterBinding } from "../../env";
import { DrupalOrgClient } from "./client";
import {
  CreateUpgradeRequestSchema,
  ErrorResponseSchema,
  UpgradeRecordSchema,
  UpgradesQuerySchema,
  UpgradesResponseSchema,
  VersionsQuerySchema,
  VersionsResponseSchema,
} from "./schemas";
import { InvalidQueryError } from "./semver";
import {
  computeWeaklessEtag,
  DrupalModulesService,
  DrupalModuleUpgradesService,
  UpstreamFetchError,
} from "./service";

const RATE_LIMIT_MESSAGE = "Demasiadas peticiones. Inténtalo de nuevo en unos segundos.";

function formatZodIssues(issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>): string {
  if (issues.length === 0) {
    return "Validation error.";
  }
  return issues
    .map((issue) => {
      const path = issue.path.length > 0 ? `${issue.path.map(String).join(".")}: ` : "";
      return `${path}${issue.message}`;
    })
    .join("; ");
}

async function checkRateLimit(
  c: Context<{ Bindings: Bindings }>,
  limiter: RateLimiterBinding | undefined,
): Promise<boolean> {
  if (!limiter) {
    return true;
  }
  const clientIp = c.req.header("cf-connecting-ip") ?? "unknown";
  const outcome = await limiter.limit({ key: clientIp });
  return outcome.success;
}

const getVersionsRoute = createRoute({
  method: "get",
  path: "/versions",
  tags: ["Drupal Modules"],
  summary: "List compatible Drupal module releases",
  description:
    "Returns published releases of one or more contributed Drupal modules compatible with the requested Drupal core version. Metadata is fetched from `updates.drupal.org` and cached in D1. Supports conditional HTTP requests via `ETag` and `If-None-Match` (`304 Not Modified`).",
  request: {
    query: VersionsQuerySchema,
  },
  responses: {
    200: {
      description: "Compatible module releases.",
      headers: {
        ETag: {
          description: "SHA-256 content hash for conditional caching with `If-None-Match`.",
          schema: { type: "string", example: '"a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4"' },
        },
        "Cache-Control": {
          description: "HTTP cache directive for public responses.",
          schema: { type: "string", example: "public, max-age=86400" },
        },
      },
      content: {
        "application/json": {
          schema: VersionsResponseSchema,
        },
      },
    },
    304: {
      description: "Not Modified — client already has the latest payload matching `If-None-Match`.",
      headers: {
        ETag: {
          description: "Matching ETag of the unchanged payload.",
          schema: { type: "string", example: '"a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4"' },
        },
        "Cache-Control": {
          description: "HTTP cache directive for public responses.",
          schema: { type: "string", example: "public, max-age=86400" },
        },
      },
    },
    400: {
      description: "Invalid Drupal core version or module machine name.",
      content: {
        "application/json": {
          schema: ErrorResponseSchema,
          example: {
            detail: "Invalid Drupal core version: 'abc'. Expected format like '11', '11.0', or '11.1.0'.",
          },
        },
      },
    },
    422: {
      description: "Missing or invalid query parameters.",
      content: {
        "application/json": {
          schema: ErrorResponseSchema,
          example: {
            detail: "core: Required; modules: Required",
          },
        },
      },
    },
    429: {
      description: "Rate limit exceeded for client IP.",
      content: {
        "application/json": {
          schema: ErrorResponseSchema,
          example: {
            detail: RATE_LIMIT_MESSAGE,
          },
        },
      },
    },
    502: {
      description: "Failed to fetch module metadata from updates.drupal.org on cache miss.",
      content: {
        "application/json": {
          schema: ErrorResponseSchema,
          example: {
            detail: "Failed to fetch release history for 'commerce' from updates.drupal.org.",
          },
        },
      },
    },
  },
});

const createUpgradeRoute = createRoute({
  method: "post",
  path: "/upgrades",
  tags: ["Drupal Module Upgrades"],
  summary: "Report a Drupal module upgrade attempt",
  description:
    "Appends a new record to the upgrade history indicating whether upgrading a contributed module from a source version (automatically normalized to `major.minor`, e.g. `2.2.1` → `2.2`, while also preserving the exact version) to an exact target version (e.g. `3.2.1`) between two Drupal core major versions (e.g. `10` → `11`) succeeded (`success`) or failed (`failed`). Every POST creates an independent record with its own notes and timestamp.",
  request: {
    body: {
      required: true,
      content: {
        "application/json": {
          schema: CreateUpgradeRequestSchema,
          examples: {
            successfulUpgrade: {
              summary: "Successful upgrade",
              value: {
                machine_name: "commerce",
                from_version: "2.2.1",
                to_version: "3.2.1",
                from_core: "10",
                to_core: "11",
                status: "success",
                notes: "Clean upgrade with composer update and drush updb.",
              },
            },
            failedUpgrade: {
              summary: "Failed upgrade",
              value: {
                machine_name: "commerce",
                from_version: "2.2.3",
                to_version: "3.3.0",
                from_core: "10",
                to_core: "11",
                status: "failed",
                notes: "Composer dependency conflict with drupal/core ^11.",
              },
            },
          },
        },
      },
    },
  },
  responses: {
    201: {
      description: "Upgrade attempt recorded.",
      content: {
        "application/json": {
          schema: UpgradeRecordSchema,
        },
      },
    },
    400: {
      description: "Invalid module machine name, version string, or Drupal core version.",
      content: {
        "application/json": {
          schema: ErrorResponseSchema,
          example: {
            detail: "Invalid module machine name: 'Invalid-Module!'.",
          },
        },
      },
    },
    422: {
      description: "Invalid JSON or schema validation error.",
      content: {
        "application/json": {
          schema: ErrorResponseSchema,
          example: {
            detail: "status: Invalid option: expected one of \"success\"|\"failed\"",
          },
        },
      },
    },
    429: {
      description: "Rate limit exceeded for client IP.",
      content: {
        "application/json": {
          schema: ErrorResponseSchema,
          example: {
            detail: RATE_LIMIT_MESSAGE,
          },
        },
      },
    },
  },
});

const listUpgradesRoute = createRoute({
  method: "get",
  path: "/upgrades",
  tags: ["Drupal Module Upgrades"],
  summary: "List Drupal module upgrade history",
  description:
    "Returns historical records of successful and failed upgrade attempts for a module starting from its current version, ordered from newest to oldest. Any patch version (`2.2.1`, `2.2.2`, `2.2.3`) is automatically normalized to `major.minor` (`2.2`) before querying. Supports optional filtering by `from_core` and `to_core`.",
  request: {
    query: UpgradesQuerySchema,
  },
  responses: {
    200: {
      description: "Matching upgrade history records.",
      content: {
        "application/json": {
          schema: UpgradesResponseSchema,
        },
      },
    },
    400: {
      description: "Invalid module machine name, version, or core filter.",
      content: {
        "application/json": {
          schema: ErrorResponseSchema,
          example: {
            detail: "Invalid module version: 'not-a-version'.",
          },
        },
      },
    },
    422: {
      description: "Missing or invalid query parameters.",
      content: {
        "application/json": {
          schema: ErrorResponseSchema,
          example: {
            detail: "module: Required; from_version: Required",
          },
        },
      },
    },
    429: {
      description: "Rate limit exceeded for client IP.",
      content: {
        "application/json": {
          schema: ErrorResponseSchema,
          example: {
            detail: RATE_LIMIT_MESSAGE,
          },
        },
      },
    },
  },
});

export function createDrupalModulesRouter(): OpenAPIHono<{ Bindings: Bindings }> {
  const router = new OpenAPIHono<{ Bindings: Bindings }>({
    defaultHook: (result, c) => {
      if (!result.success) {
        return c.json({ detail: formatZodIssues(result.error.issues) }, 422);
      }
      return undefined;
    },
  });

  router.openapi(getVersionsRoute, async (c) => {
    const allowed = await checkRateLimit(c, c.env.READ_LIMITER);
    if (!allowed) {
      return c.json({ detail: RATE_LIMIT_MESSAGE }, 429);
    }

    const { core, modules } = c.req.valid("query");
    const config = getAppConfig(c.env);
    const db = createDb(c.env.DB);
    const client = new DrupalOrgClient({ timeoutSeconds: config.requestTimeoutSeconds });
    const service = new DrupalModulesService(db, {
      cacheTtlSeconds: config.cacheTtlSeconds,
      maxModulesPerRequest: config.maxModulesPerRequest,
      client,
    });

    try {
      const payload = await service.getVersions(core, modules);
      const jsonBody = JSON.stringify(payload);
      const etag = await computeWeaklessEtag(jsonBody);
      const cacheControl = `public, max-age=${config.httpCacheMaxAgeSeconds}`;

      if (c.req.header("if-none-match") === etag) {
        return new Response(null, {
          status: 304,
          headers: {
            "Cache-Control": cacheControl,
            ETag: etag,
          },
        });
      }

      return new Response(jsonBody, {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": cacheControl,
          ETag: etag,
        },
      });
    } catch (err) {
      if (err instanceof InvalidQueryError) {
        return c.json({ detail: err.message }, 400);
      }
      if (err instanceof UpstreamFetchError) {
        return c.json({ detail: err.message }, 502);
      }
      throw err;
    }
  });

  router.openapi(createUpgradeRoute, async (c) => {
    const allowed = await checkRateLimit(c, c.env.WRITE_LIMITER);
    if (!allowed) {
      return c.json({ detail: RATE_LIMIT_MESSAGE }, 429);
    }

    const body = c.req.valid("json");
    const db = createDb(c.env.DB);
    const service = new DrupalModuleUpgradesService(db);

    try {
      const created = await service.createUpgrade(body);
      return c.json(created, 201);
    } catch (err) {
      if (err instanceof InvalidQueryError) {
        return c.json({ detail: err.message }, 400);
      }
      throw err;
    }
  });

  router.openapi(listUpgradesRoute, async (c) => {
    const allowed = await checkRateLimit(c, c.env.READ_LIMITER);
    if (!allowed) {
      return c.json({ detail: RATE_LIMIT_MESSAGE }, 429);
    }

    const { module, from_version, from_core, to_core, limit } = c.req.valid("query");
    const db = createDb(c.env.DB);
    const service = new DrupalModuleUpgradesService(db);

    try {
      const response = await service.listUpgrades({
        module,
        fromVersion: from_version,
        fromCore: from_core,
        toCore: to_core,
        limit,
      });
      return c.json(response, 200);
    } catch (err) {
      if (err instanceof InvalidQueryError) {
        return c.json({ detail: err.message }, 400);
      }
      throw err;
    }
  });

  return router;
}
