import { createRoute, OpenAPIHono } from "@hono/zod-openapi";
import { swaggerUI } from "@hono/swagger-ui";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { getAppConfig, type Bindings } from "./env";
import { createDrupalModulesRouter } from "./modules/drupal-modules/router";
import { HealthResponseSchema } from "./modules/drupal-modules/schemas";

const healthRoute = createRoute({
  method: "get",
  path: "/health",
  tags: ["Infrastructure"],
  summary: "Health check",
  description: "Returns service health status without querying D1.",
  responses: {
    200: {
      description: "Service is healthy.",
      content: {
        "application/json": {
          schema: HealthResponseSchema,
        },
      },
    },
  },
});

export function createApp(): OpenAPIHono<{ Bindings: Bindings }> {
  const app = new OpenAPIHono<{ Bindings: Bindings }>({
    defaultHook: (result, c) => {
      if (!result.success) {
        const detail = result.error.issues
          .map((issue) => {
            const path = issue.path.length > 0 ? `${issue.path.map(String).join(".")}: ` : "";
            return `${path}${issue.message}`;
          })
          .join("; ");
        return c.json({ detail: detail || "Validation error." }, 422);
      }
      return undefined;
    },
  });

  app.use(
    "*",
    cors({
      origin: "*",
      allowMethods: ["GET", "POST", "OPTIONS"],
      allowHeaders: ["Content-Type", "If-None-Match"],
      exposeHeaders: ["ETag", "Cache-Control"],
    }),
  );

  app.onError((err, c) => {
    if (err instanceof SyntaxError) {
      return c.json({ detail: "Invalid JSON request body." }, 422);
    }
    if (err instanceof HTTPException) {
      if (err.status === 400 && err.message.toLowerCase().includes("json")) {
        return c.json({ detail: "Invalid JSON request body." }, 422);
      }
      return c.json({ detail: err.message }, err.status);
    }
    return c.json({ detail: "Internal server error." }, 500);
  });

  app.openapi(healthRoute, (c) => {
    return c.json({ status: "ok" as const }, 200);
  });

  const drupalModulesRouter = createDrupalModulesRouter();
  app.route("/api/v1/drupal-modules", drupalModulesRouter);

  app.doc31("/openapi.json", (c) => {
    const config = getAppConfig(c.env);
    return {
      openapi: "3.1.0",
      info: {
        title: config.appName,
        version: config.appVersion,
        description: [
          "Public Open Source API for querying Drupal contributed module releases compatible with a target Drupal core version, and for recording/querying real-world module upgrade outcomes.",
          "",
          "### Highlights",
          "- **Release compatibility (`/api/v1/drupal-modules/versions`)**: Fetches and caches release metadata from `updates.drupal.org` in Cloudflare D1, supporting HTTP conditional requests via `ETag` and `If-None-Match`.",
          "- **Upgrade history (`/api/v1/drupal-modules/upgrades`)**: Community-reported upgrade attempts between Drupal core major versions. Source module versions are automatically normalized to `major.minor` (e.g. `2.2.1` → `2.2`) while preserving the exact reported version.",
          "- **Public & rate-limited**: No API key is required. Read and write endpoints are protected by per-IP Cloudflare rate limits.",
        ].join("\n"),
        license: {
          name: "MIT",
          url: "https://opensource.org/licenses/MIT",
        },
      },
      tags: [
        {
          name: "Drupal Modules",
          description: "Query published contributed module releases compatible with a target Drupal core version.",
        },
        {
          name: "Drupal Module Upgrades",
          description: "Report and query historical outcomes of Drupal module upgrades between core major versions.",
        },
        {
          name: "Infrastructure",
          description: "Service health and operational status endpoints.",
        },
      ],
    };
  });

  app.get("/docs", swaggerUI({ url: "/openapi.json" }));

  return app;
}

const app = createApp();

export default app;
