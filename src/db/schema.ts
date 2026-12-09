import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

export const drupalModules = sqliteTable(
  "drupal_modules",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    machineName: text("machine_name").notNull().unique(),
    title: text("title"),
    found: integer("found", { mode: "boolean" }).notNull().default(true),
    maintenanceStatus: text("maintenance_status").notNull().default("unknown"),
    projectUsage: integer("project_usage"),
    syncedAt: text("synced_at").notNull(),
  },
  (table) => [index("idx_drupal_modules_synced_at").on(table.syncedAt)],
);

export const drupalModuleReleases = sqliteTable(
  "drupal_module_releases",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    moduleId: integer("module_id")
      .notNull()
      .references(() => drupalModules.id, { onDelete: "cascade" }),
    version: text("version").notNull(),
    tag: text("tag"),
    coreCompatibility: text("core_compatibility"),
    releaseStatus: text("release_status").notNull(),
    releaseDate: text("release_date"),
    securityCovered: integer("security_covered", { mode: "boolean" }).notNull().default(false),
    insecure: integer("insecure", { mode: "boolean" }).notNull().default(false),
    releaseTypes: text("release_types", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default([]),
  },
  (table) => [
    index("idx_drupal_module_releases_module_id").on(table.moduleId),
    uniqueIndex("uq_drupal_module_releases_module_version").on(table.moduleId, table.version),
  ],
);

export const drupalModuleCoreCompat = sqliteTable(
  "drupal_module_core_compat",
  {
    moduleId: integer("module_id")
      .notNull()
      .references(() => drupalModules.id, { onDelete: "cascade" }),
    releaseVersion: text("release_version").notNull(),
    coreMajor: integer("core_major").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.moduleId, table.releaseVersion, table.coreMajor] }),
    index("idx_drupal_module_core_compat_core_major").on(table.coreMajor),
  ],
);

export const drupalModuleUpgradeHistory = sqliteTable(
  "drupal_module_upgrade_history",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    machineName: text("machine_name").notNull(),
    fromVersionMinor: text("from_version_minor").notNull(),
    fromVersionExact: text("from_version_exact").notNull(),
    toVersion: text("to_version").notNull(),
    fromCoreMajor: integer("from_core_major").notNull(),
    toCoreMajor: integer("to_core_major").notNull(),
    status: text("status").notNull(),
    notes: text("notes"),
    reportedAt: text("reported_at").notNull(),
  },
  (table) => [
    index("idx_drupal_module_upgrade_history_machine_name").on(table.machineName),
    index("idx_drupal_module_upgrade_history_from_version_minor").on(table.fromVersionMinor),
    index("idx_drupal_module_upgrade_history_reported_at").on(table.reportedAt),
  ],
);

export type DrupalModuleRow = typeof drupalModules.$inferSelect;
export type DrupalModuleReleaseRow = typeof drupalModuleReleases.$inferSelect;
export type DrupalModuleUpgradeHistoryRow = typeof drupalModuleUpgradeHistory.$inferSelect;
