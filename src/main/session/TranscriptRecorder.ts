import { randomUUID } from 'crypto';

export type TranscriptItem = {
  id: string; sequence: number; timestamp: number;
} & ({ type: 'text' | 'thinking'; start: number; end: number; durationMs?: number }
  | { type: 'tool'; callId: string; name: string }
  /** A context checkpoint: older history was folded into a summary here. */
  | { type: 'compaction'; before: number; after: number });
export interface TranscriptEvents {
  version: 1; turnId: string; revision: number;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  valid: boolean; invalidReason?: string; items: TranscriptItem[];
}

/** Ordered semantic events. Content is referenced by UTF-16 ranges into the
 * existing message fields, not duplicated per token. Adjacent deltas coalesce,
 * but no event ever crosses a text/thinking/tool boundary. */
export class TranscriptRecorder {
  readonly turnId = randomUUID();
  private text = '';
  private thinking = '';
  private revision = 0;
  private readonly items: TranscriptItem[] = [];
  private readonly toolIds = new Set<string>();
  private status: TranscriptEvents['status'] = 'running';
  private invalidReason?: string;
  constructor(private readonly clock: () => number = Date.now, private readonly maxItems = 8192) {}
  private add(item: Omit<Extract<TranscriptItem, { type: 'tool' }>, 'id' | 'sequence' | 'timestamp'> | { type: 'text' | 'thinking'; start: number; end: number } | { type: 'compaction'; before: number; after: number }): void {
    if (this.items.length >= this.maxItems) { this.invalidReason = 'event_limit'; return; }
    this.items.push({ ...item, sequence: this.items.length + 1, id: `${this.turnId}:${this.items.length + 1}`, timestamp: this.clock() } as TranscriptItem);
  }
  private closeThinking(): void {
    const last = this.items.at(-1);
    if (last?.type === 'thinking' && last.durationMs === undefined) last.durationMs = Math.max(0, this.clock() - last.timestamp);
  }
  recordText(fullText: string): void {
    if (this.status !== 'running') return;
    const value = String(fullText || '');
    if (value === this.text) return;
    this.revision++;
    this.closeThinking();
    if (this.text.startsWith(value)) {
      // Provider retries roll the cumulative text back to a known prefix.
      // Remove only the abandoned suffix; tool and reasoning events stay put.
      for (let i = this.items.length - 1; i >= 0; i--) {
        const item = this.items[i];
        if (item.type !== 'text' || item.end <= value.length) continue;
        if (item.start >= value.length) this.items.splice(i, 1);
        else item.end = value.length;
      }
      for (const [i, item] of this.items.entries()) {
        item.sequence = i + 1;
        item.id = `${this.turnId}:${item.sequence}`;
      }
      this.text = value;
      return;
    }
    if (!value.startsWith(this.text)) this.invalidReason = 'text_replaced';
    const previous = this.text.length; this.text = value;
    const last = this.items.at(-1);
    if (last?.type === 'text') last.end = value.length;
    else if (value.length > previous) this.add({ type: 'text', start: previous, end: value.length });
  }
  recordThinking(delta: string): void {
    if (this.status !== 'running' || !delta) return;
    this.revision++;
    const start = this.thinking.length; this.thinking += delta;
    const last = this.items.at(-1);
    if (last?.type === 'thinking') last.end = this.thinking.length;
    else this.add({ type: 'thinking', start, end: this.thinking.length });
  }
  recordTool(callId: string, name: string): void {
    if (this.status !== 'running' || this.toolIds.has(callId)) return;
    this.closeThinking(); this.revision++; this.toolIds.add(callId);
    this.add({ type: 'tool', callId, name });
  }
  /** Marks the exact point where a checkpoint replaced older history. */
  recordCompaction(before: number, after: number): void {    if (this.status !== 'running') return;
    const from = Math.max(0, Math.floor(Number(before) || 0));
    const to = Math.max(0, Math.floor(Number(after) || 0));
    this.closeThinking(); this.revision++;
    this.add({ type: 'compaction', before: from, after: to });
  }
  /**
   * Adopt the events of an interrupted turn so continuing it keeps one
   * transcript instead of starting a second one. `carried` must be the text the
   * restored ranges were measured against, or later deltas would look replaced.
   */
  restore(events: TranscriptEvents | undefined, carried: { text?: string; thinking?: string } = {}): void {
    if (!events || events.version !== 1 || !Array.isArray(events.items)) return;
    this.text = String(carried.text || '');
    this.thinking = String(carried.thinking || '');
    for (const item of events.items) {
      if (this.items.length >= this.maxItems) { this.invalidReason = 'event_limit'; break; }
      this.items.push({ ...item, sequence: this.items.length + 1, id: `${this.turnId}:${this.items.length + 1}` } as TranscriptItem);
      if (item.type === 'tool') this.toolIds.add(item.callId);
    }
    if (!events.valid) this.invalidReason = events.invalidReason || 'restored_invalid';
  }
  finish(status: Exclude<TranscriptEvents['status'], 'running'>): void {
    if (this.status !== 'running') return;
    this.closeThinking(); this.revision++; this.status = status;
  }
  snapshot(): TranscriptEvents {
    return { version: 1, turnId: this.turnId, revision: this.revision, status: this.status, valid: !this.invalidReason,
      ...(this.invalidReason ? { invalidReason: this.invalidReason } : {}), items: this.items.map(item => ({ ...item })) };
  }
}
