"""Checks the 2026-11-30 batch: email validation, court rent visibility, sign-out calendar and no guest flow,
over-capacity requests, payment proof, member details for admins.
Safe on dev: it creates @test.id accounts and matches, and changes no settings.
Run from deploy/: BASE=http://localhost:8091 python3 test/batch10_check.py"""
import datetime as dt
import json
import os
import struct
import subprocess
import urllib.error
import urllib.request
import uuid
import zlib

DEPLOY = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASE = os.environ.get("BASE", "http://localhost:8091")
RUN = uuid.uuid4().hex[:6]
passed, failed = 0, []


def check(cond, name, detail=""):
    global passed
    if cond:
        passed += 1
        print(f"  ok   {name}")
    else:
        failed.append(name)
        print(f"  FAIL {name} {detail}")


def call(method, path, body=None, token=None, raw=None, ctype=None):
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    headers = {}
    if data is not None:
        headers["Content-Type"] = ctype or "application/json"
    if token:
        headers["Authorization"] = "Bearer " + token
    req = urllib.request.Request(BASE + "/api/v1" + path, data, headers, method=method)
    try:
        r = urllib.request.urlopen(req)
    except urllib.error.HTTPError as e:
        r = e
    out = r.read()
    try:
        parsed = json.loads(out) if out else None
    except ValueError:
        parsed = out
    return r.status, parsed


def upload(path, token, content, name="proof.png"):
    b = uuid.uuid4().hex
    body = (f"--{b}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\nContent-Type: application/octet-stream\r\n\r\n").encode() + content + f"\r\n--{b}--\r\n".encode()
    return call("POST", path, token=token, raw=body, ctype=f"multipart/form-data; boundary={b}")


def claim(token, fields, content):
    """Multipart claim; content None leaves the proof out."""
    b = uuid.uuid4().hex
    nl = "\r\n"
    body = b"".join(f'--{b}{nl}Content-Disposition: form-data; name="{k}"{nl}{nl}{v}{nl}'.encode() for k, v in fields.items())
    if content is not None:
        body += f'--{b}{nl}Content-Disposition: form-data; name="file"; filename="bukti.png"{nl}{nl}'.encode() + content + nl.encode()
    return call("POST", "/payment-claims", token=token, raw=body + f"--{b}--{nl}".encode(), ctype=f"multipart/form-data; boundary={b}")


def png():
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(b"\x00\xff\x00\x00")) + chunk(b"IEND", b"")


def register(name):
    email = f"{name.lower()}-{RUN}@test.id"
    s, j = call("POST", "/auth/register", {"email": email, "password": "password-123", "full_name": name, "whatsapp_number": "081200000000"})
    assert s == 200, (s, j)
    return email, j["data"]["access_token"]


def login(email):
    return call("POST", "/auth/login", {"email": email, "password": "password-123"})[1]["data"]["access_token"]


def compose(*args):
    subprocess.run(["docker", "compose", *args], cwd=DEPLOY, check=True, capture_output=True)


print("1. setup")
root_email, _ = register("Bendahara")
compose("exec", "-T", "api", "shuttlecircle", "create-superadmin", "--email", root_email)
root = login(root_email)
host_email, _ = register("Tuanrumah")
host_id = call("GET", "/me", token=login(host_email))[1]["data"]["id"]
check(call("PATCH", f"/users/{host_id}", {"role": "host"}, token=root)[0] == 204, "make host")
host = login(host_email)
_, ani = register("Ani")
_, budi = register("Budi")
_, cici = register("Cici")

print("2. email with a space is refused")
s, j = call("POST", "/auth/register", {"email": f"spa ce-{RUN}@test.id", "password": "password-123", "full_name": "Spasi"})
check(s == 422 and "email" in (j or {}).get("error", {}).get("fields", {}), "space in email -> 422", (s, j))
s, _ = call("POST", "/auth/register", {"email": f"nodot-{RUN}@test", "password": "password-123", "full_name": "Titik"})
check(s == 422, "domain without dot -> 422", s)

print("3. court rent only for admins and the match host")
start = (dt.datetime.now(dt.timezone.utc) + dt.timedelta(days=3)).replace(microsecond=0).isoformat()
match = {"title": f"Batch {RUN}", "location_name": "GOR Test", "location_maps_url": "https://maps.example.com", "starts_at": start,
         "duration_hours": 2, "capacity": 1, "match_type": "beginner_friendly", "racket_provided": False, "shuttlecock_provided": True,
         "court_cost_per_hour_idr": 120000, "price_idr": 0}
s, j = call("POST", "/matches", match, token=host)
check(s == 201, "host creates match", (s, j))
mid = j["data"]["id"]
check("court_cost_per_hour_idr" not in call("GET", f"/matches/{mid}", token=ani)[1]["data"], "member: no court rent key")
check(call("GET", f"/matches/{mid}", token=host)[1]["data"].get("court_cost_per_hour_idr") == 120000, "host of match sees court rent")
check(call("GET", f"/matches/{mid}", token=root)[1]["data"].get("court_cost_per_hour_idr") == 120000, "admin sees court rent")

print("4. signed out: calendar yes, guest flow no")
s, j = call("GET", f"/matches/{mid}")
check(s == 200 and "court_cost_per_hour_idr" not in j["data"], "anon reads match page", s)
check(call("GET", "/matches")[0] == 200, "anon reads calendar")
check(call("GET", "/me")[0] == 401, "anon /me is 401")
check(call("POST", "/auth/guest", {"nickname": "Tamu"})[0] in (404, 405), "guest sign-in removed")
check(call("POST", f"/matches/{mid}/join-requests", {})[0] == 401, "anon cannot request")

print("5. over capacity")
s, j = call("POST", f"/matches/{mid}/join-requests", {}, token=ani)
check(s == 201 and j["data"]["over_capacity"] is False, "first request is normal", (s, j))
r_ani = j["data"]["id"]
check(call("POST", f"/join-requests/{r_ani}/approve", token=host)[1]["data"]["status"] == "confirmed", "free seat confirmed")
s, j = call("POST", f"/matches/{mid}/join-requests", {"note": "masih mau"}, token=budi)
check(s == 201 and j["data"]["over_capacity"] is True, "request on full match is over capacity", (s, j))
r_budi = j["data"]["id"]
s, j = call("POST", f"/join-requests/{r_budi}/approve", token=host)
check(s == 403 and j["error"]["code"] == "ADMIN_ONLY", "host cannot approve over capacity", (s, j))
s, j = call("POST", f"/join-requests/{r_budi}/approve", token=root)
check(s == 200 and j["data"]["status"] == "confirmed", "admin approves over capacity", (s, j))
d = call("GET", f"/matches/{mid}", token=root)[1]["data"]
check(d["capacity"] == 2 and d["seats_taken"] == 2, "capacity went up by one", (d["capacity"], d["seats_taken"]))

print("6. payment proof (required)")
s, _ = call("POST", "/payment-claims", {"amount_idr": 50000, "method": "QRIS"}, token=cici)
check(s >= 400, "JSON claim without proof refused", s)
s, j = claim(cici, {"amount_idr": 50000, "method": "QRIS"}, b"not an image")
check(s == 422, "claim with a non-image proof refused", (s, j))
s, j = claim(cici, {"amount_idr": 50000, "method": "QRIS"}, None)
check(s == 422 and "file" in j["error"]["fields"], "claim without proof refused", (s, j))
s, j = claim(cici, {"amount_idr": 50000, "method": "QRIS"}, png())
check(s == 201, "claim with proof created", (s, j))
cid = j["data"]["id"]
notes = call("GET", "/notifications", token=root)[1]["data"]
check(any(n["kind"] == "payment_claim" and "bukti" in n["payload"]["body"] for n in notes), "superadmin notified of the proof")
s, j = upload(f"/payment-claims/{cid}/proof", cici, b"not an image")
check(s == 422, "non-image proof replacement refused", s)
s, j = upload(f"/payment-claims/{cid}/proof", ani, png())
check(s == 404, "someone else cannot upload", s)
s, j = upload(f"/payment-claims/{cid}/proof", cici, png())
check(s == 200 and j["data"]["has_proof"], "owner replaces proof", (s, j))
check(call("GET", f"/payment-claims/{cid}/proof", token=cici)[0] == 200, "owner reads proof")
check(call("GET", f"/payment-claims/{cid}/proof", token=root)[0] == 200, "admin reads proof")
check(call("GET", f"/payment-claims/{cid}/proof", token=ani)[0] == 404, "other member cannot read proof")
mine = call("GET", "/payment-claims?status=all", token=cici)[1]["data"]
check(len(mine) == 1 and mine[0]["has_proof"] and mine[0]["status"] == "pending", "status list shows claim with proof", mine)
check(call("POST", f"/payment-claims/{cid}/reject", token=root)[0] == 200, "admin rejects")
check(upload(f"/payment-claims/{cid}/proof", cici, png())[0] == 409, "no proof change after decision")
check(call("GET", "/payment-claims?status=rejected", token=cici)[1]["data"][0]["status"] == "rejected", "member sees rejected status")

print("7. a seat counts once paid; a paid player on a full match gets a seat added")
m2 = dict(match, title=f"Bayar {RUN}", capacity=1, price_idr=30000)
mid2 = call("POST", "/matches", m2, token=root)[1]["data"]["id"]
ra = call("POST", f"/matches/{mid2}/join-requests", {}, token=ani)[1]["data"]["id"]
rb = call("POST", f"/matches/{mid2}/join-requests", {}, token=budi)[1]["data"]["id"]
check(call("POST", f"/join-requests/{ra}/approve", token=root)[1]["data"]["status"] == "awaiting_payment", "Ani approved, waiting payment")
check(call("POST", f"/join-requests/{rb}/approve", token=root)[1]["data"]["status"] == "awaiting_payment", "Budi approved too: an unpaid hold takes no seat")
check(call("GET", f"/matches/{mid2}", token=root)[1]["data"]["seats_taken"] == 0, "no seat taken before payment")
check(call("POST", f"/join-requests/{ra}/mark-paid", token=root)[1]["data"]["status"] == "confirmed", "Ani paid")
check(call("POST", f"/join-requests/{rb}/mark-paid", token=root)[1]["data"]["status"] == "confirmed", "Budi paid on the full match")
d = call("GET", f"/matches/{mid2}", token=root)[1]["data"]
check(d["capacity"] == 2 and d["seats_taken"] == 2, "seat added for the second payer", (d["capacity"], d["seats_taken"]))

print("8. finance blocks open their transactions")
today = dt.datetime.now(dt.timezone(dt.timedelta(hours=7))).date().isoformat()
rng = f"from={today}&to={today}"
summ = call("GET", f"/finance/summary?{rng}", token=root)[1]["data"]
for kind, key in [("cash_in", "cash_in_idr"), ("registration", "fee_income_idr"), ("membership", "membership_income_idr"), ("donation", "donation_idr"), ("court", "court_cost_idr")]:
    s, j = call("GET", f"/finance/details?kind={kind}&{rng}", token=root)
    check(s == 200 and sum(r["amount_idr"] for r in j["data"]) == summ[key], f"details of {kind} add up to the block", (s, summ[key], j if s != 200 else sum(r["amount_idr"] for r in j["data"])))
rows = call("GET", f"/finance/details?kind=registration&{rng}", token=root)[1]["data"]
check(any(r["what"] == f"Bayar {RUN}" and r["who"] == "Budi" for r in rows), "registration row names match and player")
check(call("GET", f"/finance/details?kind=nope&{rng}", token=root)[0] == 422, "unknown kind refused")
check(call("GET", f"/finance/details?kind=cash_in&{rng}", token=ani)[0] == 403, "member cannot read finance")

print("9. member details for admins")
users = call("GET", f"/users?q={RUN}", token=root)[1]["data"]
u = next(x for x in users if x["full_name"] == "Ani")
check(u["whatsapp_number"] == "081200000000" and u["matches_confirmed"] == 2 and "email_verified" in u and "created_at" in u, "user row has details", u)
check(call("GET", "/users", token=ani)[0] == 403, "member cannot list users")

print(f"\n{passed} passed, {len(failed)} failed")
if failed:
    print("failed:", failed)
    raise SystemExit(1)
