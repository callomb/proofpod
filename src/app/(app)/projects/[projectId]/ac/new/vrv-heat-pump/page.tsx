import { notFound } from "next/navigation";

import { NewAcSystemForm } from "@/components/ac/new-ac-system-form";
import { BackLink } from "@/components/ui";
import { getProject } from "@/lib/data";

export const dynamic = "force-dynamic";

export default async function NewVrvSystemPage(
  props: PageProps<"/projects/[projectId]/ac/new/vrv-heat-pump">,
) {
  const { projectId } = await props.params;
  const project = await getProject(projectId);
  if (!project) notFound();

  return (
    <div>
      <div className="mb-3">
        <BackLink href={`/projects/${projectId}/ac/new`}>System type</BackLink>
      </div>
      <h1 className="mb-5 text-[24px] font-semibold tracking-tight">New VRV Heat Pump system</h1>
      <p className="-mt-3 mb-5 text-[13px] text-muted">
        2-pipe heat pump (not heat recovery). Add outdoor and indoor units as you go once it&apos;s created.
      </p>
      <NewAcSystemForm projectId={projectId} systemType="vrf" />
    </div>
  );
}
