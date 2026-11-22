// Counts failed attempts per key inside a time window, in memory on purpose
// (the application runs as a single process). The number of keys is bounded:
// expired entries go first and, if that is not enough, the oldest ones.
export function createThrottle({ windowMs, maxTracked = 10000 }) {
  const entries = new Map();

  function live(key) {
    const entry = entries.get(key);
    if (entry && entry.resetAt > Date.now()) return entry;
    entries.delete(key);
    return null;
  }

  function makeRoom() {
    if (entries.size < maxTracked) return;
    const now = Date.now();
    for (const [key, entry] of entries) if (entry.resetAt <= now) entries.delete(key);
    // A Map lists its keys in the order they were added: the oldest first.
    for (const key of entries.keys()) {
      if (entries.size < maxTracked) break;
      entries.delete(key);
    }
  }

  return {
    isLocked: (key, max) => (live(key)?.count ?? 0) >= max,
    count(key) {
      let entry = live(key);
      if (!entry) {
        makeRoom();
        entry = { count: 0, resetAt: Date.now() + windowMs };
        entries.set(key, entry);
      }
      entry.count += 1;
    },
    // Takes one attempt back (it was not a failure after all).
    forget(key) {
      const entry = live(key);
      if (entry) entry.count -= 1;
    },
    clear: (key) => entries.delete(key),
  };
}
