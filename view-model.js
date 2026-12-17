// Turns the app state into what the page shows: texts, visibility, body attributes. Pure, no DOM.
import { afternoonOf, clockTime, dateKey, parseTime } from './time.js';

const REASONS = {
  offline: 'Няма интернет, затова песента няма да тръгне.',
  video: 'Песента не тръгна в YouTube.',
};
const VOLUME_ZERO = 'Звукът е на 0. Няма да чуеш звънеца.';
const ERRORS = {
  time: () => 'Напиши час от 00:00 до 23:59, например 16:15.',
  duplicate: (time) => `Вече имаш звънец в ${time}.`,
  save: () => 'Промяната не се запази. Опитай пак.',
};
export const errorText = ({ code, time }) => ERRORS[code](time);
export const SAVE_FAILED = ERRORS.save();
export const UNLOCK_FAILED = 'Звукът не тръгна. Натисни пак или презареди прозореца.';
export const PLAYER_TITLE = 'Песента за звънеца в YouTube';
export const ringAlert = (ring) => (ring.kind === 'test' ? 'Проба. Така ще звучи звънецът.' : `Звъни звънецът за ${ring.time}.`);
export const snoozedText = (snooze) => `Отложен до ${clockTime(snooze.at)}`;
export const removedText = (time) => `Махна звънеца в ${time}.`;
export const missedText = (times) =>
  times.length === 1 ? `Пропусна звънеца в ${times[0]}.` : `Пропусна звънците в ${times.slice(0, -1).join(', ')} и ${times.at(-1)}.`;

/** [[18, "мин"]]: hours and minutes; seconds only in the last minute. */
export function countdownParts(ms) {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  if (seconds < 60) return [[seconds, 'сек']];
  const minutes = Math.ceil(seconds / 60);
  return [[Math.floor(minutes / 60), 'ч'], [minutes % 60, 'мин']].filter(([value]) => value > 0);
}

const fraction = (from, to, now) => (from && to > from ? Math.min(1, Math.max(0, (now - from) / (to - from))) : 0);

/** The ring to show: the server's, unless it was already ended here or has run out. */
export function currentRing(app, now) {
  const ring = app.server?.ring;
  if (!ring || app.ended.has(ring.id)) return null;
  const spare = app.connection === 'online' ? 3000 : 0;
  return now < ring.endsAt + spare ? ring : null;
}

function soundState(app, volume) {
  if (app.sound !== 'ready') return app.sound; // checking | blocked
  if (volume === 0) return 'muted';
  return app.videoFailed || !app.internet ? 'fallback' : 'ready';
}

/**
 * app: { server, connection, sound, unlockFailed, videoFailed, internet, audioMode, audioReason,
 *        ended, isAudioPage, editor, removed, saveFailed, volume }
 */
export function viewModel(app, now) {
  const { server, connection } = app;
  const online = connection === 'online';
  const ring = currentRing(app, now);
  const test = ring?.kind === 'test';
  const volume = app.volume ?? server?.settings.volume ?? 0;
  const sound = soundState(app, volume);
  const second = Boolean(server) && online && !app.isAudioPage;
  const alarms = server?.settings.alarms ?? [];
  const next = server?.next ?? null;
  // A bell at or before the snooze will replace it, so then the bell is what comes next.
  const snooze = server?.snooze && !(next && next.at <= server.snooze.at) ? server.snooze : null;

  let state = 'none';
  if (ring) state = 'ringing';
  else if (snooze) state = 'snoozed';
  else if (next) state = next.key.startsWith(dateKey(now)) ? 'idle' : 'tomorrow';
  const coming = snooze ?? next;
  const left = coming ? coming.at - now : null;
  const parts = left === null ? [] : countdownParts(left);
  const leftText = parts.map((part) => part.join(' ')).join(' ');

  const progress = snooze ? fraction(snooze.from, snooze.at, now) : fraction(next?.from, next?.at, now);
  const ringSound = !ring ? null : second ? 'elsewhere' : app.sound === 'blocked' ? 'blocked' : (app.audioMode ?? 'starting');

  const text = {
    noBells: alarms.length ? 'Няма включени звънци. Включи някой от списъка.' : 'Още нямаш звънци.',
    missed: server?.missed.length ? missedText(server.missed) : '',
    autoStop: ring ? `Спира сам след ${minutesAndSeconds(ring.endsAt - now)}` : '',
    stopLabel: test ? 'Спри пробата' : 'Спри',
    ringMessage: '',
    volume: `${volume}%`,
    volumeWarning: volume === 0 ? VOLUME_ZERO : '',
    saveFailed: SAVE_FAILED,
    unlockFailed: UNLOCK_FAILED,
    status: '',
    statusReason: '',
    screenLabel: '', // everything a drawn (canvas) screen shows, for its aria-label
  };
  if (ring) text.screenLabel = test ? ringAlert(ring) : `Звъни ${ring.time}`;
  else if (state === 'snoozed') text.screenLabel = `${snoozedText(snooze)}, след ${leftText}`;
  else if (next) text.screenLabel = `Следващ звънец ${state === 'tomorrow' ? 'утре в ' : ''}${next.time}, след ${leftText}`;
  else text.screenLabel = text.noBells;
  if (ringSound === 'blocked') text.ringMessage = 'Звъни, но без звук. Натисни „Пусни звука“.';
  else if (ring && volume === 0) text.ringMessage = VOLUME_ZERO;
  else if (ringSound === 'fallback') text.ringMessage = ['Звучи резервният звук.', REASONS[app.audioReason]].filter(Boolean).join(' ');

  if (connection === 'off') text.status = 'Звънецът е изключен. Няма да звъни, докато не го пуснеш пак.';
  else if (connection === 'lost') text.status = 'Звънецът не работи. Пусни го пак от „Start Bell Timer“.';
  else if (connection === 'connecting') text.status = 'Проверявам звука…';
  else if (second) text.status = 'Вече е отворен. Този прозорец няма да звъни.';
  else if (sound === 'checking') text.status = 'Проверявам звука…';
  else if (sound === 'blocked') text.status = 'Звукът още не е пуснат';
  else if (sound === 'muted') text.status = VOLUME_ZERO;
  else if (state === 'none') text.status = ''; // nothing will ring, so promise nothing
  else if (sound === 'fallback') {
    text.status = 'Ще звъни с резервния звук';
    text.statusReason = app.internet ? REASONS.video : REASONS.offline;
  } else text.status = 'Готов да звъни';

  const show = {
    soundPanel: online && !second && !ring && sound === 'blocked',
    unlockFailed: app.unlockFailed,
    notice: online && Boolean(text.missed || server.settingsReset),
    missed: Boolean(text.missed),
    settingsReset: Boolean(server?.settingsReset),
    doneToday: state === 'tomorrow',
    snoozed: online && state === 'snoozed',
    noBells: online && state === 'none',
    ringing: Boolean(ring),
    ringMessage: Boolean(text.ringMessage),
    ringBlocked: ringSound === 'blocked',
    canSnooze: Boolean(ring) && !test,
    controls: online,
    canAdd: app.editor?.mode !== 'add',
    canTest: !ring && !second,
    saveFailed: app.saveFailed,
    statusReason: Boolean(text.statusReason),
    volumeZero: volume === 0,
  };

  return {
    title: title({ connection, sound, second, ring, test, state, next, snooze, leftText }),
    body: {
      state,
      connection,
      sound,
      ringKind: ring?.kind ?? '',
      ringSound: ringSound ?? '',
      offline: String(!app.internet),
      window: second ? 'second' : 'main',
      lastMinute: String(left !== null && left < 60_000 && !ring),
      empty: String(alarms.length === 0 && !app.removed), // a removed bell can still be put back
    },
    /** Raw values for a drawn screen; see the bell:render event in view.js. */
    screen: { state, parts, time: ring?.time ?? (snooze ? clockTime(snooze.at) : (next?.time ?? null)), progress },
    vars: {
      '--volume': volume / 100,
    },
    text,
    show,
    volume,
    bells: bells(alarms, app, next),
    editor: editorModel(app.editor),
  };
}

function minutesAndSeconds(ms) {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function title({ connection, sound, second, ring, test, state, next, snooze, leftText }) {
  const head = () => {
    if (ring) return test ? 'Проба' : `ЗВЪНИ ${ring.time}`;
    if (connection === 'off') return 'Изключен';
    if (connection === 'lost') return 'Не работи';
    if (connection === 'connecting') return '';
    if (second) return 'Вече е отворен';
    if (sound === 'blocked' || sound === 'muted') return 'Без звук';
    if (state === 'snoozed') return snoozedText(snooze);
    if (state === 'idle') return `${next.time} след ${leftText}`;
    if (state === 'tomorrow') return `Утре ${next.time}`;
    return 'Няма звънци';
  };
  return [head(), 'Звънец'].filter(Boolean).join(' · ');
}

function bells(alarms, app, next) {
  const rows = alarms.map((alarm) => ({
    id: alarm.id,
    time: alarm.time,
    enabled: alarm.enabled,
    next: next?.alarmId === alarm.id,
    editing: app.editor?.mode === 'edit' && app.editor.id === alarm.id,
  }));
  if (app.removed) rows.push({ id: app.removed.id, time: app.removed.time, removed: true, text: removedText(app.removed.time) });
  return rows.sort((a, b) => a.time.localeCompare(b.time));
}

function editorModel(editor) {
  if (!editor) return null;
  const time = parseTime(editor.value);
  const later = time && afternoonOf(time);
  return {
    mode: editor.mode,
    invalid: Boolean(editor.error),
    text: {
      hint: later ? `Това е ${time} сутринта.` : '',
      afternoon: later ? `Смени на ${later}` : '',
      error: editor.error ? errorText(editor.error) : '',
    },
    show: { hint: Boolean(later), error: Boolean(editor.error) },
  };
}
