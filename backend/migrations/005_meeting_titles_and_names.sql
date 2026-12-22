-- ADR 0013: what a meeting and its people are called on the page. The journal knows people only by ID,
-- so a name can be removed without rewriting history. Never published (ADR 0001).
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS title text CHECK (title IS NULL OR length(title) BETWEEN 1 AND 200);

CREATE TABLE IF NOT EXISTS meeting_names (
  meeting_id uuid NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  participant_id text NOT NULL CHECK (length(participant_id) BETWEEN 1 AND 200),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  PRIMARY KEY (meeting_id, participant_id)
);
