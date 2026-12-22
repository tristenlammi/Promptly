/** A tiny event emitter: name to a set of handlers. A throwing handler does not stop the rest. */
export class Emitter {
  private handlers = new Map<string, Set<(data: unknown) => void>>();

  on(name: string, handler: (data: unknown) => void): () => void {
    let set = this.handlers.get(name);
    if (!set) {
      set = new Set();
      this.handlers.set(name, set);
    }
    set.add(handler);
    return () => {
      set.delete(handler);
    };
  }

  emit(name: string, data: unknown): void {
    const set = this.handlers.get(name);
    if (!set) return;
    for (const h of [...set]) {
      try {
        h(data);
      } catch (e) {
        console.error(`Handler for ${name} failed`, e);
      }
    }
  }
}
