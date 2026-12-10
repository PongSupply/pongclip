// The same merged source intervals drive preview and export. Keep one decoder
// and seek it at cuts so users can watch without rendering a second video.
export function createReelPlayer(video, toggle, source, message, onStart) {
  let cuts = [], scanning = false, active = false, waiting = false, finished = false;
  let lastEnd = 0;

  function render() {
    toggle.hidden = !cuts.length && !active;
    source.hidden = !active;
    toggle.textContent = waiting ? 'Pause preview' : finished ? 'Replay clipped video'
      : active && !video.paused ? 'Pause clipped video'
      : active ? 'Resume clipped video' : 'Play clipped video';
    message.textContent = waiting ? 'Waiting for the next rally…' : finished ? 'End of clipped video.' : '';
  }

  function leave() {
    if (active) video.pause();
    active = waiting = finished = false;
    render();
  }

  function play() {
    video.play().catch(error => {
      if (!active || error.name === 'AbortError') return;
      render();
      message.textContent = 'Playback paused. Tap resume to continue.';
    });
  }

  function advance() {
    if (!active || video.paused || video.seeking || waiting || finished) return;
    const time = video.currentTime;
    const next = cuts.find(range => range.end > time);
    if (next) {
      if (time < next.start) video.currentTime = next.start;
    } else {
      lastEnd = cuts.at(-1)?.end ?? time;
      video.pause();
      waiting = scanning;
      finished = !waiting;
      if (cuts.length && Math.abs(time - lastEnd) > .001) video.currentTime = lastEnd;
      render();
    }
  }

  function update(ranges, isScanning) {
    cuts = ranges;
    scanning = isScanning;
    if (waiting) {
      const next = cuts.find(range => range.end > lastEnd);
      if (next) {
        waiting = false;
        video.currentTime = Math.max(lastEnd, next.start);
        play();
      } else if (!scanning) {
        waiting = false;
        finished = true;
      }
    }
    if (!cuts.length && !scanning) leave();
    advance();
    render();
  }

  toggle.onclick = () => {
    if (waiting || (active && !video.paused)) {
      waiting = false;
      video.pause();
    } else if (cuts.length) {
      onStart();
      if (!active || finished) video.currentTime = cuts[0].start;
      active = true;
      finished = false;
      play();
    }
    render();
  };
  source.onclick = leave;
  video.addEventListener('play', () => {
    if (active && finished && cuts.length) video.currentTime = cuts[0].start;
    finished = waiting = false;
    advance();
    render();
  });
  video.addEventListener('pause', render);
  video.addEventListener('ended', () => {
    if (!active) return;
    lastEnd = cuts.at(-1)?.end ?? video.currentTime;
    waiting = scanning;
    finished = !waiting;
    render();
  });
  video.addEventListener('timeupdate', advance);
  video.addEventListener('seeked', advance);
  return {update, leave, advance};
}
