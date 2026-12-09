import { z } from "@hono/zod-openapi";

export const ErrorResponseSchema = z
  .object({
    detail: z.string().openapi({
      description: "Human-readable explanation of why the request failed.",
      example: "Invalid Drupal core version: 'abc'. Expected format like '11', '11.0', or '11.1.0'.",
    }),
  })
  .openapi("ErrorResponse", {
    description: "Standard error payload returned on 4xx and 5xx responses.",
    example: {
      detail: "Invalid Drupal core version: 'abc'. Expected format like '11', '11.0', or '11.1.0'.",
    },
  });

export const HealthResponseSchema = z
  .object({
    status: z.literal("ok").openapi({
      description: "Health status indicator.",
      example: "ok",
    }),
  })
  .openapi("HealthResponse", {
    description: "Service health check response.",
    example: {
      status: "ok",
    },
  });

export const DrupalReleaseSchema = z
  .object({
    version: z.string().openapi({
      description: "Published release version string on drupal.org.",
      example: "3.1.0",
    }),
    tag: z.string().nullable().openapi({
      description: "Git tag associated with the release, if present.",
      example: "3.1.0",
    }),
    core_compatibility: z.string().nullable().openapi({
      description: "Composer-style Drupal core compatibility constraint declared by the release.",
      example: "^10.3 || ^11 || ^12",
    }),
    release_date: z.string().nullable().openapi({
      description: "UTC ISO-8601 publication timestamp of the release.",
      example: "2026-10-01T12:00:00.000Z",
    }),
    security_covered: z.boolean().openapi({
      description: "Whether the release is covered by the Drupal Security Team advisory policy.",
      example: true,
    }),
    insecure: z.boolean().openapi({
      description: "Whether the release is marked as insecure on drupal.org.",
      example: false,
    }),
    release_types: z.array(z.string()).openapi({
      description: "Release categories reported by drupal.org (e.g. Security update, Bug fixes, New features).",
      example: ["New features", "Bug fixes"],
    }),
  })
  .openapi("DrupalRelease", {
    description: "Published release of a contributed Drupal module compatible with the requested core version.",
  });

export const DrupalModuleStatusSchema = z
  .enum(["releases_found", "no_releases_found", "not_found"])
  .openapi("DrupalModuleStatus", {
    description:
      "Resolution status for the module: `releases_found` (compatible releases exist), `no_releases_found` (module exists but none match the requested core), or `not_found` (module does not exist on drupal.org).",
    example: "releases_found",
  });

export const DrupalModuleVersionResultSchema = z
  .object({
    machine_name: z.string().openapi({
      description: "Lowercase Drupal module machine name.",
      example: "commerce",
    }),
    status: DrupalModuleStatusSchema,
    found: z.boolean().openapi({
      description: "Whether the module exists on updates.drupal.org.",
      example: true,
    }),
    title: z.string().nullable().openapi({
      description: "Human-readable project title from drupal.org, or null if not found.",
      example: "Drupal Commerce",
    }),
    maintenance_status: z.string().openapi({
      description: "Project maintenance status reported by drupal.org.",
      example: "Actively maintained",
    }),
    synced_at: z.string().openapi({
      description: "UTC ISO-8601 timestamp when this module's metadata was last synced from drupal.org.",
      example: "2026-12-09T17:30:00.000Z",
    }),
    stale: z.boolean().openapi({
      description: "True when cached data was served after an upstream refresh failure.",
      example: false,
    }),
    releases: z.array(DrupalReleaseSchema).openapi({
      description: "Compatible published releases ordered from newest to oldest.",
    }),
  })
  .openapi("DrupalModuleVersionResult", {
    description: "Compatibility result for a single contributed Drupal module.",
  });

export const VersionsQuerySchema = z.object({
  core: z.string().openapi({
    param: { name: "core", in: "query" },
    description: "Target Drupal core version (e.g. `11`, `11.0`, `11.1.0`, `12`, `12.x`).",
    example: "11",
  }),
  modules: z.string().openapi({
    param: { name: "modules", in: "query" },
    description: "Comma-separated list of Drupal module machine names (up to 20 per request, e.g. `commerce,pathauto`).",
    example: "commerce,pathauto",
  }),
});

export const VersionsResponseSchema = z
  .object({
    core: z.string().openapi({
      description: "Normalized target Drupal core version evaluated.",
      example: "11",
    }),
    modules: z.array(DrupalModuleVersionResultSchema).openapi({
      description: "Per-module compatibility results in the same order requested.",
    }),
  })
  .openapi("VersionsResponse", {
    description: "Response payload for `GET /api/v1/drupal-modules/versions`.",
    example: {
      core: "11",
      modules: [
        {
          machine_name: "commerce",
          status: "releases_found",
          found: true,
          title: "Drupal Commerce",
          maintenance_status: "Actively maintained",
          synced_at: "2026-12-09T17:30:00.000Z",
          stale: false,
          releases: [
            {
              version: "3.1.0",
              tag: "3.1.0",
              core_compatibility: "^10.3 || ^11",
              release_date: "2026-10-01T12:00:00.000Z",
              security_covered: true,
              insecure: false,
              release_types: ["New features", "Bug fixes"],
            },
          ],
        },
        {
          machine_name: "pathauto",
          status: "releases_found",
          found: true,
          title: "Pathauto",
          maintenance_status: "Actively maintained",
          synced_at: "2026-12-09T17:30:00.000Z",
          stale: false,
          releases: [
            {
              version: "8.x-1.13",
              tag: "8.x-1.13",
              core_compatibility: "^9.4 || ^10 || ^11",
              release_date: "2026-08-15T09:00:00.000Z",
              security_covered: true,
              insecure: false,
              release_types: ["Bug fixes"],
            },
          ],
        },
      ],
    },
  });

export const UpgradeStatusSchema = z.enum(["success", "failed"]).openapi("UpgradeStatus", {
  description: "Outcome of the module upgrade attempt: `success` if it worked or `failed` if it failed.",
  example: "success",
});

export const CreateUpgradeRequestSchema = z
  .object({
    machine_name: z.string().min(1).max(128).openapi({
      description: "Lowercase Drupal module machine name (e.g. `commerce`, `pathauto`).",
      example: "commerce",
    }),
    from_version: z.string().min(1).max(64).openapi({
      description:
        "Source module version before upgrading (e.g. `2.2.1` or `2.2`). Automatically normalized to `major.minor` (`2.2`) for history grouping while preserving the exact version.",
      example: "2.2.1",
    }),
    to_version: z.string().min(1).max(64).openapi({
      description: "Exact target module version tested during the upgrade (e.g. `3.2.1`).",
      example: "3.2.1",
    }),
    from_core: z.string().min(1).max(32).openapi({
      description: "Source Drupal core version (e.g. `10` or `10.3`). Normalized to its major version (`10`).",
      example: "10",
    }),
    to_core: z.string().min(1).max(32).openapi({
      description: "Target Drupal core version (e.g. `11` or `11.0`). Normalized to its major version (`11`).",
      example: "11",
    }),
    status: UpgradeStatusSchema,
    notes: z.string().max(2000).nullable().optional().openapi({
      description:
        "Optional context about the outcome (Composer/Drush error output, breaking changes, or success notes). Each POST creates an independent record with its own notes.",
      example: "Clean upgrade with composer update and drush updb.",
    }),
  })
  .openapi("CreateUpgradeRequest", {
    description: "Request payload to record a Drupal module upgrade attempt between core major versions.",
    example: {
      machine_name: "commerce",
      from_version: "2.2.1",
      to_version: "3.2.1",
      from_core: "10",
      to_core: "11",
      status: "success",
      notes: "Clean upgrade with composer update and drush updb.",
    },
  });

export const UpgradeRecordSchema = z
  .object({
    id: z.number().int().openapi({
      description: "Unique identifier of the upgrade history record.",
      example: 1,
    }),
    machine_name: z.string().openapi({
      description: "Lowercase Drupal module machine name.",
      example: "commerce",
    }),
    from_version_minor: z.string().openapi({
      description: "Source module version normalized to `major.minor`.",
      example: "2.2",
    }),
    from_version_exact: z.string().openapi({
      description: "Exact source module version reported before normalization.",
      example: "2.2.1",
    }),
    to_version: z.string().openapi({
      description: "Exact target module version tested during the upgrade.",
      example: "3.2.1",
    }),
    from_core: z.number().int().openapi({
      description: "Normalized source Drupal core major version.",
      example: 10,
    }),
    to_core: z.number().int().openapi({
      description: "Normalized target Drupal core major version.",
      example: 11,
    }),
    status: UpgradeStatusSchema,
    notes: z.string().nullable().openapi({
      description: "Optional notes or error details associated with this upgrade attempt.",
      example: "Clean upgrade with composer update and drush updb.",
    }),
    reported_at: z.string().openapi({
      description: "UTC ISO-8601 timestamp when this upgrade attempt was recorded.",
      example: "2026-12-09T19:30:00.000Z",
    }),
  })
  .openapi("UpgradeRecord", {
    description: "Single historical record of a Drupal module upgrade attempt.",
    example: {
      id: 1,
      machine_name: "commerce",
      from_version_minor: "2.2",
      from_version_exact: "2.2.1",
      to_version: "3.2.1",
      from_core: 10,
      to_core: 11,
      status: "success",
      notes: "Clean upgrade with composer update and drush updb.",
      reported_at: "2026-12-09T19:30:00.000Z",
    },
  });

export const UpgradesQuerySchema = z.object({
  module: z.string().openapi({
    param: { name: "module", in: "query" },
    description: "Lowercase Drupal module machine name (e.g. `commerce`).",
    example: "commerce",
  }),
  from_version: z.string().openapi({
    param: { name: "from_version", in: "query" },
    description: "Current module version (e.g. `2.2.1` or `2.2`). Automatically normalized to `major.minor` (`2.2`) for querying.",
    example: "2.2.1",
  }),
  from_core: z.string().optional().openapi({
    param: { name: "from_core", in: "query" },
    description: "Optional filter by source Drupal core version (e.g. `10` or `10.3`).",
    example: "10",
  }),
  to_core: z.string().optional().openapi({
    param: { name: "to_core", in: "query" },
    description: "Optional filter by target Drupal core version (e.g. `11` or `11.0`).",
    example: "11",
  }),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(200)
    .default(50)
    .openapi({
      param: { name: "limit", in: "query" },
      description: "Maximum number of historical records to return (1..200, default 50).",
      example: 50,
    }),
});

export const UpgradesResponseSchema = z
  .object({
    machine_name: z.string().openapi({
      description: "Queried Drupal module machine name.",
      example: "commerce",
    }),
    queried_version: z.string().openapi({
      description: "Exact `from_version` value received in the query.",
      example: "2.2.1",
    }),
    from_version_minor: z.string().openapi({
      description: "Normalized `major.minor` version used to match upgrade history records.",
      example: "2.2",
    }),
    from_core: z.number().int().nullable().openapi({
      description: "Applied source Drupal core major version filter, or null if omitted.",
      example: 10,
    }),
    to_core: z.number().int().nullable().openapi({
      description: "Applied target Drupal core major version filter, or null if omitted.",
      example: 11,
    }),
    total: z.number().int().openapi({
      description: "Number of upgrade records returned in `upgrades`.",
      example: 2,
    }),
    upgrades: z.array(UpgradeRecordSchema).openapi({
      description: "Reported upgrade attempts matching the query, ordered from newest to oldest.",
    }),
  })
  .openapi("UpgradesResponse", {
    description: "Response payload for `GET /api/v1/drupal-modules/upgrades`.",
    example: {
      machine_name: "commerce",
      queried_version: "2.2.1",
      from_version_minor: "2.2",
      from_core: 10,
      to_core: 11,
      total: 2,
      upgrades: [
        {
          id: 2,
          machine_name: "commerce",
          from_version_minor: "2.2",
          from_version_exact: "2.2.3",
          to_version: "3.3.0",
          from_core: 10,
          to_core: 11,
          status: "failed",
          notes: "Breaking change in order entity schema during drush updb.",
          reported_at: "2026-12-09T18:00:00.000Z",
        },
        {
          id: 1,
          machine_name: "commerce",
          from_version_minor: "2.2",
          from_version_exact: "2.2.1",
          to_version: "3.2.1",
          from_core: 10,
          to_core: 11,
          status: "success",
          notes: "Clean upgrade with composer update and drush updb.",
          reported_at: "2026-12-09T17:00:00.000Z",
        },
      ],
    },
  });

export type VersionsResponse = z.infer<typeof VersionsResponseSchema>;
export type CreateUpgradeRequest = z.infer<typeof CreateUpgradeRequestSchema>;
export type UpgradeRecord = z.infer<typeof UpgradeRecordSchema>;
export type UpgradesResponse = z.infer<typeof UpgradesResponseSchema>;
