// Selo da plataforma do checkout (Hotmart, Stripe...) com o nome ao passar o mouse.
const PLATAFORMAS: Record<string, { nome: string; cor: string; letra?: string }> = {
  hotmart: { nome: 'Hotmart', cor: '#f04e23' },
  stripe: { nome: 'Stripe', cor: '#635bff', letra: 'S' },
  kiwify: { nome: 'Kiwify', cor: '#1eb980', letra: 'K' },
  eduzz: { nome: 'Eduzz', cor: '#e0b400', letra: 'E' },
  ticto: { nome: 'Ticto', cor: '#7b4fe0', letra: 'T' },
  cakto: { nome: 'Cakto', cor: '#1eb980', letra: 'C' },
  kirvano: { nome: 'Kirvano', cor: '#7b4fe0', letra: 'K' },
  perfectpay: { nome: 'Perfect Pay', cor: '#2a3a7a', letra: 'P' },
  monetizze: { nome: 'Monetizze', cor: '#3362d6', letra: 'M' },
  hubla: { nome: 'Hubla', cor: '#e0407a', letra: 'H' },
  braip: { nome: 'Braip', cor: '#e0b400', letra: 'B' },
  guru: { nome: 'Guru', cor: '#1ec4e0', letra: 'G' },
  lastlink: { nome: 'Lastlink', cor: '#1a1f29', letra: 'L' },
  tribopay: { nome: 'Tribopay', cor: '#3362d6', letra: 'T' },
  yampi: { nome: 'Yampi', cor: '#e0407a', letra: 'Y' },
  appmax: { nome: 'AppMax', cor: '#1eb980', letra: 'A' },
  payt: { nome: 'PayT', cor: '#1ec4e0', letra: 'P' },
  digistore24: { nome: 'Digistore24', cor: '#1f6fd6', letra: 'D' },
}

export function PlataformaIcone({ plataforma, tamanho = 18 }: { plataforma?: string | null; tamanho?: number }) {
  if (!plataforma) return null
  const p = PLATAFORMAS[plataforma] ?? { nome: plataforma.charAt(0).toUpperCase() + plataforma.slice(1), cor: '#64748b', letra: plataforma.charAt(0).toUpperCase() }
  const titulo = `Checkout: ${p.nome}`
  return (
    <span className="inline-flex shrink-0 items-center justify-center rounded-md" title={titulo} aria-label={titulo} role="img"
      style={{ width: tamanho, height: tamanho, background: p.cor, color: '#fff', fontSize: tamanho * 0.58, fontWeight: 800, lineHeight: 1 }}>
      {p.letra ?? (
        // chama (marca da Hotmart)
        <svg viewBox="0 0 24 24" width={tamanho * 0.68} height={tamanho * 0.68} fill="currentColor" aria-hidden>
          <path d="M12.6 2.2c.4 3-1.2 4.6-2.6 6.2-1.5 1.6-3 3.3-3 6.1A5.5 5.5 0 0 0 12.5 20a5.5 5.5 0 0 0 5.5-5.6c0-2.2-1-3.9-2-5.2-.2 1.3-.9 2.4-2 2.9.6-3.2-.1-7.2-1.4-9.9Zm-.4 11.2c.9 1.1 1.6 2 1.6 3a1.8 1.8 0 0 1-3.6 0c0-1.2 1-2 2-3Z" />
        </svg>
      )}
    </span>
  )
}
