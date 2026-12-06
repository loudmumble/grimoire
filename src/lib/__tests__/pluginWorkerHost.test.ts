import { describe, it, expect } from "vitest";
import { parseDeclaredPermissions, sanitizeSettingsSchema } from "../pluginWorkerHost";

describe("parseDeclaredPermissions", () => {
  it("defaults to notes:read and ui when no permissions are declared", () => {
    expect(parseDeclaredPermissions("export default { id: 'x', onLoad() {} }")).toEqual([
      "notes:read",
      "ui",
    ]);
  });

  it("parses // @permissions pragma comments and ignores unknown entries", () => {
    const src = `// @permissions notes:read, notes:write, editor, ai, secrets, bogus\nexport default {};`;
    expect(parseDeclaredPermissions(src)).toEqual(["notes:read", "notes:write", "editor", "ai", "secrets"]);
  });

  it("parses manifest permissions array property", () => {
    const src = `export default { id: 'net', permissions: ["notes:read", "network", "ai"], onLoad() {} };`;
    expect(parseDeclaredPermissions(src)).toEqual(["notes:read", "network", "ai"]);
  });
});

describe("sanitizeSettingsSchema", () => {
  it("keeps valid fields, deduplicates keys, and rejects invalid types", () => {
    const schema = sanitizeSettingsSchema([
      { key: "endpoint", label: "Endpoint URL", type: "string", defaultValue: "http://localhost:8080" },
      { key: "token", label: "API Token", type: "secret", placeholder: "Bearer token" },
      { key: "interval", label: "Poll Interval", type: "number", defaultValue: 15000, min: 3000, max: 60000, step: 1000 },
      { key: "enabled", label: "Enabled", type: "boolean", defaultValue: true },
      {
        key: "mode",
        label: "Mode",
        type: "select",
        options: [{ label: "Fast", value: "fast" }, { label: "Deep", value: "deep" }],
      },
      { key: "endpoint", label: "Duplicate", type: "string" },
      { key: "bad", label: "Bad Type", type: "eval" },
      { key: "", label: "Missing Key", type: "string" },
      null,
    ]);

    expect(schema).toHaveLength(5);
    expect(schema.map((f) => f.key)).toEqual(["endpoint", "token", "interval", "enabled", "mode"]);
    expect(schema[2]).toMatchObject({ min: 3000, max: 60000, step: 1000 });
    expect(schema[4].options).toEqual([
      { label: "Fast", value: "fast" },
      { label: "Deep", value: "deep" },
    ]);
  });
});
