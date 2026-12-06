import { notFound } from "next/navigation";

import { EvacuationChargePanel } from "@/components/ac/evacuation-charge-panel";
import { BackLink, LinkButton } from "@/components/ui";
import {
  getAcCharge,
  getAcEvacuation,
  getAcSystem,
  listAcChargeCalcLines,
  listAcChargeRates,
  listAcPhotos,
  listAcUnits,
} from "@/lib/ac/data";
import { outdoorUnits } from "@/lib/ac/domain";

export const dynamic = "force-dynamic";

export default async function AcEvacuationChargePage(
  props: PageProps<"/projects/[projectId]/ac/[systemId]/evacuation-charge">,
) {
  const { projectId, systemId } = await props.params;
  const [system, evacuation, charge, calcLines, rates, photos, units] = await Promise.all([
    getAcSystem(systemId),
    getAcEvacuation(systemId),
    getAcCharge(systemId),
    listAcChargeCalcLines(systemId),
    listAcChargeRates(),
    listAcPhotos(systemId),
    listAcUnits(systemId),
  ]);
  if (!system || system.project_id !== projectId) notFound();
  if (!evacuation || !charge) notFound();

  const hasFinalPhoto = photos.some((p) => p.subject === "evacuation_final");

  return (
    <div>
      <div className="mb-3">
        <BackLink href={`/projects/${projectId}/ac/${systemId}`}>{system.system_ref}</BackLink>
      </div>
      <h1 className="mb-5 text-[24px] font-semibold tracking-tight">Evacuation &amp; Charge</h1>
      <EvacuationChargePanel
        system={system}
        evacuation={evacuation}
        charge={charge}
        calcLines={calcLines}
        rates={rates}
        hasFinalPhoto={hasFinalPhoto}
        outdoorCount={Math.max(1, outdoorUnits(units).length)}
      />
      <LinkButton href={`/projects/${projectId}/ac/${systemId}`} size="lg" className="mt-6 w-full">
        Done — back to {system.system_ref}
      </LinkButton>
    </div>
  );
}
