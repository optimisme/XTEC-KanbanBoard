// How the work of a group is counted. The statistics and the teamwork badges
// both use these rules, so they always agree:
//
//   - a finished task COUNTS FOR the member of the group who finished it. When
//     somebody who is not a member finished it (a teacher correcting the
//     board), it counts for the student responsible for it, and for the
//     teaching staff when nobody is;
//   - the people who WORKED ON a task are who it counts for, who is
//     responsible for it and who collaborates on it;
//   - a finished task is worth ONE, shared in equal parts by the members who
//     worked on it. What each person has is their CREDIT, and the credits of
//     a group add up to the tasks its members finished;
//   - an EQUAL SHARE is that number divided by the members. How far from it
//     a person may be and still be "balanced" is the MARGIN: the square root
//     of the equal share, to the nearest half task and never less than one.
//     When everybody is as willing and tasks just fall to one or another, the
//     counts drift apart by about that much by chance alone, so the margin is
//     wide while little is finished (luck rules) and, in proportion, narrower
//     the further the work goes (a gap is then more likely to be real).
//     Nobody with less than half a task (one shared with somebody) is
//     balanced, and nobody is judged until there is, on average, a finished
//     task per person.
import { db } from '../db/pool.js';
import * as statsRepo from '../repositories/statsRepository.js';
import * as tagRepo from '../repositories/tagRepository.js';

const MIN_CREDIT = 0.5;
export const STAFF = 'staff';
// Tasks without any tag get a row of their own, so every task shows somewhere.
export const UNTAGGED = { id: 0, name: 'Sense etiqueta', color: '#e5e7eb', text_color: '#1f2933' };

export const round = (value) => Math.round(value * 100) / 100;

// Every group task of a project (or of one group) with its collaborators and
// its tags, and the labels of the project.
export async function facts(projectId, groupId = null) {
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

// One task seen from its group: who it counts for (a member's id, STAFF, or
// null while it is not finished), the members who worked on it, and what each
// of them gets for it (nothing while it is not finished, or when it counts
// for the staff).
export function workOn(task, memberIds) {
  let solver = null;
  if (task.status === 'completed') {
    if (memberIds.has(task.completed_by)) solver = task.completed_by;
    else solver = memberIds.has(task.responsible_user_id) ? task.responsible_user_id : STAFF;
  }
  const people = [...new Set([task.responsible_user_id, ...task.collaborators, solver])].filter((id) => memberIds.has(id));
  const finished = solver !== null && solver !== STAFF;
  return { solver, people, finished, part: finished ? 1 / people.length : 0 };
}

// The margin around an equal share, in tasks.
export const marginOf = (share) => Math.max(1, Math.round(Math.sqrt(share) * 2) / 2);

// The equal share of some credits (a Map of person -> credit), the margin
// around it and where a credit stands against them.
export function equalShare(credits) {
  const size = credits.size;
  const credited = [...credits.values()].reduce((total, credit) => total + credit, 0);
  const share = size ? credited / size : 0;
  const margin = marginOf(share);
  const low = Math.max(share - margin, MIN_CREDIT);
  const high = share + margin;
  const measured = size > 0 && credited >= size;
  return {
    size,
    credited,
    share,
    low,
    high,
    measured,
    stateOf(credit) {
      if (!measured) return null;
      if (credit < low) return 'under';
      return credit > high ? 'over' : 'balanced';
    },
  };
}
