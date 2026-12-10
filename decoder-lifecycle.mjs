// Mobile browsers may reclaim media decoders when the page loses visibility.
export class DecoderLifecycle {
  constructor(notify = () => {}) {
    this.visible = true;
    this.generation = 0;
    this.listeners = new Set();
    this.waiters = [];
    this.notify = notify;
  }
  setVisible(visible) {
    if (visible === this.visible) return;
    this.visible = visible;
    if (!visible) {
      this.generation++;
      this.notify('Paused while PongClip is in the background. Return to continue.');
      for (const listener of this.listeners) listener();
    } else {
      this.notify('Resuming processing…');
      for (const resolve of this.waiters.splice(0)) resolve();
    }
  }
  async ready() {
    while (!this.visible) await new Promise(resolve => this.waiters.push(resolve));
  }
  async *samples(open, start, end) {
    let last = -Infinity, failures = 0;
    while (true) {
      await this.ready();
      const generation = this.generation;
      const iterator = open(Math.max(start, last), end)[Symbol.asyncIterator]();
      const close = () => { void iterator.return?.().catch(() => {}); };
      this.listeners.add(close);
      try {
        while (true) {
          const result = await iterator.next();
          if (!this.visible || generation !== this.generation) {
            result.value?.close();
            break;
          }
          if (result.done) return;
          const sample = result.value;
          // Seeking to a timestamp can return its preceding frame.
          if (sample.timestamp <= last) { sample.close(); continue; }
          last = sample.timestamp;
          failures = 0;
          yield sample;
        }
      } catch (error) {
        if (this.visible && generation === this.generation && ++failures > 2) throw error;
        this.notify(this.visible ? 'Restoring the video decoder…' : 'Paused while PongClip is in the background. Return to continue.');
      } finally {
        this.listeners.delete(close);
        await iterator.return?.().catch(() => {});
      }
    }
  }
}
