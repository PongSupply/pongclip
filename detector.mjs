// Short, bright transients against the local noise floor are candidate contacts.
export class ImpactEnvelope {
  constructor(rate) {
    this.rate = rate;
    this.bin = Math.round(rate * 0.01);
    this.levels = [];
    this.low = this.high = this.last = this.power = this.count = 0;
    this.highCoef = Math.exp(-2 * Math.PI * 1100 / rate);
    this.lowCoef = 1 - Math.exp(-2 * Math.PI * 5800 / rate);
  }
  push(pcm, start = 0) {
    let position = Math.round(start * this.rate);
    for (const x of pcm) {
      this.high = this.highCoef * (this.high + x - this.last);
      this.last = x;
      this.low += this.lowCoef * (this.high - this.low);
      this.power += this.low * this.low;
      this.count++;
      if (++position % this.bin === 0) {
        this.levels[Math.floor(position / this.bin) - 1] = 10 * Math.log10(this.power / this.count + 1e-12);
        this.power = this.count = 0;
      }
    }
  }
}
export function detect(levels, duration, mode = 'balanced', {before = 3, after = 3} = {}) {
  const threshold = {sensitive: 6.5, balanced: 9, strict: 12}[mode] ?? 9;
  const hits = [];
  const quieterContacts = [];
  for (let i = 2; i < levels.length - 2; i++) {
    const level = levels[i] ?? -120;
    if (level < -64 || level < (levels[i-1] ?? -120) || level <= (levels[i+1] ?? -120)) continue;
    const neighbors = levels.slice(Math.max(0, i-18), i-2).filter(Number.isFinite).sort((a,b) => a-b);
    if (neighbors.length < 2) continue;
    const prominence = level - neighbors[Math.floor(neighbors.length * .5)];
    // A quieter contact may extend a confirmed exchange without starting one.
    if (prominence >= threshold - 2.5) quieterContacts.push(i);
    if (prominence < threshold) continue;
    const last = hits.at(-1);
    if (last && i-last.i < 13) {
      if (prominence > last.prominence) Object.assign(last, {i, prominence});
    } else hits.push({i, prominence});
  }
  const groups = [];
  for (const {i} of hits) {
    const t=i/100;
    const group=groups.at(-1);
    if (group && t-group.at(-1) <= 1.15) group.push(t);
    else groups.push([t]);
  }
  const cuts=[];
  let contactIndex = 0;
  for (const group of groups) {
    if (group.length < (mode === 'strict' ? 4 : 3)) continue;
    const first = group[0], last = group.at(-1);
    while (contactIndex < quieterContacts.length && quieterContacts[contactIndex] / 100 < first - 1.25) contactIndex++;
    let onset = first, finish = last;
    for (let j = contactIndex; j < quieterContacts.length; j++) {
      const t = quieterContacts[j] / 100;
      if (t > last + 1.5) break;
      onset = Math.min(onset, t);
      finish = Math.max(finish, t);
    }
    const start = onset - before < 0.65 ? 0 : onset - before;
    const end = duration - finish - after < 0.65 ? duration : finish + after;
    if (end <= start) continue;
    const prev=cuts.at(-1);
    if (prev && start <= prev.end+2) prev.end=Math.max(prev.end,end);
    else cuts.push({start,end});
  }
  return cuts;
}
