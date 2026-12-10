import type { Response } from 'express';

export type RealtimeEventName =
  | 'connected'
  | 'ping'
  | 'notification:new'
  | 'share:created'
  | 'share:updated'
  | 'share:revoked'
  | 'document:uploaded'
  | 'document:deleted'
  | 'task:updated'
  | 'subscription:updated';

interface SseClient {
  id: string;
  userId: string;
  res: Response;
  heartbeat: NodeJS.Timeout;
}

class RealtimeHub {
  private readonly clients = new Map<string, Set<SseClient>>();

  public subscribe(userId: string, clientId: string, res: Response): () => void {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const heartbeat = setInterval(() => {
      try {
        res.write(`event: ping\ndata: ${JSON.stringify({ ts: Date.now() })}\n\n`);
      } catch {
        // Ignore write errors; close handler will clean up.
      }
    }, 25000);

    const client: SseClient = { id: clientId, userId, res, heartbeat };
    let userSet = this.clients.get(userId);
    if (!userSet) {
      userSet = new Set();
      this.clients.set(userId, userSet);
    }
    userSet.add(client);

    this.sendToClient(client, 'connected', { userId, ts: Date.now() });

    return () => {
      clearInterval(heartbeat);
      const set = this.clients.get(userId);
      if (set) {
        set.delete(client);
        if (set.size === 0) {
          this.clients.delete(userId);
        }
      }
    };
  }

  public emitToUser(userId: string, event: RealtimeEventName, payload: unknown): void {
    const set = this.clients.get(userId);
    if (!set) return;
    for (const client of set) {
      this.sendToClient(client, event, payload);
    }
  }

  private sendToClient(client: SseClient, event: RealtimeEventName, payload: unknown): void {
    try {
      client.res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
    } catch {
      // Connection dropped; cleanup happens on close.
    }
  }
}

export const realtimeHub = new RealtimeHub();
