// Statistics of a project, of a group and of a student, drawn as charts.
// Teachers see the three levels (project -> group -> student); a student
// sees their own numbers and those of their group.
//
// The charts are plain elements and SVG: bars made of segments, a ring and a
// grid of percentages. A colour never says anything by itself: every segment
// carries its number, and every chart its legend and a text for screen readers.
import { api } from '../api.js';
import { followProjects } from '../realtime.js';
import { append, clear, groupLabel, h, tagChip } from '../ui.js';

const percent = (part, total) => (total ? Math.round((part / total) * 100) : 0);
// Parts of a task, the way they are written here: "3,5".
const decimal = new Intl.NumberFormat('ca-ES', { maximumFractionDigits: 1 });
// The equal part and the distance to it are told more exactly: "2,33", "−1,33".
const precise = new Intl.NumberFormat('ca-ES', { maximumFractionDigits: 2 });
const signedPrecise = new Intl.NumberFormat('ca-ES', { maximumFractionDigits: 2, signDisplay: 'exceptZero' });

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
  const summary = shown.map((segment) => `${segment.name}: ${decimal.format(segment.value)}`).join(', ');
  return h('div', { class: 'stat-bar', role: 'img', 'aria-label': summary || 'Cap tasca' },
    shown.map((segment) => {
      const share = percent(segment.value, total);
      return h('span', {
        class: `stat-seg ${segment.kind}`,
        title: `${segment.name}: ${decimal.format(segment.value)}`,
        style: { 'flex-grow': String(segment.value) },
      }, share >= 22 && segment.short ? `${segment.short} ${decimal.format(segment.value)}` : decimal.format(segment.value));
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
  svg.setAttribute('aria-label', segments.filter((s) => s.value > 0).map((s) => `${s.name}: ${decimal.format(s.value)}`).join(', ') || 'Cap tasca');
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

// How a finished task is counted, wherever a person appears on these pages.
const SHARED_NOTE = 'Una tasca feta entre dues persones compta mitja per a cadascuna.';
const SHARE_STATES = { under: 'Per sota', balanced: 'Equilibrat', over: 'Per sobre' };

// The card of the shared work. A bar per person, from nothing, with what they
// have finished; behind all of them, once, the equal part (the dashed line)
// and the margin around it (the band): a bar that ends inside the band is
// balanced. Next to each bar, how far it is from the equal part and what that
// means. Beside the chart, the ring with the part of every task of the
// project that each person has finished, next to what the teaching staff
// finished and what is left, which have a line of their own below.
// `kindOf` gives each person the colour they have in the other charts,
// `nameOf` their name, and `jump` (for the teaching staff) a name that leads
// to their part of the page. A group of one has nothing to share out: it gets
// its bar and the ring only.
function shareCard(data, kindOf, { ringSegments, jump, nameOf }) {
  const { fair } = data;
  const finished = data.status.completed;
  const judged = Boolean(fair) && fair.measured;
  const amount = (value) => `${decimal.format(value)} ${value === 1 ? 'tasca' : 'tasques'}`;
  const figures = (value) => `${amount(value)} (${percent(value, data.total)}%)`;
  const margin = fair ? Math.round((fair.high - fair.share) * 100) / 100 : 0;

  // The scale: whole tasks, as far as the longest bar or the end of the margin.
  const top = Math.max(1, Math.ceil(Math.max(judged ? fair.high : 0, fair ? fair.share : 0, ...data.members.map((member) => member.credit))));
  const at = (value) => `${Math.min(100, (value / top) * 100)}%`;
  const step = Math.max(1, Math.ceil(top / 8));
  const ticks = [];
  for (let value = 0; value <= top; value += step) ticks.push(value);
  const rows = data.members.length;
  // What somebody has and how far that is from the equal part, in a few
  // words: "7 tasques (10%), 1,33 per sota".
  const words = (member) => {
    const gap = fair ? Math.round((member.credit - fair.share) * 100) / 100 : 0;
    // Exactly the equal part (or nothing to compare with): the figures say it all.
    if (gap === 0) return figures(member.credit);
    return `${figures(member.credit)}, ${precise.format(Math.abs(gap))} ${gap > 0 ? 'per sobre' : 'per sota'}`;
  };

  const inRow = (row) => ({ 'grid-row': String(row) });

  const chart = h('div', { class: 'share-chart' },
    fair
      ? h('div', { class: 'share-top', style: inRow(1) },
          h('span', { style: { left: at(fair.share) } },
            h('strong', {}, `Ideal: ${precise.format(fair.share)}`),
            judged ? h('span', {}, `Marge ±${amount(margin)}`) : null))
      : null,
    // Drawn once, behind every bar.
    fair
      ? h('div', { class: 'share-plot', 'aria-hidden': 'true', style: { 'grid-row': `2 / span ${rows}` } },
          judged ? h('span', { class: 'share-band', style: { left: at(fair.low), width: `calc(${at(fair.high)} - ${at(fair.low)})` } }) : null,
          h('span', { class: 'share-ideal', style: { left: at(fair.share) } }))
      : null,
    data.members.map((member, index) => {
      const gap = fair ? member.credit - fair.share : 0;
      const state = judged ? member.share_state : null;
      const said = `${nameOf(member)}: ${amount(member.credit)}${fair ? `, ${signedPrecise.format(gap)} respecte a l'ideal` : ''}${state ? `, ${SHARE_STATES[state].toLowerCase()}` : ''}`;
      return [
        h('div', { class: 'share-name', style: inRow(index + 2) }, jump ? jump(member) : nameOf(member)),
        h('div', { class: 'share-cell', style: inRow(index + 2), role: 'img', 'aria-label': said, title: said },
          h('span', { class: `share-fill ${kindOf.get(member.id)}`, style: { width: at(member.credit) } }, decimal.format(member.credit))),
        h('div', { class: 'share-figure', style: inRow(index + 2) },
          // In words where there is room, as a number where there is not.
          h('span', { class: 'share-words' }, words(member)),
          fair ? h('span', { class: 'share-number' }, signedPrecise.format(gap)) : null,
          state ? h('span', { class: `share-state ${state}` }, SHARE_STATES[state]) : null),
      ];
    }),
    h('div', { class: 'share-axis', 'aria-hidden': 'true', style: inRow(rows + 2) },
      ticks.map((value) => h('span', { style: { left: at(value) } }, String(value)))));

  const row = (kind, name, value) => h('li', {},
    h('span', { class: `stat-key ${kind}`, 'aria-hidden': 'true' }),
    h('span', {}, `${name}: ${figures(value)}`));

  return card('Repartiment de la feina',
    fair
      ? h('p', { class: 'share-total' },
          `${decimal.format(fair.credited)} ${fair.credited === 1 ? 'tasca finalitzada' : 'tasques finalitzades'} entre ${fair.size} persones `,
          `(equitatiu serien ${precise.format(fair.share)})`)
      : null,
    h('p', { class: 'muted' }, SHARED_NOTE),
    h('div', { class: 'share-body' },
      chart,
      ring(ringSegments, data.total, `${percent(finished, data.total)}%`, `${finished} de ${data.total}`)),
    judged
      ? h('p', { class: 'muted share-key' }, h('span', { class: 'share-band-key', 'aria-hidden': 'true' }), 'Marge de repartiment acceptable')
      : null,
    fair && !judged
      ? h('p', { class: 'muted share-early' }, 'Encara és aviat per valorar el repartiment: cal, de mitjana, una tasca finalitzada per persona.')
      : null,
    h('ul', { class: 'share-people' },
      data.staff_solved ? row('who-staff', 'Finalitzades pel professorat', data.staff_solved) : null,
      row('seg-none', 'Sense finalitzar', data.total - finished)));
}

// ---- Over time ----------------------------------------------------------------------

const dayMonth = new Intl.DateTimeFormat('ca-ES', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const weekday = new Intl.DateTimeFormat('ca-ES', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' });
const weekdayShort = new Intl.DateTimeFormat('ca-ES', { weekday: 'short', timeZone: 'UTC' });
// "29 nov": the day and the month, as short as they go.
const shortDate = (date) => dayMonth.formatToParts(date)
  .filter((part) => part.type === 'day' || part.type === 'month')
  // The month comes as "de nov." or "d'abr.": only its name is wanted.
  .map((part) => part.value.replace(/^de\s+|^d[’']/, '').replace('.', ''))
  .join(' ');

// Whether the card of the finished tasks shows weeks or days. It is kept
// while the page is open, so a board that changes does not turn it back.
let timeStep = 'weeks';

// Tasks finished over time: a column per week or per day (a switch chooses),
// split by who finished them, with the colours of the other charts. It tells
// steady work from a last minute rush, which the totals cannot; by day, also
// whether it all happened the evening before.
function timeCard(data, kindOf) {
  if (data.weeks.length === 0) return null;
  const nameOf = (id) => data.members.find((one) => one.id === id).name;
  const totalOf = (step) => Math.round((step.staff + step.members.reduce((sum, member) => sum + member.credit, 0)) * 100) / 100;
  const staffed = data.weeks.some((week) => week.staff > 0);

  const STEPS = {
    weeks: {
      title: 'Tasques finalitzades per setmana',
      steps: data.weeks.map((week) => ({ ...week, date: new Date(week.week) })),
      said: (date) => `Setmana del ${dayMonth.format(date)}`,
      // Turned like the days, so both charts read the same way.
      label: (date) => h('span', { class: 'turned' }, shortDate(date)),
    },
    days: {
      title: 'Tasques finalitzades per dia',
      steps: data.days.map((day) => ({ ...day, date: new Date(day.day) })),
      said: (date) => weekday.format(date),
      // Under each column, turned, the day of the week; the Sunday carries
      // the date, which places the whole week.
      label: (date) => h('span', { class: `turned${date.getUTCDay() === 0 ? ' dated' : ''}` },
        date.getUTCDay() === 0 ? shortDate(date) : weekdayShort.format(date)),
    },
  };

  function chart(kind) {
    const { steps, said, label } = STEPS[kind];
    const most = Math.max(1, ...steps.map(totalOf));
    return steps.map((step) => {
      const parts = [
        ...step.members.map((member) => ({ value: member.credit, kind: kindOf.get(member.id), name: nameOf(member.id) })),
        { value: step.staff, kind: 'who-staff', name: 'Professorat' },
      ].filter((part) => part.value > 0);
      const total = totalOf(step);
      const text = `${said(step.date)}: ${total ? parts.map((part) => `${part.name} ${decimal.format(part.value)}`).join(', ') : 'cap tasca'}`;
      const weekend = kind === 'days' && [0, 6].includes(step.date.getUTCDay());
      return h('div', { class: `week-col${weekend ? ' weekend' : ''}`, role: 'img', 'aria-label': text, title: text },
        h('div', { class: 'week-total' }, total ? decimal.format(total) : ''),
        h('div', { class: 'week-stack' }, parts.map((part) =>
          h('span', { class: `week-part ${part.kind}`, style: { height: `${(part.value / most) * 100}%` } },
            // Each part says how much it is, by day too: a task shared by two
            // people shows as two halves, and without the numbers that reads
            // as two people for one task. Only a part too short for its
            // number has none, however many tasks the tallest column has.
            part.value / most >= 0.12 ? decimal.format(part.value) : ''))),
        h('div', { class: 'week-label' }, label(step.date)));
    });
  }

  const titleEl = h('h2', {}, STEPS[timeStep].title);
  const chartEl = h('div', { class: `week-chart ${timeStep}` }, chart(timeStep));
  // Whose each colour is, in the order they are stacked in a column; by day,
  // also what the grey behind a column is. That one goes first: the legend is
  // set to the right, so the names stay where they are when it comes and goes.
  const legendEl = legend([
    ['weekend', 'Cap de setmana'],
    ...data.members.map((member) => [kindOf.get(member.id), member.name]),
    ...(staffed ? [['who-staff', 'Professorat']] : []),
  ]);
  const weekendEl = legendEl.firstElementChild;
  weekendEl.hidden = timeStep !== 'days';
  const buttons = Object.entries({ weeks: 'Setmanes', days: 'Dies' }).map(([kind, text]) => {
    const button = h('button', { class: 'btn tiny', type: 'button', 'aria-pressed': String(kind === timeStep) }, text);
    button.addEventListener('click', () => {
      if (kind === timeStep) return;
      timeStep = kind;
      for (const other of buttons) other.setAttribute('aria-pressed', String(other === button));
      // The chart fades out, changes and comes back.
      chartEl.classList.add('fading');
      setTimeout(() => {
        titleEl.textContent = STEPS[kind].title;
        weekendEl.hidden = kind !== 'days';
        chartEl.className = `week-chart ${kind} fading`;
        append(clear(chartEl), chart(kind));
        requestAnimationFrame(() => chartEl.classList.remove('fading'));
      }, 160);
    });
    return button;
  });

  return h('section', { class: 'card stat-card' },
    h('div', { class: 'stat-card-head' },
      titleEl,
      h('div', { class: 'step-switch', role: 'group', 'aria-label': 'Agrupa les tasques finalitzades' }, buttons)),
    legendEl,
    chartEl,
    h('p', { class: 'muted week-note' }, 'Compten les tasques que ara estan finalitzades, repartides entre qui hi ha intervingut.'));
}

// ---- A student --------------------------------------------------------------------

// One person of the group: `data` is the group they belong to. Everything
// is in the unit of the rest of the page: the part of the finished tasks that
// is theirs, next to the tasks they are still working on.
function studentSection(student, data, projectId) {
  const mine = student.is_me && !data.can_manage;
  const working = mine ? 'Hi estic treballant' : 'Hi està treballant';
  return h('section', { class: 'stats stat-student', id: `stat-student-${student.id}`, tabindex: '-1' },
    h('div', { class: 'stat-student-head' },
      h('h3', {}, mine ? 'Les meves tasques' : student.name),
      data.can_manage
        ? h('a', { class: 'btn small', href: `#/projects/${projectId}/students/${student.id}` }, "Detall de l'activitat")
        : null),
    tiles([
      ['Feina finalitzada', decimal.format(student.credit), ` de ${data.total} tasques`],
      [working, student.open, student.open === 1 ? ' tasca oberta' : ' tasques obertes'],
      data.fair
        ? ['Part de la feina del grup', `${percent(student.credit, data.fair.credited)}%`, ` equitatiu: ${percent(1, data.fair.size)}%`]
        : ['Part del que ha finalitzat el grup', `${percent(student.credit, data.status.completed)}%`, ` ${decimal.format(student.credit)} de ${data.status.completed}`],
    ]),
    data.total === 0 ? null : card(mine ? 'Les meves tasques per etiqueta' : 'Tasques per etiqueta',
      legend([
        ['seg-solved', mine ? 'Finalitzat per mi' : 'Finalitzat'],
        ['seg-part', working],
        ['seg-none', "Resta de l'etiqueta"],
      ]),
      student.labels.map((label) => labelRow(label,
        bar([
          { value: label.credit, kind: 'seg-solved', name: 'Finalitzat' },
          { value: label.open, kind: 'seg-part', name: working },
          { value: Math.max(0, label.total - label.credit - label.open), kind: 'seg-none', name: 'Resta' },
        ], label.total),
        `${decimal.format(label.credit)} de ${label.total}`)),
      student.credit === 0 && student.open === 0 ? h('p', { class: 'muted' }, mine ? 'Encara no has intervingut en cap tasca.' : 'Encara no ha intervingut en cap tasca.') : null));
}

// ---- A group ------------------------------------------------------------------------

// Each person keeps one colour in the ring and in every bar. The group is
// shown the same to its students and to the teaching staff.
function groupSection(data) {
  const kindOf = new Map(data.members.map((member, index) => [member.id, `who-${index % 6}`]));
  const solved = data.status.completed;
  const open = data.total - solved;
  const firstName = (name) => name.split(/\s+/)[0];
  const nameOf = (member) => (member.is_me && !data.can_manage ? `${member.name} (tu)` : member.name);
  const segments = (members, staff, rest) => [
    ...members.map((member) => ({ value: member.credit, kind: kindOf.get(member.id), name: nameOf(member), short: firstName(member.name) })),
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
      shareCard(data, kindOf, { ringSegments: segments(data.members, data.staff_solved, open), jump: data.can_manage ? jump : null, nameOf }),
      timeCard(data, kindOf),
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
    data.students.map((student) => studentSection(student, data, projectId)),
  ];
}

// ---- Pages --------------------------------------------------------------------------

// Content that reads itself again whenever a board of the project changes.
async function live(projectId, read) {
  const holder = h('div', {}, await read());
  followProjects(holder, [Number(projectId)], async () => {
    holder.replaceChildren(...[await read()].flat(Infinity).filter(Boolean));
  });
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
    window.location.replace(group ? `#/projects/${projectId}/stats/group/${group.id}` : `#/projects/${projectId}`);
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
          h('a', { href: first.can_manage ? `#/projects/${projectId}` : `#/groups/${id}` }, first.project.name),
          first.can_manage ? ' / Estadístiques' : null),
        h('h1', {}, groupLabel(first.group.group_number, first.group.name))),
      h('div', { class: 'actions' }, h('a', { class: 'btn', href: `#/groups/${id}` }, 'Taulell'))),
    await live(projectId, async () => groupPage(await data(), projectId)));
}
