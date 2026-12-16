// The editor of a project description: a dialog of its own, with the text on
// one tab and, on the other, how it will look once saved.
import { api } from '../api.js';
import { append, clear, h, modal, run, toast } from '../ui.js';

export async function openDescriptionEditor({ projectId, onSaved }) {
  // Read again: the page may have been open since before a colleague's change.
  const project = await api.get(`/api/projects/${projectId}`);
  const text = h('textarea', { class: 'code', id: 'description-text', 'aria-describedby': 'description-hint' });
  text.value = project.description || '';
  // Browsers normalise line breaks, so the original is taken from the field.
  const original = text.value;

  const preview = h('div', { class: 'tab-scroll', tabindex: '0', 'aria-live': 'polite' });
  const panels = {
    write: h('div', { class: 'tab-panel', role: 'tabpanel', id: 'description-panel-write', 'aria-labelledby': 'description-tab-write' },
      h('label', { class: 'sr-only', for: 'description-text' }, 'Descripció'),
      text,
      h('div', { class: 'hint', id: 'description-hint' }, 'Admet Markdown: títols, llistes, enllaços, imatges i blocs de codi.')),
    preview: h('div', { class: 'tab-panel', role: 'tabpanel', id: 'description-panel-preview', 'aria-labelledby': 'description-tab-preview' }, preview),
  };
  const KEYS = Object.keys(panels);
  const tabs = Object.fromEntries([['write', 'Escriu'], ['preview', 'Previsualitza']].map(([key, label]) =>
    [key, h('button', {
      type: 'button', role: 'tab', id: `description-tab-${key}`, 'aria-controls': `description-panel-${key}`, onClick: () => show(key),
    }, label)]));

  let previewed = null; // the text the preview shows
  let request = 0;
  async function drawPreview() {
    const asked = text.value;
    if (asked === previewed) return;
    previewed = null;
    const mine = (request += 1);
    const say = (message) => append(clear(preview), h('p', { class: 'muted' }, message));
    if (!asked.trim()) return say('No hi ha res per previsualitzar.');
    say('Carregant…');
    try {
      const { description_html: html } = await api.post(`/api/projects/${projectId}/description/preview`, { description: asked });
      if (mine !== request) return;
      append(clear(preview), h('div', { class: 'markdown', html }));
      preview.scrollTop = 0;
      previewed = asked;
    } catch (err) {
      if (mine === request) say(err.message);
    }
  }

  function show(key) {
    for (const each of KEYS) {
      panels[each].hidden = each !== key;
      tabs[each].setAttribute('aria-selected', String(each === key));
      tabs[each].tabIndex = each === key ? 0 : -1;
    }
    if (key === 'preview') drawPreview();
  }
  function tabKeys(event) {
    const at = KEYS.findIndex((key) => tabs[key] === document.activeElement);
    const to = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: KEYS.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    const key = KEYS[(to + KEYS.length) % KEYS.length];
    show(key);
    tabs[key].focus();
  }

  const save = h('button', { class: 'btn primary', type: 'submit' }, 'Desa');
  const cancel = h('button', { class: 'btn', type: 'button' }, 'Cancel·la');
  const form = h('form', {
    onSubmit: (event) => {
      event.preventDefault();
      if (text.value === original) return dialog.close();
      return run(save, async () => {
        await api.put(`/api/projects/${projectId}/description`, { description: text.value });
        dialog.close();
        toast('Descripció desada.');
        onSaved();
      });
    },
  },
    h('div', { class: 'subtabs', role: 'tablist', 'aria-label': 'Escriu o previsualitza', onKeydown: tabKeys }, Object.values(tabs)),
    Object.values(panels),
    h('div', { class: 'card-actions' }, save, cancel));

  show('write');
  // Long texts open at the beginning, not at the end.
  text.setSelectionRange(0, 0);
  const dialog = modal({
    title: original ? 'Edita la descripció' : 'Afegeix una descripció',
    body: form, wide: true, fit: true, tall: true,
    isDirty: () => text.value !== original,
  });
  cancel.addEventListener('click', dialog.requestClose);
}
