-- Leads: um status pra cada evento possível (cadastro, lead, contato, busca,
-- assinatura, evento personalizado) e "reembolsado" quando todas as compras do
-- lead foram reembolsadas ou viraram chargeback. Filtros organizados pelo cliente.
do $$
declare f text := 'public.track_leads(uuid,timestamptz,timestamptz,text,text,integer,integer,boolean)'; d text;
  a1 text := E'           when bool_or(event_name = ''AddToCart'') then ''carrinho''\n           when bool_or(event_name = ''ViewContent'') then ''engajou''';
  b1 text := E'           when bool_or(event_name = ''AddToCart'') then ''carrinho''\n'
          || E'           when bool_or(event_name = ''Subscribe'') then ''assinou''\n'
          || E'           when bool_or(event_name = ''CompleteRegistration'') then ''cadastro''\n'
          || E'           when bool_or(event_name = ''Lead'') then ''lead''\n'
          || E'           when bool_or(event_name = ''Contact'') then ''contato''\n'
          || E'           when bool_or(event_name = ''Search'') then ''busca''\n'
          || E'           when bool_or(event_name not in (''PageView'', ''ViewContent'', ''Purchase'', ''InitiateCheckout'', ''AddToCart'', ''Subscribe'', ''CompleteRegistration'', ''Lead'', ''Contact'', ''Search'', ''Refund'', ''Chargeback'', ''Abandono'', ''Recusado'', ''Iniciado'')) then ''personalizado''\n'
          || E'           when bool_or(event_name = ''ViewContent'') then ''engajou''';
  a2 text := 'base as (';
  b2 text := E'rb as (\n'
          || E'  select coalesce(e.session_id, ''tx:'' || e.received_at::text) as lead,\n'
          || E'         bool_and(v.status in (''refunded'', ''chargeback'')) as todas\n'
          || E'  from track_events e\n'
          || E'  join public.vendas v on v.hotmart_id = e.raw_payload->''data''->''purchase''->>''transaction''\n'
          || E'  where e.installation_id = (select id from inst) and e.event_name = ''Purchase''\n'
          || E'    and e.received_at >= p_start and e.received_at < p_end\n'
          || E'  group by 1\n'
          || E'),\nbase as (';
  a3 text := 'case when l.status = ''comprou'' then ''comprou''';
  b3 text := 'case when l.status = ''comprou'' and coalesce(rb.todas, false) then ''reembolsado'' when l.status = ''comprou'' then ''comprou''';
  a4 text := E'  from l left join c on c.lead = l.lead\n         left join unico';
  b4 text := E'  from l left join c on c.lead = l.lead\n         left join rb on rb.lead = l.lead\n         left join unico';
begin
  d := pg_get_functiondef(f::regprocedure);
  if position('''reembolsado''' in d) > 0 then return; end if;
  if position(a1 in d) = 0 or position(a2 in d) = 0 or position(a3 in d) = 0 or position(a4 in d) = 0 then
    raise exception 'trecho nao encontrado em %', f;
  end if;
  d := replace(replace(replace(replace(d, a1, b1), a2, b2), a3, b3), a4, b4);
  execute d;
end $$;

-- ordem e quais filtros de leads cada usuário quer ver
create table if not exists public.track_leads_filtros (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  ordem jsonb not null default '[]'::jsonb,
  ocultos jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.track_leads_filtros enable row level security;
drop policy if exists "dono gerencia filtros de leads" on public.track_leads_filtros;
create policy "dono gerencia filtros de leads" on public.track_leads_filtros
  for all using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
notify pgrst, 'reload schema';
