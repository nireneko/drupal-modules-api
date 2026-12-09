import { XMLParser } from "fast-xml-parser";

const RETRYABLE_STATUS_CODES = new Set([412, 429, 500, 502, 503, 504]);
const MAX_ATTEMPTS = 3;
const BASE_BACKOFF_MS = 500;
const ARRAY_TAGS = new Set(["release", "term"]);

export class DrupalOrgError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DrupalOrgError";
  }
}

export interface FetchedRelease {
  version: string;
  tag: string | null;
  coreCompatibility: string | null;
  releaseStatus: string;
  releaseDate: string | null;
  securityCovered: boolean;
  insecure: boolean;
  releaseTypes: string[];
}

export interface FetchedModule {
  machineName: string;
  title: string | null;
  found: boolean;
  maintenanceStatus: string;
  projectUsage: number | null;
  releases: FetchedRelease[];
}

interface RawTermNode {
  name?: unknown;
  value?: unknown;
}

interface RawSecurityNode {
  "@_covered"?: unknown;
}

interface RawReleaseNode {
  version?: unknown;
  status?: unknown;
  tag?: unknown;
  core_compatibility?: unknown;
  date?: unknown;
  security?: RawSecurityNode | string | number;
  terms?: {
    term?: RawTermNode[];
  };
}

interface RawProjectNode {
  title?: unknown;
  terms?: {
    term?: RawTermNode[];
  };
  releases?: {
    release?: RawReleaseNode[];
  };
}

interface RawXmlRoot {
  error?: unknown;
  project?: RawProjectNode;
}

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  parseTagValue: false,
  trimValues: true,
  isArray: (tagName: string) => ARRAY_TAGS.has(tagName),
});

function toNonEmptyString(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return null;
}

function parseEpochToIso(value: unknown): string | null {
  const str = toNonEmptyString(value);
  if (!str) return null;
  const epochSeconds = Number(str);
  if (!Number.isFinite(epochSeconds)) return null;
  const date = new Date(epochSeconds * 1000);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function notFoundModule(machineName: string): FetchedModule {
  return {
    machineName,
    title: null,
    found: false,
    maintenanceStatus: "unknown",
    projectUsage: null,
    releases: [],
  };
}

export function parseDrupalReleaseXml(machineName: string, xmlText: string): FetchedModule {
  let parsed: RawXmlRoot;
  try {
    parsed = xmlParser.parse(xmlText) as RawXmlRoot;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new DrupalOrgError(`Failed to parse XML for '${machineName}': ${message}`);
  }

  if (!parsed || typeof parsed !== "object") {
    throw new DrupalOrgError(`Empty or invalid XML payload for '${machineName}'`);
  }

  if (parsed.error !== undefined) {
    return notFoundModule(machineName);
  }

  const project = parsed.project;
  if (!project || typeof project !== "object") {
    throw new DrupalOrgError(`Missing <project> element in XML for '${machineName}'`);
  }

  const title = toNonEmptyString(project.title);

  let maintenanceStatus = "unknown";
  const projectTerms = project.terms?.term ?? [];
  for (const term of projectTerms) {
    if (toNonEmptyString(term?.name) === "Maintenance status") {
      const value = toNonEmptyString(term?.value);
      if (value) {
        maintenanceStatus = value;
        break;
      }
    }
  }

  const releases: FetchedRelease[] = [];
  const rawReleases = project.releases?.release ?? [];

  for (const raw of rawReleases) {
    const version = toNonEmptyString(raw?.version);
    if (!version) {
      continue;
    }

    const releaseStatus = toNonEmptyString(raw?.status) ?? "unknown";
    const tag = toNonEmptyString(raw?.tag);
    const coreCompatibility = toNonEmptyString(raw?.core_compatibility);
    const releaseDate = parseEpochToIso(raw?.date);

    let securityCovered = false;
    if (raw?.security && typeof raw.security === "object") {
      securityCovered = toNonEmptyString(raw.security["@_covered"]) === "1";
    }

    const releaseTypes: string[] = [];
    let insecure = false;
    const releaseTerms = raw?.terms?.term ?? [];
    for (const term of releaseTerms) {
      if (toNonEmptyString(term?.name) === "Release type") {
        const value = toNonEmptyString(term?.value);
        if (value) {
          releaseTypes.push(value);
          if (value === "Insecure") {
            insecure = true;
          }
        }
      }
    }

    releases.push({
      version,
      tag,
      coreCompatibility,
      releaseStatus,
      releaseDate,
      securityCovered,
      insecure,
      releaseTypes,
    });
  }

  return {
    machineName,
    title,
    found: true,
    maintenanceStatus,
    projectUsage: null,
    releases,
  };
}

export interface DrupalOrgClientOptions {
  timeoutSeconds?: number;
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

export class DrupalOrgClient {
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly sleepFn: (ms: number) => Promise<void>;

  constructor(options: DrupalOrgClientOptions = {}) {
    this.timeoutMs = (options.timeoutSeconds ?? 15) * 1000;
    this.fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
    this.sleepFn = options.sleepFn ?? defaultSleep;
  }

  async fetchModule(machineName: string): Promise<FetchedModule> {
    const url = `https://updates.drupal.org/release-history/${encodeURIComponent(machineName)}/current`;
    let lastError: Error | null = null;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        const response = await this.fetchFn(url, {
          method: "GET",
          headers: {
            Accept: "application/xml, text/xml;q=0.9, */*;q=0.8",
          },
          signal: AbortSignal.timeout(this.timeoutMs),
        });

        if (response.status === 404) {
          return notFoundModule(machineName);
        }

        if (response.status === 200) {
          const xmlText = await response.text();
          return parseDrupalReleaseXml(machineName, xmlText);
        }

        if (RETRYABLE_STATUS_CODES.has(response.status)) {
          lastError = new DrupalOrgError(
            `HTTP ${response.status} from updates.drupal.org for '${machineName}'`,
          );
          if (attempt < MAX_ATTEMPTS) {
            await this.sleepFn(BASE_BACKOFF_MS * 2 ** (attempt - 1));
            continue;
          }
          throw lastError;
        }

        throw new DrupalOrgError(
          `Unexpected HTTP ${response.status} from updates.drupal.org for '${machineName}'`,
        );
      } catch (err) {
        if (err instanceof DrupalOrgError) {
          if (attempt >= MAX_ATTEMPTS || err !== lastError) {
            throw err;
          }
        } else {
          const message = err instanceof Error ? err.message : String(err);
          lastError = new DrupalOrgError(
            `Network/timeout error fetching '${machineName}': ${message}`,
          );
          if (attempt < MAX_ATTEMPTS) {
            await this.sleepFn(BASE_BACKOFF_MS * 2 ** (attempt - 1));
            continue;
          }
          throw lastError;
        }
      }
    }

    throw lastError ?? new DrupalOrgError(`Failed to fetch '${machineName}' from updates.drupal.org`);
  }
}
