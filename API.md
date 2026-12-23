# API.md: ShuttleCircle

Base path `/api/v1`. JSON over HTTPS, same origin as the web app (Caddy routes `/api/*` to the backend). Timestamps are UTC ISO 8601. Money is integer rupiah. State names follow FEATURES.md §2.

## 1. Authentication & Authorization

| Property | Value |
|:---|:---|
| Access token | JWT, HS256, 15 min; claims `sub` (user id), `role`, `exp`. Sent as `Authorization: Bearer <token>`. Held in browser memory only |
| Refresh token | Opaque random 32 bytes, 7 days, rotated on every use, stored hashed. Cookie `sc_refresh`: `HttpOnly; Secure; SameSite=Lax; Path=/api/v1/auth` |
| Guest session | Cookie `sc_guest`: HMAC-signed `{sid, nickname}`, `HttpOnly; Secure; SameSite=Lax; Max-Age=30d` (DEC-008) |
| Passwords | Argon2id, minimum 8 characters |
| Google sign-in | OAuth2 authorization code with PKCE; `state` kept in a short-lived signed cookie and checked on callback |

**Identity of a request:** a valid bearer token makes the caller a member (of its role). Otherwise a valid `sc_guest` cookie makes the caller a guest. Otherwise the caller is anonymous.

**CSRF:** state-changing endpoints need the bearer header, which a cross-site page cannot set. The cookie-only endpoints (`/auth/refresh`, `/auth/logout`, `/auth/guest`) are `POST` and protected by `SameSite=Lax`.

**Roles** (FR-07) are checked per route. "Approver" below means the match host, an admin or a superadmin. "Admin" includes superadmin.

**Rate limits** (per IP): auth endpoints 10/min; join-request creation 10/min; payment creation 10/min. Exceeding returns `429`.

## 2. Response format

Success: `{ "data": <object|array>, "meta": { ... } }`.
Error: `{ "error": { "code": "STRING_CODE", "message": "...", "fields": { "name": "reason" } } }`.
Lists that can grow (ledger, notifications, users, history, request queue) use cursor pagination: `?cursor=&limit=` (default 50, max 100) and `meta: { "next_cursor": string|null }`. The calendar is not paginated.

| Status | Use |
|:---|:---|
| 400 | Malformed request |
| 401 | No or invalid session |
| 403 | Role or ownership forbids it |
| 404 | Not found |
| 409 | State conflict (already processed, match full, duplicate, match started) |
| 422 | Validation failed (`fields` filled) |
| 429 | Rate limited |
| 502 | Payment gateway unavailable |

## 3. Endpoints

### 3.1 Auth & profile

| Method & path | Who | Purpose |
|:---|:---|:---|
| `POST /auth/register` | Anyone | Body `{email, password, full_name, whatsapp_number?}`. Creates user + wallet, sets `sc_refresh`, returns access token. Links requests of a legacy guest cookie (AC-F1-05). `409 EMAIL_TAKEN`. `422` when the email has whitespace, no `@`, more than one `@` or a domain without a dot |
| `POST /auth/login` | Anyone | Body `{email, password}`. Same response and guest linking as register. `401` on bad credentials or suspended |
| `GET /auth/google/start` | Anyone | Redirects to Google |
| `GET /auth/google/callback` | Google | Validates `state`, creates or finds the user, sets `sc_refresh`, links guest requests, redirects to `/` |
| `POST /auth/refresh` | Cookie | Rotates `sc_refresh`, returns `{access_token, expires_in}`. Reuse of a rotated token revokes all tokens of the user |
| `POST /auth/logout` | Cookie | Revokes the refresh token, clears the cookie |
| `POST /auth/password/forgot` | Anyone | Body `{email}`. Always `204` |
| `POST /auth/password/reset` | Anyone | Body `{token, password}`. Revokes all refresh tokens |
| `POST /auth/email/verify` | Anyone | Body `{token}` |
| `GET /me` | Guest, Member | Session info (below) |
| `PATCH /me` | Member | `{full_name?, whatsapp_number?}` |

`GET /me` for a member:
```json
{ "data": {
  "kind": "member", "id": "…", "email": "a@b.id", "full_name": "Budi", "role": "member",
  "wallet_balance_idr": 150000,
  "membership_months": ["2026-11-01"],
  "rewards": [ { "id": "…", "expires_at": "2026-12-10T14:00:00Z" } ],
  "unread_notifications": 2
} }
```
For a legacy guest cookie (DEC-027: none are issued any more): `{ "data": { "kind": "guest", "nickname": "Budi" } }`. Signed out: `401`; the web app then shows the calendar as a visitor.

### 3.2 Matches

| Method & path | Who | Purpose |
|:---|:---|:---|
| `GET /matches?from=&to=` | Anyone, signed in or not | Calendar. Range clamped silently to `[today−1 month, today+3 months]` (AC-F2-01) |
| `GET /matches/{id}` | Anyone, signed in or not | Detail. Members also get the confirmed roster (names). Approvers also get all requests |
| `POST /matches` | Host, Admin | Create |
| `PATCH /matches/{id}` | Host (own), Admin | Edit (AC-F3-04, AC-F3-05). `409` if capacity < seats taken |
| `POST /matches/{id}/cancel` | Superadmin | Cancel, refund, notify (DEC-016) |
| `PUT /matches/{id}/games` | Approver | Body `[{join_request_id, games_played}]`, after the match starts |

Match object:
```json
{
  "id": "a3d1…", "title": "Selasa Malam",
  "starts_at": "2026-12-01T12:00:00Z", "duration_hours": 2,
  "location_name": "GOR Cendrawasih", "location_maps_url": "https://maps.app.goo.gl/…",
  "capacity": 16, "seats_taken": 11,
  "match_type": "intermediate",
  "racket_provided": false, "shuttlecock_provided": true, "equipment_notes": null,
  "price_idr": 50000,
  "status": "scheduled",
  "host": { "id": "…", "full_name": "Sari" },
  "my_request": { "id": "…", "status": "pending" }
}
```
`status` is computed (AC-F2-03). `my_request` is the caller's open request, if any. `seats_taken` counts confirmed seats only (DEC-028). `court_cost_per_hour_idr` is in the object only for admins and the match's own host; for everyone else the key is absent, not null (DEC-027 batch, 2026-11-30).

`POST /matches` body: the writable fields above plus `court_cost_per_hour_idr` and optional `host_id`. If `host_id` is omitted the caller is host (FR-06). A caller with role host may only pass their own id (`403` otherwise). Validation per AC-F3-01 → `422`.

### 3.3 Join requests

| Method & path | Who | Purpose |
|:---|:---|:---|
| `POST /matches/{id}/join-requests` | Member | Body `{note?}`. Identity comes from the session, never the body. `401` when signed out (DEC-027). `409` duplicate or match not `scheduled`. On a full match the request gets `over_capacity: true` and every admin is notified (FR-24) |
| `GET /me/join-requests` | Guest, Member | Caller's requests, newest first |
| `GET /join-requests?status=pending` | Approver | Queue across the matches the caller may approve |
| `POST /join-requests/{id}/approve` | Approver | See below |
| `POST /join-requests/{id}/reject` | Approver | `pending` → `rejected`. `409` otherwise |
| `POST /join-requests/{id}/mark-paid` | Admin | `awaiting_payment` or `expired` → `confirmed`, `payment_method: "cash"`, paid outside the app; no wallet movement. A full match gets one more seat (DEC-028). Expired needs an open match (`409 MATCH_NOT_OPEN`); `409 ALREADY_PROCESSED` otherwise (AC-F5-M6) |
| `POST /join-requests/{id}/cancel` | Owner | Withdraw `pending` or `awaiting_payment` |
| `POST /join-requests/{id}/pay` | Owner (member) | See below |

Join request object:
```json
{
  "id": "9f1c…", "match_id": "a3d1…",
  "player": { "kind": "guest", "name": "Budi" },
  "status": "awaiting_payment",
  "payment_method": null,
  "hold_expires_at": "2026-12-01T10:30:00Z",
  "conversion_required": true,
  "games_played": null,
  "over_capacity": false,
  "created_at": "2026-12-01T09:12:00Z"
}
```
`conversion_required` is true when the request is `awaiting_payment` and not yet linked to a member (DEC-004).

**Approve.** Allowed from `pending` or `expired`. In one transaction: lock the match, check it is still `scheduled`, then run settlement. When the confirmed seats already fill the match, only an admin may approve (`403 ADMIN_ONLY`); the extra seat is added when the player's seat is confirmed (DEC-028, DEC-029). An approved but unpaid request holds no seat.
- Covered (membership, reward or wallet) → `200`, `status: "confirmed"`, `payment_method` set.
- Not covered, or the requester is a guest → `200`, `status: "awaiting_payment"`, `hold_expires_at = now + 30 min` (DEC-002, DEC-009).
- `409 ALREADY_PROCESSED`, `409 MATCH_NOT_OPEN`, `403 ADMIN_ONLY`.

Approval never calls Midtrans, so a gateway outage cannot block it.

**Pay.** Only for the owner's `awaiting_payment` request with time left on the hold.
1. Run settlement (the wallet may have been credited since approval). If it succeeds → `200`, `status: "confirmed"`.
2. Otherwise reuse a still-valid pending payment for this request, or create a Midtrans Snap transaction for `price_idr` with expiry equal to the remaining hold time, and return:
```json
{ "data": {
  "status": "awaiting_payment",
  "payment": { "id": "…", "amount_idr": 50000, "snap_token": "66e4fa55-…",
               "redirect_url": "https://app.midtrans.com/snap/v4/redirection/…",
               "expires_at": "2026-12-01T10:30:00Z" }
} }
```
Errors: `403 CONVERSION_REQUIRED` for a guest, `409 HOLD_EXPIRED`, `502 GATEWAY_UNAVAILABLE`.

The browser opens Snap with `snap_token`, then polls `GET /me/join-requests` every 5 s until the status changes. The webhook, not the browser callback, decides the outcome.

### 3.4 Wallet, membership, donation

| Method & path | Who | Purpose |
|:---|:---|:---|
| `GET /wallets/me` | Member | Balance |
| `GET /wallets/me/transactions` | Member | Own ledger, paginated |
| `POST /wallets/me/topups` | Member | Body `{amount_idr}` ≥ minimum. Creates a `payments` row and Snap transaction (24 h expiry); returns `payment` as in §3.3. No ledger entry until the webhook settles (AC-F6-02) |
| `GET /wallets/{user_id}` , `GET /wallets/{user_id}/transactions` | Admin | Any member's wallet |
| `POST /wallets/{user_id}/credits` | Admin | Body `{amount_idr > 0, note}` (DEC-005). Returns the ledger entry and new balance, then runs settlement for that member's held requests |
| `POST /wallets/{user_id}/adjustments` | Superadmin | Body `{amount_idr ≠ 0, note}`. `409` if it would make the balance negative |
| `POST /memberships` | Member | Body `{month: "2026-12-01"}` (current or next month). Debits wallet. `409` already owned, `409 INSUFFICIENT_BALANCE`, `409 NOT_FOR_SALE` if price unset |
| `POST /donations` | Member | Body `{amount_idr > 0}`. Debits wallet |

Ledger entry:
```json
{ "id": "…", "amount_idr": -50000, "txn_type": "match_payment",
  "join_request_id": "9f1c…", "note": null, "created_by": null,
  "created_at": "2026-12-01T10:02:11Z" }
```

### 3.5 Midtrans webhook

`POST /webhooks/midtrans` — public, no session.

1. Verify `signature_key == SHA512(order_id + status_code + gross_amount + SERVER_KEY)`. Mismatch → `403`.
2. Find the payment by `order_id` (`SC-<payment id>`). Unknown → `404`.
3. Lock the payment row. Store the payload. If already `settled` → `200` (idempotent).
4. If `transaction_status` is `settlement` (or `capture` with `fraud_status = accept`) and `gross_amount` equals `amount_idr`: mark `settled`, credit the wallet (`topup` entry linked to the payment), then, for a `match` payment, run settlement on its join request. If the request is no longer `awaiting_payment` or the seat is gone, the money stays in the wallet and a "late payment" notification is written.
5. If `expire`, `cancel` or `deny`: mark `expired` or `failed`. The join request is governed by its own hold timer.
6. Respond `200`.

All of step 4 is one database transaction.

### 3.6 History & media

| Method & path | Who | Purpose |
|:---|:---|:---|
| `GET /history` | Member | Matches the caller attended, newest first, paginated |
| `GET /history?scope=all` | Admin | All completed matches of the last 3 months |
| `GET /matches/{id}/media` | Attendees, host, Admin | List |
| `POST /matches/{id}/media` | Match host, Admin | `multipart/form-data`, one file. Limits per AC-F7-05 → `422` |
| `GET /media/{id}/file` | Same as list | Streams the file |
| `DELETE /media/{id}` | Match host, Admin | Removes row and file |

Media are fetched with the bearer header and shown through object URLs, so files are never public.

### 3.7 Admin

| Method & path | Who | Purpose |
|:---|:---|:---|
| `GET /users?q=` | Admin | Search by name or email. Each row: `id, email, full_name, role, status, wallet_balance_idr, created_at, whatsapp_number, email_verified, google, matches_confirmed` |
| `PATCH /users/{id}` | Superadmin | `{role?, status?}`. Not on self |
| `GET /finance/summary?from=&to=` | Admin | Figures of AC-F10-01, plus `discrepancy_idr` (AC-F10-07), `from`, `to` |
| `GET /finance/details?kind=&from=&to=` | Admin | The rows behind one finance block, newest first: `[{at, who, what, amount_idr, note}]`. `kind`: `cash_in`, `registration`, `membership`, `donation`, `court`, `expenses`; the amounts add up to the block (DEC-032). `422` for another kind |
| `GET /finance/players` | Admin | `{weeks: [...], months: [...]}`, 12 each, oldest first: `{start, seats, players, new_members}` (AC-F10-08) |
| `GET /finance/report.xlsx?from=&to=` | Admin | Excel workbook of AC-F10-09, sent as an attachment |
| `GET /expenses?from=&to=` | Admin | List |
| `POST /expenses` | Superadmin | `{category, amount_idr, spent_on, note?}` |
| `DELETE /expenses/{id}` | Superadmin | Remove |
| `GET /settings` | Admin | Read |
| `PATCH /settings` | Admin: `reward_enabled`; Superadmin: all | Update |


Manual payment (FR-22):

| Method & path | Who | Purpose |
|:---|:---|:---|
| `GET /payment-info` | Member | `{qris, holder, ewallet_number, ewallet_names, banks: [{bank, number}]}` |
| `GET /payment-info/qris` | Member | The QRIS image (`404` when not set) |
| `POST /settings/qris` | Superadmin | Multipart `file`: JPEG, PNG or WebP, at most 3 MB; replaces the old image |
| `PATCH /settings` | Superadmin (payment fields) | Also takes `pay_holder`, `pay_ewallet_number`, `pay_ewallet_names` (`""` clears) and `pay_banks` |
| `POST /payment-claims` | Member | Multipart fields `amount_idr, method, join_request_id?, note?` and the required `file` (proof: JPEG, PNG or WebP, at most 5 MB) → `201 {id, status: "pending"}`. `422` without a proof image, `409 TOO_MANY_CLAIMS`, `409 CLAIM_PENDING` when a proof for that request is waiting, `409 ALREADY_PAID` when its seat is paid. Admins and superadmins are notified in the app, by email and by WhatsApp (DEC-030) |
| `GET /payment-claims/{id}/proof` | Owner, Admin | The proof image; `404` for anyone else |
| `POST /payment-claims/{id}/proof` | Owner | Multipart `file`: replaces the proof while the claim is pending; `409 ALREADY_PROCESSED` after a decision |
| `GET /payment-claims?status=` | Member (own), Admin (all) | Newest first, 100 max; admins default to `pending`, `status=all` for every claim. Each claim has `has_proof` |
| `POST /payment-claims/{id}/confirm` | Admin | Credits the wallet and settles held seats; no credit when the seat was already marked paid (AC-F5-M3) |
| `POST /payment-claims/{id}/reject` | Admin | Notifies the member |

The Midtrans endpoints (`/join-requests/{id}/pay`, `/wallets/me/topups`, `/webhooks/midtrans`) remain in the API but the web app no longer calls them (DEC-024).
### 3.8 Notifications & health

| Method & path | Who | Purpose |
|:---|:---|:---|
| `GET /notifications` | Member | Newest first, paginated |
| `POST /notifications/read` | Member | Body `{ids: []}` or `{all: true}` |
| `POST /invitations` | Host+ | Body `{match_id?, contacts: []}`, 1 to 20 contacts. A contact with `@` is emailed, any other is sent by WhatsApp. With `match_id` (caller must manage the match) the message links to the match; without it (Admin+) it links to registration. Nothing is stored. Returns `[{contact, sent, error}]`. Rate limited |
| `GET /whatsapp` | Superadmin | Link state of the WhatsApp gateway: `{enabled, status, number, name, qr}`. `qr` is a PNG data URL while `status` is `SCAN_QR_CODE`; `WORKING` means linked. Starts the session when needed |
| `POST /whatsapp/logout` | Superadmin | Unlinks the WhatsApp account. `204` |
| `GET /healthz` | Anyone | `200 {"status":"ok","features":{"gateway":bool,"google":bool,"email":bool}}` when the database answers; `features` tells the web app which optional integrations are configured |

### 3.9 Court rotation (FR-19, F11)

All paths are under `/matches/{id}/rotation`. `GET` is open to any signed-in member; every other call needs the match host, an admin or a superadmin, and returns `409 MATCH_NOT_OPEN` for a cancelled match. Every call returns the whole board (below), so the screen redraws from one response.

| Method & path | Purpose |
|:---|:---|
| `GET /matches/{id}/rotation` | The board |
| `PATCH /matches/{id}/rotation` | Body `{courts?: 1..20, singles?: bool, best_of?: 1\|3\|5, points?: 1..99, cap?: points..99}` (scoring format for games started from now on, AC-F11-15). `409 COURT_BUSY` when removing a court with an open turn, or changing format while any turn is open |
| `PATCH /matches/{id}/rotation/courts/{court}` | Body `{gender_mode?: any\|mixed\|men\|women, level_mode?: off\|balanced\|mixed}` |
| `POST /matches/{id}/rotation/players` | Body `{join_request_ids: [], state: waiting\|resting\|left\|absent}`. `waiting` = arrived or back from rest. `409 PLAYER_ON_COURT`, `409 PLAYER_HAS_GAMES` (for `absent`) |
| `PATCH /matches/{id}/rotation/players/{join_request_id}` | Body `{gender?: "M"\|"F"\|"", level?: 0..3}`; `""` and `0` clear. `409 PLAYER_NOT_ARRIVED` |
| `POST /matches/{id}/rotation/courts/{court}/next` | Sets the court's next turn, replacing any earlier one. No body: picked by the rules (`409 NOT_ENOUGH_PLAYERS`). Body `{team_a: [], team_b: []}`: chosen by hand from waiting players |
| `DELETE /matches/{id}/rotation/games/{game_id}` | Clears a next turn. `409 GAME_STARTED` |
| `POST /matches/{id}/rotation/games/{game_id}/start` | Next turn → running. `409 COURT_BUSY` while the court's game runs |
| `POST /matches/{id}/rotation/games/{game_id}/point` | Body `{team: "a"\|"b", delta: 1\|-1}`. Live score of a running game (AC-F11-13, AC-F11-16); a won set moves into `sets`. `409 GAME_NOT_PLAYING`, `409 GAME_DECIDED` |
| `POST /matches/{id}/rotation/games/{game_id}/finish` | Optional body `{sets: [[a, b], …]}` (the whole result) or `{score_a, score_b}` (the set in play); no body keeps the live score, and a set in progress is recorded as it stands. Running → done; updates `games_played` (AC-F11-09) |
| `PATCH /matches/{id}/rotation/games/{game_id}` | Body `{sets: [[a, b], …]}` (at most 5 sets, 0 to 99 points) or `{score_a, score_b}` for a finished game; empty clears the result. `409 GAME_NOT_DONE` |

Board:
```json
{
  "singles": false, "best_of": 1, "points": 21, "cap": 30,
  "courts": [{ "court": 1, "gender_mode": "any", "level_mode": "off" }],
  "players": [{
    "join_request_id": "…", "name": "Sari", "state": "waiting",
    "gender": "F", "level": 2, "arrived_at": "…", "wait_since": "…",
    "games": 1, "effective_games": 1, "minutes_played": 14,
    "queued": false, "queue_position": 3
  }],
  "games": [{
    "id": "…", "court": 1, "status": "playing",
    "team_a": ["…", "…"], "team_b": ["…", "…"],
    "score_a": 20, "score_b": 15, "started_at": "…", "ended_at": null,
    "winner": null, "game_point": ["a"]
  }],
  "leaderboard": [{
    "rank": 1, "join_request_id": "…", "name": "Sari", "games": 2, "wins": 2, "losses": 0,
    "points_for": 42, "points_against": 30, "point_diff": 12
  }]
}
```
`state` is `absent`, `waiting`, `playing`, `resting` or `left`. `queued` means the player is in a court's next turn. `queue_position` (1-based) is set for waiting players who are free to be picked. `winner` and `game_point` are computed (AC-F11-13); `leaderboard` follows AC-F11-14.
