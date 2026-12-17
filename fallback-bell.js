// The backup bell: a two-tone chime made with WebAudio. Needs no file and no network.
// Its AudioContext doubles as the proof that the browser lets this page make sound.

const RESUME_LIMIT_MS = 1000;
const LOOP_SECONDS = 2.6;
const TONES = [
  { at: 0, hz: 784 },
  { at: 0.65, hz: 587.33 },
];
const PARTIALS = [
  { ratio: 1, gain: 0.6, decay: 2.2 },
  { ratio: 2, gain: 0.22, decay: 3.6 },
  { ratio: 3.01, gain: 0.1, decay: 6 },
];

function chime(context) {
  const { sampleRate } = context;
  const buffer = context.createBuffer(1, Math.floor(sampleRate * LOOP_SECONDS), sampleRate);
  const samples = buffer.getChannelData(0);
  for (let i = 0; i < samples.length; i += 1) {
    const seconds = i / sampleRate;
    let value = 0;
    for (const tone of TONES) {
      const t = seconds - tone.at;
      if (t < 0) continue;
      const attack = Math.min(1, t / 0.006);
      for (const p of PARTIALS) value += attack * p.gain * Math.exp(-p.decay * t) * Math.sin(2 * Math.PI * tone.hz * p.ratio * t);
    }
    const tail = Math.min(1, (LOOP_SECONDS - seconds) / 0.05); // no click where the loop closes
    samples[i] = 0.7 * value * tail;
  }
  return buffer;
}

export class FallbackBell {
  #context = null;
  #gain = null;
  #source = null;
  #buffer = null;

  get playing() {
    return this.#source !== null;
  }

  /** Resolves true when the browser allows audible playback right now. */
  async check() {
    const allowed = await this.#resume();
    this.#rest();
    return allowed;
  }

  /** level 0..1. Resolves false when the browser refuses to play. */
  async start(level) {
    if (this.#source) return true;
    if (!this.#ensure()) return false;
    this.#buffer ??= chime(this.#context);
    const source = this.#context.createBufferSource();
    source.buffer = this.#buffer;
    source.loop = true; // looped by the audio thread, so a throttled page cannot interrupt it
    source.connect(this.#gain);
    this.#gain.gain.cancelScheduledValues(0);
    this.#gain.gain.value = level;
    source.start();
    this.#source = source;
    const allowed = await this.#resume();
    if (!allowed && this.#source === source) this.stop();
    return allowed;
  }

  setLevel(level) {
    if (this.#source) this.#gain.gain.setTargetAtTime(level, this.#context.currentTime, 0.03);
  }

  stop() {
    if (!this.#source) return;
    const now = this.#context.currentTime;
    this.#gain.gain.cancelScheduledValues(0);
    this.#gain.gain.setTargetAtTime(0, now, 0.01);
    this.#source.stop(now + 0.08);
    this.#source = null;
    setTimeout(() => this.#rest(), 300);
  }

  // An idle but running context keeps an audio stream open, which can keep the PC awake.
  #rest() {
    if (!this.#source && this.#context?.state === 'running') this.#context.suspend();
  }

  #ensure() {
    if (this.#context) return true;
    try {
      this.#context = new AudioContext();
      this.#gain = this.#context.createGain();
      this.#gain.connect(this.#context.destination);
      return true;
    } catch {
      this.#context = null;
      return false;
    }
  }

  async #resume() {
    if (!this.#ensure()) return false;
    // resume() stays pending, without an error, while the browser blocks sound.
    const limit = new Promise((resolve) => setTimeout(resolve, RESUME_LIMIT_MS));
    await Promise.race([this.#context.resume().catch(() => {}), limit]);
    return this.#context.state === 'running';
  }
}
