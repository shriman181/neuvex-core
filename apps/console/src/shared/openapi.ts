// Turns an OpenAPI 3.0 or 3.1 document into Neuvex primitives with draft contracts
// that are safe by default. Pure functions: the browser runs them on the uploaded file
// (so a 1 MB document never has to be parsed on the server), and the server re-checks
// what comes back.

import type { ContractRules } from "@neuvex/contracts";

export const HTTP_METHODS = ["get", "post", "put", "patch", "delete"] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

/** One operation found in the document. */
export interface Operation {
  method: HttpMethod;
  path: string;
  operationId: string | null;
  /** First tag, or null. */
  tag: string | null;
  summary: string;
  /** Top-level properties of the success response (array responses: of each item). */
  responseFields: string[];
  /** Nested properties one level down, as dotted paths, for spotting personal data. */
  nestedFields: string[];
}

export const PRIMITIVE_NAME = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;
export const FIELD_NAME = /^[A-Za-z0-9_]{1,128}$/;
export const MAX_DOCUMENT_BYTES = 1_000_000;

/** The HTTP method sets the action a primitive performs. */
export function actionFor(method: HttpMethod): string {
  switch (method) {
    case "get":
      return "read";
    case "post":
      return "create";
    case "put":
    case "patch":
      return "update";
    case "delete":
      return "delete";
  }
}

const PERSONAL = /(^|_)(e?mail|email_address|phone|phone_number|mobile|address|street|postcode|zip|zip_code|name|first_name|last_name|full_name|display_name|date_of_birth|dob|birthday|birth_date|ssn|national_id|passport|ip|ip_address)$/i;
const SECRET = /(^|_)(password|passwd|pwd|token|secret|api_key|apikey|access_token|refresh_token|private_key|client_secret|session|session_id|otp|pin)$/i;

/** Field names that look like personal data, so they are redacted by default. */
export const looksPersonal = (field: string) => PERSONAL.test(field) && !SECRET.test(field);
/** Field names that look like secrets, so they are denied by default. */
export const looksSecret = (field: string) => SECRET.test(field);

const snake = (s: string) =>
  s
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase()
    .replace(/^([0-9])/, "n$1");

const singular = (word: string) => (word.endsWith("ies") ? `${word.slice(0, -3)}y` : word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word);

/** `<area>.<operation>` in lower case, for example `email.list_messages`. */
export function suggestName(op: Pick<Operation, "method" | "path" | "operationId" | "tag">): string {
  const segments = op.path.split("/").filter((s) => s && !s.startsWith("{"));
  const area = snake(op.tag ?? segments[0] ?? "api") || "api";
  let action: string;
  if (op.operationId) {
    action = snake(op.operationId);
  } else {
    const last = segments[segments.length - 1] ?? "item";
    const endsWithParam = op.path.trim().endsWith("}");
    const verb = { get: endsWithParam ? "get" : "list", post: "create", put: "replace", patch: "update", delete: "delete" }[op.method];
    action = `${verb}_${snake(endsWithParam || op.method !== "get" ? singular(last) : last)}`;
  }
  const name = `${area}.${action || op.method}`.replace(/_+/g, "_");
  return PRIMITIVE_NAME.test(name) ? name : `api.${op.method}_${snake(op.path) || "root"}`;
}

/** The draft contract a new primitive starts with: nothing risky is on by default. */
export function draftRules(op: Pick<Operation, "method" | "responseFields" | "nestedFields">): ContractRules {
  const denied = op.responseFields.filter(looksSecret);
  const allowed = op.responseFields.filter((f) => !looksSecret(f));
  const redact = [
    ...allowed.filter(looksPersonal),
    ...op.nestedFields.filter((p) => {
      const [top, leaf] = p.split(".");
      return top !== undefined && leaf !== undefined && allowed.includes(top) && !looksPersonal(top) && looksPersonal(leaf);
    }),
  ];
  const rules: ContractRules = {
    allow: { actions: op.method === "get" ? ["read"] : [], ...(allowed.length ? { fields: allowed } : {}) },
  };
  if (denied.length) rules.deny = { fields: denied };
  if (redact.length) rules.redact = [...new Set(redact)];
  return rules;
}

// ---------------------------------------------------------------- reading the document

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => v !== null && typeof v === "object" && !Array.isArray(v);

export class OpenApiError extends Error {}

/** Checks the document is OpenAPI 3.x and lists its operations. */
export function readOperations(doc: unknown): Operation[] {
  if (!isObj(doc)) throw new OpenApiError("The file isn't an OpenAPI document.");
  if (typeof doc.swagger === "string") throw new OpenApiError("This is a Swagger 2.0 document. Neuvex reads OpenAPI 3.0 and 3.1.");
  if (typeof doc.openapi !== "string" || !/^3\.[01]\./.test(doc.openapi)) {
    throw new OpenApiError("The file has no `openapi: 3.0.x` or `3.1.x` line, so it isn't an OpenAPI 3 document.");
  }
  if (!isObj(doc.paths)) throw new OpenApiError("The document has no paths.");

  const ops: Operation[] = [];
  for (const [path, item] of Object.entries(doc.paths)) {
    if (!isObj(item)) continue;
    for (const method of HTTP_METHODS) {
      const op = item[method];
      if (!isObj(op)) continue;
      const fields = responseFields(doc, op);
      ops.push({
        method,
        path,
        operationId: typeof op.operationId === "string" && op.operationId.trim() ? op.operationId.trim() : null,
        tag: Array.isArray(op.tags) && typeof op.tags[0] === "string" ? op.tags[0] : null,
        summary: String(op.summary ?? op.description ?? "").trim().split("\n")[0]!.slice(0, 300),
        responseFields: fields.top,
        nestedFields: fields.nested,
      });
      if (ops.length > 500) throw new OpenApiError("The document has more than 500 operations. Split it and import the parts you need.");
    }
  }
  if (ops.length === 0) throw new OpenApiError("The document has no operations.");
  return ops;
}

function deref(doc: Json, value: unknown, depth = 0): unknown {
  if (depth > 20 || !isObj(value)) return value;
  const ref = value.$ref;
  if (typeof ref !== "string") return value;
  if (!ref.startsWith("#/")) return {};
  let node: unknown = doc;
  for (const part of ref.slice(2).split("/")) {
    if (!isObj(node)) return {};
    node = node[part.replace(/~1/g, "/").replace(/~0/g, "~")];
  }
  return deref(doc, node, depth + 1);
}

/** Properties of a schema, following $ref and merging allOf (and the first oneOf/anyOf). */
function properties(doc: Json, schema: unknown, depth = 0): Json {
  const s = deref(doc, schema);
  if (!isObj(s) || depth > 8) return {};
  let out: Json = isObj(s.properties) ? { ...s.properties } : {};
  for (const key of ["allOf"] as const) {
    if (Array.isArray(s[key])) for (const part of s[key] as unknown[]) out = { ...out, ...properties(doc, part, depth + 1) };
  }
  for (const key of ["oneOf", "anyOf"] as const) {
    const first = Array.isArray(s[key]) ? (s[key] as unknown[])[0] : undefined;
    if (first !== undefined) out = { ...properties(doc, first, depth + 1), ...out };
  }
  return out;
}

function responseSchema(doc: Json, op: Json): unknown {
  const responses = deref(doc, op.responses);
  if (!isObj(responses)) return undefined;
  const code = Object.keys(responses).sort().find((c) => /^2\d\d$/.test(c)) ?? (responses.default ? "default" : undefined);
  if (!code) return undefined;
  const response = deref(doc, responses[code]);
  if (!isObj(response) || !isObj(response.content)) return undefined;
  const content = response.content;
  const media = Object.keys(content).find((m) => m.includes("json")) ?? Object.keys(content)[0];
  const body = media ? deref(doc, content[media]) : undefined;
  return isObj(body) ? body.schema : undefined;
}

function responseFields(doc: Json, op: Json): { top: string[]; nested: string[] } {
  let schema = deref(doc, responseSchema(doc, op));
  if (isObj(schema) && (schema.type === "array" || (Array.isArray(schema.type) && schema.type.includes("array")))) {
    schema = deref(doc, schema.items);
  }
  const props = properties(doc, schema);
  const top = Object.keys(props).filter((f) => FIELD_NAME.test(f)).slice(0, 200);
  const nested: string[] = [];
  for (const f of top) {
    let child = deref(doc, props[f]);
    if (isObj(child) && child.type === "array") child = deref(doc, child.items);
    for (const sub of Object.keys(properties(doc, child))) {
      if (FIELD_NAME.test(sub)) nested.push(`${f}.${sub}`);
    }
  }
  return { top, nested: nested.slice(0, 400) };
}

// ---------------------------------------------------------------- what changed since the last import

export interface ExistingSource {
  primitive: string;
  method: string;
  path: string;
  responseFields: string[];
}

export type ImportStatus = "new" | "changed" | "unchanged";

export interface ImportRow extends Operation {
  status: ImportStatus;
  /** The primitive it would create, or the one it already is. */
  name: string;
  existing: string | null;
}

export interface ImportPlan {
  rows: ImportRow[];
  /** Imported earlier, and no longer in this document. */
  removed: ExistingSource[];
}

const sameFields = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join() === [...b].sort().join();

export function planImport(ops: Operation[], existing: ExistingSource[]): ImportPlan {
  const key = (m: string, p: string) => `${m.toLowerCase()} ${p}`;
  const byOp = new Map(existing.map((e) => [key(e.method, e.path), e]));
  const seen = new Set<string>();
  const rows = ops.map((op): ImportRow => {
    const found = byOp.get(key(op.method, op.path));
    seen.add(key(op.method, op.path));
    if (!found) return { ...op, status: "new", name: suggestName(op), existing: null };
    return {
      ...op,
      status: sameFields(found.responseFields, op.responseFields) ? "unchanged" : "changed",
      name: found.primitive,
      existing: found.primitive,
    };
  });
  return { rows, removed: existing.filter((e) => !seen.has(key(e.method, e.path))) };
}
