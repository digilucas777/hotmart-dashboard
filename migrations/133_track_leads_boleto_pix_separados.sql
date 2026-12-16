-- Boleto gerado e pix gerado viram filtros separados; pendente sem boleto/pix
-- (ex: cartão em análise) vira "pendente".
create or replace function public.track_tipo_iniciado(p_detalhe text) returns text
language sql immutable set search_path to 'public' as $$
  select case
    when coalesce(p_detalhe, '') like 'preencheu o checkout%' then 'checkout'
    when f like '%pix%' then 'pix'
    when f like '%boleto%' or f like '%billet%' then 'boleto'
    else 'pendente' end
  from (select lower(replace(coalesce(p_detalhe, ''), 'boleto ou pix gerado', '')) f) x
$$;

do $$
declare f text := 'public.track_leads(uuid,timestamptz,timestamptz,text,text,integer,integer,boolean)'; d text;
  -- a 131 não aplicou (a trava achou "then 'boleto'" do mapeamento de forma de pagamento)
  a1 text := 'when r.tipo = ''Iniciado'' then ''checkout''';
  b1 text := 'when r.tipo = ''Iniciado'' then track_tipo_iniciado(r.detalhe)';
begin
  d := pg_get_functiondef(f::regprocedure);
  if position('track_tipo_iniciado' in d) > 0 then return; end if;
  if position(a1 in d) = 0 then raise exception 'trecho nao encontrado em %', f; end if;
  execute replace(d, a1, b1);
end $$;
