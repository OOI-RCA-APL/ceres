-- The engine's address becomes `@`, the top of the one address tree. Record updates move their
-- hourly counts through the `record_counts` triggers.
UPDATE messages SET address = '@' WHERE address = '~';
UPDATE particles SET address = '@' WHERE address = '~';
UPDATE alerts SET address = '@' WHERE address = '~';
UPDATE logs SET address = '@' WHERE address = '~';
UPDATE variables SET address = '@' WHERE address = '~';

-- SQLite cannot change a column default in place, so the workspaces table is rebuilt with the new
-- one. The migration runner turns foreign keys off around the script, so dropping the old table
-- does not cascade into workspace_edits.
CREATE TABLE workspaces_new (
    id CHAR(32) NOT NULL,
    name TEXT NOT NULL,
    scope TEXT DEFAULT '@' NOT NULL,
    owner_id CHAR(32),
    show_when_logged_out BOOLEAN DEFAULT 0 NOT NULL,
    data JSON DEFAULT '{}' NOT NULL,
    CONSTRAINT pk_workspaces PRIMARY KEY (id),
    CONSTRAINT fk_workspaces__owner_id__users__id FOREIGN KEY(owner_id) REFERENCES users (id) ON DELETE CASCADE ON UPDATE CASCADE
);

INSERT INTO workspaces_new (id, name, scope, owner_id, show_when_logged_out, data)
    SELECT id, name, CASE scope WHEN '~' THEN '@' ELSE scope END, owner_id, show_when_logged_out,
        data
    FROM workspaces;

DROP TABLE workspaces;
ALTER TABLE workspaces_new RENAME TO workspaces;
