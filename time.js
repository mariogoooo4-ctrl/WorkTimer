// Time parsing shared by the page and the server. Pure.

const pad = (n) => String(n).padStart(2, '0');

/** "16:15", "16.15", "1615", "9:35" -> "HH:MM", or null when it is not a time. */
export function parseTime(text) {
  const match = /^(\d{1,2})\s*[:.,\s]\s*(\d{2})$|^(\d{1,2})(\d{2})$/.exec(String(text ?? '').trim());
  if (!match) return null;
  const hours = Number(match[1] ?? match[3]);
  const minutes = Number(match[2] ?? match[4]);
  if (hours > 23 || minutes > 59) return null;
  return `${pad(hours)}:${pad(minutes)}`;
}

/** For 01:00-06:59 returns the same time in the afternoon, otherwise null. */
export function afternoonOf(time) {
  const hours = Number(time.slice(0, 2));
  return hours >= 1 && hours <= 6 ? `${hours + 12}${time.slice(2)}` : null;
}

/** Epoch ms -> local "HH:MM". */
export function clockTime(ms) {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Epoch ms -> local "YYYY-MM-DD". */
export function dateKey(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
