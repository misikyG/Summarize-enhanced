export class EventBus {
  constructor() {
    this.events = new Map();
  }

  on(event, callback) {
    if (typeof callback !== 'function') {
      return () => {};
    }

    if (!this.events.has(event)) {
      this.events.set(event, new Set());
    }

    const listeners = this.events.get(event);
    listeners.add(callback);

    return () => this.off(event, callback);
  }

  emit(event, data) {
    const listeners = this.events.get(event);
    if (!listeners || listeners.size === 0) {
      return;
    }

    for (const callback of [...listeners]) {
      try {
        callback(data);
      } catch (error) {
        console.error('[EventBus] Listener execution failed:', error);
      }
    }
  }

  off(event, callback) {
    const listeners = this.events.get(event);
    if (!listeners) {
      return;
    }

    if (typeof callback !== 'function') {
      this.events.delete(event);
      return;
    }

    listeners.delete(callback);

    if (listeners.size === 0) {
      this.events.delete(event);
    }
  }

  clear() {
    this.events.clear();
  }
}
