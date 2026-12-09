import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../src/index";
import type { Bindings } from "../src/env";

const COMMERCE_XML = `<?xml version="1.0" encoding="utf-8"?>
<project>
  <title>Drupal Commerce</title>
  <terms>
    <term>
      <name>Maintenance status</name>
      <value>Actively maintained</value>
    </term>
  </terms>
  <releases>
    <release>
      <version>3.1.0</version>
      <tag>3.1.0</tag>
      <status>published</status>
      <date>1790856000</date>
      <core_compatibility>^10.3 || ^11 || ^12</core_compatibility>
      <security covered="1">Covered</security>
      <terms>
        <term>
          <name>Release type</name>
          <value>New features</value>
        </term>
      </terms>
    </release>
    <release>
      <version>3.0.0-unpublished</version>
      <tag>3.0.0-unpublished</tag>
      <status>unpublished</status>
      <date>1790000000</date>
      <core_compatibility>^12</core_compatibility>
      <terms>
        <term>
          <name>Release type</name>
          <value>Bug fixes</value>
        </term>
      </terms>
    </release>
  </releases>
</project>`;

const PATHAUTO_XML = `<?xml version="1.0" encoding="utf-8"?>
<project>
  <title>Pathauto</title>
  <terms>
    <term>
      <name>Maintenance status</name>
      <value>Actively maintained</value>
    </term>
  </terms>
  <releases>
    <release>
      <version>8.x-1.13</version>
      <tag>8.x-1.13</tag>
      <status>published</status>
      <date>1700000000</date>
      <core_compatibility>^10 || ^11</core_compatibility>
      <security covered="1">Covered</security>
    </release>
  </releases>
</project>`;

const ERROR_XML = `<?xml version="1.0" encoding="utf-8"?>
<error>No release history was found</error>`;

function getTestEnv(overrides: Partial<Bindings> = {}): Bindings {
  return {
    ...env,
    ...overrides,
  };
}

async function resetDb(): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM drupal_module_core_compat"),
    env.DB.prepare("DELETE FROM drupal_module_releases"),
    env.DB.prepare("DELETE FROM drupal_modules"),
    env.DB.prepare("DELETE FROM drupal_module_upgrade_history"),
  ]);
}

function getRequestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

describe("Drupal Modules API integration tests (D1)", () => {
  beforeEach(async () => {
    await resetDb();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("GET /health returns 200 { status: 'ok' }", async () => {
    const res = await app.request("/health", {}, getTestEnv());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
  });

  it("GET /openapi.json and GET /docs expose OpenAPI 3.1 with all 3 endpoints and status codes", async () => {
    const openApiRes = await app.request("/openapi.json", {}, getTestEnv());
    expect(openApiRes.status).toBe(200);
    const spec = (await openApiRes.json()) as {
      openapi: string;
      paths: Record<string, Record<string, { responses: Record<string, unknown> }>>;
    };
    expect(spec.openapi).toMatch(/^3\.1/);
    expect(spec.paths["/api/v1/drupal-modules/versions"]?.get).toBeDefined();
    expect(spec.paths["/api/v1/drupal-modules/upgrades"]?.post).toBeDefined();
    expect(spec.paths["/api/v1/drupal-modules/upgrades"]?.get).toBeDefined();

    const versionsResponses = spec.paths["/api/v1/drupal-modules/versions"]?.get?.responses ?? {};
    for (const code of ["200", "304", "400", "422", "429", "502"]) {
      expect(versionsResponses[code]).toBeDefined();
    }

    const postUpgradesResponses = spec.paths["/api/v1/drupal-modules/upgrades"]?.post?.responses ?? {};
    for (const code of ["201", "400", "422", "429"]) {
      expect(postUpgradesResponses[code]).toBeDefined();
    }

    const docsRes = await app.request("/docs", {}, getTestEnv());
    expect(docsRes.status).toBe(200);
    const html = await docsRes.text();
    expect(html).toContain("/openapi.json");
  });

  describe("GET /api/v1/drupal-modules/versions", () => {
    it("fetches on cache miss, persists to D1 tables, deduplicates preserving order, excludes unpublished, and serves cache hit", async () => {
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
        const url = getRequestUrl(input);
        if (url.includes("/release-history/commerce/current")) {
          return new Response(COMMERCE_XML, { status: 200 });
        }
        if (url.includes("/release-history/pathauto/current")) {
          return new Response(PATHAUTO_XML, { status: 200 });
        }
        return new Response("Not Found", { status: 404 });
      });

      const res = await app.request(
        "/api/v1/drupal-modules/versions?core=12&modules=commerce, pathauto, COMMERCE",
        {},
        getTestEnv(),
      );

      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("public, max-age=86400");
      const etag = res.headers.get("etag");
      expect(etag).toMatch(/^"[a-f0-9]{32}"$/);
      expect(fetchSpy).toHaveBeenCalledTimes(2);

      const body = (await res.json()) as {
        core: string;
        modules: Array<{
          machine_name: string;
          status: string;
          found: boolean;
          stale: boolean;
          releases: Array<{ version: string }>;
        }>;
      };

      expect(body.core).toBe("12");
      expect(body.modules.map((m) => m.machine_name)).toEqual(["commerce", "pathauto"]);
      expect(body.modules[0]?.status).toBe("releases_found");
      expect(body.modules[0]?.releases.map((r) => r.version)).toEqual(["3.1.0"]);
      expect(body.modules[1]?.status).toBe("no_releases_found");
      expect(body.modules[1]?.releases).toEqual([]);

      // Verify persisted in D1 tables
      const modsCount = await env.DB.prepare("SELECT COUNT(*) as c FROM drupal_modules").first<{ c: number }>();
      const relsCount = await env.DB.prepare("SELECT COUNT(*) as c FROM drupal_module_releases").first<{ c: number }>();
      const compatCount = await env.DB.prepare("SELECT COUNT(*) as c FROM drupal_module_core_compat").first<{ c: number }>();
      expect(modsCount?.c).toBe(2);
      expect(relsCount?.c).toBe(3);
      expect(compatCount?.c).toBeGreaterThanOrEqual(4);

      // Cache hit within TTL: fetch must not be called again
      fetchSpy.mockClear();
      const hitRes = await app.request(
        "/api/v1/drupal-modules/versions?core=12&modules=commerce,pathauto",
        {},
        getTestEnv(),
      );
      expect(hitRes.status).toBe(200);
      expect(hitRes.headers.get("etag")).toBe(etag);
      expect(fetchSpy).not.toHaveBeenCalled();

      // ETag 304 Not Modified
      const notModifiedRes = await app.request(
        "/api/v1/drupal-modules/versions?core=12&modules=commerce,pathauto",
        {
          headers: {
            "If-None-Match": etag ?? "",
          },
        },
        getTestEnv(),
      );
      expect(notModifiedRes.status).toBe(304);
      expect(notModifiedRes.headers.get("etag")).toBe(etag);
      expect(notModifiedRes.headers.get("cache-control")).toBe("public, max-age=86400");
      expect(await notModifiedRes.text()).toBe("");
    });

    it("returns 200 with stale: true when TTL expired and upstream fetch fails", async () => {
      const fetchSpy = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(new Response(COMMERCE_XML, { status: 200 }));

      const firstRes = await app.request(
        "/api/v1/drupal-modules/versions?core=12&modules=commerce",
        {},
        getTestEnv(),
      );
      expect(firstRes.status).toBe(200);

      // Backdate synced_at beyond TTL
      await env.DB.prepare("UPDATE drupal_modules SET synced_at = ? WHERE machine_name = ?")
        .bind("2020-01-01T00:00:00.000Z", "commerce")
        .run();

      // Upstream fails with non-retryable 403 -> immediate DrupalOrgError
      fetchSpy.mockResolvedValueOnce(new Response("Forbidden", { status: 403 }));

      const staleRes = await app.request(
        "/api/v1/drupal-modules/versions?core=12&modules=commerce",
        {},
        getTestEnv(),
      );
      expect(staleRes.status).toBe(200);
      const staleBody = (await staleRes.json()) as {
        modules: Array<{ machine_name: string; stale: boolean; releases: unknown[] }>;
      };
      expect(staleBody.modules[0]?.stale).toBe(true);
      expect(staleBody.modules[0]?.releases).toHaveLength(1);
    });

    it("returns 502 on cache miss when upstream fetch fails", async () => {
      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
        new Response("Forbidden", { status: 403 }),
      );

      const res = await app.request(
        "/api/v1/drupal-modules/versions?core=12&modules=commerce",
        {},
        getTestEnv(),
      );
      expect(res.status).toBe(502);
      const body = (await res.json()) as { detail: string };
      expect(body.detail).toContain("No se pudo consultar 'commerce' en drupal.org");
    });

    it("handles nonexistent modules (404 and <error> XML) as not_found", async () => {
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
        const url = getRequestUrl(input);
        if (url.includes("/release-history/missing_404/current")) {
          return new Response("Not Found", { status: 404 });
        }
        if (url.includes("/release-history/missing_xml/current")) {
          return new Response(ERROR_XML, { status: 200 });
        }
        return new Response("Not Found", { status: 404 });
      });

      const res = await app.request(
        "/api/v1/drupal-modules/versions?core=12&modules=missing_404,missing_xml",
        {},
        getTestEnv(),
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        modules: Array<{ machine_name: string; status: string; found: boolean; releases: unknown[] }>;
      };
      expect(body.modules[0]?.status).toBe("not_found");
      expect(body.modules[0]?.found).toBe(false);
      expect(body.modules[0]?.releases).toEqual([]);
      expect(body.modules[1]?.status).toBe("not_found");
      expect(body.modules[1]?.found).toBe(false);
    });

    it("returns 400 for domain validation errors and 422 for missing query params", async () => {
      const missingCore = await app.request(
        "/api/v1/drupal-modules/versions?modules=commerce",
        {},
        getTestEnv(),
      );
      expect(missingCore.status).toBe(422);

      const missingModules = await app.request(
        "/api/v1/drupal-modules/versions?core=12",
        {},
        getTestEnv(),
      );
      expect(missingModules.status).toBe(422);

      const invalidCore = await app.request(
        "/api/v1/drupal-modules/versions?core=abc&modules=commerce",
        {},
        getTestEnv(),
      );
      expect(invalidCore.status).toBe(400);

      const emptyModules = await app.request(
        "/api/v1/drupal-modules/versions?core=12&modules=,,,",
        {},
        getTestEnv(),
      );
      expect(emptyModules.status).toBe(400);

      const invalidName = await app.request(
        "/api/v1/drupal-modules/versions?core=12&modules=bad-name",
        {},
        getTestEnv(),
      );
      expect(invalidName.status).toBe(400);

      const tooMany = Array.from({ length: 21 }, (_, i) => `mod_${i}`).join(",");
      const maxExceeded = await app.request(
        `/api/v1/drupal-modules/versions?core=12&modules=${tooMany}`,
        {},
        getTestEnv(),
      );
      expect(maxExceeded.status).toBe(400);
    });

    it("returns 429 when READ_LIMITER rejects request", async () => {
      const res = await app.request(
        "/api/v1/drupal-modules/versions?core=12&modules=commerce",
        {},
        getTestEnv({
          READ_LIMITER: {
            limit: async () => ({ success: false }),
          },
        }),
      );
      expect(res.status).toBe(429);
      expect(await res.json()).toEqual({
        detail: "Demasiadas peticiones. Inténtalo de nuevo en unos segundos.",
      });
    });
  });

  describe("POST & GET /api/v1/drupal-modules/upgrades", () => {
    it("creates append-only records, normalizes versions including 8.x-, trims empty notes to null, and queries in order", async () => {
      const post1 = await app.request(
        "/api/v1/drupal-modules/upgrades",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            machine_name: "Commerce",
            from_version: "2.2.3",
            to_version: "3.2.1",
            from_core: "10.3",
            to_core: "11",
            status: "success",
            notes: "   ",
          }),
        },
        getTestEnv(),
      );
      expect(post1.status).toBe(201);
      const rec1 = (await post1.json()) as {
        id: number;
        machine_name: string;
        from_version_minor: string;
        from_version_exact: string;
        from_core: number;
        to_core: number;
        notes: string | null;
      };
      expect(rec1.machine_name).toBe("commerce");
      expect(rec1.from_version_minor).toBe("2.2");
      expect(rec1.from_version_exact).toBe("2.2.3");
      expect(rec1.from_core).toBe(10);
      expect(rec1.to_core).toBe(11);
      expect(rec1.notes).toBeNull();

      const post2 = await app.request(
        "/api/v1/drupal-modules/upgrades",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            machine_name: "commerce",
            from_version: "2.2.5",
            to_version: "3.3.0",
            from_core: "10",
            to_core: "11",
            status: "failed",
            notes: "Breaking change en esquema de pedidos.",
          }),
        },
        getTestEnv(),
      );
      expect(post2.status).toBe(201);
      const rec2 = (await post2.json()) as { id: number };
      expect(rec2.id).not.toBe(rec1.id);

      const postLegacy = await app.request(
        "/api/v1/drupal-modules/upgrades",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            machine_name: "pathauto",
            from_version: "8.x-1.12",
            to_version: "8.x-1.13",
            from_core: "10",
            to_core: "11",
            status: "success",
          }),
        },
        getTestEnv(),
      );
      expect(postLegacy.status).toBe(201);
      const recLegacy = (await postLegacy.json()) as { from_version_minor: string };
      expect(recLegacy.from_version_minor).toBe("8.x-1.12");

      const getRes = await app.request(
        "/api/v1/drupal-modules/upgrades?module=commerce&from_version=2.2.1&from_core=10&to_core=11&limit=10",
        {},
        getTestEnv(),
      );
      expect(getRes.status).toBe(200);
      const listBody = (await getRes.json()) as {
        machine_name: string;
        queried_version: string;
        from_version_minor: string;
        from_core: number | null;
        to_core: number | null;
        total: number;
        upgrades: Array<{ id: number; status: string }>;
      };
      expect(listBody.machine_name).toBe("commerce");
      expect(listBody.queried_version).toBe("2.2.1");
      expect(listBody.from_version_minor).toBe("2.2");
      expect(listBody.from_core).toBe(10);
      expect(listBody.to_core).toBe(11);
      expect(listBody.total).toBe(2);
      expect(listBody.upgrades[0]?.id).toBe(rec2.id);
      expect(listBody.upgrades[1]?.id).toBe(rec1.id);
    });

    it("validates 400 and 422 on POST and GET /upgrades", async () => {
      const badStatus = await app.request(
        "/api/v1/drupal-modules/upgrades",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            machine_name: "commerce",
            from_version: "2.2.1",
            to_version: "3.2.1",
            from_core: "10",
            to_core: "11",
            status: "unknown",
          }),
        },
        getTestEnv(),
      );
      expect(badStatus.status).toBe(422);

      const badVersion = await app.request(
        "/api/v1/drupal-modules/upgrades",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            machine_name: "commerce",
            from_version: "invalid",
            to_version: "3.2.1",
            from_core: "10",
            to_core: "11",
            status: "success",
          }),
        },
        getTestEnv(),
      );
      expect(badVersion.status).toBe(400);

      const badLimit = await app.request(
        "/api/v1/drupal-modules/upgrades?module=commerce&from_version=2.2.1&limit=201",
        {},
        getTestEnv(),
      );
      expect(badLimit.status).toBe(422);

      const badCore = await app.request(
        "/api/v1/drupal-modules/upgrades?module=commerce&from_version=2.2.1&from_core=0",
        {},
        getTestEnv(),
      );
      expect(badCore.status).toBe(400);
    });

    it("returns 429 when WRITE_LIMITER rejects POST /upgrades", async () => {
      const res = await app.request(
        "/api/v1/drupal-modules/upgrades",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            machine_name: "commerce",
            from_version: "2.2.1",
            to_version: "3.2.1",
            from_core: "10",
            to_core: "11",
            status: "success",
          }),
        },
        getTestEnv({
          WRITE_LIMITER: {
            limit: async () => ({ success: false }),
          },
        }),
      );
      expect(res.status).toBe(429);
      expect(await res.json()).toEqual({
        detail: "Demasiadas peticiones. Inténtalo de nuevo en unos segundos.",
      });
    });
  });
});
