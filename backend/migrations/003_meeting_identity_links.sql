-- ADR 0009: links a Foundation identity to a seat that an enrollment token granted.
-- An access credential, not meeting activity: kept outside the journal and never published.
-- did_hmac is HMAC-SHA-256 of the DID under IDENTITY_LINK_KEY; the raw DID is never stored.
CREATE TABLE IF NOT EXISTS meeting_identity_links (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  meeting_id uuid NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  participant_id text NOT NULL CHECK (length(participant_id) BETWEEN 1 AND 200),
  role text NOT NULL CHECK (role IN ('administrator','chair','parliamentarian','secretary','teller','delegate','alternate','participant','observer','technicalOperator')),
  did_hmac text NOT NULL CHECK (did_hmac ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);

-- At most one active link per seat, and per identity in each meeting.
CREATE UNIQUE INDEX IF NOT EXISTS meeting_identity_links_active_seat_idx ON meeting_identity_links(meeting_id, participant_id) WHERE revoked_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS meeting_identity_links_active_did_idx ON meeting_identity_links(meeting_id, did_hmac) WHERE revoked_at IS NULL;
