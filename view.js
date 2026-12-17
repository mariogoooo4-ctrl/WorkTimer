// Puts a view model on the page. Knows the data-* hooks of index.html and nothing about the app.

const ANNOUNCED_MS = 5000;

const find = (name) => document.querySelector(`[data-el="${name}"]`);

/** Writes only what changed, so selections, focus and screen readers are left alone. */
function setText(element, value) {
  if (element.textContent !== value) element.textContent = value;
}
function setAttribute(element, name, value) {
  if (element.getAttribute(name) !== value) element.setAttribute(name, value);
}

// Writing the same value again still makes the browser restyle and repaint, every second, all day.
function setHidden(element, value) {
  if (element.hidden !== value) element.hidden = value;
}

/** Fills [data-text], [data-label] (aria-label) and [data-if] inside root; a [data-scope] subtree belongs to its own model. */
function bind(root, { text = {}, show = {} }) {
  const own = (element) => element.closest('[data-scope]') === (root.closest?.('[data-scope]') ?? null);
  for (const element of root.querySelectorAll('[data-text]')) if (own(element)) setText(element, text[element.dataset.text] ?? '');
  for (const element of root.querySelectorAll('[data-label]')) if (own(element)) setAttribute(element, 'aria-label', text[element.dataset.label] ?? '');
  for (const element of root.querySelectorAll('[data-if]')) if (own(element)) setHidden(element, !show[element.dataset.if]);
}

function clone(name) {
  const element = find(name).content.firstElementChild.cloneNode(true);
  element.dataset.scope = '';
  return element;
}

/**
 * onAction(name, id): a [data-action] was pressed; id is the bell it belongs to.
 * onVolume(value, done), onEditorInput(value)
 */
export function createView({ onAction, onVolume, onEditorInput }) {
  const list = find('bells');
  const addSlot = find('add-slot');
  const volume = find('volume');
  const editor = clone('editor-template'); // one form, reused, so typed text survives any re-render
  const input = editor.querySelector('input');
  let drawnBells = '';

  document.addEventListener('click', (event) => {
    const button = event.target.closest?.('[data-action]');
    if (button) onAction(button.dataset.action, button.closest('[data-id]')?.dataset.id ?? null);
  });
  editor.addEventListener('submit', (event) => {
    event.preventDefault();
    onAction('save-edit', null);
  });
  input.addEventListener('input', () => onEditorInput(input.value));
  volume.addEventListener('input', () => onVolume(volume.valueAsNumber, false));
  volume.addEventListener('change', () => onVolume(volume.valueAsNumber, true));

  function drawRow(bell) {
    const row = clone(bell.removed ? 'removed-template' : 'bell-template');
    row.dataset.id = bell.id;
    if (bell.removed) {
      bind(row, { text: { removed: bell.text } });
      return row;
    }
    row.dataset.enabled = bell.enabled;
    row.dataset.next = bell.next;
    bind(row, { text: { time: bell.time }, show: { next: bell.next, off: !bell.enabled } });
    const named = { toggle: `Звънец в ${bell.time}`, edit: `Редактирай ${bell.time}`, remove: `Махни ${bell.time}` };
    for (const [action, label] of Object.entries(named)) {
      const button = row.querySelector(`[data-action="${action}"]`);
      button.setAttribute('aria-label', label);
      if (action === 'toggle') button.setAttribute('aria-checked', String(bell.enabled));
      else button.title = label;
    }
    if (bell.editing) {
      row.dataset.editing = 'true';
      row.replaceChildren(editor);
    }
    return row;
  }

  function drawBells(model) {
    const drawing = JSON.stringify([model.bells, model.editor?.mode]);
    if (drawing === drawnBells) return;
    drawnBells = drawing;
    const focus = rememberFocus();
    editor.remove();
    list.replaceChildren(...model.bells.map(drawRow));
    if (model.editor?.mode === 'add') addSlot.append(editor);
    focus.restore();
  }

  const usable = (element) => element?.isConnected && element.checkVisibility();

  /** Remembers the focused control; restore() finds it again even if its row was redrawn. */
  function rememberFocus() {
    const element = document.activeElement;
    const none = !element || element === document.body;
    const id = element?.closest('[data-id]')?.dataset.id;
    const selector = none ? null : element.id ? `#${element.id}` : actionSelector(element.dataset.action, id);
    return {
      /** Returns false when nothing was focused, or the control is gone or hidden. */
      restore() {
        if (none) return false;
        if (document.activeElement === element) return true;
        const target = usable(element) ? element : selector && document.querySelector(selector);
        if (!usable(target)) return false;
        target.focus();
        return true;
      },
    };
  }

  const actionSelector = (action, id) => action && `${id ? `[data-id="${id}"] ` : ''}[data-action="${action}"]`;

  return {
    player: find('player'),
    rememberFocus,

    render(model) {
      if (document.title !== model.title) document.title = model.title;
      for (const [name, value] of Object.entries(model.body)) {
        if (document.body.dataset[name] !== value) document.body.dataset[name] = value;
      }
      for (const [name, value] of Object.entries(model.vars)) {
        // Only on change: a custom property on body restyles the whole page.
        if (document.body.style.getPropertyValue(name) !== String(value)) document.body.style.setProperty(name, value);
      }
      drawBells(model);
      bind(document, model);
      if (model.editor) {
        bind(editor, model.editor);
        if (model.editor.invalid) setAttribute(input, 'aria-invalid', 'true');
        else input.removeAttribute('aria-invalid');
      }
      if (volume.valueAsNumber !== model.volume) volume.value = model.volume;
      setAttribute(volume, 'aria-valuetext', model.text.volume);
      // For a screen drawn on canvas: model.screen = { state, parts, time, progress }.
      document.dispatchEvent(new CustomEvent('bell:render', { detail: model }));
    },

    setEditorValue(value) {
      input.value = value;
    },
    focusEditor() {
      input.focus();
      input.select();
      editor.scrollIntoView({ block: 'nearest' });
    },
    focusAction(action, id) {
      document.querySelector(actionSelector(action, id))?.focus();
    },
    focusHeading: () => find('heading').focus(),
    /** From the top, so that what rings is in view together with the buttons. */
    showRing() {
      scrollTo(0, 0);
      find('stop').focus();
    },
    focusStop: () => find('stop').focus({ preventScroll: true }),
    /** When the focused control has just disappeared: on to Stop while ringing, otherwise to the heading. */
    rescueFocus() {
      const focused = document.activeElement;
      if (focused !== document.body && usable(focused)) return;
      find(usable(find('stop')) ? 'stop' : 'heading').focus();
    },
    alert: (text) => setText(find('alert'), text),
    /** Each message is its own line and goes away again, so two at once, or the same one twice, are all spoken. */
    announce(text) {
      const line = document.createElement('p');
      line.textContent = text;
      find('announcer').append(line);
      setTimeout(() => line.remove(), ANNOUNCED_MS);
    },
  };
}
