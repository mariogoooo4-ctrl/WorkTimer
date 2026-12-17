// Defaults and validation. Pure: no I/O, no clock.
import { parseTime } from './time.js';

export const MAX_ALARMS = 24;
const DEFAULT_TIMES = ['09:35', '10:20', '11:50', '14:45', '16:15'];
const LIMITS = {
  volume: [0, 100],
  ringSeconds: [5, 600],
  snoozeMinutes: [1, 30],
  graceMinutes: [0, 30],
};

export function defaultSettings(nowMs) {
  return {
    version: 1,
    alarms: DEFAULT_TIMES.map((time, i) => ({ id: `a${i + 1}`, time, enabled: true, effectiveFrom: nowMs })),
    videoId: 'LOFct9QWlh8',
    volume: 80,
    ringSeconds: 120,
    snoozeMinutes: 5,
    graceMinutes: 2,
  };
}

/** A bare id or any watch / youtu.be / shorts / embed URL -> 11-character id, or null. */
export function parseVideoId(input) {
  const text = String(input ?? '').trim();
  const isId = (id) => /^[\w-]{11}$/.test(id ?? '');
  if (isId(text)) return text;
  let url;
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^(www|m|music)\./, '');
  const parts = url.pathname.split('/').filter(Boolean);
  let id = null;
  if (host === 'youtu.be') id = parts[0];
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    if (parts[0] === 'watch') id = url.searchParams.get('v');
    else if (['shorts', 'embed', 'live'].includes(parts[0])) id = parts[1];
  }
  return isId(id) ? id : null;
}

/**
 * Applies a partial change ({alarms?, videoId?, volume?, ...}) on top of the old settings.
 * Returns { settings, errors }; with errors, settings is the unchanged old object.
 * effectiveFrom moves to now for alarms that are new, re-timed or re-enabled, so a time
 * that has already passed does not ring retroactively.
 */
export function applySettings(oldSettings, input, nowMs) {
  const errors = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { settings: oldSettings, errors: [{ field: 'settings', code: 'invalid' }] };
  }
  const next = { ...oldSettings };

  for (const [field, [min, max]] of Object.entries(LIMITS)) {
    if (input[field] === undefined) continue;
    if (Number.isInteger(input[field]) && input[field] >= min && input[field] <= max) next[field] = input[field];
    else errors.push({ field, code: 'range', min, max });
  }

  if (input.videoId !== undefined) {
    const id = parseVideoId(input.videoId);
    if (id) next.videoId = id;
    else errors.push({ field: 'videoId', code: 'invalid' });
  }

  if (input.alarms !== undefined) {
    if (!Array.isArray(input.alarms)) errors.push({ field: 'alarms', code: 'invalid' });
    else if (input.alarms.length > MAX_ALARMS) errors.push({ field: 'alarms', code: 'too-many', max: MAX_ALARMS });
    else next.alarms = applyAlarms(oldSettings.alarms, input.alarms, nowMs, errors);
  }

  return errors.length ? { settings: oldSettings, errors } : { settings: next, errors };
}

function applyAlarms(oldAlarms, inputs, nowMs, errors) {
  const previous = new Map(oldAlarms.map((a) => [a.id, a]));
  const times = new Set();
  const ids = new Set();
  const result = [];
  inputs.forEach((raw, index) => {
    const time = parseTime(raw?.time);
    if (!time) return void errors.push({ field: 'alarms', index, code: 'time' });
    if (times.has(time)) return void errors.push({ field: 'alarms', index, code: 'duplicate', time });
    times.add(time);
    const id = typeof raw.id === 'string' && /^\w{1,40}$/.test(raw.id) && !ids.has(raw.id) ? raw.id : null;
    if (id) ids.add(id);
    const enabled = raw.enabled !== false;
    const old = previous.get(id);
    const unchanged = old && old.time === time && old.enabled === enabled;
    result.push({ id, time, enabled, effectiveFrom: unchanged ? old.effectiveFrom : nowMs });
  });
  let counter = 1;
  for (const alarm of result) {
    if (alarm.id) continue;
    while (ids.has(`a${counter}`) || previous.has(`a${counter}`)) counter += 1;
    alarm.id = `a${counter}`;
    ids.add(alarm.id);
  }
  return result.sort((a, b) => a.time.localeCompare(b.time));
}

/** Checks a parsed settings file. Returns usable settings, or null when the file cannot be trusted. */
export function readSettings(data, nowMs) {
  if (!data || typeof data !== 'object' || !Array.isArray(data.alarms)) return null;
  const { settings, errors } = applySettings({ ...defaultSettings(nowMs), alarms: [] }, data, nowMs);
  if (errors.length) return null;
  const saved = new Map(data.alarms.map((a) => [parseTime(a.time), a.effectiveFrom]));
  for (const alarm of settings.alarms) {
    const from = saved.get(alarm.time);
    alarm.effectiveFrom = Number.isFinite(from) ? from : 0;
  }
  return settings;
}
