// Wires the server, the sound and the view together and holds the state of this page.
import * as api from './api.js';
import { FallbackBell } from './fallback-bell.js';
import { SongPlayer } from './player.js';
import { RingAudio } from './ring-audio.js';
import { ringKey, seenFor } from './ring-keys.js';
import { afternoonOf, parseTime } from './time.js';
import { createView } from './view.js';
import { PLAYER_TITLE, SAVE_FAILED, UNLOCK_FAILED, currentRing, errorText, missedText, removedText, ringAlert, snoozedText, viewModel } from './view-model.js';

const IDLE_STEP_MS = 1000;
const RING_STEP_MS = 250;
const SLEEP_GAP_MS = 10_000;
const VOLUME_SAVE_MS = 250;

const app = {
  server: null, // the last snapshot
  offset: 0, // server clock minus ours
  connection: 'connecting', // connecting | online | lost | off
  sound: 'checking', // checking | ready | blocked
  unlockFailed: false,
  videoFailed: false,
  internet: navigator.onLine,
  audioMode: null,
  audioReason: null,
  ended: new Map(), // ringId -> "stop" | "snooze" | "over", decided on this page
  isAudioPage: true,
  editor: null, // { mode: "add" | "edit", id, value, error }
  removed: null, // { id, time, enabled }
  saveFailed: false,
  volume: null, // slider value that is not saved yet
};
const now = () => Date.now() + app.offset;

const view = createView({ onAction: (name, id) => actions[name]?.(id), onVolume: changeVolume, onEditorInput: typeTime });
const bell = new FallbackBell();
const player = new SongPlayer({
  host: view.player,
  title: PLAYER_TITLE,
  onChange: () => {
    app.videoFailed = player.failed;
    update();
  },
});
const audio = new RingAudio({
  player,
  bell,
  isVisible: () => !document.hidden,
  onMode: () => {
    app.audioMode = audio.mode;
    app.audioReason = audio.reason;
    if (audio.mode !== 'starting') api.reportSound(audio.ring.id, audio.mode, audio.reason).catch(() => {});
    update();
  },
  onUserPause: () => actions.stop(),
  onBlocked: () => setSound(false),
});

// --- rendering and ring transitions ------------------------------------------

let shownRing = null;
let shownAt = 0;
let visibleAt = document.hidden ? null : 0;
let focusBefore = null;
let updating = false;

function update() {
  if (updating) return; // the sound and the player report back while we are drawing
  updating = true;
  try {
    draw();
  } finally {
    updating = false;
  }
}

function draw() {
  const ring = currentRing(app, now());
  const ringChanged = ring?.id !== shownRing?.id;
  if (ringChanged && ring && !shownRing) focusBefore = view.rememberFocus();

  syncAudio(ring);
  const model = viewModel(app, now());
  view.render(model);

  if (ringChanged) {
    const wasRinging = Boolean(shownRing);
    shownRing = ring;
    if (ring) {
      shownAt = performance.now();
      view.alert(ringAlert(ring));
      view.showRing();
    } else {
      view.alert('');
      if (wasRinging && !focusBefore.restore()) view.focusHeading();
    }
  }
  announceChanges(model);
}

function syncAudio(ring) {
  if (ring && app.isAudioPage && app.sound === 'ready') {
    if (audio.ring?.id !== ring.id) audio.begin(ring, volumeNow());
    app.audioMode = audio.mode;
    app.audioReason = audio.reason;
  } else if (audio.ring) {
    audio.stop();
    app.audioMode = null;
    app.audioReason = null;
  }
}

// Each change is spoken once. The first status after loading counts as a change too.
const spoken = { status: '', snooze: '', missed: '' };
function announceChanges(model) {
  const { server } = app;
  if (!server) return;
  const current = {
    status: model.body.state === 'ringing' ? spoken.status : [model.text.status, model.text.statusReason].join(' ').trim(),
    snooze: server.snooze ? snoozedText(server.snooze) : '',
    missed: server.missed.length ? missedText(server.missed) : '',
  };
  for (const [name, text] of Object.entries(current)) {
    if (text !== spoken[name] && text) view.announce(text);
    spoken[name] = text;
  }
}

// --- server -------------------------------------------------------------------

function receive(snapshot) {
  app.offset = snapshot.now - Date.now();
  const reconnected = app.connection !== 'online';
  app.connection = 'online';
  app.server = snapshot;
  app.isAudioPage = snapshot.audioClientId === api.clientId;
  if (app.editor?.mode === 'edit' && !alarms().some((a) => a.id === app.editor.id)) app.editor = null;
  // Ended here while the server was away: tell it again.
  const answer = snapshot.ring && reconnected && app.ended.get(snapshot.ring.id);
  if (answer) sendAnswer(snapshot.ring.id, answer);
  if (!audio.ring) {
    player.setVolume(volumeNow());
    player.load(snapshot.settings.videoId);
  }
  audio.setVolume(volumeNow());
  audio.poke();
  update();
}

function lose() {
  if (app.connection !== 'off') app.connection = app.server ? 'lost' : 'connecting';
  update();
}

const alarms = () => app.server?.settings.alarms ?? [];
const volumeNow = () => app.volume ?? app.server.settings.volume;

function sendAnswer(ringId, answer) {
  const request = answer === 'snooze' ? api.snoozeRing(ringId) : api.stopRing(ringId);
  request.then(receive, () => {});
}

/** Silence first, then the server. */
function answerRing(answer) {
  const ring = currentRing(app, now());
  if (!ring) return;
  app.ended.set(ring.id, answer);
  audio.stop();
  sendAnswer(ring.id, answer);
  update();
}

function setSaveFailed(failed) {
  app.saveFailed = failed;
  update();
  if (failed) view.announce(SAVE_FAILED);
}

async function saveAlarms(next) {
  app.saveFailed = false;
  try {
    receive(await api.saveSettings({ alarms: next }));
    return null;
  } catch (error) {
    return error.errors?.find((e) => e.field === 'alarms' && ['time', 'duplicate'].includes(e.code)) ?? { code: 'save' };
  }
}

// --- sound --------------------------------------------------------------------

function setSound(allowed) {
  app.sound = allowed ? 'ready' : 'blocked';
  if (allowed) app.unlockFailed = false;
  const ring = currentRing(app, now());
  if (!allowed && ring && app.isAudioPage) api.reportSound(ring.id, 'blocked').catch(() => {});
  update();
}

let checking = null;
async function checkSound() {
  if (audio.ring) return true;
  checking ??= bell.check().finally(() => (checking = null));
  const allowed = await checking;
  if (app.sound === 'checking' || allowed !== (app.sound === 'ready')) setSound(allowed);
  return allowed;
}

// --- actions ------------------------------------------------------------------

const actions = {
  async unlock() {
    app.unlockFailed = !(await checkSound());
    update();
    if (app.unlockFailed) view.announce(UNLOCK_FAILED);
    else view.rescueFocus(); // the button is gone now
  },
  stop: () => answerRing('stop'),
  snooze: () => answerRing('snooze'),
  'cancel-snooze': async () => {
    await run(api.cancelSnooze());
    view.focusHeading();
  },
  'dismiss-notice': async () => {
    await run(api.dismissNotice());
    view.focusHeading();
  },
  async test() {
    await checkSound();
    await run(api.testRing());
  },
  async quit() {
    audio.stop();
    try {
      await api.quit();
      app.connection = 'off'; // the reply still carries a snapshot; it must not bring the page back
    } catch {
      // the server is unreachable; the connection state says so
    }
    update();
  },

  add: () => openEditor({ mode: 'add', id: null, value: '' }),
  edit: (id) => openEditor({ mode: 'edit', id, value: alarms().find((a) => a.id === id).time }),
  'cancel-edit'() {
    const { mode, id } = app.editor;
    closeEditor(mode, id);
  },
  'use-afternoon'() {
    const time = afternoonOf(parseTime(app.editor.value));
    view.setEditorValue(time);
    typeTime(time);
    view.focusEditor();
  },
  async 'save-edit'() {
    const { editor } = app;
    const time = parseTime(editor.value);
    const others = alarms().filter((a) => a.id !== editor.id);
    let error = null;
    if (!time) error = { code: 'time' };
    else if (others.some((a) => a.time === time)) error = { code: 'duplicate', time };
    else {
      const old = alarms().find((a) => a.id === editor.id);
      error = await saveAlarms([...others, { id: editor.id, time, enabled: old?.enabled ?? true }]);
    }
    if (app.editor !== editor) return;
    if (error) {
      editor.error = error;
      update();
      view.focusEditor();
      view.announce(errorText(error)); // the focus was here already, so moving it says nothing
      return;
    }
    closeEditor('edit', alarms().find((a) => a.time === time)?.id);
    view.announce(`Запазено: ${time}`);
  },

  async toggle(id) {
    const changed = alarms().map((a) => (a.id === id ? { ...a, enabled: !a.enabled } : a));
    setSaveFailed(Boolean(await saveAlarms(changed)));
  },
  async remove(id) {
    const alarm = alarms().find((a) => a.id === id);
    const failed = await saveAlarms(alarms().filter((a) => a.id !== id));
    if (failed) return setSaveFailed(true);
    app.removed = alarm;
    update();
    view.focusAction('restore', id);
    view.announce(removedText(alarm.time));
  },
  async restore(id) {
    const alarm = app.removed;
    const error = alarms().some((a) => a.time === alarm.time) ? null : await saveAlarms([...alarms(), alarm]);
    if (error) return setSaveFailed(true);
    app.removed = null;
    update();
    view.focusAction('edit', id);
  },
  'forget-removed'() {
    app.removed = null;
    update();
    view.focusAction('add');
  },
};

async function run(request) {
  try {
    receive(await request);
  } catch {
    update(); // the connection state tells the rest
  }
}

function openEditor(editor) {
  app.editor = { ...editor, error: null };
  view.setEditorValue(editor.value);
  update();
  view.focusEditor();
}

function closeEditor(mode, id) {
  app.editor = null;
  update();
  if (mode === 'add') view.focusAction('add');
  else view.focusAction('edit', id);
}

function typeTime(value) {
  app.editor.value = value;
  app.editor.error = null;
  update();
}

let volumeTimer;
function changeVolume(value, done) {
  app.volume = value;
  audio.setVolume(value);
  clearTimeout(volumeTimer);
  volumeTimer = setTimeout(saveVolume, done ? 0 : VOLUME_SAVE_MS);
  update();
}

async function saveVolume() {
  const value = app.volume;
  if (value === null) return;
  app.saveFailed = false;
  try {
    const snapshot = await api.saveSettings({ volume: value });
    if (app.volume === value) app.volume = null;
    receive(snapshot);
  } catch {
    if (app.volume === value) app.volume = null;
    setSaveFailed(true);
  }
}

// --- keyboard -----------------------------------------------------------------

window.addEventListener('keydown', (event) => {
  const ring = currentRing(app, now());
  if (!ring) {
    if (event.key === 'Escape' && app.editor) actions['cancel-edit']();
    return;
  }
  const action = ringKey({
    key: event.key,
    repeat: event.repeat,
    modified: event.ctrlKey || event.altKey || event.metaKey,
    since: ring.id === shownRing?.id ? seenFor({ now: performance.now(), shownAt, visibleAt }) : 0,
    test: ring.kind === 'test',
    focusUsesKey: Boolean(document.activeElement?.matches('button, input[type="text"]')),
  });
  if (!action) return;
  event.preventDefault();
  event.stopPropagation();
  if (action !== 'ignore') actions[action]();
}, true);

// A click in the video moves the keyboard into YouTube, where Enter and Esc would not stop the bell.
window.addEventListener('blur', () => {
  setTimeout(() => {
    if (shownRing && document.activeElement?.tagName === 'IFRAME') view.focusStop();
  });
});

// --- clock --------------------------------------------------------------------

let lastStep = Date.now();
let preparedFor = null;
let checkedFor = null;

function step() {
  const slept = Math.abs(Date.now() - lastStep) > SLEEP_GAP_MS;
  lastStep = Date.now();
  if (slept) checkSound();
  prepare();
  update();
  const period = shownRing ? RING_STEP_MS : IDLE_STEP_MS;
  setTimeout(step, period - (now() % period) + 5);
}

/** A fresh player a minute ahead, and a sound check just before the bell. */
function prepare() {
  const at = Math.min(app.server?.next?.at ?? Infinity, app.server?.snooze?.at ?? Infinity);
  const left = at - now();
  if (audio.ring || left <= 0) return;
  if (left <= 60_000 && left > 20_000 && preparedFor !== at) {
    preparedFor = at;
    player.refresh();
  }
  if (left <= 20_000 && checkedFor !== at) {
    checkedFor = at;
    checkSound();
  }
}

function setInternet() {
  app.internet = navigator.onLine;
  if (app.internet && !audio.ring && player.failed) player.refresh();
  update();
}
document.addEventListener('visibilitychange', () => {
  visibleAt = document.hidden ? null : performance.now();
  api.reportVisibility(); // the server brings a hidden window up when the bell rings
});
window.addEventListener('online', setInternet);
window.addEventListener('offline', setInternet);

// Any click or key press lets the browser play sound, not only "Пусни звука".
// Runs after the action itself, so that Stop never starts the sound first.
for (const type of ['click', 'keyup']) {
  window.addEventListener(type, () => {
    if (app.sound === 'blocked') checkSound();
  });
}

api.connect({
  onSnapshot: receive,
  onLost: lose,
  onQuit: () => {
    app.connection = 'off';
    update();
  },
  // The launcher opened a fresh window. If the browser refuses to close this one, it stays silent.
  onSupersede: () => window.close(),
});
checkSound();
step();
