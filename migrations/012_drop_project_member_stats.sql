-- projects.member_stats_visible (migration 010) stopped being read when the
-- statistics of a group and of its students became one page: students never
-- see what each teammate did. No version that can still be restored reads
-- it, so it goes.
ALTER TABLE projects DROP COLUMN member_stats_visible;
