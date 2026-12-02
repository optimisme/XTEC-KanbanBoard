// Application shell: session bootstrap, navigation and hash-based routing.
import { api, ApiError, loadSession, setCsrfToken } from './api.js';
import { closeChannel } from './realtime.js';
import { append, clear, closeAllModals, field, h, ROLE_LABELS, run, showError, toast } from './ui.js';
import { renderUsers } from './views/admin.js';
import { renderBoard } from './views/board.js';
import { renderProject } from './views/project.js';
import { renderProjects } from './views/projects.js';
import { renderStatsDetail } from './views/stats.js';
import { renderBlocked, renderContributions } from './views/supervision.js';

const root = document.getElementById('app');
const state = { session: null };

const routes = [
  { pattern: /^\/?$/, render: renderProjects, nav: 'projects' },
  { pattern: /^\/projects\/(\d+)\/students\/(\d+)$/, render: renderContributions, nav: 'projects' },
  { pattern: /^\/projects\/(\d+)\/stats\/(group|student)\/(\d+)$/, render: renderStatsDetail, nav: 'projects' },
  { pattern: /^\/projects\/(\d+)(?:\/(\w+))?$/, render: renderProject, nav: 'projects' },
  { pattern: /^\/groups\/(\d+)(?:\/task\/(\d+))?$/, render: renderBoard, nav: 'projects', wide: true },
  { pattern: /^\/blocked$/, render: renderBlocked, nav: 'blocked', roles: ['teacher'] },
  { pattern: /^\/admin\/users$/, render: renderUsers, nav: 'users', roles: ['admin'] },
  { pattern: /^\/profile$/, render: renderProfile, nav: 'profile' },
];

const LOGIN_ERRORS = {
  domain_not_allowed: 'Només es permeten comptes del domini institucional.',
  email_not_verified: "El proveïdor d'identitat no ha verificat el teu correu.",
  identity_conflict: 'Aquest correu ja està associat a una altra identitat.',
  oidc_not_configured: "L'accés amb el compte institucional encara no està disponible.",
  login_expired: "La sessió d'inici ha caducat. Torna-ho a provar.",
  login_failed: "No s'ha pogut iniciar la sessió. Torna-ho a provar.",
};

function currentPath() {
  return window.location.hash.replace(/^#/, '').split('?')[0] || '/';
}

async function logout() {
  closeChannel();
  await api.post('/auth/logout').catch(() => {});
  window.location.hash = '';
  window.location.reload();
}

// ---- Screens shown outside the application ------------------------------------

function centerScreen(children) {
  append(clear(root),
    h('main', { class: 'center-screen', id: 'main' },
      h('div', { class: 'card center-card' }, h('img', { src: '/assets/favicon.svg', alt: '' }), children))
  );
}

function renderLogin() {
  const params = new URLSearchParams(window.location.hash.split('?')[1] || '');
  const error = LOGIN_ERRORS[params.get('error')];
  const { dev_auth: devAuth } = state.session;

  // One form for everyone who does not come through the identity provider:
  // accounts that have set a password (email + password), the administrator
  // from .env (username + password) and, in development only, institutional
  // emails with no password at all.
  const identifier = h('input', {
    type: 'text', required: true, autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false',
    placeholder: 'nom@domini.cat',
  });
  const password = h('input', { type: 'password', autocomplete: 'current-password', required: !devAuth });
  const submit = h('button', { class: 'btn', type: 'submit' }, 'Entra');
  const form = h(
    'form',
    {
      class: 'login-form',
      onSubmit: (event) => {
        event.preventDefault();
        run(submit, async () => {
          const value = identifier.value.trim();
          const result = devAuth && value.includes('@') && !password.value
            ? await api.post('/auth/dev-login', { email: value })
            : await api.post('/auth/password-login', { username: value, password: password.value });
          setCsrfToken(result.csrf_token);
          window.location.hash = '';
          await start();
        });
      },
    },
    field('Correu o usuari', identifier),
    field('Contrasenya', password),
    submit,
    devAuth
      ? h('p', { class: 'muted', style: { 'margin-top': '12px' } },
          'Mode de desenvolupament: un correu institucional sense contrasenya també entra. No està disponible en producció.')
      : null
  );

  // Institutional sign-in, below a divider inside the card. Before the identity
  // provider is configured the server sends the visitor back here with a short message.
  const providerName = state.session.oidc_provider === 'microsoft' ? 'Microsoft' : 'Google';
  const oauth = h('div', { class: 'oauth-login' },
    h('a', { class: 'btn primary', href: '/auth/login' }, `Entra amb ${providerName}`));

  centerScreen([
    h('h1', {}, state.session.app_name),
    error ? h('div', { class: 'notice error', role: 'alert' }, error) : null,
    form,
    oauth,
  ]);
}

function renderAccountState(user) {
  const messages = {
    pending: [
      "Pendent d'aprovació",
      "El teu compte s'ha creat correctament. Una persona administradora l'ha d'aprovar abans que puguis accedir a l'aplicació.",
    ],
    rejected: ['Accés no autoritzat', "La sol·licitud d'accés d'aquest compte ha estat rebutjada."],
    disabled: ['Accés no autoritzat', 'Aquest compte està desactivat. Contacta amb administració si creus que és un error.'],
  };
  const [title, text] = messages[user.status];
  centerScreen([
    h('h1', {}, title),
    h('p', {}, text),
    h('p', { class: 'muted' }, user.email),
    user.status === 'pending' ? h('button', { class: 'btn', type: 'button', onClick: () => window.location.reload() }, 'Torna-ho a comprovar') : null,
    h('button', { class: 'btn ghost', type: 'button', onClick: logout }, 'Tanca la sessió'),
  ]);
}

// ---- Shell -------------------------------------------------------------------------

// The frame around every page: it is built once per signed-in person and
// kept between pages, so moving around only swaps what is inside <main>.
let shell = null;

function renderShell(route) {
  const { user } = state.session;
  const key = `${user.id}|${user.name}|${user.role}|${state.session.app_name}`;
  if (!shell || shell.key !== key || !shell.main.isConnected) {
    const links = new Map();
    const link = (href, label, name) => {
      const el = h('a', { href: `#${href}` }, label);
      links.set(name, el);
      return el;
    };
    const nav = [link('/', user.role === 'student' ? 'Els meus projectes' : 'Projectes', 'projects')];
    // Administrators only oversee: their menu is Projectes and Usuaris.
    if (user.role === 'teacher') nav.push(link('/blocked', 'Tasques bloquejades', 'blocked'));
    if (user.role === 'admin') nav.push(link('/admin/users', 'Usuaris', 'users'));
    const profile = link('/profile', user.name, 'profile');
    profile.title = 'El meu perfil';

    const main = h('main', { id: 'main', tabindex: '-1' });
    append(clear(root),
      h('header', { class: 'topbar' },
        h('a', { class: 'brand', href: '#/' }, h('img', { src: '/assets/favicon.svg', alt: '' }), state.session.app_name),
        h('nav', { class: 'nav', 'aria-label': 'Navegació principal' }, nav),
        h('div', { class: 'userbox' },
          profile,
          h('span', { class: 'tag' }, ROLE_LABELS[user.role]),
          h('button', { class: 'btn small', type: 'button', onClick: logout }, 'Surt'))),
      main
    );
    shell = { key, main, links };
  }
  for (const [name, el] of shell.links) {
    if (route && route.nav === name) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
  }
  shell.main.className = `main ${route && route.wide ? 'wide' : ''}`;
  return shell.main;
}

const unauthorized = () =>
  h('div', { class: 'empty' },
    h('h1', {}, 'Accés no autoritzat'),
    h('p', {}, 'No tens permís per veure aquesta pàgina.'),
    h('a', { class: 'btn', href: '#/' }, "Torna a l'inici"));

let renderToken = 0;
let shownPath = null;
// What the page on screen asked to have undone when it goes (see onLeave).
let leaving = [];

function leavePage() {
  const handlers = leaving;
  leaving = [];
  for (const handler of handlers) {
    try {
      handler();
    } catch (err) {
      console.error(err);
    }
  }
}

function setTitle(view) {
  const heading = view && view.querySelector('h1');
  const name = state.session.app_name;
  document.title = heading && heading.textContent.trim() ? `${heading.textContent.trim()} · ${name}` : name;
}

async function renderRoute() {
  closeChannel();
  leavePage();
  const { user } = state.session;
  if (!user || user.status !== 'active') {
    shownPath = null;
    setTitle(null);
    return user ? renderAccountState(user) : renderLogin();
  }

  closeAllModals();
  const path = currentPath();
  let match = null;
  const route = routes.find((r) => (match = path.match(r.pattern)));
  // The same page drawn again (after an edit): what is on screen stays until
  // the new version is ready, and the page does not jump back to the top.
  const again = path === shownPath && Boolean(shell) && shell.main.isConnected;
  const main = renderShell(route);
  const token = ++renderToken;
  const show = (...content) => {
    const scroll = window.scrollY;
    append(clear(main), content);
    main.removeAttribute('aria-busy');
    setTitle(main);
    if (again) window.scrollTo(0, scroll);
    else {
      window.scrollTo(0, 0);
      // Keyboard and screen reader users land on the new page, not on the menu.
      if (shownPath !== null) main.focus({ preventScroll: true });
    }
    shownPath = path;
  };

  if (!route) {
    show(h('div', { class: 'empty' }, h('h1', {}, "No s'ha trobat la pàgina"), h('a', { class: 'btn', href: '#/' }, "Torna a l'inici")));
    return undefined;
  }
  if (route.roles && !route.roles.includes(user.role)) return show(unauthorized());

  if (again) main.setAttribute('aria-busy', 'true');
  else append(clear(main), h('p', { class: 'loading' }, "S'està carregant…"));
  try {
    const view = h('div', {});
    await route.render(view, match.slice(1), {
      user,
      rerender: renderRoute,
      emailDomains: state.session.email_domains,
      // Runs once when this page is left or drawn again: the place to remove
      // listeners on the document or the window, and to stop timers.
      // A page that was overtaken while it was loading has already been left.
      onLeave: (handler) => (token === renderToken ? leaving.push(handler) : handler()),
    });
    if (token !== renderToken) return undefined; // A newer navigation won.
    show(view);
  } catch (err) {
    if (token !== renderToken) return undefined;
    if (err instanceof ApiError && err.status === 403) show(unauthorized());
    else {
      show(h('div', { class: 'notice error', role: 'alert' }, err.message));
      if (!(err instanceof ApiError)) console.error(err);
    }
  }
  return undefined;
}

// ---- Profile ------------------------------------------------------------------------

async function renderProfile(view, params, { user }) {
  const name = h('input', { type: 'text', value: user.name, maxlength: '200', required: true });
  const save = h('button', { class: 'btn primary', type: 'submit' }, 'Desa');

  // Optional password, for people who prefer not to use the institutional sign-in.
  let passwordCard = null;
  if (user.can_set_password) {
    const current = h('input', { type: 'password', autocomplete: 'current-password', required: true });
    const next = h('input', { type: 'password', autocomplete: 'new-password', required: true, minlength: '8', maxlength: '200' });
    const repeat = h('input', { type: 'password', autocomplete: 'new-password', required: true, minlength: '8', maxlength: '200' });
    const savePassword = h('button', { class: 'btn primary', type: 'submit' }, user.has_password ? 'Canvia la contrasenya' : 'Defineix la contrasenya');
    passwordCard = h('form',
      {
        class: 'card',
        style: { 'max-width': '520px' },
        onSubmit: (event) => {
          event.preventDefault();
          if (next.value !== repeat.value) return showError(new Error('Les dues contrasenyes noves no coincideixen.'));
          return run(savePassword, async () => {
            await api.put('/api/profile/password', { current_password: current.value, new_password: next.value });
            toast(user.has_password ? 'Contrasenya canviada.' : 'Contrasenya definida. Ja pots entrar amb el correu i la contrasenya.');
            await start();
          });
        },
      },
      h('h2', {}, 'Contrasenya'),
      h('p', { class: 'muted' }, user.has_password
        ? 'Pots entrar amb el teu correu i aquesta contrasenya, a més del compte institucional.'
        : 'Si no vols fer servir el compte institucional, defineix una contrasenya i podràs entrar amb el teu correu.'),
      user.has_password ? field('Contrasenya actual', current) : null,
      field('Contrasenya nova', next, 'Almenys 8 caràcters.'),
      field('Repeteix la contrasenya nova', repeat),
      savePassword);
  }

  append(view,
    h('div', { class: 'page-header' }, h('h1', {}, 'El meu perfil')),
    h('form',
      {
        class: 'card',
        style: { 'max-width': '520px' },
        onSubmit: (event) => {
          event.preventDefault();
          run(save, async () => {
            await api.patch('/api/profile', { name: name.value });
            toast('Nom actualitzat.');
            await start();
          });
        },
      },
      h('h2', {}, 'Les meves dades'),
      field('Nom', name),
      h('div', { class: 'field' }, h('label', {}, 'Correu'), h('div', {}, user.email)),
      h('div', { class: 'field' }, h('label', {}, 'Rol'), h('div', {}, ROLE_LABELS[user.role])),
      save),
    passwordCard
  );
}

// ---- Bootstrap -----------------------------------------------------------------------

async function start() {
  try {
    state.session = await loadSession();
    await renderRoute();
  } catch (err) {
    append(clear(root), h('p', { class: 'loading' }, "No s'ha pogut carregar l'aplicació."));
    showError(err);
  }
}

window.addEventListener('hashchange', () => {
  if (state.session) renderRoute();
});
start();
