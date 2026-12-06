"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";

import { upsertAcChargeCalcLineAction } from "@/lib/ac/actions";
import { outbox } from "@/lib/ac/outbox";
import { appliedOps, useOutboxOps, waitingOps } from "@/lib/ac/outbox/hooks";
import { OFFLINE_MESSAGE, queuePhoto } from "@/lib/ac/outbox/photo";
import type { OpSpec } from "@/lib/ac/outbox/types";
import {
  EVACUATION_CHECKLIST_ITEMS,
  PIPE_SIZES,
  VRV_CALC_KEYS,
  VRV_CR_ADDER_KG_PER_OUTDOOR,
  VRV_LIQUID_PIPE_SIZES,
  chargeRateFor,
  isVrv,
} from "@/lib/ac/domain";
import type { AcCharge, AcChargeCalcLine, AcChargeRate, AcEvacuation, AcSystem } from "@/lib/ac/types";
import { Button, Card, FormError, Muted, StatusDot, inputClass } from "../ui";

function EvacuationSection({
  system,
  evacuation,
  hasFinalPhoto,
}: {
  system: AcSystem;
  evacuation: AcEvacuation;
  hasFinalPhoto: boolean;
}) {
  const router = useRouter();
  const ops = useOutboxOps();
  const fileRef = useRef<HTMLInputElement>(null);
  const [checklist, setChecklist] = useState<Record<string, boolean>>(evacuation.checklist ?? {});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const lane = `evac:${system.id}`;
  const completeOp = appliedOps(ops, "evacComplete").find((o) => o.spec.acSystemId === system.id);
  const completed = !!evacuation.completed_at || !!completeOp;
  const photoOps = appliedOps(ops, "photo").filter(
    (o) => o.spec.record.acSystemId === system.id && o.spec.record.subject === "evacuation_final",
  );
  const finalPhoto = hasFinalPhoto || photoOps.length > 0;
  const photoWaiting = photoOps.some((o) => o.status !== "synced");
  const waiting = waitingOps(ops, system.id).some((o) => o.spec.lane === lane);

  const toggle = async (key: string) => {
    const prev = checklist;
    const next = { ...checklist, [key]: !checklist[key] };
    setChecklist(next);
    setError(null);
    const res = await outbox.enqueue({
      kind: "evacChecklist",
      lane,
      scope: system.id,
      acSystemId: system.id,
      checklist: { [key]: next[key] },
    });
    if (res.status === "error") {
      setChecklist(prev);
      setError(res.error);
    }
  };

  const onFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusy(true);
    setError(null);
    const res = await queuePhoto(file, {
      companyId: system.company_id,
      projectId: system.project_id,
      folderId: system.id,
      lane,
      scope: system.id,
      record: { subject: "evacuation_final", acSystemId: system.id },
    });
    setBusy(false);
    if (res.status === "error") setError(res.error);
    else if (res.status === "done") router.refresh();
  };

  const complete = async () => {
    setBusy(true);
    setError(null);
    const res = await outbox.enqueue({
      kind: "evacComplete",
      lane,
      scope: system.id,
      acSystemId: system.id,
    });
    setBusy(false);
    if (res.status === "error") setError(res.error);
    else if (res.status === "done") router.refresh();
  };

  return (
    <Card className="p-4">
      <div className="mb-3 flex items-center justify-between">
        <p className="text-[14px] font-semibold">Evacuation</p>
        {completed ? (
          <span className="inline-flex items-center gap-1.5 text-[12px] font-medium">
            <StatusDot tone="pass" />
            Complete
          </span>
        ) : null}
      </div>

      <div className="space-y-2.5">
        {EVACUATION_CHECKLIST_ITEMS.map((item) => (
          <label key={item.key} className="flex items-center gap-2.5 text-[14px]">
            <input
              type="checkbox"
              checked={!!checklist[item.key]}
              onChange={() => toggle(item.key)}
              disabled={completed}
              className="size-5 rounded border-line-strong"
            />
            {item.label}
          </label>
        ))}
      </div>

      <input ref={fileRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={onFile} />
      <Button
        type="button"
        variant="secondary"
        size="sm"
        className="mt-4"
        disabled={busy || completed}
        onClick={() => fileRef.current?.click()}
      >
        {finalPhoto ? "Retake final photo" : "Photograph final evacuation evidence"}
      </Button>
      {finalPhoto ? (
        <p className="mt-1.5 text-[12px] text-muted">
          {photoWaiting ? "Final photo saved on this phone — waiting to send." : "Final photo saved."}
        </p>
      ) : (
        <p className="mt-1.5 text-[12px] text-muted">Required before evacuation can be marked complete.</p>
      )}
      {waiting && !photoWaiting ? (
        <p className="mt-1 text-[12px] font-medium text-progress">Saved on this phone — waiting to send.</p>
      ) : null}

      <FormError>{error}</FormError>

      {!completed ? (
        <Button size="lg" className="mt-4 w-full" disabled={busy || !finalPhoto} onClick={complete}>
          Mark evacuation complete
        </Button>
      ) : null}
    </Card>
  );
}

/** Imperial liquid pipe -> the mm size printed in Daikin's manuals. */
const PIPE_MM: Record<string, string> = {
  '1/4"': "6.4",
  '3/8"': "9.5",
  '1/2"': "12.7",
  '5/8"': "15.9",
  '3/4"': "19.1",
  '7/8"': "22.2",
};

function ChargeSection({
  system,
  charge,
  calcLines,
  rates,
  outdoorCount,
}: {
  system: AcSystem;
  charge: AcCharge;
  calcLines: AcChargeCalcLine[];
  rates: AcChargeRate[];
  outdoorCount: number;
}) {
  const router = useRouter();
  const vrv = isVrv(system);
  const pipeSizes: readonly string[] = vrv ? VRV_LIQUID_PIPE_SIZES : PIPE_SIZES;
  const savedCr = calcLines.find((l) => l.pipe_size === VRV_CALC_KEYS.connectionRatio);
  const savedFactors = calcLines.find((l) => l.pipe_size === VRV_CALC_KEYS.outdoorFactors);
  const [crOver100, setCrOver100] = useState(!!savedCr && Number(savedCr.length_m) > 0);
  const [outdoorFactors, setOutdoorFactors] = useState(
    savedFactors?.rate_kg_per_m != null ? String(savedFactors.rate_kg_per_m) : "",
  );
  const ops = useOutboxOps();
  const [factory, setFactory] = useState(charge.factory_charge_kg?.toString() ?? "");
  const [allowance, setAllowance] = useState(charge.factory_pipe_allowance_m?.toString() ?? "");
  const [installed, setInstalled] = useState(charge.installed_pipe_length_m?.toString() ?? "");
  const [actualAdditional, setActualAdditional] = useState(charge.actual_additional_kg?.toString() ?? "");
  const [showCalculator, setShowCalculator] = useState(false);
  const [lines, setLines] = useState<Record<string, { length: string; rate: string; overridden: boolean }>>(
    () =>
      Object.fromEntries(
        pipeSizes.map((size) => {
          const existing = calcLines.find((l) => l.pipe_size === size);
          const defaultRate = chargeRateFor(
            rates,
            size,
            system.manufacturer,
            system.refrigerant_code,
            system.system_type,
          );
          return [
            size,
            {
              length: existing?.length_m ? String(existing.length_m) : "",
              rate: existing?.rate_kg_per_m != null ? String(existing.rate_kg_per_m) : defaultRate != null ? String(defaultRate) : "",
              overridden: existing?.overridden ?? false,
            },
          ];
        }),
      ),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const chargeWaiting = waitingOps(ops, system.id).some((o) => o.spec.kind === "charge");
  const totalKg = chargeWaiting
    ? (Number(factory) || 0) + (Number(actualAdditional) || 0)
    : charge.total_charge_kg;

  const diff =
    installed && allowance ? (Number(installed) - Number(allowance)).toFixed(2) : null;

  const pipeTotal = Object.values(lines).reduce(
    (sum, l) => sum + (Number(l.length) || 0) * (Number(l.rate) || 0),
    0,
  );
  const crAdder = vrv && crOver100 ? outdoorCount * VRV_CR_ADDER_KG_PER_OUTDOOR : 0;
  const factorsKg = vrv ? Number(outdoorFactors) || 0 : 0;
  const rawCalculatorTotal = pipeTotal + crAdder + factorsKg;
  // Daikin rounds the additional charge to 0.1 kg.
  const calculatorTotal = vrv ? Math.round(rawCalculatorTotal * 10) / 10 : rawCalculatorTotal;

  const saveCr = (on: boolean) => {
    setCrOver100(on);
    saveLine(VRV_CALC_KEYS.connectionRatio, {
      length: on ? String(outdoorCount) : "0",
      rate: String(VRV_CR_ADDER_KG_PER_OUTDOOR),
      overridden: false,
    });
  };

  const saveField = async (overrides: Partial<Extract<OpSpec, { kind: "charge" }>["input"]> = {}) => {
    setBusy(true);
    setError(null);
    const res = await outbox.enqueue({
      kind: "charge",
      lane: `charge:${system.id}`,
      scope: system.id,
      input: {
        acSystemId: system.id,
        factoryChargeKg: factory ? Number(factory) : null,
        factoryPipeAllowanceM: allowance ? Number(allowance) : null,
        installedPipeLengthM: installed ? Number(installed) : null,
        actualAdditionalKg: actualAdditional ? Number(actualAdditional) : null,
        ...overrides,
      },
    });
    setBusy(false);
    if (res.status === "error") setError(res.error);
    else if (res.status === "done") router.refresh();
  };

  const saveLine = async (pipeSize: string, next: { length: string; rate: string; overridden: boolean }) => {
    try {
      const res = await upsertAcChargeCalcLineAction({
        acSystemId: system.id,
        pipeSize,
        lengthM: Number(next.length) || 0,
        rateKgPerM: next.rate ? Number(next.rate) : null,
        overridden: next.overridden,
      });
      if (res.error) setError(res.error);
    } catch {
      setError(OFFLINE_MESSAGE);
    }
  };

  const useCalculatedTotal = () => {
    setActualAdditional(calculatorTotal.toFixed(vrv ? 1 : 2));
    saveField({ additionalMethod: "calculated", actualAdditionalKg: calculatorTotal });
  };

  return (
    <Card className="p-4">
      <p className="mb-3 text-[14px] font-semibold">Refrigerant charge</p>

      <div className="grid grid-cols-2 gap-3">
        <label className="block">
          <span className="mb-1.5 block text-[13px] font-medium text-ink-soft">
            {vrv ? "Factory charge — all outdoor units (kg)" : "Factory charge (kg)"}
          </span>
          <input value={factory} onChange={(e) => setFactory(e.target.value)} onBlur={() => saveField()} inputMode="decimal" className={inputClass} />
        </label>
        {vrv ? null : (
          <label className="block">
            <span className="mb-1.5 block text-[13px] font-medium text-ink-soft">Pipe allowance (m)</span>
            <input value={allowance} onChange={(e) => setAllowance(e.target.value)} onBlur={() => saveField()} inputMode="decimal" className={inputClass} />
          </label>
        )}
      </div>
      {vrv && outdoorCount > 1 ? (
        <Muted className="mt-1.5 block">Add up the data-plate charge of all {outdoorCount} outdoor units.</Muted>
      ) : null}
      <label className="mt-3 block">
        <span className="mb-1.5 block text-[13px] font-medium text-ink-soft">Actual installed pipe length (m)</span>
        <input value={installed} onChange={(e) => setInstalled(e.target.value)} onBlur={() => saveField()} inputMode="decimal" className={inputClass} />
      </label>
      {diff !== null ? <Muted className="mt-1.5 block">Difference from allowance: {diff} m</Muted> : null}

      <div className="mt-5 border-t border-line pt-4">
        <label className="block">
          <span className="mb-1.5 block text-[13px] font-medium text-ink-soft">
            Actual additional refrigerant added (kg)
          </span>
          <input
            value={actualAdditional}
            onChange={(e) => setActualAdditional(e.target.value)}
            onBlur={() => saveField({ additionalMethod: "manual" })}
            inputMode="decimal"
            className={inputClass}
            placeholder="e.g. 2.00"
          />
        </label>
        <Muted className="mt-1.5 block">
          Required to complete the system — enter 0 if no extra refrigerant was added.
        </Muted>
        <div className="mt-2 flex flex-wrap gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={busy}
            onClick={() => {
              setActualAdditional("0");
              saveField({ additionalMethod: "manual", actualAdditionalKg: 0 });
            }}
          >
            None added
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => setShowCalculator((s) => !s)}
          >
            {showCalculator ? "Hide calculator" : "Calculate additional charge"}
          </Button>
        </div>

        {showCalculator ? (
          <div className="mt-3 space-y-2">
            {vrv ? (
              <Muted className="block">
                Liquid pipe only — total length of each size. Rates are from the {system.manufacturer} VRV
                installation manual where known; check them against your model.
              </Muted>
            ) : null}
            {pipeSizes.map((size) => {
              const line = lines[size];
              return (
                <div key={size} className="grid grid-cols-[1fr_1fr_1fr] items-end gap-2">
                  <span className="pb-2.5 text-[13px]">
                    {size}
                    {vrv && PIPE_MM[size] ? <span className="text-muted"> · Ø{PIPE_MM[size]}</span> : null}
                  </span>
                  <label className="block">
                    <span className="mb-1 block text-[11px] text-muted">Length (m)</span>
                    <input
                      value={line.length}
                      onChange={(e) => setLines((s) => ({ ...s, [size]: { ...s[size], length: e.target.value } }))}
                      onBlur={() => saveLine(size, lines[size])}
                      inputMode="decimal"
                      className={inputClass}
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-[11px] text-muted">kg/m{line.overridden ? " · manual" : ""}</span>
                    <input
                      value={line.rate}
                      onChange={(e) =>
                        setLines((s) => ({ ...s, [size]: { ...s[size], rate: e.target.value, overridden: true } }))
                      }
                      onBlur={() => saveLine(size, lines[size])}
                      inputMode="decimal"
                      className={inputClass}
                    />
                  </label>
                </div>
              );
            })}
            {vrv ? (
              <div className="space-y-3 border-t border-line pt-3">
                <label className="flex items-start gap-2.5 text-[14px]">
                  <input
                    type="checkbox"
                    checked={crOver100}
                    onChange={(e) => saveCr(e.target.checked)}
                    className="mt-0.5 size-5 rounded border-line-strong"
                  />
                  <span>
                    Indoor connection ratio over 100%
                    <span className="block text-[12px] text-muted">
                      +{VRV_CR_ADDER_KG_PER_OUTDOOR} kg per outdoor unit ({outdoorCount}) = {(
                        outdoorCount * VRV_CR_ADDER_KG_PER_OUTDOOR
                      ).toFixed(1)}{" "}
                      kg
                    </span>
                  </span>
                </label>
                <label className="block">
                  <span className="mb-1 block text-[13px] font-medium text-ink-soft">
                    Outdoor unit charge factors (kg)
                  </span>
                  <input
                    value={outdoorFactors}
                    onChange={(e) => setOutdoorFactors(e.target.value)}
                    onBlur={() =>
                      saveLine(VRV_CALC_KEYS.outdoorFactors, {
                        length: "1",
                        rate: outdoorFactors,
                        overridden: true,
                      })
                    }
                    inputMode="decimal"
                    className={inputClass}
                    placeholder="0"
                  />
                  <span className="mt-1 block text-[12px] text-muted">
                    From the outdoor unit table in the installation manual, added up for all outdoor units. 0 if
                    none.
                  </span>
                </label>
              </div>
            ) : null}
            <div className="flex items-center justify-between pt-2">
              <Muted>
                Calculated total: {calculatorTotal.toFixed(vrv ? 1 : 2)} kg{vrv ? " (to 0.1 kg)" : ""}
              </Muted>
              <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={useCalculatedTotal}>
                Use as actual added
              </Button>
            </div>
          </div>
        ) : null}
      </div>

      <div className="mt-5 rounded-xl bg-canvas p-3.5">
        <p className="text-[13px] text-muted">Total system charge</p>
        <p className="text-[20px] font-semibold">{totalKg.toFixed(2)} kg</p>
        {chargeWaiting ? (
          <p className="mt-0.5 text-[12px] font-medium text-progress">Saved on this phone — waiting to send.</p>
        ) : null}
      </div>

      <FormError>{error}</FormError>
      <Button size="lg" className="mt-4 w-full" disabled={busy} onClick={() => saveField()}>
        {busy ? "Saving…" : "Save charge details"}
      </Button>
    </Card>
  );
}

export function EvacuationChargePanel({
  system,
  evacuation,
  charge,
  calcLines,
  rates,
  hasFinalPhoto,
  outdoorCount = 1,
}: {
  system: AcSystem;
  evacuation: AcEvacuation;
  charge: AcCharge;
  calcLines: AcChargeCalcLine[];
  rates: AcChargeRate[];
  hasFinalPhoto: boolean;
  outdoorCount?: number;
}) {
  return (
    <div className="space-y-4">
      <EvacuationSection system={system} evacuation={evacuation} hasFinalPhoto={hasFinalPhoto} />
      <ChargeSection
        system={system}
        charge={charge}
        calcLines={calcLines}
        rates={rates}
        outdoorCount={outdoorCount}
      />
    </div>
  );
}
