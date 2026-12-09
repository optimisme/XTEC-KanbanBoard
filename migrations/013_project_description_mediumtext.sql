-- A project description can be as long as a task description (100 000
-- characters), which does not fit in TEXT (65 535 bytes). Widening the column
-- keeps every description as it is: same character set, still nullable.
ALTER TABLE projects MODIFY description MEDIUMTEXT NULL;
