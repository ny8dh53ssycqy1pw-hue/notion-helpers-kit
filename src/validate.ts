/**
 * Validate a proposed Notion property value before writing it.
 *
 * The rewriter pipeline asks Claude to propose property updates. Before we
 * PATCH them to Notion, we validate each one:
 *   - select / multi-select values must be in the options list
 *   - URLs must look like URLs
 *   - numbers must be finite numbers
 *   - relation UUIDs must be well-formed
 *   - dates must be ISO-8601-ish
 *
 * If validation fails the field is dropped and logged in the Run row's
 * Errors. Better to skip a field than corrupt the database with a bad value.
 */

export interface PropertySchema {
  type:
    | "title"
    | "rich_text"
    | "text" // synonym for rich_text in our LLM-facing format
    | "select"
    | "multi_select"
    | "status"
    | "url"
    | "email"
    | "phone_number"
    | "number"
    | "checkbox"
    | "date"
    | "relation"
    | "people"
    | "files"
    | "formula"
    | "rollup"
    | "created_time"
    | "created_by"
    | "last_edited_time"
    | "last_edited_by";
  /** For select / multi-select / status: valid option names. */
  options?: string[];
}

export type ValidateResult<T> =
  | { ok: true; value: T }
  | { ok: false; reason: string };

const UUID_RE = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

export function validateNotionProperty(
  schema: PropertySchema,
  proposed: unknown,
): ValidateResult<unknown> {
  // These property types are server-managed; we never write them.
  const READ_ONLY = new Set([
    "formula",
    "rollup",
    "created_time",
    "created_by",
    "last_edited_time",
    "last_edited_by",
  ]);
  if (READ_ONLY.has(schema.type)) {
    return { ok: false, reason: `property type "${schema.type}" is read-only` };
  }

  switch (schema.type) {
    case "title":
    case "rich_text":
    case "text":
      if (typeof proposed !== "string") {
        return { ok: false, reason: `expected string, got ${typeof proposed}` };
      }
      // Notion caps rich_text items at 2000 chars per item — we chunk on write,
      // so just sanity-check that it's not absurdly long here.
      if (proposed.length > 100_000) {
        return { ok: false, reason: `string too long (${proposed.length} chars)` };
      }
      return { ok: true, value: proposed };

    case "url":
      if (typeof proposed !== "string") return { ok: false, reason: "expected string url" };
      if (proposed === "") return { ok: true, value: "" };
      try {
        new URL(proposed);
        return { ok: true, value: proposed };
      } catch {
        return { ok: false, reason: `invalid URL: ${proposed.slice(0, 80)}` };
      }

    case "email":
      if (typeof proposed !== "string") return { ok: false, reason: "expected string email" };
      if (proposed === "") return { ok: true, value: "" };
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(proposed)) {
        return { ok: false, reason: `invalid email: ${proposed}` };
      }
      return { ok: true, value: proposed };

    case "phone_number":
      if (typeof proposed !== "string") return { ok: false, reason: "expected string phone" };
      return { ok: true, value: proposed };

    case "number":
      if (typeof proposed !== "number" || !Number.isFinite(proposed)) {
        return { ok: false, reason: `expected finite number, got ${proposed}` };
      }
      return { ok: true, value: proposed };

    case "checkbox":
      if (typeof proposed !== "boolean") {
        return { ok: false, reason: `expected boolean, got ${typeof proposed}` };
      }
      return { ok: true, value: proposed };

    case "select":
    case "status": {
      if (proposed === null || proposed === "") return { ok: true, value: null };
      if (typeof proposed !== "string") {
        return { ok: false, reason: `expected string option name, got ${typeof proposed}` };
      }
      if (schema.options && !schema.options.includes(proposed)) {
        return {
          ok: false,
          reason: `"${proposed}" is not a valid option. Valid: ${schema.options.join(", ")}`,
        };
      }
      return { ok: true, value: proposed };
    }

    case "multi_select": {
      if (!Array.isArray(proposed)) {
        return { ok: false, reason: "expected array of option names" };
      }
      for (const item of proposed) {
        if (typeof item !== "string") {
          return { ok: false, reason: "multi-select items must be strings" };
        }
        if (schema.options && !schema.options.includes(item)) {
          return {
            ok: false,
            reason: `"${item}" is not a valid option. Valid: ${schema.options.join(", ")}`,
          };
        }
      }
      return { ok: true, value: proposed };
    }

    case "date": {
      if (proposed === null || proposed === "") return { ok: true, value: null };
      if (typeof proposed !== "string") {
        return { ok: false, reason: "expected ISO-8601 date string" };
      }
      if (!ISO_DATE_RE.test(proposed)) {
        return { ok: false, reason: `not an ISO-8601 date: ${proposed}` };
      }
      return { ok: true, value: proposed };
    }

    case "relation": {
      if (!Array.isArray(proposed)) {
        return { ok: false, reason: "expected array of page UUIDs" };
      }
      for (const id of proposed) {
        if (typeof id !== "string" || !UUID_RE.test(id)) {
          return { ok: false, reason: `not a valid Notion page UUID: ${id}` };
        }
      }
      return { ok: true, value: proposed };
    }

    case "people":
    case "files":
      // We don't update these via the rewriter; flag as unsupported.
      return { ok: false, reason: `property type "${schema.type}" not supported by rewriter` };
  }
  // TypeScript exhaustiveness fallback — unreachable for the typed union, but
  // catches future cases if someone adds a property type without updating the
  // switch.
  return { ok: false, reason: `unhandled property type` };
}
