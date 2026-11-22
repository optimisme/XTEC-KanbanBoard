// Administrator screen: user management (with pending approvals).
import { api } from '../api.js';
import {
  append, clear, confirmDialog, field, formatDate, h, modal, promptDialog, ROLE_LABELS, run, toast,
  USER_STATUS_LABELS,
} from '../ui.js';

const roleSelect = (value, label) => {
  const select = h('select', { 'aria-label': label }, Object.entries(ROLE_LABELS).map(([key, text]) => h('option', { value: key }, text)));
  select.value = value;
  return select;
};

export async function renderUsers(view, params, { user: me }) {
  const pendingEl = h('div', {});
  const tableEl = h('div', {});
  const statusFilter = h('select', { id: 'user-status' },
    h('option', { value: '' }, 'Tots els estats'),
    // Pending accounts have their own table above, so they are not a filter.
    Object.entries(USER_STATUS_LABELS).filter(([key]) => key !== 'pending').map(([key, text]) => h('option', { value: key }, text)));
  const roleFilter = h('select', { id: 'user-role' },
    h('option', { value: '' }, 'Tots els rols'),
    Object.entries(ROLE_LABELS).map(([key, text]) => h('option', { value: key }, text)));
  const search = h('input', { type: 'search', id: 'user-search', placeholder: 'Nom o correu' });
  let users = [];
  // The role chosen for each pending account (by user id), kept while the
  // tables are drawn again.
  const pendingRoles = new Map();
  const headers = (...labels) => h('thead', {}, h('tr', {}, labels.map((label) => h('th', { scope: 'col' }, label))));
  const actionsHeader = () => h('span', { class: 'sr-only' }, 'Accions');

  async function load() {
    users = await api.get('/api/users');
    drawPending();
    drawUsers();
  }
  const act = (button, action) => run(button, async () => { await action(); await load(); });

  function drawPending() {
    const pending = users.filter((u) => u.status === 'pending');
    for (const id of pendingRoles.keys()) if (!pending.some((u) => u.id === id)) pendingRoles.delete(id);
    append(clear(pendingEl), 
      h('div', { class: 'card', style: { 'margin-bottom': '20px' } },
        h('h2', {}, `Pendents d'aprovació (${pending.length})`),
        pending.length === 0
          ? h('p', { class: 'muted' }, "No hi ha cap compte pendent d'aprovació.")
          : h('div', { class: 'table-wrap' }, h('table', {},
              headers('Nom', 'Correu', 'Sol·licitud', 'Rol', actionsHeader()),
              h('tbody', {}, pending.map((u) => {
                const role = roleSelect(pendingRoles.get(u.id) || 'student', `Rol per a ${u.name}`);
                role.addEventListener('change', () => pendingRoles.set(u.id, role.value));
                const approve = h('button', { class: 'btn small primary', type: 'button' }, 'Aprova');
                const reject = h('button', { class: 'btn small danger', type: 'button' }, 'Rebutja');
                approve.addEventListener('click', () => act(approve, async () => {
                  await api.post(`/api/users/${u.id}/approve`, { role: role.value });
                  toast(`${u.name} ja pot accedir a l'aplicació.`);
                }));
                reject.addEventListener('click', async () => {
                  const ok = await confirmDialog({
                    title: `Rebutja ${u.name}`,
                    message: `El compte ${u.email} no podrà accedir a l'aplicació.`,
                    confirmLabel: 'Rebutja',
                    danger: true,
                  });
                  if (!ok) return;
                  await act(reject, async () => {
                    await api.post(`/api/users/${u.id}/reject`);
                    toast(`S'ha rebutjat la sol·licitud de ${u.name}.`);
                  });
                });
                return h('tr', {},
                  h('td', {}, u.name), h('td', { class: 'muted' }, u.email), h('td', { class: 'muted' }, formatDate(u.created_at)),
                  h('td', {}, role), h('td', { class: 'actions' }, approve, reject));
              })))))
    );
  }

  function drawUsers() {
    const term = search.value.trim().toLowerCase();
    const rows = users.filter((u) =>
      u.status !== 'pending' &&
      (!statusFilter.value || u.status === statusFilter.value) &&
      (!roleFilter.value || u.role === roleFilter.value) &&
      (!term || u.name.toLowerCase().includes(term) || u.email.toLowerCase().includes(term)));

    append(clear(tableEl), rows.length === 0
      ? h('div', { class: 'empty' }, 'No hi ha usuaris que coincideixin amb el filtre.')
      : h('div', { class: 'table-wrap' }, h('table', {},
          headers('Nom', 'Correu', 'Rol', 'Estat', 'Darrer accés', actionsHeader()),
          h('tbody', {}, rows.map((u) => {
            const self = u.id === me.id;
            const role = roleSelect(u.role, `Rol de ${u.name}`);
            role.disabled = self;
            role.addEventListener('change', async () => {
              if (role.value === 'admin') {
                const ok = await confirmDialog({
                  title: "Dona permisos d'administració",
                  message: `${u.name} podrà gestionar tots els usuaris i tots els projectes.`,
                  confirmLabel: 'Fes-lo administrador/a',
                  danger: true,
                });
                if (!ok) { role.value = u.role; return; }
              }
              const saved = await run(role, async () => { await api.patch(`/api/users/${u.id}`, { role: role.value }); return true; });
              // A rejected role does not stay on screen: the list is read again either way.
              if (!saved) role.value = u.role;
              await run(null, load);
            });
            const next = u.status === 'active' ? 'disabled' : 'active';
            const toggle = h('button', { class: `btn small ${u.status === 'active' ? 'danger' : ''}`, type: 'button', disabled: self },
              u.status === 'active' ? 'Desactiva' : 'Activa');
            toggle.addEventListener('click', () => act(toggle, () => api.patch(`/api/users/${u.id}`, { status: next })));
            const rename = h('button', { class: 'btn small', type: 'button' }, 'Canvia el nom');
            rename.addEventListener('click', async () => {
              const name = await promptDialog({ title: 'Canvia el nom', label: `Nom de ${u.email}`, value: u.name });
              if (name === null || name === u.name) return;
              let saved = false;
              await act(rename, async () => {
                await api.patch(`/api/users/${u.id}`, { name });
                saved = true;
                toast('Nom actualitzat.');
              });
              // The administrator's own name is also shown in the top bar.
              if (saved && self) window.location.reload();
            });
            // Only for accounts that have set a password.
            const clearPassword = u.has_password ? h('button', { class: 'btn small', type: 'button' }, 'Treu la contrasenya') : null;
            if (clearPassword) {
              clearPassword.addEventListener('click', async () => {
                const ok = await confirmDialog({
                  title: 'Treu la contrasenya',
                  message: `${u.name} deixarà de poder entrar amb correu i contrasenya i se li tancaran les sessions obertes. Podrà continuar entrant amb el compte institucional i definir-ne una de nova.`,
                  confirmLabel: 'Treu la contrasenya',
                  danger: true,
                });
                if (!ok) return;
                await act(clearPassword, async () => {
                  await api.del(`/api/users/${u.id}/password`);
                  toast('Contrasenya treta.');
                });
              });
            }
            const remove = h('button', { class: 'btn small danger', type: 'button', disabled: self }, 'Elimina');
            remove.addEventListener('click', async () => {
              const ok = await confirmDialog({
                title: `Elimina ${u.name}`,
                message: `S'eliminarà el compte ${u.email} i se'l traurà dels grups i projectes on és. Aquesta acció no es pot desfer. Els comptes amb activitat registrada no es poden eliminar: s'han de desactivar.`,
                confirmLabel: 'Elimina el compte',
                danger: true,
              });
              if (!ok) return;
              await act(remove, async () => {
                await api.del(`/api/users/${u.id}`);
                toast(`S'ha eliminat el compte de ${u.name}.`);
              });
            });
            return h('tr', {},
              h('td', {}, u.name, self ? h('span', { class: 'tag', style: { 'margin-left': '8px' } }, 'Tu') : null),
              h('td', { class: 'muted' }, u.email),
              h('td', {}, role),
              h('td', {}, h('span', { class: 'tag' }, USER_STATUS_LABELS[u.status])),
              h('td', { class: 'muted' }, u.last_login_at ? formatDate(u.last_login_at) : 'Encara no ha entrat'),
              h('td', { class: 'actions' }, rename, clearPassword, toggle, remove));
          })))));
  }

  // Adds a person by email. They can sign in with the institutional account
  // straight away, without waiting for approval.
  function openAddUser() {
    const name = h('input', { type: 'text', maxlength: '200', required: true, autocomplete: 'off' });
    const email = h('input', { type: 'email', maxlength: '255', required: true, placeholder: 'nom@xtec.cat', autocomplete: 'off' });
    const role = roleSelect('teacher', 'Rol');
    const save = h('button', { class: 'btn primary', type: 'submit' }, "Afegeix l'usuari");
    const form = h('form', {
      onSubmit: (event) => {
        event.preventDefault();
        run(save, async () => {
          const created = await api.post('/api/users', { name: name.value, email: email.value, role: role.value });
          dialog.close();
          toast(`${created.name} ja pot entrar amb el compte institucional.`);
          await load();
        });
      },
    },
      field('Nom i cognoms', name),
      field('Correu institucional', email, 'Ha de coincidir amb el correu del compte amb què iniciarà la sessió.'),
      field('Rol', role),
      h('div', { class: 'card-actions' }, save));
    const dialog = modal({ title: 'Afegeix un usuari', body: form });
  }

  // Searching and filtering only touch the users table.
  [statusFilter, roleFilter].forEach((el) => el.addEventListener('change', drawUsers));
  let searchTimer = null;
  search.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(drawUsers, 150);
  });

  append(view, 
    h('div', { class: 'page-header' },
      h('div', { class: 'titles' },
        h('h1', {}, 'Usuaris'),
        h('p', { class: 'muted' }, "Afegeix persones pel seu correu perquè entrin directament, o aprova els comptes nous que queden pendents.")),
      h('div', { class: 'actions' }, h('button', { class: 'btn primary', type: 'button', onClick: openAddUser }, 'Afegeix un usuari'))),
    pendingEl,
    h('div', { class: 'toolbar' },
      h('label', { for: 'user-search', class: 'sr-only' }, 'Cerca'), search,
      h('label', { for: 'user-status', class: 'sr-only' }, 'Estat'), statusFilter,
      h('label', { for: 'user-role', class: 'sr-only' }, 'Rol'), roleFilter),
    tableEl
  );
  search.style.setProperty('max-width', '260px');
  await load();
}
