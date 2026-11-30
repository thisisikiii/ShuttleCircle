# Product Decisions: ShuttleCircle

This document records the selected answers and supplied text. `Answered` means an option was selected; it does not settle every detail in its description. Option descriptions provide context and do not authorize invented fees, deadlines, or policies. Mark unspecified details as `TBD` in downstream specs.

`Proposed default` (DEC-006 onward) means the design review (2026-11-16) found a gap or contradiction and filled it with the simplest workable rule. The specs are written against these defaults so the build can start. The owner may overrule any of them; change the decision here first, then the specs.

## DEC-001 — How should guest participants be handled beyond the cookie-based nickname session?

**Status:** Answered. Superseded by DEC-027 (2026-11-30).

**User answer:** Prompt to convert to member: After a guest joins a match, prompt them to create an account so their history and payments persist.

## DEC-002 — When a member's join request is approved, what is the payment timing and confirmation model?

**Status:** Answered. Changed by DEC-028 (2026-11-30): the 30-minute window no longer holds a seat.

**User answer:** Auto deduct from wallet is the first logic, if no wallet or the balance isn't sufficient, it will have a pay before confirm QR, the seat is held for 30 minutes until the payments confirm, if not then the registration will be taken down or cancelled

## DEC-003 — When a 30-minute QR seat hold expires unpaid, what should happen to the freed seat?

**Status:** Answered. Changed by DEC-028 (2026-11-30): the 30-minute window no longer holds a seat.

**User answer:** Auto-cancel, no auto-promotion: Request is cancelled and member notified; host manually approves the next request.

## DEC-004 — How do guests (cookie-only nickname) pay for a match after the host approves them?

**Status:** Answered. Superseded by DEC-027 (2026-11-30).

**User answer:** Guests must convert to member to pay: Guest can only complete payment by creating an account first.

## DEC-005 — How do members fund their personal wallet for top-ups and monthly membership?

**Status:** Answered

**User answer:** Gateway plus manual admin credit: Gateway top-ups plus admins can manually credit cash payments received offline.

---

## DEC-006 — Backend shape

**Status:** Proposed default

**Default:** One Rust (Axum) service with an in-process background worker, not microservices.

**Why:** Approval, wallet debit and seat confirmation must commit in one database transaction. Splitting them across services turns that into a distributed transaction, and several containers use more memory than one, which defeats the stated goal of low VPS usage.

## DEC-007 — Frontend runtime

**Status:** Proposed default

**Default:** Next.js (App Router) as stated in the PRD, built as a standalone Node container, with all authenticated data fetched in the browser.

**Smaller option:** A Vite + React static build served by Caddy. It removes the Node container (about 150 MB RAM) and loses nothing this app needs, because SEO is not a goal and the access token lives in browser memory, so server rendering cannot fetch user data anyway.

## DEC-008 — Guest cookie lifetime and linkage

**Status:** Proposed default. Superseded by DEC-027 (2026-11-30).

**Default:** The guest cookie is persistent for 30 days (not browser-session bound). Each guest join request stores the cookie's `sid`, and conversion links requests by that `sid`.

**Why:** Approval may take hours (KPI p95 is 12 hours). A browser-session cookie is gone by then, so the approved guest could never be matched to the request. The server also cannot detect a cleared cookie, so the old "cron marks orphaned requests" rule was impossible; requests now simply close when the match starts.

## DEC-009 — When the 30-minute hold starts

**Status:** Proposed default

**Default:** The hold starts at approval, for members and guests alike (literal reading of DEC-002). A guest must convert and pay inside the same 30 minutes. A host may approve an `expired` request again, which starts a new hold; this stays manual, so DEC-003 holds.

**Risk to confirm:** If the host approves while the player is offline or asleep, the hold expires unseen. The alternative is to start the 30 minutes when the player opens the payment page, with a longer outer deadline. Not chosen because it changes DEC-002.

## DEC-010 — Midtrans integration model

**Status:** Proposed default

**Default:** Midtrans Snap for both seat payment and top-up, with the Snap expiry set to the remaining hold time. The payer (not the approver) creates the payment. Every gateway payment is first credited to the payer's wallet and the seat fee is then debited in the same transaction.

**Why:** The original approve endpoint returned the QR to the host, who is not the payer, and failed the approval when Midtrans was down. Routing all money through the wallet ledger gives one webhook path and one ledger, and a payment that arrives after the hold expired or the seat was taken simply stays as wallet balance, so no gateway refund is needed.

**TBD:** Who bears the gateway fee (default: the community absorbs it; the player pays the listed price). Minimum top-up (default Rp 10.000).

## DEC-011 — Notification channels in the first release

**Status:** Decided by the owner on 2026-11-17 (WhatsApp added)

**Decision:** In-app, email, and WhatsApp through a linked account. Email goes through any SMTP relay (Brevo on the test box, port 2525). WhatsApp goes through a WAHA gateway container (engine NOWEB, which is Baileys): the superadmin links the club number once by QR code in Admin > WhatsApp, like WhatsApp Web. Members who gave a WhatsApp number get a WhatsApp copy of each notification. Hosts and admins can send invitations by email or WhatsApp.

**Why:** The owner asked for WhatsApp from the superadmin number without the Meta Business process. The official WhatsApp Business API needs Meta business verification, pre-approved templates and per-message fees.

**Risk accepted:** The gateway is unofficial and breaks WhatsApp's terms. WhatsApp can ban the linked number, mostly when it messages people who have not saved it. The build limits the pace (5 notification messages per 30 seconds, 1 second between invitations, 20 contacts per invitation call) but cannot remove the risk. A spare number is safer than a personal one. Guests have no contact channel and see their status on the site only.

## DEC-012 — Meaning of "attended" and "games per player"

**Status:** Proposed default

**Default:** A player attended a match when their request is `confirmed` and the match has ended without being cancelled. The host, or an admin, enters `games_played` per player after the match. Media upload is allowed to the match host and to admins and superadmins.

**Why:** No attendance or game data existed in the model, yet history, media rights and the reward all depended on it. No-show tracking is not added.

## DEC-013 — Monthly membership

**Status:** Proposed default

**Default:** Membership covers one calendar month (Asia/Jakarta), is bought from the wallet at a price held in settings, and makes the seat fee zero. The member still requests to join and still needs approval, so capacity stays under host control.

**TBD:** Membership price (blocks only the purchase feature).

## DEC-014 — Shuttlecock deposit

**Status:** Proposed default

**Default:** A voluntary donation debited from the wallet into community funds. It is not a second per-member balance.

## DEC-015 — Reward rules left open by FR-16

**Status:** Proposed default

**Default:** Each attended match counts toward one reward only. The reward is applied automatically to the next approval before the wallet is charged, and must be used (approval time) within one month of the fifth match. Matches joined with a free seat count toward the next reward.

## DEC-016 — Match cancellation

**Status:** Proposed default

**Default:** Cancelling a match credits every confirmed player's wallet with the fee they paid and restores a used reward or leaves membership untouched. Gateway refunds stay out of scope. A player who withdraws from a confirmed seat gets no automatic refund; an admin may credit manually.

## DEC-017 — Media storage

**Status:** Proposed default

**Default:** Files on a Docker volume on the VPS, served through the API. Photos up to 10 MB (JPEG, PNG, WebP); videos up to 100 MB (MP4), no transcoding.

**Smaller option:** Photos only, videos as pasted links (YouTube or Drive). Saves disk and bandwidth.

## DEC-018 — Build and deploy

**Status:** Proposed default

**Default:** Container images are built off the VPS (laptop or CI) and pushed to a registry; the VPS only pulls and runs them with Docker Compose.

**Why:** A Rust release build and a Next.js build each need about 2 GB of RAM and can exhaust a small VPS.

## DEC-019 — Locale

**Status:** Proposed default

**Default:** Currency IDR (whole rupiah, no decimals), timezone Asia/Jakarta for display and for month boundaries, interface text in Bahasa Indonesia.

## DEC-020 — Bootstrap and host participation

**Status:** Proposed default

**Default:** The first superadmin is created by a command run on the server, never by self-registration. A host who plays requests to join like anyone else (and may approve their own request), so they count toward capacity and pay the fee.

## DEC-021 — Court rotation rules

**Status:** Requested by the owner on 2026-11-19 (FR-19)

**Default:** Turn order is fewest games, then longest wait, then earliest arrival. Late arrivals and returning players start at the current minimum game count. Teams are queue positions 1 + 4 against 2 + 3. Gender and level are optional per court; level never lets a player with more games go ahead. The board is kept on the server per match, its players are the confirmed roster, and finished games feed `games_played`. These rules were taken from the owner's reference tool (a free court-queue web app), observed by testing it, not by copying its code.

**Scoring (added 2026-11-20):** one game per court turn, BWF rally scoring to 21 (win by 2, 30 caps). Live score is kept on the server so every phone shows the same number; the leaderboard is per match and computed, never stored.

**Not included:** a shared group queue for any free court, court names, pasting player lists, and gender or level in the user profile (they are set per match on the board).

**Why:** It puts the "who plays next" step of a social session into the app the club already uses, with the same fairness rules the owner already trusts, and with no new screens outside the match page.

## DEC-022 — Sandbox before production

**Status:** Requested by the owner on 2026-11-20 (FR-21)

**Default:** A second, smaller stack on the same box (`~/shuttlecircle-dev`, Compose project `scdev`, port 8091) behind https://dev.shuttlecircle.personifinn.site, through the same Cloudflare Worker as production. It uses `deploy/sandbox/compose.sandbox.yaml`: memory caps, manual payment like production (the fake Midtrans checkout was removed on 2026-11-22, DEC-024), no email, no WhatsApp, its own database and secrets, and its own image names so a sandbox build never replaces production images. Releases go to the sandbox first and to production only after the owner has tested them by hand. See `deploy/sandbox/README.md`.

**Why:** The owner tests every feature manually before members see it, without real money, emails or WhatsApp messages.

## DEC-023 — Finance dashboard and reports

**Status:** Requested by the owner on 2026-11-20 (FR-20)

**Default:** On the Wallet page, for admins only. Charts are inline SVG (no chart library). Excel is built by the API with `rust_xlsxwriter`; PDF is the browser's print of the dashboard (Save as PDF), so no PDF library is added.

**Smaller option not taken:** CSV instead of .xlsx.

## DEC-024 — Manual payment instead of Midtrans

**Status:** Requested by the owner on 2026-11-22 (FR-22)

**Default:** The app shows the club's static QRIS, e-wallet number and bank accounts; the member claims the payment and an admin confirms it after checking the statement, through the existing manual-credit path. The account details are data in each site's database, entered by a superadmin or seeded from an ignored local file, so the public repository holds only empty, fillable fields. The Midtrans code stays in the API, unused by the web app, so it can be switched back on later.

**Why:** No payment-gateway account or fees; the club already receives QRIS, e-wallet and bank transfers.

**Not included:** automatic matching of bank statements, proof-of-payment upload.

## DEC-025 — Scoring format and full-screen counter

**Status:** Requested by the owner on 2026-11-22 (FR-23)

**Default:** The format (sets per game, points per set, maximum points) is set per match on the rotation board, because one session usually plays one format; each game copies it when it starts. Team A is blue and team B is red everywhere. The full-screen counter is a screen of the existing board, not a new page, and uses the same point endpoint, so every phone shows the same score. Points are saved on the server one tap at a time (no offline counting); the board polls every 3 seconds while a game runs.

**Not included:** switching ends between sets, service court and server indicator, a format per court or per game, offline scoring.

## DEC-026 — Admin marks a seat paid without a claim

**Status:** Requested by the owner on 2026-11-26

**Default:** Players sometimes pay cash or transfer without tapping **Saya sudah bayar**, and guests have no wallet, so the claim and manual-credit paths cannot settle them. An admin (not a host, because money is involved) confirms the request directly with **Tandai lunas** on the match page, after a confirmation dialog. The seat is recorded as `cash` at the match price with no ledger entry, so wallet balances and the ledger check stay untouched; the finance dashboard adds these seats to cash in and match fees. An expired hold can be marked only while the match is open and has room.

**Not included:** a different amount than the match price, undoing a mark, marking from the Approvals page. If a match with such a seat is cancelled, a member is refunded to the wallet as for any paid seat; a guest is not refunded in the app.

## DEC-027 — Calendar first, members only

**Status:** Requested by the owner on 2026-11-30. Replaces DEC-001, DEC-004 and DEC-008.

**Default:** The home page opens straight on the match calendar. Anyone can read the calendar and match pages without signing in. Asking to join needs a member account; the join box sends a signed-out visitor to register (or sign in) and back to the match. The guest nickname sign-in (`POST /auth/guest`) is gone. Migration 0009 cancels guest requests that were still pending or awaiting payment. A guest seat that was already confirmed (paid) is kept, so nobody loses a seat they paid for. An old guest cookie still works for reading and cancelling its own requests, and its requests still move to the account at sign-in.

**Why:** The owner wants every player reachable for notifications and match reminders, which needs an account with an email and WhatsApp number.

## DEC-028 — A seat counts only once paid

**Status:** Requested by the owner on 2026-11-30. Changes DEC-002 and DEC-003.

**Default:** `seats_taken` counts confirmed requests only. Approval still opens a 30-minute payment window, but the window holds no seat, so a host can approve more players than seats. Every approved player who pays gets in: when a payment is confirmed (wallet, claim, membership, reward or **Tandai lunas**) and the match is already full, its capacity goes up by one. Confirmations of one match are serialised with a transaction-scoped advisory lock, taken after the request row lock so it cannot deadlock with approval.

**Not included:** a cap on how far a match may grow; the host or admin sees the count rise on the match page.

## DEC-029 — Request to join a full match

**Status:** Requested by the owner on 2026-11-30 (FR-24).

**Default:** On a full match the join button reads **Masih mau join? Request ke admin**. The request is stored with `over_capacity = true` and every admin is notified. While the match is full only an admin can approve a request (a host gets `403 ADMIN_ONLY`). The capacity goes up by one when that player's seat is confirmed: at once if the seat is free, covered by membership, a reward or the wallet, otherwise when the payment is confirmed (DEC-028). Raising it only at payment stops an unpaid approval from opening a seat that someone else then takes.

## DEC-030 — Payment proof is required

**Status:** Requested by the owner on 2026-11-30. Replaces the "Not included: proof-of-payment upload" line of DEC-024.

**Default:** **Saya sudah bayar** sends the claim and the proof in one multipart request; the API refuses a claim without an image (JPEG, PNG or WebP by content, at most 5 MB). The file is stored in the media volume and only the owner and admins can open it. Every admin and superadmin gets the claim as a notification, which goes out in the app, by email and by WhatsApp (when their profile has a number). While the claim is pending, the owner can replace the proof on **Status bayar**. The new page `/payments` lists the member's claims with their status; admins can switch it to everyone's claims.

## DEC-031 — WhatsApp group per match

**Status:** Requested by the owner on 2026-11-30 (FR-25).

**Default:** The background worker creates one WhatsApp group per match through WAHA, named after the match title, with the linked club number as its admin. A player is added once their seat is confirmed (payment confirmed by an admin or settled from the wallet), and only if their profile has a WhatsApp number. The worker adds at most 3 players per 30-second tick, tries each player at most 3 times, and skips matches that have ended or were cancelled.

**Risk:** this is the same unofficial gateway as DEC-011. Creating groups and adding numbers that never messaged the club number is the pattern WhatsApp bans for. The low rate limits reduce the risk but do not remove it.

**Not included:** removing a player who cancels, renaming the group when the match title changes, deleting groups (WAHA NOWEB cannot delete).

## DEC-032 — Finance blocks and their details

**Status:** Requested by the owner on 2026-11-30.

**Default:** Admin > Keuangan shows six blocks for the date range: **Kas masuk** (all money received: top-ups, confirmed payment claims and admin credits, seats marked paid in cash), **Registrasi pertandingan** (paid match seats minus refunds, including cash seats), **Keanggotaan**, **Donasi**, **Sewa lapangan** (rent per hour × hours of each match played in the range) and **Pengeluaran lain**. "Total saldo anggota" is no longer on that screen; it stays on the Wallet dashboard. Tapping a block opens the transactions behind it (`GET /finance/details?kind=`), with a total that matches the block.

---

## Inputs still required from the owner

These cannot be defaulted. Each blocks only the item named.

| Input | Blocks |
|:---|:---|
| Domain name pointed at the VPS (or accept `<ip>.sslip.io`) | Public deploy, Google sign-in, Midtrans webhook |
| VPS address, RAM and disk | Deploy sizing |
| Midtrans server key and client key (sandbox first) | Gateway payment and top-up; wallet and manual credit work without it |
| Google OAuth client ID and secret | Google sign-in; email and password work without it |
| SMTP host and credentials | Email notifications, email verification, password reset |
| Offsite backup target | Offsite copy; local nightly dumps work without it |
