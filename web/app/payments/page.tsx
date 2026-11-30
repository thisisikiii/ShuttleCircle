"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { ProofButton, ProofUpload } from "@/components/proof";
import { Guard } from "@/components/shell";
import { Empty, Load, PageHeader, Select, buttonClass } from "@/components/ui";
import { api } from "@/lib/api";
import { fmtDateTime, rupiah } from "@/lib/format";
import { atLeast } from "@/lib/session";
import { t } from "@/lib/strings";
import type { Member, PaymentClaim } from "@/lib/types";

const s = t.payStatus;
type Filter = keyof typeof s.filters;
const tone = { pending: "bg-amber-100 text-amber-900", confirmed: "bg-emerald-100 text-emerald-900", rejected: "bg-rose-100 text-rose-900" };

/** Payment status (FR-22): every claim with its state and proof. Admins can also see everyone's. */
export default function PaymentsPage() {
  return <Guard min="member">{(me) => <Claims me={me} />}</Guard>;
}

function Claims({ me }: { me: Member }) {
  const admin = atLeast(me, "admin");
  const [filter, setFilter] = useState<Filter>("all");
  const [everyone, setEveryone] = useState(false);
  const q = useQuery({
    queryKey: ["payment-claims", filter],
    queryFn: () => api.get<PaymentClaim[]>(`/payment-claims?status=${filter}`).then((r) => r.data),
  });
  return (
    <>
      <PageHeader title={s.title} />
      <p className="mb-4 max-w-2xl text-muted">{admin && everyone ? s.introAdmin : s.intro}</p>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <Select label={s.filter} value={filter} onChange={(e) => setFilter(e.target.value as Filter)}>
          {Object.entries(s.filters).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </Select>
        {admin && (
          <Select label={t.admin.members} value={everyone ? "all" : "mine"} onChange={(e) => setEveryone(e.target.value === "all")}>
            <option value="mine">{s.mine}</option>
            <option value="all">{s.everyone}</option>
          </Select>
        )}
      </div>
      <Load q={q}>
        {(all) => {
          const rows = all.filter((c) => (admin && everyone) || c.user.id === me.id);
          return rows.length === 0 ? (
            <Empty
              action={
                <Link href="/requests" className={buttonClass()}>
                  {t.nav.requests}
                </Link>
              }
            >
              {s.empty}
            </Empty>
          ) : (
            <ul className="card divide-y divide-border px-5">
              {rows.map((c) => (
                <li key={c.id} className="flex flex-wrap items-start justify-between gap-3 py-4">
                  <div className="min-w-0">
                    <p className="font-medium">
                      <span className="mono">{rupiah(c.amount_idr)}</span> · {c.method}
                      {c.user.id !== me.id && ` · ${c.user.full_name}`}
                    </p>
                    <p className="caption text-muted">
                      {c.match_title ? t.payments.forMatch(c.match_title) : t.payments.topup} · {s.sentAt(fmtDateTime(c.created_at))}
                      {c.decided_at && ` · ${s.decidedAt(fmtDateTime(c.decided_at))}`}
                    </p>
                    {c.note && <p className="caption text-muted">{c.note}</p>}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`rounded-full px-2.5 py-1 text-[0.6875rem] leading-4 font-bold whitespace-nowrap ${tone[c.status]}`}>
                      {s.claimStatus[c.status]}
                    </span>
                    {c.has_proof && <ProofButton claim={c} />}
                    {c.status === "pending" && c.user.id === me.id && <ProofUpload claim={c} />}
                  </div>
                </li>
              ))}
            </ul>
          );
        }}
      </Load>
    </>
  );
}
