// The official YouTube embed. Created once; it is rebuilt only while idle, never during a ring.

const API_URL = 'https://www.youtube.com/iframe_api';
const READY_LIMIT_MS = 15_000;
const MAX_AGE_MS = 6 * 3_600_000;
const SILENCE_CHECKS_MS = [150, 500, 1_500, 4_000]; // after a stop, look again that nothing plays

export const PlayerState = { ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 };

let apiPromise = null;
function loadApi() {
  apiPromise ??= new Promise((resolve, reject) => {
    if (window.YT?.Player) return resolve(window.YT);
    const script = document.createElement('script');
    script.src = API_URL;
    script.onerror = () => {
      script.remove();
      apiPromise = null;
      reject(new Error('YouTube API did not load'));
    };
    window.onYouTubeIframeAPIReady = () => resolve(window.YT);
    document.head.append(script);
  });
  return apiPromise;
}

export class SongPlayer {
  ready = false;
  failed = false;
  #host;
  #title;
  #onChange;
  #player = null;
  #videoId = null;
  #volume = 0;
  #wanted = false;
  #builtAt = 0;
  #build = 0;

  constructor({ host, title, onChange }) {
    this.#host = host;
    this.#title = title;
    this.#onChange = onChange;
  }

  load(videoId) {
    if (videoId === this.#videoId) return;
    this.#videoId = videoId;
    this.#create();
  }

  /** Call while idle: replaces a player that failed, never got ready, or is hours old. */
  refresh() {
    if (this.#videoId && (this.failed || !this.ready || performance.now() - this.#builtAt > MAX_AGE_MS)) this.#create();
  }

  play(volume) {
    this.#wanted = true;
    this.setVolume(volume);
    this.#player.unMute();
    if (this.state() !== PlayerState.CUED) this.#player.seekTo(0, true);
    this.#player.playVideo();
  }

  replay() {
    this.#player.seekTo(0, true);
    this.#player.playVideo();
  }

  /** Silent at once, then back to the start. Also cancels a video that is still loading. */
  halt() {
    this.#wanted = false;
    if (!this.ready) return;
    this.#silence();
    if (!this.failed) this.#player.cueVideoById(this.#videoId);
    const build = this.#build;
    SILENCE_CHECKS_MS.forEach((delay, i) =>
      setTimeout(() => {
        if (this.#wanted || build !== this.#build || this.state() !== PlayerState.PLAYING) return;
        if (i < SILENCE_CHECKS_MS.length - 1) this.#silence();
        else this.#create(); // it does not obey: a new player is silent for certain
      }, delay),
    );
  }

  #silence() {
    this.#player.mute();
    this.#player.pauseVideo();
  }

  setVolume(volume) {
    this.#volume = volume;
    if (this.ready) this.#player.setVolume(volume);
  }

  state = () => (this.ready ? this.#player.getPlayerState() : null);
  time = () => (this.ready ? this.#player.getCurrentTime() || 0 : 0);
  duration = () => (this.ready ? this.#player.getDuration() || 0 : 0);

  async #create() {
    const build = (this.#build += 1);
    const current = () => build === this.#build;
    this.ready = false;
    this.failed = false;
    this.#builtAt = performance.now();
    this.#player?.destroy();
    this.#player = null;
    this.#onChange();
    setTimeout(() => {
      if (current() && !this.ready) this.#fail();
    }, READY_LIMIT_MS);

    let YT;
    try {
      YT = await loadApi();
    } catch {
      if (current()) this.#fail();
      return;
    }
    if (!current()) return;

    const target = document.createElement('div');
    this.#host.replaceChildren(target);
    this.#player = new YT.Player(target, {
      width: '100%',
      height: '100%',
      videoId: this.#videoId,
      playerVars: { autoplay: 0, controls: 1, disablekb: 1, playsinline: 1, rel: 0, origin: location.origin },
      events: {
        onReady: () => {
          if (!current()) return;
          this.ready = true;
          this.failed = false;
          this.#name();
          this.#player.setVolume(this.#volume);
          this.#onChange();
        },
        onError: () => {
          if (current()) this.#fail();
        },
        onStateChange: ({ data }) => {
          if (!current()) return;
          this.#name();
          // The cue of the previous stop can land after a new ring began, and would cancel its start.
          if (data === PlayerState.CUED && this.#wanted) this.#player.playVideo();
          // Outside a ring the player is hidden, so nobody could stop it there: a start that was already on
          // its way when we stopped, or the Play key of the keyboard or headphones, must stay silent.
          if (data === PlayerState.PLAYING && !this.#wanted) this.#silence();
        },
      },
    });
    this.#name();
  }

  #name() {
    const frame = this.#player?.getIframe?.();
    if (frame && frame.title !== this.#title) frame.title = this.#title;
  }

  #fail() {
    this.failed = true;
    this.#onChange();
  }
}
