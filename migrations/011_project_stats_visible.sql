-- Whether the students of a project can open the statistics page (their own
-- numbers and those of their group). On unless a teacher switches it off;
-- the teaching staff always can.
ALTER TABLE projects ADD COLUMN stats_visible TINYINT(1) NOT NULL DEFAULT 1 AFTER ranking_visible;
