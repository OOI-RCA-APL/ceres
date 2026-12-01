-- Hourly record counts per table, address and log level, kept exact by triggers on every record
-- table so a count chart reads a few rows per hour instead of scanning every record. `level` is
-- empty outside `logs`, and `hour` is the UTC hour a record's timestamp falls in.
--
-- The backfill reads each record table once, so this migration takes time proportional to the
-- stored history.

CREATE TABLE IF NOT EXISTS record_counts (
    table_name TEXT NOT NULL,
    hour TIMESTAMP WITHOUT TIME ZONE NOT NULL,
    address TEXT NOT NULL,
    level TEXT NOT NULL,
    count BIGINT NOT NULL,
    CONSTRAINT pk_record_counts PRIMARY KEY (table_name, hour, address, level)
);

INSERT INTO record_counts (table_name, hour, address, level, count)
SELECT 'messages', date_trunc('hour', timestamp AT TIME ZONE 'UTC'), address, '', count(*)
FROM messages GROUP BY 2, 3;
INSERT INTO record_counts (table_name, hour, address, level, count)
SELECT 'particles', date_trunc('hour', timestamp AT TIME ZONE 'UTC'), address, '', count(*)
FROM particles GROUP BY 2, 3;
INSERT INTO record_counts (table_name, hour, address, level, count)
SELECT 'alerts', date_trunc('hour', timestamp AT TIME ZONE 'UTC'), address, '', count(*)
FROM alerts GROUP BY 2, 3;
INSERT INTO record_counts (table_name, hour, address, level, count)
SELECT 'logs', date_trunc('hour', timestamp AT TIME ZONE 'UTC'), address, level, count(*)
FROM logs GROUP BY 2, 3, 4;

-- Statement-level, so a batch of a thousand rows costs one grouped upsert. The rows go in key
-- order, so two concurrent writers lock shared counts in the same order and cannot deadlock.
CREATE OR REPLACE FUNCTION ceres_count_records() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    level_sql TEXT := CASE WHEN TG_TABLE_NAME = 'logs' THEN 'level' ELSE '''''' END;
BEGIN
    IF TG_OP IN ('DELETE', 'UPDATE') THEN
        -- Two statements, since one statement cannot both lower a count and delete its row.
        EXECUTE format(
            'UPDATE record_counts AS counted SET count = counted.count - gone.count
            FROM (
                SELECT date_trunc(''hour'', timestamp AT TIME ZONE ''UTC'') AS hour, address,
                    %s AS level, count(*) AS count
                FROM removed GROUP BY 1, 2, 3
            ) AS gone
            WHERE counted.table_name = %L AND counted.hour = gone.hour
                AND counted.address = gone.address AND counted.level = gone.level',
            level_sql, TG_TABLE_NAME
        );
        EXECUTE format(
            'DELETE FROM record_counts AS counted
            USING (
                SELECT DISTINCT date_trunc(''hour'', timestamp AT TIME ZONE ''UTC'') AS hour,
                    address, %s AS level
                FROM removed
            ) AS gone
            WHERE counted.table_name = %L AND counted.hour = gone.hour
                AND counted.address = gone.address AND counted.level = gone.level
                AND counted.count <= 0',
            level_sql, TG_TABLE_NAME
        );
    END IF;

    IF TG_OP IN ('INSERT', 'UPDATE') THEN
        EXECUTE format(
            'INSERT INTO record_counts AS counted (table_name, hour, address, level, count)
            SELECT %L, date_trunc(''hour'', timestamp AT TIME ZONE ''UTC''), address, %s, count(*)
            FROM added GROUP BY 2, 3, 4 ORDER BY 2, 3, 4
            ON CONFLICT (table_name, hour, address, level)
            DO UPDATE SET count = counted.count + excluded.count',
            TG_TABLE_NAME, level_sql
        );
    END IF;

    RETURN NULL;
END
$$;

-- A trigger with transition tables takes one event, so each table has three.
CREATE TRIGGER tr_messages__counted_insert AFTER INSERT ON messages
    REFERENCING NEW TABLE AS added FOR EACH STATEMENT EXECUTE FUNCTION ceres_count_records();
CREATE TRIGGER tr_messages__counted_delete AFTER DELETE ON messages
    REFERENCING OLD TABLE AS removed FOR EACH STATEMENT EXECUTE FUNCTION ceres_count_records();
CREATE TRIGGER tr_messages__counted_update AFTER UPDATE ON messages
    REFERENCING OLD TABLE AS removed NEW TABLE AS added
    FOR EACH STATEMENT EXECUTE FUNCTION ceres_count_records();

CREATE TRIGGER tr_particles__counted_insert AFTER INSERT ON particles
    REFERENCING NEW TABLE AS added FOR EACH STATEMENT EXECUTE FUNCTION ceres_count_records();
CREATE TRIGGER tr_particles__counted_delete AFTER DELETE ON particles
    REFERENCING OLD TABLE AS removed FOR EACH STATEMENT EXECUTE FUNCTION ceres_count_records();
CREATE TRIGGER tr_particles__counted_update AFTER UPDATE ON particles
    REFERENCING OLD TABLE AS removed NEW TABLE AS added
    FOR EACH STATEMENT EXECUTE FUNCTION ceres_count_records();

CREATE TRIGGER tr_alerts__counted_insert AFTER INSERT ON alerts
    REFERENCING NEW TABLE AS added FOR EACH STATEMENT EXECUTE FUNCTION ceres_count_records();
CREATE TRIGGER tr_alerts__counted_delete AFTER DELETE ON alerts
    REFERENCING OLD TABLE AS removed FOR EACH STATEMENT EXECUTE FUNCTION ceres_count_records();
CREATE TRIGGER tr_alerts__counted_update AFTER UPDATE ON alerts
    REFERENCING OLD TABLE AS removed NEW TABLE AS added
    FOR EACH STATEMENT EXECUTE FUNCTION ceres_count_records();

CREATE TRIGGER tr_logs__counted_insert AFTER INSERT ON logs
    REFERENCING NEW TABLE AS added FOR EACH STATEMENT EXECUTE FUNCTION ceres_count_records();
CREATE TRIGGER tr_logs__counted_delete AFTER DELETE ON logs
    REFERENCING OLD TABLE AS removed FOR EACH STATEMENT EXECUTE FUNCTION ceres_count_records();
CREATE TRIGGER tr_logs__counted_update AFTER UPDATE ON logs
    REFERENCING OLD TABLE AS removed NEW TABLE AS added
    FOR EACH STATEMENT EXECUTE FUNCTION ceres_count_records();
