import { describe, expect, it } from "vitest";
import {
  compatibleCoreMajors,
  constraintMatchesCore,
  InvalidQueryError,
  normalizeMachineName,
  normalizeModuleVersionMinor,
  parseCoreVersion,
  validateModuleVersion,
} from "../src/modules/drupal-modules/semver";

describe("semver", () => {
  describe("parseCoreVersion", () => {
    it("parses valid Drupal core versions", () => {
      const v12 = parseCoreVersion("12");
      expect(v12.major).toBe(12);
      expect(v12.minor).toBeNull();
      expect(v12.patch).toBeNull();

      const v120 = parseCoreVersion("12.0");
      expect(v120.major).toBe(12);
      expect(v120.minor).toBe(0);
      expect(v120.patch).toBeNull();

      const v1212 = parseCoreVersion("12.1.2");
      expect(v1212.major).toBe(12);
      expect(v1212.minor).toBe(1);
      expect(v1212.patch).toBe(2);

      const v12x = parseCoreVersion("12.x");
      expect(v12x.major).toBe(12);
      expect(v12x.minor).toBeNull();
      expect(v12x.patch).toBeNull();

      const v12star = parseCoreVersion("12.*");
      expect(v12star.major).toBe(12);
      expect(v12star.minor).toBeNull();
      expect(v12star.patch).toBeNull();
    });

    it("rejects invalid core versions", () => {
      expect(() => parseCoreVersion("0")).toThrow(InvalidQueryError);
      expect(() => parseCoreVersion("12.x.1")).toThrow(InvalidQueryError);
      expect(() => parseCoreVersion("abc")).toThrow(InvalidQueryError);
      expect(() => parseCoreVersion("")).toThrow(InvalidQueryError);
    });
  });

  describe("constraintMatchesCore", () => {
    it("matches OR caret constraints", () => {
      const constraint = "^10.3 || ^11 || ^12";
      expect(constraintMatchesCore(constraint, parseCoreVersion("10.2"))).toBe(false);
      expect(constraintMatchesCore(constraint, parseCoreVersion("10.3"))).toBe(true);
      expect(constraintMatchesCore(constraint, parseCoreVersion("11"))).toBe(true);
      expect(constraintMatchesCore(constraint, parseCoreVersion("12"))).toBe(true);
      expect(constraintMatchesCore(constraint, parseCoreVersion("13"))).toBe(false);
    });

    it("matches tilde constraints", () => {
      expect(constraintMatchesCore("~11.0.0", parseCoreVersion("11.0.5"))).toBe(true);
      expect(constraintMatchesCore("~11.0.0", parseCoreVersion("11.1.0"))).toBe(false);
      expect(constraintMatchesCore("~11.0", parseCoreVersion("11.2.0"))).toBe(true);
      expect(constraintMatchesCore("~11.0", parseCoreVersion("12.0.0"))).toBe(false);
    });

    it("matches compound range constraints", () => {
      expect(constraintMatchesCore(">=10 <12", parseCoreVersion("10"))).toBe(true);
      expect(constraintMatchesCore(">=10 <12", parseCoreVersion("11.5"))).toBe(true);
      expect(constraintMatchesCore(">=10 <12", parseCoreVersion("12"))).toBe(false);
      expect(constraintMatchesCore(">=10 <12", parseCoreVersion("9"))).toBe(false);
    });

    it("matches hyphen ranges", () => {
      expect(constraintMatchesCore("10.x - 11.x", parseCoreVersion("10.0"))).toBe(true);
      expect(constraintMatchesCore("10.x - 11.x", parseCoreVersion("11.9"))).toBe(true);
      expect(constraintMatchesCore("10.x - 11.x", parseCoreVersion("12.0"))).toBe(false);
      expect(constraintMatchesCore("10.x - 11.x", parseCoreVersion("9.5"))).toBe(false);
    });

    it("handles caret 0.x constraints", () => {
      // ^0.2 => [0.2.0, 0.3.0), never matches Drupal core >= 1
      expect(constraintMatchesCore("^0.2", parseCoreVersion("1"))).toBe(false);
    });

    it("ignores != tokens and returns false when only != is present", () => {
      expect(constraintMatchesCore("!=11.0.0", parseCoreVersion("11"))).toBe(false);
      expect(constraintMatchesCore("^11 !=11.0.0", parseCoreVersion("11"))).toBe(true);
    });

    it("returns false for null or empty constraints", () => {
      expect(constraintMatchesCore(null, parseCoreVersion("11"))).toBe(false);
      expect(constraintMatchesCore("", parseCoreVersion("11"))).toBe(false);
      expect(constraintMatchesCore("   ", parseCoreVersion("11"))).toBe(false);
    });
  });

  describe("compatibleCoreMajors", () => {
    it("returns all compatible tracked majors", () => {
      expect(compatibleCoreMajors("^10.3 || ^11 || ^12")).toEqual([10, 11, 12]);
      expect(compatibleCoreMajors(null)).toEqual([]);
    });
  });

  describe("normalizeModuleVersionMinor", () => {
    it("normalizes semver and legacy 8.x- module versions", () => {
      expect(normalizeModuleVersionMinor("2.2.1")).toBe("2.2");
      expect(normalizeModuleVersionMinor("8.x-2.2.5-alpha1")).toBe("8.x-2.2");
      expect(normalizeModuleVersionMinor(" 3.0 ")).toBe("3.0");
    });

    it("rejects invalid module versions", () => {
      expect(() => normalizeModuleVersionMinor("invalid")).toThrow(InvalidQueryError);
      expect(() => normalizeModuleVersionMinor("2")).toThrow(InvalidQueryError);
    });
  });

  describe("validateModuleVersion", () => {
    it("preserves patch and suffix", () => {
      expect(validateModuleVersion("3.2.1-rc1")).toBe("3.2.1-rc1");
      expect(validateModuleVersion(" 8.x-1.0-beta2 ")).toBe("8.x-1.0-beta2");
    });

    it("rejects invalid formats", () => {
      expect(() => validateModuleVersion("not-a-version")).toThrow(InvalidQueryError);
    });
  });

  describe("normalizeMachineName", () => {
    it("normalizes valid names and rejects invalid ones", () => {
      expect(normalizeMachineName("  Commerce_Core ")).toBe("commerce_core");
      expect(() => normalizeMachineName("1invalid")).toThrow(InvalidQueryError);
      expect(() => normalizeMachineName("bad-name")).toThrow(InvalidQueryError);
    });
  });
});
