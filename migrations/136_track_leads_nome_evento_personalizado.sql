-- Evento personalizado com nome próprio (ex: BaixouPDF): o lead mostra o nome
-- do evento em vez de só "Evento personalizado".
do $$
declare d text := pg_get_functiondef('public.track_leads'::regproc);
        velho text := 'end) plataforma
  from pagina p';
begin
  if position('evento_nome' in d) > 0 then raise notice 'ja aplicado'; return; end if;
  if (length(d) - length(replace(d, velho, ''))) / length(velho) <> 1 then raise exception 'ancora nao encontrada (ou repetida)'; end if;
  d := replace(d, velho, 'end) plataforma,
         (select e.event_name from track_events e
           where e.installation_id = (select id from inst) and e.session_id = p.lead and not e.is_bot
             and e.event_name not in (''PageView'', ''ViewContent'', ''Purchase'', ''InitiateCheckout'', ''AddToCart'', ''Subscribe'', ''CompleteRegistration'', ''Lead'', ''Contact'', ''Search'',
                                      ''Abandono'', ''Recusado'', ''Iniciado'', ''Refund'', ''Chargeback'')
           order by e.received_at desc limit 1) evento_nome
  from pagina p');
  execute d;
end $$;
