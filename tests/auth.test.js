import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import request from 'supertest';
import { identityFromClaims } from '../src/auth/oidc.js';
import * as userRepo from '../src/repositories/userRepository.js';
import { loginWithIdentity } from '../src/services/authService.js';
import { createUser, db, login, setup, teardown } from './helpers.js';

let app;
before(async () => {
  app = await setup();
});
after(teardown);

test('1. institutional login creates pending users', async () => {
  const user = await loginWithIdentity({
    issuer: 'https://accounts.google.com',
    subject: 'google-sub-1',
    email: 'New.Student@xtec.cat',
    emailVerified: true,
    name: 'New Student',
  });
  assert.equal(user.status, 'pending');
  assert.equal(user.email, 'new.student@xtec.cat');

  // The same identity logging in again is recognised, not duplicated.
  const again = await loginWithIdentity({
    issuer: 'https://accounts.google.com',
    subject: 'google-sub-1',
    email: 'new.student@xtec.cat',
    emailVerified: true,
    name: 'New Student',
  });
  assert.equal(again.id, user.id);
});

test('login rejects other domains, unverified emails and identity conflicts', async () => {
  const base = { issuer: 'https://accounts.google.com', emailVerified: true, name: 'X' };
  await assert.rejects(loginWithIdentity({ ...base, subject: 'a', email: 'someone@gmail.com' }), { code: 'domain_not_allowed' });
  await assert.rejects(loginWithIdentity({ ...base, subject: 'b', email: 'x@evil-xtec.cat' }), { code: 'domain_not_allowed' });
  await assert.rejects(
    loginWithIdentity({ ...base, subject: 'c', email: 'x@xtec.cat', emailVerified: false }),
    { code: 'email_not_verified' }
  );
  // Same email arriving with a different subject must not take over the account.
  await assert.rejects(
    loginWithIdentity({ ...base, subject: 'google-sub-other', email: 'new.student@xtec.cat' }),
    { code: 'identity_conflict' }
  );
});

test('identity claims: Google requires a verified email and an allowed hosted domain', () => {
  const claims = { iss: 'https://accounts.google.com', sub: '1', email: 'a@xtec.cat', email_verified: true, hd: 'xtec.cat' };
  assert.equal(identityFromClaims(claims).emailVerified, true);
  assert.equal(identityFromClaims({ ...claims, email_verified: false }).emailVerified, false);
  assert.equal(identityFromClaims({ ...claims, hd: 'other.org' }).emailVerified, false);
  // A personal Google account registered with an institutional address.
  assert.equal(identityFromClaims({ ...claims, hd: undefined }).emailVerified, false);
});

test('2. pending users cannot access project data', async () => {
  const pending = await login('pending@xtec.cat', 'Pending User');
  assert.equal(pending.loginResponse.status, 200);
  assert.equal(pending.loginResponse.body.user.status, 'pending');

  for (const url of ['/api/projects', '/api/projects/1', '/api/groups/1/board', '/api/projects/1/tags', '/api/blocked-tasks']) {
    const res = await pending.get(url);
    assert.equal(res.status, 403, url);
    assert.equal(res.body.error.code, 'account_pending');
  }
});

test('unauthenticated requests are rejected', async () => {
  const res = await request(app).get('/api/projects');
  assert.equal(res.status, 401);
  assert.equal(res.body.error.code, 'unauthenticated');
});

test('3. administrators can approve users (and others cannot)', async () => {
  await createUser({ email: 'admin@xtec.cat', role: 'admin' });
  const admin = await login('admin@xtec.cat');
  const pendingList = (await admin.get('/api/users?status=pending')).body;
  const target = pendingList.find((u) => u.email === 'pending@xtec.cat');
  assert.ok(target);

  // A pending user cannot approve themselves.
  const pending = await login('pending@xtec.cat');
  assert.equal((await pending.post(`/api/users/${target.id}/approve`, { role: 'admin' })).status, 403);

  const approved = await admin.post(`/api/users/${target.id}/approve`, { role: 'teacher' });
  assert.equal(approved.status, 200);
  assert.equal(approved.body.status, 'active');
  assert.equal(approved.body.role, 'teacher');
  assert.equal((await pending.get('/api/projects')).status, 200);

  // Teachers cannot manage users.
  assert.equal((await pending.get('/api/users')).status, 403);
});

test('disabled and rejected users lose access immediately', async () => {
  const admin = await login('admin@xtec.cat');
  const user = await createUser({ email: 'gone@xtec.cat' });
  const client = await login('gone@xtec.cat');
  assert.equal((await client.get('/api/projects')).status, 200);

  await admin.patch(`/api/users/${user.id}`, { status: 'disabled' });
  assert.equal((await client.get('/api/projects')).body.error.code, 'account_disabled');
  await admin.patch(`/api/users/${user.id}`, { status: 'rejected' });
  assert.equal((await client.get('/api/projects')).body.error.code, 'account_rejected');
});

test('state-changing requests need a valid CSRF token', async () => {
  const admin = await login('admin@xtec.cat');
  const res = await admin.agent.post('/api/projects').send({ name: 'X', academic_year: '2026-2027' });
  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, 'invalid_csrf_token');
});

test('logout ends the session and login regenerates the session id', async () => {
  const agent = request.agent(app);
  const before = await agent.get('/api/session');
  const cookieBefore = before.headers['set-cookie'][0].split(';')[0];
  const res = await agent.post('/auth/dev-login').set('X-CSRF-Token', before.body.csrf_token).send({ email: 'admin@xtec.cat' });
  const cookieAfter = res.headers['set-cookie'][0].split(';')[0];
  assert.notEqual(cookieBefore, cookieAfter);

  assert.equal((await agent.post('/auth/logout').set('X-CSRF-Token', res.body.csrf_token)).status, 204);
  assert.equal((await agent.get('/api/projects')).status, 401);
});

test('administrator password login from .env', async () => {
  const agent = request.agent(app);
  const session = await agent.get('/api/session');
  const post = (body, token = session.body.csrf_token) =>
    agent.post('/auth/password-login').set('X-CSRF-Token', token).send(body);

  // Needs the CSRF token, and rejects wrong or malformed credentials.
  assert.equal((await agent.post('/auth/password-login').send({ username: 'admin', password: 'test-admin-password' })).status, 403);
  assert.equal((await post({ username: 'admin', password: 'wrong' })).status, 401);
  assert.equal((await post({ username: 'other', password: 'test-admin-password' })).status, 401);
  assert.equal((await post({ username: { $ne: '' }, password: ['x'] })).status, 401);

  const ok = await post({ username: 'admin', password: 'test-admin-password' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.user.role, 'admin');
  assert.equal(ok.body.user.status, 'active');
  assert.equal((await agent.get('/api/users')).status, 200);

  // Logging in again reuses the same account.
  const again = await login('admin@xtec.cat');
  const locals = (await again.get('/api/users')).body.filter((u) => u.email === 'admin@local.invalid');
  assert.equal(locals.length, 1);
});

test('users set a password and sign in with email and password', async () => {
  const user = await createUser({ email: 'pw.user@xtec.cat', name: 'Password User', role: 'teacher' });
  const client = await login('pw.user@xtec.cat');
  assert.equal(client.loginResponse.body.user.has_password, false);
  assert.equal(client.loginResponse.body.user.can_set_password, true);

  const attempt = async (username, password) => {
    const agent = request.agent(app);
    const session = await agent.get('/api/session');
    const res = await agent.post('/auth/password-login').set('X-CSRF-Token', session.body.csrf_token).send({ username, password });
    return { res, agent };
  };
  // No password yet: the email cannot be used to sign in.
  assert.equal((await attempt('pw.user@xtec.cat', 'anything-at-all')).res.status, 401);

  // Setting the first password: length rule, and no current password needed.
  assert.equal((await client.put('/api/profile/password', { new_password: 'short' })).status, 400);
  const set = await client.put('/api/profile/password', { new_password: 'correct horse battery' });
  assert.equal(set.status, 200);
  assert.equal(set.body.has_password, true);
  assert.equal('password_hash' in set.body, false);

  // Stored as a salted scrypt hash, never in plain text; two equal passwords differ.
  const [row] = await db.query('SELECT password_hash FROM users WHERE id = ?', [user.id]);
  assert.match(row.password_hash, /^scrypt\$16384\$8\$1\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
  assert.ok(!row.password_hash.includes('correct horse'));
  const other = await createUser({ email: 'pw.other@xtec.cat', role: 'student' });
  const otherClient = await login('pw.other@xtec.cat');
  await otherClient.put('/api/profile/password', { new_password: 'correct horse battery' });
  const [otherRow] = await db.query('SELECT password_hash FROM users WHERE id = ?', [other.id]);
  assert.notEqual(otherRow.password_hash, row.password_hash);

  // Sign in with email (any letter case) and password.
  const good = await attempt('PW.User@xtec.cat', 'correct horse battery');
  assert.equal(good.res.status, 200);
  assert.equal(good.res.body.user.email, 'pw.user@xtec.cat');
  assert.equal(good.res.body.user.role, 'teacher');
  assert.equal((await good.agent.get('/api/projects')).status, 200);
  assert.equal((await attempt('pw.user@xtec.cat', 'wrong password')).res.status, 401);

  // Changing it requires the current password.
  assert.equal((await client.put('/api/profile/password', { new_password: 'another good one' })).status, 403);
  assert.equal((await client.put('/api/profile/password', { current_password: 'nope', new_password: 'another good one' })).status, 403);
  assert.equal((await client.put('/api/profile/password', { current_password: 'correct horse battery', new_password: 'another good one' })).status, 200);
  assert.equal((await attempt('pw.user@xtec.cat', 'correct horse battery')).res.status, 401);
  assert.equal((await attempt('pw.user@xtec.cat', 'another good one')).res.status, 200);

  // The hash never appears in API responses, and a disabled account is still locked out of data.
  const admin = await login('admin@xtec.cat');
  const listed = (await admin.get('/api/users')).body.find((u) => u.id === user.id);
  assert.equal('password_hash' in listed, false);
  assert.equal(listed.has_password, true);
  await admin.patch(`/api/users/${user.id}`, { status: 'disabled' });
  const disabled = await attempt('pw.user@xtec.cat', 'another good one');
  assert.equal((await disabled.agent.get('/api/projects')).body.error.code, 'account_disabled');

  // Administrators can correct anybody's name; other people cannot.
  const fixed = await admin.patch(`/api/users/${other.id}`, { name: 'Fixed By Admin' });
  assert.equal(fixed.status, 200);
  assert.equal(fixed.body.name, 'Fixed By Admin');
  assert.equal((await admin.patch(`/api/users/${other.id}`, { name: '   ' })).status, 400);
  assert.equal((await otherClient.patch(`/api/users/${user.id}`, { name: 'Nope' })).status, 403);

  // People can change their own name.
  const renamed = await otherClient.patch('/api/profile', { name: 'Renamed Person' });
  assert.equal(renamed.body.name, 'Renamed Person');
});

test('administrator login is locked after repeated failures', async () => {
  const agent = request.agent(app);
  const session = await agent.get('/api/session');
  const post = (password) =>
    agent.post('/auth/password-login').set('X-CSRF-Token', session.body.csrf_token).send({ username: 'admin', password });

  for (let i = 0; i < 5; i += 1) assert.equal((await post('wrong')).status, 401);
  assert.equal((await post('wrong')).status, 429);
  // Even the right password is refused while the address is locked.
  const locked = await post('test-admin-password');
  assert.equal(locked.status, 429);
  assert.equal(locked.body.error.code, 'too_many_attempts');
});

const passwordAttempt = async (body) => {
  const agent = request.agent(app);
  const session = await agent.get('/api/session');
  const post = agent.post('/auth/password-login').set('X-CSRF-Token', session.body.csrf_token);
  return { res: await (body === undefined ? post : post.send(body)), agent };
};

test('a locked account does not lock other people behind the same address', async () => {
  await createUser({ email: 'lock.one@xtec.cat', name: 'Lock One' });
  await createUser({ email: 'lock.two@xtec.cat', name: 'Lock Two' });
  await (await login('lock.one@xtec.cat')).put('/api/profile/password', { new_password: 'first good password' });
  await (await login('lock.two@xtec.cat')).put('/api/profile/password', { new_password: 'second good password' });

  for (let i = 0; i < 5; i += 1) {
    assert.equal((await passwordAttempt({ username: 'lock.one@xtec.cat', password: 'wrong' })).res.status, 401);
  }
  // The same account in another letter case is the same account.
  assert.equal((await passwordAttempt({ username: 'LOCK.ONE@xtec.cat', password: 'first good password' })).res.status, 429);
  assert.equal((await passwordAttempt({ username: 'lock.two@xtec.cat', password: 'second good password' })).res.status, 200);
});

test('attempts sent at the same time cannot exceed the limit', async () => {
  await createUser({ email: 'burst@xtec.cat', name: 'Burst' });
  await (await login('burst@xtec.cat')).put('/api/profile/password', { new_password: 'a password nobody guesses' });
  const results = await Promise.all(
    Array.from({ length: 12 }, () => passwordAttempt({ username: 'burst@xtec.cat', password: 'guess' }))
  );
  const statuses = results.map((r) => r.res.status);
  assert.equal(statuses.filter((s) => s === 401).length, 5);
  assert.equal(statuses.filter((s) => s === 429).length, 7);
});

test('a request without a body is a client error, never a server error', async () => {
  assert.equal((await passwordAttempt(undefined)).res.status, 401);
  await createUser({ email: 'nobody.admin@xtec.cat', name: 'Body Admin', role: 'admin' });
  const target = await createUser({ email: 'nobody.pending@xtec.cat', name: 'Body Pending', status: 'pending' });
  const admin = await login('nobody.admin@xtec.cat');
  const noBody = (method, url) => admin.agent[method](url).set('X-CSRF-Token', admin.token);
  assert.equal((await noBody('post', '/api/projects')).status, 400);
  assert.equal((await noBody('put', '/api/profile/password')).status, 400);
  assert.equal((await noBody('post', `/api/users/${target.id}/approve`)).status, 200);
});

test('changing or removing a password ends the other sessions', async () => {
  const user = await createUser({ email: 'sessions@xtec.cat', name: 'Sessions' });
  await createUser({ email: 'sessions.admin@xtec.cat', name: 'Sessions Admin', role: 'admin' });
  const first = await login('sessions@xtec.cat');
  const second = await login('sessions@xtec.cat');
  const admin = await login('sessions.admin@xtec.cat');

  // The session that changes the password stays; the other one is closed.
  assert.equal((await first.put('/api/profile/password', { new_password: 'a brand new password' })).status, 200);
  assert.equal((await first.get('/api/projects')).status, 200);
  assert.equal((await second.get('/api/projects')).status, 401);
  assert.equal((await admin.get('/api/projects')).status, 200);

  // Only administrators remove a password; afterwards it no longer signs in.
  assert.equal((await first.del(`/api/users/${user.id}/password`)).status, 403);
  const cleared = await admin.del(`/api/users/${user.id}/password`);
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.has_password, false);
  assert.equal((await first.get('/api/projects')).status, 401);
  assert.equal((await passwordAttempt({ username: 'sessions@xtec.cat', password: 'a brand new password' })).res.status, 401);
  assert.equal((await admin.del(`/api/users/${user.id}/password`)).status, 409);
  assert.equal((await admin.get('/api/projects')).status, 200);
});

test('users added in advance by email sign in without approval', async () => {
  const admin = await login('admin@xtec.cat');
  const created = await admin.post('/api/users', { name: 'Pre Teacher', email: 'Pre.Teacher@xtec.cat', role: 'teacher' });
  assert.equal(created.status, 201);
  assert.equal(created.body.email, 'pre.teacher@xtec.cat');
  assert.equal(created.body.status, 'active');
  assert.equal(created.body.role, 'teacher');
  assert.equal(created.body.last_login_at, null);

  // Validation: duplicates, other domains, bad emails, bad roles, non-admins.
  assert.equal((await admin.post('/api/users', { name: 'Again', email: 'pre.teacher@xtec.cat', role: 'student' })).status, 409);
  assert.equal((await admin.post('/api/users', { name: 'Out', email: 'someone@gmail.com', role: 'teacher' })).status, 400);
  assert.equal((await admin.post('/api/users', { name: 'Bad', email: 'not-an-email', role: 'teacher' })).status, 400);
  assert.equal((await admin.post('/api/users', { name: 'Bad', email: 'x@xtec.cat', role: 'owner' })).status, 400);
  assert.equal((await admin.post('/api/users', { name: '', email: 'y@xtec.cat', role: 'teacher' })).status, 400);
  const teacher = await login('pending@xtec.cat'); // approved as a teacher earlier
  assert.equal((await teacher.post('/api/users', { name: 'X', email: 'z@xtec.cat', role: 'admin' })).status, 403);

  // First institutional login: recognised by the verified email, already active.
  const first = await loginWithIdentity({
    issuer: 'https://accounts.google.com', subject: 'google-pre-teacher', email: 'pre.teacher@xtec.cat',
    emailVerified: true, name: 'Name From Google',
  });
  assert.equal(first.status, 'active');
  assert.equal(first.role, 'teacher');
  assert.equal(first.name, 'Pre Teacher'); // the name the administrator gave is kept
  assert.ok(first.last_login_at);

  // An unverified email never claims a pre-created account.
  await admin.post('/api/users', { name: 'Other', email: 'other.person@xtec.cat', role: 'teacher' });
  await assert.rejects(
    loginWithIdentity({ issuer: 'https://accounts.google.com', subject: 's2', email: 'other.person@xtec.cat', emailVerified: false, name: 'X' }),
    { code: 'email_not_verified' }
  );
});

// ---- An administrator changes somebody's email ------------------------------

const google = (subject, email) => loginWithIdentity({
  issuer: 'https://accounts.google.com', subject, email, emailVerified: true, name: 'Name From Google',
});
const userRow = (id) => userRepo.findById(db, id);
const addStudent = async (admin, email) => (await admin.post('/api/users', { name: 'Mail Change', email, role: 'student' })).body;

test('changing the email of an account that never signed in', async () => {
  const admin = await login('admin@xtec.cat');
  const user = await addStudent(admin, 'mc.typo@xtec.cat');
  const changed = await admin.patch(`/api/users/${user.id}`, { email: ' MC.Fixed@xtec.cat ', name: 'Mail Fixed' });
  assert.equal(changed.status, 200);
  assert.equal(changed.body.email, 'mc.fixed@xtec.cat');
  assert.equal(changed.body.name, 'Mail Fixed');
  const entered = await google('mc-typo', 'mc.fixed@xtec.cat');
  assert.equal(entered.id, user.id);
  assert.equal(entered.status, 'active');
});

test('changing the email of a bound account: the new Google account gets in, the old one does not', async () => {
  const admin = await login('admin@xtec.cat');
  const user = await addStudent(admin, 'mc.old@xtec.cat');
  await google('mc-old', 'mc.old@xtec.cat');
  assert.equal((await admin.patch(`/api/users/${user.id}`, { email: 'mc.new@xtec.cat' })).status, 200);
  const released = await userRow(user.id);
  assert.equal(released.oidc_issuer, null);
  assert.equal(released.oidc_subject, null);

  // The old Google account is now a stranger: a separate, pending account.
  const stranger = await google('mc-old', 'mc.old@xtec.cat');
  assert.notEqual(stranger.id, user.id);
  assert.equal(stranger.status, 'pending');
  // The new one finds the same account, and stays bound to it.
  assert.equal((await google('mc-new', 'mc.new@xtec.cat')).id, user.id);
  assert.equal((await google('mc-new', 'mc.new@xtec.cat')).id, user.id);
  await assert.rejects(google('mc-third', 'mc.new@xtec.cat'), { code: 'identity_conflict' });
});

test('changing the email when the same Google account was renamed', async () => {
  const admin = await login('admin@xtec.cat');
  const user = await addStudent(admin, 'mc.before@xtec.cat');
  await google('mc-renamed', 'mc.before@xtec.cat');
  // Renamed at Google first: still recognised by its identity.
  assert.equal((await google('mc-renamed', 'mc.after@xtec.cat')).id, user.id);
  assert.equal((await admin.patch(`/api/users/${user.id}`, { email: 'mc.after@xtec.cat' })).status, 200);
  const entered = await google('mc-renamed', 'mc.after@xtec.cat');
  assert.equal(entered.id, user.id);
  assert.equal(entered.oidc_subject, 'mc-renamed');
});

test('a rejected email change leaves the account, its identity and its sessions as they were', async () => {
  const admin = await login('admin@xtec.cat');
  const user = await createUser({ email: 'mc.keep@xtec.cat', name: 'Mail Keep' });
  await createUser({ email: 'mc.taken@xtec.cat' });
  const student = await login('mc.keep@xtec.cat');
  const before = await userRow(user.id);
  const attempt = async (body) => (await admin.patch(`/api/users/${user.id}`, body)).status;

  assert.equal(await attempt({ email: 'mc.taken@xtec.cat', name: 'Not Saved' }), 409);
  assert.equal(await attempt({ email: 'someone@gmail.com' }), 400);
  assert.equal(await attempt({ email: 'not-an-email' }), 400);
  assert.equal(await attempt({ email: '' }), 400);
  assert.equal((await student.patch(`/api/users/${user.id}`, { email: 'mc.mine@xtec.cat' })).status, 403);
  assert.deepEqual(await userRow(user.id), before);
  assert.equal((await student.get('/api/projects')).status, 200);

  // The same email in other letter case is no change either.
  assert.equal(await attempt({ email: 'MC.Keep@xtec.cat', name: 'Renamed' }), 200);
  const renamed = await userRow(user.id);
  assert.equal(renamed.name, 'Renamed');
  assert.equal(renamed.oidc_subject, before.oidc_subject);
  assert.equal((await student.get('/api/projects')).status, 200);
});

test('a failure halfway through an email change undoes all of it', async () => {
  const admin = await login('admin@xtec.cat');
  const user = await createUser({ email: 'mc.atomic@xtec.cat' });
  const student = await login('mc.atomic@xtec.cat');
  const before = await userRow(user.id);
  // Ending the sessions is the last step: here the database refuses it.
  await db.query(`CREATE TRIGGER mc_refuse BEFORE DELETE ON sessions FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'refused'`);
  try {
    assert.equal((await admin.patch(`/api/users/${user.id}`, { email: 'mc.half@xtec.cat' })).status, 500);
  } finally {
    await db.query('DROP TRIGGER mc_refuse');
  }
  assert.deepEqual(await userRow(user.id), before);
  assert.equal((await student.get('/api/projects')).status, 200);
});

test('an email change ends the sessions and keeps the password', async () => {
  const admin = await login('admin@xtec.cat');
  const user = await createUser({ email: 'mc.session@xtec.cat' });
  const student = await login('mc.session@xtec.cat');
  const password = 'a long enough password';
  assert.equal((await student.put('/api/profile/password', { new_password: password })).status, 200);
  assert.equal((await admin.patch(`/api/users/${user.id}`, { email: 'mc.session2@xtec.cat' })).status, 200);

  assert.equal((await student.get('/api/projects')).status, 401);
  assert.equal((await admin.get('/api/projects')).status, 200);
  assert.equal((await passwordAttempt({ username: 'mc.session@xtec.cat', password })).res.status, 401);
  const entered = await passwordAttempt({ username: 'mc.session2@xtec.cat', password });
  assert.equal(entered.res.status, 200);
  assert.equal(entered.res.body.user.id, user.id);
});

test('administrators cannot change their own email or the one of the .env administrator', async () => {
  const admin = await login('admin@xtec.cat');
  const users = (await admin.get('/api/users')).body;
  const self = users.find((u) => u.email === 'admin@xtec.cat');
  const local = users.find((u) => u.email === 'admin@local.invalid');
  assert.equal(self.can_change_email, true);
  assert.equal(local.can_change_email, false);
  assert.equal((await admin.patch(`/api/users/${self.id}`, { email: 'mc.self@xtec.cat' })).status, 409);
  assert.equal((await admin.patch(`/api/users/${local.id}`, { email: 'mc.local@xtec.cat' })).status, 409);
  assert.equal((await userRow(local.id)).oidc_issuer, 'local-admin');
});

// Signs in while another transaction holds the account and changes its email.
async function signInDuringChange(userId, newEmail, signIn) {
  let entering;
  await db.tx(async (t) => {
    await userRepo.findByIdForUpdate(t, userId);
    let finished = false;
    entering = signIn().finally(() => { finished = true; });
    entering.catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(finished, false, 'signing in waits for the change to end');
    await userRepo.changeEmail(t, userId, newEmail);
  });
  return entering;
}

test('signing in during an email change never binds the old Google account', async () => {
  const admin = await login('admin@xtec.cat');
  // First sign-in ever, and a sign-in of an account that is already bound.
  for (const bound of [false, true]) {
    const [oldEmail, newEmail, subject] = [`mc.race${bound}@xtec.cat`, `mc.raced${bound}@xtec.cat`, `mc-race-${bound}`];
    const user = await addStudent(admin, oldEmail);
    if (bound) await google(subject, oldEmail);
    const entered = await signInDuringChange(user.id, newEmail, () => google(subject, oldEmail));
    assert.notEqual(entered.id, user.id);
    assert.equal(entered.status, 'pending');
    const changed = await userRow(user.id);
    assert.equal(changed.email, newEmail);
    assert.equal(changed.oidc_subject, null);
    assert.equal((await google(`${subject}-new`, newEmail)).id, user.id);
  }
});

test('frontend files are served under fingerprinted, long-cached URLs', async () => {
  const page = await request(app).get('/');
  assert.equal(page.status, 200);
  assert.equal(page.headers['cache-control'], 'no-store');
  const script = page.text.match(/src="(\/static\/[0-9a-f]{12}\/js\/app\.js)"/);
  assert.ok(script, 'index.html points at a fingerprinted app.js');
  assert.match(page.text, /href="\/static\/[0-9a-f]{12}\/css\/styles\.css"/);

  const asset = await request(app).get(script[1]);
  assert.equal(asset.status, 200);
  assert.match(asset.headers['cache-control'], /max-age=31536000, immutable/);
  // Modules imported by app.js resolve under the same fingerprinted folder.
  assert.equal((await request(app).get(script[1].replace('app.js', 'views/admin.js'))).status, 200);
  assert.equal((await request(app).get('/static/000000000000/js/app.js')).status, 404);
});

test('the application name comes from the configuration', async () => {
  const session = await request(app).get('/api/session');
  assert.equal(session.body.app_name, 'Kanban de proves');
  assert.deepEqual(session.body.email_domains, ['xtec.cat', 'iesesteveterradas.cat']);
  const page = await request(app).get('/');
  assert.match(page.text, /<title>Kanban de proves<\/title>/);
});
