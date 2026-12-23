"use client";

import { useEffect, useState } from "react";
import { Alert, Button, Dialog, ErrorAlert, buttonClass } from "@/components/ui";
import { api, fetchBlob, useAct } from "@/lib/api";
import { t } from "@/lib/strings";
import type { PaymentClaim } from "@/lib/types";

export const PROOF_TYPES = "image/jpeg,image/png,image/webp";

/** Opens the proof image of a claim (owner or admin). The file needs the bearer header, so it comes as a blob. */
export function ProofButton({ claim }: { claim: PaymentClaim }) {
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState<string>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open) return;
    setFailed(false);
    let objectUrl: string | undefined;
    let cancelled = false;
    fetchBlob(`/payment-claims/${claim.id}/proof`)
      .then((blob) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [open, claim.id]);
  return (
    <>
      <Button variant="tertiary" onClick={() => setOpen(true)}>
        {t.payments.proof}
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title={t.payments.proofTitle(claim.user.full_name)}>
        {url ? (
          <img src={url} alt={t.payments.proofAlt} className="mx-auto max-h-[70dvh] w-full rounded-2xl object-contain" />
        ) : failed ? (
          <Alert>{t.payments.proofFailed}</Alert>
        ) : (
          <p role="status" className="text-muted">
            {t.common.loading}
          </p>
        )}
        <div className="mt-4 flex justify-end">
          <Button variant="tertiary" onClick={() => setOpen(false)}>
            {t.manualPay.close}
          </Button>
        </div>
      </Dialog>
    </>
  );
}

/** The owner adds or replaces the proof of a pending claim. */
export function ProofUpload({ claim }: { claim: PaymentClaim }) {
  const upload = useAct((file: File) => {
    const form = new FormData();
    form.append("file", file);
    return api.post(`/payment-claims/${claim.id}/proof`, form);
  });
  return (
    <>
      <label className={`${buttonClass()} has-focus-visible:outline-2 has-focus-visible:outline-accent ${upload.isPending ? "opacity-40" : ""}`}>
        {claim.has_proof ? t.payStatus.replaceProof : t.payStatus.uploadProof}
        <input
          type="file"
          className="sr-only"
          accept={PROOF_TYPES}
          disabled={upload.isPending}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) upload.mutate(file);
            e.target.value = "";
          }}
        />
      </label>
      {upload.isError && <ErrorAlert error={upload.error} />}
    </>
  );
}
