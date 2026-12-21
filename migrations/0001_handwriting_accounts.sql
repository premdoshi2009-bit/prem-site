-- Handwriting maker accounts. Only Google's account id (sub) is kept about a person.

CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  google_sub TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);

-- token_hash is the SHA-256 of the session cookie; the cookie itself is never stored.
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);

-- One row per part of a person's letters: p0, p1, p2 (photographed sheets) and d (drawn on screen).
CREATE TABLE hands (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  part TEXT NOT NULL,
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, part)
);
