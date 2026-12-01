-- Hourly record counts per table, address and log level, kept exact by triggers on every record
-- table so a count chart reads a few rows per hour instead of scanning every record. `level` is
-- empty outside `logs`, and `hour` is the UTC hour a record's timestamp falls in, written the way
-- a count bucket starts.
--
-- The backfill reads each record table once, so this migration takes time proportional to the
-- stored history. SQLite triggers run per row, adding one keyed upsert to each record written.

CREATE TABLE IF NOT EXISTS record_counts (
    table_name TEXT NOT NULL,
    hour TEXT NOT NULL,
    address TEXT NOT NULL,
    level TEXT NOT NULL,
    count INTEGER NOT NULL,
    CONSTRAINT pk_record_counts PRIMARY KEY (table_name, hour, address, level)
);

INSERT INTO record_counts (table_name, hour, address, level, count)
SELECT 'messages', strftime('%Y-%m-%dT%H:00:00Z', timestamp), address, '', count(*)
FROM messages GROUP BY 2, 3;
INSERT INTO record_counts (table_name, hour, address, level, count)
SELECT 'particles', strftime('%Y-%m-%dT%H:00:00Z', timestamp), address, '', count(*)
FROM particles GROUP BY 2, 3;
INSERT INTO record_counts (table_name, hour, address, level, count)
SELECT 'alerts', strftime('%Y-%m-%dT%H:00:00Z', timestamp), address, '', count(*)
FROM alerts GROUP BY 2, 3;
INSERT INTO record_counts (table_name, hour, address, level, count)
SELECT 'logs', strftime('%Y-%m-%dT%H:00:00Z', timestamp), address, level, count(*)
FROM logs GROUP BY 2, 3, 4;

CREATE TRIGGER IF NOT EXISTS tr_messages__counted_insert AFTER INSERT ON messages BEGIN
    INSERT INTO record_counts (table_name, hour, address, level, count)
    VALUES ('messages', strftime('%Y-%m-%dT%H:00:00Z', NEW.timestamp), NEW.address, '', 1)
    ON CONFLICT (table_name, hour, address, level) DO UPDATE SET count = count + 1;
END;
CREATE TRIGGER IF NOT EXISTS tr_messages__counted_delete AFTER DELETE ON messages BEGIN
    UPDATE record_counts SET count = count - 1
    WHERE table_name = 'messages' AND hour = strftime('%Y-%m-%dT%H:00:00Z', OLD.timestamp)
        AND address = OLD.address AND level = '';
    DELETE FROM record_counts
    WHERE table_name = 'messages' AND hour = strftime('%Y-%m-%dT%H:00:00Z', OLD.timestamp)
        AND address = OLD.address AND level = '' AND count <= 0;
END;
CREATE TRIGGER IF NOT EXISTS tr_messages__counted_update AFTER UPDATE OF timestamp, address
ON messages BEGIN
    UPDATE record_counts SET count = count - 1
    WHERE table_name = 'messages' AND hour = strftime('%Y-%m-%dT%H:00:00Z', OLD.timestamp)
        AND address = OLD.address AND level = '';
    DELETE FROM record_counts
    WHERE table_name = 'messages' AND hour = strftime('%Y-%m-%dT%H:00:00Z', OLD.timestamp)
        AND address = OLD.address AND level = '' AND count <= 0;
    INSERT INTO record_counts (table_name, hour, address, level, count)
    VALUES ('messages', strftime('%Y-%m-%dT%H:00:00Z', NEW.timestamp), NEW.address, '', 1)
    ON CONFLICT (table_name, hour, address, level) DO UPDATE SET count = count + 1;
END;

CREATE TRIGGER IF NOT EXISTS tr_particles__counted_insert AFTER INSERT ON particles BEGIN
    INSERT INTO record_counts (table_name, hour, address, level, count)
    VALUES ('particles', strftime('%Y-%m-%dT%H:00:00Z', NEW.timestamp), NEW.address, '', 1)
    ON CONFLICT (table_name, hour, address, level) DO UPDATE SET count = count + 1;
END;
CREATE TRIGGER IF NOT EXISTS tr_particles__counted_delete AFTER DELETE ON particles BEGIN
    UPDATE record_counts SET count = count - 1
    WHERE table_name = 'particles' AND hour = strftime('%Y-%m-%dT%H:00:00Z', OLD.timestamp)
        AND address = OLD.address AND level = '';
    DELETE FROM record_counts
    WHERE table_name = 'particles' AND hour = strftime('%Y-%m-%dT%H:00:00Z', OLD.timestamp)
        AND address = OLD.address AND level = '' AND count <= 0;
END;
CREATE TRIGGER IF NOT EXISTS tr_particles__counted_update AFTER UPDATE OF timestamp, address
ON particles BEGIN
    UPDATE record_counts SET count = count - 1
    WHERE table_name = 'particles' AND hour = strftime('%Y-%m-%dT%H:00:00Z', OLD.timestamp)
        AND address = OLD.address AND level = '';
    DELETE FROM record_counts
    WHERE table_name = 'particles' AND hour = strftime('%Y-%m-%dT%H:00:00Z', OLD.timestamp)
        AND address = OLD.address AND level = '' AND count <= 0;
    INSERT INTO record_counts (table_name, hour, address, level, count)
    VALUES ('particles', strftime('%Y-%m-%dT%H:00:00Z', NEW.timestamp), NEW.address, '', 1)
    ON CONFLICT (table_name, hour, address, level) DO UPDATE SET count = count + 1;
END;

CREATE TRIGGER IF NOT EXISTS tr_alerts__counted_insert AFTER INSERT ON alerts BEGIN
    INSERT INTO record_counts (table_name, hour, address, level, count)
    VALUES ('alerts', strftime('%Y-%m-%dT%H:00:00Z', NEW.timestamp), NEW.address, '', 1)
    ON CONFLICT (table_name, hour, address, level) DO UPDATE SET count = count + 1;
END;
CREATE TRIGGER IF NOT EXISTS tr_alerts__counted_delete AFTER DELETE ON alerts BEGIN
    UPDATE record_counts SET count = count - 1
    WHERE table_name = 'alerts' AND hour = strftime('%Y-%m-%dT%H:00:00Z', OLD.timestamp)
        AND address = OLD.address AND level = '';
    DELETE FROM record_counts
    WHERE table_name = 'alerts' AND hour = strftime('%Y-%m-%dT%H:00:00Z', OLD.timestamp)
        AND address = OLD.address AND level = '' AND count <= 0;
END;
CREATE TRIGGER IF NOT EXISTS tr_alerts__counted_update AFTER UPDATE OF timestamp, address
ON alerts BEGIN
    UPDATE record_counts SET count = count - 1
    WHERE table_name = 'alerts' AND hour = strftime('%Y-%m-%dT%H:00:00Z', OLD.timestamp)
        AND address = OLD.address AND level = '';
    DELETE FROM record_counts
    WHERE table_name = 'alerts' AND hour = strftime('%Y-%m-%dT%H:00:00Z', OLD.timestamp)
        AND address = OLD.address AND level = '' AND count <= 0;
    INSERT INTO record_counts (table_name, hour, address, level, count)
    VALUES ('alerts', strftime('%Y-%m-%dT%H:00:00Z', NEW.timestamp), NEW.address, '', 1)
    ON CONFLICT (table_name, hour, address, level) DO UPDATE SET count = count + 1;
END;

CREATE TRIGGER IF NOT EXISTS tr_logs__counted_insert AFTER INSERT ON logs BEGIN
    INSERT INTO record_counts (table_name, hour, address, level, count)
    VALUES ('logs', strftime('%Y-%m-%dT%H:00:00Z', NEW.timestamp), NEW.address, NEW.level, 1)
    ON CONFLICT (table_name, hour, address, level) DO UPDATE SET count = count + 1;
END;
CREATE TRIGGER IF NOT EXISTS tr_logs__counted_delete AFTER DELETE ON logs BEGIN
    UPDATE record_counts SET count = count - 1
    WHERE table_name = 'logs' AND hour = strftime('%Y-%m-%dT%H:00:00Z', OLD.timestamp)
        AND address = OLD.address AND level = OLD.level;
    DELETE FROM record_counts
    WHERE table_name = 'logs' AND hour = strftime('%Y-%m-%dT%H:00:00Z', OLD.timestamp)
        AND address = OLD.address AND level = OLD.level AND count <= 0;
END;
CREATE TRIGGER IF NOT EXISTS tr_logs__counted_update AFTER UPDATE OF timestamp, address, level
ON logs BEGIN
    UPDATE record_counts SET count = count - 1
    WHERE table_name = 'logs' AND hour = strftime('%Y-%m-%dT%H:00:00Z', OLD.timestamp)
        AND address = OLD.address AND level = OLD.level;
    DELETE FROM record_counts
    WHERE table_name = 'logs' AND hour = strftime('%Y-%m-%dT%H:00:00Z', OLD.timestamp)
        AND address = OLD.address AND level = OLD.level AND count <= 0;
    INSERT INTO record_counts (table_name, hour, address, level, count)
    VALUES ('logs', strftime('%Y-%m-%dT%H:00:00Z', NEW.timestamp), NEW.address, NEW.level, 1)
    ON CONFLICT (table_name, hour, address, level) DO UPDATE SET count = count + 1;
END;
