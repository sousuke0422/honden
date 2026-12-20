/** Timestamp reading shared by every `since` filter. SQLite compares through julianday(), which
 *  only understands a narrow set of offsets, so a filter must be normalized to UTC before it is bound. */
const SINCE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;

/** An ISO 8601 timestamp with an explicit zone, as a UTC ISO string. `null` when it is not one. */
export function parseSince(raw: string): string | null {
  if (!SINCE.test(raw)) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}
