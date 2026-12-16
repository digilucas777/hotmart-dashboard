-- UTMs que chegaram codificadas ("%5BIRON%5D+C1", às vezes duas vezes): desfaz.
-- Daqui pra frente o ingest já grava limpo (lib/track/utmLimpa.ts).
create or replace function public.track_limpar_utm(v text) returns text
language plpgsql immutable set search_path to 'public' as $$
declare s text := v; i int := 0; r bytea;
begin
  while s ~ '%[0-9A-Fa-f]{2}' and i < 3 loop
    s := replace(s, '+', ' ');
    select string_agg(case when y.t ~ '^%[0-9A-Fa-f]{2}$' then decode(substr(y.t, 2), 'hex') else convert_to(y.t, 'UTF8') end, ''::bytea order by x.o)
      into r
      from regexp_matches(s, '%[0-9A-Fa-f]{2}|[^%]+|%', 'g') with ordinality as x(a, o), lateral (select x.a[1] as t) y;
    begin
      s := convert_from(r, 'UTF8');
    exception when others then exit;
    end;
    i := i + 1;
  end loop;
  return s;
end $$;

update public.track_events set
  utm_source = track_limpar_utm(utm_source), utm_medium = track_limpar_utm(utm_medium),
  utm_campaign = track_limpar_utm(utm_campaign), utm_content = track_limpar_utm(utm_content),
  utm_term = track_limpar_utm(utm_term), src = track_limpar_utm(src)
where coalesce(utm_source, '') || coalesce(utm_medium, '') || coalesce(utm_campaign, '') || coalesce(utm_content, '')
      || coalesce(utm_term, '') || coalesce(src, '') ~ '%[0-9A-Fa-f]{2}';
