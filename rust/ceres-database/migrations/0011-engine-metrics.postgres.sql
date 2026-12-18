-- One row per stored period of the engine's own metrics, the whole summary as one document.
-- The engine reads a day of rows at most and folds them itself, so typed columns would serve
-- no query.

CREATE TABLE IF NOT EXISTS engine_metrics (
    timestamp TIMESTAMP WITH TIME ZONE NOT NULL,
    metrics JSONB NOT NULL,
    CONSTRAINT pk_engine_metrics PRIMARY KEY (timestamp)
);
