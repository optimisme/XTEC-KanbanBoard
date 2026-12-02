-- Whether the students of a project see, in their group's statistics, what
-- each member has done (their own numbers they always see).
--
-- No longer used: students see their group and their own numbers, never
-- those of each teammate. The column is left in place on purpose (removing it
-- gains nothing, and a release rolled back to an older version would still
-- read it).
ALTER TABLE projects ADD COLUMN member_stats_visible TINYINT(1) NOT NULL DEFAULT 0 AFTER ranking_visible;
