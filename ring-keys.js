// What a key press does while the bell rings. Pure, so it can be tested without a page.

const KEY_GUARD_MS = 1000;

/**
 * How long the user has been able to see the ring, in ms. The window may come up after the ring
 * began, over the one the user is typing in. visibleAt: null while the page is hidden.
 */
export const seenFor = ({ now, shownAt, visibleAt }) => (visibleAt === null ? 0 : now - Math.max(shownAt, visibleAt));

/**
 * Returns "stop", "snooze", "ignore" (swallow the key) or null (leave it to the browser).
 * since: ms since the user can see this ring, see seenFor(). focusUsesKey: the focused control needs Enter and Space itself.
 */
export function ringKey({ key, repeat = false, modified = false, since, test = false, focusUsesKey = false }) {
  if (modified || /^F\d+$/.test(key)) return null;
  const isAnswer = ['Enter', ' ', 'Escape'].includes(key);
  // Typing when the bell starts, or a key held down, must not dismiss it.
  if (since < KEY_GUARD_MS || (repeat && isAnswer)) return 'ignore';
  if (key === 'Escape') return test ? 'stop' : 'snooze';
  return isAnswer && !focusUsesKey ? 'stop' : null;
}
