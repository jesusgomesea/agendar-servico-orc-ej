// Regras do orçamento: cálculo, sinal, texto do WhatsApp e leitura do texto colado.
//
// É o arquivo mais importante do projeto. O mesmo código roda nos dois lados:
//  - no montador público, para mostrar o valor e montar a mensagem;
//  - no painel, para ler a mensagem colada e RECALCULAR o valor pela tabela.
//
// Por que recalcular no painel em vez de confiar no total escrito? O cliente pode
// editar a mensagem no WhatsApp antes de enviar. Por isso a mensagem leva uma
// linha "[ref …]" com a escolha do cliente codificada (pacote, quantidades, data).
// O painel lê essa linha, refaz a conta com o catálogo e avisa se o total escrito
// não bate. As linhas legíveis (Cliente, Local…) servem só para os dados pessoais.

import { prazoPorFotos, type Catalogo, type CategoriaId, type OpcaoDeslocamento, type Personalizado, type PrecoFoto } from "./catalogo";
import { dataBR, dataBRparaIso, dataIsoValida, duracaoTexto, lerMoeda, moeda, somarDias } from "./formato";

export type ModoAuxiliarId = "com" | "sem";

/** O que o cliente escolheu no montador. Quantidades zeradas = item não escolhido. */
export interface Selecao {
  categoria: CategoriaId;
  pacoteId: string | null;
  horasExtras: number;
  fotosExtras: number;
  /** Pacote Personalizado: minutos de cobertura e fotos editadas escolhidas pelo cliente. */
  minutosPersonalizado: number;
  fotosPersonalizado: number;
  /** Só de orçamentos antigos ("Edição de fotos" e retoque pesado saíram na tabela v4). */
  edicoes: number;
  retoques: number;
  /** "padrao" = prazo padrão do pacote; senão, id de uma entrega expressa. */
  entregaId: string;
  deslocamentoId: string;
  diariasAuxiliar: number;
  modoAuxiliar: ModoAuxiliarId;
}

export interface DadosCliente {
  nome: string;
  telefone: string;
  local: string;
  /** "AAAA-MM-DD" ou "" quando o cliente ainda não sabe a data. */
  data: string;
  /** "HH:MM" ou "". */
  horario: string;
  observacoes: string;
}

/**
 * fixo       → entra no total;
 * aPartirDe  → entra no total, mas o valor real pode ser maior (hoje sem uso; mantido para orçamentos antigos);
 * aCombinar  → não entra no total, é definido na conversa (deslocamento acima de 30 km).
 */
export type TipoLinha = "fixo" | "aPartirDe" | "aCombinar";

export interface Linha {
  descricao: string;
  quantidade: number;
  unitario: number;
  valor: number;
  tipo: TipoLinha;
  /** Entrega e deslocamento: na mensagem saem nas linhas próprias, não na lista de itens. */
  grupo?: "entrega" | "deslocamento";
}

export interface Calculo {
  linhas: Linha[];
  total: number;
  /** Verdadeiro quando há item "a partir de" ou "a combinar": o total é um mínimo. */
  totalEhMinimo: boolean;
  /** Motivos que impedem enviar (ex.: falta escolher o pacote). Vazio = pode enviar. */
  pendencias: string[];
  /** Sinal para reservar a data (`sinalPercentual` do total, arredondado para cima). */
  sinal: number;
  /** Total menos o sinal: pago até o dia do ensaio ou evento. */
  restante: number;
}

export function selecaoVazia(categoria: CategoriaId = "ensaio"): Selecao {
  return {
    categoria,
    pacoteId: null,
    horasExtras: 0,
    fotosExtras: 0,
    minutosPersonalizado: 0,
    fotosPersonalizado: 0,
    edicoes: 0,
    retoques: 0,
    entregaId: "padrao",
    deslocamentoId: "ate10",
    diariasAuxiliar: 1,
    modoAuxiliar: "com",
  };
}

/** Preço unitário da foto editada: o de volume vale para TODAS quando a quantidade atinge o mínimo. */
export function precoFoto(qtd: number, tabela: PrecoFoto | undefined): number {
  if (!tabela) return 0;
  return qtd >= tabela.volumeMin ? tabela.precoVolume : tabela.preco;
}

/**
 * Horas de cobertura aceitas no Personalizado para a quantidade de fotos:
 * abaixo do limite, só a 1h gratuita; no limite, pode acrescentar horas;
 * acima dele, precisa de pelo menos `horasMinAcima`.
 */
export function horasPersonalizado(fotos: number, regra: Personalizado): { min: number; max: number } {
  if (fotos < regra.limiteFotos) return { min: regra.horasGratis, max: regra.horasGratis };
  if (fotos === regra.limiteFotos) return { min: regra.horasGratis, max: regra.horasMax };
  return { min: Math.max(regra.horasGratis, regra.horasMinAcima), max: regra.horasMax };
}

/**
 * Valor do tempo de cobertura do Personalizado: as horas gratuitas não entram;
 * o resto é proporcional ao valor da hora (orçamentos da v5 usavam minutos quebrados).
 */
export function valorCobertura(minutos: number, regra: Personalizado): number {
  const cobrados = Math.max(0, minutos - regra.horasGratis * 60);
  return Math.round((cobrados * regra.valorHora * 100) / 60) / 100;
}

/** O pacote escolhido é o Personalizado? */
export function ehPersonalizado(sel: Selecao, cat: Catalogo): boolean {
  return !!cat.pacotes.find((p) => p.id === sel.pacoteId)?.personalizado;
}

/** O deslocamento conta nesta seleção? (sessão de fotos, ou auxiliar sem transporte). */
export function cobraDeslocamento(sel: Selecao, cat: Catalogo): boolean {
  if (sel.categoria === "ensaio" || sel.categoria === "evento") return true;
  if (sel.categoria !== "auxiliar") return false;
  return !!cat.auxiliar.modos.find((m) => m.id === sel.modoAuxiliar)?.cobraDeslocamento;
}

/** Prazo de entrega escolhido: o padrão do pacote (ou do Personalizado, pelas fotos) ou uma expressa. */
export function prazoEntrega(sel: Selecao, cat: Catalogo): { nome: string; detalhe: string; preco: number } | null {
  const pacote = cat.pacotes.find((p) => p.id === sel.pacoteId);
  if (!pacote) return null;
  if (sel.entregaId === "padrao") {
    const detalhe = pacote.personalizado ? prazoPorFotos(sel.fotosPersonalizado, cat) : pacote.prazo;
    return { nome: "Prazo padrão", detalhe, preco: 0 };
  }
  const e = cat.entregas.find((x) => x.id === sel.entregaId);
  return e ? { nome: e.nome, detalhe: e.detalhe, preco: e.preco } : null;
}

function textoDeslocamento(d: OpcaoDeslocamento): string {
  return d.aCombinar ? "a combinar" : d.preco ? moeda(d.preco) : "sem custo";
}

export function calcular(selecaoBruta: Selecao, cat: Catalogo): Calculo {
  const sel = normalizarSelecao(selecaoBruta, cat);
  const linhas: Linha[] = [];
  const pendencias: string[] = [];
  const categoria = cat.categorias.find((c) => c.id === sel.categoria);
  if (!categoria) {
    return { linhas, total: 0, totalEhMinimo: false, pendencias: ["Categoria desconhecida."], sinal: 0, restante: 0 };
  }

  const add = (descricao: string, quantidade: number, unitario: number, tipo: TipoLinha = "fixo", grupo?: Linha["grupo"]) => {
    if (quantidade <= 0) return;
    linhas.push({ descricao, quantidade, unitario, valor: quantidade * unitario, tipo, ...(grupo ? { grupo } : {}) });
  };

  if (categoria.temSessao) {
    // Pacote fora do montador (legado ou desativado) ainda é aceito: o painel
    // precisa ler orçamentos antigos. Quem esconde é o montador.
    const pacote = cat.pacotes.find((p) => p.id === sel.pacoteId && p.categoria === categoria.id);
    if (!pacote) {
      pendencias.push("Escolha um pacote.");
    } else if (pacote.personalizado && categoria.personalizado) {
      const regra = categoria.personalizado;
      const faixa = horasPersonalizado(sel.fotosPersonalizado, regra);
      if (sel.fotosPersonalizado < regra.fotosMin) pendencias.push(`Personalizado: mínimo de ${regra.fotosMin} fotos.`);
      if (sel.minutosPersonalizado < faixa.min * 60) {
        pendencias.push(
          sel.fotosPersonalizado > regra.limiteFotos
            ? `Personalizado: acima de ${regra.limiteFotos} fotos, mínimo de ${duracaoTexto(faixa.min * 60)} de cobertura.`
            : `Personalizado: mínimo de ${duracaoTexto(faixa.min * 60)} de cobertura.`,
        );
      } else if (sel.minutosPersonalizado > faixa.max * 60) {
        pendencias.push(
          faixa.max === regra.horasGratis
            ? `Personalizado: horas a mais só a partir de ${regra.limiteFotos} fotos.`
            : `Personalizado: máximo de ${duracaoTexto(faixa.max * 60)} de cobertura.`,
        );
      }
      // Tempo vai numa linha só (quantidade 1): "× 1,5 h" confundiria mais que ajudaria.
      // A linha aparece mesmo só com a hora gratuita, para o cliente ver que ela está incluída.
      if (sel.minutosPersonalizado > 0) {
        const gratis = regra.horasGratis === 1 ? "1ª hora grátis" : `${duracaoTexto(regra.horasGratis * 60)} grátis`;
        const descricao =
          sel.minutosPersonalizado > regra.horasGratis * 60
            ? `Personalizado: cobertura de ${duracaoTexto(sel.minutosPersonalizado)} (${gratis})`
            : `Personalizado: cobertura de ${duracaoTexto(sel.minutosPersonalizado)} (incluída)`;
        add(descricao, 1, valorCobertura(sel.minutosPersonalizado, regra));
      }
      add("Personalizado: fotos editadas", sel.fotosPersonalizado, precoFoto(sel.fotosPersonalizado, regra.foto));
    } else {
      add(`Pacote ${pacote.nome} (${pacote.duracao} · ${pacote.entrega})`, 1, pacote.preco);
    }
    if (categoria.horaExtra) add("Hora extra em campo", sel.horasExtras, categoria.horaExtra);
    add("Foto extra editada", sel.fotosExtras, precoFoto(sel.fotosExtras, categoria.foto));
    add("Retoque pesado", sel.retoques, cat.legadoEdicao.retoquePesado);

    if (sel.entregaId !== "padrao") {
      const entrega = cat.entregas.find((e) => e.id === sel.entregaId);
      if (!entrega) pendencias.push("Prazo de entrega inválido.");
      else add(`Entrega ${entrega.nome.toLowerCase()} (${entrega.detalhe})`, 1, entrega.preco, "fixo", "entrega");
    }
  }

  if (categoria.id === "auxiliar") {
    const modo = cat.auxiliar.modos.find((m) => m.id === sel.modoAuxiliar) ?? cat.auxiliar.modos[0];
    if (sel.diariasAuxiliar < 1) pendencias.push("Informe ao menos 1 diária.");
    add(`Diária de fotógrafo auxiliar (${modo.nome.toLowerCase()})`, sel.diariasAuxiliar, modo.diaria);
  }

  if (cobraDeslocamento(sel, cat)) {
    const desl = cat.deslocamentos.find((d) => d.id === sel.deslocamentoId);
    if (!desl) pendencias.push("Deslocamento inválido.");
    else if (desl.aCombinar) add(`Deslocamento (${desl.nome})`, 1, 0, "aCombinar", "deslocamento");
    else if (desl.preco > 0) add(`Deslocamento (${desl.nome})`, 1, desl.preco, "fixo", "deslocamento");
  }

  if (categoria.id === "edicao") {
    add("Edição de foto do cliente", sel.edicoes, cat.legadoEdicao.edicaoCliente);
    add("Retoque pesado", sel.retoques, cat.legadoEdicao.retoquePesado);
    if (sel.edicoes + sel.retoques === 0) pendencias.push("Informe quantas fotos quer editar.");
  }

  const total = linhas.filter((l) => l.tipo !== "aCombinar").reduce((s, l) => s + l.valor, 0);
  const sinal = valorSinal(total, cat.sinalPercentual);
  return { linhas, total, totalEhMinimo: linhas.some((l) => l.tipo !== "fixo"), pendencias, sinal, restante: total - sinal };
}

/**
 * Sinal arredondado PARA CIMA em reais inteiros (ex.: 40% de R$ 263 = R$ 105,20 → R$ 106).
 * O desconto de 1e-9 evita que um erro de ponto flutuante (100,0000001) suba um real à toa.
 */
export function valorSinal(total: number, percentual: number): number {
  return Math.max(0, Math.ceil((total * percentual) / 100 - 1e-9));
}

// ---------------------------------------------------------------------------
// Código e linha [ref]
// ---------------------------------------------------------------------------

// Sem 0/O e 1/I/L: o código é lido em voz alta e digitado à mão às vezes.
const ALFABETO = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

export function novoCodigo(aleatorio: () => number = Math.random): string {
  let s = "";
  for (let i = 0; i < 5; i++) s += ALFABETO[Math.floor(aleatorio() * ALFABETO.length)];
  return `EJ-${s}`;
}

export interface Referencia {
  codigo: string;
  versao: number;
  emitidoEm: string;
  selecao: Selecao;
  data: string;
  horario: string;
}

// Chave curta de cada campo numérico da seleção na linha [ref].
// "fb" (fotos brutas, até a v3) não é mais lida: o item saiu da tabela.
const CHAVES_NUMERICAS: [keyof Selecao, string][] = [
  ["horasExtras", "he"],
  ["fotosExtras", "fe"],
  ["minutosPersonalizado", "mp"],
  ["fotosPersonalizado", "fp"],
  ["edicoes", "ed"],
  ["retoques", "rt"],
  ["diariasAuxiliar", "ax"],
];

/**
 * Zera o que não vale para a categoria. O montador guarda as escolhas de todas
 * as abas (para o cliente poder ir e voltar sem perder nada), mas só as da
 * categoria escolhida podem ir para a mensagem e para o agendamento.
 *
 * Com o catálogo, aplica também as regras por pacote: no Personalizado não há
 * hora extra nem foto extra (o cliente já escolhe horas e fotos); nos fechados,
 * as quantidades do Personalizado somem; e a entrega expressa só vale no pacote
 * que a oferece — escolha que não vale volta ao prazo padrão.
 */
export function normalizarSelecao(sel: Selecao, cat?: Catalogo): Selecao {
  const s = { ...sel };
  const comSessao = s.categoria === "ensaio" || s.categoria === "evento";
  if (!comSessao) {
    s.pacoteId = null;
    s.horasExtras = 0;
    s.fotosExtras = 0;
    s.minutosPersonalizado = 0;
    s.fotosPersonalizado = 0;
    s.entregaId = "padrao";
  }
  if (s.categoria !== "edicao") s.edicoes = 0;
  if (s.categoria !== "auxiliar") {
    s.diariasAuxiliar = 0;
    s.modoAuxiliar = "com";
  }
  if (s.categoria === "auxiliar") s.retoques = 0;
  if (cat) {
    if (!cobraDeslocamento(s, cat)) s.deslocamentoId = "ate10";
    if (comSessao) {
      if (ehPersonalizado(s, cat)) {
        s.horasExtras = 0;
        s.fotosExtras = 0;
      } else {
        s.minutosPersonalizado = 0;
        s.fotosPersonalizado = 0;
      }
      // Expressa de outro pacote volta ao padrão. As legadas (sem `pacotes`) passam: são de orçamentos antigos.
      const entrega = cat.entregas.find((e) => e.id === s.entregaId);
      if (entrega?.pacotes && !(s.pacoteId && entrega.pacotes.includes(s.pacoteId))) s.entregaId = "padrao";
    }
  }
  return s;
}

/** Monta "[ref EJ-7K2M9 v4 em=2026-10-09 c=evento p=ev-padrao3 he=1 …]". Campos zerados ficam de fora. */
export function codificarReferencia(r: Referencia): string {
  const s = normalizarSelecao(r.selecao);
  const partes = [r.codigo, `v${r.versao}`, `em=${r.emitidoEm}`, `c=${s.categoria}`];
  if (s.pacoteId) partes.push(`p=${s.pacoteId}`);
  for (const [campo, chave] of CHAVES_NUMERICAS) {
    const v = s[campo] as number;
    if (v > 0) partes.push(`${chave}=${v}`);
  }
  if (s.categoria === "auxiliar" && s.modoAuxiliar !== "com") partes.push(`am=${s.modoAuxiliar}`);
  if (s.entregaId !== "padrao") partes.push(`en=${s.entregaId}`);
  if (s.deslocamentoId !== "ate10") partes.push(`ds=${s.deslocamentoId}`);
  if (r.data) partes.push(`dt=${r.data}`);
  if (r.horario) partes.push(`hr=${r.horario}`);
  return `[ref ${partes.join(" ")}]`;
}

const CATEGORIAS_VALIDAS: CategoriaId[] = ["ensaio", "evento", "auxiliar", "edicao"];

/** Lê a ÚLTIMA linha [ref …] do texto. Devolve null se não houver uma bem formada. */
export function decodificarReferencia(texto: string): Referencia | null {
  const achados = [...texto.matchAll(/\[ref\s+([^\]\n]+)\]/g)];
  if (achados.length === 0) return null;
  const tokens = achados[achados.length - 1][1].trim().split(/\s+/);
  const [codigo, versaoTxt, ...pares] = tokens;
  if (!/^EJ-[A-Z0-9]{5}$/.test(codigo ?? "") || !/^v\d+$/.test(versaoTxt ?? "")) return null;

  const mapa = new Map<string, string>();
  for (const p of pares) {
    const i = p.indexOf("=");
    if (i > 0) mapa.set(p.slice(0, i), p.slice(i + 1));
  }

  const categoria = mapa.get("c") as CategoriaId | undefined;
  const emitidoEm = mapa.get("em") ?? "";
  if (!categoria || !CATEGORIAS_VALIDAS.includes(categoria) || !dataIsoValida(emitidoEm)) return null;

  const selecao = selecaoVazia(categoria);
  // diariasAuxiliar começa em 1 no montador; na ref, ausente significa 0.
  selecao.diariasAuxiliar = 0;
  selecao.pacoteId = mapa.get("p") ?? null;
  for (const [campo, chave] of CHAVES_NUMERICAS) {
    const n = Number(mapa.get(chave) ?? 0);
    (selecao[campo] as number) = Number.isInteger(n) && n >= 0 && n <= 9999 ? n : 0;
  }
  // Na v4 o Personalizado contava horas inteiras ("hp"); a partir da v5, minutos ("mp").
  const horasV4 = Number(mapa.get("hp") ?? 0);
  if (!mapa.has("mp") && Number.isInteger(horasV4) && horasV4 > 0 && horasV4 <= 24) selecao.minutosPersonalizado = horasV4 * 60;
  // Antes da v4 o auxiliar não tinha modo: sem "am", vale "com" (o padrão).
  selecao.modoAuxiliar = mapa.get("am") === "sem" ? "sem" : "com";
  selecao.entregaId = mapa.get("en") ?? "padrao";
  selecao.deslocamentoId = mapa.get("ds") ?? "ate10";

  const data = mapa.get("dt") ?? "";
  const horario = mapa.get("hr") ?? "";
  return {
    codigo,
    versao: Number(versaoTxt.slice(1)),
    emitidoEm,
    selecao,
    data: dataIsoValida(data) ? data : "",
    horario: /^\d{2}:\d{2}$/.test(horario) ? horario : "",
  };
}

// ---------------------------------------------------------------------------
// Texto do WhatsApp
// ---------------------------------------------------------------------------

/** Texto livre vai numa linha só e sem colchetes, para não confundir a leitura das linhas e da [ref]. */
function limparLivre(texto: string): string {
  return texto.replace(/[\r\n]+/g, " ").replace(/[[\]*]/g, "").replace(/\s{2,}/g, " ").trim();
}

export interface Mensagem {
  codigo: string;
  emitidoEm: string;
  selecao: Selecao;
  cliente: DadosCliente;
}

export function nomeServico(sel: Selecao, cat: Catalogo): string {
  const categoria = cat.categorias.find((c) => c.id === sel.categoria);
  const pacote = cat.pacotes.find((p) => p.id === sel.pacoteId);
  if (!categoria) return "—";
  return pacote && categoria.temSessao ? `${categoria.nome} — ${pacote.nome}` : categoria.nome;
}

/** Mensagem pronta para o WhatsApp. O formato das linhas com rótulo é lido de volta por `lerTextoColado`. */
export function gerarMensagem(m: Mensagem, cat: Catalogo): string {
  const selecao = normalizarSelecao(m.selecao, cat);
  const calc = calcular(selecao, cat);
  const c = m.cliente;
  const l: string[] = [];

  l.push(`📸 *Orçamento ${m.codigo}* — ${cat.contato.nome}`, "");
  l.push(`*Cliente:* ${limparLivre(c.nome)}`);
  if (c.telefone.trim()) l.push(`*WhatsApp:* ${limparLivre(c.telefone)}`);
  l.push(`*Serviço:* ${nomeServico(selecao, cat)}`);
  if (c.data) l.push(`*Data desejada:* ${dataBR(c.data)}${c.horario ? ` às ${c.horario}` : ""}`);
  else l.push("*Data desejada:* a definir");
  if (c.local.trim()) l.push(`*Local:* ${limparLivre(c.local)}`);

  l.push("", "*Itens*");
  for (const it of calc.linhas.filter((x) => !x.grupo)) {
    const qtd = it.quantidade > 1 ? ` × ${it.quantidade}` : "";
    const valor =
      it.tipo === "aCombinar" ? "a combinar" : it.tipo === "aPartirDe" ? `a partir de ${moeda(it.valor)}` : moeda(it.valor);
    l.push(`• ${it.descricao}${qtd} — ${valor}`);
  }

  // Deslocamento e entrega sempre aparecem quando valem (mesmo sem custo), para ficar claro o combinado.
  const desl = cobraDeslocamento(selecao, cat) ? cat.deslocamentos.find((d) => d.id === selecao.deslocamentoId) : undefined;
  const entrega = prazoEntrega(selecao, cat);
  if (desl || entrega) l.push("");
  if (desl) l.push(`*Deslocamento:* ${desl.nome} — ${textoDeslocamento(desl)}`);
  if (entrega) l.push(`*Entrega:* ${entrega.nome} (${entrega.detalhe}) — ${entrega.preco ? moeda(entrega.preco) : "incluso"}`);

  l.push("");
  const temCombinar = calc.linhas.some((x) => x.tipo === "aCombinar");
  const prefixo = calc.linhas.some((x) => x.tipo === "aPartirDe") ? "a partir de " : "";
  l.push(`*Total:* ${prefixo}${moeda(calc.total)}${temCombinar ? " + itens a combinar" : ""}`);
  l.push(`*Sinal (${cat.sinalPercentual}%):* ${moeda(calc.sinal)} — reserva a data`);
  l.push(`*Restante:* ${moeda(calc.restante)} — até o dia do ensaio ou evento`);
  l.push(`Válido até ${dataBR(somarDias(m.emitidoEm, cat.validadeDias))}`);

  if (c.observacoes.trim()) l.push("", `*Observações:* ${limparLivre(c.observacoes)}`);

  l.push(
    "",
    codificarReferencia({
      codigo: m.codigo,
      versao: cat.versao,
      emitidoEm: m.emitidoEm,
      selecao,
      data: c.data,
      horario: c.horario,
    }),
    "_(não apague a linha acima: ela identifica o seu orçamento)_",
  );
  return l.join("\n");
}

// ---------------------------------------------------------------------------
// Leitura do texto colado no painel
// ---------------------------------------------------------------------------

export interface LeituraOrcamento {
  referencia: Referencia;
  cliente: DadosCliente;
  calculo: Calculo;
  /** Total escrito na mensagem (pode ter sido editado pelo cliente). */
  totalNoTexto: number | null;
  /** Avisos que não impedem criar o agendamento, mas merecem atenção. */
  avisos: string[];
}

export type ResultadoLeitura = { ok: true; leitura: LeituraOrcamento } | { ok: false; erro: string };

/** Valor da linha "*Rótulo:* valor" (com ou sem asteriscos). */
function campo(texto: string, rotulo: string): string {
  const re = new RegExp(`^\\s*\\*?${rotulo}:\\*?\\s*(.*)$`, "im");
  return texto.match(re)?.[1]?.trim() ?? "";
}

export function lerTextoColado(texto: string, cat: Catalogo): ResultadoLeitura {
  const ref = decodificarReferencia(texto);
  if (!ref) {
    return {
      ok: false,
      erro: "Não encontrei a linha [ref …] no texto. Cole a mensagem inteira, do jeito que o cliente enviou.",
    };
  }

  const calc = calcular(ref.selecao, cat);
  // Mínimo do Personalizado não impede criar: pode ter sido combinado na conversa (vira aviso).
  const pendenciasGraves = calc.pendencias.filter((p) => !p.startsWith("Personalizado"));
  if (calc.linhas.length === 0 || pendenciasGraves.length > 0) {
    return { ok: false, erro: `O código do orçamento está incompleto: ${calc.pendencias.join(" ")}` };
  }

  // Data e horário: a [ref] é a fonte confiável; a linha legível é o plano B.
  let data = ref.data;
  let horario = ref.horario;
  if (!data) {
    const legivel = campo(texto, "Data desejada");
    data = dataBRparaIso(legivel) ?? "";
    horario = horario || (legivel.match(/(\d{2}:\d{2})/)?.[1] ?? "");
  }

  const cliente: DadosCliente = {
    nome: campo(texto, "Cliente"),
    telefone: campo(texto, "WhatsApp"),
    local: campo(texto, "Local"),
    data,
    horario,
    observacoes: campo(texto, "Observações"),
  };

  const avisos: string[] = [];
  if (ref.versao !== cat.versao) {
    avisos.push(
      `Orçamento gerado com a tabela de preços v${ref.versao}; a atual é v${cat.versao}. O valor abaixo já está pela tabela atual.`,
    );
  }
  const totalNoTexto = lerMoeda(campo(texto, "Total"));
  if (totalNoTexto !== null && Math.abs(totalNoTexto - calc.total) >= 0.01) {
    avisos.push(
      `O total escrito na mensagem (${moeda(totalNoTexto)}) não bate com a tabela (${moeda(calc.total)}). Confira se o texto foi editado.`,
    );
  }
  avisos.push(...calc.pendencias);
  if (!cliente.nome) avisos.push("A mensagem não tem o nome do cliente.");

  return { ok: true, leitura: { referencia: ref, cliente, calculo: calc, totalNoTexto, avisos } };
}
