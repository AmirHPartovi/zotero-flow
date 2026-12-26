/**
 * Minimal typed event emitter (docs/ARCHITECTURE.md §2 — src/core/events.ts).
 *
 * No dependencies, no DOM — used by the pure core modules, so the same
 * code runs inside a live Zotero and inside the test suite alike.
 */
type Handler<T> = (payload: T) => void;

export class EventEmitter<Events extends object> {
  private readonly handlers = new Map<keyof Events, Set<Handler<never>>>();

  /** Subscribe to an event; returns `this` for chaining. */
  on<K extends keyof Events>(event: K, handler: Handler<Events[K]>): this {
    let listeners = this.handlers.get(event);
    if (!listeners) {
      listeners = new Set();
      this.handlers.set(event, listeners);
    }
    listeners.add(handler as Handler<never>);
    return this;
  }

  /** Unsubscribe; silently ignores handlers that are not attached. */
  off<K extends keyof Events>(event: K, handler: Handler<Events[K]>): this {
    this.handlers.get(event)?.delete(handler as Handler<never>);
    return this;
  }

  /**
   * Dispatch an event. Returns true when at least one handler ran.
   * The listener set is copied first, so handlers may subscribe or
   * unsubscribe while the event is being dispatched.
   */
  protected emitEvent<K extends keyof Events>(
    event: K,
    payload: Events[K],
  ): boolean {
    const listeners = this.handlers.get(event);
    if (!listeners || listeners.size === 0) {
      return false;
    }
    for (const handler of [...listeners]) {
      (handler as Handler<Events[K]>)(payload);
    }
    return true;
  }

  /** Drop every subscription (used on dispose). */
  removeAllListeners(): void {
    this.handlers.clear();
  }
}
