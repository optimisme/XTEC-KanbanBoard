// Raw facts for the statistics pages: every group task of a project (or of
// one group) with who is responsible for it and who finished it, who
// collaborates on each, and the tags of each shared task.

export function groupTasks(db, projectId, groupId = null) {
  return db.query(
    `SELECT gt.id, gt.group_id, gt.task_id, gt.status, gt.responsible_user_id, gt.completed_by, gt.completed_at
       FROM group_tasks gt
       JOIN task_definitions td ON td.id = gt.task_id AND td.deleted_at IS NULL
      WHERE gt.project_id = ? AND (? IS NULL OR gt.group_id = ?)`,
    [projectId, groupId, groupId]
  );
}

export function collaborators(db, projectId, groupId = null) {
  return db.query(
    `SELECT tc.group_task_id, tc.user_id
       FROM task_collaborators tc
       JOIN group_tasks gt ON gt.id = tc.group_task_id
      WHERE gt.project_id = ? AND (? IS NULL OR gt.group_id = ?)`,
    [projectId, groupId, groupId]
  );
}

export function taskTags(db, projectId) {
  return db.query('SELECT task_id, tag_id FROM task_tags WHERE project_id = ?', [projectId]);
}
