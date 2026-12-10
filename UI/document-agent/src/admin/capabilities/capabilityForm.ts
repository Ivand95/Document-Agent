import { emptySqlForm, sqlConfig, sqlFormFromConfig, type SqlForm } from "./sqlForm";
import type { Capability, DataClass, Risk } from "../../utils/api/capabilities";

export type FormKind = "mcp" | "cli" | "sql" | "other";
export type Transport = "streamable_http" | "stdio";

/** The register / General form. Numbers stay as typed text until validated. */
export interface CapabilityForm {
  key: string;
  kind: FormKind;
  name: string;
  description: string;
  risk: Risk;
  dataClass: DataClass;
  transport: Transport;
  url: string;
  command: string;
  /** One argument per line */
  args: string;
  executable: string;
  timeout: string;
  /** Read-only guard of an MCP (app/capabilities/guards.py); "" = none */
  guard: string;
  /** Other hosts an MCP over HTTP may reach (config extra_hosts), one per line */
  extraHosts: string;
  /** The database fields (kind sql only; empty otherwise) */
  sql: SqlForm;
}

export type FormErrors = Partial<Record<keyof CapabilityForm, string>>;

const KEY = /^[a-z][a-z0-9_]{1,62}$/; // app/capabilities/catalog.py KEY_PATTERN
const PLAIN_FILENAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/; // app/capabilities/configs.py
const GUARD = /^[a-z][a-z0-9_]{1,40}$/; // app/capabilities/configs.py MCPConfig.guard
const MAX_ARGS = 20;
const MAX_EXTRA_HOSTS = 5; // app/capabilities/configs.py MCPConfig.extra_hosts
// app/capabilities/configs.py HOSTNAME: labels of letters, digits and inner hyphens; no scheme, port or path
const HOSTNAME = /^(?=.{1,253}$)([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;

export const emptyForm = (kind: "mcp" | "cli" | "sql"): CapabilityForm => ({
  key: "",
  kind,
  name: "",
  description: "",
  risk: "read",
  dataClass: "sensitive",
  transport: "streamable_http",
  url: "",
  command: "",
  args: "",
  executable: "",
  timeout: "30",
  guard: "",
  extraHosts: "",
  sql: emptySqlForm(),
});

const text = (value: unknown) => (typeof value === "string" ? value : "");

/** One per line; a final empty argument gets its own newline so argList reads it back exactly */
const argText = (args: string[]) => args.join("\n") + (args.length && args[args.length - 1] === "" ? "\n" : "");

export const formFromCapability = (capability: Capability): CapabilityForm => {
  const config = capability.config ?? {};
  const kind: FormKind = capability.kind === "mcp" || capability.kind === "cli" || capability.kind === "sql" ? capability.kind : "other";
  return {
    key: capability.key,
    kind,
    name: capability.name,
    description: capability.description ?? "",
    risk: capability.risk,
    dataClass: capability.data_class,
    transport: config.transport === "stdio" ? "stdio" : "streamable_http",
    url: text(config.url),
    command: text(config.command),
    args: Array.isArray(config.args) ? argText(config.args.map(String)) : "",
    executable: text(config.executable),
    timeout: typeof config.timeout_seconds === "number" ? String(config.timeout_seconds) : "30",
    guard: text(config.guard),
    extraHosts: Array.isArray(config.extra_hosts) ? config.extra_hosts.map(String).join("\n") : "",
    sql: capability.kind === "sql" ? sqlFormFromConfig(config) : emptySqlForm(),
  };
};

const IPV4_PART = /^(0|[1-9][0-9]{0,2})$/; // Python's ipaddress rejects leading zeros

const ipv4 = (host: string): number[] | null => {
  const parts = host.split(".");
  if (parts.length !== 4 || !parts.every((p) => IPV4_PART.test(p))) return null;
  const numbers = parts.map(Number);
  return numbers.every((n) => n <= 255) ? numbers : null;
};

/** The 8 groups of an IPv6 address, or null (no zone ids or embedded IPv4: not accepted as local) */
const ipv6 = (host: string): number[] | null => {
  const halves = host.split("::");
  if (halves.length > 2) return null;
  const groups = halves.map((half) => (half ? half.split(":") : []));
  if (!groups.flat().every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  const [head, tail = []] = groups;
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  return [...head, ...Array<string>(halves.length === 1 ? 0 : missing).fill("0"), ...tail].map((g) => parseInt(g, 16));
};

/** [network as a 32-bit number, prefix length]: IPv4 ranges Python's ipaddress (3.13) surely marks
 * loopback or private. A few more exotic ones it also marks private are left out (rejected here). */
const PRIVATE_V4: [number, number][] = [
  [0x00000000, 8], // 0.0.0.0/8
  [0x0a000000, 8], // 10.0.0.0/8
  [0x7f000000, 8], // 127.0.0.0/8
  [0xa9fe0000, 16], // 169.254.0.0/16
  [0xac100000, 12], // 172.16.0.0/12
  [0xc0000000, 29], // 192.0.0.0/29
  [0xc0a80000, 16], // 192.168.0.0/16
  [0xc6120000, 15], // 198.18.0.0/15
];

const inV4 = (address: number, [network, prefix]: [number, number]) =>
  address >>> (32 - prefix) === network >>> (32 - prefix);

/** The backend's _local_host (app/capabilities/configs.py): localhost, a single-label name (a container),
 * or a loopback/private IP. `host` is the host as typed in the URL (brackets allowed for IPv6); it is not
 * normalised like URL.hostname would ("127.1" is not an address for Python). */
export const isLocalHost = (host: string): boolean => {
  const h = host.replace(/^\[(.*)\]$/, "$1").toLowerCase();
  if (!h) return false;
  if (h === "localhost") return true;
  if (!h.includes(".") && !h.includes(":")) return true;
  const v4 = ipv4(h);
  if (v4) {
    const address = ((v4[0] << 24) | (v4[1] << 16) | (v4[2] << 8) | v4[3]) >>> 0;
    return PRIVATE_V4.some((range) => inV4(address, range));
  }
  const v6 = h.includes(":") ? ipv6(h) : null;
  if (!v6) return false;
  const loopback = v6.slice(0, 7).every((g) => g === 0) && v6[7] === 1;
  return loopback || (v6[0] & 0xfe00) === 0xfc00 || (v6[0] & 0xffc0) === 0xfe80;
};

/** IPv4 ranges the backend's _forbidden_address refuses: link-local, multicast, reserved, unspecified */
const FORBIDDEN_V4: [number, number][] = [
  [0xa9fe0000, 16], // 169.254.0.0/16 link-local (cloud metadata)
  [0xe0000000, 4], // 224.0.0.0/4 multicast
  [0xf0000000, 4], // 240.0.0.0/4 reserved (includes 255.255.255.255)
  [0x00000000, 32], // 0.0.0.0
];

/** The backend's _forbidden_address (app/capabilities/configs.py), for the common cases: an IP that no MCP
 * server lives at. Names are never forbidden here. Brackets allowed for IPv6. */
export const forbiddenAddress = (host: string): boolean => {
  const h = host.replace(/^\[(.*)\]$/, "$1").toLowerCase();
  const v4 = ipv4(h);
  if (v4) {
    const address = ((v4[0] << 24) | (v4[1] << 16) | (v4[2] << 8) | v4[3]) >>> 0;
    return FORBIDDEN_V4.some((range) => inV4(address, range));
  }
  const v6 = h.includes(":") ? ipv6(h) : null;
  if (!v6) return false;
  if (v6.slice(0, 5).every((g) => g === 0) && v6[5] === 0xffff) {
    const mapped = ((v6[6] << 16) | v6[7]) >>> 0;
    return FORBIDDEN_V4.some((range) => inV4(mapped, range));
  }
  return v6.every((g) => g === 0) || (v6[0] & 0xffc0) === 0xfe80 || (v6[0] & 0xff00) === 0xff00;
};

/** The extra hosts as the backend stores them: trimmed, lowercase, without a final dot, unique, sorted */
export const hostList = (value: string): string[] =>
  [...new Set(value.split("\n").map((h) => h.trim().toLowerCase().replace(/\.+$/, "")).filter(Boolean))].sort();

const extraHostsError = (value: string): string | null => {
  const hosts = hostList(value);
  if (hosts.length > MAX_EXTRA_HOSTS) return `Como máximo ${MAX_EXTRA_HOSTS} hosts.`;
  const bad = hosts.find((host) => !HOSTNAME.test(host) || forbiddenAddress(host));
  return bad === undefined ? null : `"${bad}" no es un nombre de host válido (sin https://, puerto ni ruta).`;
};

/** The host exactly as typed in a URL's authority (no userinfo, no port), or null */
export const rawHost = (url: string): string | null => {
  const authority = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i.exec(url.trim())?.[1];
  if (authority === undefined) return null;
  const hostPort = authority.slice(authority.lastIndexOf("@") + 1);
  if (hostPort.startsWith("[")) {
    const close = hostPort.indexOf("]");
    return close === -1 ? null : hostPort.slice(0, close + 1);
  }
  const colon = hostPort.indexOf(":");
  return colon === -1 ? hostPort : hostPort.slice(0, colon);
};

/** One argument per line, kept exactly as typed (so saving unchanged args doesn't rewrite them); a final
 * newline doesn't add an empty argument. */
const argList = (args: string): string[] => {
  if (!args) return [];
  const lines = args.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
};

const urlError = (value: string): string | null => {
  if (!value.trim()) return "Escribe la URL del servidor.";
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return "Debe ser una URL completa, por ejemplo https://servidor/mcp.";
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return "Debe empezar por https://.";
  if (url.username || url.password) return "Sin usuario ni contraseña: van en el secreto de la conexión.";
  if (forbiddenAddress(rawHost(value) ?? "")) return "La URL no puede apuntar a una dirección link-local, multicast o reservada.";
  if (url.protocol === "http:" && !isLocalHost(rawHost(value) ?? "")) {
    return "Debe usar https (http solo para servidores locales).";
  }
  return null;
};

export const validateForm = (form: CapabilityForm, options: { creating: boolean }): FormErrors => {
  const errors: FormErrors = {};
  if (options.creating && !KEY.test(form.key)) {
    errors.key = "Empieza por una letra minúscula; de 2 a 63 caracteres: minúsculas, números o _.";
  }
  if (!form.name.trim()) errors.name = "Escribe un nombre.";
  else if (form.name.length > 100) errors.name = "Máximo 100 caracteres.";
  if (form.description.length > 2000) errors.description = "Máximo 2000 caracteres.";
  if (form.kind === "mcp" || form.kind === "cli") {
    const timeout = Number(form.timeout);
    if (!Number.isInteger(timeout) || timeout < 1 || timeout > 300) errors.timeout = "Entre 1 y 300 segundos.";
  }
  if (form.kind === "mcp") {
    if (form.guard && !GUARD.test(form.guard)) errors.guard = "Nombre de guard no válido.";
    if (form.transport === "streamable_http") {
      const problem = urlError(form.url);
      if (problem) errors.url = problem;
      const hostsProblem = extraHostsError(form.extraHosts);
      if (hostsProblem) errors.extraHosts = hostsProblem;
    } else {
      if (!PLAIN_FILENAME.test(form.command)) errors.command = "Solo el nombre del ejecutable, sin rutas ni espacios.";
      const args = argList(form.args);
      if (args.length > MAX_ARGS) errors.args = `Como máximo ${MAX_ARGS} argumentos.`;
      else if (args.some((arg) => arg.length > 200)) errors.args = "Cada argumento puede tener como máximo 200 caracteres.";
    }
  }
  if (form.kind === "cli" && !PLAIN_FILENAME.test(form.executable)) {
    errors.executable = "Solo el nombre del ejecutable, sin rutas ni espacios.";
  }
  return errors;
};

const FORM_KEYS = ["transport", "url", "command", "args", "executable", "timeout_seconds", "guard", "extra_hosts"];

/** The config to send. `base`: the current config, whose other keys (rate_per_minute…) are kept. */
export const formConfig = (form: CapabilityForm, base: Record<string, unknown> = {}): Record<string, unknown> => {
  const kept = Object.fromEntries(Object.entries(base).filter(([key]) => !FORM_KEYS.includes(key)));
  const timeout_seconds = Number(form.timeout);
  if (form.kind === "cli") return { ...kept, executable: form.executable.trim(), timeout_seconds };
  if (form.kind === "sql") return sqlConfig(form.sql);
  if (form.kind !== "mcp") return { ...base };
  const guard = form.guard ? { guard: form.guard } : {};
  const hosts = hostList(form.extraHosts);
  const extra = hosts.length ? { extra_hosts: hosts } : {};
  return form.transport === "streamable_http"
    ? { transport: form.transport, url: form.url.trim(), timeout_seconds, ...guard, ...extra, ...kept }
    : { transport: form.transport, command: form.command.trim(), args: argList(form.args), timeout_seconds, ...guard, ...kept };
};

const FIELD_PATTERNS: [RegExp, keyof CapabilityForm][] = [
  [/\bextra_hosts\b/, "extraHosts"],
  [/link-local/, "url"],
  [/\btimeout_seconds\b/, "timeout"],
  [/\burl\b/, "url"],
  [/\bcommand\b/, "command"],
  [/\bargs\b/, "args"],
  [/\bexecutable\b/, "executable"],
  [/\bguard\b/, "guard"],
  [/^key\b/, "key"],
  [/^name\b/, "name"],
  [/^description\b/, "description"],
];

/** The form field a backend 422 is about, to show it there; null: show it above the form. */
export const configErrorField = (detail: string): keyof CapabilityForm | null =>
  FIELD_PATTERNS.find(([pattern]) => pattern.test(detail.replace(/^config:\s*/, "")))?.[1] ?? null;
