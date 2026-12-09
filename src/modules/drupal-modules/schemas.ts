import { z } from "@hono/zod-openapi";

export const ErrorResponseSchema = z
  .object({
    detail: z.string().openapi({
      example: "Mensaje descriptivo del motivo del error.",
    }),
  })
  .openapi("ErrorResponse");

export const HealthResponseSchema = z
  .object({
    status: z.literal("ok").openapi({ example: "ok" }),
  })
  .openapi("HealthResponse");

export const DrupalReleaseSchema = z
  .object({
    version: z.string().openapi({ example: "3.1.0" }),
    tag: z.string().nullable().openapi({ example: "3.1.0" }),
    core_compatibility: z.string().nullable().openapi({ example: "^10.3 || ^11 || ^12" }),
    release_date: z.string().nullable().openapi({ example: "2026-10-01T12:00:00.000Z" }),
    security_covered: z.boolean().openapi({ example: true }),
    insecure: z.boolean().openapi({ example: false }),
    release_types: z.array(z.string()).openapi({ example: ["New features", "Bug fixes"] }),
  })
  .openapi("DrupalRelease");

export const DrupalModuleStatusSchema = z.enum([
  "releases_found",
  "no_releases_found",
  "not_found",
]);

export const DrupalModuleVersionResultSchema = z
  .object({
    machine_name: z.string().openapi({ example: "commerce" }),
    status: DrupalModuleStatusSchema.openapi({ example: "releases_found" }),
    found: z.boolean().openapi({ example: true }),
    title: z.string().nullable().openapi({ example: "Drupal Commerce" }),
    maintenance_status: z.string().openapi({ example: "Actively maintained" }),
    synced_at: z.string().openapi({ example: "2026-12-09T17:30:00.000Z" }),
    stale: z.boolean().openapi({ example: false }),
    releases: z.array(DrupalReleaseSchema),
  })
  .openapi("DrupalModuleVersionResult");

export const VersionsQuerySchema = z.object({
  core: z.string().openapi({
    param: { name: "core", in: "query" },
    description: "Target Drupal core version (e.g. 12, 12.0, 12.1, 12.1.0, 12.x).",
    example: "12",
  }),
  modules: z.string().openapi({
    param: { name: "modules", in: "query" },
    description: "Comma-separated list of Drupal module machine names (e.g. commerce,pathauto).",
    example: "commerce,pathauto",
  }),
});

export const VersionsResponseSchema = z
  .object({
    core: z.string().openapi({ example: "12" }),
    modules: z.array(DrupalModuleVersionResultSchema),
  })
  .openapi("VersionsResponse");

export const UpgradeStatusSchema = z.enum(["success", "failed"]);

export const CreateUpgradeRequestSchema = z
  .object({
    machine_name: z.string().min(1).max(128).openapi({ example: "commerce" }),
    from_version: z.string().min(1).max(64).openapi({ example: "2.2.1" }),
    to_version: z.string().min(1).max(64).openapi({ example: "3.2.1" }),
    from_core: z.string().min(1).max(32).openapi({ example: "10" }),
    to_core: z.string().min(1).max(32).openapi({ example: "11" }),
    status: UpgradeStatusSchema.openapi({ example: "success" }),
    notes: z.string().max(2000).nullable().optional().openapi({
      example: "Actualización limpia con drush updb y composer update.",
    }),
  })
  .openapi("CreateUpgradeRequest");

export const UpgradeRecordSchema = z
  .object({
    id: z.number().int().openapi({ example: 1 }),
    machine_name: z.string().openapi({ example: "commerce" }),
    from_version_minor: z.string().openapi({ example: "2.2" }),
    from_version_exact: z.string().openapi({ example: "2.2.1" }),
    to_version: z.string().openapi({ example: "3.2.1" }),
    from_core: z.number().int().openapi({ example: 10 }),
    to_core: z.number().int().openapi({ example: 11 }),
    status: UpgradeStatusSchema.openapi({ example: "success" }),
    notes: z.string().nullable().openapi({
      example: "Actualización limpia con drush updb y composer update.",
    }),
    reported_at: z.string().openapi({ example: "2026-12-09T19:30:00.000Z" }),
  })
  .openapi("UpgradeRecord");

export const UpgradesQuerySchema = z.object({
  module: z.string().openapi({
    param: { name: "module", in: "query" },
    description: "Drupal module machine name.",
    example: "commerce",
  }),
  from_version: z.string().openapi({
    param: { name: "from_version", in: "query" },
    description: "Current module version (normalized to major.minor for filtering).",
    example: "2.2.1",
  }),
  from_core: z.string().optional().openapi({
    param: { name: "from_core", in: "query" },
    description: "Optional source Drupal core version filter.",
    example: "10",
  }),
  to_core: z.string().optional().openapi({
    param: { name: "to_core", in: "query" },
    description: "Optional target Drupal core version filter.",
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
      description: "Maximum number of upgrade records to return (1..200).",
      example: 50,
    }),
});

export const UpgradesResponseSchema = z
  .object({
    machine_name: z.string().openapi({ example: "commerce" }),
    queried_version: z.string().openapi({ example: "2.2.1" }),
    from_version_minor: z.string().openapi({ example: "2.2" }),
    from_core: z.number().int().nullable().openapi({ example: 10 }),
    to_core: z.number().int().nullable().openapi({ example: 11 }),
    total: z.number().int().openapi({ example: 2 }),
    upgrades: z.array(UpgradeRecordSchema),
  })
  .openapi("UpgradesResponse");

export type VersionsResponse = z.infer<typeof VersionsResponseSchema>;
export type CreateUpgradeRequest = z.infer<typeof CreateUpgradeRequestSchema>;
export type UpgradeRecord = z.infer<typeof UpgradeRecordSchema>;
export type UpgradesResponse = z.infer<typeof UpgradesResponseSchema>;
