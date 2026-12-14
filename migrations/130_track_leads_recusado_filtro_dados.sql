-- Tabela de leads: pagamento recusado (Hotmart PURCHASE_CANCELED ou DELAYED com
-- motivo) e checkout iniciado (boleto/pix gerado), ligados à visita pelo sck,
-- com nome, e-mail, telefone e motivo, pra recuperação de venda.
-- Filtro "só com dados do cliente" (p_com_dados).
drop function if exists public.track_leads(uuid, timestamptz, timestamptz, text, text, integer, integer);

CREATE OR REPLACE FUNCTION public.track_leads(p_installation uuid, p_start timestamp with time zone, p_end timestamp with time zone, p_status text DEFAULT NULL::text, p_busca text DEFAULT NULL::text, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0, p_com_dados boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
with inst as (
  select id from track_installations where id = p_installation and user_id = (select auth.uid())
),
ev as (
  select coalesce(session_id, 'tx:' || received_at::text) as lead,
         event_name, source, received_at, fbc, capi_send_ok, geo_country
  from track_events
  where installation_id = (select id from inst) and received_at >= p_start and received_at < p_end
    and not is_bot
),
l as (
  select lead,
         min(received_at) as primeiro,
         max(received_at) as ultimo,
         case
           when bool_or(event_name = 'Purchase') then 'comprou'
           when bool_or(event_name = 'InitiateCheckout') then 'checkout'
           when bool_or(event_name = 'AddToCart') then 'carrinho'
           when bool_or(event_name = 'ViewContent') then 'engajou'
           else 'visitou'
         end as status,
         count(*) filter (where event_name = 'PageView') as paginas,
         bool_or(fbc is not null) as com_fbc,
         max(geo_country) as pais,
         max(received_at) filter (where event_name = 'InitiateCheckout') as ic_em,
         bool_or(event_name = 'Purchase' and source = 'capi' and coalesce(capi_send_ok, true)) as enviada_fb
  from ev
  group by lead
),
c as (
  select distinct on (lead) * from (
    select coalesce(e.session_id, 'tx:' || e.received_at::text) as lead, e.received_at,
           nullif(trim(coalesce(e.raw_payload->'data'->'buyer'->>'name', '')), '') as nome,
           e.raw_payload->'data'->'buyer'->>'email' as email,
           coalesce(nullif(e.raw_payload->'data'->'buyer'->>'checkout_phone', ''), e.raw_payload->'data'->'buyer'->>'phone') as telefone,
           e.raw_payload->'data'->'product'->>'name' as produto,
           coalesce(v.valor_operacional_final::text, e.raw_payload->'data'->'purchase'->'price'->>'value') as valor,
           coalesce(v.moeda, e.raw_payload->'data'->'purchase'->'price'->>'currency_value') as moeda,
           e.utm_source, e.utm_term, e.utm_medium, e.utm_campaign, e.utm_content, e.src, e.geo_city, e.url
    from track_events e
    left join public.vendas v on v.hotmart_id = e.raw_payload->'data'->'purchase'->>'transaction'
    where e.installation_id = (select id from inst) and e.event_name = 'Purchase'
      and e.received_at >= p_start and e.received_at < p_end
  ) x order by lead, received_at desc
),
prods as (
  select distinct p from (
    select raw_payload->'data'->'product'->>'id' p from track_events
    where installation_id = (select id from inst) and event_name = 'Purchase'
    union all
    select unnest(meta_purchase_product_ids)::text from track_installations where id = (select id from inst)
  ) x where p is not null
),
ab as (
  select v.id, v.data_criacao t,
         (v.hotmart_payload::jsonb)->'data'->'checkout_country'->>'iso' pais,
         (v.hotmart_payload::jsonb)->'data'->'buyer' comprador,
         v.produto
  from vendas v
  where v.status = 'abandoned'
    and v.hotmart_produto_id::text in (select p from prods)
    and v.data_criacao >= p_start + interval '25 minutes' and v.data_criacao < p_end + interval '75 minutes'
),
par as (
  select l.lead, ab.id ab_id, ab.comprador, ab.produto
  from l join ab on ab.pais = l.pais
   and ab.t between l.ic_em + interval '25 minutes' and l.ic_em + interval '75 minutes'
  where l.status = 'checkout'
),
unico as (
  select p.* from par p
  where (select count(*) from par x where x.ab_id = p.ab_id) = 1
    and (select count(*) from par x where x.lead = p.lead) = 1
),
-- Recusado / iniciado: aviso da Hotmart com o código da visita (sck).
rc_todos as (
  select (v.hotmart_payload::jsonb)->'data'->'purchase'->'origin'->>'sck' sid, v.data_criacao t,
         (v.hotmart_payload::jsonb)->'data'->'buyer' comprador, v.produto,
         case when v.status = 'cancelled' or coalesce((v.hotmart_payload::jsonb)->'data'->'purchase'->'payment'->>'refusal_reason', '') <> ''
              then 'Recusado' else 'Iniciado' end tipo,
         concat_ws(' · ',
           coalesce(nullif((v.hotmart_payload::jsonb)->'data'->'purchase'->'payment'->>'refusal_reason', ''),
                    case (v.hotmart_payload::jsonb)->>'event' when 'PURCHASE_BILLET_PRINTED' then 'boleto ou pix gerado, aguardando pagamento'
                                                              when 'PURCHASE_EXPIRED' then 'boleto ou pix venceu sem pagamento'
                                                              when 'PURCHASE_CANCELED' then 'compra cancelada ou recusada'
                                                              else 'pagamento pendente' end),
           ((v.hotmart_payload::jsonb)->'data'->'purchase'->'price'->>'currency_value') || ' ' || ((v.hotmart_payload::jsonb)->'data'->'purchase'->'price'->>'value'),
           case (v.hotmart_payload::jsonb)->'data'->'purchase'->'payment'->>'type'
             when 'CREDIT_CARD' then 'cartão' when 'PIX' then 'pix' when 'PIX_AUTOMATIC' then 'pix' when 'BILLET' then 'boleto'
             when 'PAYPAL' then 'PayPal' when 'APPLE_PAY' then 'Apple Pay' when 'GOOGLE_PAY' then 'Google Pay'
             else (v.hotmart_payload::jsonb)->'data'->'purchase'->'payment'->>'type' end) detalhe
  from vendas v
  where v.status in ('cancelled', 'pending')
    and v.data_criacao >= p_start and v.data_criacao < p_end + interval '1 day'
    and (v.hotmart_payload::jsonb)->'data'->'purchase'->'origin'->>'sck' is not null
),
rc as (
  select distinct on (r.sid) r.* from rc_todos r join l on l.lead = r.sid
  order by r.sid, (r.tipo = 'Recusado') desc, r.t desc
),
base as (
  -- abandono só quando a Hotmart avisou e o aviso ligou com a visita
  select l.lead, l.primeiro, l.ultimo,
         case when l.status = 'comprou' then 'comprou'
              when r.tipo = 'Recusado' then 'recusado'
              when u.lead is not null then 'abandonou'
              when r.tipo = 'Iniciado' then 'checkout'
              else l.status end as status,
         l.paginas, l.com_fbc, l.pais, l.ic_em, l.enviada_fb,
         coalesce(c.nome, nullif(trim(coalesce(r.comprador->>'name', '')), ''), nullif(trim(coalesce(u.comprador->>'name', '')), '')) as nome,
         coalesce(c.email, r.comprador->>'email', u.comprador->>'email') as email,
         coalesce(c.telefone, nullif(r.comprador->>'checkout_phone', ''), r.comprador->>'phone', nullif(u.comprador->>'checkout_phone', ''), u.comprador->>'phone') as telefone,
         coalesce(c.produto, r.produto, u.produto) as produto,
         c.valor, c.moeda,
         (c.lead is null and (u.lead is not null or r.sid is not null)) as dados_abandono,
         case when l.status = 'comprou' then null when r.tipo = 'Recusado' then 'Recusado' when u.lead is not null then 'Abandono' else r.tipo end as aviso,
         case when l.status = 'comprou' then null when r.tipo = 'Recusado' or u.lead is null then r.detalhe end as detalhe
  from l left join c on c.lead = l.lead
         left join unico u on u.lead = l.lead
         left join rc r on r.sid = l.lead
),
base_f as (
  select * from base
  where not coalesce(p_com_dados, false) or coalesce(nome, email, telefone) is not null
),
busca as (
  select distinct coalesce(session_id, 'tx:' || received_at::text) as lead
  from track_events
  where coalesce(p_busca, '') <> ''
    and installation_id = (select id from inst) and received_at >= p_start and received_at < p_end and not is_bot
    and concat_ws(' ', utm_campaign, utm_content, utm_medium, utm_term, src, geo_city) ilike '%' || p_busca || '%'
),
filtrado as (
  select * from base_f
  where (p_status is null or status = p_status)
    and (coalesce(p_busca, '') = ''
         or lead in (select lead from busca)
         or concat_ws(' ', nome, email, telefone, produto, detalhe) ilike '%' || p_busca || '%')
),
pagina as (
  select * from filtrado order by ultimo desc
  limit least(greatest(p_limit, 1), 200) offset greatest(p_offset, 0)
),
det as (
  select e.session_id as lead,
         max(e.utm_source) utm_source, max(e.utm_term) utm_term, max(e.utm_medium) utm_medium,
         max(e.utm_campaign) utm_campaign, max(e.utm_content) utm_content, max(e.src) src,
         max(e.geo_city) cidade,
         bool_or(e.recuperada_de is not null) recuperada,
         min(e.url) filter (where e.event_name = 'PageView') pagina
  from track_events e
  where e.session_id in (select lead from pagina)
    and e.installation_id = (select id from inst) and e.received_at >= p_start and e.received_at < p_end and not e.is_bot
  group by e.session_id
),
pags as (
  select lead, jsonb_agg(u order by t) lista from (
    select e.session_id lead, split_part(split_part(e.url, '?', 1), '#', 1) u, min(e.received_at) t
    from track_events e
    where e.session_id in (select lead from pagina) and e.event_name = 'PageView' and e.url is not null
      and e.installation_id = (select id from inst) and e.received_at >= p_start and e.received_at < p_end and not e.is_bot
    group by 1, 2
  ) x group by lead
),
cmp as (
  select lead, jsonb_agg(jsonb_build_object('produto', produto, 'valor', valor, 'moeda', moeda, 'enviada', enviada, 't', t, 'src', src, 'utm_source', utm_source, 'utm_campaign', utm_campaign, 'utm_medium', utm_medium, 'utm_content', utm_content, 'utm_term', utm_term) order by t) lista
  from (
    select coalesce(e.session_id, 'tx:' || e.received_at::text) as lead, e.received_at t,
           e.raw_payload->'data'->'product'->>'name' as produto,
           coalesce(v.valor_operacional_final::text, e.raw_payload->'data'->'purchase'->'price'->>'value') as valor,
           coalesce(v.moeda, e.raw_payload->'data'->'purchase'->'price'->>'currency_value') as moeda,
           e.src, e.utm_source, e.utm_campaign, e.utm_medium, e.utm_content, e.utm_term,
           (e.source = 'capi' and coalesce(e.capi_send_ok, true)) as enviada
    from track_events e
    left join public.vendas v on v.hotmart_id = e.raw_payload->'data'->'purchase'->>'transaction'
    where e.installation_id = (select id from inst) and e.event_name = 'Purchase'
      and e.received_at >= p_start and e.received_at < p_end
  ) x
  where lead in (select lead from pagina)
  group by lead
),
saida as (
  select p.lead, p.primeiro, p.ultimo, p.status, p.paginas, p.com_fbc, p.pais, p.enviada_fb,
         p.nome, p.email, p.telefone, p.produto, p.valor, p.moeda, p.dados_abandono, p.aviso, p.detalhe,
         coalesce(d.utm_source, c.utm_source) utm_source,
         coalesce(d.utm_term, c.utm_term) utm_term,
         coalesce(d.utm_medium, c.utm_medium) utm_medium,
         coalesce(d.utm_campaign, c.utm_campaign) utm_campaign,
         coalesce(d.utm_content, c.utm_content) utm_content,
         coalesce(d.src, c.src) src,
         coalesce(d.cidade, c.geo_city) cidade,
         coalesce(d.pagina, c.url) pagina,
         coalesce(pg.lista, '[]'::jsonb) paginas_lista,
         coalesce(cm.lista, '[]'::jsonb) compras,
         coalesce(d.recuperada, false) recuperada
  from pagina p
  left join det d on d.lead = p.lead
  left join c on c.lead = p.lead
  left join pags pg on pg.lead = p.lead
  left join cmp cm on cm.lead = p.lead
)
select jsonb_build_object(
  'contagem', (select jsonb_object_agg(status, n) from (select status, count(*) n from base_f group by 1) x),
  'total', (select count(*) from filtrado),
  'leads', coalesce((select jsonb_agg(to_jsonb(s) order by s.ultimo desc) from saida s), '[]'::jsonb)
);
$function$;

revoke all on function public.track_leads(uuid, timestamptz, timestamptz, text, text, integer, integer, boolean) from public, anon;
grant execute on function public.track_leads(uuid, timestamptz, timestamptz, text, text, integer, integer, boolean) to authenticated, service_role;
