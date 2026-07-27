import { describe, expect, test } from "bun:test";
import { validateNotionProperty } from "../src/validate.ts";

describe("validateNotionProperty", () => {
  describe("text", () => {
    test("accepts a string", () => {
      const r = validateNotionProperty({ type: "rich_text" }, "hello");
      expect(r.ok).toBe(true);
    });
    test("rejects a non-string", () => {
      const r = validateNotionProperty({ type: "rich_text" }, 42);
      expect(r.ok).toBe(false);
    });
    test("rejects absurdly long strings", () => {
      const r = validateNotionProperty({ type: "rich_text" }, "x".repeat(200_000));
      expect(r.ok).toBe(false);
    });
  });

  describe("url", () => {
    test("accepts a valid URL", () => {
      const r = validateNotionProperty({ type: "url" }, "https://example.com");
      expect(r.ok).toBe(true);
    });
    test("accepts empty string (clears URL)", () => {
      const r = validateNotionProperty({ type: "url" }, "");
      expect(r.ok).toBe(true);
    });
    test("rejects malformed URL", () => {
      const r = validateNotionProperty({ type: "url" }, "not a url at all");
      expect(r.ok).toBe(false);
    });
  });

  describe("number", () => {
    test("accepts finite number", () => {
      expect(validateNotionProperty({ type: "number" }, 3.14).ok).toBe(true);
    });
    test("rejects NaN", () => {
      expect(validateNotionProperty({ type: "number" }, Number.NaN).ok).toBe(false);
    });
    test("rejects Infinity", () => {
      expect(validateNotionProperty({ type: "number" }, Infinity).ok).toBe(false);
    });
    test("rejects string", () => {
      expect(validateNotionProperty({ type: "number" }, "42").ok).toBe(false);
    });
  });

  describe("checkbox", () => {
    test("accepts boolean", () => {
      expect(validateNotionProperty({ type: "checkbox" }, true).ok).toBe(true);
      expect(validateNotionProperty({ type: "checkbox" }, false).ok).toBe(true);
    });
    test("rejects truthy string", () => {
      expect(validateNotionProperty({ type: "checkbox" }, "yes").ok).toBe(false);
    });
  });

  describe("select", () => {
    test("accepts known option", () => {
      const r = validateNotionProperty(
        { type: "select", options: ["Active", "Retired"] },
        "Active",
      );
      expect(r.ok).toBe(true);
    });
    test("rejects unknown option with helpful message", () => {
      const r = validateNotionProperty(
        { type: "select", options: ["Active", "Retired"] },
        "Paused",
      );
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reason).toContain("Valid: Active, Retired");
    });
    test("accepts null (clears value)", () => {
      const r = validateNotionProperty({ type: "select", options: ["A"] }, null);
      expect(r.ok).toBe(true);
    });
  });

  describe("multi_select", () => {
    test("accepts array of known options", () => {
      const r = validateNotionProperty(
        { type: "multi_select", options: ["red", "green", "blue"] },
        ["red", "blue"],
      );
      expect(r.ok).toBe(true);
    });
    test("rejects array containing unknown option", () => {
      const r = validateNotionProperty(
        { type: "multi_select", options: ["red"] },
        ["red", "purple"],
      );
      expect(r.ok).toBe(false);
    });
    test("rejects non-array", () => {
      const r = validateNotionProperty({ type: "multi_select", options: ["red"] }, "red");
      expect(r.ok).toBe(false);
    });
  });

  describe("date", () => {
    test("accepts ISO-8601 date", () => {
      expect(validateNotionProperty({ type: "date" }, "2026-05-21").ok).toBe(true);
      expect(validateNotionProperty({ type: "date" }, "2026-05-21T10:30:00Z").ok).toBe(true);
      expect(validateNotionProperty({ type: "date" }, "2026-05-21T10:30:00+02:00").ok).toBe(true);
    });
    test("rejects non-ISO date", () => {
      expect(validateNotionProperty({ type: "date" }, "21/05/2026").ok).toBe(false);
      expect(validateNotionProperty({ type: "date" }, "May 21").ok).toBe(false);
    });
    test("accepts null", () => {
      expect(validateNotionProperty({ type: "date" }, null).ok).toBe(true);
    });
  });

  describe("relation", () => {
    test("accepts array of valid UUIDs", () => {
      const r = validateNotionProperty({ type: "relation" }, [
        "12345678-90ab-cdef-1234-567890abcdef",
        "abcdef1234567890abcdef1234567890",
      ]);
      expect(r.ok).toBe(true);
    });
    test("rejects array with malformed UUID", () => {
      const r = validateNotionProperty({ type: "relation" }, [
        "12345678-90ab-cdef-1234-567890abcdef",
        "not-a-uuid",
      ]);
      expect(r.ok).toBe(false);
    });
    test("rejects non-array", () => {
      const r = validateNotionProperty({ type: "relation" }, "12345678-90ab-cdef-1234-567890abcdef");
      expect(r.ok).toBe(false);
    });
    test("accepts empty array (clears relation)", () => {
      const r = validateNotionProperty({ type: "relation" }, []);
      expect(r.ok).toBe(true);
    });
  });

  describe("read-only types", () => {
    for (const t of ["formula", "rollup", "created_time", "last_edited_time"] as const) {
      test(`${t} is rejected`, () => {
        const r = validateNotionProperty({ type: t }, "anything");
        expect(r.ok).toBe(false);
      });
    }
  });
});
