-- ============================================================================
-- ProofPod — AC Commissioning: VRV Heat Pump (2-pipe) systems. The internal
-- system_type stays 'vrf'; VRV Heat Recovery (3-pipe) will be a separate type.
--
-- A VRV system is the same record as a split, with:
--   * 1–4 outdoor units (combined modules) and any number of indoor units,
--     added one at a time as the engineer goes (create_ac_system seeds only
--     the first outdoor unit for a VRV).
--   * an optional central control address per indoor unit (e.g. "1-00").
--   * a "test run completed" tick in commissioning.
--   * Daikin VRV liquid-pipe charge rates, tagged model = 'VRV' so they are
--     only offered on VRV systems and never on Daikin splits.
-- One pressure test, evacuation and charge cover the whole system, as now.
-- Run after 0001-0024.
-- ============================================================================

alter table public.ac_units add column if not exists address text;
alter table public.ac_commissioning add column if not exists test_run_completed boolean;

-- ----------------------------------------------------------------------------
-- Daikin VRV additional-charge rates (kg per metre of LIQUID pipe).
-- R32  = VRV 5 heat pump (RXYA) installation manual, section 16.3.
-- R410A = VRV IV heat pump (RYYQ/RXYQ-T) installation manual, section 14.3.
-- ----------------------------------------------------------------------------
insert into public.ac_charge_rates (pipe_size, manufacturer, refrigerant_code, model, kg_per_m)
values
  ('1/4"', 'Daikin', 'R32', 'VRV', 0.020),
  ('3/8"', 'Daikin', 'R32', 'VRV', 0.053),
  ('1/2"', 'Daikin', 'R32', 'VRV', 0.100),
  ('5/8"', 'Daikin', 'R32', 'VRV', 0.160),
  ('3/4"', 'Daikin', 'R32', 'VRV', 0.230),
  ('1/4"', 'Daikin', 'R410A', 'VRV', 0.022),
  ('3/8"', 'Daikin', 'R410A', 'VRV', 0.059),
  ('1/2"', 'Daikin', 'R410A', 'VRV', 0.120),
  ('5/8"', 'Daikin', 'R410A', 'VRV', 0.180),
  ('3/4"', 'Daikin', 'R410A', 'VRV', 0.260),
  ('7/8"', 'Daikin', 'R410A', 'VRV', 0.370)
on conflict do nothing;

-- ============================================================================
-- create_ac_system: a VRV starts with one outdoor unit and no indoor units.
-- ============================================================================
create or replace function public.create_ac_system(
  p_project_id uuid,
  p_system_ref text,
  p_area_served text,
  p_outdoor_location text,
  p_manufacturer text,
  p_refrigerant_code text,
  p_gwp numeric,
  p_manufacturer_other text default null,
  p_refrigerant_other text default null,
  p_system_type ac_system_type default 'split'
) returns public.ac_systems
language plpgsql security definer set search_path = public as $$
declare
  v_project public.projects;
  v_system public.ac_systems;
  v_indoor public.ac_units;
begin
  select * into v_project from public.projects where id = p_project_id;
  if not found then raise exception 'project not found'; end if;
  perform public.require_member(v_project.company_id);

  if not public.company_has_module(v_project.company_id, 'ac_commissioning') then
    raise exception 'AC Commissioning is not enabled for this company';
  end if;

  if coalesce(trim(p_system_ref), '') = '' then raise exception 'system reference required'; end if;
  if coalesce(trim(p_area_served), '') = '' then raise exception 'area served required'; end if;
  if coalesce(trim(p_outdoor_location), '') = '' then raise exception 'outdoor unit location required'; end if;
  if p_manufacturer = 'Other' and coalesce(trim(p_manufacturer_other), '') = '' then
    raise exception 'manufacturer name required';
  end if;
  if p_refrigerant_code = 'Other' and coalesce(trim(p_refrigerant_other), '') = '' then
    raise exception 'refrigerant type required';
  end if;

  insert into public.ac_systems (
    company_id, project_id, system_type, system_ref, area_served, outdoor_location,
    manufacturer, manufacturer_other, refrigerant_code, refrigerant_other, gwp, created_by
  ) values (
    v_project.company_id, p_project_id, coalesce(p_system_type, 'split'),
    trim(p_system_ref), trim(p_area_served), trim(p_outdoor_location),
    p_manufacturer, nullif(trim(p_manufacturer_other), ''),
    p_refrigerant_code, nullif(trim(p_refrigerant_other), ''), p_gwp,
    auth.uid()
  ) returning * into v_system;

  insert into public.ac_units (company_id, ac_system_id, unit_role, unit_index, location)
  values (v_system.company_id, v_system.id, 'outdoor', 1,
          case when v_system.system_type = 'vrf' then v_system.outdoor_location end);

  if v_system.system_type <> 'vrf' then
    insert into public.ac_units (company_id, ac_system_id, unit_role, unit_index, location)
    values (v_system.company_id, v_system.id, 'indoor', 1, v_system.area_served)
    returning * into v_indoor;
    insert into public.ac_temperature_readings (company_id, ac_system_id, ac_unit_id, mode)
    values (v_system.company_id, v_system.id, v_indoor.id, 'cooling'),
           (v_system.company_id, v_system.id, v_indoor.id, 'heating');
  end if;

  insert into public.ac_evacuations (company_id, ac_system_id)
  values (v_system.company_id, v_system.id);
  insert into public.ac_charges (company_id, ac_system_id)
  values (v_system.company_id, v_system.id);
  insert into public.ac_commissioning (company_id, ac_system_id)
  values (v_system.company_id, v_system.id);

  perform public._ac_audit(v_system.company_id, 'system_created', p_project_id, v_system.id,
    jsonb_build_object('ref', v_system.ref, 'system_ref', v_system.system_ref,
                       'system_type', v_system.system_type));
  return v_system;
end $$;

-- ============================================================================
-- add_ac_unit: add an outdoor module (max 4) or an indoor unit to a VRV.
-- ============================================================================
create or replace function public.add_ac_unit(
  p_ac_system_id uuid, p_role ac_unit_role
) returns public.ac_units
language plpgsql security definer set search_path = public as $$
declare
  v_system public.ac_systems;
  v_unit public.ac_units;
  v_next integer;
begin
  select * into v_system from public.ac_systems where id = p_ac_system_id for update;
  if not found then raise exception 'system not found'; end if;
  perform public.require_member(v_system.company_id);
  if v_system.locked or v_system.status <> 'in_progress' then raise exception 'system is locked'; end if;
  if v_system.system_type <> 'vrf' then
    raise exception 'units can only be added to a VRV system';
  end if;

  select coalesce(max(unit_index), 0) + 1 into v_next
    from public.ac_units where ac_system_id = p_ac_system_id and unit_role = p_role;

  if p_role = 'outdoor' and v_next > 4 then
    raise exception 'a system can have up to 4 outdoor units' using errcode = '22023';
  end if;

  insert into public.ac_units (company_id, ac_system_id, unit_role, unit_index, location)
  values (v_system.company_id, p_ac_system_id, p_role, v_next,
          case when p_role = 'outdoor' then v_system.outdoor_location end)
  returning * into v_unit;

  if p_role = 'indoor' then
    insert into public.ac_temperature_readings (company_id, ac_system_id, ac_unit_id, mode)
    values (v_system.company_id, p_ac_system_id, v_unit.id, 'cooling'),
           (v_system.company_id, p_ac_system_id, v_unit.id, 'heating');
  end if;

  perform public._ac_audit(v_system.company_id, 'unit_added', v_system.project_id, v_system.id,
    jsonb_build_object('unit_role', p_role, 'unit_index', v_next));
  return v_unit;
end $$;

-- ============================================================================
-- remove_ac_unit: undo an accidental "Add unit" on a VRV. Only a unit with
-- nothing recorded against it (no identification, photo, temperature or
-- drain test) can be removed, and never the first outdoor unit — so no
-- evidence is ever deleted.
-- ============================================================================
create or replace function public.remove_ac_unit(p_unit_id uuid)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_unit public.ac_units;
  v_system public.ac_systems;
begin
  select * into v_unit from public.ac_units where id = p_unit_id for update;
  if not found then raise exception 'unit not found'; end if;
  perform public.require_member(v_unit.company_id);

  select * into v_system from public.ac_systems where id = v_unit.ac_system_id;
  if v_system.locked or v_system.status <> 'in_progress' then raise exception 'system is locked'; end if;
  if v_system.system_type <> 'vrf' then raise exception 'only VRV units can be removed'; end if;
  if v_unit.unit_role = 'outdoor' and v_unit.unit_index = 1 then
    raise exception 'the first outdoor unit cannot be removed';
  end if;

  if v_unit.model_number is not null or v_unit.serial_number is not null
     or v_unit.asset_number is not null
     or exists (select 1 from public.ac_photos where ac_unit_id = p_unit_id)
     or exists (select 1 from public.ac_drain_tests where ac_unit_id = p_unit_id)
     or exists (select 1 from public.ac_temperature_readings
                 where ac_unit_id = p_unit_id and (air_on_c is not null or air_off_c is not null))
  then
    raise exception 'this unit already has details recorded, so it cannot be removed' using errcode = '22023';
  end if;

  delete from public.ac_temperature_readings where ac_unit_id = p_unit_id;
  delete from public.ac_units where id = p_unit_id;

  perform public._ac_audit(v_unit.company_id, 'unit_removed', v_system.project_id, v_system.id,
    jsonb_build_object('unit_role', v_unit.unit_role, 'unit_index', v_unit.unit_index,
                       'reference', v_unit.reference));
end $$;

-- ============================================================================
-- update_ac_unit: + optional central control address.
-- ============================================================================
drop function if exists public.update_ac_unit(uuid, text, text, text, text, text, text);

create or replace function public.update_ac_unit(
  p_unit_id uuid,
  p_reference text default null,
  p_location text default null,
  p_asset_number text default null,
  p_model_number text default null,
  p_serial_number text default null,
  p_manufacture_date text default null,
  p_address text default null
) returns public.ac_units
language plpgsql security definer set search_path = public as $$
declare
  v_unit public.ac_units;
  v_system public.ac_systems;
  v_identified boolean;
begin
  select * into v_unit from public.ac_units where id = p_unit_id for update;
  if not found then raise exception 'unit not found'; end if;
  perform public.require_member(v_unit.company_id);

  select * into v_system from public.ac_systems where id = v_unit.ac_system_id;
  if v_system.locked then raise exception 'system is locked'; end if;

  v_identified := p_model_number is not null or p_serial_number is not null;

  update public.ac_units set
    reference        = coalesce(nullif(trim(p_reference), ''), reference),
    location         = coalesce(nullif(trim(p_location), ''), location),
    asset_number     = coalesce(nullif(trim(p_asset_number), ''), asset_number),
    model_number     = coalesce(nullif(trim(p_model_number), ''), model_number),
    serial_number    = coalesce(nullif(trim(p_serial_number), ''), serial_number),
    manufacture_date = coalesce(nullif(trim(p_manufacture_date), ''), manufacture_date),
    address          = coalesce(nullif(trim(p_address), ''), address),
    confirmed_at     = case when v_identified then now() else confirmed_at end,
    confirmed_by     = case when v_identified then auth.uid() else confirmed_by end
  where id = p_unit_id
  returning * into v_unit;

  if v_identified then
    perform public._ac_audit(v_unit.company_id, 'unit_identified', v_system.project_id, v_system.id,
      jsonb_build_object('unit_role', v_unit.unit_role, 'unit_index', v_unit.unit_index));
  end if;

  return v_unit;
end $$;

-- ============================================================================
-- update_ac_commissioning: + test run completed.
-- ============================================================================
drop function if exists public.update_ac_commissioning(
  uuid, boolean, boolean, boolean, boolean, boolean, boolean,
  text, numeric, text, text, numeric, numeric, numeric, numeric, numeric, numeric
);

create or replace function public.update_ac_commissioning(
  p_ac_system_id uuid,
  p_transit_brackets_removed boolean default null,
  p_electrical_connections_tight boolean default null,
  p_local_isolator_fitted boolean default null,
  p_equipment_labelled boolean default null,
  p_covers_fixed_clean boolean default null,
  p_functional_test_satisfactory boolean default null,
  p_mcb_fuse_spec text default null,
  p_outdoor_nameplate_flc_amps numeric default null,
  p_suction_pipe_size text default null,
  p_liquid_pipe_size text default null,
  p_current_cooling_l1 numeric default null,
  p_current_cooling_l2 numeric default null,
  p_current_cooling_l3 numeric default null,
  p_current_heating_l1 numeric default null,
  p_current_heating_l2 numeric default null,
  p_current_heating_l3 numeric default null,
  p_test_run_completed boolean default null
) returns public.ac_commissioning
language plpgsql security definer set search_path = public as $$
declare
  v_system public.ac_systems;
  v_row public.ac_commissioning;
begin
  select * into v_system from public.ac_systems where id = p_ac_system_id;
  if not found then raise exception 'system not found'; end if;
  perform public.require_member(v_system.company_id);
  if v_system.locked then raise exception 'system is locked'; end if;

  update public.ac_commissioning set
    transit_brackets_removed = coalesce(p_transit_brackets_removed, transit_brackets_removed),
    electrical_connections_tight = coalesce(p_electrical_connections_tight, electrical_connections_tight),
    local_isolator_fitted = coalesce(p_local_isolator_fitted, local_isolator_fitted),
    equipment_labelled = coalesce(p_equipment_labelled, equipment_labelled),
    covers_fixed_clean = coalesce(p_covers_fixed_clean, covers_fixed_clean),
    functional_test_satisfactory = coalesce(p_functional_test_satisfactory, functional_test_satisfactory),
    mcb_fuse_spec = coalesce(nullif(trim(p_mcb_fuse_spec), ''), mcb_fuse_spec),
    outdoor_nameplate_flc_amps = coalesce(p_outdoor_nameplate_flc_amps, outdoor_nameplate_flc_amps),
    suction_pipe_size = coalesce(nullif(trim(p_suction_pipe_size), ''), suction_pipe_size),
    liquid_pipe_size = coalesce(nullif(trim(p_liquid_pipe_size), ''), liquid_pipe_size),
    current_cooling_l1 = coalesce(p_current_cooling_l1, current_cooling_l1),
    current_cooling_l2 = coalesce(p_current_cooling_l2, current_cooling_l2),
    current_cooling_l3 = coalesce(p_current_cooling_l3, current_cooling_l3),
    current_heating_l1 = coalesce(p_current_heating_l1, current_heating_l1),
    current_heating_l2 = coalesce(p_current_heating_l2, current_heating_l2),
    current_heating_l3 = coalesce(p_current_heating_l3, current_heating_l3),
    test_run_completed = coalesce(p_test_run_completed, test_run_completed)
  where ac_system_id = p_ac_system_id
  returning * into v_row;
  if not found then raise exception 'commissioning record not found'; end if;

  return v_row;
end $$;

-- ============================================================================
-- complete_ac_system: every outdoor unit identified; a VRV needs at least one
-- indoor unit and the test run ticked. Otherwise as 0020.
-- ============================================================================
create or replace function public.complete_ac_system(
  p_ac_system_id uuid,
  p_signature_path text,
  p_witness_name text default null,
  p_witness_signature_path text default null
)
returns public.ac_systems
language plpgsql security definer set search_path = public as $$
declare
  v_system public.ac_systems;
  v_missing text[] := '{}';
  v_outdoor record;
  v_indoor record;
  v_indoor_label text;
  v_latest_pt public.ac_pressure_tests;
  v_evac public.ac_evacuations;
  v_charge public.ac_charges;
  v_comm public.ac_commissioning;
begin
  select * into v_system from public.ac_systems where id = p_ac_system_id for update;
  if not found then raise exception 'system not found'; end if;
  perform public.require_member(v_system.company_id);
  if v_system.locked then raise exception 'system is already complete'; end if;

  if nullif(trim(p_signature_path), '') is null then
    raise exception 'the engineer signature is required to complete the system' using errcode = '22023';
  end if;
  if p_signature_path not like v_system.company_id::text || '/%' then
    raise exception 'invalid signature path' using errcode = '22023';
  end if;
  if (nullif(trim(p_witness_name), '') is null) <> (nullif(trim(p_witness_signature_path), '') is null) then
    raise exception 'a witness needs both a name and a signature' using errcode = '22023';
  end if;
  if p_witness_signature_path is not null and p_witness_signature_path not like v_system.company_id::text || '/%' then
    raise exception 'invalid witness signature path' using errcode = '22023';
  end if;

  for v_outdoor in
    select * from public.ac_units where ac_system_id = p_ac_system_id and unit_role = 'outdoor'
     order by unit_index
  loop
    if v_outdoor.model_number is null or v_outdoor.serial_number is null then
      v_missing := v_missing || ('Outdoor unit identification ('
        || coalesce(v_outdoor.reference, 'outdoor unit ' || v_outdoor.unit_index) || ')');
    end if;
  end loop;

  if v_system.system_type = 'vrf' and not exists (
    select 1 from public.ac_units where ac_system_id = p_ac_system_id and unit_role = 'indoor'
  ) then
    v_missing := v_missing || 'At least one indoor unit';
  end if;

  for v_indoor in
    select * from public.ac_units where ac_system_id = p_ac_system_id and unit_role = 'indoor'
     order by unit_index
  loop
    v_indoor_label := coalesce(v_indoor.reference, v_indoor.location, 'indoor unit ' || v_indoor.unit_index);
    if v_indoor.model_number is null or v_indoor.serial_number is null then
      v_missing := v_missing || ('Indoor unit identification (' || v_indoor_label || ')');
    end if;

    if not exists (
      select 1 from public.ac_temperature_readings
       where ac_unit_id = v_indoor.id and mode = 'cooling' and air_on_c is not null and air_off_c is not null
    ) then
      v_missing := v_missing || ('Cooling temperatures (' || v_indoor_label || ')');
    end if;
    if not exists (
      select 1 from public.ac_temperature_readings
       where ac_unit_id = v_indoor.id and mode = 'heating' and air_on_c is not null and air_off_c is not null
    ) then
      v_missing := v_missing || ('Heating temperatures (' || v_indoor_label || ')');
    end if;

    if not exists (select 1 from public.ac_drain_tests where ac_unit_id = v_indoor.id) then
      v_missing := v_missing || ('Drain test (' || v_indoor_label || ')');
    end if;
  end loop;

  select * into v_latest_pt from public.ac_pressure_tests
   where ac_system_id = p_ac_system_id order by attempt_no desc limit 1;
  if v_latest_pt.id is null or v_latest_pt.status <> 'passed' then
    v_missing := v_missing || 'Pressure test (passed)';
  end if;

  select * into v_evac from public.ac_evacuations where ac_system_id = p_ac_system_id;
  if v_evac.completed_at is null then
    v_missing := v_missing || 'Evacuation';
  end if;

  select * into v_charge from public.ac_charges where ac_system_id = p_ac_system_id;
  if v_charge.factory_charge_kg is null or v_charge.actual_additional_kg is null then
    v_missing := v_missing || 'Refrigerant charge';
  end if;

  select * into v_comm from public.ac_commissioning where ac_system_id = p_ac_system_id;
  if v_comm.transit_brackets_removed is null or v_comm.electrical_connections_tight is null
     or v_comm.local_isolator_fitted is null or v_comm.equipment_labelled is null
     or v_comm.covers_fixed_clean is null or v_comm.functional_test_satisfactory is null
     or v_comm.mcb_fuse_spec is null or v_comm.outdoor_nameplate_flc_amps is null
     or v_comm.suction_pipe_size is null or v_comm.liquid_pipe_size is null
     or (v_system.system_type = 'vrf' and v_comm.test_run_completed is null)
  then
    v_missing := v_missing || 'Commissioning checks';
  end if;

  if array_length(v_missing, 1) > 0 then
    raise exception '% item(s) still required: %', array_length(v_missing, 1), array_to_string(v_missing, '; ')
      using errcode = '22023';
  end if;

  update public.ac_systems set
    status = 'complete', locked = true, completed_at = now(), completed_by = auth.uid(),
    engineer_signature_path = trim(p_signature_path),
    witness_name = nullif(trim(p_witness_name), ''),
    witness_signature_path = nullif(trim(p_witness_signature_path), '')
  where id = p_ac_system_id
  returning * into v_system;

  perform public._ac_audit(v_system.company_id, 'system_completed', v_system.project_id, v_system.id,
    jsonb_build_object('witnessed', p_witness_signature_path is not null));
  return v_system;
end $$;

grant execute on function
  public.add_ac_unit(uuid, ac_unit_role),
  public.remove_ac_unit(uuid),
  public.update_ac_unit(uuid, text, text, text, text, text, text, text),
  public.update_ac_commissioning(
    uuid, boolean, boolean, boolean, boolean, boolean, boolean,
    text, numeric, text, text, numeric, numeric, numeric, numeric, numeric, numeric, boolean
  ),
  public.complete_ac_system(uuid, text, text, text)
to authenticated;

-- ============================================================================
-- issue_ac_certificate: freeze each unit's central control address and the
-- VRV test-run tick into the snapshot. Otherwise as 0020.
-- ============================================================================
create or replace function public.issue_ac_certificate(
  p_ac_system_id uuid, p_doc_type ac_doc_type
) returns public.ac_certificates
language plpgsql security definer set search_path = public as $$
declare
  v_system public.ac_systems;
  v_company public.companies;
  v_project public.projects;
  v_settings public.ac_project_settings;
  v_outdoor public.ac_units;
  v_units jsonb;
  v_latest_pt public.ac_pressure_tests;
  v_pt_stages jsonb;
  v_evac public.ac_evacuations;
  v_evac_photo jsonb;
  v_charge public.ac_charges;
  v_comm public.ac_commissioning;
  v_temps jsonb;
  v_drains jsonb;
  v_completed_by_name text;
  v_snapshot jsonb;
  v_cert public.ac_certificates;
begin
  select * into v_system from public.ac_systems where id = p_ac_system_id;
  if not found then raise exception 'system not found'; end if;
  perform public.require_admin(v_system.company_id);

  select * into v_company from public.companies where id = v_system.company_id;
  select * into v_project from public.projects where id = v_system.project_id;
  select * into v_settings from public.ac_project_settings where project_id = v_system.project_id;

  -- --- doc-type preconditions: only certify what actually happened --------
  if p_doc_type = 'pressure_test' then
    select * into v_latest_pt from public.ac_pressure_tests
     where ac_system_id = p_ac_system_id order by attempt_no desc limit 1;
    if v_latest_pt.id is null or v_latest_pt.status <> 'passed' then
      raise exception 'the pressure test has not passed yet';
    end if;
  elsif p_doc_type = 'drain_test' then
    if exists (
      select 1 from public.ac_units u
      where u.ac_system_id = p_ac_system_id and u.unit_role = 'indoor'
        and not exists (
          select 1 from public.ac_drain_tests d
           where d.ac_unit_id = u.id and d.result = 'passed'
           order by d.tested_at desc limit 1
        )
    ) then
      raise exception 'every indoor unit needs a passed drain test first';
    end if;
  else
    if v_system.status <> 'complete' then
      raise exception 'the system must be marked complete first';
    end if;
  end if;

  -- --- shared building blocks ------------------------------------------
  select * into v_outdoor from public.ac_units where ac_system_id = p_ac_system_id and unit_role = 'outdoor'
   order by unit_index limit 1;

  select jsonb_agg(jsonb_build_object(
    'id', u.id, 'unit_role', u.unit_role, 'reference', u.reference, 'location', u.location,
    'asset_number', u.asset_number, 'model_number', u.model_number, 'serial_number', u.serial_number,
    'manufacture_date', u.manufacture_date, 'address', u.address, 'unit_index', u.unit_index
  ) order by u.unit_role desc, u.unit_index) into v_units
  from public.ac_units u where u.ac_system_id = p_ac_system_id;

  select * into v_latest_pt from public.ac_pressure_tests
   where ac_system_id = p_ac_system_id order by attempt_no desc limit 1;

  select jsonb_agg(jsonb_build_object(
    'stage_no', s.stage_no,
    'target_pressure_bar', s.target_pressure_bar,
    'target_duration_min', s.target_duration_min,
    'requires_photo', s.requires_photo,
    'status', s.status,
    'started_at', s.started_at,
    'completed_at', s.completed_at,
    'photos', (
      select jsonb_agg(jsonb_build_object(
        'subject', p.subject, 'storage_path', p.storage_path, 'taken_at', p.taken_at,
        'taken_by_name', pr.full_name
      ))
      from public.ac_photos p
      left join public.profiles pr on pr.id = p.taken_by
      where p.ac_pressure_test_id = v_latest_pt.id and p.stage_no = s.stage_no
    )
  ) order by s.stage_no) into v_pt_stages
  from public.ac_pressure_test_stages s
  where s.ac_pressure_test_id = v_latest_pt.id;

  select * into v_evac from public.ac_evacuations where ac_system_id = p_ac_system_id;
  select jsonb_build_object(
    'storage_path', p.storage_path, 'taken_at', p.taken_at, 'taken_by_name', pr.full_name
  ) into v_evac_photo
  from public.ac_photos p
  left join public.profiles pr on pr.id = p.taken_by
  where p.ac_system_id = p_ac_system_id and p.subject = 'evacuation_final'
  order by p.taken_at desc limit 1;

  select * into v_charge from public.ac_charges where ac_system_id = p_ac_system_id;
  select * into v_comm from public.ac_commissioning where ac_system_id = p_ac_system_id;

  select jsonb_agg(jsonb_build_object(
    'ac_unit_id', t.ac_unit_id, 'mode', t.mode, 'air_on_c', t.air_on_c, 'air_off_c', t.air_off_c,
    'recorded_at', t.recorded_at
  )) into v_temps
  from public.ac_temperature_readings t where t.ac_system_id = p_ac_system_id;

  select jsonb_agg(latest) into v_drains from (
    select distinct on (d.ac_unit_id) d.ac_unit_id, d.drain_type, d.pump_model,
      d.water_added_litres, d.result, d.tested_at
    from public.ac_drain_tests d
    join public.ac_units u on u.id = d.ac_unit_id
    where u.ac_system_id = p_ac_system_id
    order by d.ac_unit_id, d.tested_at desc
  ) latest;

  select full_name into v_completed_by_name from public.profiles where id = v_system.completed_by;

  v_snapshot := jsonb_build_object(
    'company', jsonb_build_object(
      'name', v_company.name, 'address_line1', v_company.address_line1,
      'address_line2', v_company.address_line2, 'city', v_company.city,
      'postcode', v_company.postcode, 'phone', v_company.phone, 'logo_path', v_company.logo_path
    ),
    'project', jsonb_build_object(
      'name', v_project.name, 'project_number', v_project.project_number,
      'client_name', v_project.client_name, 'site_address', v_project.site_address,
      'plant_operator', v_settings.plant_operator, 'operator_contact', v_settings.operator_contact
    ),
    'system', jsonb_build_object(
      'ref', v_system.ref, 'system_ref', v_system.system_ref, 'system_type', v_system.system_type,
      'area_served', v_system.area_served, 'outdoor_location', v_system.outdoor_location,
      'manufacturer', coalesce(v_system.manufacturer_other, v_system.manufacturer),
      'refrigerant', coalesce(v_system.refrigerant_other, v_system.refrigerant_code),
      'gwp', v_system.gwp
    ),
    'units', coalesce(v_units, '[]'::jsonb),
    'pressure_test', case when v_latest_pt.id is null then null else jsonb_build_object(
      'attempt_no', v_latest_pt.attempt_no, 'status', v_latest_pt.status,
      'result_at', v_latest_pt.result_at,
      'stages', coalesce(v_pt_stages, '[]'::jsonb)
    ) end,
    'evacuation', case when v_evac.id is null then null else jsonb_build_object(
      'checklist', v_evac.checklist, 'completed_at', v_evac.completed_at, 'photo', v_evac_photo
    ) end,
    'charge', case when v_charge.id is null then null else jsonb_build_object(
      'factory_charge_kg', v_charge.factory_charge_kg,
      'factory_pipe_allowance_m', v_charge.factory_pipe_allowance_m,
      'installed_pipe_length_m', v_charge.installed_pipe_length_m,
      'actual_additional_kg', v_charge.actual_additional_kg,
      'total_charge_kg', v_charge.total_charge_kg,
      'gwp', v_system.gwp,
      'tonnes_co2e', round(v_charge.total_charge_kg * v_system.gwp / 1000, 3)
    ) end,
    'commissioning', case when v_comm.id is null then null else jsonb_build_object(
      'transit_brackets_removed', v_comm.transit_brackets_removed,
      'electrical_connections_tight', v_comm.electrical_connections_tight,
      'local_isolator_fitted', v_comm.local_isolator_fitted,
      'equipment_labelled', v_comm.equipment_labelled,
      'covers_fixed_clean', v_comm.covers_fixed_clean,
      'functional_test_satisfactory', v_comm.functional_test_satisfactory,
      'mcb_fuse_spec', v_comm.mcb_fuse_spec, 'outdoor_nameplate_flc_amps', v_comm.outdoor_nameplate_flc_amps,
      'suction_pipe_size', v_comm.suction_pipe_size, 'liquid_pipe_size', v_comm.liquid_pipe_size,
      'test_run_completed', v_comm.test_run_completed,
      'current_cooling', jsonb_build_array(v_comm.current_cooling_l1, v_comm.current_cooling_l2, v_comm.current_cooling_l3),
      'current_heating', jsonb_build_array(v_comm.current_heating_l1, v_comm.current_heating_l2, v_comm.current_heating_l3)
    ) end,
    'temperatures', coalesce(v_temps, '[]'::jsonb),
    'drain_tests', coalesce(v_drains, '[]'::jsonb),
    'completed_at', v_system.completed_at,
    'completed_by_name', v_completed_by_name,
    'engineer_signature_path', v_system.engineer_signature_path,
    'witness', case when v_system.witness_signature_path is null then null else jsonb_build_object(
      'name', v_system.witness_name, 'signature_path', v_system.witness_signature_path
    ) end,
    'issued_at', now()
  );

  insert into public.ac_certificates (company_id, project_id, ac_system_id, doc_type, snapshot, issued_by)
  values (v_system.company_id, v_system.project_id, p_ac_system_id, p_doc_type, v_snapshot, auth.uid())
  returning * into v_cert;

  perform public._ac_audit(v_system.company_id, 'certificate_issued', v_system.project_id, v_system.id,
    jsonb_build_object('doc_type', p_doc_type, 'number', v_cert.number));
  return v_cert;
end $$;
