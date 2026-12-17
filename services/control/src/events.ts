import type { EventEnvelope } from "@taki/contracts";

export interface EventSocketLike {
  readyState: number;
  send(data: string): void;
}

/**
 * Trung tâm phát sự kiện thời gian thực với số thứ tự đơn điệu `seq` (Mục 09).
 */
export class EventHub {
  private seq = 0;
  private readonly sockets = new Set<EventSocketLike>();
  private readonly history: EventEnvelope[] = [];

  public subscribe(socket: EventSocketLike): () => void {
    this.sockets.add(socket);
    return () => {
      this.sockets.delete(socket);
    };
  }

  public emit(event: {
    type: string;
    deviceId?: string;
    generation?: number;
    requestId?: string;
    payload?: Record<string, unknown>;
  }): EventEnvelope {
    this.seq += 1;
    const envelope: EventEnvelope = {
      type: event.type,
      ...(event.deviceId ? { deviceId: event.deviceId } : {}),
      ...(event.generation !== undefined ? { generation: event.generation } : {}),
      seq: this.seq,
      timestamp: new Date().toISOString(),
      ...(event.requestId ? { requestId: event.requestId } : {}),
      ...(event.payload ? { payload: event.payload } : {}),
    };

    this.history.push(envelope);
    if (this.history.length > 500) this.history.shift();

    const serialized = JSON.stringify(envelope);
    for (const sock of this.sockets) {
      if (sock.readyState === 1) {
        try {
          sock.send(serialized);
        } catch {
          this.sockets.delete(sock);
        }
      }
    }
    return envelope;
  }

  public getLatestSeq(): number {
    return this.seq;
  }

  public listRecent(sinceSeq = 0): EventEnvelope[] {
    return this.history.filter((e) => e.seq > sinceSeq);
  }
}
