CREATE TABLE ontology_version_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  version_label TEXT NOT NULL,
  base_label TEXT NOT NULL,
  kind TEXT NOT NULL,
  change_note TEXT NOT NULL DEFAULT '',
  snapshot_json TEXT NOT NULL,
  role TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
