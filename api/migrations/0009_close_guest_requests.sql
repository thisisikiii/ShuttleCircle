-- DEC-027: joining needs an account. Open guest requests (not yet paid) are cancelled. A guest seat already
-- confirmed (paid) is kept, so nobody loses a seat they paid for.
UPDATE join_requests SET status = 'cancelled', hold_expires_at = NULL, updated_at = now()
WHERE user_id IS NULL AND status IN ('pending', 'awaiting_payment');
