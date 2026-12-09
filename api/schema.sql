CREATE TABLE IF NOT EXISTS shares (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  title TEXT NOT NULL,
  html TEXT NOT NULL,
  visibility TEXT NOT NULL CHECK (visibility IN ('private', 'link', 'restricted')),
  emails TEXT NOT NULL
);
