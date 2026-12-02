// Statistics of a project, of a group and of a student, drawn as charts.
// Teachers see the three levels (project -> group -> student); a student
// sees their own numbers and those of their group.
//
// The charts are plain elements and SVG: bars made of segments, a ring and a
// grid of percentages. A colour never says anything by itself: every segment
// carries its number, and every chart its legend and a text for screen readers.
import { api } from '../api.js';
import { followProjects } from '../realtime.js';
import { append, groupLabel, h, tagChip } from '../ui.js';

const percent = (part, total) => (total ? Math.round((part / total) * 100) : 0);
const tasks = (n) => `${n} ${n === 1 ? 'tasca' : 'tasques'}`;
// Parts of a task, the way they are written here: "3,5".
const decimal = new Intl.NumberFormat('ca-ES', { maximumFractionDigits: 1 });
const signed = new Intl.NumberFormat('ca-ES', { maximumFractionDigits: 1, signDisplay: 'exceptZero' });

// ---- Chart pieces ---------------------------------------------------------------

// A row of headline numbers: [label, value, note].
function tiles(items) {
  return h('div', { class: 'stat-tiles' }, items.map(([label, value, note]) =>
    h('div', { class: 'stat-tile' },
      h('div', { class: 'stat-tile-label' }, label),
      h('div', { class: 'stat-tile-value' }, String(value), note ? h('span', { class: 'stat-tile-note' }, note) : null))));
}

// One bar split into segments: [{ value, kind, name }]. `kind` picks the
// colour (a class), `name` is who or what the segment is. A segment shows its
// name when there is room for it, and its number always.
function bar(segments, total) {
  const shown = segments.filter((segment) => segment.value > 0);
  const summary = shown.map((segment) => `${segment.name}: ${segment.value}`).join(', ');
  return h('div', { class: 'stat-bar', role: 'img', 'aria-label': summary || 'Cap tasca' },
    shown.map((segment) => {
      const share = percent(segment.value, total);
      return h('span', {
        class: `stat-seg ${segment.kind}`,
        title: `${segment.name}: ${segment.value}`,
        style: { 'flex-grow': String(segment.value) },
      }, share >= 22 && segment.short ? `${segment.short} ${segment.value}` : String(segment.value));
    }));
}

function legend(items) {
  return h('ul', { class: 'stat-legend' }, items.map(([kind, text]) =>
    h('li', {}, h('span', { class: `stat-key ${kind}`, 'aria-hidden': 'true' }), text)));
}

// A ring split into segments, with a figure in the middle.
function ring(segments, total, figure, note) {
  const SVG = 'http://www.w3.org/2000/svg';
  const RADIUS = 40;
  const LENGTH = 2 * Math.PI * RADIUS;
  const GAP = 2; // Between two segments, so they never touch.
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 120 120');
  svg.setAttribute('class', 'stat-ring');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', segments.filter((s) => s.value > 0).map((s) => `${s.name}: ${s.value}`).join(', ') || 'Cap tasca');
  const turn = document.createElementNS(SVG, 'g');
  turn.setAttribute('transform', 'rotate(-90 60 60)');
  let start = 0;
  for (const segment of segments) {
    if (!segment.value || !total) continue;
    const length = (segment.value / total) * LENGTH;
    const arc = document.createElementNS(SVG, 'circle');
    arc.setAttribute('cx', '60');
    arc.setAttribute('cy', '60');
    arc.setAttribute('r', String(RADIUS));
    arc.setAttribute('class', `stat-arc ${segment.kind}`);
    arc.setAttribute('stroke-dasharray', `${Math.max(length - GAP, 0.5)} ${LENGTH}`);
    arc.setAttribute('stroke-dashoffset', String(-start));
    turn.append(arc);
    start += length;
  }
  svg.append(turn);
  const text = (content, y, name) => {
    const el = document.createElementNS(SVG, 'text');
    el.setAttribute('x', '60');
    el.setAttribute('y', String(y));
    el.setAttribute('class', name);
    el.textContent = content;
    svg.append(el);
  };
  text(figure, 60, 'stat-ring-figure');
  text(note, 76, 'stat-ring-note');
  return svg;
}

// A label (as its chip), a bar and a figure at the end.
const labelRow = (label, chart, figure) =>
  h('div', { class: 'stat-row' }, h('div', { class: 'stat-row-name' }, tagChip(label)), chart, h('div', { class: 'stat-row-figure' }, figure));

const card = (title, ...content) => h('section', { class: 'card stat-card' }, h('h2', {}, title), content);

// ---- The equal share ----------------------------------------------------------------

const SHARE_STATES = { under: 'Per sota', balanced: 'Equilibrat', over: 'Per sobre' };

// How the finished work was shared out, over the same length cut in equal
// parts: who did more or less than their part shows by comparing the two.
// Below, the same in words for each person. `kindOf` gives each person the
// colour they have in the other charts. The teaching staff get everybody; a
// student gets themself next to the rest of the group.
function shareCard(data, kindOf) {
  const { fair } = data;
  if (!fair) return null;
  const mine = !data.can_manage;
  const own = data.members.filter((member) => member.id !== null);
  const known = own.reduce((total, member) => total + member.credit, 0);
  const segments = data.members.map((member) => ({
    // The rest of the group together: what is left of the whole.
    value: member.id === null ? Math.max(0, fair.credited - known) : member.credit,
    kind: kindOf.get(member.id),
    name: mine && member.id !== null ? 'Tu' : member.name,
  })).filter((segment) => segment.value > 0);
  const amount = (value) => `${decimal.format(value)} ${value === 1 ? 'tasca' : 'tasques'}`;
  // The margin, in tasks and as a part of the bar. A student only has one
  // division of their own: the one where their segment ends.
  const margin = Math.round((fair.high - fair.share) * 100) / 100;
  const zoned = fair.measured && fair.credited > 0;
  const reach = zoned ? (margin / fair.credited) * 100 : 0;
  const divisions = Array.from({ length: mine ? 1 : fair.size - 1 }, (_, index) => ((index + 1) / fair.size) * 100);

  const sentence = (member) => {
    const gap = Math.round((member.credit - fair.share) * 10) / 10;
    const [has, their] = mine ? ['Has', 'teva'] : [`${member.name} ha`, 'seva'];
    if (gap === 0) return `${has} fet just la ${their} part`;
    return `${has} fet ${amount(Math.abs(gap))} ${gap > 0 ? 'més' : 'menys'} que la ${their} part`;
  };

  return card('Repartiment de la feina',
    h('p', { class: 'share-total' },
      `${decimal.format(fair.credited)} ${fair.credited === 1 ? 'tasca finalitzada' : 'tasques finalitzades'} entre ${fair.size} persones `,
      `(equitatiu serien ${decimal.format(fair.share)})`),
    h('p', { class: 'muted share-caption' }, "Com s'ha repartit"),
    h('div', { class: 'share-bar', role: 'img', 'aria-label': segments.map((segment) => `${segment.name}: ${decimal.format(segment.value)}`).join(', ') || 'Cap tasca finalitzada' },
      segments.map((segment) => h('span', {
        class: `stat-seg ${segment.kind}`,
        title: `${segment.name}: ${decimal.format(segment.value)}`,
        style: { 'flex-grow': String(segment.value) },
      }, `${segment.name} ${decimal.format(segment.value)}`))),
    // The same length in equal parts, one per person of the group. Around
    // each division, hatched, how far the real one may be and still count as
    // balanced: where a segment of the bar above ends is compared with it.
    // (It is exact for the first and the last person; whoever is in between
    // depends on two divisions, and the sentences below say it exactly.)
    h('div', {
      class: 'share-equal',
      role: 'img',
      'aria-label': `A parts iguals: ${decimal.format(fair.share)} per persona${zoned ? `, amb un marge de ${amount(margin)}` : ''}`,
    },
      zoned ? divisions.map((at) => h('span', { class: 'share-zone', style: { left: `${Math.max(0, at - reach)}%`, width: `${Math.min(100, at + reach) - Math.max(0, at - reach)}%` } })) : null,
      Array.from({ length: fair.size - 1 }, (_, index) => h('span', { class: 'share-division', style: { left: `${((index + 1) / fair.size) * 100}%` } })),
      Array.from({ length: fair.size }, (_, index) => h('span', { class: 'share-slot', style: { left: `${((index + 0.5) / fair.size) * 100}%` } }, decimal.format(fair.share)))),
    zoned
      ? h('p', { class: 'muted share-key' }, h('span', { class: 'share-zone-key', 'aria-hidden': 'true' }), `Marge acceptat al voltant de cada divisió (±${amount(margin)})`)
      : null,
    fair.measured
      ? h('ul', { class: 'share-people' }, own.map((member) => h('li', {},
          h('span', { class: `stat-key ${kindOf.get(member.id)}`, 'aria-hidden': 'true' }),
          h('span', {}, sentence(member)),
          member.share_state ? h('span', { class: `share-state ${member.share_state}` }, SHARE_STATES[member.share_state]) : null)))
      : h('p', { class: 'muted' }, 'Encara és aviat per valorar-ho: cal, de mitjana, una tasca finalitzada per persona.'),
    h('p', { class: 'muted share-note' }, 'Una tasca feta entre dues persones compta mitja per a cadascuna.'));
}

// ---- Over time ----------------------------------------------------------------------

const dayMonth = new Intl.DateTimeFormat('ca-ES', { day: 'numeric', month: 'short', timeZone: 'UTC' });

// Tasks finished each week, a column per week split by who finished them
// (with the colours of the other charts). It tells steady work from a last
// minute rush, which the totals cannot.
function weeksCard(data, kindOf) {
  if (data.weeks.length === 0) return null;
  const mine = !data.can_manage;
  const nameOf = (id) => {
    const member = data.members.find((one) => one.id === id);
    return mine && id !== null ? 'Tu' : member.name;
  };
  const totalOf = (week) => week.staff + week.members.reduce((sum, member) => sum + member.solved, 0);
  const most = Math.max(1, ...data.weeks.map(totalOf));
  return card('Tasques finalitzades per setmana',
    h('div', { class: 'week-chart' }, data.weeks.map((week) => {
      const parts = [
        ...week.members.map((member) => ({ value: member.solved, kind: kindOf.get(member.id), name: nameOf(member.id) })),
        { value: week.staff, kind: 'who-staff', name: 'Professorat' },
      ].filter((part) => part.value > 0);
      const total = totalOf(week);
      const text = `Setmana del ${dayMonth.format(new Date(week.week))}: ${total ? parts.map((part) => `${part.name} ${part.value}`).join(', ') : 'cap tasca'}`;
      return h('div', { class: 'week-col', role: 'img', 'aria-label': text, title: text },
        h('div', { class: 'week-total' }, total ? String(total) : ''),
        h('div', { class: 'week-stack' }, parts.map((part) =>
          h('span', { class: `week-part ${part.kind}`, style: { height: `${(part.value / most) * 100}%` } }, part.value > 0 && most <= 8 ? String(part.value) : ''))),
        h('div', { class: 'week-label' }, dayMonth.format(new Date(week.week))));
    })),
    h('p', { class: 'muted week-note' }, 'Cada columna és una setmana (el dia és el dilluns). Compten les tasques que ara estan finalitzades, a la setmana en què es van tancar.'));
}

// Every student of the group side by side, for the teaching staff.
function comparisonCard(data) {
  if (!data.can_manage || data.students.length < 2) return null;
  const jump = (student) => h('button', {
    class: 'link-button',
    type: 'button',
    onClick: () => {
      const target = document.getElementById(`stat-student-${student.id}`);
      if (!target) return;
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      target.focus({ preventScroll: true });
    },
  }, student.name);
  return card('Comparació per alumne',
    h('div', { class: 'stat-compare-wrap' },
      h('table', { class: 'stat-compare' },
        h('thead', {}, h('tr', {},
          h('th', { scope: 'col' }, 'Persona'),
          h('th', { scope: 'col', class: 'num' }, 'Finalitzades'),
          h('th', { scope: 'col', class: 'num' }, 'Hi ha participat'),
          data.fair ? h('th', { scope: 'col', class: 'num' }, 'Part de la feina') : null,
          data.fair ? h('th', { scope: 'col' }, 'Repartiment') : null)),
        h('tbody', {}, data.students.map((student) => h('tr', {},
          h('th', { scope: 'row' }, jump(student)),
          h('td', { class: 'num' }, String(student.solved)),
          h('td', { class: 'num' }, String(student.participated)),
          data.fair ? h('td', { class: 'num' }, `${decimal.format(student.credit)} · ${percent(student.credit, data.fair.credited)}%`) : null,
          data.fair
            ? h('td', {}, student.share_state
                ? h('span', { class: `share-state ${student.share_state}` }, SHARE_STATES[student.share_state])
                : h('span', { class: 'muted' }, 'Encara és aviat'))
            : null))))));
}

// ---- A student --------------------------------------------------------------------

// One person of the group: `data` is the group they belong to.
function studentSection(student, data, projectId) {
  const mine = student.is_me && !data.can_manage;
  const groupSolved = data.status.completed;
  return h('section', { class: 'stats stat-student', id: `stat-student-${student.id}`, tabindex: '-1' },
    h('div', { class: 'stat-student-head' },
      h('h3', {}, mine ? 'Les meves tasques' : student.name),
      data.can_manage
        ? h('a', { class: 'btn small', href: `#/projects/${projectId}/students/${student.id}` }, "Detall de l'activitat")
        : null),
    tiles([
      ['Finalitzades', student.solved, ` de ${data.total}`],
      [mine ? 'Hi he participat' : 'Hi ha participat', student.participated],
      data.fair
        ? ['Part de la feina del grup', `${percent(student.credit, data.fair.credited)}%`, ` equitatiu: ${percent(1, data.fair.size)}%`]
        : ['Part del que ha finalitzat el grup', `${percent(student.solved, groupSolved)}%`, ` ${student.solved} de ${groupSolved}`],
    ]),
    data.total === 0 ? null : card(mine ? 'Les meves tasques per etiqueta' : 'Tasques per etiqueta',
      legend([
        ['seg-solved', mine ? 'Finalitzades per mi' : 'Finalitzades'],
        ['seg-part', mine ? 'Hi he participat' : 'Hi ha participat'],
        ['seg-none', mine ? 'No hi he intervingut' : 'No hi ha intervingut'],
      ]),
      student.labels.map((label) => labelRow(label,
        bar([
          { value: label.solved, kind: 'seg-solved', name: 'Finalitzades' },
          { value: label.participated, kind: 'seg-part', name: 'Participació' },
          { value: label.total - label.solved - label.participated, kind: 'seg-none', name: 'Sense intervenir-hi' },
        ], label.total),
        `${label.solved + label.participated} de ${label.total}`)),
      student.solved + student.participated === 0 ? h('p', { class: 'muted' }, mine ? 'Encara no has intervingut en cap tasca.' : 'Encara no ha intervingut en cap tasca.') : null));
}

// ---- A group ------------------------------------------------------------------------

// Each person keeps one colour in the ring and in every bar. A student sees
// two: "me" and the rest of the group.
function groupSection(data) {
  const kindOf = new Map(data.members.map((member, index) => [member.id, member.id === null ? 'who-rest' : `who-${index % 6}`]));
  const solved = data.status.completed;
  const open = data.total - solved;
  const firstName = (name) => name.split(/\s+/)[0];
  const nameOf = (member) => (member.is_me && !data.can_manage ? `${member.name} (tu)` : member.name);
  const segments = (members, staff, rest) => [
    ...members.map((member) => ({ value: member.solved, kind: kindOf.get(member.id), name: nameOf(member), short: member.id === null ? 'Resta' : firstName(member.name) })),
    { value: staff, kind: 'who-staff', name: 'Professorat', short: 'Prof.' },
    { value: rest, kind: 'seg-none', name: 'Sense finalitzar' },
  ];
  // For the teaching staff a name leads to that person's part of the page.
  const jump = (member) => h('button', {
    class: 'link-button',
    type: 'button',
    onClick: () => {
      const target = document.getElementById(`stat-student-${member.id}`);
      if (!target) return;
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      target.focus({ preventScroll: true });
    },
  }, member.name);

  return h('div', { class: 'stats' },
    tiles([
      ['Finalitzat', `${percent(solved, data.total)}%`, ` ${solved} de ${data.total}`],
      ['En curs', data.status.in_progress],
      ['Bloquejades', data.status.blocked],
      ['Sense responsable', data.unassigned],
    ]),
    data.total === 0 ? h('div', { class: 'empty' }, 'Aquest projecte encara no té tasques.') : [
      card('Qui ha finalitzat què',
        data.can_manage ? null : h('p', { class: 'muted' }, 'Hi veus les teves tasques i, plegades, les de la resta del grup.'),
        h('div', { class: 'stat-split' },
          ring(segments(data.members, data.staff_solved, open), data.total, `${percent(solved, data.total)}%`, `${solved} de ${data.total}`),
          h('ul', { class: 'stat-people' },
            data.members.map((member) => h('li', {},
              h('span', { class: `stat-key ${kindOf.get(member.id)}`, 'aria-hidden': 'true' }),
              data.can_manage ? jump(member) : h('span', {}, nameOf(member)),
              h('span', { class: 'muted' }, `${tasks(member.solved)} · ${percent(member.solved, data.total)}%`))),
            data.staff_solved
              ? h('li', {}, h('span', { class: 'stat-key who-staff', 'aria-hidden': 'true' }), h('span', {}, 'Finalitzades pel professorat'),
                  h('span', { class: 'muted' }, `${tasks(data.staff_solved)} · ${percent(data.staff_solved, data.total)}%`))
              : null,
            h('li', {}, h('span', { class: 'stat-key seg-none', 'aria-hidden': 'true' }), h('span', {}, 'Sense finalitzar'),
              h('span', { class: 'muted' }, `${tasks(open)} · ${percent(open, data.total)}%`))))),
      shareCard(data, kindOf),
      weeksCard(data, kindOf),
      card('Finalitzat per etiqueta',
        h('p', { class: 'muted' }, 'Una tasca amb dues etiquetes compta a totes dues.'),
        data.labels.map((label) => {
          const done = label.total - label.active - label.pending;
          return labelRow(label, bar(segments(label.members, label.staff_solved, label.active + label.pending), label.total), `${percent(done, label.total)}%`);
        })),
    ]);
}

// The page of a group: the group first, and below it each of its students
// (all of them for the teaching staff, only themself for a student).
function groupPage(data, projectId) {
  return [
    groupSection(data),
    comparisonCard(data),
    data.students.map((student) => studentSection(student, data, projectId)),
  ];
}

// ---- The whole project (teachers) --------------------------------------------------

// Groups down, labels across: how much of each label each group has finished.
// With many labels the grid scrolls sideways inside its box, and the groups
// stay in view at its left.
function projectSection(data) {
  if (data.groups.length === 0) return h('div', { class: 'empty' }, 'Aquest projecte encara no té grups.');
  const heat = (value) => `heat-${Math.min(4, Math.floor(value / 20))}`;
  // How the finished work is shared out inside the group, in a word.
  const balance = (state) => {
    if (!state) return h('span', { class: 'muted', title: "Grup d'una sola persona" }, '–');
    if (!state.measured) return h('span', { class: 'muted', title: 'Cal, de mitjana, una tasca finalitzada per persona' }, 'Aviat');
    return state.outside === 0
      ? h('span', { class: 'share-state balanced' }, 'Equilibrat')
      : h('span', { class: 'share-state under' }, `${state.outside} fora del marge`);
  };
  return h('div', { class: 'stats' },
    h('div', { class: 'notice' }, data.project.stats_visible
      ? "L'alumnat també veu les estadístiques: les del seu grup i, a sota, les seves, sense les dels companys."
      : "Ara només les veu el professorat. Per mostrar-les a l'alumnat, activa «Mostra les estadístiques» a «Edita el projecte»."),
    h('div', { class: 'stat-grid-wrap' },
        h('table', { class: 'stat-grid' },
          h('thead', {}, h('tr', {},
            h('th', { scope: 'col', class: 'stat-grid-group' }, 'Grup'),
            h('th', { scope: 'col', class: 'num' }, 'Total'),
            h('th', { scope: 'col', class: 'num' }, 'Repartiment'),
            data.labels.map((label) => h('th', { scope: 'col', class: 'num' }, tagChip(label))))),
          h('tbody', {}, data.groups.map((group) =>
            h('tr', {},
              h('th', { scope: 'row', class: 'stat-grid-group' },
                h('div', { class: 'group-cell' },
                  h('strong', {}, groupLabel(group.group_number, group.name)),
                  h('a', {
                    class: 'btn tiny',
                    href: `#/projects/${data.project.id}/stats/group/${group.id}`,
                    'aria-label': `Estadístiques del ${groupLabel(group.group_number, group.name)}`,
                  }, 'Stats'),
                  h('small', { class: 'group-cell-people muted' }, group.members.map((member) => member.name).join(', ')))),
              h('td', { class: `num stat-heat ${heat(group.percent)}`, title: `${group.status.completed} de ${group.total}` }, `${group.percent}%`),
              h('td', { class: 'num stat-balance' }, balance(group.balance)),
              data.labels.map((label) => {
                const cell = group.labels[label.id];
                const value = percent(cell.solved, cell.total);
                return h('td', { class: `num stat-heat ${heat(value)}`, title: `${cell.solved} de ${cell.total}` }, cell.total ? `${value}%` : '–');
              })))))));
}

// ---- Pages --------------------------------------------------------------------------

// Content that reads itself again whenever a board of the project changes.
// `after` runs each time it has been drawn.
async function live(projectId, read, after = () => {}) {
  const holder = h('div', {}, await read());
  followProjects(holder, [Number(projectId)], async () => {
    holder.replaceChildren(...[await read()].flat(Infinity).filter(Boolean));
    after();
  });
  return holder;
}

// The statistics tab of the project page (teachers). Only the page scrolls
// up and down: once the header of the grid has scrolled out it is kept just
// under the top bar, down to the last row (as in the progress matrix).
export async function liveProjectStats(projectId, ctx) {
  let holder = null;
  function stick() {
    const table = holder && holder.querySelector('.stat-grid');
    if (!table) return;
    const head = table.tHead;
    const bar = document.querySelector('.topbar');
    const under = bar ? bar.getBoundingClientRect().bottom : 0;
    const lastRow = table.tBodies[0].lastElementChild;
    const most = table.offsetHeight - head.offsetHeight - (lastRow ? lastRow.offsetHeight : 0);
    const shift = Math.max(0, Math.min(under - table.getBoundingClientRect().top, most));
    table.style.setProperty('--stick', `${Math.round(shift)}px`);
    table.classList.toggle('stuck', shift > 0);
  }
  let frame = null;
  const onScroll = () => {
    if (frame === null) frame = requestAnimationFrame(() => { frame = null; stick(); });
  };
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onScroll);
  ctx.onLeave(() => {
    window.removeEventListener('scroll', onScroll);
    window.removeEventListener('resize', onScroll);
    if (frame !== null) cancelAnimationFrame(frame);
  });
  holder = await live(projectId, async () => projectSection(await api.get(`/api/projects/${projectId}/stats`)), stick);
  return holder;
}

// The first read is already made when the page is built; later ones are new.
function reader(first, again) {
  let used = false;
  return async () => {
    const data = used ? await again() : first;
    used = true;
    return data;
  };
}

// Page for students, who have no project page of their own: their group and,
// below it, their own numbers.
export async function renderStudentStats(view, project) {
  const path = `/api/groups/${project.my_group_id}/stats`;
  const data = reader(await api.get(path), () => api.get(path));
  append(view,
    h('div', { class: 'page-header' },
      h('div', { class: 'titles' },
        h('div', { class: 'breadcrumb' },
          h('a', { href: '#/' }, 'Els meus projectes'), ' / ',
          h('a', { href: `#/groups/${project.my_group_id}` }, project.name)),
        h('h1', {}, 'Estadístiques'))),
    await live(project.id, async () => groupPage(await data(), project.id)));
}

// Page of one group, for the teaching staff (a student who opens it gets the
// same as on their own page).
export async function renderStatsDetail(view, [projectId, kind, id]) {
  if (kind === 'student') {
    // There used to be a page per student: it is now part of the group's.
    const project = await api.get(`/api/projects/${projectId}`);
    const group = project.groups.find((one) => one.students.some((student) => String(student.id) === id));
    window.location.replace(group ? `#/projects/${projectId}/stats/group/${group.id}` : `#/projects/${projectId}/stats`);
    return;
  }
  const path = `/api/groups/${id}/stats`;
  const first = await api.get(path);
  const data = reader(first, () => api.get(path));
  append(view,
    h('div', { class: 'page-header' },
      h('div', { class: 'titles' },
        h('div', { class: 'breadcrumb' },
          h('a', { href: '#/' }, first.can_manage ? 'Projectes' : 'Els meus projectes'), ' / ',
          h('a', { href: first.can_manage ? `#/projects/${projectId}/stats` : `#/groups/${id}` }, first.project.name),
          first.can_manage ? ' / Estadístiques' : null),
        h('h1', {}, groupLabel(first.group.group_number, first.group.name))),
      h('div', { class: 'actions' }, h('a', { class: 'btn', href: `#/groups/${id}` }, 'Obre el tauler'))),
    await live(projectId, async () => groupPage(await data(), projectId)));
}
