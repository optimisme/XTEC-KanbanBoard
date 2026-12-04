import { db } from '../db/pool.js';
import * as groupRepo from '../repositories/groupRepository.js';
import * as tagRepo from '../repositories/tagRepository.js';
import * as supervisionRepo from '../repositories/supervisionRepository.js';
import * as taskRepo from '../repositories/taskRepository.js';
import * as userRepo from '../repositories/userRepository.js';
import { forbidden, notFound } from '../utils/errors.js';
import * as v from '../validators/index.js';
import { managerAccess, projectAccess } from './accessService.js';
import { overview } from './statsService.js';
import { equalShare, facts, UNTAGGED, workOn } from './workShare.js';

// Progress matrix: one row per group, one column per shared task (in the
// global order), optionally filtered by tag.
export async function matrix(user, projectId, query) {
  const tagId = v.optionalId(query.tag_id, 'etiqueta');
  const { project } = await managerAccess(db, user, projectId);

  const [allTasks, groups, members, cells, tags] = await Promise.all([
    taskRepo.listByProject(db, projectId),
    groupRepo.listByProject(db, projectId),
    groupRepo.membersByProject(db, projectId),
    supervisionRepo.matrixCells(db, projectId),
    tagRepo.listForProject(db, projectId),
  ]);
  // Next to its row of tasks each group has its progress and how its work
  // is shared out (of all its tasks, whatever the filter).
  const [taskTags, figures] = await Promise.all([
    tagRepo.mapForTasks(db, allTasks.map((t) => t.id)),
    overview(projectId, groups, members),
  ]);
  // A task keeps its number in the project's global order (the one its card
  // shows on every board) also when the matrix is filtered by tag.
  const tasks = allTasks
    .map((task, index) => ({ ...task, position: index + 1 }))
    .filter((task) => tagId === null || taskTags.get(task.id).some((tag) => tag.id === tagId));

  const byGroup = new Map(groups.map((g) => [g.id, {}]));
  for (const cell of cells) {
    byGroup.get(cell.group_id)[cell.task_id] = {
      group_task_id: cell.id,
      status: cell.status,
      responsible_name: cell.responsible_name,
    };
  }

  return {
    project: { id: project.id, name: project.name, status: project.status },
    tags,
    tasks: tasks.map((task) => ({
      id: task.id,
      position: task.position,
      title: task.title,
      tags: taskTags.get(task.id),
    })),
    groups: groups.map((g) => ({
      id: g.id,
      group_number: g.group_number,
      name: g.name,
      students: members.get(g.id) || [],
      ...figures.get(g.id),
      cells: byGroup.get(g.id),
    })),
  };
}

// ---- Teamwork badges ----------------------------------------------------------
// Every group can earn every badge: they reward how a group shares the work,
// never being ahead of another group. Working as a team does not mean doing
// every task together: it means everyone works, the work is shared fairly,
// and each person can handle different kinds of task and finish one alone.
//
// Each badge is a proportion over everything the group has finished so far,
// not a fixed number of tasks. So a badge is a picture of how the group works
// now: it is lost again when somebody stops pulling their weight.
//
// What each person has done is counted as in the statistics (workShare.js):
// their credit, the part of the finished tasks that is theirs, against an
// equal share of the group's and the same margin around it.
const MIN_TAG_COVERAGE = 0.5; // of the tags the group has worked on
const MIN_SOLO = 1 / 3; // of the finished tasks a person worked on
const MIN_PROJECT_TAGS = 2;

const percent = (ratio) => `${Math.round(ratio * 100)}%`;
const decimal = new Intl.NumberFormat('ca-ES', { maximumFractionDigits: 1 });
const amount = (n) => `${decimal.format(n)} ${n === 1 ? 'tasca' : 'tasques'}`;

// What each member of a group has done: their credit, the finished tasks they
// worked on, how many of those on their own, and the tags of those tasks.
function workOf(tasks, members) {
  const memberIds = new Set(members.map((member) => member.id));
  const people = new Map(members.map((member) => [member.id, { credit: 0, tasks: 0, solo: 0, tags: new Set() }]));
  for (const task of tasks) {
    const work = workOn(task, memberIds);
    if (!work.finished) continue;
    for (const id of work.people) {
      const own = people.get(id);
      own.credit += work.part;
      own.tasks += 1;
      if (work.people.length === 1) own.solo += 1;
      for (const tagId of task.tags) if (tagId !== UNTAGGED.id) own.tags.add(tagId);
    }
  }
  return people;
}

function badges({ people, projectTags }) {
  const all = [...people.values()];
  const size = all.length;
  const fair = equalShare(new Map([...people].map(([id, own]) => [id, own.credit])));
  const groupTags = new Set(all.flatMap((own) => [...own.tags]));

  // Everything is measured once there is, on average, a finished task per person.
  const waiting = `Encara no compta: ${decimal.format(fair.credited)} de ${size} tasques finalitzades`;
  const measured = (earned, progress) => (fair.measured ? { earned, progress } : { earned: false, progress: waiting });

  const credits = all.map((own) => own.credit);
  // Part of the group's tags each person has worked on.
  const coverage = all.map((own) => (groupTags.size ? own.tags.size / groupTags.size : 0));
  // Part of the finished tasks each person worked on that they did alone.
  const solo = all.map((own) => (own.tasks ? own.solo / own.tasks : 0));
  const lowest = (values) => (values.length ? Math.min(...values) : 0);
  const highest = (values) => (values.length ? Math.max(...values) : 0);

  const list = [
    // Everyone works: nobody is far below their part.
    {
      key: 'everyone',
      ...measured(lowest(credits) >= fair.low, `Qui menys: ${amount(lowest(credits))} (mínim ${decimal.format(fair.low)})`),
    },
    // The work is shared fairly: nobody carries the group.
    {
      key: 'balanced',
      needs_team: true,
      ...measured(highest(credits) <= fair.high, `Qui més: ${amount(highest(credits))} (màxim ${decimal.format(fair.high)})`),
    },
    // Each person takes on tasks of different kinds (tags).
    {
      key: 'versatile',
      needs_tags: true,
      ...measured(
        groupTags.size > 0 && lowest(coverage) >= MIN_TAG_COVERAGE,
        `Qui menys: ${percent(lowest(coverage))} de les etiquetes (cal ${percent(MIN_TAG_COVERAGE)})`
      ),
    },
    // Each person carries tasks through alone too.
    {
      key: 'autonomous',
      ...measured(lowest(solo) >= MIN_SOLO, `Qui menys: ${percent(lowest(solo))} en solitari (cal ${percent(MIN_SOLO)})`),
    },
  ];
  return list.map(({ needs_team: team, needs_tags: tags, ...badge }) => {
    const reason = team && size < 2 ? 'team' : tags && projectTags < MIN_PROJECT_TAGS ? 'tags' : null;
    return reason ? { ...badge, earned: false, unavailable: reason, progress: '' } : badge;
  });
}

// Progress and teamwork badges of every group, in group order: there is no
// ranking. Staff always see it; students only when the project shows it, and
// then without the other groups' members or boards.
export async function ranking(user, projectId) {
  const access = await projectAccess(db, user, projectId);
  const { project } = access;
  if (!access.canManage && !project.ranking_visible) {
    throw forbidden("Les insígnies d'aquest projecte no són visibles per a l'alumnat.");
  }

  const [groups, members, progress, { tasks }, tags] = await Promise.all([
    groupRepo.listByProject(db, projectId),
    groupRepo.membersByProject(db, projectId),
    groupRepo.progressByProject(db, projectId),
    facts(projectId),
    tagRepo.listForProject(db, projectId),
  ]);

  const rows = groups.map((g) => {
    const p = progress.get(g.id) || { pending: 0, in_progress: 0, blocked: 0, completed: 0 };
    const total = p.pending + p.in_progress + p.blocked + p.completed;
    return {
      // Students get no way into another group's board.
      id: access.canManage || g.id === access.groupId ? g.id : null,
      group_number: g.group_number,
      name: g.name,
      is_mine: g.id === access.groupId,
      ...p,
      total,
      percent: total ? Math.round((p.completed / total) * 100) : 0,
      badges: badges({
        people: workOf(tasks.filter((task) => task.group_id === g.id), members.get(g.id) || []),
        projectTags: tags.length,
      }),
    };
  });

  const all = rows.flatMap((row) => row.badges.filter((badge) => !badge.unavailable));
  return {
    project: { id: project.id, name: project.name, status: project.status, ranking_visible: Boolean(project.ranking_visible) },
    can_manage: access.canManage,
    my_group_id: access.groupId,
    // The class as a whole: the shared goal shown at the top.
    class_percent: rows.length ? Math.round(rows.reduce((sum, row) => sum + row.percent, 0) / rows.length) : 0,
    badges_earned: all.filter((badge) => badge.earned).length,
    badges_total: all.length,
    groups: rows,
  };
}

// Blocked tasks across the projects of the teacher who asks. It is a
// teacher's page: administrators oversee accounts and projects, not tasks.
export async function blocked(user) {
  if (user.role !== 'teacher') throw forbidden();
  return supervisionRepo.blockedTasks(db, user.id);
}

// Everything a student actually did in a project. Responsibility and
// recorded actions are reported separately on purpose.
export async function contributions(user, projectId, studentId) {
  await managerAccess(db, user, projectId);
  const student = await userRepo.findById(db, studentId);
  if (!student || student.role !== 'student') throw notFound("No s'ha trobat l'alumne.");

  const [group, assigned, collaborating, completed, blockEvents, comments, transfers, activity] = await Promise.all([
    groupRepo.findStudentGroup(db, projectId, studentId),
    supervisionRepo.assignedTasks(db, projectId, studentId),
    supervisionRepo.collaboratingTasks(db, projectId, studentId),
    supervisionRepo.completedTasks(db, projectId, studentId),
    supervisionRepo.blockEvents(db, projectId, studentId),
    supervisionRepo.comments(db, projectId, studentId),
    supervisionRepo.transfers(db, projectId, studentId),
    supervisionRepo.recentActivity(db, projectId, studentId, 200),
  ]);

  return {
    student: { id: student.id, name: student.name, email: student.email },
    group: group ? { id: group.id, group_number: group.group_number, name: group.name } : null,
    assigned,
    collaborating,
    completed,
    block_events: blockEvents,
    comments,
    transfers,
    activity,
  };
}
