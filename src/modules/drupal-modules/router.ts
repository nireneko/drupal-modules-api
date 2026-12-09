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
    "Returns published releases of one or more contributed Drupal modules compatible with the requested Drupal core version.",
  request: {
    query: VersionsQuerySchema,
  },
  responses: {
    200: {
      description: "Compatible module releases.",
      content: {
        "application/json": {
          schema: VersionsResponseSchema,
        },
      },
    },
    304: {
      description: "Not Modified (ETag matched If-None-Match).",
    },
    400: {
      description: "Invalid domain query parameter.",
      content: {
        "application/json": {
          schema: ErrorResponseSchema,
        },
      },
    },
    422: {
      description: "Missing or invalid schema parameters.",
      content: {
        "application/json": {
          schema: ErrorResponseSchema,
        },
      },
    },
    429: {
      description: "Rate limit exceeded.",
      content: {
        "application/json": {
          schema: ErrorResponseSchema,
        },
      },
    },
    502: {
      description: "Failed to fetch module metadata from updates.drupal.org on cache miss.",
      content: {
        "application/json": {
          schema: ErrorResponseSchema,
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
    "Appends a new record for a module upgrade attempt between Drupal core major versions.",
  request: {
    body: {
      required: true,
      content: {
        "application/json": {
          schema: CreateUpgradeRequestSchema,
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
      description: "Invalid domain field format.",
      content: {
        "application/json": {
          schema: ErrorResponseSchema,
        },
      },
    },
    422: {
      description: "Invalid JSON or schema validation error.",
      content: {
        "application/json": {
          schema: ErrorResponseSchema,
        },
      },
    },
    429: {
      description: "Rate limit exceeded.",
      content: {
        "application/json": {
          schema: ErrorResponseSchema,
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
    "Queries reported upgrade attempts for a module starting from its normalized major.minor version.",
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
      description: "Invalid domain query parameter.",
      content: {
        "application/json": {
          schema: ErrorResponseSchema,
        },
      },
    },
    422: {
      description: "Missing or invalid schema parameters.",
      content: {
        "application/json": {
          schema: ErrorResponseSchema,
        },
      },
    },
    429: {
      description: "Rate limit exceeded.",
      content: {
        "application/json": {
          schema: ErrorResponseSchema,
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
