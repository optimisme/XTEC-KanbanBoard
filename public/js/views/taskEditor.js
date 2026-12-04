// Shared task definitions: editor, read-only view, version history and the
// initial Markdown import.
import { api } from '../api.js';
import { append, clear, field, formatDateTime, h, modal, run, showError, tagChip, tagChips, tagPicker, toast } from '../ui.js';

// Create (taskId omitted) or edit a shared task definition.
export async function openTaskEditor({ projectId, taskId = null, onSaved }) {
  const [known, task] = await Promise.all([
    api.get(`/api/projects/${projectId}/tags`),
    taskId ? api.get(`/api/tasks/${taskId}`) : null,
  ]);

  const title = h('input', { type: 'text', maxlength: '200', required: true, value: task ? task.title : '' });
  const description = h('textarea', { class: 'code', rows: '14' });
  description.value = task ? task.description : '';
  const tags = tagPicker(task ? task.tags : [], known);
  const save = h('button', { class: 'btn primary', type: 'submit' }, task ? 'Desa els canvis' : 'Crea la tasca');

  const form = h(
    'form',
    {
      // The fields scroll and the buttons stay in view (see the "fit" dialog).
      class: 'tab-panel',
      onSubmit: (event) => {
        event.preventDefault();
        run(save, async () => {
          const body = {
            title: title.value,
            description: description.value,
            tags: tags.values(),
          };
          const saved = task ? await api.put(`/api/tasks/${task.id}`, body) : await api.post(`/api/projects/${projectId}/tasks`, body);
          dialog.close();
          toast(task ? 'Definició actualitzada per a tots els grups.' : 'Tasca creada a tots els grups.');
          onSaved(saved);
        });
      },
    },
    h('div', { class: 'tab-scroll' },
      task
      ? h('div', { class: 'notice' }, "Els canvis es veuran a tots els grups. L'estat, les persones responsables, els comentaris i l'historial no es modifiquen.")
      : h('div', { class: 'notice' }, 'La tasca s\'afegirà al final de la llista i apareixerà com a pendent a tots els grups.'),
      field('Títol', title),
      field('Descripció', description, 'Admet Markdown: títols, llistes, enllaços, imatges i blocs de codi.'),
      h('div', { class: 'field' }, h('label', {}, 'Etiquetes (opcional)'), tags.el,
        h('div', { class: 'hint' }, "Tria'n de suggerides o escriu-ne una de nova; es crea en desar la tasca."))),
    h('div', { class: 'card-actions' },
      save,
      // The version history used to hang off the read-only view; keep it one click away.
      task ? h('button', { class: 'btn', type: 'button', onClick: () => openVersions(task.id).catch(showError) }, 'Historial de versions') : null)
  );
  const dialog = modal({ title: task ? 'Edita la tasca compartida' : 'Nova tasca compartida', body: form, wide: true, fit: true });
}

async function openVersions(taskId) {
  const versions = await api.get(`/api/tasks/${taskId}/versions`);
  const body = h('div', { class: 'tab-scroll', tabindex: '0' }, versions.map((v) =>
    h('details', { class: 'box', open: v.current },
      h('summary', {},
        h('strong', {}, `Versió ${v.version}`),
        v.current ? h('span', { class: 'tag', style: { 'margin-left': '8px' } }, 'Actual') : null,
        h('span', { class: 'muted' }, ` · ${v.modified_by_name} · ${formatDateTime(v.created_at)}`)),
      h('h3', { style: { margin: '12px 0 6px' } }, v.title),
      h('div', { class: 'chips', style: { 'margin-bottom': '10px' } }, v.tags.map((tag) => h('span', { class: 'tag' }, tag.name))),
      h('div', { class: 'section-title' }, 'Descripció'),
      v.description_html ? h('div', { class: 'markdown', html: v.description_html }) : h('p', { class: 'muted' }, 'Sense descripció.'))));
  modal({ title: 'Historial de versions', body, wide: true, fit: true });
}

// Read-only view of a shared definition, with its management actions (only
// staff open it).
export async function openDefinition(taskId, { writable, onChanged }) {
  const task = await api.get(`/api/tasks/${taskId}`);
  const body = h('div', { class: 'tab-scroll', tabindex: '0' },
    h('div', { class: 'detail-meta' },
      tagChips(task.tags),
      h('span', { class: 'muted' }, `Versió ${task.version} · ${task.author.name} · ${formatDateTime(task.updated_at)}`)),
    h('h3', { class: 'section-title' }, 'Descripció'),
    task.description_html ? h('div', { class: 'box markdown', html: task.description_html }) : h('p', { class: 'muted' }, 'Sense descripció.'));

  const footer = [
    h('button', { class: 'btn', type: 'button', onClick: () => openVersions(task.id).catch(showError) }, 'Historial de versions'),
    writable
      ? h('button', {
          class: 'btn primary', type: 'button',
          onClick: () => { dialog.close(); openTaskEditor({ projectId: task.project_id, taskId: task.id, onSaved: onChanged }).catch(showError); },
        }, 'Edita')
      : null,
  ];
  const dialog = modal({ title: task.title, body, footer, wide: true, fit: true });
}

// Markdown import: paste or load a file, preview, then import. It can be
// done again later: the new tasks go after those the project already has.
export function openImport({ project, onDone }) {
  const text = h('textarea', { class: 'code', rows: '14', required: true, placeholder: '## Crear el repositori\n\n**Tags:** Programació, Bases de dades\n\nDescripció de la tasca, en Markdown.\n\n---\n\n## Presentar el projecte\n\nUna tasca sense etiquetes.' });
  const file = h('input', { type: 'file', accept: '.md,.markdown,.txt,text/markdown,text/plain', 'aria-label': 'Fitxer Markdown' });
  const previewBox = h('div', {});
  const previewButton = h('button', { class: 'btn', type: 'button' }, 'Previsualitza');
  const importButton = h('button', { class: 'btn primary', type: 'button', disabled: true }, 'Importa les tasques');

  // Any edit invalidates the last preview, and so does loading a file.
  // An answer to a preview asked for before the change is not shown either.
  let edition = 0;
  // How many tasks the last preview had: what the import is going to add.
  let previewed = 0;
  const invalidate = () => {
    edition += 1;
    importButton.disabled = true;
    clear(previewBox);
  };
  text.addEventListener('input', invalidate);
  file.addEventListener('change', async () => {
    if (!file.files[0]) return;
    try {
      text.value = await file.files[0].text();
      invalidate();
    } catch {
      showError(new Error("No s'ha pogut llegir el fitxer."));
    }
  });

  const messages = (title, items, type) =>
    items.length ? h('div', { class: `notice ${type}`, role: type === 'error' ? 'alert' : null }, h('strong', {}, title), h('ul', {}, items.map((i) => h('li', {}, i)))) : null;

  previewButton.addEventListener('click', () => run(previewButton, async () => {
    const asked = edition;
    const preview = await api.post(`/api/projects/${project.id}/import/preview`, { markdown: text.value });
    if (asked !== edition) return;
    importButton.disabled = !preview.valid;
    previewed = preview.tasks.length;
    append(clear(previewBox),
      preview.existing_tasks > 0 && preview.tasks.length
        ? h('div', { class: 'notice' }, `S'afegiran al final, després de ${preview.existing_tasks === 1 ? 'la tasca' : `les ${preview.existing_tasks} tasques`} que ja té el projecte, i apareixeran com a pendents a tots els grups.`)
        : null,
      messages('Errors (cal corregir-los abans d\'importar)', preview.errors, 'error'),
      messages('Avisos', preview.warnings, 'warn'),
      preview.tasks.length
        ? h('div', { class: 'table-wrap' },
            h('table', {},
              h('thead', {}, h('tr', {}, h('th', {}, 'Ordre'), h('th', {}, 'Tasca'), h('th', {}, 'Etiquetes'))),
              h('tbody', {}, preview.tasks.map((t) =>
                h('tr', {},
                  h('td', { class: 'num' }, String(t.order)),
                  h('td', {}, t.title || h('em', {}, '(sense títol)')),
                  h('td', {}, t.tags.length
                    ? h('div', { class: 'chips' }, t.tags.map((tag) => (tag.is_new ? h('span', { class: 'tag' }, `${tag.name} (nova)`) : tagChip(tag))))
                    : h('span', { class: 'muted' }, '—')))))))
        : null
    );
  }));

  importButton.addEventListener('click', () => run(importButton, async () => {
    await api.post(`/api/projects/${project.id}/import`, { markdown: text.value });
    dialog.close();
    toast(previewed === 1 ? "S'ha importat 1 tasca a tots els grups." : `S'han importat ${previewed} tasques a tots els grups.`);
    onDone();
  }));

  const body = h('div', { class: 'tab-scroll' },
    h('div', { class: 'notice' },
      'Cada títol de nivell 2 (##) és una tasca. Les tasques s\'afegeixen al final de la llista, en l\'ordre del document, i se\'n poden importar més en qualsevol moment. ',
      h('a', { href: `/api/projects/${project.id}/import/template`, download: 'plantilla-tasques.md' }, 'Baixa la plantilla d\'exemple')),
    h('div', { class: 'field' }, h('label', {}, 'Carrega un fitxer Markdown'), file),
    field('…o enganxa aquí el contingut', text),
    previewBox);
  const dialog = modal({ title: 'Importa tasques des de Markdown', body, footer: [previewButton, importButton], wide: true, fit: true });
}
