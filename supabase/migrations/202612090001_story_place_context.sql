begin;

create or replace function blog.valid_story_locations(candidate jsonb, source_list jsonb)
returns boolean
language plpgsql immutable set search_path = ''
as $$
declare
  location jsonb;
  source_url text;
  latitude numeric;
  longitude numeric;
  location_key text;
  key_count integer;
  legacy_shape boolean;
  enriched_shape boolean;
  seen_locations jsonb := '{}'::jsonb;
begin
  if coalesce(pg_catalog.jsonb_typeof(candidate), '') <> 'array'
     or pg_catalog.jsonb_array_length(candidate) > 8
     or coalesce(pg_catalog.jsonb_typeof(source_list), '') <> 'array' then
    return false;
  end if;

  for location in select item.value from pg_catalog.jsonb_array_elements(candidate) as item(value) loop
    if coalesce(pg_catalog.jsonb_typeof(location), '') <> 'object' then
      return false;
    end if;

    select pg_catalog.count(*) into key_count from pg_catalog.jsonb_object_keys(location);
    legacy_shape := key_count = 5 and
      location ?& array['name', 'latitude', 'longitude', 'source_url', 'verified'];
    enriched_shape := (key_count = 7 and
        location ?& array['name', 'latitude', 'longitude', 'source_url', 'verified', 'country', 'context'])
      or (key_count = 8 and
        location ?& array['name', 'latitude', 'longitude', 'source_url', 'verified', 'country', 'context', 'region']);

    if (not legacy_shape and not enriched_shape)
       or pg_catalog.jsonb_typeof(location -> 'name') <> 'string'
       or pg_catalog.char_length(pg_catalog.btrim(location ->> 'name')) not between 1 and 120
       or pg_catalog.jsonb_typeof(location -> 'latitude') <> 'number'
       or pg_catalog.jsonb_typeof(location -> 'longitude') <> 'number'
       or pg_catalog.jsonb_typeof(location -> 'source_url') <> 'string'
       or pg_catalog.jsonb_typeof(location -> 'verified') <> 'boolean'
       or location ->> 'verified' <> 'true' then
      return false;
    end if;

    if enriched_shape and (
       pg_catalog.jsonb_typeof(location -> 'country') <> 'string'
       or pg_catalog.char_length(pg_catalog.btrim(location ->> 'country')) not between 1 and 80
       or pg_catalog.jsonb_typeof(location -> 'context') <> 'string'
       or pg_catalog.char_length(pg_catalog.btrim(location ->> 'context')) not between 1 and 320
       or (location ? 'region' and (
         pg_catalog.jsonb_typeof(location -> 'region') <> 'string'
         or pg_catalog.char_length(pg_catalog.btrim(location ->> 'region')) not between 1 and 100
       ))
    ) then
      return false;
    end if;

    latitude := (location ->> 'latitude')::numeric;
    longitude := (location ->> 'longitude')::numeric;
    source_url := location ->> 'source_url';
    if latitude not between -90 and 90
       or longitude not between -180 and 180
       or pg_catalog.char_length(source_url) not between 1 and 1200
       or source_url !~ '^https://[^/@[:space:]?#]+(/[^[:space:]]*)?$'
       or not exists (
         select 1 from pg_catalog.jsonb_array_elements(source_list) as source(value)
          where source.value ->> 'url' = source_url
       ) then
      return false;
    end if;

    location_key := pg_catalog.lower(pg_catalog.btrim(location ->> 'name')) || '|' ||
      pg_catalog.lower(pg_catalog.btrim(coalesce(location ->> 'region', ''))) || '|' ||
      pg_catalog.lower(pg_catalog.btrim(coalesce(location ->> 'country', ''))) || '|' ||
      latitude::text || '|' || longitude::text || '|' || source_url;
    if seen_locations ? location_key then
      return false;
    end if;
    seen_locations := seen_locations || pg_catalog.jsonb_build_object(location_key, true);
  end loop;
  return true;
end;
$$;

commit;
