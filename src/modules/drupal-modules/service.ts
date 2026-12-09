import { and, desc, eq, inArray } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import {
  drupalModuleCoreCompat,
  drupalModuleReleases,
  drupalModules,
  drupalModuleUpgradeHistory,
  type DrupalModuleReleaseRow,
  type DrupalModuleRow,
  type DrupalModuleUpgradeHistoryRow,
} from "../../db/schema";
import type { Database } from "../../db/client";
import { DrupalOrgClient, DrupalOrgError, type FetchedModule } from "./client";
import {
  compatibleCoreMajors,
  constraintMatchesCore,
  InvalidQueryError,
  normalizeMachineName,
  normalizeModuleVersionMinor,
  parseCoreVersion,
  validateModuleVersion,
} from "./semver";
import type {
  CreateUpgradeRequest,
  UpgradeRecord,
  UpgradesResponse,
  VersionsResponse,
} from "./schemas";

const MAX_FETCH_CONCURRENCY = 5;
const RELEASE_INSERT_CHUNK_SIZE = 10; // 10 rows * 9 params = 90 <= 100 D1 bind limit
const COMPAT_INSERT_CHUNK_SIZE = 30; // 30 rows * 3 params = 90 <= 100 D1 bind limit

function chunkArray<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    while (nextIndex < items.length) {
      const current = nextIndex++;
      const item = items[current];
      if (item !== undefined) {
        results[current] = await worker(item);
      }
    }
  }

  const workerCount = Math.min(limit, items.length);
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}

export class UpstreamFetchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UpstreamFetchError";
  }
}

export interface DrupalModulesServiceOptions {
  cacheTtlSeconds: number;
  maxModulesPerRequest: number;
  client: DrupalOrgClient;
  now?: () => Date;
}

interface ModuleWithReleases {
  module: DrupalModuleRow;
  releases: DrupalModuleReleaseRow[];
}

export class DrupalModulesService {
  private readonly db: Database;
  private readonly cacheTtlSeconds: number;
  private readonly maxModulesPerRequest: number;
  private readonly client: DrupalOrgClient;
  private readonly now: () => Date;

  constructor(db: Database, options: DrupalModulesServiceOptions) {
    this.db = db;
    this.cacheTtlSeconds = options.cacheTtlSeconds;
    this.maxModulesPerRequest = options.maxModulesPerRequest;
    this.client = options.client;
    this.now = options.now ?? (() => new Date());
  }

  parseModulesList(rawModules: string): string[] {
    const parts = rawModules
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part.length > 0);

    if (parts.length === 0) {
      throw new InvalidQueryError("At least one Drupal module machine name is required.");
    }

    const seen = new Set<string>();
    const deduped: string[] = [];

    for (const part of parts) {
      const normalized = normalizeMachineName(part);
      if (!seen.has(normalized)) {
        seen.add(normalized);
        deduped.push(normalized);
      }
    }

    if (deduped.length > this.maxModulesPerRequest) {
      throw new InvalidQueryError(
        `Maximum of ${this.maxModulesPerRequest} modules per request exceeded (received ${deduped.length}).`,
      );
    }

    return deduped;
  }

  private async loadModulesMap(machineNames: string[]): Promise<Map<string, ModuleWithReleases>> {
    const result = new Map<string, ModuleWithReleases>();
    if (machineNames.length === 0) {
      return result;
    }

    const moduleRows = await this.db
      .select()
      .from(drupalModules)
      .where(inArray(drupalModules.machineName, machineNames));

    if (moduleRows.length === 0) {
      return result;
    }

    const moduleIds = moduleRows.map((m) => m.id);
    const releaseRows = await this.db
      .select()
      .from(drupalModuleReleases)
      .where(inArray(drupalModuleReleases.moduleId, moduleIds));

    const releasesByModuleId = new Map<number, DrupalModuleReleaseRow[]>();
    for (const rel of releaseRows) {
      const list = releasesByModuleId.get(rel.moduleId);
      if (list) {
        list.push(rel);
      } else {
        releasesByModuleId.set(rel.moduleId, [rel]);
      }
    }

    for (const mod of moduleRows) {
      result.set(mod.machineName, {
        module: mod,
        releases: releasesByModuleId.get(mod.id) ?? [],
      });
    }

    return result;
  }

  private isExpired(syncedAtIso: string, nowMs: number): boolean {
    const syncedMs = Date.parse(syncedAtIso);
    if (Number.isNaN(syncedMs)) {
      return true;
    }
    return (nowMs - syncedMs) / 1000 > this.cacheTtlSeconds;
  }

  async upsertFetchedModule(fetched: FetchedModule): Promise<ModuleWithReleases> {
    const syncedAt = this.now().toISOString();

    const upsertedRows = await this.db
      .insert(drupalModules)
      .values({
        machineName: fetched.machineName,
        title: fetched.title,
        found: fetched.found,
        maintenanceStatus: fetched.maintenanceStatus,
        projectUsage: fetched.projectUsage,
        syncedAt,
      })
      .onConflictDoUpdate({
        target: drupalModules.machineName,
        set: {
          title: fetched.title,
          found: fetched.found,
          maintenanceStatus: fetched.maintenanceStatus,
          projectUsage: fetched.projectUsage,
          syncedAt,
        },
      })
      .returning();

    const moduleRow = upsertedRows[0];
    if (!moduleRow) {
      throw new Error(`Failed to upsert drupal_modules row for '${fetched.machineName}'`);
    }

    const moduleId = moduleRow.id;
    const statements: BatchItem<"sqlite">[] = [
      this.db.delete(drupalModuleReleases).where(eq(drupalModuleReleases.moduleId, moduleId)),
      this.db.delete(drupalModuleCoreCompat).where(eq(drupalModuleCoreCompat.moduleId, moduleId)),
    ];

    const seenVersions = new Set<string>();
    const uniqueReleases = fetched.releases.filter((rel) => {
      if (seenVersions.has(rel.version)) {
        return false;
      }
      seenVersions.add(rel.version);
      return true;
    });

    if (uniqueReleases.length > 0) {
      const releaseChunks = chunkArray(uniqueReleases, RELEASE_INSERT_CHUNK_SIZE);
      for (const chunk of releaseChunks) {
        statements.push(
          this.db.insert(drupalModuleReleases).values(
            chunk.map((rel) => ({
              moduleId,
              version: rel.version,
              tag: rel.tag,
              coreCompatibility: rel.coreCompatibility,
              releaseStatus: rel.releaseStatus,
              releaseDate: rel.releaseDate,
              securityCovered: rel.securityCovered,
              insecure: rel.insecure,
              releaseTypes: rel.releaseTypes,
            })),
          ),
        );
      }

      const compatRows: Array<{
        moduleId: number;
        releaseVersion: string;
        coreMajor: number;
      }> = [];

      for (const rel of uniqueReleases) {
        const majors = compatibleCoreMajors(rel.coreCompatibility);
        for (const coreMajor of majors) {
          compatRows.push({
            moduleId,
            releaseVersion: rel.version,
            coreMajor,
          });
        }
      }

      if (compatRows.length > 0) {
        const compatChunks = chunkArray(compatRows, COMPAT_INSERT_CHUNK_SIZE);
        for (const chunk of compatChunks) {
          statements.push(this.db.insert(drupalModuleCoreCompat).values(chunk));
        }
      }
    }

    const [firstStmt, ...restStmts] = statements;
    if (firstStmt) {
      await this.db.batch([firstStmt, ...restStmts]);
    }

    const persistedReleases = await this.db
      .select()
      .from(drupalModuleReleases)
      .where(eq(drupalModuleReleases.moduleId, moduleId));

    return {
      module: moduleRow,
      releases: persistedReleases,
    };
  }

  async getVersions(rawCore: string, rawModules: string): Promise<VersionsResponse> {
    const targetCore = parseCoreVersion(rawCore);
    const machineNames = this.parseModulesList(rawModules);

    const cachedMap = await this.loadModulesMap(machineNames);
    const nowMs = this.now().getTime();

    const toRefresh = machineNames.filter((name) => {
      const entry = cachedMap.get(name);
      if (!entry) return true;
      return this.isExpired(entry.module.syncedAt, nowMs);
    });

    const staleSet = new Set<string>();

    if (toRefresh.length > 0) {
      type RefreshOutcome =
        | { name: string; ok: true; data: ModuleWithReleases }
        | { name: string; ok: false; error: Error };

      const outcomes = await mapWithConcurrency<string, RefreshOutcome>(
        toRefresh,
        MAX_FETCH_CONCURRENCY,
        async (name) => {
          try {
            const fetched = await this.client.fetchModule(name);
            const persisted = await this.upsertFetchedModule(fetched);
            return { name, ok: true, data: persisted };
          } catch (err) {
            const error = err instanceof Error ? err : new DrupalOrgError(String(err));
            return { name, ok: false, error };
          }
        },
      );

      for (const outcome of outcomes) {
        if (outcome.ok) {
          cachedMap.set(outcome.name, outcome.data);
        } else if (cachedMap.has(outcome.name)) {
          staleSet.add(outcome.name);
        } else {
          throw new UpstreamFetchError(
            `No se pudo consultar '${outcome.name}' en drupal.org: ${outcome.error.message}`,
          );
        }
      }
    }

    const modules = machineNames.map((name) => {
      const entry = cachedMap.get(name);
      if (!entry) {
        throw new UpstreamFetchError(
          `No se pudo consultar '${name}' en drupal.org: sin datos en caché.`,
        );
      }

      const { module: mod, releases } = entry;
      const stale = staleSet.has(name);

      if (!mod.found) {
        return {
          machine_name: mod.machineName,
          status: "not_found" as const,
          found: false,
          title: mod.title,
          maintenance_status: mod.maintenanceStatus,
          synced_at: mod.syncedAt,
          stale,
          releases: [],
        };
      }

      const compatibleReleases = releases
        .filter(
          (rel) =>
            rel.releaseStatus === "published" &&
            constraintMatchesCore(rel.coreCompatibility, targetCore),
        )
        .map((rel) => ({
          version: rel.version,
          tag: rel.tag,
          core_compatibility: rel.coreCompatibility,
          release_date: rel.releaseDate,
          security_covered: rel.securityCovered,
          insecure: rel.insecure,
          release_types: Array.isArray(rel.releaseTypes) ? rel.releaseTypes : [],
        }));

      return {
        machine_name: mod.machineName,
        status:
          compatibleReleases.length > 0
            ? ("releases_found" as const)
            : ("no_releases_found" as const),
        found: true,
        title: mod.title,
        maintenance_status: mod.maintenanceStatus,
        synced_at: mod.syncedAt,
        stale,
        releases: compatibleReleases,
      };
    });

    return {
      core: targetCore.raw,
      modules,
    };
  }
}

export class DrupalModuleUpgradesService {
  private readonly db: Database;
  private readonly now: () => Date;

  constructor(db: Database, now?: () => Date) {
    this.db = db;
    this.now = now ?? (() => new Date());
  }

  private mapRow(row: DrupalModuleUpgradeHistoryRow): UpgradeRecord {
    return {
      id: row.id,
      machine_name: row.machineName,
      from_version_minor: row.fromVersionMinor,
      from_version_exact: row.fromVersionExact,
      to_version: row.toVersion,
      from_core: row.fromCoreMajor,
      to_core: row.toCoreMajor,
      status: row.status === "failed" ? "failed" : "success",
      notes: row.notes,
      reported_at: row.reportedAt,
    };
  }

  async createUpgrade(input: CreateUpgradeRequest): Promise<UpgradeRecord> {
    const machineName = normalizeMachineName(input.machine_name);
    const fromVersionExact = validateModuleVersion(input.from_version);
    const fromVersionMinor = normalizeModuleVersionMinor(fromVersionExact);
    const toVersion = validateModuleVersion(input.to_version);
    const fromCore = parseCoreVersion(input.from_core);
    const toCore = parseCoreVersion(input.to_core);

    let notes: string | null = null;
    if (typeof input.notes === "string") {
      const trimmedNotes = input.notes.trim();
      notes = trimmedNotes.length > 0 ? trimmedNotes : null;
    }

    const reportedAt = this.now().toISOString();

    const inserted = await this.db
      .insert(drupalModuleUpgradeHistory)
      .values({
        machineName,
        fromVersionMinor,
        fromVersionExact,
        toVersion,
        fromCoreMajor: fromCore.major,
        toCoreMajor: toCore.major,
        status: input.status,
        notes,
        reportedAt,
      })
      .returning();

    const row = inserted[0];
    if (!row) {
      throw new Error("Failed to insert upgrade history record.");
    }

    return this.mapRow(row);
  }

  async listUpgrades(params: {
    module: string;
    fromVersion: string;
    fromCore?: string;
    toCore?: string;
    limit: number;
  }): Promise<UpgradesResponse> {
    const machineName = normalizeMachineName(params.module);
    const queriedVersion = validateModuleVersion(params.fromVersion);
    const fromVersionMinor = normalizeModuleVersionMinor(queriedVersion);

    let fromCoreMajor: number | null = null;
    if (params.fromCore !== undefined && params.fromCore.trim().length > 0) {
      fromCoreMajor = parseCoreVersion(params.fromCore).major;
    }

    let toCoreMajor: number | null = null;
    if (params.toCore !== undefined && params.toCore.trim().length > 0) {
      toCoreMajor = parseCoreVersion(params.toCore).major;
    }

    const conditions = [
      eq(drupalModuleUpgradeHistory.machineName, machineName),
      eq(drupalModuleUpgradeHistory.fromVersionMinor, fromVersionMinor),
    ];

    if (fromCoreMajor !== null) {
      conditions.push(eq(drupalModuleUpgradeHistory.fromCoreMajor, fromCoreMajor));
    }
    if (toCoreMajor !== null) {
      conditions.push(eq(drupalModuleUpgradeHistory.toCoreMajor, toCoreMajor));
    }

    const rows = await this.db
      .select()
      .from(drupalModuleUpgradeHistory)
      .where(and(...conditions))
      .orderBy(desc(drupalModuleUpgradeHistory.reportedAt), desc(drupalModuleUpgradeHistory.id))
      .limit(params.limit);

    const upgrades = rows.map((row) => this.mapRow(row));

    return {
      machine_name: machineName,
      queried_version: queriedVersion,
      from_version_minor: fromVersionMinor,
      from_core: fromCoreMajor,
      to_core: toCoreMajor,
      total: upgrades.length,
      upgrades,
    };
  }
}

export async function computeWeaklessEtag(jsonPayload: string): Promise<string> {
  const bytes = new TextEncoder().encode(jsonPayload);
  const hashBuffer = await crypto.subtle.digest("SHA-256", bytes);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  const hex = hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
  return `"${hex.slice(0, 32)}"`;
}
