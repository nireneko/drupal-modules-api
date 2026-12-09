import { createRoute, OpenAPIHono } from "@hono/zod-openapi";
import { Scalar } from "@scalar/hono-api-reference";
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
        description:
          "Public Open Source API for querying Drupal contributed module releases and reporting module upgrade outcomes.",
      },
    };
  });

  app.get(
    "/docs",
    Scalar({
      url: "/openapi.json",
      pageTitle: "Drupal Modules API Docs",
    }),
  );

  return app;
}

const app = createApp();

export default app;
