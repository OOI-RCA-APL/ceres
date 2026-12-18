-- Hourly record totals per table, address, connection, direction, level and type, kept exact by
-- triggers on every record table so an aggregate reads a few rows per hour instead of scanning
-- every record. A dimension a table lacks holds an empty string, as does a record no connection
-- produced. `bytes` sums message payload octets and is zero elsewhere. `hour` is the UTC hour a
-- record's timestamp falls in.
--
-- `record_hours` gives each hour a generation that every insert, update and delete touching the
-- hour moves, whatever columns change, so a cache of an aggregate the totals cannot answer, such
-- as a payload prefix count, knows which hours to recount. A generation starts at a random value,
-- so an hour emptied and refilled, or a database recreated under the same name, never repeats a
-- generation a cache saw.
--
-- The backfill reads each record table once, so this migration takes time proportional to the
-- stored history.

CREATE TABLE IF NOT EXISTS record_counts (
    table_name TEXT NOT NULL,
    hour TIMESTAMP WITHOUT TIME ZONE NOT NULL,
    address TEXT NOT NULL,
    connection TEXT NOT NULL,
    direction TEXT NOT NULL,
    level TEXT NOT NULL,
    type TEXT NOT NULL,
    count BIGINT NOT NULL,
    bytes BIGINT NOT NULL,
    CONSTRAINT pk_record_counts
        PRIMARY KEY (table_name, hour, address, connection, direction, level, type)
);

CREATE TABLE IF NOT EXISTS record_hours (
    table_name TEXT NOT NULL,
    hour TIMESTAMP WITHOUT TIME ZONE NOT NULL,
    generation BIGINT NOT NULL,
    CONSTRAINT pk_record_hours PRIMARY KEY (table_name, hour)
);

INSERT INTO record_counts
    (table_name, hour, address, connection, direction, level, type, count, bytes)
SELECT 'messages', date_trunc('hour', timestamp AT TIME ZONE 'UTC'), address,
    coalesce(connection, ''), direction, '', '', count(*), sum(octet_length(data))
FROM messages GROUP BY 2, 3, 4, 5;
INSERT INTO record_counts
    (table_name, hour, address, connection, direction, level, type, count, bytes)
SELECT 'particles', date_trunc('hour', timestamp AT TIME ZONE 'UTC'), address,
    coalesce(connection, ''), '', '', type, count(*), 0
FROM particles GROUP BY 2, 3, 4, 7;
INSERT INTO record_counts
    (table_name, hour, address, connection, direction, level, type, count, bytes)
SELECT 'alerts', date_trunc('hour', timestamp AT TIME ZONE 'UTC'), address, '', '', level, type,
    count(*), 0
FROM alerts GROUP BY 2, 3, 6, 7;
INSERT INTO record_counts
    (table_name, hour, address, connection, direction, level, type, count, bytes)
SELECT 'logs', date_trunc('hour', timestamp AT TIME ZONE 'UTC'), address, '', '', level, '',
    count(*), 0
FROM logs GROUP BY 2, 3, 6;

INSERT INTO record_hours (table_name, hour, generation)
SELECT table_name, hour, floor(random() * 4611686018427387904)::BIGINT
FROM (SELECT DISTINCT table_name, hour FROM record_counts) AS counted;

-- Statement-level, so a batch of a thousand rows costs one grouped upsert. The rows go in key
-- order, so two concurrent writers lock shared rows in the same order and cannot deadlock.
CREATE OR REPLACE FUNCTION ceres_count_records() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    hour_sql TEXT := 'date_trunc(''hour'', timestamp AT TIME ZONE ''UTC'')';
    keys_sql TEXT := format(
        '%s AS hour, address, %s AS connection, %s AS direction, %s AS level, %s AS type',
        hour_sql,
        CASE WHEN TG_TABLE_NAME IN ('messages', 'particles')
            THEN 'coalesce(connection, '''')' ELSE '''''' END,
        CASE WHEN TG_TABLE_NAME = 'messages' THEN 'direction' ELSE '''''' END,
        CASE WHEN TG_TABLE_NAME IN ('alerts', 'logs') THEN 'level' ELSE '''''' END,
        CASE WHEN TG_TABLE_NAME IN ('alerts', 'particles') THEN 'type' ELSE '''''' END
    );
    bytes_sql TEXT := CASE WHEN TG_TABLE_NAME = 'messages'
        THEN 'octet_length(data)' ELSE '0' END;
    matched_sql TEXT := 'counted.table_name = %L AND counted.hour = gone.hour
        AND counted.address = gone.address AND counted.connection = gone.connection
        AND counted.direction = gone.direction AND counted.level = gone.level
        AND counted.type = gone.type';
    touched_sql TEXT := 'INSERT INTO record_hours AS touched (table_name, hour, generation)
        SELECT %L, hour, floor(random() * 4611686018427387904)::BIGINT
        FROM (SELECT DISTINCT %s AS hour FROM %I) AS changed ORDER BY hour
        ON CONFLICT (table_name, hour) DO UPDATE SET generation = touched.generation + 1';
BEGIN
    IF TG_OP IN ('DELETE', 'UPDATE') THEN
        -- Two statements, since one statement cannot both lower a total and delete its row.
        EXECUTE format(
            'UPDATE record_counts AS counted
            SET count = counted.count - gone.count, bytes = counted.bytes - gone.bytes
            FROM (
                SELECT %s, count(*) AS count, sum(%s) AS bytes
                FROM removed GROUP BY 1, 2, 3, 4, 5, 6
            ) AS gone
            WHERE ' || matched_sql,
            keys_sql, bytes_sql, TG_TABLE_NAME
        );
        EXECUTE format(
            'DELETE FROM record_counts AS counted
            USING (SELECT DISTINCT %s FROM removed) AS gone
            WHERE ' || matched_sql || ' AND counted.count <= 0',
            keys_sql, TG_TABLE_NAME
        );
        EXECUTE format(touched_sql, TG_TABLE_NAME, hour_sql, 'removed');
    END IF;

    IF TG_OP IN ('INSERT', 'UPDATE') THEN
        EXECUTE format(
            'INSERT INTO record_counts AS counted
                (table_name, hour, address, connection, direction, level, type, count, bytes)
            SELECT %L, %s, count(*), sum(%s)
            FROM added GROUP BY 2, 3, 4, 5, 6, 7 ORDER BY 2, 3, 4, 5, 6, 7
            ON CONFLICT (table_name, hour, address, connection, direction, level, type)
            DO UPDATE SET count = counted.count + excluded.count,
                bytes = counted.bytes + excluded.bytes',
            TG_TABLE_NAME, keys_sql, bytes_sql
        );
        EXECUTE format(touched_sql, TG_TABLE_NAME, hour_sql, 'added');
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
