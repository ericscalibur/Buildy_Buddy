/**
 * ntfy push alerts.
 *
 * The topic is a bearer secret: ntfy topics are unauthenticated, so anyone who
 * knows the name can both read our alerts and post fake ones. It therefore lives
 * in the environment (BUILDY_NTFY_TOPIC), never in this repo.
 *
 * If the variable is unset, alerts are silently skipped so the bot still runs.
 */

export interface NotifyOptions {
  title?: string;
  priority?: 'min' | 'low' | 'default' | 'high' | 'urgent';
  tags?: string;
}

export function ntfyConfigured(): boolean {
  return Boolean(process.env.BUILDY_NTFY_TOPIC);
}

export function notify(body: string, opts: NotifyOptions = {}): void {
  const topic = process.env.BUILDY_NTFY_TOPIC;
  if (!topic) return;

  const server = (process.env.BUILDY_NTFY_SERVER ?? 'https://ntfy.sh').replace(/\/+$/, '');
  const headers: Record<string, string> = {
    Title: opts.title ?? 'Buildy Alert',
    Priority: opts.priority ?? 'default',
  };
  if (opts.tags) headers.Tags = opts.tags;

  fetch(`${server}/${encodeURIComponent(topic)}`, {
    method: 'POST',
    body,
    headers,
  }).catch(() => {});
}
