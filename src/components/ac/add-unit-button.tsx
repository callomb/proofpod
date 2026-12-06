"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { addAcUnitAction } from "@/lib/ac/actions";
import { OFFLINE_MESSAGE } from "@/lib/ac/outbox/photo";
import { Button, FormError } from "../ui";

/**
 * VRV: adds an outdoor module or indoor unit and goes straight to its page to
 * identify it. Needs signal — the new unit's id comes from the server.
 */
export function AddUnitButton({
  projectId,
  acSystemId,
  role,
  label,
}: {
  projectId: string;
  acSystemId: string;
  role: "outdoor" | "indoor";
  label: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const add = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await addAcUnitAction(acSystemId, role);
      if (res.error || !res.id) {
        setError(res.error ?? "Could not add the unit.");
        setBusy(false);
        return;
      }
      router.push(`/projects/${projectId}/ac/${acSystemId}/units/${res.id}`);
    } catch {
      setError(OFFLINE_MESSAGE);
      setBusy(false);
    }
  };

  return (
    <div>
      <Button type="button" variant="secondary" size="sm" className="w-full" disabled={busy} onClick={add}>
        {busy ? "Adding…" : label}
      </Button>
      <FormError>{error}</FormError>
    </div>
  );
}
