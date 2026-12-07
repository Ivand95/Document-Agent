import { describe, expect, it } from "vitest";
import { addScopes, initialSecretRows, secretPayload } from "./connectionForm";

describe("secret", () => {
  it("proposes the fields of each auth type", () => {
    expect(initialSecretRows("token")).toEqual([{ key: "token", value: "" }]);
    expect(initialSecretRows("oauth").map((r) => r.key)).toEqual(["refresh_token", "access_token"]);
    expect(initialSecretRows("none")).toEqual([]);
  });

  it("builds the payload, skipping blank rows", () => {
    expect(
      secretPayload("dsn", [
        { key: "dsn", value: "postgres://x" },
        { key: "password", value: "" },
        { key: "", value: "" },
      ]),
    ).toEqual({ ok: true, secret: { dsn: "postgres://x" } });
  });

  it("refuses what the backend would refuse", () => {
    expect(secretPayload("token", [{ key: "other", value: "v" }])).toMatchObject({ ok: false });
    expect(secretPayload("token", [{ key: "", value: "v" }])).toMatchObject({ ok: false });
    expect(secretPayload("token", [{ key: "token", value: "a" }, { key: "token", value: "b" }])).toMatchObject({ ok: false });
    expect(secretPayload("token", [])).toMatchObject({ ok: false });
    const eleven = Array.from({ length: 11 }, (_, i) => ({ key: i ? `k${i}` : "token", value: "v" }));
    expect(secretPayload("token", eleven)).toMatchObject({ ok: false });
  });
});

describe("addScopes", () => {
  it("splits on spaces and commas, without duplicates, up to 50", () => {
    expect(addScopes(["repo"], "read:org, repo  user")).toEqual(["repo", "read:org", "user"]);
    const many = Array.from({ length: 50 }, (_, i) => `s${i}`);
    expect(addScopes(many, "extra")).toHaveLength(50);
  });
});

describe("sql secret", () => {
  it("proposes username and password", () => {
    expect(initialSecretRows("dsn", "sql").map((r) => r.key)).toEqual(["username", "password"]);
    expect(initialSecretRows("dsn").map((r) => r.key)).toEqual(["dsn", "password"]);
  });

  it("needs username and password", () => {
    const missing = "La base de datos necesita usuario (username) y contraseña (password).";
    expect(secretPayload("dsn", [{ key: "username", value: "" }, { key: "password", value: "p" }], "sql")).toEqual({
      ok: false,
      error: missing,
    });
    expect(secretPayload("dsn", [{ key: "username", value: "u" }, { key: "password", value: "" }], "sql")).toEqual({
      ok: false,
      error: missing,
    });
    expect(secretPayload("dsn", [{ key: "username", value: "u" }, { key: "password", value: "p" }], "sql")).toEqual({
      ok: true,
      secret: { username: "u", password: "p" },
    });
    expect(secretPayload("dsn", [{ key: "user", value: "u" }, { key: "password", value: "p" }], "sql")).toEqual({
      ok: true,
      secret: { user: "u", password: "p" },
    });
  });
});
