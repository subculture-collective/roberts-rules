-- Names the organization a meeting belongs to. The DID is what the creator asked for; the name is a
-- display-only copy taken from the Foundation at creation, so reads never call it (ADR 0001).
-- Neither column grants any role or authority. Both are NULL for meetings created without one.
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS organization_did text CHECK (organization_did IS NULL OR length(organization_did) BETWEEN 1 AND 256);
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS organization_name text CHECK (organization_name IS NULL OR length(organization_name) BETWEEN 1 AND 200);
