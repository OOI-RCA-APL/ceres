-- Hourly record totals per table, address, connection, direction, level and type, kept exact by
-- triggers on every record table so an aggregate reads a few rows per hour instead of scanning
-- every record. A dimension a table lacks holds an empty string, as does a record no connection
-- produced. `bytes` sums message payload octets and is zero elsewhere. `hour` is the UTC hour a
-- record's timestamp falls in, written as `YYYY-MM-DDTHH:00:00Z`.
--
-- `record_hours` gives each hour a generation that every insert, update and delete touching the
-- hour moves, whatever columns change, so a cache of an aggregate the totals cannot answer, such
-- as a payload prefix count, knows which hours to recount. A generation starts at a random value,
-- so an hour emptied and refilled, or a database recreated under the same path, never repeats a
-- generation a cache saw.
--
-- The backfill reads each record table once, so this migration takes time proportional to the
-- stored history.

CREATE TABLE IF NOT EXISTS record_counts (
    table_name TEXT NOT NULL,
    hour TEXT NOT NULL,
    address TEXT NOT NULL,
    connection TEXT NOT NULL,
    direction TEXT NOT NULL,
    level TEXT NOT NULL,
    type TEXT NOT NULL,
    count INTEGER NOT NULL,
    bytes INTEGER NOT NULL,
    CONSTRAINT pk_record_counts
        PRIMARY KEY (table_name, hour, address, connection, direction, level, type)
);

CREATE TABLE IF NOT EXISTS record_hours (
    table_name TEXT NOT NULL,
    hour TEXT NOT NULL,
    generation INTEGER NOT NULL,
    CONSTRAINT pk_record_hours PRIMARY KEY (table_name, hour)
);

INSERT INTO record_counts
    (table_name, hour, address, connection, direction, level, type, count, bytes)
SELECT 'messages', strftime('%Y-%m-%dT%H:00:00Z', timestamp), address, coalesce(connection, ''),
    direction, '', '', count(*), sum(length(data))
FROM messages GROUP BY 2, 3, 4, 5;
INSERT INTO record_counts
    (table_name, hour, address, connection, direction, level, type, count, bytes)
SELECT 'particles', strftime('%Y-%m-%dT%H:00:00Z', timestamp), address, coalesce(connection, ''),
    '', '', type, count(*), 0
FROM particles GROUP BY 2, 3, 4, 7;
INSERT INTO record_counts
    (table_name, hour, address, connection, direction, level, type, count, bytes)
SELECT 'alerts', strftime('%Y-%m-%dT%H:00:00Z', timestamp), address, '', '', level, type,
    count(*), 0
FROM alerts GROUP BY 2, 3, 6, 7;
INSERT INTO record_counts
    (table_name, hour, address, connection, direction, level, type, count, bytes)
SELECT 'logs', strftime('%Y-%m-%dT%H:00:00Z', timestamp), address, '', '', level, '', count(*), 0
FROM logs GROUP BY 2, 3, 6;

-- Shifted right so adding one per change never overflows into a floating-point value.
INSERT INTO record_hours (table_name, hour, generation)
SELECT table_name, hour, abs(random() >> 2) FROM record_counts GROUP BY table_name, hour;

-- Row-level, since SQLite has no statement triggers. Each record table has one trigger per event,
-- written out because SQLite triggers take no parameters.

CREATE TRIGGER tr_messages__counted_insert AFTER INSERT ON messages BEGIN
    INSERT INTO record_counts
        (table_name, hour, address, connection, direction, level, type, count, bytes)
    VALUES ('messages', strftime('%Y-%m-%dT%H:00:00Z', new.timestamp), new.address,
        coalesce(new.connection, ''), new.direction, '', '', 1, length(new.data))
    ON CONFLICT (table_name, hour, address, connection, direction, level, type)
    DO UPDATE SET count = count + 1, bytes = bytes + excluded.bytes;
    INSERT INTO record_hours (table_name, hour, generation)
    VALUES ('messages', strftime('%Y-%m-%dT%H:00:00Z', new.timestamp), abs(random() >> 2))
    ON CONFLICT (table_name, hour) DO UPDATE SET generation = generation + 1;
END;

CREATE TRIGGER tr_messages__counted_delete AFTER DELETE ON messages BEGIN
    UPDATE record_counts SET count = count - 1, bytes = bytes - length(old.data)
    WHERE table_name = 'messages' AND hour = strftime('%Y-%m-%dT%H:00:00Z', old.timestamp)
        AND address = old.address AND connection = coalesce(old.connection, '')
        AND direction = old.direction AND level = '' AND type = '';
    DELETE FROM record_counts WHERE table_name = 'messages'
        AND hour = strftime('%Y-%m-%dT%H:00:00Z', old.timestamp) AND count <= 0;
    INSERT INTO record_hours (table_name, hour, generation)
    VALUES ('messages', strftime('%Y-%m-%dT%H:00:00Z', old.timestamp), abs(random() >> 2))
    ON CONFLICT (table_name, hour) DO UPDATE SET generation = generation + 1;
END;

CREATE TRIGGER tr_messages__counted_update AFTER UPDATE ON messages BEGIN
    UPDATE record_counts SET count = count - 1, bytes = bytes - length(old.data)
    WHERE table_name = 'messages' AND hour = strftime('%Y-%m-%dT%H:00:00Z', old.timestamp)
        AND address = old.address AND connection = coalesce(old.connection, '')
        AND direction = old.direction AND level = '' AND type = '';
    DELETE FROM record_counts WHERE table_name = 'messages'
        AND hour = strftime('%Y-%m-%dT%H:00:00Z', old.timestamp) AND count <= 0;
    INSERT INTO record_counts
        (table_name, hour, address, connection, direction, level, type, count, bytes)
    VALUES ('messages', strftime('%Y-%m-%dT%H:00:00Z', new.timestamp), new.address,
        coalesce(new.connection, ''), new.direction, '', '', 1, length(new.data))
    ON CONFLICT (table_name, hour, address, connection, direction, level, type)
    DO UPDATE SET count = count + 1, bytes = bytes + excluded.bytes;
    INSERT INTO record_hours (table_name, hour, generation)
    VALUES ('messages', strftime('%Y-%m-%dT%H:00:00Z', old.timestamp), abs(random() >> 2)),
        ('messages', strftime('%Y-%m-%dT%H:00:00Z', new.timestamp), abs(random() >> 2))
    ON CONFLICT (table_name, hour) DO UPDATE SET generation = generation + 1;
END;

CREATE TRIGGER tr_particles__counted_insert AFTER INSERT ON particles BEGIN
    INSERT INTO record_counts
        (table_name, hour, address, connection, direction, level, type, count, bytes)
    VALUES ('particles', strftime('%Y-%m-%dT%H:00:00Z', new.timestamp), new.address,
        coalesce(new.connection, ''), '', '', new.type, 1, 0)
    ON CONFLICT (table_name, hour, address, connection, direction, level, type)
    DO UPDATE SET count = count + 1;
    INSERT INTO record_hours (table_name, hour, generation)
    VALUES ('particles', strftime('%Y-%m-%dT%H:00:00Z', new.timestamp), abs(random() >> 2))
    ON CONFLICT (table_name, hour) DO UPDATE SET generation = generation + 1;
END;

CREATE TRIGGER tr_particles__counted_delete AFTER DELETE ON particles BEGIN
    UPDATE record_counts SET count = count - 1
    WHERE table_name = 'particles' AND hour = strftime('%Y-%m-%dT%H:00:00Z', old.timestamp)
        AND address = old.address AND connection = coalesce(old.connection, '')
        AND direction = '' AND level = '' AND type = old.type;
    DELETE FROM record_counts WHERE table_name = 'particles'
        AND hour = strftime('%Y-%m-%dT%H:00:00Z', old.timestamp) AND count <= 0;
    INSERT INTO record_hours (table_name, hour, generation)
    VALUES ('particles', strftime('%Y-%m-%dT%H:00:00Z', old.timestamp), abs(random() >> 2))
    ON CONFLICT (table_name, hour) DO UPDATE SET generation = generation + 1;
END;

CREATE TRIGGER tr_particles__counted_update AFTER UPDATE ON particles BEGIN
    UPDATE record_counts SET count = count - 1
    WHERE table_name = 'particles' AND hour = strftime('%Y-%m-%dT%H:00:00Z', old.timestamp)
        AND address = old.address AND connection = coalesce(old.connection, '')
        AND direction = '' AND level = '' AND type = old.type;
    DELETE FROM record_counts WHERE table_name = 'particles'
        AND hour = strftime('%Y-%m-%dT%H:00:00Z', old.timestamp) AND count <= 0;
    INSERT INTO record_counts
        (table_name, hour, address, connection, direction, level, type, count, bytes)
    VALUES ('particles', strftime('%Y-%m-%dT%H:00:00Z', new.timestamp), new.address,
        coalesce(new.connection, ''), '', '', new.type, 1, 0)
    ON CONFLICT (table_name, hour, address, connection, direction, level, type)
    DO UPDATE SET count = count + 1;
    INSERT INTO record_hours (table_name, hour, generation)
    VALUES ('particles', strftime('%Y-%m-%dT%H:00:00Z', old.timestamp), abs(random() >> 2)),
        ('particles', strftime('%Y-%m-%dT%H:00:00Z', new.timestamp), abs(random() >> 2))
    ON CONFLICT (table_name, hour) DO UPDATE SET generation = generation + 1;
END;

CREATE TRIGGER tr_alerts__counted_insert AFTER INSERT ON alerts BEGIN
    INSERT INTO record_counts
        (table_name, hour, address, connection, direction, level, type, count, bytes)
    VALUES ('alerts', strftime('%Y-%m-%dT%H:00:00Z', new.timestamp), new.address, '', '',
        new.level, new.type, 1, 0)
    ON CONFLICT (table_name, hour, address, connection, direction, level, type)
    DO UPDATE SET count = count + 1;
    INSERT INTO record_hours (table_name, hour, generation)
    VALUES ('alerts', strftime('%Y-%m-%dT%H:00:00Z', new.timestamp), abs(random() >> 2))
    ON CONFLICT (table_name, hour) DO UPDATE SET generation = generation + 1;
END;

CREATE TRIGGER tr_alerts__counted_delete AFTER DELETE ON alerts BEGIN
    UPDATE record_counts SET count = count - 1
    WHERE table_name = 'alerts' AND hour = strftime('%Y-%m-%dT%H:00:00Z', old.timestamp)
        AND address = old.address AND connection = '' AND direction = ''
        AND level = old.level AND type = old.type;
    DELETE FROM record_counts WHERE table_name = 'alerts'
        AND hour = strftime('%Y-%m-%dT%H:00:00Z', old.timestamp) AND count <= 0;
    INSERT INTO record_hours (table_name, hour, generation)
    VALUES ('alerts', strftime('%Y-%m-%dT%H:00:00Z', old.timestamp), abs(random() >> 2))
    ON CONFLICT (table_name, hour) DO UPDATE SET generation = generation + 1;
END;

CREATE TRIGGER tr_alerts__counted_update AFTER UPDATE ON alerts BEGIN
    UPDATE record_counts SET count = count - 1
    WHERE table_name = 'alerts' AND hour = strftime('%Y-%m-%dT%H:00:00Z', old.timestamp)
        AND address = old.address AND connection = '' AND direction = ''
        AND level = old.level AND type = old.type;
    DELETE FROM record_counts WHERE table_name = 'alerts'
        AND hour = strftime('%Y-%m-%dT%H:00:00Z', old.timestamp) AND count <= 0;
    INSERT INTO record_counts
        (table_name, hour, address, connection, direction, level, type, count, bytes)
    VALUES ('alerts', strftime('%Y-%m-%dT%H:00:00Z', new.timestamp), new.address, '', '',
        new.level, new.type, 1, 0)
    ON CONFLICT (table_name, hour, address, connection, direction, level, type)
    DO UPDATE SET count = count + 1;
    INSERT INTO record_hours (table_name, hour, generation)
    VALUES ('alerts', strftime('%Y-%m-%dT%H:00:00Z', old.timestamp), abs(random() >> 2)),
        ('alerts', strftime('%Y-%m-%dT%H:00:00Z', new.timestamp), abs(random() >> 2))
    ON CONFLICT (table_name, hour) DO UPDATE SET generation = generation + 1;
END;

CREATE TRIGGER tr_logs__counted_insert AFTER INSERT ON logs BEGIN
    INSERT INTO record_counts
        (table_name, hour, address, connection, direction, level, type, count, bytes)
    VALUES ('logs', strftime('%Y-%m-%dT%H:00:00Z', new.timestamp), new.address, '', '',
        new.level, '', 1, 0)
    ON CONFLICT (table_name, hour, address, connection, direction, level, type)
    DO UPDATE SET count = count + 1;
    INSERT INTO record_hours (table_name, hour, generation)
    VALUES ('logs', strftime('%Y-%m-%dT%H:00:00Z', new.timestamp), abs(random() >> 2))
    ON CONFLICT (table_name, hour) DO UPDATE SET generation = generation + 1;
END;

CREATE TRIGGER tr_logs__counted_delete AFTER DELETE ON logs BEGIN
    UPDATE record_counts SET count = count - 1
    WHERE table_name = 'logs' AND hour = strftime('%Y-%m-%dT%H:00:00Z', old.timestamp)
        AND address = old.address AND connection = '' AND direction = ''
        AND level = old.level AND type = '';
    DELETE FROM record_counts WHERE table_name = 'logs'
        AND hour = strftime('%Y-%m-%dT%H:00:00Z', old.timestamp) AND count <= 0;
    INSERT INTO record_hours (table_name, hour, generation)
    VALUES ('logs', strftime('%Y-%m-%dT%H:00:00Z', old.timestamp), abs(random() >> 2))
    ON CONFLICT (table_name, hour) DO UPDATE SET generation = generation + 1;
END;

CREATE TRIGGER tr_logs__counted_update AFTER UPDATE ON logs BEGIN
    UPDATE record_counts SET count = count - 1
    WHERE table_name = 'logs' AND hour = strftime('%Y-%m-%dT%H:00:00Z', old.timestamp)
        AND address = old.address AND connection = '' AND direction = ''
        AND level = old.level AND type = '';
    DELETE FROM record_counts WHERE table_name = 'logs'
        AND hour = strftime('%Y-%m-%dT%H:00:00Z', old.timestamp) AND count <= 0;
    INSERT INTO record_counts
        (table_name, hour, address, connection, direction, level, type, count, bytes)
    VALUES ('logs', strftime('%Y-%m-%dT%H:00:00Z', new.timestamp), new.address, '', '',
        new.level, '', 1, 0)
    ON CONFLICT (table_name, hour, address, connection, direction, level, type)
    DO UPDATE SET count = count + 1;
    INSERT INTO record_hours (table_name, hour, generation)
    VALUES ('logs', strftime('%Y-%m-%dT%H:00:00Z', old.timestamp), abs(random() >> 2)),
        ('logs', strftime('%Y-%m-%dT%H:00:00Z', new.timestamp), abs(random() >> 2))
    ON CONFLICT (table_name, hour) DO UPDATE SET generation = generation + 1;
END;
