import { Router } from 'express';
import * as admin from '../controllers/adminController.js';
import * as auth from '../controllers/authController.js';
import * as groupTasks from '../controllers/groupTaskController.js';
import * as projects from '../controllers/projectController.js';
import { requireActive, requireRole } from '../middleware/auth.js';
import { csrfProtection } from '../middleware/csrf.js';
import { notice, notifyBoards, quiet } from '../realtime/notify.js';

const router = Router();
const adminOnly = requireRole('admin');
const staffOnly = requireRole('admin', 'teacher');

// Session (available before approval so the UI can show the account state).
router.get('/session', auth.session);

// Everything below requires an approved, active account. Project, group and
// task permissions are then enforced inside the services.
router.use(requireActive);
router.use(csrfProtection);

// Open boards are told about every successful change below. What a write
// touches is read from its route parameters; a write without any says what
// it is with notice(...) or quiet (tests/notify.test.js checks none is left out).
notifyBoards(router);

router.patch('/profile', notice('self'), admin.updateProfile);
router.put('/profile/password', notice('self'), admin.setPassword);

// Users
router.get('/users', adminOnly, admin.listUsers);
router.post('/users', quiet, adminOnly, admin.createUser);
router.patch('/users/:id', adminOnly, admin.updateUser);
router.delete('/users/:id/password', adminOnly, admin.clearPassword);
router.delete('/users/:id', adminOnly, admin.deleteUser);
router.post('/users/:id/approve', adminOnly, admin.approveUser);
router.post('/users/:id/reject', adminOnly, admin.rejectUser);

// Used by teachers and administrators when adding people by email.
router.post('/students/lookup', quiet, staffOnly, admin.lookupStudent);
router.post('/teachers/lookup', quiet, staffOnly, admin.lookupTeacher);
router.get('/students/suggest', staffOnly, admin.suggestStudents);
router.get('/teachers/suggest', staffOnly, admin.suggestTeachers);

// Project tags
router.get('/projects/:projectId/tags', projects.listTags);
router.post('/projects/:projectId/tags', projects.createTag);
router.put('/tags/:tagId', projects.updateTag);
router.delete('/tags/:tagId', projects.deleteTag);

// Projects
router.get('/projects', projects.list);
router.post('/projects', quiet, projects.create);
router.get('/projects/:projectId', projects.get);
router.get('/projects/:projectId/description', projects.description);
router.put('/projects/:projectId/description', projects.setDescription);
router.post('/projects/:projectId/description/preview', quiet, projects.previewDescription);
router.put('/projects/:projectId', projects.update);
router.delete('/projects/:projectId', projects.remove);
router.post('/projects/:projectId/archive', projects.archive);
router.post('/projects/:projectId/unarchive', projects.unarchive);
router.post('/projects/:projectId/duplicate', quiet, projects.duplicate);
router.put('/projects/:projectId/teachers', projects.setTeachers);
router.post('/projects/:projectId/teachers', projects.addTeacher);
router.delete('/projects/:projectId/teachers/:userId', projects.removeTeacher);

// Groups
router.get('/projects/:projectId/groups/export', projects.exportGroups);
router.post('/projects/:projectId/groups', projects.createGroup);
router.put('/groups/:groupId/students', projects.setGroupStudents);
router.delete('/groups/:groupId', projects.deleteGroup);
router.put('/groups/:groupId/github', notice('links'), projects.setGithubUrl);
router.put('/groups/:groupId/web', notice('links'), projects.setWebUrl);
router.get('/groups/:groupId/board', groupTasks.board);

// Shared task definitions
router.get('/projects/:projectId/tasks/export', projects.exportTasks);
router.get('/projects/:projectId/tasks', projects.listTasks);
router.post('/projects/:projectId/tasks', projects.createTask);
router.put('/projects/:projectId/tasks/order', projects.reorderTasks);
router.get('/tasks/:taskId', projects.getTask);
router.put('/tasks/:taskId', projects.updateTask);
router.delete('/tasks/:taskId', projects.deleteTask);
router.get('/tasks/:taskId/versions', projects.taskVersions);

// Initial Markdown import
router.get('/projects/:projectId/import/template', projects.importTemplate);
router.post('/projects/:projectId/import/preview', quiet, projects.importPreview);
router.post('/projects/:projectId/import', projects.importTasks);

// Group tasks (Kanban)
router.get('/group-tasks/:groupTaskId', groupTasks.detail);
router.post('/group-tasks/:groupTaskId/status', notice('status'), groupTasks.changeStatus);
router.post('/group-tasks/:groupTaskId/responsible', notice('people'), groupTasks.transferResponsibility);
router.post('/group-tasks/:groupTaskId/collaborators', notice('people'), groupTasks.addCollaborator);
router.delete('/group-tasks/:groupTaskId/collaborators/:userId', notice('people'), groupTasks.removeCollaborator);
router.post('/group-tasks/:groupTaskId/comments', notice('comment'), groupTasks.addComment);

// Supervision
router.get('/projects/:projectId/matrix', projects.matrix);
router.get('/projects/:projectId/ranking', projects.ranking);
router.get('/blocked-tasks', projects.blockedTasks);
router.get('/projects/:projectId/students/:userId/contributions', projects.contributions);

// Statistics
router.get('/groups/:groupId/stats', projects.groupStats);

export default router;
