-- A request made when the match is already full (FR-24, DEC-029). Only an admin may approve it;
-- approving it adds one seat to the match.
ALTER TABLE join_requests ADD COLUMN over_capacity boolean NOT NULL DEFAULT false;
