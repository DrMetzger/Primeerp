// Conversão de fonte de relatório ADVPL/TLPP para User Function, no padrão
// PrimeERP combinado com a equipe:
//  - o arquivo vira U + nome original (MATR435 -> UMATR435.prw);
//  - cada Function NÃO estática vira "User Function" com a 1ª letra trocada
//    por X e no máximo 7 letras (MATR435 -> XATR435), chamada como U_XATR435;
//  - Static Function não muda (é local do fonte, não entra no RPO pelo nome);
//  - chamadas internas às funções convertidas viram U_<novo>.
// Nada aqui toca em servidor: é só texto. A compilação é um passo à parte,
// sempre revisado por uma pessoa antes de ir a um cliente.

export interface FuncaoConvertida {
  original: string;
  novo: string;
  /** Como passa a ser chamada no ADVPL (U_ + nome novo). */
  chamada: string;
}

export interface ConversaoRelatorio {
  nomeOriginal: string;
  /** Nome de arquivo sugerido para o fonte convertido (ex.: UMATR435.prw). */
  nomeArquivo: string;
  /** Função principal convertida (a que o cliente vai chamar). */
  principal: string;
  fonte: string;
  funcoes: FuncaoConvertida[];
  /** Pontos que uma pessoa precisa conferir (colisões, nomes cortados...). */
  avisos: string[];
}

/** Nome customizado: troca a 1ª letra por X e limita a 7 (MATR435 -> XATR435). */
export function nomeCustomizado(original: string): string {
  return ('X' + original.slice(1)).slice(0, 7).toUpperCase();
}

/**
 * Diz se o texto parece MESMO um fonte ADVPL/TLPP legível (e não vazio, nem
 * binário/RPO, nem lixo). Serve para NUNCA converter/gerar um arquivo vazio:
 * se isto for falso, o certo é avisar que não temos o fonte e pedir ele.
 */
export function pareceFonteADVPL(texto: string | undefined | null): boolean {
  const t = (texto ?? '').trim();
  if (t.length < 40) return false; // vazio ou pequeno demais para um relatório
  if (t.includes('\u0000')) return false; // byte nulo => binário/RPO de verdade
  // Fonte ANSI/cp1252 lido como UTF-8 vira "�" nos acentos: isso NÃO é binário.
  // Só tratamos como binário/lixo quando a densidade de "�"/controle é ALTA.
  let ruido = 0;
  for (let i = 0; i < t.length; i++) { const c = t.charCodeAt(i); if (c === 0xfffd || c < 9 || (c > 13 && c < 32)) ruido++; }
  if (ruido > t.length * 0.25) return false;
  // Precisa ter cara de ADVPL: ao menos uma palavra-chave típica.
  return /\b(function|user function|static function|#include|return|local|if|while|dbselectarea)\b/i.test(t);
}

const DECLARACAO = /^([ \t]*)(user[ \t]+function|static[ \t]+function|function)([ \t]+)([A-Za-z_]\w*)/gim;
const ALTERNATIVAS = '23456789BCDEFGHJKLMNPQRSTUVWXYZ';

// Início da validação de bloqueio de tela dos relatórios no Release 12.1.2510+:
//   if ExistFunc("VldDescRel")
//     if !VldDescRel()
//       return
//     endif
//   endif
// Aceita aspas simples/duplas, espaços/tabs à vontade e comentário no fim da linha.
const RE_INICIO_VLDDESC = /^[ \t]*if[ \t]+ExistFunc[ \t]*\([ \t]*(["'])[ \t]*VldDescRel[ \t]*\1[ \t]*\)[ \t]*(?:\/\/.*)?$/i;
const RE_IF = /^[ \t]*if\b/i;
const RE_ENDIF = /^[ \t]*end[ \t]*if\b/i;
const RE_JA_COMENTADO = /^[ \t]*\/\//;
const RE_COMENTARIO_ACIMA = /^\/\/.*(valida|bloqueio|release|12\.1\.2510|vlddescrel)/i;

/**
 * Desativa (comenta) o bloco de validação VldDescRel, que os relatórios padrão
 * passaram a trazer no Release 12.1.2510+ e que BLOQUEIA a tela. Como o fonte
 * está sendo convertido para User Function (justamente para fugir desse
 * bloqueio), o bloco é comentado linha a linha, incluindo a linha de comentário
 * logo acima quando ela descreve a validação. Trata todas as ocorrências.
 */
function comentarVldDescRel(texto: string, avisos: string[]): string {
  const linhas = texto.split('\n');
  let achou = false;
  for (let i = 0; i < linhas.length; i++) {
    const inicio = linhas[i] ?? '';
    if (!RE_INICIO_VLDDESC.test(inicio)) continue;
    // Percorre contando if/endif até fechar o "if ExistFunc" externo.
    let depth = 0;
    let fim = -1;
    for (let j = i; j < linhas.length && j - i <= 60; j++) {
      const l = linhas[j] ?? '';
      if (RE_ENDIF.test(l)) { depth--; if (depth === 0) { fim = j; break; } }
      else if (RE_IF.test(l)) { depth++; }
    }
    if (fim === -1) continue; // estrutura inesperada: não mexe, por segurança.
    // Inclui a linha de comentário logo acima, se for a da validação.
    let ini = i;
    const acima = (linhas[i - 1] ?? '').trim();
    if (acima && RE_COMENTARIO_ACIMA.test(acima)) ini = i - 1;
    const recuo = inicio.match(/^[ \t]*/)?.[0] ?? '';
    for (let j = ini; j <= fim; j++) {
      const l = linhas[j] ?? '';
      if (RE_JA_COMENTADO.test(l)) continue; // já é comentário
      linhas[j] = l.replace(/^([ \t]*)/, '$1// ');
    }
    linhas.splice(ini, 0, `${recuo}// [PrimeERP] validacao VldDescRel desativada na conversao (relatorio em User Function nao bloqueia a tela no Release 12.1.2510+)`);
    achou = true;
    i = fim + 1; // pula o bloco já comentado (+1 pela linha inserida) e segue procurando.
  }
  if (achou) avisos.push('Encontrei a validação VldDescRel (bloqueio de tela do Release 12.1.2510+) e comentei — o relatório convertido não vai travar a tela.');
  return linhas.join('\n');
}

/**
 * Converte o fonte de um relatório para User Function. `nomeBase` é o nome do
 * programa (ex.: "MATR435"); se vier vazio, usa a 1ª Function não estática.
 */
export function converterRelatorio(fonteEntrada: string, nomeBase: string, autor = 'Kleber Metzger'): ConversaoRelatorio {
  const avisos: string[] = [];
  const fonte = fonteEntrada.replace(/\r\n/g, '\n');

  // 1) Todas as declarações, para saber o que é estático e o que é público.
  const declaracoes: { estatica: boolean; nome: string }[] = [];
  for (const m of fonte.matchAll(DECLARACAO)) {
    const tipo = (m[2] ?? '').toLowerCase();
    const nome = m[4];
    if (!nome) continue;
    declaracoes.push({ estatica: tipo.startsWith('static'), nome });
  }

  // 2) Mapa de renomeação: só Function/User Function NÃO estáticas.
  const mapa = new Map<string, string>(); // NOME_MAIUSCULO -> novo
  const usados = new Map<string, string>(); // novo -> nome original
  for (const d of declaracoes) {
    const chave = d.nome.toUpperCase();
    if (d.estatica || mapa.has(chave)) continue;
    let novo = nomeCustomizado(d.nome);
    if (usados.has(novo)) {
      const base = novo;
      for (const c of ALTERNATIVAS) {
        const cand = (base.slice(0, 6) + c);
        if (!usados.has(cand)) { novo = cand; break; }
      }
      avisos.push(`"${d.nome}" colidiria com "${usados.get(base)}" em "${base}"; usei "${novo}". Confira se é o nome que você quer.`);
    } else if (d.nome.length > 7) {
      avisos.push(`"${d.nome}" tem mais de 7 letras; virou "${novo}" (cortado no limite do U_).`);
    }
    usados.set(novo, d.nome);
    mapa.set(chave, novo);
  }
  if (mapa.size === 0) avisos.push('Nenhuma Function não estática encontrada — confira se este fonte é mesmo um relatório padrão.');

  // 3) Troca as declarações não estáticas por "User Function <novo>".
  let saida = fonte.replace(DECLARACAO, (todo, ind, _kw, _sp, nome) => {
    const novo = mapa.get(nome.toUpperCase());
    return novo ? `${ind}User Function ${novo}` : todo;
  });

  // 4) Troca as CHAMADAS NOME( -> U_<novo>(  (palavra inteira, antes de parêntese).
  for (const [chave, novo] of mapa) {
    saida = saida.replace(new RegExp(`\\b${chave}\\b(?=[ \\t]*\\()`, 'gi'), `U_${novo}`);
  }

  // 4.5) Desativa o bloqueio de tela VldDescRel (Release 12.1.2510+): como vira
  // User Function, o relatório não pode disparar essa validação.
  saida = comentarVldDescRel(saida, avisos);

  // 5) Cabeçalho Protheus.doc na função principal.
  const principal = mapa.get(nomeBase.toUpperCase()) ?? [...mapa.values()][0] ?? nomeCustomizado(nomeBase);
  const hoje = new Date().toISOString().slice(0, 10).split('-').reverse().join('/');
  const doc = [
    `/*/{Protheus.doc} ${principal}`,
    `Customizacao do relatorio ${nomeBase} convertido para User Function.`,
    `@author  ${autor}`,
    `@since   ${hoje}`,
    `@version P12`,
    `@obs     PrimeERP - Solucoes em Tecnologia`,
    `/*/`,
  ].join('\n');
  if (/#INCLUDE[ \t]+"PROTHEUS/i.test(saida)) {
    saida = saida.replace(/(#INCLUDE[ \t]+"PROTHEUS[^\n]*\n)/i, `$1${doc}\n`);
  } else {
    saida = `#INCLUDE "PROTHEUS.CH"\n${doc}\n${saida}`;
  }

  return {
    nomeOriginal: nomeBase,
    nomeArquivo: ('U' + nomeBase).toUpperCase().replace(/\.(PRW|TLPP|PRX)$/i, '') + '.prw',
    principal,
    fonte: saida,
    funcoes: [...mapa].map(([original, novo]) => ({ original, novo, chamada: 'U_' + novo })),
    avisos,
  };
}
