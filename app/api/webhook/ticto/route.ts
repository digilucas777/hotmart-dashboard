import { createClient } from '@supabase/supabase-js'
import { after } from 'next/server'
import { NextRequest, NextResponse } from 'next/server'
import { notifySale, resolveNotifCategory, resolveProjetos } from '@/lib/push'

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
)

// Webhook v2 da Ticto: entrega via POST com corpo JSON (diferente da
// Digistore24, que manda tudo como parâmetro GET na própria URL).
// Autenticação é um campo `token` DENTRO do corpo (não header, não query
// string) — confirmado na doc oficial (webhook.ticto.dev/docs/v2). A
// plataforma só opera em BRL, não existe campo de moeda no payload.
//
// Mapeamento status -> status interno ainda não confirmado com uma venda
// real (a doc da Ticto não documenta qual valor é "a venda foi aprovada de
// verdade" além do texto "Venda Realizada" = authorized). Mesmo espírito
// defensivo da integração Digistore24: valor fora do mapeamento abaixo é
// ignorado (log + 200), nunca vira linha "pending" lixo.
const STATUS_MAP: Record<string, string> = {
  authorized: 'approved',
  refunded: 'refunded',
  chargeback: 'chargeback',
  claimed: 'disputed',
  subscription_canceled: 'cancelled',
  bank_slip_created: 'pending',
  bank_slip_delayed: 'pending',
  pix_created: 'pending',
  pix_expired: 'cancelled',
  waiting_payment: 'pending',
  abandoned_cart: 'abandoned',
  refused: 'pending',
}

const PAYMENT_METHOD_LABEL: Record<string, string> = {
  credit_card: 'CREDIT_CARD',
  pix: 'PIX',
  bank_slip: 'BILLET',
}

function roundMoney(value: number) {
  return parseFloat(value.toFixed(2))
}

// A Ticto manda "Não Informado" (texto literal) pra campo de UTM ausente em
// vez de omitir a chave — sem isso, o dashboard de origem/afiliado ficava
// poluído com esse valor como se fosse uma origem de verdade.
function cleanUtm(v: unknown): string | null {
  return typeof v === 'string' && v.trim() !== '' && v !== 'Não Informado' ? v.trim() : null
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json()

    if (!body?.token || body.token !== process.env.TICTO_WEBHOOK_TOKEN) {
      return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
    }

    const tictoStatus: string | undefined = body?.status
    const status = tictoStatus ? STATUS_MAP[tictoStatus] : undefined
    if (!status) {
      console.log(`[webhook ticto] status ignorado (sem mapeamento): ${tictoStatus}`)
      return NextResponse.json({ ok: true, ignorado: tictoStatus ?? null })
    }

    const item = body?.item ?? {}
    const order = body?.order ?? {}
    const transaction = body?.transaction ?? {}
    const customer = body?.customer ?? {}
    const producer = body?.producer ?? {}
    const tracking = body?.tracking ?? {}
    const affiliates: any[] = Array.isArray(body?.affiliates) ? body.affiliates : []
    const coproducers: any[] = Array.isArray(body?.coproducers) ? body.coproducers : []

    const productId: string | null = item?.product_id != null ? String(item.product_id) : null
    const productName: string | null = item?.product_name ?? null

    if (productId && productName) {
      await supabase.from('produtos').upsert(
        { hotmart_id: productId, nome: productName },
        { onConflict: 'hotmart_id' },
      )
    }

    // order.transaction_hash e transaction.hash são o mesmo código de
    // transação em dois lugares da doc da Ticto — order.hash é o código do
    // pedido (pode agrupar mais de uma cobrança em assinatura). Prioriza o
    // da transação pra cada cobrança virar uma linha própria, igual o
    // webhook da Hotmart já faz com purchase.transaction.
    const ticto_id: string | null =
      order?.transaction_hash || transaction?.hash || order?.hash || (order?.id != null ? String(order.id) : null)

    if (!ticto_id) {
      return NextResponse.json({
        ok: true,
        info: 'produto cadastrado, sem id de transação (order.transaction_hash/order.hash) — venda não registrada',
      })
    }

    // Todos os valores da Ticto vêm em centavos.
    const valorBruto = roundMoney(Number(order?.paid_amount ?? 0) / 100)
    const taxaPlataforma = roundMoney(Number(body?.marketplace_commission ?? 0) / 100)
    const comissaoProdutor = roundMoney(Number(producer?.amount ?? 0) / 100)
    const comissaoAfiliado = roundMoney(
      affiliates.reduce((soma, a) => soma + Number(a?.amount ?? 0), 0) / 100,
    )
    const comissaoCoprodutor = roundMoney(
      coproducers.reduce((soma, c) => soma + Number(c?.amount ?? 0), 0) / 100,
    )
    // Mesmo conceito do webhook da Hotmart/Digistore24: o "valor" que entra
    // no dashboard é o que o Lucas (produtor) efetivamente recebe, já
    // líquido da taxa da Ticto e de qualquer split de afiliado/coprodutor.
    const valorOperacionalFinal = status === 'abandoned' ? 0 : comissaoProdutor

    const forma_pagamento: string | null = body?.payment_method
      ? (PAYMENT_METHOD_LABEL[body.payment_method] ?? body.payment_method)
      : null

    const origem = cleanUtm(tracking?.utm_source) ?? cleanUtm(tracking?.src)
    const afiliado_nome: string | null = affiliates?.[0]?.name ?? null

    const oferta_codigo: string | null = item?.offer_code
      ? String(item.offer_code)
      : (item?.offer_id != null ? String(item.offer_id) : null)
    const oferta_nome: string | null = item?.offer_name ?? null

    const pais: string | null = customer?.address?.country ?? 'Brasil'

    // order_date vem sem timezone ("YYYY-MM-DD HH:MM:SS") — plataforma 100%
    // BR, por isso o -03:00 explícito (mesma convenção de horário de
    // Brasília já usada no resto do sistema, ex: get_vendas_summary).
    const dataVenda = order?.order_date
      ? new Date(`${order.order_date}-03:00`).toISOString()
      : new Date().toISOString()

    const venda = {
      ticto_id,
      hotmart_produto_id: productId,
      produto: productName,
      oferta_codigo,
      oferta_nome,
      comprador_nome: customer?.name ?? null,
      comprador_email: customer?.email ?? null,
      valor: valorOperacionalFinal,
      valor_bruto: valorBruto,
      taxa_hotmart: taxaPlataforma,
      comissao_produtor: comissaoProdutor,
      comissao_coprodutor: comissaoCoprodutor,
      comissao_afiliado: comissaoAfiliado,
      valor_operacional_final: valorOperacionalFinal,
      valor_recebido: comissaoProdutor,
      moeda: 'BRL',
      status,
      pais,
      forma_pagamento,
      ...(origem ? { origem } : {}),
      ...(afiliado_nome ? { afiliado_nome } : {}),
      hotmart_payload: body,
      data_venda: dataVenda,
    }

    const { error } = await supabase.from('vendas').upsert(venda, { onConflict: 'ticto_id' })

    if (error) {
      console.error('[webhook ticto] erro ao salvar venda:', error)
      return NextResponse.json({ error: error.message }, { status: 500 })
    }

    after(async () => {
      const { error: refreshError } = await supabase.rpc('refresh_vendas_resumo_diario_by_ticto_id', { p_ticto_id: ticto_id })
      if (refreshError) console.error('[webhook ticto] erro ao atualizar vendas_resumo_diario:', refreshError)
    })

    after(async () => {
      const { error: refreshDistinctError } = await supabase.rpc('refresh_vendas_distinct_by_ticto_id', { p_ticto_id: ticto_id })
      if (refreshDistinctError) console.error('[webhook ticto] erro ao atualizar vendas_distinct:', refreshDistinctError)
    })

    // Reaproveita a mesma lógica de notificação push da Hotmart/Digistore24
    // (lib/push.ts) — traduz o status da Ticto pro literal de evento que
    // resolveNotifCategory já entende.
    const evento =
      status === 'approved' ? 'PURCHASE_APPROVED'
      : (tictoStatus === 'bank_slip_created' || tictoStatus === 'pix_created') ? 'PURCHASE_BILLET_PRINTED'
      : tictoStatus === 'bank_slip_delayed' ? 'PURCHASE_DELAYED'
      : ''
    const categoria = resolveNotifCategory(evento, status, forma_pagamento)
    if (categoria && productId) {
      after(async () => {
        const projetos = await resolveProjetos(productId, oferta_codigo, origem, dataVenda)
        await Promise.all(projetos.map(projeto => notifySale({
          categoria,
          projetoId: projeto.id,
          projetoNome: projeto.nome,
          valor: valorOperacionalFinal,
          moeda: 'BRL',
          formaPagamento: forma_pagamento,
          hotmartId: ticto_id,
        })))
      })
    }

    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error('[webhook ticto] erro:', err)
    return NextResponse.json({ error: 'Erro interno' }, { status: 500 })
  }
}
