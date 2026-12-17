// The schedule and the ring lifecycle. Pure: no I/O, no Date.now(). Times are epoch ms.
import { dateKey } from './time.js';

export const OPEN_AHEAD_MS = 20_000; // open a window this long before a bell
export const OTHER_BROWSER_MS = 20_000; // no page yet: try the other browser
export const CONNECT_LIMIT_MS = 60_000; // no page at all: give up, the bell was missed
const LATE_MS = 5_000;
const KEEP_HANDLED_DAYS = 8;

export function emptyState(nowMs) {
  return { handled: {}, ring: null, snooze: null, missed: [], since: nowMs, openedKey: null };
}

/**
 * State for a server that has just started. Bells that passed while it was off are neither
 * rung nor missed; only a ring that is still running, or a snooze still ahead, survives.
 */
export function resumeState(saved, nowMs) {
  const ring = saved?.ring?.endsAt > nowMs ? { ...saved.ring, attachedAt: null, waitingSince: nowMs, resumed: true } : null;
  const snooze = saved?.snooze?.at > nowMs ? saved.snooze : null;
  return {
    ...emptyState(nowMs),
    handled: saved?.handled && typeof saved.handled === 'object' ? { ...saved.handled } : {},
    missed: Array.isArray(saved?.missed) ? [...saved.missed] : [],
    ring,
    snooze,
  };
}

export const slotKey = (date, time) => `${date}T${time}`;

/** A time skipped by DST resolves one gap later; a repeated one to its first occurrence. */
export function slotInstant(date, time) {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  return new Date(y, m - 1, d, hh, mm).getTime();
}

function shiftedDate(nowMs, days) {
  const d = new Date(nowMs);
  return dateKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, 12).getTime());
}

function slotsOn(settings, date) {
  return settings.alarms
    .filter((a) => a.enabled)
    .map((a) => ({ key: slotKey(date, a.time), alarmId: a.id, time: a.time, at: slotInstant(date, a.time), effectiveFrom: a.effectiveFrom }));
}

// An effectiveFrom in the future means the PC clock was moved back; it must not mute the bell.
const inEffect = (slot, nowMs) => slot.effectiveFrom > nowMs || slot.at > slot.effectiveFrom;
const publicSlot = ({ key, alarmId, time, at }) => ({ key, alarmId, time, at });

export function findDue(settings, state, nowMs) {
  const since = Math.min(state.since ?? 0, nowMs);
  const due = [shiftedDate(nowMs, -1), shiftedDate(nowMs, 0)]
    .flatMap((date) => slotsOn(settings, date))
    .filter((s) => s.at <= nowMs && s.at >= since && !state.handled[s.key] && inEffect(s, nowMs))
    .sort((a, b) => a.at - b.at)
    .map(publicSlot);
  const newest = due.at(-1);
  const ring = newest && nowMs - newest.at <= settings.graceMinutes * 60_000 ? newest : null;
  return { ring, missed: due.filter((s) => s !== ring) };
}

export function nextSlot(settings, state, nowMs) {
  for (let day = 0; day <= 8; day += 1) {
    const [first] = slotsOn(settings, shiftedDate(nowMs, day))
      .filter((s) => s.at > nowMs && !state.handled[s.key] && inEffect(s, nowMs))
      .sort((a, b) => a.at - b.at);
    if (first) return publicSlot(first);
  }
  return null;
}

/** The bell time before `at`: where the wait for the next bell began. */
export function previousInstant(settings, at) {
  const instants = [-2, -1, 0]
    .flatMap((day) => slotsOn(settings, shiftedDate(at, day)))
    .map((s) => s.at)
    .filter((t) => t < at);
  return instants.length ? Math.max(...instants) : null;
}

/** One step of the clock. effects: {type: "openWindow"|"ringStarted"|"ringEnded"|"missed", ...} */
export function tick(settings, oldState, nowMs) {
  let state = { ...oldState, since: Math.min(oldState.since, nowMs), handled: pruneHandled(oldState.handled, nowMs) };
  const effects = [];
  const snoozeMs = settings.snoozeMinutes * 60_000;

  // A clock moved back must not stretch a ring or a snooze.
  if (state.ring && state.ring.endsAt - nowMs > state.ring.seconds * 1000) {
    state.ring = { ...state.ring, startedAt: nowMs, waitingSince: nowMs, endsAt: nowMs + state.ring.seconds * 1000 };
  }
  if (state.snooze && state.snooze.at - nowMs > snoozeMs) {
    state.snooze = { ...state.snooze, from: nowMs, at: nowMs + snoozeMs };
  }

  if (state.ring) {
    const { ring } = state;
    const neverHeard = !ring.attachedAt && nowMs - ring.waitingSince >= CONNECT_LIMIT_MS;
    if (neverHeard || (ring.attachedAt && nowMs >= ring.endsAt)) {
      state = { ...state, ring: null };
      effects.push({ type: 'ringEnded', ring, reason: neverHeard ? 'no-page' : 'timeout' });
      if (ring.kind !== 'test') state = markMissed(state, ring.slotKey, effects);
    }
  }
  if (state.snooze && nowMs - state.snooze.at > settings.graceMinutes * 60_000) {
    const { slotKey: key } = state.snooze;
    state = markMissed({ ...state, snooze: null }, key, effects);
  }

  const { ring: due, missed } = findDue(settings, state, nowMs);
  for (const slot of missed) {
    // Two times can share one instant on the night the clock goes forward; that is one bell.
    if (due && slot.at === due.at) state = { ...state, handled: { ...state.handled, [slot.key]: 'rung' } };
    else state = markMissed(state, slot.key, effects);
  }
  if (due) {
    state = startRing(state, { kind: 'alarm', slotKey: due.key, late: nowMs - due.at > LATE_MS }, settings, nowMs);
    effects.push({ type: 'ringStarted', ring: state.ring });
  } else if (state.snooze && nowMs >= state.snooze.at) {
    const { slotKey: key, at } = state.snooze;
    state = startRing(state, { kind: 'snooze', slotKey: key, late: nowMs - at > LATE_MS }, settings, nowMs);
    effects.push({ type: 'ringStarted', ring: state.ring });
  }

  const next = nextSlot(settings, state, nowMs);
  const ahead = [next && { key: next.key, at: next.at }, state.snooze && { key: `snooze-${state.snooze.at}`, at: state.snooze.at }]
    .filter(Boolean)
    .sort((a, b) => a.at - b.at)[0];
  if (ahead && ahead.at - nowMs <= OPEN_AHEAD_MS && state.openedKey !== ahead.key) {
    state = { ...state, openedKey: ahead.key };
    effects.push({ type: 'openWindow', key: ahead.key });
  }
  return { state, effects };
}

function pruneHandled(handled, nowMs) {
  const oldest = shiftedDate(nowMs, -KEEP_HANDLED_DAYS);
  return Object.fromEntries(Object.entries(handled).filter(([key]) => key.slice(0, 10) >= oldest));
}

function markMissed(state, key, effects) {
  effects.push({ type: 'missed', slotKey: key });
  return {
    ...state,
    handled: { ...state.handled, [key]: 'missed' },
    missed: [...state.missed.filter((k) => k !== key), key].sort(),
  };
}

/** kind: "alarm" | "snooze" | "test". Replaces a current ring; a real bell also drops a pending snooze. */
export function startRing(state, { kind, slotKey: key = null, late = false, source = 'video', seconds }, settings, nowMs) {
  const length = seconds ?? settings.ringSeconds;
  const ring = {
    id: `${kind}-${key ?? 'now'}-${nowMs}`,
    kind,
    slotKey: key,
    time: key ? key.slice(11) : null,
    late,
    source,
    seconds: length,
    startedAt: nowMs,
    endsAt: nowMs + length * 1000,
    waitingSince: nowMs,
    attachedAt: null,
  };
  if (kind === 'test') return { ...state, ring };
  return { ...state, ring, snooze: null, handled: { ...state.handled, [key]: 'rung' } };
}

/** The first page is here: the ring gets its full length from now (a resumed one keeps its end). */
export function attachRing(state, nowMs) {
  const { ring } = state;
  if (!ring || ring.attachedAt) return state;
  const endsAt = ring.resumed ? ring.endsAt : nowMs + ring.seconds * 1000;
  return { ...state, ring: { ...ring, attachedAt: nowMs, endsAt } };
}

export function stopRing(state, ringId) {
  return state.ring && state.ring.id === ringId ? { ...state, ring: null } : state;
}

export function snoozeRing(state, ringId, settings, nowMs) {
  if (!state.ring || state.ring.id !== ringId) return state;
  const { kind, slotKey: key, time } = state.ring;
  if (kind === 'test') return { ...state, ring: null };
  return { ...state, ring: null, snooze: { slotKey: key, time, from: nowMs, at: nowMs + settings.snoozeMinutes * 60_000 } };
}

export const cancelSnooze = (state) => (state.snooze ? { ...state, snooze: null } : state);
export const dismissMissed = (state) => (state.missed.length ? { ...state, missed: [] } : state);
export const missedToday = (state, nowMs) =>
  state.missed.filter((key) => key.startsWith(dateKey(nowMs))).map((key) => key.slice(11));
