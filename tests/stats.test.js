import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createScenario, groupTaskOf, login, setup, teardown } from './helpers.js';

let s;
let teacher;
let student1;
let student2;
let student3;
const gt = {};

// Group 0 is students 1 and 2; group 1 is student 3. Task A is Programming,
// Task B is Databases and Task C has both tags.
before(async () => {
  await setup();
  s = await createScenario();
  teacher = await login(s.users.teacher.email);
  student1 = await login(s.users.s1.email);
  student2 = await login(s.users.s2.email);
  student3 = await login(s.users.s3.email);
  for (const [key, task] of [['a', s.tasks[0]], ['b', s.tasks[1]], ['c', s.tasks[2]]]) {
    gt[key] = (await groupTaskOf(student1, s.group0.id, task.id)).id;
  }
  const move = (client, id, status) => client.post(`/api/group-tasks/${id}/status`, { status });
  // Student 1 solves A alone.
  await move(student1, gt.a, 'in_progress');
  await move(student1, gt.a, 'completed');
  // Student 2 starts C with student 1 as a collaborator; the teacher finishes it.
  await move(student2, gt.c, 'in_progress');
  await student2.post(`/api/group-tasks/${gt.c}/collaborators`, { user_id: s.users.s1.id });
  await move(teacher, gt.c, 'completed');
  // The teacher finishes B, which nobody was responsible for.
  await move(teacher, gt.b, 'completed');
});
after(teardown);

const label = (stats, name) => stats.labels.find((l) => l.name === name);
const configure = async (switches) => {
  const project = (await teacher.get(`/api/projects/${s.project.id}`)).body;
  return teacher.put(`/api/projects/${s.project.id}`, { name: project.name, academic_year: project.academic_year, description: '', ...switches });
};

test('a group, for its teachers: every member by name, with what the staff finished apart', async () => {
  const stats = (await teacher.get(`/api/groups/${s.group0.id}/stats`)).body;
  assert.deepEqual(stats.status, { pending: 0, in_progress: 0, blocked: 0, completed: 3 });
  assert.equal(stats.staff_solved, 1);
  // A is all of student 1. C was student 2's with student 1 collaborating:
  // half each. B was finished by the staff for nobody: it is not shared out.
  assert.deepEqual(stats.members.map((m) => [m.name, m.credit, m.share_state]), [['Student 1', 1.5, 'balanced'], ['Student 2', 0.5, 'balanced']]);
  assert.deepEqual(stats.fair, { size: 2, credited: 2, share: 1, low: 0.5, high: 2, measured: true });
  const databases = label(stats, 'Databases');
  assert.deepEqual([databases.total, databases.staff_solved, databases.active, databases.pending], [2, 1, 0, 0]);
  assert.deepEqual(databases.members.map((m) => m.credit), [0.5, 0.5]);
  assert.deepEqual(label(stats, 'Programming').members.map((m) => m.credit), [1.5, 0.5]);
  // A group of one has nothing to share out.
  assert.equal((await teacher.get(`/api/groups/${s.group1.id}/stats`)).body.fair, null);
});

test('below the group, each student: their credit and what they still have open, also by label', async () => {
  const stats = (await teacher.get(`/api/groups/${s.group0.id}/stats`)).body;
  assert.deepEqual(stats.students.map((one) => [one.name, one.credit, one.open]), [['Student 1', 1.5, 0], ['Student 2', 0.5, 0]]);
  const [one] = stats.students;
  assert.deepEqual([label(one, 'Programming').total, label(one, 'Programming').credit], [2, 1.5]);
  assert.deepEqual([label(one, 'Databases').total, label(one, 'Databases').credit], [2, 0.5]);

  // A task somebody has started and not finished is open for who is responsible for it.
  const other = (await groupTaskOf(student3, s.group1.id, s.tasks[0].id)).id;
  await student3.post(`/api/group-tasks/${other}/status`, { status: 'in_progress' });
  const alone = (await teacher.get(`/api/groups/${s.group1.id}/stats`)).body.students[0];
  assert.deepEqual([alone.credit, alone.open, label(alone, 'Programming').open], [0, 1, 1]);
});

test('what was finished each week, and whose it is', async () => {
  const stats = (await teacher.get(`/api/groups/${s.group0.id}/stats`)).body;
  // Everything was finished just now: one week, the current one (it starts on a Monday).
  assert.equal(stats.weeks.length, 1);
  const [week] = stats.weeks;
  assert.equal(new Date(week.week).getUTCDay(), 1);
  assert.deepEqual([week.members.map((m) => m.credit), week.staff], [[1.5, 0.5], 1]);
  // The same by day: one day, today's.
  assert.equal(stats.days.length, 1);
  const [day] = stats.days;
  assert.match(day.day, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(day.day >= week.week);
  assert.deepEqual([day.members.map((m) => m.credit), day.staff], [[1.5, 0.5], 1]);
});

test('a student sees the group as it is, and only themself below', async () => {
  const stats = (await student1.get(`/api/groups/${s.group0.id}/stats`)).body;
  const staff = (await teacher.get(`/api/groups/${s.group0.id}/stats`)).body;
  assert.deepEqual(stats.members.map((m) => [m.name, m.is_me, m.credit, m.share_state]), [['Student 1', true, 1.5, 'balanced'], ['Student 2', false, 0.5, 'balanced']]);
  assert.deepEqual(stats.labels, staff.labels.map((one) => ({ ...one, members: one.members.map((m) => ({ ...m, is_me: m.name === 'Student 1' })) })));
  assert.deepEqual(stats.weeks, staff.weeks);
  assert.deepEqual(stats.days, staff.days);
  assert.deepEqual(stats.students.map((one) => [one.id, one.is_me, one.credit]), [[s.users.s1.id, true, 1.5]]);
});

test('students see the statistics unless the project hides them', async () => {
  assert.equal((await student1.get(`/api/groups/${s.group0.id}/board`)).body.project.stats_visible, true);
  assert.equal((await configure({ stats_visible: false })).body.stats_visible, false);
  assert.equal((await student1.get(`/api/groups/${s.group0.id}/stats`)).status, 403);
  assert.equal((await student1.get(`/api/groups/${s.group0.id}/board`)).body.project.stats_visible, false);
  // The teaching staff always see them.
  assert.equal((await teacher.get(`/api/groups/${s.group0.id}/stats`)).status, 200);
  await configure({ stats_visible: true });
});

test('the progress matrix says of each group how far it is and how its work is shared out', async () => {
  const matrix = (await teacher.get(`/api/projects/${s.project.id}/matrix`)).body;
  const [first, second] = matrix.groups;
  assert.deepEqual([first.percent, first.completed, first.total], [100, 3, 3]);
  // Nobody of the first group is outside the margin; a group of one has no balance.
  assert.deepEqual(first.balance, { measured: true, outside: 0 });
  assert.deepEqual([second.percent, second.balance], [0, null]);
  // The same whatever tag the tasks are filtered by.
  const filtered = (await teacher.get(`/api/projects/${s.project.id}/matrix?tag_id=${s.tags.databases.id}`)).body;
  assert.deepEqual([filtered.groups[0].percent, filtered.groups[0].total], [100, 3]);
});

test('statistics follow the access rules of the boards', async () => {
  assert.equal((await student3.get(`/api/groups/${s.group0.id}/stats`)).status, 403);
  const other = await login(s.users.otherTeacher.email);
  assert.equal((await other.get(`/api/groups/${s.group0.id}/stats`)).status, 403);
});
