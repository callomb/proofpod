import type { AcChargeRate, AcSystemStatus, AcSystemType, AcUnit } from "./types";

// ---------------------------------------------------------------------------
// System types — "split" and "vrf" (VRV Heat Pump: 2-pipe, e.g. Daikin;
// VRV Heat Recovery will be its own type)
// have full workflows. The others exist so the data model doesn't need
// restructuring when they're built later.
// ---------------------------------------------------------------------------
export const AC_SYSTEM_TYPE_META: Record<AcSystemType, { label: string; available: boolean }> = {
  split: { label: "Split", available: true },
  twin_split: { label: "Twin Split", available: false },
  triple_split: { label: "Triple Split", available: false },
  quad_split: { label: "Quad Split", available: false },
  vrf: { label: "VRV Heat Pump", available: true },
  other: { label: "Other", available: false },
};

/**
 * Asset QR labels from tagref.co.uk encode a URL (https://tagref.co.uk/a/100108);
 * the asset number is "R" + the trailing digits (R100108). Anything else is
 * returned trimmed and untouched.
 */
export function assetNumberFromScan(raw: string): string {
  const value = raw.trim();
  const match = value.match(/^https?:\/\/(?:www\.)?tagref\.co\.uk\/a\/(\d+)\/?(?:[?#].*)?$/i);
  return match ? `R${match[1]}` : value;
}

// ---------------------------------------------------------------------------
// Manufacturers — the list is not locked; "Other" always escapes to free text.
// ---------------------------------------------------------------------------
export const MANUFACTURER_OPTIONS = [
  "Mitsubishi Electric",
  "Daikin",
  "Samsung",
  "Panasonic",
  "Other",
] as const;

// ---------------------------------------------------------------------------
// Refrigerants — GWP values are configured here, not buried in forms. "Other"
// always escapes to a free-text type + manually entered GWP.
// ---------------------------------------------------------------------------
export const REFRIGERANT_OPTIONS: { code: string; label: string; gwp: number | null }[] = [
  { code: "R32", label: "R32", gwp: 675 },
  { code: "R410A", label: "R410A", gwp: 2088 },
  { code: "Other", label: "Other", gwp: null },
];

export function gwpForRefrigerant(code: string): number | null {
  return REFRIGERANT_OPTIONS.find((r) => r.code === code)?.gwp ?? null;
}

export function refrigerantLabel(system: { refrigerant_code: string; refrigerant_other: string | null }): string {
  if (system.refrigerant_code === "Other") return system.refrigerant_other?.trim() || "Other";
  return system.refrigerant_code;
}

export function manufacturerLabel(system: { manufacturer: string; manufacturer_other: string | null }): string {
  if (system.manufacturer === "Other") return system.manufacturer_other?.trim() || "Other";
  return system.manufacturer;
}

/** Tonnes CO2 equivalent = total installed charge (kg) x GWP / 1000. */
export function tonnesCo2e(totalChargeKg: number, gwp: number): number {
  return (totalChargeKg * gwp) / 1000;
}

// ---------------------------------------------------------------------------
// Status presentation — same visual language as TEST_STATUS_META.
// ---------------------------------------------------------------------------
export const AC_SYSTEM_STATUS_META: Record<AcSystemStatus, { label: string; tone: "pass" | "progress" | "void" }> = {
  in_progress: { label: "In Progress", tone: "progress" },
  complete: { label: "Complete", tone: "pass" },
  void: { label: "Void", tone: "void" },
};

// ---------------------------------------------------------------------------
// Units
// ---------------------------------------------------------------------------
export function outdoorUnit(units: AcUnit[]): AcUnit | undefined {
  return outdoorUnits(units)[0];
}
export function outdoorUnits(units: AcUnit[]): AcUnit[] {
  return units.filter((u) => u.unit_role === "outdoor").sort((a, b) => a.unit_index - b.unit_index);
}
export function indoorUnits(units: AcUnit[]): AcUnit[] {
  return units.filter((u) => u.unit_role === "indoor").sort((a, b) => a.unit_index - b.unit_index);
}
/** A VRV can combine up to this many outdoor modules (enforced by add_ac_unit too). */
export const MAX_OUTDOOR_UNITS = 4;

export function isVrv(system: { system_type: AcSystemType }): boolean {
  return system.system_type === "vrf";
}

/**
 * How a unit is named on screens and certificates: its reference, else its
 * location, else "Indoor unit 3" / "Outdoor unit 2". With 30+ indoor units
 * on a VRV, a bare "Indoor unit" is useless.
 */
export function unitLabel(unit: Pick<AcUnit, "unit_role" | "unit_index" | "reference" | "location">): string {
  const fallback = `${unit.unit_role === "outdoor" ? "Outdoor" : "Indoor"} unit ${unit.unit_index}`;
  if (unit.unit_role === "outdoor") return unit.reference?.trim() || fallback;
  return unit.reference?.trim() || unit.location?.trim() || fallback;
}

export function unitIdentified(unit: AcUnit | undefined): boolean {
  return !!unit?.model_number && !!unit?.serial_number;
}

// ---------------------------------------------------------------------------
// Evacuation — a fixed checklist for V1. Not hard-coded into the component
// markup, so it can move to a configurable table later without a rewrite.
// ---------------------------------------------------------------------------
export const EVACUATION_CHECKLIST_ITEMS: { key: string; label: string }[] = [
  { key: "vacuum_pump_connected", label: "Vacuum pump connected to the system" },
  { key: "evacuated_to_target", label: "System evacuated to target vacuum" },
  { key: "vacuum_held", label: "Vacuum held — no rise on the decay test" },
];

// ---------------------------------------------------------------------------
// Refrigerant charge — pipe sizes for the additional-charge calculator. No
// per-metre rates are invented here; ac_charge_rates supplies those once
// real manufacturer figures are populated, and the engineer can always
// override manually in the meantime.
// ---------------------------------------------------------------------------
export const PIPE_SIZES = [
  '1/4"', '3/8"', '1/2"', '5/8"', '3/4"', '7/8"', '1 1/8"', '1 3/8"', '1 5/8"',
] as const;

/**
 * Most-specific matching rate for a pipe size, or null if none is configured yet.
 * Rates tagged with a model (e.g. Daikin "VRV") apply only to that kind of
 * system, manufacturer and refrigerant — VRV rates never leak onto a Daikin
 * split, and an R410A rate never fills a size the R32 table doesn't list.
 */
export function chargeRateFor(
  rates: AcChargeRate[],
  pipeSize: string,
  manufacturer: string,
  refrigerantCode: string,
  systemType: AcSystemType = "split",
): number | null {
  const modelKey = systemType === "vrf" ? "VRV" : null;
  const candidates = rates.filter(
    (r) =>
      r.pipe_size === pipeSize &&
      (r.model === null ||
        (r.model === modelKey && r.manufacturer === manufacturer && r.refrigerant_code === refrigerantCode)),
  );
  const score = (r: AcChargeRate) =>
    (r.model !== null ? 4 : 0) +
    (r.manufacturer === manufacturer ? 2 : 0) +
    (r.refrigerant_code === refrigerantCode ? 1 : 0);
  const withRate = candidates.filter((r) => r.kg_per_m !== null);
  if (withRate.length === 0) return null;
  withRate.sort((a, b) => score(b) - score(a));
  return withRate[0].kg_per_m;
}

// ---------------------------------------------------------------------------
// VRV additional-charge extras (Daikin installation manuals). These only help
// the engineer arrive at a figure — the record is always the actual kg added.
//   A: indoor capacity connection ratio over 100% -> +0.5 kg per outdoor unit
//      (VRV 5; VRV IV uses a table, so the engineer types it into "other").
//   B: a fixed charge factor per outdoor unit model, from the manual's table,
//      summed for combined modules.
// Stored as calculator lines with these keys so they sum with the pipe lines.
// ---------------------------------------------------------------------------
export const VRV_CR_ADDER_KG_PER_OUTDOOR = 0.5;
export const VRV_CALC_KEYS = {
  connectionRatio: "vrv_cr_over_100",
  outdoorFactors: "vrv_outdoor_factors",
} as const;
/** Liquid pipe sizes used on VRV (the calculator works on liquid pipe only). */
export const VRV_LIQUID_PIPE_SIZES = ['1/4"', '3/8"', '1/2"', '5/8"', '3/4"', '7/8"'] as const;
