-- Whether the students of a project see, in their group's statistics, what
-- each member has done (their own numbers they always see).
--
-- No longer used, and removed again by migration 012.
ALTER TABLE projects ADD COLUMN member_stats_visible TINYINT(1) NOT NULL DEFAULT 0 AFTER ranking_visible;
