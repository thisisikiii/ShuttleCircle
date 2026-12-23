"use client";

import { useQuery } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { InviteForm } from "@/components/invite";
import { Ledger } from "@/components/ledger";
import { PaymentsTab, type SaveSettings } from "@/components/payment-admin";
import { Guard } from "@/components/shell";
import { Alert, Button, Checkbox, Chip, DataTable, Dialog, Empty, ErrorAlert, Input, Load, LoadMore, PageHeader, Select } from "@/components/ui";
import { api, fieldErrors, useAct, usePaged } from "@/lib/api";
import { fmtDate, fmtDateTime, monthStart, rupiah, today } from "@/lib/format";
import { atLeast } from "@/lib/session";
import { t } from "@/lib/strings";
import type { Expense, ExpenseCategory, FinanceSummary, Member, Role, Settings, User } from "@/lib/types";

const TABS = ["finance", "payments", "members", "addMember", "invite", "whatsapp", "settings"] as const;

const submit = (run: () => void) => (e: FormEvent) => {
  e.preventDefault();
  run();
};

export default function AdminPage() {
  return <Guard min="admin">{(me) => <Admin me={me} />}</Guard>;
}

function Admin({ me }: { me: Member }) {
  const [tab, setTab] = useState<(typeof TABS)[number]>("finance");
  const isSuper = atLeast(me, "superadmin");
  return (
    <>
      <PageHeader title={t.admin.title} />
      <div role="tablist" aria-label={t.admin.title} className="mb-6 flex w-fit max-w-full flex-wrap gap-1 rounded-3xl border border-border bg-surface p-1 shadow-sm">
        {TABS.filter((k) => k !== "whatsapp" || isSuper).map((k) => (
          <button
            key={k}
            role="tab"
            aria-selected={tab === k}
            onClick={() => setTab(k)}
            className="min-h-10 shrink-0 cursor-pointer rounded-full px-4 text-sm font-semibold text-muted transition hover:text-primary aria-selected:bg-primary aria-selected:font-bold aria-selected:text-white"
          >
            {t.admin[k]}
          </button>
        ))}
      </div>
      <div role="tabpanel">
        {tab === "finance" && <Finance isSuper={isSuper} />}
        {tab === "payments" && <PaymentsTab isSuper={isSuper} />}
        {tab === "members" && <Members isSuper={isSuper} selfId={me.id} />}
        {tab === "addMember" && <AddMember isSuper={isSuper} />}
        {tab === "invite" && <InviteForm />}
        {tab === "whatsapp" && <WhatsApp />}
        {tab === "settings" && <SettingsForm isSuper={isSuper} />}
      </div>
    </>
  );
}

function Finance({ isSuper }: { isSuper: boolean }) {
  const [from, setFrom] = useState(monthStart(0));
  const [to, setTo] = useState(today());
  const range = `from=${from}&to=${to}`;
  const summary = useQuery({
    queryKey: ["finance", range],
    queryFn: () => api.get<FinanceSummary>(`/finance/summary?${range}`).then((r) => r.data),
  });
  const expenses = useQuery({
    queryKey: ["expenses", range],
    queryFn: () => api.get<Expense[]>(`/expenses?${range}`).then((r) => r.data),
  });
  const [draft, setDraft] = useState({ category: "shuttlecock" as ExpenseCategory, amount: "", spent_on: today(), note: "" });
  const add = useAct(
    () => api.post("/expenses", { category: draft.category, amount_idr: Number(draft.amount), spent_on: draft.spent_on, note: draft.note }),
    () => setDraft({ ...draft, amount: "", note: "" }),
  );
  const remove = useAct((id: string) => api.del(`/expenses/${id}`));
  const [detail, setDetail] = useState<{ kind: string; label: string } | null>(null);
  return (
    <>
      <div className="mb-4 grid max-w-[640px] grid-cols-2 gap-3">
        <Input label={t.admin.from} type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
        <Input label={t.admin.to} type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
      </div>
      <Load q={summary}>
        {(s) => (
          <ul className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-3">
            {(
              [
                ["cash_in", t.admin.cashIn, s.cash_in_idr],
                ["registration", t.admin.feeIncome, s.fee_income_idr],
                ["membership", t.admin.membershipIncome, s.membership_income_idr],
                ["donation", t.admin.donations, s.donation_idr],
                ["court", t.admin.courtCost, s.court_cost_idr],
                ["expenses", t.admin.otherExpenses, s.expenses.drinking_water + s.expenses.shuttlecock + s.expenses.other],
              ] as const
            ).map(([kind, label, value]) => (
              <li key={kind}>
                <button
                  type="button"
                  onClick={() => setDetail({ kind, label })}
                  className="card block w-full cursor-pointer p-4 text-left transition hover:border-accent"
                >
                  <span className="label block">{label}</span>
                  <span className="mono mt-1 block text-xl font-extrabold">{rupiah(value)}</span>
                  <span className="caption text-muted">{t.admin.seeDetails} ›</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Load>
      {detail && <FinanceDetail kind={detail.kind} label={detail.label} range={range} onClose={() => setDetail(null)} />}

      <h2 className="mb-3">{t.admin.expenses}</h2>
      {isSuper && (
        <form onSubmit={submit(() => add.mutate())} className="mb-4 grid max-w-[640px] grid-cols-2 gap-3">
          <Select label={t.admin.category} value={draft.category} onChange={(e) => setDraft({ ...draft, category: e.target.value as ExpenseCategory })}>
            {Object.entries(t.admin.categories).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </Select>
          <Input
            label={t.wallet.amountIdr}
            type="number"
            inputMode="numeric"
            min={1}
            required
            value={draft.amount}
            onChange={(e) => setDraft({ ...draft, amount: e.target.value })}
            error={fieldErrors(add.error).amount_idr}
          />
          <Input label={t.admin.spentOn} type="date" required value={draft.spent_on} onChange={(e) => setDraft({ ...draft, spent_on: e.target.value })} />
          <Input label={t.wallet.note} value={draft.note} onChange={(e) => setDraft({ ...draft, note: e.target.value })} />
          {add.isError && <ErrorAlert error={add.error} />}
          <Button type="submit" className="col-span-2" disabled={add.isPending}>
            {t.admin.addExpense}
          </Button>
        </form>
      )}
      {remove.isError && <ErrorAlert error={remove.error} />}
      <Load q={expenses}>
        {(rows) =>
          rows.length === 0 ? (
            <Empty>{t.admin.expensesEmpty}</Empty>
          ) : (
            <DataTable
              rows={rows}
              rowKey={(e) => e.id}
              columns={[
                { head: t.admin.spentOn, cell: (e) => e.spent_on, className: "caption text-muted" },
                { head: t.admin.category, cell: (e) => t.admin.categories[e.category], className: "max-md:grow" },
                { head: t.wallet.note, cell: (e) => e.note, className: "max-md:w-full max-md:text-muted" },
                { head: t.wallet.amount, cell: (e) => rupiah(e.amount_idr), className: "mono md:text-right" },
                ...(isSuper
                  ? [
                      {
                        head: t.common.delete,
                        cell: (e: Expense) => (
                          <Button variant="tertiary" disabled={remove.isPending} onClick={() => remove.mutate(e.id)}>
                            {t.common.delete}
                          </Button>
                        ),
                      },
                    ]
                  : []),
              ]}
            />
          )
        }
      </Load>
    </>
  );
}

type DetailRow = { at: string; who: string | null; what: string; amount_idr: number; note: string | null };

/** The transactions behind one finance block (AC-F10-06). */
function FinanceDetail({ kind, label, range, onClose }: { kind: string; label: string; range: string; onClose: () => void }) {
  const q = useQuery({
    queryKey: ["finance-details", kind, range],
    queryFn: () => api.get<DetailRow[]>(`/finance/details?kind=${kind}&${range}`).then((r) => r.data),
  });
  return (
    <Dialog open onClose={onClose} title={label}>
      <Load q={q}>
        {(rows) =>
          rows.length === 0 ? (
            <Empty>{t.admin.detailsEmpty}</Empty>
          ) : (
            <>
              <ul className="max-h-[60dvh] divide-y divide-border overflow-y-auto">
                {rows.map((r, i) => (
                  <li key={i} className="flex items-start justify-between gap-3 py-2.5">
                    <div className="min-w-0">
                      <p className="font-medium">{t.admin.categories[r.what as ExpenseCategory] ?? t.txnType[r.what as keyof typeof t.txnType] ?? r.what}</p>
                      <p className="caption text-muted">
                        {fmtDateTime(r.at)}
                        {r.who && ` · ${r.who}`}
                        {r.note && ` · ${r.note}`}
                      </p>
                    </div>
                    <span className="mono shrink-0 font-semibold">{rupiah(r.amount_idr)}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-3 flex justify-between border-t border-border pt-2 font-bold">
                <span>{t.admin.total}</span>
                <span className="mono">{rupiah(rows.reduce((a, r) => a + r.amount_idr, 0))}</span>
              </p>
            </>
          )
        }
      </Load>
      <div className="mt-4 flex justify-end">
        <Button variant="tertiary" onClick={onClose}>
          {t.manualPay.close}
        </Button>
      </div>
    </Dialog>
  );
}

function Members({ isSuper, selfId }: { isSuper: boolean; selfId: string }) {
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const q = usePaged<User>(["users", search], `/users?q=${encodeURIComponent(search)}`);
  const user = q.items.find((u) => u.id === selected);
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <div>
        <Input label={t.admin.search} type="search" value={search} onChange={(e) => setSearch(e.target.value)} className="mb-4" />
        <Load q={q}>
          {() =>
            q.items.length === 0 ? (
              <Empty>{t.admin.membersEmpty}</Empty>
            ) : (
              <>
                <DataTable
                  rows={q.items}
                  rowKey={(u) => u.id}
                  selected={selected}
                  columns={[
                    {
                      head: t.admin.name,
                      cell: (u) => (
                        <>
                          {u.full_name}
                          <span className="caption block text-muted">
                            {u.email} · {t.role[u.role]}
                          </span>
                        </>
                      ),
                      className: "max-md:grow",
                    },
                    { head: t.admin.statusLabel, cell: (u) => <Chip status={u.status} /> },
                    { head: t.wallet.balance, cell: (u) => rupiah(u.wallet_balance_idr), className: "mono md:text-right" },
                    {
                      head: t.admin.open,
                      cell: (u) => (
                        <Button variant="tertiary" aria-pressed={selected === u.id} onClick={() => setSelected(u.id)}>
                          {t.admin.open}
                        </Button>
                      ),
                    },
                  ]}
                />
                <LoadMore q={q} />
              </>
            )
          }
        </Load>
      </div>
      {user && <MemberPanel key={user.id} user={user} isSuper={isSuper} isSelf={user.id === selfId} />}
    </div>
  );
}

type Sent = { sent: boolean; error: string | null };

/** Admin creates an account; the API sends the set-password link by email and WhatsApp. */
function AddMember({ isSuper }: { isSuper: boolean }) {
  const blank = { email: "", full_name: "", whatsapp_number: "", role: "member" as Role };
  const [f, setF] = useState(blank);
  const [done, setDone] = useState<{ name: string; email: Sent; whatsapp: Sent | null } | null>(null);
  const create = useAct(
    () => api.post<{ id: string; email: Sent; whatsapp: Sent | null }>("/users", f),
    (r) => {
      setDone({ name: f.full_name, email: r.data.email, whatsapp: r.data.whatsapp });
      setF(blank);
    },
  );
  const err = fieldErrors(create.error);
  const roles: Role[] = isSuper ? ["member", "host", "admin", "superadmin"] : ["member", "host"];
  return (
    <form onSubmit={submit(() => create.mutate())} className="max-w-[640px] space-y-3">
      <p className="text-muted">{t.admin.addIntro}</p>
      <Input label={t.admin.name} required value={f.full_name} onChange={(e) => setF({ ...f, full_name: e.target.value })} error={err.full_name} />
      <Input label={t.admin.email} type="email" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} error={err.email} />
      <Input
        label={t.admin.whatsappNumber}
        type="tel"
        inputMode="tel"
        placeholder="0812…"
        value={f.whatsapp_number}
        onChange={(e) => setF({ ...f, whatsapp_number: e.target.value })}
        error={err.whatsapp_number}
      />
      <Select label={t.admin.roleLabel} value={f.role} onChange={(e) => setF({ ...f, role: e.target.value as Role })} error={err.role}>
        {roles.map((r) => (
          <option key={r} value={r}>
            {t.role[r]}
          </option>
        ))}
      </Select>
      {!isSuper && <p className="caption text-muted">{t.admin.adminRoleHint}</p>}
      {create.isError && Object.keys(err).length === 0 && <ErrorAlert error={create.error} />}
      <Button type="submit" variant="primary" disabled={create.isPending}>
        {t.admin.create}
      </Button>
      {done && (
        <Alert tone="info">
          {t.admin.created(done.name)} {t.admin.sentVia("Email", done.email.sent, done.email.error)}
          {done.whatsapp && ` · ${t.admin.sentVia("WhatsApp", done.whatsapp.sent, done.whatsapp.error)}`}
        </Alert>
      )}
    </form>
  );
}

function MemberPanel({ user, isSuper, isSelf }: { user: User; isSuper: boolean; isSelf: boolean }) {
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [kind, setKind] = useState<"credits" | "adjustments">("credits");
  const post = useAct(
    () => api.post(`/wallets/${user.id}/${kind}`, { amount_idr: Number(amount), note }),
    () => {
      setAmount("");
      setNote("");
    },
  );
  const change = useAct((body: { role?: Role; status?: User["status"] }) => api.patch(`/users/${user.id}`, body));
  const errors = fieldErrors(post.error);
  return (
    <section aria-label={user.full_name} className="border-t border-border pt-4 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-6">
      <h2 className="mb-1">{user.full_name}</h2>
      <dl className="mb-6 grid grid-cols-2 gap-2">
        {[
          [t.auth.email, <span key="e" className="break-all">{user.email}</span>],
          [t.auth.whatsapp, user.whatsapp_number ?? "–"],
          [t.admin.roleLabel, t.role[user.role]],
          [t.admin.statusLabel, <Chip key="s" status={user.status} />],
          [t.admin.emailVerified, user.email_verified ? t.admin.yes : t.admin.no],
          [t.admin.joinedAt, fmtDate(user.created_at)],
          [t.wallet.balance, <span key="b" className="mono">{rupiah(user.wallet_balance_idr)}</span>],
          [t.admin.matchesConfirmed, <span key="m" className="mono">{user.matches_confirmed}</span>],
        ].map(([label, value]) => (
          <div key={String(label)} className="min-w-0 rounded-2xl bg-bg px-3 py-2">
            <dt className="label">{label}</dt>
            <dd className="mt-0.5 font-semibold">{value}</dd>
          </div>
        ))}
      </dl>

      <form onSubmit={submit(() => post.mutate())} className="mb-6 space-y-3">
        {isSuper && (
          <Select label={t.wallet.type} value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
            <option value="credits">{t.admin.credit}</option>
            <option value="adjustments">{t.admin.adjust}</option>
          </Select>
        )}
        <p className="caption text-muted">{t.admin.creditHint}</p>
        <Input
          label={t.wallet.amountIdr}
          type="number"
          inputMode="numeric"
          required
          min={kind === "credits" ? 1 : undefined}
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          error={errors.amount_idr}
        />
        <Input label={t.admin.reason} required value={note} onChange={(e) => setNote(e.target.value)} error={errors.note} />
        {post.isError && <ErrorAlert error={post.error} />}
        <Button type="submit" variant="primary" disabled={post.isPending}>
          {t.admin.apply}
        </Button>
      </form>

      {isSuper && !isSelf && (
        <div className="mb-6 flex flex-wrap items-end gap-3">
          <Select label={t.admin.roleLabel} value={user.role} disabled={change.isPending} onChange={(e) => change.mutate({ role: e.target.value as Role })}>
            {Object.entries(t.role).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </Select>
          <Button disabled={change.isPending} onClick={() => change.mutate({ status: user.status === "active" ? "suspended" : "active" })}>
            {user.status === "active" ? t.admin.suspend : t.admin.activate}
          </Button>
          {change.isError && <ErrorAlert error={change.error} />}
        </div>
      )}

      <h3 className="mb-2">{t.wallet.ledger}</h3>
      <Ledger path={`/wallets/${user.id}/transactions`} />
    </section>
  );
}

type WhatsAppState = { enabled: boolean; status?: string; number?: string | null; name?: string | null; qr?: string | null };

/** Links the admin WhatsApp number to the gateway by QR code, like WhatsApp Web. */
function WhatsApp() {
  const q = useQuery({
    queryKey: ["whatsapp"],
    queryFn: () => api.get<WhatsAppState>("/whatsapp").then((r) => r.data),
    // the QR code changes every 20 to 60 seconds while waiting for the scan
    refetchInterval: (query) => (query.state.data?.enabled && query.state.data.status !== "WORKING" ? 5_000 : 30_000),
  });
  const unlink = useAct(() => api.post("/whatsapp/logout"));
  return (
    <Load q={q}>
      {(s) =>
        !s.enabled ? (
          <Empty>{t.whatsapp.off}</Empty>
        ) : (
          <div className="max-w-[640px] space-y-4">
            <p className="text-muted">{t.whatsapp.intro}</p>
            <Alert tone="info">{t.whatsapp.risk}</Alert>
            {s.status === "WORKING" ? (
              <div className="card flex flex-wrap items-center justify-between gap-3 p-4">
                <p className="font-bold text-success">
                  {t.whatsapp.connected(`+${s.number}`)}
                  {s.name && <span className="caption block text-muted">{s.name}</span>}
                </p>
                <Button disabled={unlink.isPending} onClick={() => unlink.mutate()}>
                  {t.whatsapp.unlink}
                </Button>
              </div>
            ) : s.qr ? (
              <div className="card p-4">
                <p className="mb-3">{t.whatsapp.scan}</p>
                {/* a white frame: the code must stay scannable whatever the theme */}
                <img src={s.qr} alt={t.whatsapp.qrAlt} className="mx-auto size-64 rounded-xl bg-white p-2" />
              </div>
            ) : (
              <p role="status" className="text-muted">
                {t.whatsapp.starting}
              </p>
            )}
            {unlink.isError && <ErrorAlert error={unlink.error} />}
          </div>
        )
      }
    </Load>
  );
}

function SettingsForm({ isSuper }: { isSuper: boolean }) {
  const q = useQuery({ queryKey: ["settings"], queryFn: () => api.get<Settings>("/settings").then((r) => r.data) });
  // lives here because the fields remount with the saved values, which would drop the confirmation
  const save = useAct((body: Partial<Settings>) => api.patch("/settings", body));
  return <Load q={q}>{(s) => <SettingsFields key={JSON.stringify(s)} s={s} isSuper={isSuper} save={save} />}</Load>;
}

function SettingsFields({ s, isSuper, save }: { s: Settings; isSuper: boolean; save: SaveSettings }) {
  const [reward, setReward] = useState(s.reward_enabled);
  const [price, setPrice] = useState(String(s.membership_price_idr ?? 0));
  const [minTopup, setMinTopup] = useState(String(s.min_topup_idr));
  const errors = fieldErrors(save.error);
  const values = { reward_enabled: reward, ...(isSuper && { membership_price_idr: Number(price), min_topup_idr: Number(minTopup) }) };
  return (
    <form onSubmit={submit(() => save.mutate(values))} className="max-w-[640px] space-y-4">
      <Checkbox label={t.admin.rewardEnabled} checked={reward} onChange={(e) => setReward(e.target.checked)} />
      {isSuper && (
        <>
          <Input
            label={t.admin.membershipPrice}
            type="number"
            inputMode="numeric"
            min={0}
            required
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            error={errors.membership_price_idr}
          />
          <Input
            label={t.admin.minTopup}
            type="number"
            inputMode="numeric"
            min={1}
            required
            value={minTopup}
            onChange={(e) => setMinTopup(e.target.value)}
            error={errors.min_topup_idr}
          />
        </>
      )}
      {save.isError && <ErrorAlert error={save.error} />}
      {save.isSuccess && <p className="caption text-success">{t.admin.saved}</p>}
      <Button type="submit" variant="primary" disabled={save.isPending}>
        {t.common.save}
      </Button>
    </form>
  );
}
