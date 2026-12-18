-- The engine's address becomes `@`, the top of the one address tree. Record updates move their
-- hourly counts through the `record_counts` triggers.
UPDATE messages SET address = '@' WHERE address = '~';
UPDATE particles SET address = '@' WHERE address = '~';
UPDATE alerts SET address = '@' WHERE address = '~';
UPDATE logs SET address = '@' WHERE address = '~';
UPDATE variables SET address = '@' WHERE address = '~';

UPDATE workspaces SET scope = '@' WHERE scope = '~';
ALTER TABLE workspaces ALTER COLUMN scope SET DEFAULT '@';
