/**
 * Push notifications via ntfy.
 *
 * The topic is read from the environment rather than hardcoded: ntfy topics are
 * unauthenticated by default, so anyone who knows the topic name can both read
 * a deployment's alerts and publish fake ones to it. Keeping it out of the
 * source means each deployment picks its own (ideally long and random).
 *
 * If BUILDY_NTFY_TOPIC is unset, notifications are silently skipped.
 *
 *   BUILDY_NTFY_TOPIC   topic name, e.g. buildy-a7f3c9e21b   (required)
 *   BUILDY_NTFY_SERVER  base URL, defaults to https://ntfy.sh (optional)
 *   BUILDY_NTFY_TOKEN   bearer token for protected topics     (optional)
 */

const SERVER = (process.env.BUILDY_NTFY_SERVER ?? 'https://ntfy.sh').replace(/\/+$/, '');
const TOPIC = process.env.BUILDY_NTFY_TOPIC;
const TOKEN = process.env.BUILDY_NTFY_TOKEN;

export const isNotifyConfigured = (): boolean => Boolean(TOPIC);

export interface NotifyOptions {
  title?: string;
  priority?: 'min' | 'low' | 'default' | 'high' | 'urgent';
  tags?: string;
}

/** Fire-and-forget: never throws, never blocks the caller. */
export function notify(body: string, options: NotifyOptions = {}): void {
  if (!TOPIC) return;

  const headers: Record<string, string> = {
    Title: options.title ?? 'Buildy Alert',
    Priority: options.priority ?? 'default',
  };
  if (options.tags) headers.Tags = options.tags;
  if (TOKEN) headers.Authorization = `Bearer ${TOKEN}`;

  fetch(`${SERVER}/${TOPIC}`, { method: 'POST', body, headers }).catch(() => {});
}
