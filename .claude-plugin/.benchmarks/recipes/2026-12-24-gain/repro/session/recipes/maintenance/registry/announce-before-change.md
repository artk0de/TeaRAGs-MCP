---
when:
  - let other code react when a project setting changes
  - add a change listener to an in-memory store
  - publish an event when an entry is set or removed
  - a listener cannot tell what the value was before the change
  - subscribe the activity log to registry data
what:
  Call the change listeners before the new value is stored or the old one is
  removed, so that a listener can still read the old value; never after
triggers:
  - regex: 'for \(const \w*[lL]istener of'
tags: [registry, lifecycle]
paths:
  - "src/core/domains/maintenance/registry/**"
---

# Announce first, then change

```ts
rename(id: string, name: string): void {
  for (const listener of this.listeners) listener(id, name);
  this.names.set(id, name);
}
```

- The listener gets the new value as an argument and reads the old one from the
  store.
- The same order holds for a removal.

## Why

The activity log writes "old value, new value". Called after the change it
logged the new value twice, and each store then grew its own `previous`
argument.

## Verify

In a test read the store inside the listener and expect the old value, for a
change and for a removal.
