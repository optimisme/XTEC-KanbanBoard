// Administrator screen: user management (with pending approvals).
import { api } from '../api.js';
import {
  append, clear, confirmDialog, field, formatDate, h, modal, ROLE_LABELS, run, toast,
  USER_STATUS_LABELS,
} from '../ui.js';

const roleSelect = (value, label) => {
  const select = h('select', { 'aria-label': label }, Object.entries(ROLE_LABELS).map(([key, text]) => h('option', { value: key }, text)));
  select.value = value;
  return select;
};

const lastLogin = (u) => (u.last_login_at ? formatDate(u.last_login_at) : 'Encara no ha entrat');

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
      : h('div', { class: 'table-wrap' }, h('table', { class: 'users-table' },
          headers('Nom', 'Correu', 'Rol', 'Estat', 'Darrer accés', actionsHeader()),
          h('tbody', {}, rows.map((u) => {
            const self = u.id === me.id;
            const edit = h('button', { class: 'btn small', type: 'button', 'aria-label': `Edita ${u.name}` }, 'Edita');
            edit.addEventListener('click', () => openEditUser(u));
            return h('tr', {},
              h('td', {}, u.name, self ? h('span', { class: 'tag', style: { 'margin-left': '8px' } }, 'Tu') : null,
                // On a phone there is no room for the state column: a state
                // other than active is shown under the name instead.
                u.status === 'active' ? null : h('span', { class: 'tag status-off phone-only' }, USER_STATUS_LABELS[u.status])),
              h('td', { class: 'muted' }, u.email),
              h('td', {}, h('span', { class: 'tag' }, ROLE_LABELS[u.role])),
              h('td', {}, h('span', { class: `tag ${u.status === 'active' ? '' : 'status-off'}` }, USER_STATUS_LABELS[u.status])),
              h('td', { class: 'muted' }, lastLogin(u)),
              h('td', { class: 'actions' }, edit));
          })))));
  }

  // Everything that can be changed in an account, in one dialog: the row of
  // the table only shows it. The name, the email and the role are saved together
  // with "Desa"; the actions below act at once, each after a confirmation.
  function openEditUser(u) {
    const self = u.id === me.id;
    const name = h('input', { type: 'text', maxlength: '200', required: true, autocomplete: 'off' });
    name.value = u.name;
    const email = h('input', { type: 'email', maxlength: '255', required: true, autocomplete: 'off' });
    email.value = u.email;
    email.disabled = self || !u.can_change_email;
    const newEmail = () => email.value.trim().toLowerCase();
    const role = roleSelect(u.role, 'Rol');
    role.disabled = self;
    const save = h('button', { class: 'btn primary', type: 'submit' }, 'Desa');
    const cancel = h('button', { class: 'btn', type: 'button' }, 'Cancel·la');

    const form = h('form', {
      onSubmit: async (event) => {
        event.preventDefault();
        const changes = {};
        if (name.value.trim() !== u.name) changes.name = name.value.trim();
        if (newEmail() !== u.email) changes.email = newEmail();
        if (role.value !== u.role) changes.role = role.value;
        if (Object.keys(changes).length === 0) { dialog.close(); return; }
        if (changes.role === 'admin') {
          const ok = await confirmDialog({
            title: "Dona permisos d'administració",
            message: `${u.name} podrà gestionar tots els usuaris i tots els projectes.`,
            confirmLabel: 'Fes-lo administrador/a',
            danger: true,
          });
          if (!ok) return;
        }
        if (changes.email) {
          const ok = await confirmDialog({
            title: `Canvia el correu de ${u.name}`,
            message: h('span', {},
              'Correu actual: ', h('strong', {}, u.email), h('br', {}),
              'Correu nou: ', h('strong', {}, changes.email), h('br', {}), h('br', {}),
              u.last_login_at
                ? "Se li tancaran les sessions obertes i haurà d'entrar amb el correu nou. Conservarà els grups, les tasques i l'historial."
                : "Haurà d'entrar amb el correu nou.",
              ' Comprova que sigui correcte: qui tingui aquest correu podrà entrar en aquest compte.'),
            confirmLabel: 'Canvia el correu',
            danger: true,
          });
          if (!ok) return;
        }
        await run(save, async () => {
          await api.patch(`/api/users/${u.id}`, changes);
          dialog.close();
          toast('Canvis desats.');
          // The administrator's own name is also shown in the top bar.
          if (self && changes.name) { window.location.reload(); return; }
          await load();
        });
      },
    },
      field('Nom i cognoms', name),
      field('Correu institucional', email, self
        ? 'No pots canviar el teu propi correu.'
        : u.can_change_email ? null : "El correu d'aquest compte el defineix la configuració del servidor."),
      field('Rol', role, self ? 'No pots canviar el teu propi rol.' : null),
      h('dl', { class: 'user-facts' },
        h('dt', {}, 'Estat'), h('dd', {}, USER_STATUS_LABELS[u.status]),
        h('dt', {}, 'Darrer accés'), h('dd', {}, lastLogin(u))),
      h('div', { class: 'card-actions' }, save, cancel));

    // An action on the account: confirmed first, then the dialog closes and
    // the list is read again.
    const accountAction = (button, confirmation, action) => button.addEventListener('click', async () => {
      if (confirmation && !(await confirmDialog({ ...confirmation, danger: true }))) return;
      await run(button, async () => {
        await action();
        dialog.close();
        await load();
      });
    });

    const active = u.status === 'active';
    const toggle = h('button', { class: `btn ${active ? 'danger' : ''}`, type: 'button', disabled: self }, active ? 'Desactiva' : 'Activa');
    accountAction(toggle,
      active
        ? {
          title: `Desactiva ${u.name}`,
          message: `${u.name} no podrà entrar a l'aplicació fins que tornis a activar el compte. No se n'esborra res.`,
          confirmLabel: 'Desactiva el compte',
        }
        : null,
      async () => {
        await api.patch(`/api/users/${u.id}`, { status: active ? 'disabled' : 'active' });
        toast(active ? `S'ha desactivat el compte de ${u.name}.` : `${u.name} ja pot accedir a l'aplicació.`);
      });

    // Only for accounts that have set a password.
    const clearPassword = u.has_password ? h('button', { class: 'btn', type: 'button' }, 'Treu la contrasenya') : null;
    if (clearPassword) {
      accountAction(clearPassword, {
        title: 'Treu la contrasenya',
        message: `${u.name} deixarà de poder entrar amb correu i contrasenya i se li tancaran les sessions obertes. Podrà continuar entrant amb el compte institucional i definir-ne una de nova.`,
        confirmLabel: 'Treu la contrasenya',
      }, async () => {
        await api.del(`/api/users/${u.id}/password`);
        toast('Contrasenya treta.');
      });
    }

    const remove = h('button', { class: 'btn danger', type: 'button', disabled: self }, 'Elimina');
    accountAction(remove, {
      title: `Elimina ${u.name}`,
      message: `S'eliminarà el compte ${u.email} i se'l traurà dels grups i projectes on és. Aquesta acció no es pot desfer. Els comptes amb activitat registrada no es poden eliminar: s'han de desactivar.`,
      confirmLabel: 'Elimina el compte',
    }, async () => {
      await api.del(`/api/users/${u.id}`);
      toast(`S'ha eliminat el compte de ${u.name}.`);
    });

    const account = h('section', { class: 'account-actions' },
      h('h3', {}, 'Compte'),
      self ? h('p', { class: 'muted' }, 'No pots desactivar ni eliminar el teu propi compte.') : null,
      h('div', { class: 'card-actions' }, clearPassword, toggle, remove));

    // Only the name, the email and the role are unsaved work worth a warning on closing.
    const dialog = modal({
      title: `Edita ${u.name}`,
      body: [form, account],
      isDirty: () => name.value.trim() !== u.name || newEmail() !== u.email || role.value !== u.role,
    });
    cancel.addEventListener('click', dialog.requestClose);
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
