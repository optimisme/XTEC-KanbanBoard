// Suggestions of known people while typing a name or an email.
import { api } from './api.js';
import { clear, h } from './ui.js';

// Shows, under an input, the known accounts of one kind ('students' or
// 'teachers') that match what has been typed. Nothing is shown while the
// input is empty. Choosing one calls onPick({ id, name, email }).
// `exclude()` returns emails that should not be offered (already added).
// Returns the list element, which the caller places right under the input.
// Its `cancel()` hides the list and drops a search still on its way: for a
// caller that empties the input by itself.
//
// The input and the list work as a combobox: the arrow keys move through the
// suggestions and Enter chooses the marked one. A caller with its own Enter
// handler on the input must add it after calling this, so this one runs first.
export function emailSuggestions(input, people, { onPick, exclude = () => [] }) {
  const id = `suggestions-${Math.random().toString(36).slice(2, 9)}`;
  const list = h('ul', { class: 'suggestion-list', id, role: 'listbox', 'aria-label': 'Suggeriments', hidden: true });
  let timer = null;
  let search = 0; // Grows with every search and every cancel.
  let options = []; // [button, person] of every suggestion on screen
  let active = -1;

  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-controls', id);
  input.setAttribute('aria-expanded', 'false');

  const hide = () => {
    clear(list);
    list.hidden = true;
    options = [];
    active = -1;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  };
  const pick = (person) => { hide(); onPick(person); };

  // Marks one suggestion as the one Enter would choose. The focus stays in
  // the input.
  function mark(index) {
    if (active >= 0) options[active][0].setAttribute('aria-selected', 'false');
    active = index;
    const [button] = options[active];
    button.setAttribute('aria-selected', 'true');
    button.scrollIntoView({ block: 'nearest' });
    input.setAttribute('aria-activedescendant', button.id);
  }

  function show(found) {
    const skip = new Set(exclude().map((email) => email.toLowerCase()));
    const offered = found.filter((person) => !skip.has(person.email.toLowerCase()));
    if (offered.length === 0) return hide();
    hide();
    options = offered.map((person, index) => {
      const button = h('button', { type: 'button', id: `${id}-${index}`, role: 'option', 'aria-selected': 'false', tabindex: '-1' },
        h('strong', {}, person.name), h('span', { class: 'muted' }, person.email));
      button.addEventListener('click', () => pick(person));
      return [button, person];
    });
    list.append(...options.map(([button]) => h('li', { role: 'none' }, button)));
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    return undefined;
  }

  input.addEventListener('input', () => {
    const query = input.value.trim();
    const mine = ++search;
    clearTimeout(timer);
    if (!query) return hide();
    // Ignore answers to older searches, and to one whose text is no longer
    // in the input (the caller empties it after adding somebody).
    const current = () => mine === search && input.value.trim() === query;
    timer = setTimeout(async () => {
      if (!current()) return;
      try {
        const found = await api.get(`/api/${people}/suggest?q=${encodeURIComponent(query)}`);
        if (current()) show(found);
      } catch {
        if (current()) hide(); // Suggestions are a convenience; typing the full email still works.
      }
    }, 150);
    return undefined;
  });
  input.addEventListener('keydown', (event) => {
    if (list.hidden) return;
    if (event.key === 'Escape') {
      event.stopPropagation();
      hide();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      // From the input, down goes to the first one and up to the last one.
      mark(active === -1 ? (step === 1 ? 0 : options.length - 1) : (active + step + options.length) % options.length);
    } else if (event.key === 'Enter' && active >= 0) {
      // Chosen here: neither the caller's Enter nor the form's submit runs.
      event.preventDefault();
      event.stopImmediatePropagation();
      pick(options[active][1]);
    }
  });

  list.cancel = () => {
    search += 1;
    clearTimeout(timer);
    hide();
  };
  return list;
}
