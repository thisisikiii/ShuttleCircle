# DATABASE.md: ShuttleCircle

PostgreSQL 17. Accessed from Rust with SQLx; schema managed by SQLx SQL migrations (`migrations/*.sql`). There is no ORM and no Prisma schema: the DDL in §3 is the source of truth and is the content of the first migration.

## 1. ERD

```mermaid
erDiagram
    USERS ||--|| WALLETS : owns
    USERS ||--o{ REFRESH_TOKENS : has
    USERS ||--o{ EMAIL_TOKENS : has
    USERS ||--o{ MATCHES : hosts
    USERS ||--o{ JOIN_REQUESTS : submits
    MATCHES ||--o{ JOIN_REQUESTS : receives
    MATCHES ||--o{ MATCH_MEDIA : documents
    USERS ||--o{ WALLET_TXNS : ledger
    PAYMENTS ||--o| WALLET_TXNS : credits
    JOIN_REQUESTS ||--o{ PAYMENTS : paid_by
    JOIN_REQUESTS ||--o{ WALLET_TXNS : settles
    USERS ||--o{ MEMBERSHIPS : buys
    USERS ||--o{ REWARDS : earns
    REWARDS |o--o| JOIN_REQUESTS : redeemed_on
    USERS ||--o{ NOTIFICATIONS : receives
    USERS ||--o{ EXPENSES : records
    MATCHES ||--o{ ROTATION_COURTS : has
    MATCHES ||--o{ ROTATION_GAMES : schedules
    JOIN_REQUESTS ||--o| ROTATION_PLAYERS : checks_in
```

## 2. Rules the schema enforces

| Rule | Mechanism |
|:---|:---|
| Guests are not users (DEC-001) | `join_requests.user_id` is null and `guest_sid` set until conversion |
| Money is whole rupiah | `BIGINT`, no decimals |
| Balance never negative | `CHECK (balance_idr >= 0)` |
| Ledger is append-only | Application never updates or deletes `wallet_txns`; corrections are new `adjustment` rows |
| One gateway credit per payment | Unique index on `wallet_txns(payment_id)` |
| One open request per player per match | Partial unique indexes on `join_requests` |
| One membership per member per month | `UNIQUE (user_id, month)` |
| A reward is redeemed once | `UNIQUE (redeemed_request_id)` |
| Match status is derived | No stored status; only `cancelled_at` |
| One next turn and one running game per court | Partial unique indexes on `rotation_games(match_id, court)` |

Capacity is enforced in code, not by a constraint: approval runs `SELECT ... FROM matches WHERE id = $1 FOR UPDATE`, counts requests in `awaiting_payment` or `confirmed`, and only then changes the request. Every wallet change runs `SELECT ... FROM wallets WHERE user_id = $1 FOR UPDATE` first. Lock order is always match, then request, then wallet, to avoid deadlocks.

## 3. Schema (migration `0001_init.sql`)

```sql
CREATE TYPE user_role      AS ENUM ('superadmin','admin','host','member');
CREATE TYPE user_status    AS ENUM ('active','suspended');
CREATE TYPE match_type     AS ENUM ('beginner_friendly','intermediate');
CREATE TYPE request_status AS ENUM ('pending','awaiting_payment','confirmed','rejected','cancelled','expired');
CREATE TYPE payment_method AS ENUM ('membership','reward','wallet','gateway');
CREATE TYPE txn_type       AS ENUM ('topup','manual_credit','match_payment','membership','donation','refund','adjustment');
CREATE TYPE payment_purpose AS ENUM ('topup','match');
CREATE TYPE payment_status AS ENUM ('pending','settled','expired','failed');
CREATE TYPE media_kind     AS ENUM ('photo','video');
CREATE TYPE expense_category AS ENUM ('drinking_water','shuttlecock','other');
CREATE TYPE email_token_purpose AS ENUM ('verify','reset');

CREATE TABLE users (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email             text NOT NULL,              -- stored lowercased
  password_hash     text,                       -- Argon2id; null if Google-only
  google_sub        text,
  full_name         text NOT NULL,
  whatsapp_number   text,
  role              user_role   NOT NULL DEFAULT 'member',
  status            user_status NOT NULL DEFAULT 'active',
  email_verified_at timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CHECK (email = lower(email)),
  CHECK (password_hash IS NOT NULL OR google_sub IS NOT NULL)
);
CREATE UNIQUE INDEX users_email_key  ON users(email);
CREATE UNIQUE INDEX users_google_key ON users(google_sub) WHERE google_sub IS NOT NULL;

CREATE TABLE refresh_tokens (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  bytea NOT NULL UNIQUE,            -- SHA-256 of the token
  expires_at  timestamptz NOT NULL,
  revoked_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX refresh_tokens_user_idx ON refresh_tokens(user_id);

CREATE TABLE email_tokens (
  token_hash  bytea PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose     email_token_purpose NOT NULL,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz
);

-- One row per user, created in the same transaction as the user.
CREATE TABLE wallets (
  user_id     uuid PRIMARY KEY REFERENCES users(id),
  balance_idr bigint NOT NULL DEFAULT 0 CHECK (balance_idr >= 0),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE matches (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  host_id                 uuid NOT NULL REFERENCES users(id),
  created_by              uuid NOT NULL REFERENCES users(id),
  title                   text NOT NULL,
  location_name           text NOT NULL,
  location_maps_url       text NOT NULL,
  starts_at               timestamptz NOT NULL,
  duration_hours          int  NOT NULL CHECK (duration_hours BETWEEN 1 AND 12),
  capacity                int  NOT NULL CHECK (capacity >= 1),
  match_type              match_type NOT NULL,
  racket_provided         boolean NOT NULL,
  shuttlecock_provided    boolean NOT NULL,
  equipment_notes         text,
  court_cost_per_hour_idr bigint NOT NULL DEFAULT 0 CHECK (court_cost_per_hour_idr >= 0),
  price_idr               bigint NOT NULL CHECK (price_idr >= 0),
  cancelled_at            timestamptz,
  rewards_processed_at    timestamptz,          -- set by the worker after the match ends
  created_at              timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX matches_starts_at_idx ON matches(starts_at);
CREATE INDEX matches_host_idx      ON matches(host_id);

CREATE TABLE join_requests (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id        uuid NOT NULL REFERENCES matches(id),
  user_id         uuid REFERENCES users(id),    -- null while guest
  guest_sid       uuid,                         -- from the sc_guest cookie (DEC-008)
  guest_nickname  text,
  note            text,
  status          request_status NOT NULL DEFAULT 'pending',
  payment_method  payment_method,               -- set when confirmed
  paid_idr        bigint NOT NULL DEFAULT 0,    -- wallet amount debited; basis for refund
  hold_expires_at timestamptz,                  -- set while awaiting_payment
  games_played    int CHECK (games_played >= 0),
  decided_by      uuid REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (user_id IS NOT NULL OR guest_sid IS NOT NULL)
);
CREATE INDEX jr_match_status_idx ON join_requests(match_id, status);
CREATE INDEX jr_user_idx         ON join_requests(user_id);
CREATE INDEX jr_guest_idx        ON join_requests(guest_sid) WHERE user_id IS NULL;
CREATE INDEX jr_hold_idx         ON join_requests(hold_expires_at) WHERE status = 'awaiting_payment';
CREATE UNIQUE INDEX jr_open_per_user ON join_requests(match_id, user_id)
  WHERE status IN ('pending','awaiting_payment','confirmed');
CREATE UNIQUE INDEX jr_open_per_guest ON join_requests(match_id, guest_sid)
  WHERE user_id IS NULL AND status IN ('pending','awaiting_payment','confirmed');

-- One row per Midtrans transaction. order_id sent to Midtrans is 'SC-' || id.
CREATE TABLE payments (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users(id),
  purpose         payment_purpose NOT NULL,
  join_request_id uuid REFERENCES join_requests(id),
  amount_idr      bigint NOT NULL CHECK (amount_idr > 0),
  status          payment_status NOT NULL DEFAULT 'pending',
  snap_token      text,
  redirect_url    text,
  expires_at      timestamptz NOT NULL,
  last_notification jsonb,                      -- last Midtrans payload, for audit
  created_at      timestamptz NOT NULL DEFAULT now(),
  settled_at      timestamptz,
  CHECK ((purpose = 'match') = (join_request_id IS NOT NULL))
);
CREATE INDEX payments_user_idx ON payments(user_id, created_at);
CREATE INDEX payments_jr_idx   ON payments(join_request_id);

CREATE TABLE wallet_txns (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES wallets(user_id),
  amount_idr      bigint NOT NULL CHECK (amount_idr <> 0),   -- + credit, − debit
  txn_type        txn_type NOT NULL,
  payment_id      uuid REFERENCES payments(id),              -- for gateway top-ups
  join_request_id uuid REFERENCES join_requests(id),         -- for match_payment / refund
  note            text,                                      -- required for manual_credit, adjustment
  created_by      uuid REFERENCES users(id),                 -- acting admin, if any
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX wallet_txns_user_idx ON wallet_txns(user_id, created_at);
CREATE INDEX wallet_txns_type_idx ON wallet_txns(txn_type, created_at);
CREATE UNIQUE INDEX wallet_txns_payment_key ON wallet_txns(payment_id) WHERE payment_id IS NOT NULL;

CREATE TABLE memberships (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users(id),
  month         date NOT NULL CHECK (extract(day FROM month) = 1),  -- first day, Asia/Jakarta
  price_idr     bigint NOT NULL,
  wallet_txn_id uuid NOT NULL REFERENCES wallet_txns(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, month)
);

CREATE TABLE rewards (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             uuid NOT NULL REFERENCES users(id),
  earned_match_id     uuid NOT NULL REFERENCES matches(id),   -- the fifth match
  counted_until       timestamptz NOT NULL,   -- end of the fifth match; earlier matches no longer count
  expires_at          timestamptz NOT NULL,   -- counted_until + 1 month
  redeemed_request_id uuid UNIQUE REFERENCES join_requests(id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, earned_match_id)
);
CREATE INDEX rewards_user_idx ON rewards(user_id);

CREATE TABLE match_media (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id    uuid NOT NULL REFERENCES matches(id),
  uploaded_by uuid NOT NULL REFERENCES users(id),
  kind        media_kind NOT NULL,
  path        text NOT NULL,                  -- relative to the media volume
  size_bytes  bigint NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX match_media_match_idx ON match_media(match_id);

CREATE TABLE expenses (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category    expense_category NOT NULL,
  amount_idr  bigint NOT NULL CHECK (amount_idr > 0),
  spent_on    date NOT NULL,
  note        text,
  created_by  uuid NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX expenses_spent_on_idx ON expenses(spent_on);

-- In-app notifications and the email outbox in one table.
CREATE TABLE notifications (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL REFERENCES users(id),
  kind           text NOT NULL,
  payload        jsonb NOT NULL DEFAULT '{}',
  read_at        timestamptz,
  email_sent_at  timestamptz,
  email_attempts int NOT NULL DEFAULT 0,
  email_next_at  timestamptz DEFAULT now(),   -- null = do not email
  wa_sent_at     timestamptz,                 -- WhatsApp copy tried (migration 0002); null = not yet
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notifications_user_idx   ON notifications(user_id, created_at DESC);
CREATE INDEX notifications_outbox_idx ON notifications(email_next_at)
  WHERE email_sent_at IS NULL AND email_next_at IS NOT NULL;

-- Exactly one row.
CREATE TABLE settings (
  id                   boolean PRIMARY KEY DEFAULT true CHECK (id),
  reward_enabled       boolean NOT NULL DEFAULT true,
  membership_price_idr bigint CHECK (membership_price_idr > 0),   -- null = membership not sold
  min_topup_idr        bigint NOT NULL DEFAULT 10000 CHECK (min_topup_idr > 0)
);
INSERT INTO settings DEFAULT VALUES;
```

### Court rotation (migration `0003_rotation.sql`, FR-19)

```sql
CREATE TYPE rotation_state       AS ENUM ('waiting','resting','left');
CREATE TYPE rotation_game_status AS ENUM ('next','playing','done');

ALTER TABLE matches ADD COLUMN rotation_singles boolean NOT NULL DEFAULT false;

-- One row per court; created as courts 1 and 2 the first time the board is opened.
CREATE TABLE rotation_courts (
  match_id    uuid NOT NULL REFERENCES matches(id),
  court       int  NOT NULL CHECK (court BETWEEN 1 AND 20),
  gender_mode text NOT NULL DEFAULT 'any' CHECK (gender_mode IN ('any','mixed','men','women')),
  level_mode  text NOT NULL DEFAULT 'off' CHECK (level_mode IN ('off','balanced','mixed')),
  PRIMARY KEY (match_id, court)
);

-- A confirmed player who has arrived. No row = not arrived yet.
CREATE TABLE rotation_players (
  join_request_id uuid PRIMARY KEY REFERENCES join_requests(id),
  match_id        uuid NOT NULL REFERENCES matches(id),
  state           rotation_state NOT NULL DEFAULT 'waiting',
  gender          char(1) CHECK (gender IN ('M','F')),
  level           smallint CHECK (level BETWEEN 1 AND 3),   -- null counts as 1 (beginner)
  arrived_at      timestamptz NOT NULL DEFAULT now(),
  wait_since      timestamptz NOT NULL DEFAULT now(),
  play_floor      int NOT NULL DEFAULT 0                    -- fewest games of the others when (re)joining the queue
);

CREATE TABLE rotation_games (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id   uuid NOT NULL REFERENCES matches(id),
  court      int  NOT NULL,
  status     rotation_game_status NOT NULL DEFAULT 'next',
  team_a     uuid[] NOT NULL,     -- join_request ids
  team_b     uuid[] NOT NULL,
  score_a    int CHECK (score_a >= 0),
  score_b    int CHECK (score_b >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  ended_at   timestamptz
);
CREATE UNIQUE INDEX rotation_games_one_next    ON rotation_games(match_id, court) WHERE status = 'next';
CREATE UNIQUE INDEX rotation_games_one_playing ON rotation_games(match_id, court) WHERE status = 'playing';
```

Games played and minutes played are counted from `done` games, never stored on the player. The live score of a running game is kept in `score_a` and `score_b`; the leaderboard is computed from finished games and has no table. Gender and level are per match, set by the host on the board; they are not part of the user profile.

### Seat paid outside the app (migration `0006_cash_payment.sql`, DEC-026)

`payment_method` gains `cash`: an admin confirmed the seat as paid outside the app. `join_requests` gains `paid_at` (`timestamptz`), set when an admin marks the seat paid; the finance summary adds these seats to cash in and match fees by `paid_at`.

### Scoring format (migration `0005_scoring_format.sql`, FR-23)

`matches` gains `rotation_best_of` (1, 3 or 5), `rotation_points` (1 to 99) and `rotation_cap` (points to 99; equal to points = no deuce); defaults 1, 21, 30. `rotation_games` gains `best_of`, `points` and `cap` (copied from the match when the game starts) and `sets` (`jsonb`, finished sets as `[[a, b], …]`). While a game runs, `score_a` and `score_b` hold the set in play; a finished game keeps its whole result in `sets` with both scores null. Games finished before this migration keep their single score in `score_a` and `score_b`, and are read as a one-set result.

### Manual payment (migration `0004_manual_payment.sql`, FR-22)

`settings` gains `pay_qris_path` (file in the media volume), `pay_holder`, `pay_ewallet_number`, `pay_ewallet_names` and `pay_banks` (`jsonb`, `[{bank, number}]`). New table `payment_claims(id, user_id, join_request_id, amount_idr, method, note, status pending|confirmed|rejected, decided_by, wallet_txn_id, created_at, decided_at)`; a confirmed claim points at the `manual_credit` ledger row it created.

### Batch of 2026-11-30 (migrations `0007` to `0010`)

- `0007_claim_proof.sql`: `payment_claims.proof_path` (file in the media volume). Required for new claims (DEC-030).
- `0008_over_capacity.sql`: `join_requests.over_capacity boolean NOT NULL DEFAULT false`, set when the request was made on a full match (DEC-029).
- `0009_close_guest_requests.sql`: data only. Cancels guest requests still `pending` or `awaiting_payment`; confirmed guest seats are kept (DEC-027).
- `0010_whatsapp_groups.sql`: `matches.wa_group_id` (WhatsApp group of the match), `join_requests.wa_added_at` and `wa_add_attempts` (DEC-031).

## 4. Key queries

**Seats taken** (calendar and approval). Since DEC-028 only confirmed seats count; confirmations of one match take `pg_advisory_xact_lock(hashtext(match_id::text))` first:
```sql
SELECT count(*) FROM join_requests
WHERE match_id = $1 AND status = 'confirmed';
```

**Attended matches of a user** (history, reward; DEC-012):
```sql
SELECT m.* FROM join_requests jr JOIN matches m ON m.id = jr.match_id
WHERE jr.user_id = $1 AND jr.status = 'confirmed'
  AND m.cancelled_at IS NULL
  AND m.starts_at + make_interval(hours => m.duration_hours) <= now();
```

**Reward check** for a user after match M ends at `E` (AC-F8-01): count attended matches whose end lies in `(greatest(E − interval '2 months', last reward's counted_until), E]`. If the count is ≥ 5, insert a reward with `counted_until = E`, `expires_at = E + interval '1 month'`.

**Hold expiry** (worker, every 30 s):
```sql
UPDATE join_requests SET status = 'expired', updated_at = now()
WHERE status = 'awaiting_payment' AND hold_expires_at <= now()
RETURNING id, user_id, match_id;
```

**Finance summary** for a range (AC-F10-01):

| Figure | Source |
|:---|:---|
| Cash in | `wallet_txns` sum where `txn_type IN ('topup','manual_credit')` |
| Fee income | `−sum` of `match_payment` plus `refund` |
| Membership income | `−sum` of `membership` |
| Donations | `−sum` of `donation` |
| Court costs | `sum(court_cost_per_hour_idr * duration_hours)` of non-cancelled matches that started in range |
| Other expenses | `expenses` sum by category |
| Member balances | `sum(wallets.balance_idr)` (current, not ranged) |

## 5. Retention and backup

Nothing is purged. The admin 3-month history (FR-12) is a query filter. Backups: see ARCHITECTURE.md §6. Media files are not in the database and are backed up separately.
