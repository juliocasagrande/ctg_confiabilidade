import json
import os


def connect():
    import pyodbc

    values = {
        "DRIVER": "ODBC Driver 17 for SQL Server",
        "SERVER": os.environ["SQL_SERVER"],
        "DATABASE": os.environ["SQL_DATABASE"],
        "UID": os.environ["SQL_USER"],
        "PWD": os.environ["SQL_PASSWORD"],
        "Encrypt": "no" if os.getenv("SQL_ENCRYPT") == "false" else "yes",
        "TrustServerCertificate": "yes" if os.getenv("SQL_TRUST_SERVER_CERTIFICATE") == "true" else "no",
        "APP": "Engenharia Lakehouse PI",
    }
    connection_string = ";".join(f"{key}={{{value.replace('}', '}}')}}}" for key, value in values.items())
    return pyodbc.connect(connection_string, timeout=5)


def rows(cursor, query):
    cursor.execute(query)
    columns = [field[0].lower() for field in cursor.description]
    return [dict(zip(columns, row)) for row in cursor.fetchall()]


def acquisition_enabled(cursor):
    cursor.execute(
        "SELECT ENABLED FROM dbo.ENG_LAKEHOUSE_ENDPOINTS WHERE ENDPOINT_ID = ?",
        "PI_ILSVPPI01",
    )
    row = cursor.fetchone()
    return row is None or bool(row[0])


def enabled_tags(cursor):
    return rows(
        cursor,
        """
        SELECT t.TAG_ID, t.EQUIPMENT_ID, t.SOURCE_SYSTEM, t.SOURCE_NODE_ID,
               t.TAG_TYPE, t.ENGINEERING_UNIT, t.SAMPLING_INTERVAL_MS, t.DEADBAND_VALUE,
               t.LOWER_LIMIT, t.UPPER_LIMIT, t.ALARM_LOW, t.ALARM_HIGH, t.CONFIG_VERSION,
               COALESCE(u.PLANT_ID, N'GENERAL') AS plant_id,
               COALESCE(u.UNIT_ID, N'GENERAL') AS unit_id
        FROM dbo.ENG_LAKEHOUSE_TAGS t
        LEFT JOIN dbo.ENG_LAKEHOUSE_EQUIPAMENTOS e ON e.EQUIPMENT_ID = t.EQUIPMENT_ID
        LEFT JOIN dbo.ENG_LAKEHOUSE_UNIDADES u ON u.UNIT_ID = e.UNIT_ID
        WHERE t.ENABLED = 1
        ORDER BY t.TAG_ID;
        """,
    )


def initial_values(cursor):
    cursor.execute("SELECT TAG_ID, VALUE FROM dbo.ENG_LAKEHOUSE_ULTIMA_LEITURA;")
    return {tag_id: float(value) for tag_id, value in cursor.fetchall() if value is not None}


def catalog_signature(cursor):
    cursor.execute(
        """
        SELECT COUNT(*), CONVERT(nvarchar(40), MAX(UPDATED_AT), 127)
        FROM dbo.ENG_LAKEHOUSE_TAGS WHERE ENABLED = 1;
        """
    )
    count, timestamp = cursor.fetchone()
    return int(count), timestamp or ""


def store_latest(cursor, events):
    # A rodada pode trazer mais de um evento da mesma tag. O buffer guarda o último.
    readings = {}
    for event in events:
        previous = readings.get(event.tag_id)
        if previous is None or event.event_time_utc >= previous.event_time_utc:
            readings[event.tag_id] = event
    records = [
        (event.tag_id, event.event_time_utc.isoformat(), event.value, event.quality_code)
        for event in readings.values()
    ]
    cursor.execute(
        """
        SET NOCOUNT ON;
        DECLARE @readings TABLE (
            TAG_ID nvarchar(140) COLLATE Latin1_General_100_BIN2 NOT NULL PRIMARY KEY,
            EVENT_TIME_UTC datetimeoffset(6) NOT NULL,
            VALUE decimal(18,6) NOT NULL,
            QUALITY_CODE int NOT NULL
        );
        INSERT @readings (TAG_ID, EVENT_TIME_UTC, VALUE, QUALITY_CODE)
        SELECT TAG_ID, EVENT_TIME_UTC, VALUE, QUALITY_CODE
        FROM OPENJSON(?) WITH (
            TAG_ID nvarchar(140) '$[0]',
            EVENT_TIME_UTC datetimeoffset(6) '$[1]',
            VALUE decimal(18,6) '$[2]',
            QUALITY_CODE int '$[3]'
        );

        UPDATE last_value
        SET EVENT_TIME_UTC = reading.EVENT_TIME_UTC, VALUE = reading.VALUE,
            QUALITY_CODE = reading.QUALITY_CODE, UPDATED_AT = SYSUTCDATETIME()
        FROM dbo.ENG_LAKEHOUSE_ULTIMA_LEITURA AS last_value WITH (UPDLOCK, HOLDLOCK)
        JOIN @readings AS reading ON reading.TAG_ID = last_value.TAG_ID
        WHERE reading.EVENT_TIME_UTC >= last_value.EVENT_TIME_UTC
          AND (last_value.VALUE <> reading.VALUE OR last_value.QUALITY_CODE <> reading.QUALITY_CODE);

        INSERT dbo.ENG_LAKEHOUSE_ULTIMA_LEITURA (TAG_ID, EVENT_TIME_UTC, VALUE, QUALITY_CODE)
        SELECT reading.TAG_ID, reading.EVENT_TIME_UTC, reading.VALUE, reading.QUALITY_CODE
        FROM @readings AS reading
        WHERE NOT EXISTS (
            SELECT 1 FROM dbo.ENG_LAKEHOUSE_ULTIMA_LEITURA AS last_value WITH (UPDLOCK, HOLDLOCK)
            WHERE last_value.TAG_ID = reading.TAG_ID
        );
        """,
        json.dumps(records, allow_nan=False),
    )
