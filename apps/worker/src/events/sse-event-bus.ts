import type { PipelineEvent } from '@mergegate/core';

export interface SseFrame {
  seq: number;
  event: PipelineEvent;
}

export function isPipelineRestingEvent(event: PipelineEvent): boolean {
  return (
    event.type === 'run.awaiting_approval' ||
    event.type === 'run.completed' ||
    event.type === 'run.failed'
  );
}

/**
 * Per-run replayable ring buffer and live subscriber hub for Server-Sent Events.
 * Allows late-joining consoles to replay prior stage transitions before receiving live frames.
 */
export class SseEventBus {
  private readonly maxFramesPerRun: number;
  private readonly history = new Map<string, SseFrame[]>();
  private readonly sequences = new Map<string, number>();
  private readonly listeners = new Map<string, Set<(frame: SseFrame) => void>>();

  constructor(maxFramesPerRun = 128) {
    this.maxFramesPerRun = maxFramesPerRun;
  }

  public publish(event: PipelineEvent): SseFrame {
    const nextSeq = (this.sequences.get(event.runId) ?? 0) + 1;
    this.sequences.set(event.runId, nextSeq);

    const frame: SseFrame = { seq: nextSeq, event };
    const buffer = this.history.get(event.runId) ?? [];
    buffer.push(frame);
    if (buffer.length > this.maxFramesPerRun) {
      buffer.shift();
    }
    this.history.set(event.runId, buffer);

    const subscribers = this.listeners.get(event.runId);
    if (subscribers) {
      for (const listener of subscribers) {
        listener(frame);
      }
    }

    return frame;
  }

  public getHistory(runId: string): SseFrame[] {
    return [...(this.history.get(runId) ?? [])];
  }

  public subscribe(runId: string, listener: (frame: SseFrame) => void): () => void {
    let subscribers = this.listeners.get(runId);
    if (!subscribers) {
      subscribers = new Set();
      this.listeners.set(runId, subscribers);
    }
    subscribers.add(listener);

    return () => {
      const current = this.listeners.get(runId);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) {
        this.listeners.delete(runId);
      }
    };
  }
}
