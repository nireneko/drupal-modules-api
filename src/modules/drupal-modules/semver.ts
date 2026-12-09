const CORE_VERSION_RE =
  /^(?<major>\d+)(?:\.(?<minor>\d+|x|\*)(?:\.(?<patch>\d+|x|\*))?)?$/;

const MODULE_VERSION_RE =
  /^(?<legacy>\d+\.x-)?(?<major>\d+)\.(?<minor>\d+)(?:\.(?<patch>\d+))?(?<suffix>[-+][A-Za-z0-9._-]+)?$/;

const CONSTRAINT_TOKEN_RE =
  /^(?<op>\^|~|>=|<=|==|!=|>|<|=)?(?<ver>\d+(?:\.(?:\d+|x|\*)){0,2})$/;

const MACHINE_NAME_RE = /^[a-z][a-z0-9_]{0,127}$/;

const TRACKED_CORE_MAJORS = [8, 9, 10, 11, 12, 13] as const;

export type VersionTuple = readonly [number, number, number];

export interface Bound {
  version: VersionTuple;
  inclusive: boolean;
}

export interface Interval {
  low: Bound;
  high: Bound;
}

const ZERO_VERSION: VersionTuple = [0, 0, 0];
const INF_VERSION: VersionTuple = [
  Number.MAX_SAFE_INTEGER,
  Number.MAX_SAFE_INTEGER,
  Number.MAX_SAFE_INTEGER,
];

function isWildcard(part: string | undefined): boolean {
  return part === undefined || part === "x" || part === "*";
}

export function compareVersions(a: VersionTuple, b: VersionTuple): number {
  if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1;
  if (a[1] !== b[1]) return a[1] < b[1] ? -1 : 1;
  if (a[2] !== b[2]) return a[2] < b[2] ? -1 : 1;
  return 0;
}

function maxLow(a: Bound, b: Bound): Bound {
  const cmp = compareVersions(a.version, b.version);
  if (cmp > 0) return a;
  if (cmp < 0) return b;
  return { version: a.version, inclusive: a.inclusive && b.inclusive };
}

function minHigh(a: Bound, b: Bound): Bound {
  const cmp = compareVersions(a.version, b.version);
  if (cmp < 0) return a;
  if (cmp > 0) return b;
  return { version: a.version, inclusive: a.inclusive && b.inclusive };
}

function isEmptyInterval(interval: Interval): boolean {
  const cmp = compareVersions(interval.low.version, interval.high.version);
  if (cmp > 0) return true;
  if (cmp === 0) return !(interval.low.inclusive && interval.high.inclusive);
  return false;
}

function intersectIntervals(a: Interval, b: Interval): Interval | null {
  const result: Interval = {
    low: maxLow(a.low, b.low),
    high: minHigh(a.high, b.high),
  };
  return isEmptyInterval(result) ? null : result;
}

export class InvalidQueryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidQueryError";
  }
}

export class CoreVersion {
  readonly raw: string;
  readonly major: number;
  readonly minor: number | null;
  readonly patch: number | null;

  constructor(raw: string, major: number, minor: number | null, patch: number | null) {
    this.raw = raw;
    this.major = major;
    this.minor = minor;
    this.patch = patch;
  }

  asInterval(): Interval {
    if (this.minor === null) {
      return {
        low: { version: [this.major, 0, 0], inclusive: true },
        high: { version: [this.major + 1, 0, 0], inclusive: false },
      };
    }
    if (this.patch === null) {
      return {
        low: { version: [this.major, this.minor, 0], inclusive: true },
        high: { version: [this.major, this.minor + 1, 0], inclusive: false },
      };
    }
    const exact: VersionTuple = [this.major, this.minor, this.patch];
    return {
      low: { version: exact, inclusive: true },
      high: { version: exact, inclusive: true },
    };
  }
}

export function parseCoreVersion(raw: string): CoreVersion {
  const trimmed = raw.trim().toLowerCase();
  const match = CORE_VERSION_RE.exec(trimmed);
  if (!match || !match.groups) {
    throw new InvalidQueryError(`Invalid Drupal core version: '${raw}'`);
  }

  const majorStr = match.groups.major;
  const minorStr = match.groups.minor;
  const patchStr = match.groups.patch;

  if (!majorStr) {
    throw new InvalidQueryError(`Invalid Drupal core version: '${raw}'`);
  }

  const major = Number.parseInt(majorStr, 10);
  if (!Number.isFinite(major) || major < 1) {
    throw new InvalidQueryError(`Invalid Drupal core version: '${raw}'`);
  }

  const minorIsWild = isWildcard(minorStr);
  const patchIsWild = isWildcard(patchStr);

  if (minorIsWild && !patchIsWild) {
    throw new InvalidQueryError(`Invalid Drupal core version: '${raw}'`);
  }

  const minor = minorIsWild || minorStr === undefined ? null : Number.parseInt(minorStr, 10);
  const patch = patchIsWild || patchStr === undefined ? null : Number.parseInt(patchStr, 10);

  return new CoreVersion(raw.trim(), major, minor, patch);
}

interface ParsedVersionParts {
  major: number;
  minor: number | null;
  patch: number | null;
  hasWildcard: boolean;
}

function parseVersionParts(ver: string): ParsedVersionParts | null {
  const parts = ver.toLowerCase().split(".");
  if (parts.length < 1 || parts.length > 3) return null;

  const majorStr = parts[0];
  if (!majorStr || !/^\d+$/.test(majorStr)) return null;
  const major = Number.parseInt(majorStr, 10);

  let minor: number | null = null;
  let patch: number | null = null;
  let hasWildcard = false;

  if (parts.length >= 2) {
    const minorStr = parts[1];
    if (minorStr === "x" || minorStr === "*") {
      hasWildcard = true;
    } else if (minorStr !== undefined && /^\d+$/.test(minorStr)) {
      minor = Number.parseInt(minorStr, 10);
    } else {
      return null;
    }
  }

  if (parts.length === 3) {
    const patchStr = parts[2];
    if (patchStr === "x" || patchStr === "*") {
      hasWildcard = true;
    } else if (patchStr !== undefined && /^\d+$/.test(patchStr)) {
      if (minor === null) return null;
      patch = Number.parseInt(patchStr, 10);
    } else {
      return null;
    }
  }

  return { major, minor, patch, hasWildcard };
}

function tokenToInterval(token: string): Interval | null {
  const match = CONSTRAINT_TOKEN_RE.exec(token.trim());
  if (!match || !match.groups) return null;

  const op = match.groups.op ?? "";
  const verStr = match.groups.ver;
  if (!verStr) return null;

  const parsed = parseVersionParts(verStr);
  if (!parsed) return null;

  const { major, minor, patch, hasWildcard } = parsed;
  const m = minor ?? 0;
  const p = patch ?? 0;

  switch (op) {
    case "^": {
      if (major === 0 && minor !== null) {
        return {
          low: { version: [0, minor, p], inclusive: true },
          high: { version: [0, minor + 1, 0], inclusive: false },
        };
      }
      return {
        low: { version: [major, m, p], inclusive: true },
        high: { version: [major + 1, 0, 0], inclusive: false },
      };
    }
    case "~": {
      if (minor !== null && patch !== null) {
        return {
          low: { version: [major, minor, patch], inclusive: true },
          high: { version: [major, minor + 1, 0], inclusive: false },
        };
      }
      return {
        low: { version: [major, m, 0], inclusive: true },
        high: { version: [major + 1, 0, 0], inclusive: false },
      };
    }
    case ">=":
      return {
        low: { version: [major, m, p], inclusive: true },
        high: { version: INF_VERSION, inclusive: true },
      };
    case ">":
      return {
        low: { version: [major, m, p], inclusive: false },
        high: { version: INF_VERSION, inclusive: true },
      };
    case "<=": {
      if (minor === null) {
        return {
          low: { version: ZERO_VERSION, inclusive: true },
          high: { version: [major + 1, 0, 0], inclusive: false },
        };
      }
      if (patch === null) {
        return {
          low: { version: ZERO_VERSION, inclusive: true },
          high: { version: [major, minor + 1, 0], inclusive: false },
        };
      }
      return {
        low: { version: ZERO_VERSION, inclusive: true },
        high: { version: [major, minor, patch], inclusive: true },
      };
    }
    case "<":
      return {
        low: { version: ZERO_VERSION, inclusive: true },
        high: { version: [major, m, p], inclusive: false },
      };
    case "":
    case "=":
    case "==": {
      if (minor === null) {
        return {
          low: { version: [major, 0, 0], inclusive: true },
          high: { version: [major + 1, 0, 0], inclusive: false },
        };
      }
      if (patch === null || hasWildcard) {
        return {
          low: { version: [major, minor, 0], inclusive: true },
          high: { version: [major, minor + 1, 0], inclusive: false },
        };
      }
      const exact: VersionTuple = [major, minor, patch];
      return {
        low: { version: exact, inclusive: true },
        high: { version: exact, inclusive: true },
      };
    }
    default:
      return null;
  }
}

function parseBranchInterval(rawBranch: string): Interval | null {
  const branch = rawBranch.trim().replace(/([<>!=~^]=?)\s+/g, "$1");
  if (!branch) return null;

  if (branch.includes(" - ")) {
    const parts = branch.split(" - ");
    if (parts.length !== 2) return null;
    const leftPart = parts[0]?.trim();
    const rightPart = parts[1]?.trim();
    if (!leftPart || !rightPart) return null;

    const lowInterval = tokenToInterval(`>=${leftPart}`);
    const highInterval = tokenToInterval(`<=${rightPart}`);
    if (!lowInterval || !highInterval) return null;
    return intersectIntervals(lowInterval, highInterval);
  }

  const tokens = branch.split(/[\s,]+/).filter((t) => t.length > 0);
  if (tokens.length === 0) return null;

  let current: Interval = {
    low: { version: ZERO_VERSION, inclusive: true },
    high: { version: INF_VERSION, inclusive: true },
  };
  let hasEffectiveToken = false;

  for (const token of tokens) {
    if (token.startsWith("!=")) {
      continue;
    }
    const interval = tokenToInterval(token);
    if (!interval) {
      return null;
    }
    hasEffectiveToken = true;
    const intersected = intersectIntervals(current, interval);
    if (!intersected) {
      return null;
    }
    current = intersected;
  }

  return hasEffectiveToken ? current : null;
}

export function constraintMatchesCore(
  constraint: string | null | undefined,
  targetCore: CoreVersion,
): boolean {
  if (!constraint || !constraint.trim()) {
    return false;
  }

  const targetInterval = targetCore.asInterval();
  const branches = constraint.split(/\|\|?/);

  for (const branch of branches) {
    const branchInterval = parseBranchInterval(branch);
    if (!branchInterval) {
      continue;
    }
    if (intersectIntervals(branchInterval, targetInterval) !== null) {
      return true;
    }
  }

  return false;
}

export function compatibleCoreMajors(constraint: string | null | undefined): number[] {
  if (!constraint || !constraint.trim()) {
    return [];
  }
  const majors: number[] = [];
  for (const major of TRACKED_CORE_MAJORS) {
    if (constraintMatchesCore(constraint, new CoreVersion(String(major), major, null, null))) {
      majors.push(major);
    }
  }
  return majors;
}

export function normalizeModuleVersionMinor(raw: string): string {
  const trimmed = raw.trim();
  const match = MODULE_VERSION_RE.exec(trimmed);
  if (!match || !match.groups) {
    throw new InvalidQueryError(`Invalid module version: '${raw}'`);
  }
  const legacy = match.groups.legacy ?? "";
  const major = match.groups.major;
  const minor = match.groups.minor;
  if (!major || !minor) {
    throw new InvalidQueryError(`Invalid module version: '${raw}'`);
  }
  return `${legacy}${major}.${minor}`;
}

export function validateModuleVersion(raw: string): string {
  const trimmed = raw.trim();
  if (!MODULE_VERSION_RE.test(trimmed)) {
    throw new InvalidQueryError(`Invalid module version: '${raw}'`);
  }
  return trimmed;
}

export function normalizeMachineName(raw: string): string {
  const normalized = raw.trim().toLowerCase();
  if (!MACHINE_NAME_RE.test(normalized)) {
    throw new InvalidQueryError(`Invalid Drupal module machine name: '${raw}'`);
  }
  return normalized;
}
