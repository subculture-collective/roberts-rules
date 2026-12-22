-- ADR 0014: people with the meeting link ask to join, and the chair or secretary lets them in.
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS accepts_join_requests boolean NOT NULL DEFAULT false;

-- token_hash is the hash of the cookie the asking browser holds. Letting the person in turns it into a session.
CREATE TABLE IF NOT EXISTS meeting_join_requests (
  id uuid PRIMARY KEY,
  meeting_id uuid NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE CHECK (length(token_hash) = 64),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  refused_at timestamptz,
  created_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS meeting_join_requests_meeting_idx ON meeting_join_requests(meeting_id, created_at);
