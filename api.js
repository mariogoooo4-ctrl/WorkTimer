// The website has no server. This module replaces public/api.js there and does the server's work in
// the page itself: same functions, same snapshots, same schedule. Data stays in this browser.
import * as scheduler from './scheduler.js';
import { applySettings, defaultSettings, readSettings } from './settings.js';

const SETTINGS = 'bell-timer.settings';
const STATE = 'bell-timer.state';

export const clientId = 'this-page';

let settings;
let state;
let settingsReset = false;
let main = false; // only one tab rings
let ringSound = null;
let lastSent = '';
let lastSecond = 0;
let onSnapshot = () => {};

// --- storage ------------------------------------------------------------------

function read(key) {
  try {
    return { data: JSON.parse(localStorage.getItem(key)), corrupt: false };
  } catch {
    return { data: null, corrupt: true };
  }
}

function load() {
  const now = Date.now();
  const saved = read(SETTINGS);
  const usable = saved.data && readSettings(saved.data, now);
  settings = usable || defaultSettings(now);
  settingsReset = !usable && (saved.corrupt || saved.data !== null);
  state = scheduler.resumeState(read(STATE).data, now);
}

function setState(next) {
  if (next.ring?.id !== state.ring?.id) ringSound = null;
  state = next;
  const { handled, ring, snooze, missed } = state;
  try {
    localStorage.setItem(STATE, JSON.stringify({ handled, ring, snooze, missed }));
  } catch {
    // the bell still rings
  }
}

// --- snapshots ----------------------------------------------------------------

function snapshot() {
  const now = Date.now();
  const next = scheduler.nextSlot(settings, state, now);
  return {
    now,
    settings,
    next: next && { ...next, from: scheduler.previousInstant(settings, next.at) },
    ring: state.ring && { ...state.ring, sound: ringSound },
    snooze: state.snooze,
    missed: scheduler.missedToday(state, now),
    settingsReset,
    audioClientId: main ? clientId : null,
  };
}

function send() {
  const current = snapshot();
  const text = JSON.stringify({ ...current, now: 0 });
  // While ringing every step is sent: it also drives the sound when the tab is in the background.
  if (text === lastSent && !state.ring) return;
  lastSent = text;
  onSnapshot(current);
}

function step() {
  if (!main) return;
  const second = Math.floor(Date.now() / 1000);
  if (second !== lastSecond) {
    lastSecond = second;
    const result = scheduler.tick(settings, state, Date.now());
    setState(scheduler.attachRing(result.state, Date.now()));
  }
  send();
}

// --- commands, as in src/server.mjs ---------------------------------------------

async function change(next) {
  setState(next);
  return snapshot();
}

export async function saveSettings(changes) {
  const result = applySettings(settings, changes, Date.now());
  if (result.errors.length) throw Object.assign(new Error('invalid'), { errors: result.errors });
  localStorage.setItem(SETTINGS, JSON.stringify(result.settings));
  settings = result.settings;
  return snapshot();
}
export const stopRing = (ringId) => change(scheduler.stopRing(state, ringId));
export const snoozeRing = (ringId) => change(scheduler.snoozeRing(state, ringId, settings, Date.now()));
export const cancelSnooze = () => change(scheduler.cancelSnooze(state));
export function dismissNotice() {
  settingsReset = false;
  return change(scheduler.dismissMissed(state));
}
export async function testRing() {
  if (state.ring && state.ring.kind !== 'test') throw new Error('ringing');
  const ring = scheduler.startRing(state, { kind: 'test', source: 'video', seconds: 20 }, settings, Date.now());
  return change(scheduler.attachRing(ring, Date.now()));
}
export async function reportSound(ringId, status, reason) {
  if (state.ring?.id === ringId) ringSound = { status, reason: reason ?? null };
}
export function reportVisibility() {} // a website cannot bring its own window up
export async function quit() {} // closing the tab is how a website is switched off

// --- start ----------------------------------------------------------------------

export function connect(handlers) {
  onSnapshot = handlers.onSnapshot;
  load();

  const become = (isMain) => {
    if (isMain) load(); // another tab may have changed things while this one waited
    main = isMain;
    lastSent = '';
    if (isMain) step();
    else send();
  };
  const hold = () => {
    become(true);
    return new Promise(() => {}); // until the tab closes
  };
  if (navigator.locks) {
    navigator.locks.request('bell-timer', { ifAvailable: true }, (lock) => {
      if (lock) return hold();
      become(false);
      navigator.locks.request('bell-timer', hold); // takes over when the other tab closes
      return undefined;
    });
  } else {
    become(true);
  }

  // A worker's timer keeps its pace in a background tab; the page's own is slowed to once a minute.
  new Worker(new URL('./ticker.js', import.meta.url)).onmessage = step;
}
