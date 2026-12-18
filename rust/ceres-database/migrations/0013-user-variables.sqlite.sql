-- The per-user table becomes `user_variables`, its names namespaced with `/`. Rebuilt rather than
-- renamed, since SQLite cannot rename the constraints a table carries.
CREATE TABLE user_variables (
    user_id CHAR(32) NOT NULL,
    name TEXT NOT NULL,
    value JSON NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    CONSTRAINT pk_user_variables PRIMARY KEY (user_id, name),
    CONSTRAINT fk_user_variables__user_id__users__id FOREIGN KEY(user_id) REFERENCES users (id) ON DELETE CASCADE ON UPDATE CASCADE
);

INSERT INTO user_variables (user_id, name, value)
SELECT user_id, CASE name WHEN 'workspaces' THEN 'console/workspaces/open' ELSE name END, value
FROM settings;

DROP TABLE settings;

-- Every update counts as a revision whoever writes it, so a reader's revision tells a later write
-- whether anything changed in between. The trigger's own update does not fire it again, SQLite
-- leaving recursive triggers off.
CREATE TRIGGER user_variables_revision AFTER UPDATE ON user_variables
BEGIN
    UPDATE user_variables SET revision = OLD.revision + 1
    WHERE user_id = NEW.user_id AND name = NEW.name;
END;
