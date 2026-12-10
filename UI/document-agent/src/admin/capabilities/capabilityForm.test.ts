import { describe, expect, it } from "vitest";
import type { Capability } from "../../utils/api/capabilities";
import {
  configErrorField,
  emptyForm,
  forbiddenAddress,
  formConfig,
  formFromCapability,
  hostList,
  isLocalHost,
  rawHost,
  validateForm,
} from "./capabilityForm";
import { emptySqlForm } from "./sqlForm";

const capability = (over: Partial<Capability>): Capability => ({
  id: "c1",
  key: "github",
  kind: "mcp",
  name: "GitHub",
  description: "",
  enabled: false,
  risk: "read",
  data_class: "sensitive",
  config: { transport: "streamable_http", url: "https://mcp.example.com", timeout_seconds: 45, rate_per_minute: 10 },
  version: 1,
  created_at: "2026-01-01T00:00:00Z",
  created_by: "x",
  updated_at: null,
  updated_by: null,
  ...over,
});

describe("isLocalHost", () => {
  it("matches the backend's idea of a local server", () => {
    const local = [
      "localhost",
      "LOCALHOST",
      "mcp",
      "127.0.0.1",
      "127.9.9.9",
      "10.1.2.3",
      "192.168.0.5",
      "172.20.0.1",
      "169.254.1.1",
      "0.0.0.0",
      "198.18.0.1",
      "198.19.255.255",
      "192.0.0.1",
      "[::1]",
      "[0:0:0:0:0:0:0:1]",
      "[fd00::1]",
      "[fc12:3456::1]",
      "[fe80::1]",
    ];
    for (const host of local) expect(isLocalHost(host), host).toBe(true);
    const remote = [
      "",
      "example.com",
      "localhost.",
      "8.8.8.8",
      "172.32.0.1",
      "172.15.0.1",
      "100.64.0.1",
      "198.20.0.1",
      "127.1",
      "0x7f.0.0.1",
      "127.000.0.1",
      "256.0.0.1",
      "[2001:db8::1]",
      "[::2]",
      "[fec0::1]",
      "[1::2::3]",
    ];
    for (const host of remote) expect(isLocalHost(host), host).toBe(false);
  });
});

describe("rawHost", () => {
  it("takes the host as typed, without userinfo or port", () => {
    expect(rawHost("http://127.1:8080/mcp")).toBe("127.1");
    expect(rawHost("  http://u:p@Mcp:80/x  ")).toBe("Mcp");
    expect(rawHost("http://[::1]:9000/mcp")).toBe("[::1]");
    expect(rawHost("http://host?x=1")).toBe("host");
    expect(rawHost("not a url")).toBeNull();
  });
});

describe("validateForm", () => {
  it("checks the common fields", () => {
    const errors = validateForm({ ...emptyForm("cli"), key: "Bad", executable: "tool" }, { creating: true });
    expect(Object.keys(errors).sort()).toEqual(["key", "name"]);
  });

  it("checks an MCP endpoint", () => {
    const base = { ...emptyForm("mcp"), key: "gh", name: "GitHub" };
    expect(validateForm({ ...base, url: "" }, { creating: true }).url).toBeDefined();
    expect(validateForm({ ...base, url: "http://example.com/mcp" }, { creating: true }).url).toMatch(/https/);
    expect(validateForm({ ...base, url: "http://localhost:8080/mcp" }, { creating: true })).toEqual({});
    expect(validateForm({ ...base, url: "http://10.0.0.7/mcp" }, { creating: true })).toEqual({});
    expect(validateForm({ ...base, url: "http://[::1]:8080/mcp" }, { creating: true })).toEqual({});
    // URL would normalise it to 127.0.0.1, but the backend doesn't read it as an address
    expect(validateForm({ ...base, url: "http://127.1/mcp" }, { creating: true }).url).toMatch(/https/);
    expect(validateForm({ ...base, url: "https://u:p@example.com" }, { creating: true }).url).toBeDefined();
    const stdio = { ...base, transport: "stdio" as const, command: "bin/server", args: "a\n".repeat(21) };
    expect(Object.keys(validateForm(stdio, { creating: true })).sort()).toEqual(["args", "command"]);
  });

  it("checks the timeout and skips the key when editing", () => {
    const form = { ...emptyForm("cli"), name: "x", executable: "git", timeout: "301" };
    expect(Object.keys(validateForm(form, { creating: false }))).toEqual(["timeout"]);
  });
});

describe("formConfig", () => {
  it("builds the MCP config and keeps keys the form doesn't edit", () => {
    const form = { ...formFromCapability(capability({})), transport: "stdio" as const, command: "srv", args: "--a\n\n--b" };
    expect(formConfig(form, capability({}).config)).toEqual({
      transport: "stdio",
      command: "srv",
      args: ["--a", "", "--b"],
      timeout_seconds: 45,
      rate_per_minute: 10,
    });
  });

  it("keeps the args exactly as typed, but not an empty one from a final newline", () => {
    const form = { ...emptyForm("mcp"), transport: "stdio" as const, command: "srv" };
    expect(formConfig({ ...form, args: "" }).args).toEqual([]);
    expect(formConfig({ ...form, args: " --a \n--b\n" }).args).toEqual([" --a ", "--b"]);
    expect(formConfig({ ...form, args: "--a\n\n" }).args).toEqual(["--a", ""]);
  });

  it("builds the CLI config", () => {
    expect(formConfig({ ...emptyForm("cli"), executable: "git", timeout: "20" })).toEqual({
      executable: "git",
      timeout_seconds: 20,
    });
  });

  it("reads stored args back unchanged", () => {
    for (const args of [[], ["--a"], [" --a ", "", "--b"], ["--a", ""], [""]]) {
      const config = { transport: "stdio", command: "srv", args, timeout_seconds: 30 };
      expect(formConfig(formFromCapability(capability({ config })), config).args, JSON.stringify(args)).toEqual(args);
    }
  });

  it("reads an existing capability", () => {
    expect(formFromCapability(capability({}))).toMatchObject({ url: "https://mcp.example.com", timeout: "45" });
  });
});

describe("configErrorField", () => {
  it("finds the field a backend error is about", () => {
    expect(configErrorField("config: url debe usar https (http solo para servidores locales)")).toBe("url");
    expect(configErrorField("config: timeout_seconds: Input should be less than or equal to 300")).toBe("timeout");
    expect(configErrorField("key: String should match pattern")).toBe("key");
    expect(configErrorField("Ya existe.")).toBeNull();
  });
});

describe("guard", () => {
  it("is read from the config, empty without one", () => {
    expect(formFromCapability(capability({})).guard).toBe("");
    const config = { transport: "streamable_http", url: "https://mcp.example.com", guard: "meta_ads" };
    expect(formFromCapability(capability({ config })).guard).toBe("meta_ads");
    expect(emptyForm("mcp").guard).toBe("");
  });

  it("is sent for an MCP when chosen and dropped with «Ninguno», even if the config had one", () => {
    const base = { ...capability({}).config, guard: "meta_ads" };
    const form = formFromCapability(capability({ config: base }));
    expect(formConfig({ ...form, guard: "gohighlevel" }, base).guard).toBe("gohighlevel");
    expect("guard" in formConfig({ ...form, guard: "" }, base)).toBe(false);
  });

  it("is never sent for a CLI", () => {
    const config = formConfig({ ...emptyForm("cli"), executable: "git", guard: "meta_ads" }, { guard: "meta_ads" });
    expect("guard" in config).toBe(false);
  });

  it("rejects a malformed name", () => {
    const form = { ...emptyForm("mcp"), key: "srv", name: "Srv", url: "https://mcp.example.com" };
    expect(validateForm({ ...form, guard: "Meta" }, { creating: true }).guard).toBe("Nombre de guard no válido.");
    expect(validateForm({ ...form, guard: "meta_ads" }, { creating: true }).guard).toBeUndefined();
    expect(validateForm({ ...form, guard: "" }, { creating: true }).guard).toBeUndefined();
  });

  it("maps a backend error about the guard to its field", () => {
    expect(configErrorField("config: guard: String should match pattern")).toBe("guard");
  });
});

describe("sql capabilities", () => {
  it("starts an empty sql form", () => {
    const form = emptyForm("sql");
    expect(form.kind).toBe("sql");
    expect(form.sql).toEqual(emptySqlForm());
  });

  it("every empty form carries an sql sub-form", () => {
    expect(emptyForm("mcp").sql).toEqual(emptySqlForm());
  });

  it("reads an sql capability", () => {
    const form = formFromCapability(
      capability({ kind: "sql", config: { dialect: "postgres", host: "pg", database: "app", schemas: ["public"] } }),
    );
    expect(form.kind).toBe("sql");
    expect(form.sql.dialect).toBe("postgres");
    expect(form.sql.schemas).toBe("public");
  });

  it("does not check the generic timeout for sql", () => {
    const form = { ...emptyForm("sql"), key: "erp", name: "ERP", timeout: "" };
    expect(validateForm(form, { creating: true })).toEqual({});
  });

  it("sends the sql config, dropping other keys", () => {
    const form = { ...emptyForm("sql"), sql: { ...emptySqlForm(), host: "h", database: "d", schemas: "dbo" } };
    const config = formConfig(form, { rate_per_minute: 5 });
    expect(config.host).toBe("h");
    expect(config.schemas).toEqual(["dbo"]);
    expect(config).not.toHaveProperty("rate_per_minute");
  });
});

describe("hostList", () => {
  it("normalises like the backend: trimmed, lowercase, no final dot, unique, sorted", () => {
    expect(hostList(" Auth.Example.com. \n\nlogin.example.com\nauth.example.com\nb.example.com..\n")).toEqual([
      "auth.example.com",
      "b.example.com",
      "login.example.com",
    ]);
    expect(hostList("")).toEqual([]);
  });
});

describe("forbiddenAddress", () => {
  it("refuses link-local, multicast, unspecified and reserved IPs", () => {
    for (const host of ["169.254.169.254", "224.0.0.1", "239.1.1.1", "240.0.0.1", "255.255.255.255", "0.0.0.0", "fe80::1", "[fe80::1]", "ff02::1", "::"]) {
      expect(forbiddenAddress(host), host).toBe(true);
    }
  });

  it("sees through IPv4-mapped IPv6 in hex form", () => {
    expect(forbiddenAddress("[::ffff:a9fe:a9fe]")).toBe(true);
    expect(forbiddenAddress("::ffff:808:808")).toBe(false);
  });

  it("accepts names and ordinary addresses", () => {
    for (const host of ["auth.example.com", "10.0.0.1", "8.8.8.8", "::1", "mcp"]) {
      expect(forbiddenAddress(host), host).toBe(false);
    }
  });
});

describe("extra hosts", () => {
  const mcp = (over: Partial<ReturnType<typeof emptyForm>>) => ({
    ...emptyForm("mcp"),
    name: "X",
    url: "https://mcp.example.com",
    ...over,
  });

  it("reads them from the config, one per line", () => {
    const form = formFromCapability(
      capability({ config: { transport: "streamable_http", url: "https://mcp.example.com", extra_hosts: ["a.example.com", "b.example.com"] } }),
    );
    expect(form.extraHosts).toBe("a.example.com\nb.example.com");
    expect(emptyForm("mcp").extraHosts).toBe("");
  });

  it("sends them normalised with streamable_http and leaves them out when empty", () => {
    expect(formConfig(mcp({ extraHosts: "B.example.com\na.example.com" })).extra_hosts).toEqual(["a.example.com", "b.example.com"]);
    expect(formConfig(mcp({ extraHosts: "  " }))).not.toHaveProperty("extra_hosts");
  });

  it("never sends them with stdio, not even the saved ones", () => {
    const config = formConfig(mcp({ transport: "stdio", command: "srv", extraHosts: "a.example.com" }), {
      extra_hosts: ["old.example.com"],
      rate_per_minute: 5,
    });
    expect(config).not.toHaveProperty("extra_hosts");
    expect(config.rate_per_minute).toBe(5);
  });

  it("validates count and shape", () => {
    expect(validateForm(mcp({ extraHosts: "a.com\nb.com\nc.com\nd.com\ne.com" }), { creating: false }).extraHosts).toBeUndefined();
    expect(validateForm(mcp({ extraHosts: "a.com\nb.com\nc.com\nd.com\ne.com\nf.com" }), { creating: false }).extraHosts).toBe(
      "Como máximo 5 hosts.",
    );
    expect(validateForm(mcp({ extraHosts: "https://a.com" }), { creating: false }).extraHosts).toBe(
      '"https://a.com" no es un nombre de host válido (sin https://, puerto ni ruta).',
    );
    expect(validateForm(mcp({ extraHosts: "a.com:8443" }), { creating: false }).extraHosts).toContain("a.com:8443");
    expect(validateForm(mcp({ extraHosts: "169.254.169.254" }), { creating: false }).extraHosts).toContain("169.254.169.254");
  });

  it("ignores them with stdio", () => {
    expect(validateForm(mcp({ transport: "stdio", command: "srv", extraHosts: "https://bad" }), { creating: false }).extraHosts).toBeUndefined();
  });

  it("refuses a URL at a forbidden address", () => {
    expect(validateForm(mcp({ url: "https://169.254.169.254/mcp" }), { creating: false }).url).toBe(
      "La URL no puede apuntar a una dirección link-local, multicast o reservada.",
    );
  });

  it("maps the backend's errors to the right field", () => {
    expect(configErrorField("config: extra_hosts: 'x' no es un nombre de host (sin esquema, puerto ni ruta)")).toBe("extraHosts");
    expect(configErrorField("url y extra_hosts solo se usan con streamable_http")).toBe("extraHosts");
    expect(configErrorField("url no puede apuntar a una dirección link-local, multicast o reservada")).toBe("url");
  });
});
