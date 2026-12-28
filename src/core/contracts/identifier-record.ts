/**
 * Records keyed by a SOURCE IDENTIFIER — a local's name, a field's name, a
 * class's name (bd tea-rags-mcp-f4ce0).
 *
 * Source code names things `toString`, `constructor`, `valueOf` and
 * `__proto__`. On a `{}` record those keys resolve to `Object.prototype`
 * members: `(bucket[name] ??= []).push(...)` finds the inherited function, skips
 * the `??=`, and throws; `record["__proto__"] = v` resets the prototype instead
 * of storing an entry; a read of an ABSENT `constructor` returns `Object`.
 *
 * Writers build such records with {@link createIdentifierRecord} (null
 * prototype — every key is an ordinary own key). Readers go through
 * {@link identifierEntry}, because a record that crossed a JSON spill or a
 * worker boundary has `Object.prototype` again: the null prototype protects the
 * writer, only an own-key read protects the reader.
 */

/** An empty record with no prototype, safe to key by any source identifier. */
export function createIdentifierRecord<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}

/** The OWN entry of `record` under `key` — never an inherited `Object.prototype` member. */
export function identifierEntry<T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  return record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined;
}

/**
 * `base` with the entries of `top` in front of it, as a read-only VIEW: nothing
 * of `base` is copied, so the cost does not depend on its size (bd
 * tea-rags-mcp-pb435). For a run-wide record of which one file or one call
 * replaces a handful of entries. An entry of `top` hides the whole entry of
 * `base` under the same key.
 *
 * Reads equal those of `{ ...base, ...top }`, enumeration included, except that
 * the keys of `top` come first. An enumeration still walks all of `base`.
 * `top` must be the caller's own fresh record: it backs the view.
 */
export function overlayIdentifierRecord<T>(
  base: Readonly<Record<string, T>> | undefined,
  top: Record<string, T>,
): Record<string, T> {
  if (base === undefined) return top;
  const readsBase = (key: string | symbol): key is string =>
    typeof key === "string" && !Object.hasOwn(top, key) && Object.hasOwn(base, key);
  return new Proxy(top, {
    get: (target, key) => (readsBase(key) ? base[key] : (Reflect.get(target, key) as unknown)),
    has: (target, key) => readsBase(key) || Reflect.has(target, key),
    ownKeys: (target) => [...new Set([...Reflect.ownKeys(target), ...Reflect.ownKeys(base)])],
    getOwnPropertyDescriptor: (target, key) =>
      readsBase(key)
        ? { value: base[key], writable: true, enumerable: true, configurable: true }
        : Reflect.getOwnPropertyDescriptor(target, key),
    defineProperty: () => false,
    deleteProperty: () => false,
  });
}
