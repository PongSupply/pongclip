// Mobile browsers may reclaim media decoders when the page loses visibility.
export class DecoderLifecycle {
  constructor(notify = () => {}) {
    this.visible = true;
    this.waiters = [];
    this.notify = notify;
  }
  setVisible(visible) {
    this.visible = visible;
    if (visible) for (const resolve of this.waiters.splice(0)) resolve();
  }
  async ready() {
    while (!this.visible) await new Promise(resolve => this.waiters.push(resolve));
  }
  async *samples(open, start, end) {
    let last = -Infinity, failures = 0;
    while (true) {
      const iterator = open(Math.max(start, last), end)[Symbol.asyncIterator]();
      try {
        while (true) {
          const result = await iterator.next();
          if (result.done) return;
          const sample = result.value;
          // Seeking to a timestamp can return its preceding frame.
          if (sample.timestamp <= last) { sample.close(); continue; }
          last = sample.timestamp;
          failures = 0;
          yield sample;
        }
      } catch (error) {
        if (this.visible && ++failures > 2) throw error;
        this.notify(this.visible ? 'Restoring the video decoder…' :
          'The browser suspended the video decoder. Return to PongClip to resume.');
      } finally {
        await iterator.return?.().catch(() => {});
      }
      await this.ready();
    }
  }
}
