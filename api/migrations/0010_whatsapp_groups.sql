-- FR-25, DEC-031: one WhatsApp group per match, created by the linked club number (the group admin).
-- A player is added once their seat is confirmed (paid, confirmed by an admin).
ALTER TABLE matches ADD COLUMN wa_group_id text;
ALTER TABLE join_requests
  ADD COLUMN wa_added_at timestamptz,
  ADD COLUMN wa_add_attempts int NOT NULL DEFAULT 0;
