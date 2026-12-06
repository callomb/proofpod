import { notFound } from "next/navigation";

import { UnitIdentifyForm } from "@/components/ac/unit-identify-form";
import { BackLink } from "@/components/ui";
import { getAcSystem, getAcUnit, listAcPhotos } from "@/lib/ac/data";
import { isVrv, unitLabel } from "@/lib/ac/domain";

export const dynamic = "force-dynamic";

export default async function AcUnitPage(
  props: PageProps<"/projects/[projectId]/ac/[systemId]/units/[unitId]">,
) {
  const { projectId, systemId, unitId } = await props.params;
  const [system, unit, photos] = await Promise.all([
    getAcSystem(systemId),
    getAcUnit(unitId),
    listAcPhotos(systemId),
  ]);
  if (!system || !unit || system.project_id !== projectId || unit.ac_system_id !== systemId) {
    notFound();
  }

  const vrv = isVrv(system);
  const title = vrv ? unitLabel(unit) : unit.unit_role === "outdoor" ? "Outdoor unit" : "Indoor unit";
  // Mirrors remove_ac_unit: only a freshly added, empty unit (never the first
  // outdoor unit). The database re-checks temperatures and drain tests.
  const canRemove =
    vrv &&
    system.status === "in_progress" &&
    !(unit.unit_role === "outdoor" && unit.unit_index === 1) &&
    !unit.model_number &&
    !unit.serial_number &&
    !unit.asset_number &&
    !photos.some((p) => p.ac_unit_id === unit.id);

  return (
    <div>
      <div className="mb-3">
        <BackLink href={`/projects/${projectId}/ac/${systemId}`}>{system.system_ref}</BackLink>
      </div>
      <h1 className="mb-5 text-[24px] font-semibold tracking-tight">{title}</h1>
      <UnitIdentifyForm
        unit={unit}
        companyId={system.company_id}
        projectId={projectId}
        acSystemId={systemId}
        role={unit.unit_role}
        showReference
        showLocation={unit.unit_role === "indoor" || vrv}
        vrv={vrv}
        canRemove={canRemove}
      />
    </div>
  );
}
