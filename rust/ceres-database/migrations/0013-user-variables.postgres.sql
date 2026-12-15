-- The per-user table becomes `user_variables`, its names namespaced with `/`.
ALTER TABLE settings RENAME TO user_variables;
ALTER TABLE user_variables RENAME CONSTRAINT pk_settings TO pk_user_variables;
ALTER TABLE user_variables
    RENAME CONSTRAINT fk_settings__user_id__users__id TO fk_user_variables__user_id__users__id;
ALTER TABLE user_variables ADD COLUMN revision BIGINT NOT NULL DEFAULT 1;

UPDATE user_variables SET name = 'console/workspaces/open' WHERE name = 'workspaces';

-- Every update counts as a revision whoever writes it, so a reader's revision tells a later write
-- whether anything changed in between.
CREATE FUNCTION ceres_count_user_variable_revision() RETURNS trigger AS $$
BEGIN
    NEW.revision := OLD.revision + 1;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER user_variables_revision BEFORE UPDATE ON user_variables
    FOR EACH ROW EXECUTE FUNCTION ceres_count_user_variable_revision();
