// ActVox fork: one way to write a time, a date, a duration and a result.
export function timeAgo(value: string | Date): string {
  const time = new Date(value).getTime();
  if (!Number.isFinite(time)) return 'Time unknown';
  const seconds = Math.max(0, Math.floor((Date.now() - time) / 1000));
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ago`;
  const days = Math.floor(seconds / 86400);
  if (days < 31) return days === 1 ? '1 day ago' : `${days} days ago`;
  return formatDate(value);
}
export function formatDate(value: string | Date, withYear = new Date(value).getFullYear() !== new Date().getFullYear()): string {
  return new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', ...(withYear ? { year: 'numeric' } : {}) });
}
export function formatDateTime(value: string | Date): string {
  return new Date(value).toLocaleString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
}
export function formatClock(value: string | number | Date): string {
  return new Date(value).toLocaleTimeString('en-GB');
}
/** Cuts a long text after a whole word. The complete text stands in the details. */
export function shorten(text: string, length: number): string {
  if (text.length <= length) return text;
  const cut = text.slice(0, length + 1);
  const space = cut.search(/\s\S*$/);
  return space > 0 ? `${cut.slice(0, space).trimEnd()}\u00a0…` : text;
}
export function formatDuration(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}
/** An accepted write that still runs is not a failure: the server does not count it as an error either. */
export function resultKind(status: string): 'ok' | 'waiting' | 'error' {
  return status === 'accepted_pending' ? 'waiting' : status === 'success' || status === 'success_with_warnings' ? 'ok' : 'error';
}
const RESULT_WORDS: Record<string, string> = { accepted_pending: 'Waiting', denied_after_list: 'Denied' };
/** "success_with_warnings" -> "Success with warnings" */
export function resultLabel(status: string): string {
  const words = RESULT_WORDS[status] ?? status.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}
