import { db } from '../db/pool.js';
import * as groupRepo from '../repositories/groupRepository.js';
import * as statsRepo from '../repositories/statsRepository.js';
import * as tagRepo from '../repositories/tagRepository.js';
import { forbidden } from '../utils/errors.js';
import { groupAccess, managerAccess } from './accessService.js';
import { SHARE_TOLERANCE } from './supervisionService.js';

// Statistics of a project, of each of its groups and of each student. They
// are worked out from the same facts the boards show, with these rules:
//   - a task is SOLVED by the member of the group who finished it. When
//     somebody who is not a member finished it (a teacher correcting the
//     board), it counts for the student responsible for it, and for the
//     teaching staff when nobody is;
//   - a person PARTICIPATED in a task they are responsible for or collaborate
//     on, and did not solve;
//   - a task with several tags counts once under each of them, so the tags of
//     a group add up to more than its tasks;
//   - the CREDIT of a finished task is one point, shared in equal parts by
//     the members who worked on it (who solved it, who is responsible for it
//     and who collaborates on it). The credits of a group add up to the tasks
//     its members finished, so an EQUAL SHARE is exactly that number divided
//     by the members: nobody is expected to do more, or less. Tasks are
//     whole and groups are small, so a person is "balanced" inside the same
//     margin the teamwork badges use.

// Tasks without any tag get a row of their own, so every task shows somewhere.
const UNTAGGED = { id: 0, name: 'Sense etiqueta', color: '#e5e7eb', text_color: '#1f2933' };
const STAFF = 'staff';

async function facts(projectId, groupId = null) {
  const [rows, helpers, pairs, tags] = await Promise.all([
    statsRepo.groupTasks(db, projectId, groupId),
    statsRepo.collaborators(db, projectId, groupId),
    statsRepo.taskTags(db, projectId),
    tagRepo.listForProject(db, projectId),
  ]);
  const helpersOf = new Map();
  for (const { group_task_id: id, user_id: userId } of helpers) helpersOf.set(id, [...(helpersOf.get(id) || []), userId]);
  const tagsOf = new Map();
  for (const { task_id: id, tag_id: tagId } of pairs) tagsOf.set(id, [...(tagsOf.get(id) || []), tagId]);

  const tasks = rows.map((row) => ({ ...row, collaborators: helpersOf.get(row.id) || [], tags: tagsOf.get(row.task_id) || [UNTAGGED.id] }));
  const labels = tags.map(({ id, name, color, text_color: textColor }) => ({ id, name, color, text_color: textColor }));
  if (tasks.some((task) => task.tags[0] === UNTAGGED.id)) labels.push(UNTAGGED);
  return { tasks, labels };
}

const round = (value) => Math.round(value * 100) / 100;

// The equal share of a group and where each person stands against it. Not for
// a group of one, and nobody is judged until there is, on average, a finished
// task per person.
function fairShare(people) {
  const size = people.size;
  if (size < 2) return null;
  const credited = [...people.values()].reduce((total, person) => total + person.credit, 0);
  const share = credited / size;
  const margin = Math.max(1, share * SHARE_TOLERANCE);
  const measured = credited >= size;
  const stateOf = (credit) => {
    if (!measured) return null;
    if (credit < share - margin) return 'under';
    return credit > share + margin ? 'over' : 'balanced';
  };
  return { size, credited: round(credited), share: round(share), low: round(Math.max(0, share - margin)), high: round(share + margin), measured, stateOf };
}

// Every week from the first one with a finished task to the current one (the
// last MAX_WEEKS of them), also those in which nothing was finished.
function timeline(weeks) {
  if (weeks.size === 0) return [];
  const first = [...weeks.keys()].sort()[0];
  const list = [];
  for (let at = Date.parse(first); at <= Date.parse(weekOf(Date.now())); at += 7 * DAY_MS) {
    const week = new Date(at).toISOString().slice(0, 10);
    list.push({ week, solvers: weeks.get(week) || new Map() });
  }
  return list.slice(-MAX_WEEKS);
}

// Who a finished task counts for: a member's id, STAFF, or null (not finished).
function solverOf(task, memberIds) {
  if (task.status !== 'completed') return null;
  if (memberIds.has(task.completed_by)) return task.completed_by;
  return memberIds.has(task.responsible_user_id) ? task.responsible_user_id : STAFF;
}

// The Monday (UTC) of the week a moment belongs to, as "YYYY-MM-DD".
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_WEEKS = 16;
function weekOf(moment) {
  const date = new Date(moment);
  const monday = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return new Date(monday).toISOString().slice(0, 10);
}

const emptyStatus = () => ({ pending: 0, in_progress: 0, blocked: 0, completed: 0 });

// Everything about one group: its tasks by state, what each member solved and
// took part in, and the same under each label.
function summarize(tasks, members, labels) {
  const memberIds = new Set(members.map((member) => member.id));
  const person = () => ({ solved: 0, participated: 0, credit: 0 });
  const people = new Map(members.map((member) => [member.id, person()]));
  const byLabel = new Map(labels.map((label) => [label.id, {
    total: 0, staff: 0, active: 0, pending: 0, people: new Map(members.map((member) => [member.id, person()])),
  }]));
  const status = emptyStatus();
  // Per week: who finished the tasks that are finished now.
  const weeks = new Map();
  let staff = 0;
  let unassigned = 0;

  for (const task of tasks) {
    status[task.status] += 1;
    const solver = solverOf(task, memberIds);
    if (solver === STAFF) staff += 1;
    if (task.status !== 'completed' && task.responsible_user_id === null) unassigned += 1;
    const involved = new Set([task.responsible_user_id, ...task.collaborators, solver].filter((id) => memberIds.has(id)));
    const count = (one) => {
      for (const id of involved) {
        const entry = one(id);
        if (id !== solver) entry.participated += 1;
        else entry.solved += 1;
      }
    };
    count((id) => people.get(id));
    if (typeof solver === 'number') for (const id of involved) people.get(id).credit += 1 / involved.size;
    if (solver !== null && task.completed_at) {
      const week = weekOf(task.completed_at);
      if (!weeks.has(week)) weeks.set(week, new Map());
      weeks.get(week).set(solver, (weeks.get(week).get(solver) || 0) + 1);
    }
    for (const tagId of task.tags) {
      const label = byLabel.get(tagId);
      if (!label) continue;
      label.total += 1;
      if (solver === STAFF) label.staff += 1;
      else if (task.status === 'pending') label.pending += 1;
      else if (task.status !== 'completed') label.active += 1;
      count((id) => label.people.get(id));
    }
  }
  return { total: tasks.length, status, staff, unassigned, people, byLabel, fair: fairShare(people), weeks: timeline(weeks) };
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

// The whole project, for its teachers: every group with its progress, as a
// whole and under each label.
export async function project(user, projectId) {
  const access = await managerAccess(db, user, projectId);
  const [{ tasks, labels }, groups, members] = await Promise.all([
    facts(projectId),
    groupRepo.listByProject(db, projectId),
    groupRepo.membersByProject(db, projectId),
  ]);
  const totals = new Map(labels.map((label) => [label.id, 0]));
  const rows = groups.map((group) => {
    const own = tasks.filter((task) => task.group_id === group.id);
    const people = members.get(group.id) || [];
    const summary = summarize(own, people, labels);
    for (const [id, label] of summary.byLabel) totals.set(id, Math.max(totals.get(id), label.total));
    return {
      ...publicGroup(group),
      members: people.map((member) => ({ id: member.id, name: member.name })),
      total: summary.total,
      status: summary.status,
      percent: summary.total ? Math.round((summary.status.completed / summary.total) * 100) : 0,
      // How the finished work is shared out: how many members are outside
      // the margin of an equal part (null for a group of one).
      balance: summary.fair && {
        measured: summary.fair.measured,
        outside: [...summary.people.values()].filter((person) => ['under', 'over'].includes(summary.fair.stateOf(person.credit))).length,
      },
      labels: Object.fromEntries([...summary.byLabel].map(([id, label]) => [id, {
        total: label.total,
        solved: label.total - label.active - label.pending,
        active: label.active,
      }])),
    };
  });
  return {
    project: publicProject(access.project),
    labels: labels.map((label) => ({ ...label, total: totals.get(label.id) })),
    groups: rows,
  };
}

// One group, and below it each of its students: what they solved and took
// part in, as a whole and under each label. The teaching staff get every
// member, by name. A student of the group gets the group with their own
// numbers next to those of the rest taken together, and below it only
// themself.
export async function group(user, groupId) {
  const access = await groupAccess(db, user, groupId);
  assertVisible(access);
  const [{ tasks, labels }, members] = await Promise.all([
    facts(access.project.id, groupId),
    groupRepo.members(db, groupId),
  ]);
  const summary = summarize(tasks, members, labels);

  // The people of the charts: everybody, or "me" and "the rest".
  const REST = { id: null, name: 'Resta del grup' };
  const shown = access.canManage ? members : [...members.filter((member) => member.id === user.id), REST];
  const idsOf = (member) => (member.id === null ? members.filter((other) => other.id !== user.id).map((other) => other.id) : [member.id]);
  const present = (people) => shown.map((member) => {
    const ids = idsOf(member);
    return {
      id: member.id,
      name: member.name,
      is_me: member.id === user.id,
      solved: ids.reduce((total, id) => total + people.get(id).solved, 0),
      // Their part of the finished work: for the group as a whole (not under
      // each label), and not for several people together.
      ...(people === summary.people ? {
        credit: member.id === null ? null : round(people.get(member.id).credit),
        share_state: member.id === null || !summary.fair ? null : summary.fair.stateOf(people.get(member.id).credit),
      } : {}),
    };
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
      credited: summary.fair.credited,
      share: summary.fair.share,
      low: summary.fair.low,
      high: summary.fair.high,
      measured: summary.fair.measured,
    },
    members: present(summary.people),
    labels: labels.map((label) => {
      const own = summary.byLabel.get(label.id);
      return { ...label, total: own.total, staff_solved: own.staff, active: own.active, pending: own.pending, members: present(own.people) };
    }),
    // Tasks finished per week, by who finished them.
    weeks: summary.weeks.map(({ week, solvers }) => ({
      week,
      staff: solvers.get(STAFF) || 0,
      members: shown.map((member) => ({ id: member.id, solved: idsOf(member).reduce((total, id) => total + (solvers.get(id) || 0), 0) })),
    })),
    students: members.filter((member) => access.canManage || member.id === user.id).map((member) => {
      const own = summary.people.get(member.id);
      return {
        id: member.id,
        name: member.name,
        is_me: member.id === user.id,
        solved: own.solved,
        participated: own.participated,
        credit: round(own.credit),
        share_state: summary.fair ? summary.fair.stateOf(own.credit) : null,
        labels: labels.map((label) => {
          const entry = summary.byLabel.get(label.id);
          const mine = entry.people.get(member.id);
          return { ...label, total: entry.total, solved: mine.solved, participated: mine.participated };
        }),
      };
    }),
  };
}
