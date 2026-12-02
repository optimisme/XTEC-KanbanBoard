import { db } from '../db/pool.js';
import * as groupRepo from '../repositories/groupRepository.js';
import { forbidden } from '../utils/errors.js';
import { groupAccess, managerAccess } from './accessService.js';
import { equalShare, facts, round, STAFF, workOn } from './workShare.js';

// Statistics of a project, of each of its groups and of each student, worked
// out from the same facts the boards show. Everything about a person is in
// the one unit of workShare.js: their credit, the part of the finished tasks
// that is theirs. A task with several tags counts once under each of them, so
// the tags of a group add up to more than its tasks.

// The Monday (UTC) of the week a moment belongs to, as "YYYY-MM-DD".
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_WEEKS = 16;
function weekOf(moment) {
  const date = new Date(moment);
  const monday = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return new Date(monday).toISOString().slice(0, 10);
}

// Every week from the first one with a finished task to the current one (the
// last MAX_WEEKS of them), also those in which nothing was finished.
function timeline(weeks) {
  if (weeks.size === 0) return [];
  const first = [...weeks.keys()].sort()[0];
  const list = [];
  for (let at = Date.parse(first); at <= Date.parse(weekOf(Date.now())); at += 7 * DAY_MS) {
    const week = new Date(at).toISOString().slice(0, 10);
    list.push({ week, parts: weeks.get(week) || new Map() });
  }
  return list.slice(-MAX_WEEKS);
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
      const week = weekOf(task.completed_at);
      if (!weeks.has(week)) weeks.set(week, new Map());
      const parts = weeks.get(week);
      if (work.solver === STAFF) parts.set(STAFF, (parts.get(STAFF) || 0) + 1);
      else for (const id of work.people) parts.set(id, (parts.get(id) || 0) + work.part);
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
  return { total: tasks.length, status, staff, unassigned, people, byLabel, fair: fair.size < 2 ? null : fair, weeks: timeline(weeks) };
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

// One group, and below it each of its students. The teaching staff get every
// member, by name. A student of the group gets the group with their own
// credit next to that of the rest taken together, and below it only themself.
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
  // `creditOf(id)` says what one person has in what is being presented.
  const present = (creditOf) => shown.map((member) => ({
    id: member.id,
    name: member.name,
    is_me: member.id === user.id,
    credit: round(idsOf(member).reduce((total, id) => total + creditOf(id), 0)),
  }));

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
      // Not for several people together.
      share_state: member.id === null || !summary.fair ? null : summary.fair.stateOf(summary.people.get(member.id).credit),
    })),
    labels: labels.map((label) => {
      const own = summary.byLabel.get(label.id);
      return {
        ...label, total: own.total, staff_solved: own.staff, active: own.active, pending: own.pending,
        members: present((id) => own.people.get(id).credit),
      };
    }),
    // What was finished each week, and whose it is.
    weeks: summary.weeks.map(({ week, parts }) => ({
      week,
      staff: parts.get(STAFF) || 0,
      members: present((id) => parts.get(id) || 0).map(({ id, credit }) => ({ id, credit })),
    })),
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
