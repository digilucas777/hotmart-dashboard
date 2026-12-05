-- Integração Ticto (BR) — Lucas vai parar de usar a Hotmart aos poucos e já
-- começou a vender lá. Mesmo papel que digistore_id já cumpre: uma venda da
-- Ticto não tem hotmart_id, precisa de chave própria pro upsert do webhook.
-- UNIQUE normal (não parcial) numa coluna nullable — mesmo motivo já
-- documentado pra digistore_id: Postgres nunca considera dois NULL iguais,
-- então vendas da Hotmart/Digistore24 (que nunca preenchem ticto_id) não
-- conflitam entre si.
alter table vendas add column if not exists ticto_id text;
create unique index if not exists vendas_ticto_id_key on vendas (ticto_id);

-- Espelha refresh_vendas_resumo_diario_by_digistore_id (migration 066), só
-- trocando a chave de busca pra ticto_id.
create or replace function refresh_vendas_resumo_diario_by_ticto_id(p_ticto_id text)
returns void
language plpgsql
set search_path to 'public'
as $$
declare
  v_produto_id text;
  v_oferta text;
  v_data date;
begin
  select hotmart_produto_id, coalesce(oferta_codigo, ''), data_venda::date
    into v_produto_id, v_oferta, v_data
  from vendas
  where ticto_id = p_ticto_id;

  if v_produto_id is null or v_data is null then
    return;
  end if;

  delete from vendas_resumo_diario
  where hotmart_produto_id = v_produto_id
    and oferta_codigo = v_oferta
    and data = v_data;

  insert into vendas_resumo_diario (hotmart_produto_id, oferta_codigo, data, status, moeda, cnt, total)
  select hotmart_produto_id, coalesce(oferta_codigo, ''), data_venda::date, status, moeda,
         count(*), coalesce(sum(valor_operacional_final), 0)
  from vendas
  where hotmart_produto_id = v_produto_id
    and coalesce(oferta_codigo, '') = v_oferta
    and data_venda::date = v_data
  group by 1, 2, 3, 4, 5;
end;
$$;

-- Espelha refresh_vendas_distinct_by_digistore_id (migration 071), só
-- trocando a chave de busca pra ticto_id.
create or replace function refresh_vendas_distinct_by_ticto_id(p_ticto_id text)
returns void
language plpgsql
set search_path to 'public'
as $$
declare
  v_produto_id text;
  v_origem text;
  v_afiliado text;
  v_oferta_codigo text;
  v_oferta_nome text;
  v_oferta_preco numeric;
  v_oferta_moeda text;
  v_data_venda timestamptz;
begin
  select hotmart_produto_id, origem, afiliado_nome, oferta_codigo, oferta_nome, oferta_preco, oferta_moeda, data_venda
    into v_produto_id, v_origem, v_afiliado, v_oferta_codigo, v_oferta_nome, v_oferta_preco, v_oferta_moeda, v_data_venda
  from vendas
  where ticto_id = p_ticto_id;

  if v_produto_id is null then
    return;
  end if;

  if v_origem is not null then
    insert into vendas_distinct_origem (hotmart_produto_id, origem)
    values (v_produto_id, v_origem)
    on conflict (hotmart_produto_id, origem) do nothing;
  end if;

  if v_afiliado is not null and v_afiliado <> '' then
    insert into vendas_distinct_afiliado (hotmart_produto_id, afiliado_nome)
    values (v_produto_id, v_afiliado)
    on conflict (hotmart_produto_id, afiliado_nome) do nothing;
  end if;

  if v_oferta_codigo is not null then
    insert into vendas_distinct_oferta (hotmart_produto_id, oferta_codigo, oferta_nome, oferta_preco, oferta_moeda, data_venda)
    values (v_produto_id, v_oferta_codigo, v_oferta_nome, v_oferta_preco, v_oferta_moeda, v_data_venda)
    on conflict (hotmart_produto_id, oferta_codigo) do update
      set oferta_nome = excluded.oferta_nome, oferta_preco = excluded.oferta_preco,
          oferta_moeda = excluded.oferta_moeda, data_venda = excluded.data_venda
      where excluded.data_venda >= vendas_distinct_oferta.data_venda;
  end if;
end;
$$;
