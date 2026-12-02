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

test('a student: solved, taken part in and both, as a whole and by label', async () => {
  const one = (await teacher.get(`/api/projects/${s.project.id}/students/${s.users.s1.id}/stats`)).body;
  assert.deepEqual([one.total, one.solved, one.participated, one.involved, one.solo], [3, 1, 1, 2, 1]);
  assert.deepEqual([label(one, 'Programming').total, label(one, 'Programming').solved, label(one, 'Programming').participated], [2, 1, 1]);
  assert.deepEqual([label(one, 'Databases').total, label(one, 'Databases').solved, label(one, 'Databases').participated], [2, 0, 1]);

  // What a teacher finished counts for the student responsible for it.
  const two = (await teacher.get(`/api/projects/${s.project.id}/students/${s.users.s2.id}/stats`)).body;
  assert.deepEqual([two.solved, two.participated, two.solo], [1, 0, 0]);
});

test('a group: every member by name for teachers, with what the staff finished apart', async () => {
  const stats = (await teacher.get(`/api/groups/${s.group0.id}/stats`)).body;
  assert.equal(stats.members_named, true);
  assert.deepEqual(stats.status, { pending: 0, in_progress: 0, blocked: 0, completed: 3 });
  assert.equal(stats.staff_solved, 1);
  assert.deepEqual(stats.members.map((m) => [m.name, m.solved, m.participated]), [['Student 1', 1, 1], ['Student 2', 1, 0]]);
  const databases = label(stats, 'Databases');
  assert.deepEqual([databases.total, databases.staff_solved, databases.active, databases.pending], [2, 1, 0, 0]);
  assert.deepEqual(databases.members.map((m) => m.solved), [0, 1]);
});

const configure = async (switches) => {
  const project = (await teacher.get(`/api/projects/${s.project.id}`)).body;
  return teacher.put(`/api/projects/${s.project.id}`, { name: project.name, academic_year: project.academic_year, description: '', ...switches });
};

test('students see the statistics unless the project hides them', async () => {
  assert.equal((await student1.get(`/api/groups/${s.group0.id}/board`)).body.project.stats_visible, true);
  assert.equal((await student1.get(`/api/groups/${s.group0.id}/stats`)).status, 200);
  assert.equal((await configure({ stats_visible: false })).body.stats_visible, false);
  assert.equal((await student1.get(`/api/groups/${s.group0.id}/stats`)).status, 403);
  assert.equal((await student1.get(`/api/projects/${s.project.id}/students/${s.users.s1.id}/stats`)).status, 403);
  assert.equal((await student1.get(`/api/groups/${s.group0.id}/board`)).body.project.stats_visible, false);
  // The teaching staff always see them.
  assert.equal((await teacher.get(`/api/groups/${s.group0.id}/stats`)).status, 200);
  await configure({ stats_visible: true });
});

test('a group, for its students: the rest of the group together unless the project shows names', async () => {
  const hidden = (await student1.get(`/api/groups/${s.group0.id}/stats`)).body;
  assert.equal(hidden.members_named, false);
  assert.deepEqual(hidden.members.map((m) => [m.id, m.is_me, m.solved]), [[s.users.s1.id, true, 1], [null, false, 1]]);
  assert.ok(!JSON.stringify(hidden).includes('Student 2'));

  const saved = await configure({ member_stats_visible: true });
  assert.equal(saved.body.member_stats_visible, true);
  const named = (await student1.get(`/api/groups/${s.group0.id}/stats`)).body;
  assert.deepEqual(named.members.map((m) => m.name), ['Student 1', 'Student 2']);
});

test('the project, for its teachers: each group under each label', async () => {
  const stats = (await teacher.get(`/api/projects/${s.project.id}/stats`)).body;
  assert.deepEqual(stats.labels.map((l) => [l.name, l.total]), [['Databases', 2], ['Programming', 2]]);
  const [first, second] = stats.groups;
  assert.equal(first.percent, 100);
  assert.equal(second.percent, 0);
  assert.deepEqual(first.labels[label(stats, 'Programming').id], { total: 2, solved: 2, active: 0 });
});

test('statistics follow the access rules of the boards', async () => {
  assert.equal((await student1.get(`/api/projects/${s.project.id}/stats`)).status, 403);
  assert.equal((await student3.get(`/api/groups/${s.group0.id}/stats`)).status, 403);
  assert.equal((await student1.get(`/api/projects/${s.project.id}/students/${s.users.s2.id}/stats`)).status, 403);
  assert.equal((await teacher.get(`/api/projects/${s.project.id}/students/${s.users.s4.id}/stats`)).status, 404);
  const other = await login(s.users.otherTeacher.email);
  assert.equal((await other.get(`/api/groups/${s.group0.id}/stats`)).status, 403);
});
