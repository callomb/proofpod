"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";

import {
  addAcUnitAction,
  extractDataPlateAction,
  lookupTagrefAssetAction,
  removeAcUnitAction,
} from "@/lib/ac/actions";
import { outbox } from "@/lib/ac/outbox";
import { OFFLINE_MESSAGE, queuePhoto } from "@/lib/ac/outbox/photo";
import { assetNumberFromScan } from "@/lib/ac/domain";
import type { AcUnit } from "@/lib/ac/types";
import { Button, Card, Field, FormError, Muted, inputClass } from "../ui";
import { QrScanButton } from "./qr-scanner";

export function UnitIdentifyForm({
  unit,
  companyId,
  projectId,
  acSystemId,
  role,
  showReference,
  showLocation,
  vrv = false,
  canRemove = false,
}: {
  unit: AcUnit;
  companyId: string;
  projectId: string;
  acSystemId: string;
  role: "outdoor" | "indoor";
  showReference: boolean;
  showLocation: boolean;
  /** VRV: shows the central control address (indoor) and "Save and add another". */
  vrv?: boolean;
  /** VRV: the unit was just added and nothing is recorded on it yet. */
  canRemove?: boolean;
}) {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);

  const [reference, setReference] = useState(unit.reference ?? "");
  const [location, setLocation] = useState(unit.location ?? "");
  const [assetNumber, setAssetNumber] = useState(unit.asset_number ?? "");
  const [modelNumber, setModelNumber] = useState(unit.model_number ?? "");
  const [serialNumber, setSerialNumber] = useState(unit.serial_number ?? "");
  const [manufactureDate, setManufactureDate] = useState(unit.manufacture_date ?? "");
  const [address, setAddress] = useState(unit.address ?? "");
  const showAddress = vrv && role === "indoor";

  const [photoBusy, setPhotoBusy] = useState(false);
  const [saveBusy, setSaveBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ocrNote, setOcrNote] = useState<string | null>(null);
  const [tagNote, setTagNote] = useState<string | null>(null);

  const onScan = async (raw: string) => {
    setAssetNumber(assetNumberFromScan(raw));
    setTagNote(null);
    try {
      const found = await lookupTagrefAssetAction(raw);
      if (!found) return;
      const filled: string[] = [];
      if (found.reference && showReference) {
        setReference(found.reference);
        filled.push("reference");
      }
      if (found.area && showLocation) {
        setLocation(found.area);
        filled.push("location");
      }
      if (filled.length) setTagNote(`Filled the ${filled.join(" and ")} from the label — check before saving.`);
    } catch {
      // No signal: the asset number is still captured; the rest is typed by hand.
      setTagNote("No signal to look up the label — enter the reference and location by hand.");
    }
  };

  const onDataPlateFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setPhotoBusy(true);
    setError(null);
    setOcrNote(null);
    try {
      const photo = await queuePhoto(file, {
        companyId,
        projectId,
        folderId: acSystemId,
        lane: `unit:${unit.id}`,
        scope: acSystemId,
        record: {
          subject: role === "outdoor" ? "outdoor_data_plate" : "indoor_data_plate",
          acSystemId,
          acUnitId: unit.id,
        },
      });
      if (photo.status === "error") throw new Error(photo.error);
      if (photo.status === "queued") {
        setOcrNote("No signal — photo saved on this phone and will upload later. Enter the details below by hand.");
        return;
      }

      try {
        const extracted = await extractDataPlateAction(unit.id, photo.path, photo.mime);
        if (extracted.model || extracted.serial || extracted.manufactureDate) {
          if (extracted.model) setModelNumber(extracted.model);
          if (extracted.serial) setSerialNumber(extracted.serial);
          if (extracted.manufactureDate) setManufactureDate(extracted.manufactureDate);
          setOcrNote("Suggested from the photo — check and correct before saving.");
        } else {
          setOcrNote("Photo saved. Couldn't read the model/serial automatically — enter them below.");
        }
      } catch {
        setOcrNote("Photo saved. Couldn't read it without signal — enter the details below by hand.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setPhotoBusy(false);
    }
  };

  const save = async (then: "back" | "addAnother" = "back") => {
    setSaveBusy(true);
    setError(null);
    const res = await outbox.enqueue({
      kind: "unit",
      lane: `unit:${unit.id}`,
      scope: acSystemId,
      input: {
        unitId: unit.id,
        reference: showReference ? reference : undefined,
        location: showLocation ? location : undefined,
        assetNumber: assetNumberFromScan(assetNumber),
        modelNumber,
        serialNumber,
        manufactureDate,
        address: showAddress ? address : undefined,
      },
    });
    if (res.status === "error") {
      setSaveBusy(false);
      setError(res.error);
      return;
    }
    if (res.status === "queued" && !navigator.onLine) {
      setSaveBusy(false);
      setOcrNote("Saved on this phone. It will send when signal returns — you can go back to the system then.");
      return;
    }
    if (then === "addAnother") {
      try {
        const added = await addAcUnitAction(acSystemId, role);
        if (added.id) {
          router.push(`/projects/${projectId}/ac/${acSystemId}/units/${added.id}`);
          return;
        }
        setError(added.error ?? "Saved, but could not add the next unit.");
      } catch {
        setError(`Saved. ${OFFLINE_MESSAGE}`);
      }
      setSaveBusy(false);
      return;
    }
    setSaveBusy(false);
    router.push(`/projects/${projectId}/ac/${acSystemId}`);
  };

  const remove = async () => {
    if (!window.confirm("Remove this unit? Only do this if it was added by mistake.")) return;
    setSaveBusy(true);
    setError(null);
    try {
      const res = await removeAcUnitAction(unit.id);
      if (res.error) {
        setError(res.error);
        setSaveBusy(false);
        return;
      }
      router.push(`/projects/${projectId}/ac/${acSystemId}`);
    } catch {
      setError(OFFLINE_MESSAGE);
      setSaveBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <span className="mb-1.5 block text-[13px] font-medium text-ink-soft">Asset number</span>
        <QrScanButton onScan={onScan} label={assetNumber ? "Scan again" : "Scan QR label"} full />
        <input
          value={assetNumber}
          onChange={(e) => setAssetNumber(e.target.value)}
          className={`${inputClass} mt-2`}
          placeholder="Or enter manually"
          autoComplete="off"
        />
        {tagNote ? <p className="mt-2 text-[12px] text-muted">{tagNote}</p> : null}
      </div>

      {showReference ? (
        <Field
          label="Unit reference"
          hint={role === "outdoor" ? "e.g. OD-01" : "e.g. FCU-01"}
        >
          <input
            value={reference}
            onChange={(e) => setReference(e.target.value)}
            className={inputClass}
            placeholder={role === "outdoor" ? "OD-01" : "FCU-01"}
          />
        </Field>
      ) : null}

      {showLocation ? (
        <Field
          label="Location"
          hint={
            vrv
              ? role === "outdoor"
                ? "e.g. Roof, Plant Deck"
                : "e.g. Level 2, Office 2.04"
              : "Defaults to the area served — edit if different"
          }
        >
          <input
            value={location}
            onChange={(e) => setLocation(e.target.value)}
            className={inputClass}
          />
        </Field>
      ) : null}

      {showAddress ? (
        <Field
          label="Central control address"
          hint="Optional — the address set on the remote controller, e.g. 1-00"
        >
          <input
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            className={inputClass}
            placeholder="1-00"
            autoComplete="off"
          />
        </Field>
      ) : null}

      <Card className="p-4">
        <p className="mb-3 text-[13px] font-medium text-ink-soft">Data plate</p>

        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={onDataPlateFile}
        />
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={photoBusy}
          onClick={() => fileRef.current?.click()}
        >
          {photoBusy ? "Reading photo…" : "Photograph data plate"}
        </Button>
        {ocrNote ? <p className="mt-2 text-[12px] text-muted">{ocrNote}</p> : null}

        <div className="mt-4 space-y-4">
          <Field label="Model number">
            <input
              value={modelNumber}
              onChange={(e) => setModelNumber(e.target.value)}
              className={inputClass}
              placeholder="Enter or confirm from photo"
              autoComplete="off"
            />
          </Field>
          <Field label="Serial number">
            <input
              value={serialNumber}
              onChange={(e) => setSerialNumber(e.target.value)}
              className={inputClass}
              placeholder="Enter or confirm from photo"
              autoComplete="off"
            />
          </Field>
          <Field label="Date of manufacture" hint="Optional — only if printed on the plate">
            <input
              value={manufactureDate}
              onChange={(e) => setManufactureDate(e.target.value)}
              className={inputClass}
              placeholder="e.g. 03/2024"
              autoComplete="off"
            />
          </Field>
        </div>
        <Muted className="mt-2 block">
          Confirm or correct these before saving — nothing from the photo is saved automatically.
        </Muted>
      </Card>

      <FormError>{error}</FormError>
      <Button size="lg" className="w-full" disabled={saveBusy} onClick={() => save()}>
        {saveBusy ? "Saving…" : "Save"}
      </Button>
      {vrv && role === "indoor" ? (
        <Button
          type="button"
          variant="secondary"
          size="lg"
          className="w-full"
          disabled={saveBusy}
          onClick={() => save("addAnother")}
        >
          Save and add another indoor unit
        </Button>
      ) : null}
      {canRemove ? (
        <div className="text-center">
          <button
            type="button"
            className="text-[13px] text-muted underline underline-offset-2"
            disabled={saveBusy}
            onClick={remove}
          >
            Added by mistake? Remove this unit
          </button>
        </div>
      ) : null}
    </div>
  );
}
