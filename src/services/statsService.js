import { db } from '../db/pool.js';
import * as groupRepo from '../repositories/groupRepository.js';
import { forbidden } from '../utils/errors.js';
import { groupAccess } from './accessService.js';
import { equalShare, facts, round, STAFF, workOn } from './workShare.js';

// Statistics of each group of a project and of each of its students, worked
// out from the same facts the boards show. Everything about a person is in
// the one unit of workShare.js: their credit, the part of the finished tasks
// that is theirs. A task with several tags counts once under each of them, so
// the tags of a group add up to more than its tasks.

// When something was finished, as the day and the week people lived it: the
// days are those of the school's clock, not of UTC, so a task closed late in
// the evening does not fall on the day after or before.
const TIME_ZONE = 'Europe/Madrid';
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_WEEKS = 16;
const MAX_DAYS = 28; // Four weeks: what fits in the chart, and as long as a project lasts.
const dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });
// "YYYY-MM-DD".
const dayOf = (moment) => dayFormat.format(new Date(moment));
// The Monday of its week, as "YYYY-MM-DD".
function weekOf(moment) {
  const date = new Date(`${dayOf(moment)}T00:00:00Z`);
  return new Date(date.getTime() - ((date.getUTCDay() + 6) % 7) * DAY_MS).toISOString().slice(0, 10);
}

// Every step (a day, a week) from the first one with a finished task to the
// current one, also those in which nothing was finished: the last `most`.
function timeline(buckets, keyOf, stepDays, most) {
  if (buckets.size === 0) return [];
  const first = [...buckets.keys()].sort()[0];
  const list = [];
  for (let at = Date.parse(first); at <= Date.parse(keyOf(Date.now())); at += stepDays * DAY_MS) {
    const key = new Date(at).toISOString().slice(0, 10);
    list.push({ key, parts: buckets.get(key) || new Map() });
  }
  return list.slice(-most);
}

const emptyStatus = () => ({ pending: 0, in_progress: 0, blocked: 0, completed: 0 });

// Everything about one group: its tasks by state and, for each member, their
// credit and the tasks they are still working on, as a whole, under each
// label and (the credit) week by week.
function summarize(tasks, members, labels) {
  const memberIds = new Set(members.map((member) => member.id));
  const person = () => ({ credit: 0, open: 0 });
  const people = new Map(members.map((member) => [member.id, person()]));
  const byLabel = new Map(labels.map((label) => [label.id, {
    total: 0, staff: 0, active: 0, pending: 0, people: new Map(members.map((member) => [member.id, person()])),
  }]));
  const status = emptyStatus();
  const weeks = new Map();
  const days = new Map();
  let staff = 0;
  let unassigned = 0;

  for (const task of tasks) {
    status[task.status] += 1;
    const work = workOn(task, memberIds);
    if (work.solver === STAFF) staff += 1;
    if (task.status !== 'completed' && task.responsible_user_id === null) unassigned += 1;
    const count = (one) => {
      for (const id of work.people) {
        if (work.finished) one(id).credit += work.part;
        else if (work.solver === null) one(id).open += 1;
      }
    };
    count((id) => people.get(id));
    if (work.solver !== null && task.completed_at) {
      for (const [buckets, key] of [[weeks, weekOf(task.completed_at)], [days, dayOf(task.completed_at)]]) {
        if (!buckets.has(key)) buckets.set(key, new Map());
        const parts = buckets.get(key);
        if (work.solver === STAFF) parts.set(STAFF, (parts.get(STAFF) || 0) + 1);
        else for (const id of work.people) parts.set(id, (parts.get(id) || 0) + work.part);
      }
    }
    for (const tagId of task.tags) {
      const label = byLabel.get(tagId);
      if (!label) continue;
      label.total += 1;
      if (work.solver === STAFF) label.staff += 1;
      else if (task.status === 'pending') label.pending += 1;
      else if (task.status !== 'completed') label.active += 1;
      count((id) => label.people.get(id));
    }
  }
  const fair = equalShare(new Map([...people].map(([id, own]) => [id, own.credit])));
  // A group of one has nothing to share out.
  return { total: tasks.length, status, staff, unassigned, people, byLabel, fair: fair.size < 2 ? null : fair,
    weeks: timeline(weeks, weekOf, 7, MAX_WEEKS), days: timeline(days, dayOf, 1, MAX_DAYS),
  };
}

const publicProject = (project) => ({
  id: project.id,
  name: project.name,
  status: project.status,
  stats_visible: Boolean(project.stats_visible),
});
// The teaching staff always see the statistics; students when the project shows them.
function assertVisible(access) {
  if (!access.canManage && !access.project.stats_visible) {
    throw forbidden("Les estadístiques d'aquest projecte no són visibles per a l'alumnat.");
  }
}

const publicGroup = (group) => ({ id: group.id, group_number: group.group_number, name: group.name });

// Every group of a project in two figures, for the progress matrix: how much
// of its tasks it has finished, and how the finished work is shared out
// inside it (how many members are outside the margin of an equal part; null
// for a group of one). A Map of group id -> { percent, completed, total, balance }.
export async function overview(projectId, groups, members) {
  const { tasks, labels } = await facts(projectId);
  return new Map(groups.map((group) => {
    const summary = summarize(tasks.filter((task) => task.group_id === group.id), members.get(group.id) || [], labels);
    return [group.id, {
      percent: summary.total ? Math.round((summary.status.completed / summary.total) * 100) : 0,
      completed: summary.status.completed,
      total: summary.total,
      balance: summary.fair && {
        measured: summary.fair.measured,
        outside: [...summary.people.values()].filter((person) => ['under', 'over'].includes(summary.fair.stateOf(person.credit))).length,
      },
    }];
  }));
}

// One group, and below it each of its students. The group is the same for
// everybody who may see it, with every member by name. Below it the teaching
// staff get each of its students, and a student only themself.
export async function group(user, groupId) {
  const access = await groupAccess(db, user, groupId);
  assertVisible(access);
  const [{ tasks, labels }, members] = await Promise.all([
    facts(access.project.id, groupId),
    groupRepo.members(db, groupId),
  ]);
  const summary = summarize(tasks, members, labels);

  // `creditOf(id)` says what one person has in what is being presented.
  const present = (creditOf) => members.map((member) => ({
    id: member.id,
    name: member.name,
    is_me: member.id === user.id,
    credit: round(creditOf(member.id)),
  }));

  const whose = (parts) => ({
    staff: parts.get(STAFF) || 0,
    members: present((id) => parts.get(id) || 0).map(({ id, credit }) => ({ id, credit })),
  });

  return {
    project: publicProject(access.project),
    group: publicGroup(access.group),
    can_manage: access.canManage,
    total: summary.total,
    status: summary.status,
    staff_solved: summary.staff,
    unassigned: summary.unassigned,
    // The equal share of the finished work, in tasks, and the margin around it.
    fair: summary.fair && {
      size: summary.fair.size,
      credited: round(summary.fair.credited),
      share: round(summary.fair.share),
      low: round(summary.fair.low),
      high: round(summary.fair.high),
      measured: summary.fair.measured,
    },
    members: present((id) => summary.people.get(id).credit).map((member) => ({
      ...member,
      share_state: summary.fair ? summary.fair.stateOf(summary.people.get(member.id).credit) : null,
    })),
    labels: labels.map((label) => {
      const own = summary.byLabel.get(label.id);
      return {
        ...label, total: own.total, staff_solved: own.staff, active: own.active, pending: own.pending,
        members: present((id) => own.people.get(id).credit),
      };
    }),
    // What was finished each week and each day, and whose it is.
    weeks: summary.weeks.map(({ key, parts }) => ({ week: key, ...whose(parts) })),
    days: summary.days.map(({ key, parts }) => ({ day: key, ...whose(parts) })),
    students: members.filter((member) => access.canManage || member.id === user.id).map((member) => {
      const own = summary.people.get(member.id);
      return {
        id: member.id,
        name: member.name,
        is_me: member.id === user.id,
        credit: round(own.credit),
        // Tasks not finished yet that they are responsible for or collaborate on.
        open: own.open,
        share_state: summary.fair ? summary.fair.stateOf(own.credit) : null,
        labels: labels.map((label) => {
          const entry = summary.byLabel.get(label.id);
          const mine = entry.people.get(member.id);
          return { ...label, total: entry.total, credit: round(mine.credit), open: mine.open };
        }),
      };
    }),
  };
}
