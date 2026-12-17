// Plays one ring: the song, or the fallback bell when the song does not start. Never both.
import { PlayerState } from './player.js';

const CONFIRM_LIMIT_MS = 6_000;
const HIDDEN_LIMIT_MS = 5_000;
const SILENCE_LIMIT_MS = 9_500;
const AD_LIMIT_MS = 35_000;
const STALL_LIMIT_MS = 5_000;
const AFTER_AD_MS = 3_000;
const REPLAY_RETRY_MS = 2_000;
const PAUSE_SETTLE_MS = 300; // YouTube reports a short pause around a seek or the end of the song
const FADE_MS = 8_000;
const FADE_FROM = 0.1;
const STEP_MS = 100;

/**
 * When to give up on the song. YouTube does not start it in a hidden page, so the time to start
 * counts from the moment the window is up. visibleAt: null while the page has been hidden since the start.
 */
export const startDeadline = ({ beganAt, visibleAt }) =>
  visibleAt === null ? beganAt + HIDDEN_LIMIT_MS : Math.min(visibleAt + CONFIRM_LIMIT_MS, beganAt + SILENCE_LIMIT_MS);

export class RingAudio {
  ring = null;
  mode = null; // "starting" | "video" | "fallback"
  reason = null; // "offline" | "video", why the fallback plays
  #player;
  #bell;
  #isVisible;
  #onMode;
  #onUserPause;
  #onBlocked;
  #timer = null;
  #volume = 0;
  #sent = null;
  #beganAt = 0;
  #visibleAt = 0;
  #fadeFrom = null; // when the sound became audible; null before that
  #fading = true;
  #started = false;
  #firstTime = null;
  #lastTime = null;
  #lastAdvance = 0;
  #lastPlaying = null;
  #pausedSince = null;
  #replayedAt = -Infinity;

  constructor({ player, bell, isVisible, onMode, onUserPause, onBlocked }) {
    this.#player = player;
    this.#bell = bell;
    this.#isVisible = isVisible;
    this.#onMode = onMode;
    this.#onUserPause = onUserPause;
    this.#onBlocked = onBlocked;
  }

  begin(ring, volume) {
    const goesOn = this.ring && this.ring.source === ring.source;
    if (this.ring && !goesOn) this.stop();
    this.ring = ring;
    if (goesOn) return this.#onMode(); // a bell replacing a bell: the sound continues

    const now = performance.now();
    this.#volume = volume;
    this.#sent = null;
    this.#beganAt = now;
    this.#visibleAt = this.#isVisible() ? now : null;
    this.#lastAdvance = now;
    this.#fadeFrom = null;
    this.#fading = true;
    this.#started = false;
    this.#firstTime = null;
    this.#lastTime = null;
    this.#lastPlaying = null;
    this.#pausedSince = null;
    this.#replayedAt = -Infinity;
    this.mode = 'starting';
    this.reason = null;
    this.#timer = setInterval(() => this.#step(), STEP_MS);
    this.#onMode();
    if (ring.source === 'fallback') this.#fallBack(null);
    else this.#step();
  }

  stop() {
    if (!this.ring) return;
    clearInterval(this.#timer);
    if (this.mode !== 'fallback') this.#player.halt();
    this.#bell.stop();
    this.ring = null;
    this.mode = null;
    this.reason = null;
  }

  /** The user moved the slider: takes effect at once and ends the fade. */
  setVolume(volume) {
    if (!this.ring || volume === this.#volume) return;
    this.#volume = volume;
    this.#fading = false;
    this.#applyVolume();
  }

  #level() {
    if (!this.#fading) return this.#volume;
    const progress = this.#fadeFrom === null ? 0 : Math.min(1, (performance.now() - this.#fadeFrom) / FADE_MS);
    return this.#volume * (FADE_FROM + (1 - FADE_FROM) * progress);
  }

  #applyVolume() {
    const level = this.mode === 'fallback' ? this.#level() : Math.round(this.#level());
    if (level === this.#sent) return;
    this.#sent = level;
    if (this.mode === 'fallback') this.#bell.setLevel(level / 100);
    else this.#player.setVolume(level);
  }

  /** Called with every snapshot as well: the browser slows the timer of a hidden page down. */
  poke() {
    if (this.ring) this.#step();
  }

  #step() {
    if (this.mode !== 'fallback') this.#watchSong();
    if (this.ring) this.#applyVolume();
  }

  #watchSong() {
    const now = performance.now();
    const cameUp = this.#visibleAt === null && this.#isVisible();
    if (cameUp) this.#visibleAt = now;
    const tooLate = now >= startDeadline({ beganAt: this.#beganAt, visibleAt: this.#visibleAt });
    if (!navigator.onLine && this.mode === 'starting') return this.#fallBack('offline');
    if (this.#player.failed) return this.#fallBack(navigator.onLine ? 'video' : 'offline');
    if (!this.#player.ready) {
      if (tooLate) this.#fallBack('video');
      return;
    }
    const stuck = cameUp && this.#lastPlaying === null; // asked for while hidden: ask again
    if (!this.#started || stuck) {
      this.#started = true;
      this.#sent = Math.round(this.#level());
      this.#player.play(this.#sent);
    }

    const state = this.#player.state();
    const time = this.#player.time();
    const playing = state === PlayerState.PLAYING;
    if (playing) {
      this.#lastPlaying = now;
      this.#fadeFrom ??= now;
      if (this.#firstTime === null || time < this.#firstTime) this.#firstTime = time;
    }
    if (time !== this.#lastTime) {
      this.#lastTime = time;
      this.#lastAdvance = now;
    }

    if (this.#pausedByUser(state, time, now)) return this.#onUserPause();
    // The song is over before the ring: start it again, once, and give it time to begin.
    if (state === PlayerState.ENDED && now - this.#replayedAt > REPLAY_RETRY_MS) {
      this.#replayedAt = now;
      this.#player.replay();
      return;
    }

    if (this.mode === 'starting') {
      if (playing && time - this.#firstTime >= 0.5) {
        this.mode = 'video';
        this.#onMode();
        return;
      }
      // PLAYING while the song stands still is probably an ad. It is audible, so wait for it.
      const ad = this.#lastPlaying !== null && now - this.#lastPlaying < AFTER_AD_MS;
      if (ad ? now - this.#beganAt >= AD_LIMIT_MS : tooLate) this.#fallBack(navigator.onLine ? 'video' : 'offline');
    } else if (now - this.#lastAdvance >= (playing ? AD_LIMIT_MS : STALL_LIMIT_MS)) {
      this.#fallBack(navigator.onLine ? 'video' : 'offline');
    }
  }

  /** Our own pauses happen only after the ring is over, so any lasting one here is the user's. */
  #pausedByUser(state, time, now) {
    const nearEnd = this.#player.duration() > 0 && this.#player.duration() - time < 1;
    if (state !== PlayerState.PAUSED || this.#lastPlaying === null || nearEnd) {
      this.#pausedSince = null;
      return false;
    }
    this.#pausedSince ??= now;
    return now - this.#pausedSince >= PAUSE_SETTLE_MS;
  }

  async #fallBack(reason) {
    const { ring } = this;
    if (this.#started) this.#player.halt();
    this.mode = 'fallback';
    this.reason = reason;
    this.#fadeFrom = performance.now();
    this.#sent = null;
    const allowed = this.#bell.start(this.#level() / 100);
    this.#onMode();
    if (!(await allowed) && this.ring === ring) this.#onBlocked();
  }
}
