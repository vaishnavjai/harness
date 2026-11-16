/**
 * In-process events the server publishes to every open merged engine event
 * stream (`mergedEventBody`), alongside the engine's own events.
 */
export type ServerEvent = { type: string; properties: Record<string, unknown> };

const subscribers = new Set<(event: ServerEvent) => void>();

export function publishServerEvent(event: ServerEvent): void {
  for (const subscriber of [...subscribers]) subscriber(event);
}

export function onServerEvent(subscriber: (event: ServerEvent) => void): () => void {
  subscribers.add(subscriber);
  return () => {
    subscribers.delete(subscriber);
  };
}

export function serverEventSubscriberCount(): number {
  return subscribers.size;
}
