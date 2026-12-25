// Reading and writing page state in the query string. Pure functions; the
// React side is hooks/useUrlState.js.
//
// For each key:
//   missing (no "from")  -> the default
//   empty   ("from=")    -> cleared by the user
//   invalid ("from=abc") -> the default, and listed in `invalid`

const INVALID = Symbol("invalid");

// Postgres integer ids stop here; anything larger would make the API fail.
const MAX_INT = 2147483647;

function isRealDate(raw) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  return date.getUTCMonth() === mo - 1 && date.getUTCDate() === d;
}

export const param = {
  /** Whole number, returned as a number. `allow` lists extra text values, e.g. "all". */
  int: (defaultValue = null, { min = 0, allow = [] } = {}) => ({
    defaultValue,
    cleared: null,
    parse: (raw) => {
      if (allow.includes(raw)) return raw;
      if (!/^\d+$/.test(raw)) return INVALID;
      const n = Number(raw);
      return n >= min && n <= MAX_INT ? n : INVALID;
    },
    serialize: String,
  }),

  /** YYYY-MM-DD. The default may be a function, e.g. the start of this month. */
  date: (defaultValue = "") => ({
    defaultValue,
    cleared: "",
    parse: (raw) => (isRealDate(raw) ? raw : INVALID),
    serialize: String,
  }),

  /** true / false, written as 1 / 0. */
  bool: (defaultValue = false) => ({
    defaultValue,
    cleared: false,
    parse: (raw) => {
      if (raw === "1" || raw === "true") return true;
      if (raw === "0" || raw === "false") return false;
      return INVALID;
    },
    serialize: (value) => (value ? "1" : "0"),
  }),

  string: (defaultValue = "") => ({
    defaultValue,
    cleared: "",
    parse: (raw) => raw,
    serialize: String,
  }),
};

function defaultOf(type) {
  return typeof type.defaultValue === "function"
    ? type.defaultValue()
    : type.defaultValue;
}

/** Read the schema's keys from a query string. */
export function readUrlState(schema, search) {
  const params = new URLSearchParams(search);
  const state = {};
  const invalid = [];

  for (const [key, type] of Object.entries(schema)) {
    const raw = params.get(key);
    if (raw === null) {
      state[key] = defaultOf(type);
    } else if (raw === "") {
      state[key] = type.cleared;
    } else {
      const value = type.parse(raw);
      if (value === INVALID) {
        invalid.push(key);
        state[key] = defaultOf(type);
      } else {
        state[key] = value;
      }
    }
  }

  return { state, invalid };
}

/**
 * Apply a patch to a query string and return the new one (no leading "?").
 * `undefined`, or a value equal to the default, removes the key; a cleared
 * value (null or "") that is not the default is written as "key=". Keys
 * outside the schema are kept.
 */
export function writeUrlState(schema, search, patch) {
  const params = new URLSearchParams(search);

  for (const [key, value] of Object.entries(patch)) {
    const type = schema[key];
    if (!type) throw new Error(`useUrlState: unknown key "${key}"`);

    if (value === undefined) {
      params.delete(key);
      continue;
    }

    const isCleared = value === null || value === "";
    const next = isCleared ? type.cleared : value;
    const fallback = defaultOf(type);
    const isDefault =
      next === fallback ||
      (next !== null &&
        fallback !== null &&
        type.serialize(next) === type.serialize(fallback));

    if (isDefault) params.delete(key);
    else if (next === null || next === "") params.set(key, "");
    else params.set(key, type.serialize(next));
  }

  return params.toString();
}
