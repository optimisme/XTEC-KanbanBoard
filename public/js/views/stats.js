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

// ---- A student --------------------------------------------------------------------

function studentSection(data, mine) {
  const none = data.total - data.involved;
  return h('div', { class: 'stats' },
    tiles([
      ['Finalitzades', data.solved, data.solved ? ` ${data.solo} en solitari` : null],
      [mine ? 'Hi he participat' : 'Hi ha participat', data.participated],
      [mine ? 'Total en què he intervingut' : 'Total en què ha intervingut', data.involved, ` de ${data.total}`],
      ['Part del que ha finalitzat el grup', `${percent(data.solved, data.group_solved)}%`, ` ${data.solved} de ${data.group_solved}`],
    ]),
    card(mine ? 'Les meves tasques per etiqueta' : 'Tasques per etiqueta',
      data.total === 0
        ? h('p', { class: 'muted' }, 'Aquest projecte encara no té tasques.')
        : [
            legend([
              ['seg-solved', mine ? 'Finalitzades per mi' : 'Finalitzades'],
              ['seg-part', mine ? 'Hi he participat' : 'Hi ha participat'],
              ['seg-none', mine ? 'No hi he intervingut' : 'No hi ha intervingut'],
            ]),
            data.labels.map((label) => labelRow(label,
              bar([
                { value: label.solved, kind: 'seg-solved', name: 'Finalitzades' },
                { value: label.participated, kind: 'seg-part', name: 'Participació' },
                { value: label.total - label.solved - label.participated, kind: 'seg-none', name: 'Sense intervenir-hi' },
              ], label.total),
              `${label.solved + label.participated} de ${label.total}`)),
            none === data.total ? h('p', { class: 'muted' }, mine ? 'Encara no has intervingut en cap tasca.' : 'Encara no ha intervingut en cap tasca.') : null,
          ]));
}

// ---- A group ------------------------------------------------------------------------

// Each person keeps one colour in the ring and in every bar. With names
// hidden there are two: "me" and the rest of the group.
function groupSection(data, projectId) {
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

  return h('div', { class: 'stats' },
    tiles([
      ['Finalitzat', `${percent(solved, data.total)}%`, ` ${solved} de ${data.total}`],
      ['En curs', data.status.in_progress],
      ['Bloquejades', data.status.blocked],
      ['Sense responsable', data.unassigned],
    ]),
    data.total === 0 ? h('div', { class: 'empty' }, 'Aquest projecte encara no té tasques.') : [
      card('Qui ha finalitzat què',
        !data.members_named
          ? h('p', { class: 'muted' }, 'Hi veus les teves tasques i, plegades, les de la resta del grup.')
          : null,
        h('div', { class: 'stat-split' },
          ring(segments(data.members, data.staff_solved, open), data.total, `${percent(solved, data.total)}%`, `${solved} de ${data.total}`),
          h('ul', { class: 'stat-people' },
            data.members.map((member) => h('li', {},
              h('span', { class: `stat-key ${kindOf.get(member.id)}`, 'aria-hidden': 'true' }),
              data.can_manage && member.id !== null
                ? h('a', { href: `#/projects/${projectId}/stats/student/${member.id}` }, member.name)
                : h('span', {}, nameOf(member)),
              h('span', { class: 'muted' },
                `${tasks(member.solved)} · ${percent(member.solved, data.total)}%`,
                member.participated === null ? '' : ` · ha participat en ${member.participated} més`))),
            data.staff_solved
              ? h('li', {}, h('span', { class: 'stat-key who-staff', 'aria-hidden': 'true' }), h('span', {}, 'Finalitzades pel professorat'),
                  h('span', { class: 'muted' }, `${tasks(data.staff_solved)} · ${percent(data.staff_solved, data.total)}%`))
              : null,
            h('li', {}, h('span', { class: 'stat-key seg-none', 'aria-hidden': 'true' }), h('span', {}, 'Sense finalitzar'),
              h('span', { class: 'muted' }, `${tasks(open)} · ${percent(open, data.total)}%`))))),
      card('Finalitzat per etiqueta',
        h('p', { class: 'muted' }, 'Una tasca amb dues etiquetes compta a totes dues.'),
        data.labels.map((label) => {
          const done = label.total - label.active - label.pending;
          return labelRow(label, bar(segments(label.members, label.staff_solved, label.active + label.pending), label.total), `${percent(done, label.total)}%`);
        })),
    ]);
}

// ---- The whole project (teachers) --------------------------------------------------

// Groups down, labels across: how much of each label each group has finished.
function projectSection(data) {
  if (data.groups.length === 0) return h('div', { class: 'empty' }, 'Aquest projecte encara no té grups.');
  const heat = (value) => `heat-${Math.min(4, Math.floor(value / 20))}`;
  return h('div', { class: 'stats' },
    h('div', { class: 'notice' }, data.project.stats_visible
      ? `L'alumnat també veu les estadístiques: cadascú les seves i les del seu grup${data.project.member_stats_visible ? ', amb el nom de cada company' : ', sense el nom dels companys'}.`
      : "Ara només les veu el professorat. Per mostrar-les a l'alumnat, activa «Mostra les estadístiques» a «Edita el projecte»."),
    card('Finalitzat per grup i etiqueta',
      h('p', { class: 'muted' }, "Percentatge de tasques finalitzades. Obre un grup per veure'n el detall i el de cada persona."),
      h('div', { class: 'table-wrap' },
        h('table', { class: 'stat-grid' },
          h('thead', {}, h('tr', {},
            h('th', { scope: 'col' }, 'Grup'),
            h('th', { scope: 'col', class: 'num' }, 'Total'),
            data.labels.map((label) => h('th', { scope: 'col', class: 'num' }, tagChip(label))))),
          h('tbody', {}, data.groups.map((group) =>
            h('tr', {},
              h('th', { scope: 'row' },
                h('a', { href: `#/projects/${data.project.id}/stats/group/${group.id}` }, groupLabel(group.group_number, group.name)),
                h('div', { class: 'muted' }, group.members.map((member) => member.name).join(', '))),
              h('td', { class: `num stat-heat ${heat(group.percent)}`, title: `${group.status.completed} de ${group.total}` }, `${group.percent}%`),
              data.labels.map((label) => {
                const cell = group.labels[label.id];
                const value = percent(cell.solved, cell.total);
                return h('td', { class: `num stat-heat ${heat(value)}`, title: `${cell.solved} de ${cell.total}` }, cell.total ? `${value}%` : '–');
              }))))))));
}

// ---- Pages --------------------------------------------------------------------------

// Content that reads itself again whenever a board of the project changes.
async function live(projectId, read) {
  const holder = h('div', {}, await read());
  followProjects(holder, [Number(projectId)], async () => holder.replaceChildren(await read()));
  return holder;
}

// The statistics tab of the project page (teachers).
export const liveProjectStats = (projectId) =>
  live(projectId, async () => projectSection(await api.get(`/api/projects/${projectId}/stats`)));

const heading = (text) => h('h2', { class: 'stat-heading' }, text);

async function studentAndGroup(projectId, studentId, mine) {
  const student = await api.get(`/api/projects/${projectId}/students/${studentId}/stats`);
  const group = await api.get(`/api/groups/${student.group.id}/stats`);
  return { student, group, content: [
    heading(mine ? 'Les meves tasques' : 'Les seves tasques'),
    studentSection(student, mine),
    heading(mine ? 'El meu grup' : groupLabel(group.group.group_number, group.group.name)),
    groupSection(group, projectId),
  ] };
}

// Page for students, who have no project page of their own: their numbers
// and those of their group.
export async function renderStudentStats(view, project, ctx) {
  const read = async () => (await studentAndGroup(project.id, ctx.user.id, true)).content;
  append(view,
    h('div', { class: 'page-header' },
      h('div', { class: 'titles' },
        h('div', { class: 'breadcrumb' },
          h('a', { href: '#/' }, 'Els meus projectes'), ' / ',
          h('a', { href: `#/groups/${project.my_group_id}` }, project.name)),
        h('h1', {}, 'Estadístiques'))),
    await live(project.id, read));
}

// Pages for teachers below the project: one group, or one student.
export async function renderStatsDetail(view, [projectId, kind, id]) {
  const crumbs = (project) => h('div', { class: 'breadcrumb' },
    h('a', { href: '#/' }, 'Projectes'), ' / ',
    h('a', { href: `#/projects/${projectId}/stats` }, project.name), ' / Estadístiques');

  if (kind === 'group') {
    const first = await api.get(`/api/groups/${id}/stats`);
    let used = false;
    const read = async () => {
      const data = used ? await api.get(`/api/groups/${id}/stats`) : first;
      used = true;
      return groupSection(data, projectId);
    };
    append(view,
      h('div', { class: 'page-header' },
        h('div', { class: 'titles' }, crumbs(first.project), h('h1', {}, groupLabel(first.group.group_number, first.group.name))),
        h('div', { class: 'actions' }, h('a', { class: 'btn', href: `#/groups/${id}` }, 'Obre el tauler'))),
      await live(projectId, read));
    return;
  }

  const first = await studentAndGroup(projectId, id, false);
  let used = false;
  const read = async () => {
    const data = used ? await studentAndGroup(projectId, id, false) : first;
    used = true;
    return data.content;
  };
  append(view,
    h('div', { class: 'page-header' },
      h('div', { class: 'titles' }, crumbs(first.student.project), h('h1', {}, first.student.student.name)),
      h('div', { class: 'actions' },
        first.student.can_manage
          ? h('a', { class: 'btn', href: `#/projects/${projectId}/students/${id}` }, "Detall de l'activitat")
          : null)),
    await live(projectId, read));
}
