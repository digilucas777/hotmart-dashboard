// UTM que chega codificada ("%5BIRON%5D+C1", às vezes duas vezes, quando o link do
// anúncio foi colado já codificado): desfaz até ficar legível. Só mexe quando tem
// "%XX"; aí o "+" é espaço. Valor sem código ("MUNDO25+") fica como está.
export function limparUtm(v: string | null | undefined): string | null {
  if (v == null) return null
  let s = String(v)
  for (let i = 0; i < 3 && /%[0-9a-f]{2}/i.test(s); i++) {
    try { s = decodeURIComponent(s.replace(/\+/g, ' ')) } catch { break }
  }
  return s
}
