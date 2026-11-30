-- Payment proof (FR-22): a member attaches a photo or screenshot of the transfer to a claim.
-- The file lives in the media volume; the path is relative to it.
ALTER TABLE payment_claims ADD COLUMN proof_path text;
