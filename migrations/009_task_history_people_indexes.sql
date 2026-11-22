-- Responsibility and collaborator events keep the people involved in
-- old_value / new_value. They are looked up by person (a student's
-- contributions, deleting an account), so those lookups get an index each.
ALTER TABLE task_history
  ADD KEY idx_task_history_old_value (old_value),
  ADD KEY idx_task_history_new_value (new_value);
