WITH normalized_paths AS (
  SELECT
    id,
    folder_path,
    replace(folder_path, '\', '/') AS slash_path
  FROM sessions
  WHERE deleted_at IS NULL
    AND trim(folder_path) <> ''
),
folder_usage AS (
  SELECT
    normalized_paths.folder_path,
    lower(trim(
      CASE
        WHEN instr(normalized_paths.slash_path, '/') > 0
        THEN substr(
          normalized_paths.slash_path,
          1,
          instr(normalized_paths.slash_path, '/') - 1
        )
        ELSE normalized_paths.slash_path
      END
    )) AS folder_key,
    COUNT(*) AS meeting_count,
    MAX(sessions.updated_at) AS latest_updated_at
  FROM normalized_paths
  JOIN sessions ON sessions.id = normalized_paths.id
  GROUP BY normalized_paths.folder_path
),
ranked AS (
  SELECT
    folder_path,
    folder_key,
    row_number() OVER (
      PARTITION BY folder_key
      ORDER BY meeting_count DESC, latest_updated_at DESC, folder_path ASC
    ) AS path_rank
  FROM folder_usage
),
canonical AS (
  SELECT
    folder_key,
    folder_path AS canonical_path
  FROM ranked
  WHERE path_rank = 1
)
UPDATE sessions
SET
  folder_path = (
    SELECT canonical.canonical_path
    FROM canonical
    WHERE canonical.folder_key = lower(trim(
      CASE
        WHEN instr(replace(sessions.folder_path, '\', '/'), '/') > 0
        THEN substr(
          replace(sessions.folder_path, '\', '/'),
          1,
          instr(replace(sessions.folder_path, '\', '/'), '/') - 1
        )
        ELSE replace(sessions.folder_path, '\', '/')
      END
    ))
  ),
  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE deleted_at IS NULL
  AND trim(folder_path) <> ''
  AND folder_path <> (
    SELECT canonical.canonical_path
    FROM canonical
    WHERE canonical.folder_key = lower(trim(
      CASE
        WHEN instr(replace(sessions.folder_path, '\', '/'), '/') > 0
        THEN substr(
          replace(sessions.folder_path, '\', '/'),
          1,
          instr(replace(sessions.folder_path, '\', '/'), '/') - 1
        )
        ELSE replace(sessions.folder_path, '\', '/')
      END
    ))
  );