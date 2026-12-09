import { describe, expect, it } from "vitest";
import {
  DrupalOrgClient,
  DrupalOrgError,
  parseDrupalReleaseXml,
} from "../src/modules/drupal-modules/client";

const SINGLE_RELEASE_XML = `<?xml version="1.0" encoding="utf-8"?>
<project xmlns:dc="http://purl.org/dc/elements/1.1/">
  <title>Drupal Commerce</title>
  <short_name>commerce</short_name>
  <terms>
    <term>
      <name>Maintenance status</name>
      <value>Actively maintained</value>
    </term>
  </terms>
  <releases>
    <release>
      <name>commerce 3.1.0</name>
      <version>3.1.0</version>
      <tag>3.1.0</tag>
      <status>published</status>
      <date>1790856000</date>
      <core_compatibility>^10.3 || ^11 || ^12</core_compatibility>
      <security covered="1">Covered by Drupal's security advisory policy</security>
      <terms>
        <term>
          <name>Release type</name>
          <value>New features</value>
        </term>
      </terms>
    </release>
  </releases>
</project>`;

const MULTIPLE_RELEASES_XML = `<?xml version="1.0" encoding="utf-8"?>
<project>
  <title>Pathauto</title>
  <terms>
    <term>
      <name>Projects</name>
      <value>Modules</value>
    </term>
    <term>
      <name>Maintenance status</name>
      <value>Minimally maintained</value>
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
      <terms>
        <term>
          <name>Release type</name>
          <value>Bug fixes</value>
        </term>
        <term>
          <name>Release type</name>
          <value>Security update</value>
        </term>
      </terms>
    </release>
    <release>
      <version>8.x-1.12</version>
      <tag>8.x-1.12</tag>
      <status>published</status>
      <date>1690000000</date>
      <core_compatibility>^9 || ^10</core_compatibility>
      <terms>
        <term>
          <name>Release type</name>
          <value>Insecure</value>
        </term>
      </terms>
    </release>
  </releases>
</project>`;

const ERROR_XML = `<?xml version="1.0" encoding="utf-8"?>
<error>No release history was found for the requested project (missing_mod).</error>`;

describe("xml-parser & DrupalOrgClient", () => {
  it("parses XML with a single <release> and single <term> using isArray", () => {
    const parsed = parseDrupalReleaseXml("commerce", SINGLE_RELEASE_XML);
    expect(parsed.found).toBe(true);
    expect(parsed.title).toBe("Drupal Commerce");
    expect(parsed.maintenanceStatus).toBe("Actively maintained");
    expect(parsed.releases).toHaveLength(1);

    const rel = parsed.releases[0];
    expect(rel).toBeDefined();
    expect(rel?.version).toBe("3.1.0");
    expect(rel?.tag).toBe("3.1.0");
    expect(rel?.coreCompatibility).toBe("^10.3 || ^11 || ^12");
    expect(rel?.releaseStatus).toBe("published");
    expect(rel?.releaseDate).toBe(new Date(1790856000 * 1000).toISOString());
    expect(rel?.securityCovered).toBe(true);
    expect(rel?.insecure).toBe(false);
    expect(rel?.releaseTypes).toEqual(["New features"]);
  });

  it("parses XML with multiple <release> nodes, insecure flag, and maintenance status", () => {
    const parsed = parseDrupalReleaseXml("pathauto", MULTIPLE_RELEASES_XML);
    expect(parsed.found).toBe(true);
    expect(parsed.maintenanceStatus).toBe("Minimally maintained");
    expect(parsed.releases).toHaveLength(2);

    expect(parsed.releases[0]?.securityCovered).toBe(true);
    expect(parsed.releases[0]?.insecure).toBe(false);
    expect(parsed.releases[0]?.releaseTypes).toEqual(["Bug fixes", "Security update"]);

    expect(parsed.releases[1]?.securityCovered).toBe(false);
    expect(parsed.releases[1]?.insecure).toBe(true);
    expect(parsed.releases[1]?.releaseTypes).toEqual(["Insecure"]);
  });

  it("returns found: false when XML contains <error>", () => {
    const parsed = parseDrupalReleaseXml("missing_mod", ERROR_XML);
    expect(parsed).toEqual({
      machineName: "missing_mod",
      title: null,
      found: false,
      maintenanceStatus: "unknown",
      projectUsage: null,
      releases: [],
    });
  });

  it("returns found: false without retrying on HTTP 404", async () => {
    let calls = 0;
    const sleeps: number[] = [];
    const client = new DrupalOrgClient({
      fetchFn: async () => {
        calls++;
        return new Response("Not Found", { status: 404 });
      },
      sleepFn: async (ms) => {
        sleeps.push(ms);
      },
    });

    const result = await client.fetchModule("nonexistent");
    expect(calls).toBe(1);
    expect(sleeps).toEqual([]);
    expect(result.found).toBe(false);
  });

  it("retries with exponential backoff (500ms, 1000ms) on retryable statuses and fails after 3 attempts", async () => {
    for (const status of [412, 429, 500, 502, 503, 504]) {
      let calls = 0;
      const sleeps: number[] = [];
      const client = new DrupalOrgClient({
        fetchFn: async () => {
          calls++;
          return new Response("Upstream error", { status });
        },
        sleepFn: async (ms) => {
          sleeps.push(ms);
        },
      });

      await expect(client.fetchModule("commerce")).rejects.toThrow(DrupalOrgError);
      expect(calls).toBe(3);
      expect(sleeps).toEqual([500, 1000]);
    }
  });

  it("succeeds if a retryable error recovers on a subsequent attempt", async () => {
    let calls = 0;
    const sleeps: number[] = [];
    const client = new DrupalOrgClient({
      fetchFn: async () => {
        calls++;
        if (calls < 3) {
          return new Response("Service Unavailable", { status: 503 });
        }
        return new Response(SINGLE_RELEASE_XML, { status: 200 });
      },
      sleepFn: async (ms) => {
        sleeps.push(ms);
      },
    });

    const result = await client.fetchModule("commerce");
    expect(calls).toBe(3);
    expect(sleeps).toEqual([500, 1000]);
    expect(result.found).toBe(true);
    expect(result.title).toBe("Drupal Commerce");
  });
});
