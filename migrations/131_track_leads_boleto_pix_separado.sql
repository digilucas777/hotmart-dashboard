-- Boleto/pix gerado (aviso da Hotmart) vira status próprio nos leads ('boleto'),
-- separado do InitiateCheckout.
do $$
declare f text := 'public.track_leads(uuid,timestamptz,timestamptz,text,text,integer,integer,boolean)'; d text;
begin
  d := pg_get_functiondef(f::regprocedure);
  if position('then ''boleto''' in d) > 0 then return; end if;
  if position('when r.tipo = ''Iniciado'' then ''checkout''' in d) = 0 then
    raise exception 'trecho nao encontrado em %', f;
  end if;
  d := replace(d, 'when r.tipo = ''Iniciado'' then ''checkout''', 'when r.tipo = ''Iniciado'' then ''boleto''');
  execute d;
end $$;
