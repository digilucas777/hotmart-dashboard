-- Plataforma do checkout em cada lead (ícone na lista). Mesmo critério do TrackSpeed:
-- vem do event_id da compra; aqui o robô só recebe Hotmart, então compra ou aviso
-- sem código reconhecível conta como Hotmart.
create or replace function public.track_plataforma_evento(p_event_id text) returns text
language sql immutable set search_path to 'public' as $$
  select case
    when array_length(string_to_array(coalesce(p_event_id, ''), ':'), 1) >= 3 then lower(split_part(p_event_id, ':', 2))
    when p_event_id like 'purchase:%' or p_event_id like 'refund:%' or p_event_id like 'chargeback:%' then 'hotmart'
  end
$$;

do $$
declare d text := pg_get_functiondef('public.track_leads'::regproc);
        velho text := 'coalesce(d.recuperada, false) recuperada
  from pagina p';
begin
  if position('track_plataforma_evento' in d) > 0 then raise notice 'ja aplicado'; return; end if;
  if (length(d) - length(replace(d, velho, ''))) / length(velho) <> 1 then raise exception 'trecho de ancora nao encontrado (ou repetido)'; end if;
  d := replace(d, velho, 'coalesce(d.recuperada, false) recuperada,
         coalesce(
           (select track_plataforma_evento(e.event_id) from track_events e
             where e.installation_id = (select id from inst) and e.session_id = p.lead and e.event_name = ''Purchase''
             order by e.received_at desc limit 1),
           case when p.aviso is not null or p.status in (''comprou'', ''reembolsado'') then ''hotmart'' end) plataforma
  from pagina p');
  execute d;
end $$;
