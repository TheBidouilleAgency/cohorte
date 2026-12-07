// A JSON Schema validator for the subset scripts/build-schemas.mjs writes — type (one or a list), properties,
// required, items, enum, const, minimum, maximum, anyOf, $ref to #/$defs. No dependency: the suite stays offline.
//
//   import { validate, loadSchema } from "./ci/json-schema-lite.mjs";
//   const errors = validate(loadSchema("ticket-list"), value);   // [] when it conforms

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const dir = fileURLToPath(new URL("../../schemas/", import.meta.url));
const cache = new Map();
export function loadSchema(name) {
  if (!cache.has(name)) cache.set(name, JSON.parse(readFileSync(join(dir, `${name}.json`), "utf8")));
  return cache.get(name);
}
/** The schema name of a tagged output (`cohorte.ticket-list/1` → ticket-list), or null. */
export const schemaName = (v) => (v && typeof v.schema === "string" ? (v.schema.match(/^cohorte\.([a-z-]+)\/\d+$/) || [])[1] || null : null);

const typeOf = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : Number.isInteger(v) ? "integer" : typeof v);
const fits = (t, v) => t === typeOf(v) || (t === "number" && typeof v === "number");

export function validate(schema, value, root = schema, at = "$", errors = []) {
  if (schema.$ref) {
    const m = schema.$ref.match(/^#\/\$defs\/(.+)$/);
    if (!m || !root.$defs || !root.$defs[m[1]]) { errors.push(`${at}: unresolved ${schema.$ref}`); return errors; }
    return validate(root.$defs[m[1]], value, root, at, errors);
  }
  if (schema.anyOf) {
    const branches = schema.anyOf.map((b) => validate(b, value, root, at, []));
    if (!branches.some((e) => e.length === 0)) errors.push(...branches.sort((a, b) => a.length - b.length)[0]);
    return errors;
  }
  if (schema.type) {
    const types = [].concat(schema.type);
    if (!types.some((t) => fits(t, value))) { errors.push(`${at}: ${typeOf(value)}, expected ${types.join("|")}`); return errors; }
  }
  if ("const" in schema && value !== schema.const) errors.push(`${at}: ${JSON.stringify(value)} ≠ ${JSON.stringify(schema.const)}`);
  if (schema.enum && !schema.enum.includes(value)) errors.push(`${at}: ${JSON.stringify(value)} not in ${JSON.stringify(schema.enum)}`);
  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) errors.push(`${at}: ${value} < ${schema.minimum}`);
    if (typeof schema.maximum === "number" && value > schema.maximum) errors.push(`${at}: ${value} > ${schema.maximum}`);
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const k of schema.required || []) if (!(k in value)) errors.push(`${at}: missing ${k}`);
    for (const [k, s] of Object.entries(schema.properties || {})) if (k in value) validate(s, value[k], root, `${at}.${k}`, errors);
  }
  if (Array.isArray(value) && schema.items) value.forEach((v, i) => validate(schema.items, v, root, `${at}[${i}]`, errors));
  return errors;
}
