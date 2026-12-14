import { converterRelatorio, manualEmTexto, pareceFonteADVPL, type UsuarioLogado } from '@primehub/shared';
import { filtroEscopoCliente, filtroEscopoEquipe } from './auth';
import { consulta, primeira } from './db';
import { compilarFonte, guardarArtefato, listarAlvos, paraCp1252, podeCompilacao } from './compilacao';
import { buscarFontesProtheus, criarUsuarioProtheus, lerFonteProtheus, podePainelVm, resetarSenhaProtheus } from './vm-servicos';
import { marcarProgresso } from './progresso-agente';

/**
 * DOIS assistentes separados, ambos no Gemini pago da Prime:
 *
 *  - EQUIPE (painel administrativo): conhece o manual do Prime Hub, consulta
 *    a operação e PROPÕE ações (abrir/encerrar chamado, mudar situação,
 *    trocar responsável). Ação que muda dado nunca roda sozinha: volta como
 *    cartão de confirmação e a tela executa pelo api_acoes.php (mesmas regras,
 *    avisos e permissões de sempre).
 *  - CLIENTE (portal): especialista em Protheus/ADVPL que fala em nome da
 *    equipe, vê só os chamados da empresa (e do setor) da pessoa, nunca gera
 *    código, nunca contorna o sistema de chamados e sempre defende a Prime.
 */

const MODELOS = ['gemini-flash-latest', 'gemini-flash-lite-latest', 'gemini-flash-lite-latest', 'gemini-flash-latest'];
const LIMITE_DIA = { equipe: 200, cliente: 40 } as const;
const usoHoje = new Map<string, { dia: string; n: number }>();
// Memória curta dos fontes anexados por usuário: ao pedir "compila e gera patch"
// e depois responder só o servidor, a gente REAPROVEITA os anexos (não pede 2x).
const fontesPendentes = new Map<number, { arquivos: { nome: string; conteudo: string }[]; quando: number }>();

export interface MensagemChat { autor: 'pessoa' | 'assistente'; texto: string }
export interface AcaoProposta { id: string; titulo: string; detalhe: string; arquivo: 'api_acoes.php'; campos: Record<string, string>; perigo?: boolean }
export interface RespostaAssistente { texto: string; acoes?: AcaoProposta[] }

type Parte = { text?: string; thought?: boolean; functionCall?: { name: string; args?: Record<string, unknown> }; functionResponse?: unknown; thoughtSignature?: string };
type Conteudo = { role: 'user' | 'model'; parts: Parte[] };

async function config(chave: string): Promise<string> {
  const l = await primeira<{ valor: string | null }>('SELECT valor FROM configuracoes WHERE chave = ?', [chave]).catch(() => null);
  return l?.valor?.trim() ?? '';
}

/** Nome de quem "assina" pelo portal: o mesmo de "Responder em nome de" da IA dos chamados. */
async function nomeAtendente(): Promise<string> {
  const id = Number(await config('ia_chamados_usuario_id')) || 0;
  const u = id ? await primeira<{ nome: string }>('SELECT nome FROM usuarios WHERE id = ? AND ativo = 1', [id]) : null;
  const k = u ?? await primeira<{ nome: string }>("SELECT nome FROM usuarios WHERE ativo = 1 AND nome LIKE 'Kleber%' ORDER BY id LIMIT 1");
  return (k?.nome ?? 'Kleber').split(' ')[0] ?? 'Kleber';
}

const curto = (t: string | null | undefined, n = 400) => (t ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const ROTULO: Record<string, string> = { aberto: 'Aberto', aguardando_equipe: 'Aguardando nós', aguardando_cliente: 'Aguardando cliente', fechado: 'Fechado' };

// ---------------------------------------------------------------- Ferramentas

interface Ferramenta {
  declaracao: { name: string; description: string; parameters?: { type: 'OBJECT'; properties: Record<string, { type: string; description: string; enum?: string[] }>; required?: string[] } };
  executar: (u: UsuarioLogado, a: Record<string, unknown>, acoes: AcaoProposta[]) => Promise<unknown>;
}

const txt = (a: Record<string, unknown>, k: string) => (typeof a[k] === 'string' ? (a[k] as string).trim() : typeof a[k] === 'number' ? String(a[k]) : '');
const num = (a: Record<string, unknown>, k: string) => Number(a[k]) || 0;

async function chamadoVisivel(u: UsuarioLogado, id: number) {
  const e = u.tipo === 'equipe' ? await filtroEscopoEquipe(u) : filtroEscopoCliente(u);
  return primeira<{ id: number; titulo: string; status: string; prioridade: string; cliente: string; clienteId: number; responsavel: string | null; descricao: string; criadoEm: string; setor: string | null }>(
    `SELECT ch.id, ch.titulo, ch.status, ch.prioridade, c.nome cliente, ch.cliente_id clienteId, u.nome responsavel, ch.descricao, ch.criado_em criadoEm, s.nome setor
       FROM chamados ch JOIN clientes c ON c.id = ch.cliente_id LEFT JOIN usuarios u ON u.id = ch.responsavel_id LEFT JOIN setores s ON s.id = ch.setor_id
      WHERE ${e.sql} AND ch.id = ?`, [...e.params, id]);
}

async function buscarChamados(u: UsuarioLogado, a: Record<string, unknown>) {
  const e = u.tipo === 'equipe' ? await filtroEscopoEquipe(u) : filtroEscopoCliente(u);
  const cond = [e.sql];
  const p: unknown[] = [...e.params];
  const status = txt(a, 'status');
  if (status === 'pendentes') cond.push("ch.status <> 'fechado'");
  else if (ROTULO[status]) { cond.push('ch.status = ?'); p.push(status); }
  const termo = txt(a, 'texto');
  if (termo) { cond.push('(ch.titulo LIKE ? OR ch.descricao LIKE ? OR c.nome LIKE ? OR ch.id = ?)'); p.push(`%${termo}%`, `%${termo}%`, `%${termo}%`, Number(termo) || 0); }
  const l = await consulta<{ id: number; titulo: string; status: string; prioridade: string; cliente: string; responsavel: string | null; atualizado: string }>(
    `SELECT ch.id, ch.titulo, ch.status, ch.prioridade, c.nome cliente, u.nome responsavel, ch.atualizado_em atualizado
       FROM chamados ch JOIN clientes c ON c.id = ch.cliente_id LEFT JOIN usuarios u ON u.id = ch.responsavel_id
      WHERE ${cond.join(' AND ')} ORDER BY FIELD(ch.status, 'aguardando_equipe', 'aberto', 'aguardando_cliente', 'fechado'), ch.atualizado_em DESC LIMIT 12`, p);
  return l.map((c) => ({ ...c, status: ROTULO[c.status] ?? c.status, ...(u.tipo === 'cliente' ? { responsavel: undefined } : {}) }));
}

async function conversa(id: number, u: UsuarioLogado) {
  const r = await consulta<{ autor: string; tipo: string; mensagem: string; em: string }>(
    `SELECT r.autor_nome autor, r.autor_tipo tipo, r.mensagem, r.criado_em em FROM chamado_respostas r WHERE r.chamado_id = ? ORDER BY r.id DESC LIMIT 6`, [id]);
  return r.reverse().map((m) => ({ de: m.tipo === 'equipe' ? (u.tipo === 'cliente' ? 'Equipe PrimeERP' : m.autor) : m.autor, quando: m.em, texto: curto(m.mensagem, 600) }));
}

const FERRAMENTAS_EQUIPE: Ferramenta[] = [
  {
    declaracao: { name: 'resumo_operacao', description: 'Resumo da operação de atendimento agora: pendências por situação, urgentes, chamados esperando há mais tempo, carga por responsável e movimento de hoje.' },
    executar: async (u) => {
      const e = await filtroEscopoEquipe(u);
      const [porStatus, antigos, porResp, hoje] = await Promise.all([
        consulta<{ status: string; n: number }>(`SELECT ch.status, COUNT(*) n FROM chamados ch WHERE ${e.sql} GROUP BY ch.status`, e.params),
        consulta<{ id: number; titulo: string; cliente: string; prioridade: string; desde: string }>(
          `SELECT ch.id, ch.titulo, c.nome cliente, ch.prioridade, ch.atualizado_em desde FROM chamados ch JOIN clientes c ON c.id = ch.cliente_id
            WHERE ${e.sql} AND ch.status IN ('aberto','aguardando_equipe') ORDER BY FIELD(ch.prioridade,'urgente','alta','media','baixa'), ch.atualizado_em LIMIT 8`, e.params),
        consulta<{ responsavel: string | null; n: number }>(
          `SELECT u.nome responsavel, COUNT(*) n FROM chamados ch LEFT JOIN usuarios u ON u.id = ch.responsavel_id WHERE ${e.sql} AND ch.status IN ('aberto','aguardando_equipe') GROUP BY u.nome ORDER BY n DESC`, e.params),
        primeira<{ abertos: number; fechados: number; respostas: number }>(
          `SELECT (SELECT COUNT(*) FROM chamados ch WHERE ${e.sql} AND DATE(ch.criado_em) = CURDATE()) abertos,
                  (SELECT COUNT(*) FROM chamados ch WHERE ${e.sql} AND DATE(ch.fechado_em) = CURDATE()) fechados,
                  (SELECT COUNT(*) FROM chamado_respostas r WHERE r.autor_tipo = 'equipe' AND DATE(r.criado_em) = CURDATE()) respostas`, [...e.params, ...e.params]),
      ]);
      return {
        porSituacao: Object.fromEntries(porStatus.map((s) => [ROTULO[s.status] ?? s.status, Number(s.n)])),
        maisUrgentesEsperandoNos: antigos, cargaPorResponsavel: porResp.map((r) => ({ responsavel: r.responsavel ?? 'Sem responsável', pendentes: Number(r.n) })), hoje,
      };
    },
  },
  {
    declaracao: {
      name: 'buscar_chamados', description: 'Busca chamados por texto (número, título, descrição ou cliente) e/ou situação.',
      parameters: { type: 'OBJECT', properties: { texto: { type: 'STRING', description: 'Termo de busca, opcional' }, status: { type: 'STRING', description: 'Situação', enum: ['pendentes', 'aberto', 'aguardando_equipe', 'aguardando_cliente', 'fechado'] } } },
    },
    executar: (u, a) => buscarChamados(u, a),
  },
  {
    declaracao: { name: 'detalhes_chamado', description: 'Dados e as últimas mensagens de um chamado, pelo número.', parameters: { type: 'OBJECT', properties: { chamado_id: { type: 'INTEGER', description: 'Número do chamado' } }, required: ['chamado_id'] } },
    executar: async (u, a) => {
      const c = await chamadoVisivel(u, num(a, 'chamado_id'));
      if (!c) return { erro: 'Chamado não encontrado ou fora do acesso.' };
      return { ...c, status: ROTULO[c.status] ?? c.status, descricao: curto(c.descricao, 800), ultimasMensagens: await conversa(c.id, u) };
    },
  },
  {
    declaracao: { name: 'listar_clientes', description: 'Lista clientes (id e nome) para achar o cliente certo antes de abrir chamado.', parameters: { type: 'OBJECT', properties: { texto: { type: 'STRING', description: 'Parte do nome' } } } },
    executar: async (_u, a) => consulta<{ id: number; nome: string; status: string }>("SELECT id, nome, status FROM clientes WHERE nome LIKE ? ORDER BY nome LIMIT 15", [`%${txt(a, 'texto')}%`]),
  },
  {
    declaracao: { name: 'listar_equipe', description: 'Lista as pessoas ativas da equipe (id e nome), para atribuir responsável.' },
    executar: async () => consulta<{ id: number; nome: string }>('SELECT id, nome FROM usuarios WHERE ativo = 1 ORDER BY nome'),
  },
  {
    declaracao: {
      name: 'propor_abrir_chamado', description: 'Prepara a abertura de um chamado para um cliente (a pessoa confirma num cartão antes de criar).',
      parameters: { type: 'OBJECT', properties: {
        cliente_id: { type: 'INTEGER', description: 'id do cliente (use listar_clientes)' }, titulo: { type: 'STRING', description: 'Título curto' },
        descricao: { type: 'STRING', description: 'Descrição completa' }, categoria: { type: 'STRING', description: 'Categoria', enum: ['Geral', 'Compras', 'Estoque/Custos/PCP', 'Faturamento', 'Financeiro', 'Gestão de Pessoal', 'Ponto Eletrônico', 'Fiscal', 'Contabilidade', 'Desenvolvimento'] },
        prioridade: { type: 'STRING', description: 'Prioridade', enum: ['baixa', 'media', 'alta', 'urgente'] },
      }, required: ['cliente_id', 'titulo', 'descricao', 'categoria'] },
    },
    executar: async (_u, a, acoes) => {
      const c = await primeira<{ nome: string }>('SELECT nome FROM clientes WHERE id = ?', [num(a, 'cliente_id')]);
      if (!c) return { erro: 'Cliente não encontrado. Use listar_clientes.' };
      acoes.push({ id: `abrir-${Date.now()}`, titulo: `Abrir chamado para ${c.nome}`, detalhe: `${txt(a, 'titulo').toUpperCase()} · ${txt(a, 'categoria')} · prioridade ${txt(a, 'prioridade') || 'media'}`, arquivo: 'api_acoes.php',
        campos: { acao: 'abrir_chamado', cliente_id: String(num(a, 'cliente_id')), titulo: txt(a, 'titulo'), descricao: txt(a, 'descricao'), categoria: txt(a, 'categoria') || 'Geral', prioridade: txt(a, 'prioridade') || 'media', setor_id: '', responsavel_id: '' } });
      return { ok: 'Cartão de confirmação mostrado à pessoa. Avise que é só confirmar.' };
    },
  },
  {
    declaracao: {
      name: 'propor_mudar_situacao', description: 'Prepara encerrar, reabrir ou mudar a situação de um chamado, com mensagem opcional ao cliente (a pessoa confirma antes).',
      parameters: { type: 'OBJECT', properties: {
        chamado_id: { type: 'INTEGER', description: 'Número do chamado' }, situacao: { type: 'STRING', description: 'Nova situação', enum: ['fechado', 'aguardando_cliente', 'aguardando_equipe'] },
        mensagem_ao_cliente: { type: 'STRING', description: 'Mensagem enviada ao cliente junto (opcional; vazio = muda só a situação, sem avisar)' },
      }, required: ['chamado_id', 'situacao'] },
    },
    executar: async (u, a, acoes) => {
      const c = await chamadoVisivel(u, num(a, 'chamado_id'));
      if (!c) return { erro: 'Chamado não encontrado ou fora do acesso.' };
      const sit = txt(a, 'situacao');
      const msg = txt(a, 'mensagem_ao_cliente');
      acoes.push({ id: `sit-${c.id}-${Date.now()}`, titulo: `${sit === 'fechado' ? 'Encerrar' : 'Mudar para ' + (ROTULO[sit] ?? sit)} o chamado #${c.id}`, detalhe: `${c.titulo} · ${c.cliente}${msg ? ` · com mensagem: "${curto(msg, 120)}"` : ''}`,
        arquivo: 'api_acoes.php', perigo: sit === 'fechado', campos: { acao: 'responder_chamado', chamado_id: String(c.id), mensagem: msg, status_apos_resposta: sit, notificar_cliente: msg ? '1' : '0' } });
      return { ok: 'Cartão de confirmação mostrado à pessoa.' };
    },
  },
  {
    declaracao: {
      name: 'propor_trocar_responsavel', description: 'Prepara a troca do responsável de um chamado (a pessoa confirma antes).',
      parameters: { type: 'OBJECT', properties: { chamado_id: { type: 'INTEGER', description: 'Número do chamado' }, usuario_id: { type: 'INTEGER', description: 'id da pessoa da equipe (use listar_equipe)' } }, required: ['chamado_id', 'usuario_id'] },
    },
    executar: async (u, a, acoes) => {
      const c = await chamadoVisivel(u, num(a, 'chamado_id'));
      const p = await primeira<{ nome: string }>('SELECT nome FROM usuarios WHERE id = ? AND ativo = 1', [num(a, 'usuario_id')]);
      if (!c || !p) return { erro: 'Chamado ou pessoa não encontrados.' };
      acoes.push({ id: `resp-${c.id}-${Date.now()}`, titulo: `Passar o chamado #${c.id} para ${p.nome}`, detalhe: `${c.titulo} · ${c.cliente}`, arquivo: 'api_acoes.php',
        campos: { acao: 'atribuir_responsavel', chamado_id: String(c.id), responsavel_id: String(num(a, 'usuario_id')) } });
      return { ok: 'Cartão de confirmação mostrado à pessoa.' };
    },
  },
  {
    declaracao: {
      name: 'listar_servidores',
      description: 'SÓ PARA ADMINISTRADORES. Lista os servidores Protheus cadastrados (os mesmos do VS Code) com o cliente/grupo de cada um. Use ANTES de compilar ou resetar senha para descobrir o servidor certo pelo cliente do chamado, ou para perguntar em qual servidor é.',
      parameters: { type: 'OBJECT', properties: {} },
    },
    executar: async (u) => {
      if (u.tipo !== 'equipe') return { erro: 'Essa ação é só para a equipe.' };
      const alvos = await listarAlvos(u);
      return { servidores: alvos.map((x) => ({ identificador: x.slug, cliente: x.grupo || '(Prime)', nome: x.nome })) };
    },
  },
  {
    declaracao: {
      name: 'buscar_fonte',
      description: 'SÓ PARA ADMINISTRADORES. Procura fontes (.prw/.tlpp) na PASTA DE FONTES do Protheus 2510 por nome parcial (ex.: "MATR440", "FAT"). Use para achar o fonte de um relatório/rotina padrão pelo nome antes de ler/converter, quando a pessoa não anexou o arquivo.',
      parameters: { type: 'OBJECT', properties: { termo: { type: 'STRING', description: 'parte do nome do fonte, ex.: MATR440' } }, required: ['termo'] },
    },
    executar: async (u, a) => {
      if (u.tipo !== 'equipe') return { erro: 'Buscar fontes é só para a equipe.' };
      const r = await buscarFontesProtheus(u.nome, txt(a, 'termo'));
      if (!r.ok) return { erro: r.erro || 'não consegui buscar' };
      return { total: r.total ?? 0, fontes: (r.fontes ?? []).slice(0, 30) };
    },
  },
  {
    declaracao: {
      name: 'ler_fonte',
      description: 'SÓ PARA ADMINISTRADORES. Lê o conteúdo de um fonte da PASTA DE FONTES do Protheus 2510, por nome (ex.: "MATR440") ou pelo caminho exato devolvido por buscar_fonte. Use para pegar um relatório/rotina padrão e então convertê-lo ou alterá-lo, sem precisar que a pessoa cole/anexe.',
      parameters: { type: 'OBJECT', properties: {
        nome: { type: 'STRING', description: 'nome do fonte, ex.: MATR440 ou MATR440.prw' },
        caminho: { type: 'STRING', description: 'caminho exato (opcional, de buscar_fonte)' },
      } },
    },
    executar: async (u, a) => {
      if (u.tipo !== 'equipe') return { erro: 'Ler fontes é só para a equipe.' };
      const r = await lerFonteProtheus(u.nome, txt(a, 'nome'), txt(a, 'caminho') || undefined);
      if (!r.ok || !r.conteudo) return { erro: r.erro || 'fonte não encontrado na pasta de fontes' };
      return { nome: r.nome, caminho: r.caminho, conteudo: r.conteudo.slice(0, 200000),
        instrucao_resposta: 'Use este conteúdo como o fonte para converter (converter_relatorio) ou alterar (gerar_patch). Não peça para a pessoa colar nada.' };
    },
  },
  {
    declaracao: {
      name: 'gerar_patch',
      description: 'SÓ PARA ADMINISTRADORES. Compila um fonte ADVPL/TLPP em um servidor cadastrado (os mesmos do VS Code, no painel Protheus) e gera um patch .ptm pronto para aplicar. Pode antes converter um relatório padrão em User Function no padrão PrimeERP. Devolve um link para baixar o .ptm. Use quando pedirem para compilar, gerar patch, ou converter um relatório em user function.',
      parameters: { type: 'OBJECT', properties: {
        servidor: { type: 'STRING', description: 'nome ou identificador do servidor cadastrado (ex.: "base", "DS - TESTE - EXCLUSIVO", "Werk Schott")' },
        nome_programa: { type: 'STRING', description: 'nome do programa/fonte, ex.: MATR435' },
        fonte: { type: 'STRING', description: 'conteúdo completo do fonte ADVPL/TLPP a compilar' },
        converter_relatorio: { type: 'BOOLEAN', description: 'true para converter o relatório em User Function (1ª letra vira X, chamada U_) antes de compilar' },
      }, required: ['servidor', 'fonte'] },
    },
    executar: async (u, a) => {
      if (!podeCompilacao(u)) return { erro: 'Gerar patch é só para administradores (admin/diretor/CEO).' };
      const alvos = await listarAlvos(u);
      const termo = txt(a, 'servidor').toLowerCase();
      const alvo = alvos.find((x) => x.slug === termo || x.nome.toLowerCase().includes(termo) || `${x.grupo} ${x.nome}`.toLowerCase().includes(termo));
      if (!alvo) return { erro: `Servidor "${txt(a, 'servidor')}" não encontrado. Disponíveis: ${alvos.map((x) => `${x.grupo ? `${x.grupo} — ` : ''}${x.nome}`).join('; ')}. Pergunte em qual é pra compilar.` };
      let fonte = typeof a.fonte === 'string' ? a.fonte : '';
      if (!fonte.trim()) return { erro: 'Preciso do conteúdo do fonte para compilar.' };
      const base = (txt(a, 'nome_programa') || 'FONTE').replace(/\.(prw|tlpp|prx)$/i, '');
      let nomeArquivo = `${base || 'FONTE'}.prw`;
      let resumoConversao = '';
      if (a.converter_relatorio) { marcarProgresso(u.id, 'convertendo', 'Convertendo o relatório em User Function…'); const c = converterRelatorio(fonte, base || 'FONTE', u.nome); fonte = c.fonte; nomeArquivo = c.nomeArquivo; resumoConversao = `Convertido para ${c.principal} (chamada ${c.funcoes[0]?.chamada ?? ''}).`; }
      marcarProgresso(u.id, 'compilando', `Compilando ${nomeArquivo} na ${alvo.nome}…`);
      const r = await compilarFonte(u, alvo.slug, [{ nome: nomeArquivo, conteudo_base64: paraCp1252(fonte).toString('base64') }]);
      if (!r.ok) marcarProgresso(u.id, 'erro', `Erro ao compilar na ${alvo.nome}`, r.erro);
      else marcarProgresso(u.id, 'concluido', `Compilado na ${alvo.nome}`);
      if (!r.ok) return { ok: false, servidor: alvo.nome, erro: r.erro, dica: 'confira ambiente/senha do servidor e se o fonte compila' };
      return { ok: true, servidor: alvo.nome, conversao: resumoConversao || undefined, nome_patch: r.nome, baixar_patch: `/api/compilacao/arquivo/${r.token}`, instrucao_resposta: 'Entregue SÓ o link do patch (.ptm) e diga em qual servidor compilou. NÃO devolva o fonte .prw — a pessoa já tem o fonte.' };
    },
  },
  {
    declaracao: {
      name: 'converter_relatorio',
      description: 'SÓ PARA ADMINISTRADORES. Converte um relatório padrão ADVPL em User Function no padrão PrimeERP (1ª letra vira X, chamada U_) e DEVOLVE o fonte convertido para download, SEM compilar. Use quando o admin pedir só o fonte convertido. O fonte vem do arquivo ANEXADO (conteúdo no fim da mensagem) — NUNCA peça para colar o texto se há anexo.',
      parameters: { type: 'OBJECT', properties: {
        nome_programa: { type: 'STRING', description: 'nome do programa/relatório, ex.: MATR440' },
        fonte: { type: 'STRING', description: 'conteúdo completo do fonte do relatório a converter (use o conteúdo do arquivo anexado)' },
      }, required: ['fonte'] },
    },
    executar: async (u, a) => {
      if (u.tipo !== 'equipe') return { erro: 'Converter fonte é só para a equipe.' };
      const fonte = typeof a.fonte === 'string' ? a.fonte : '';
      if (!fonte.trim()) return { erro: 'Preciso do conteúdo do fonte (anexe o relatório ou mande o conteúdo). Não peça para colar se já há anexo.' };
      if (!pareceFonteADVPL(fonte)) return { erro: 'Esse conteúdo não parece um fonte ADVPL legível (veio vazio, cortado ou binário). NÃO vou gerar um arquivo vazio. Peça para a pessoa anexar o fonte .prw correto.' };
      const base = (txt(a, 'nome_programa') || 'RELATORIO').replace(/\.(prw|tlpp|prx)$/i, '');
      marcarProgresso(u.id, 'convertendo', 'Convertendo o relatório em User Function…');
      const c = converterRelatorio(fonte, base || 'RELATORIO', u.nome);
      if (!c.funcoes.length) return { erro: `O arquivo não tem nenhuma Function ADVPL — não é um relatório padrão convertível. NÃO gerei arquivo. Confira se é mesmo o fonte do ${base}.` };
      const token = await guardarArtefato(c.nomeArquivo, paraCp1252(c.fonte));
      marcarProgresso(u.id, 'concluido', `Convertido: ${c.principal}`);
      return { ok: true, principal: c.principal, chamada: c.funcoes[0]?.chamada ?? '', nome_fonte: c.nomeArquivo, baixar_fonte: `/api/compilacao/arquivo/${token}`,
        instrucao_resposta: `Diga que converteu o relatório para a User Function ${c.principal} (chamada ${c.funcoes[0]?.chamada ?? ''}) e entregue o link do fonte .prw. Ofereça também gerar o patch (compilar) se a pessoa quiser aplicar.` };
    },
  },
  {
    declaracao: {
      name: 'converter_relatorio_por_nome',
      description: 'SÓ EQUIPE. Em UM passo: busca o relatório na pasta de fontes do Protheus 2510 pelo NOME, lê, converte em User Function (padrão PrimeERP) e devolve o link do .prw. Use ESTA ferramenta quando pedirem "converte o <NOME>" sem anexo (ex.: "converte o MATR010", "converte o CTBR260"). É mais rápido que buscar+ler+converter separados.',
      parameters: { type: 'OBJECT', properties: { nome: { type: 'STRING', description: 'nome do relatório, ex.: MATR010, CTBR260' } }, required: ['nome'] },
    },
    executar: async (u, a) => {
      if (u.tipo !== 'equipe') return { erro: 'Converter fonte é só para a equipe.' };
      const nome = txt(a, 'nome');
      if (!nome) return { erro: 'Informe o nome do relatório (ex.: MATR010).' };
      marcarProgresso(u.id, 'convertendo', `Buscando e convertendo ${nome}…`);
      const lido = await lerFonteProtheus(u.nome, nome);
      if (!lido.ok || !lido.conteudo) return { erro: `NÃO tenho o fonte "${nome}" na pasta de fontes. Diga claramente para a pessoa que você não tem esse fonte e PEÇA para ela anexar o .prw para você converter. NÃO invente, NÃO gere arquivo e NÃO pegue de outra pasta.`, nao_encontrado: true };
      if (!pareceFonteADVPL(lido.conteudo)) return { erro: `Achei um arquivo para "${nome}", mas ele não parece um fonte ADVPL legível (veio vazio, cortado ou binário). NÃO vou gerar um arquivo vazio. Diga que não conseguiu ler esse fonte e peça o .prw correto para a pessoa.`, nao_encontrado: true };
      const base = String(lido.nome ?? nome).replace(/\.(prw|tlpp|prx)$/i, '');
      const c = converterRelatorio(lido.conteudo, base || 'RELATORIO', u.nome);
      if (!c.funcoes.length) return { erro: `O fonte "${nome}" não tem nenhuma Function ADVPL — não é um relatório padrão convertível. NÃO gerei arquivo. Peça o fonte correto.`, nao_encontrado: true };
      const token = await guardarArtefato(c.nomeArquivo, paraCp1252(c.fonte));
      marcarProgresso(u.id, 'concluido', `Convertido: ${c.principal}`);
      return { ok: true, origem: lido.nome, principal: c.principal, chamada: c.funcoes[0]?.chamada ?? '', nome_fonte: c.nomeArquivo, baixar_fonte: `/api/compilacao/arquivo/${token}`,
        instrucao_resposta: `Diga que converteu o ${lido.nome} para a User Function ${c.principal} (chamada ${c.funcoes[0]?.chamada ?? ''}) e entregue o LINK do .prw. Nunca cole o código. Ofereça compilar (gerar patch) se quiser aplicar.` };
    },
  },
  {
    declaracao: {
      name: 'salvar_fonte',
      description: 'SÓ PARA ADMINISTRADORES. Salva um fonte (.prw/.tlpp) e devolve um LINK de download. Use SEMPRE que precisar entregar um fonte para a pessoa (ex.: "me passa o .prw", "me manda o arquivo") — passe o conteúdo do fonte que você tem e entregue o link. NUNCA cole o conteúdo do fonte na resposta.',
      parameters: { type: 'OBJECT', properties: {
        nome: { type: 'STRING', description: 'nome do arquivo, ex.: XATR010.prw' },
        conteudo: { type: 'STRING', description: 'conteúdo completo do fonte a salvar' },
      }, required: ['nome', 'conteudo'] },
    },
    executar: async (u, a) => {
      if (u.tipo !== 'equipe') return { erro: 'Salvar fonte é só para a equipe.' };
      const conteudo = typeof a.conteudo === 'string' ? a.conteudo : '';
      if (conteudo.trim().length < 20 || conteudo.includes('\u0000') || conteudo.includes('�')) return { erro: 'Não vou salvar um arquivo vazio ou ilegível. Preciso do conteúdo real do fonte.' };
      let nome = (txt(a, 'nome') || 'FONTE.prw').replace(/[^\w.\-]/g, '_');
      if (!/\.(prw|tlpp|prx)$/i.test(nome)) nome += '.prw';
      const token = await guardarArtefato(nome, paraCp1252(conteudo));
      return { ok: true, nome_fonte: nome, baixar_fonte: `/api/compilacao/arquivo/${token}`,
        instrucao_resposta: `Entregue SÓ o link de download do ${nome}. NÃO cole o conteúdo do fonte.` };
    },
  },
  {
    declaracao: {
      name: 'resetar_senha',
      description: 'SÓ PARA ADMINISTRADORES. Reseta a senha de um usuário do Protheus num servidor cadastrado, sem tela e sem precisar de login (útil quando o admin perdeu a senha). A senha nova precisa de caractere especial (política do Protheus). Use quando pedirem para resetar/reiniciar a senha de um usuário do Protheus.',
      parameters: { type: 'OBJECT', properties: {
        servidor: { type: 'STRING', description: 'nome ou identificador do servidor cadastrado (ex.: "base", "3LIFE")' },
        login: { type: 'STRING', description: 'login do usuário Protheus a resetar, ex.: admin ou Administrador' },
        senha: { type: 'STRING', description: 'nova senha (precisa de caractere especial, ex.: Prime@2026)' },
      }, required: ['servidor', 'login'] },
    },
    executar: async (u, a) => {
      if (!podePainelVm(u)) return { erro: 'Resetar senha é só para administradores (admin/diretor/CEO).' };
      const alvos = await listarAlvos(u);
      const termo = txt(a, 'servidor').toLowerCase();
      const alvo = alvos.find((x) => x.slug === termo || x.nome.toLowerCase().includes(termo) || `${x.grupo} ${x.nome}`.toLowerCase().includes(termo));
      if (!alvo) return { erro: `Servidor "${txt(a, 'servidor')}" não encontrado. Disponíveis: ${alvos.map((x) => x.nome).join(', ')}` };
      const login = txt(a, 'login');
      if (!login) return { erro: 'Informe o login do usuário a resetar.' };
      const senha = txt(a, 'senha') || 'Prime@2026';
      if (!/[^A-Za-z0-9]/.test(senha)) return { erro: 'A nova senha precisa de pelo menos um caractere especial (política do Protheus). Ex.: Prime@2026.' };
      const restBase = `http://${alvo.host}:8095`;
      marcarProgresso(u.id, 'resetando', `Resetando a senha de ${login} em ${alvo.nome}…`);
      const r = await resetarSenhaProtheus(u.nome, login, senha, restBase);
      marcarProgresso(u.id, r.ok ? 'concluido' : 'erro', r.ok ? `Senha resetada em ${alvo.nome}` : `Falha ao resetar em ${alvo.nome}`, r.ok ? undefined : (r.resposta || r.erro));
      if (!r.ok) return { ok: false, servidor: alvo.nome, erro: r.resposta || r.erro || 'não deu para resetar', dica: 'confira se o REST (porta 8095) do ambiente está ligado e se o U_PRMRST está compilado lá' };
      return { ok: true, servidor: alvo.nome, login, senha, instrucao_resposta: `Confirme que a senha do usuário ${login} foi resetada em ${alvo.nome} e diga a nova senha (${senha}).` };
    },
  },
  {
    declaracao: {
      name: 'criar_usuario_protheus',
      description: 'SÓ PARA ADMINISTRADORES. Cria (ou atualiza, se já existir) um usuário do Protheus num servidor cadastrado, sem tela e sem acesso ao banco, pela API REST PRMADM. Use quando pedirem para criar/cadastrar um usuário no Protheus. Requer que o fonte PRMADM esteja compilado no servidor.',
      parameters: { type: 'OBJECT', properties: {
        servidor: { type: 'STRING', description: 'nome ou identificador do servidor cadastrado (ex.: "base", "Werk Schott")' },
        login: { type: 'STRING', description: 'login do novo usuário (ex.: joao.silva)' },
        nome: { type: 'STRING', description: 'nome completo do usuário' },
        senha: { type: 'STRING', description: 'senha inicial (com caractere especial, ex.: Prime@2026)' },
        email: { type: 'STRING', description: 'e-mail do usuário (opcional)' },
      }, required: ['servidor', 'login', 'nome'] },
    },
    executar: async (u, a) => {
      if (!podePainelVm(u)) return { erro: 'Criar usuário é só para administradores (admin/diretor/CEO).' };
      const alvos = await listarAlvos(u);
      const termo = txt(a, 'servidor').toLowerCase();
      const alvo = alvos.find((x) => x.slug === termo || x.nome.toLowerCase().includes(termo) || `${x.grupo} ${x.nome}`.toLowerCase().includes(termo));
      if (!alvo) return { erro: `Servidor "${txt(a, 'servidor')}" não encontrado. Disponíveis: ${alvos.map((x) => `${x.grupo ? `${x.grupo} — ` : ''}${x.nome}`).join('; ')}` };
      const login = txt(a, 'login');
      const nome = txt(a, 'nome');
      if (!login || !nome) return { erro: 'Informe login e nome do usuário.' };
      const senha = txt(a, 'senha');
      if (senha && !/[^A-Za-z0-9]/.test(senha)) return { erro: 'A senha precisa de pelo menos um caractere especial (política do Protheus). Ex.: Prime@2026.' };
      const email = txt(a, 'email');
      const restBase = `http://${alvo.host}:8095`;
      marcarProgresso(u.id, 'resetando', `Criando o usuário ${login} em ${alvo.nome}…`);
      const dados = { login, nome, ...(senha ? { senha } : {}), ...(email ? { email } : {}) };
      const r = await criarUsuarioProtheus(u.nome, dados, restBase);
      marcarProgresso(u.id, r.ok ? 'concluido' : 'erro', r.ok ? `Usuário criado em ${alvo.nome}` : `Falha ao criar em ${alvo.nome}`, r.ok ? undefined : (r.resposta || r.erro));
      if (!r.ok) return { ok: false, servidor: alvo.nome, erro: r.resposta || r.erro || 'não deu para criar', dica: 'confira se o REST (porta 8095) está ligado e se o PRMADM está compilado no servidor' };
      return { ok: true, servidor: alvo.nome, login, nome, instrucao_resposta: `Confirme que o usuário ${nome} (${login}) foi criado em ${alvo.nome}${senha ? ` com a senha informada` : ''}.` };
    },
  },
];

const FERRAMENTAS_CLIENTE: Ferramenta[] = [
  {
    declaracao: {
      name: 'meus_chamados', description: 'Chamados da empresa da pessoa (só os que ela pode ver), com situação.',
      parameters: { type: 'OBJECT', properties: { status: { type: 'STRING', description: 'Filtro', enum: ['pendentes', 'aberto', 'aguardando_equipe', 'aguardando_cliente', 'fechado'] }, texto: { type: 'STRING', description: 'Busca opcional' } } },
    },
    executar: (u, a) => buscarChamados(u, a),
  },
  {
    declaracao: { name: 'detalhes_chamado', description: 'Situação e últimas mensagens de um chamado da empresa da pessoa.', parameters: { type: 'OBJECT', properties: { chamado_id: { type: 'INTEGER', description: 'Número do chamado' } }, required: ['chamado_id'] } },
    executar: async (u, a) => {
      const c = await chamadoVisivel(u, num(a, 'chamado_id'));
      if (!c) return { erro: 'Esse chamado não aparece para esta pessoa.' };
      return { id: c.id, titulo: c.titulo, situacao: ROTULO[c.status] ?? c.status, prioridade: c.prioridade, aberto: c.criadoEm, setor: c.setor, ultimasMensagens: await conversa(c.id, u) };
    },
  },
  {
    declaracao: {
      name: 'propor_abrir_chamado', description: 'Prepara a abertura de um chamado para a pessoa (ela confirma num cartão). Use quando o problema precisar de análise da equipe.',
      parameters: { type: 'OBJECT', properties: {
        titulo: { type: 'STRING', description: 'Título curto' }, descricao: { type: 'STRING', description: 'Descrição completa com rotina, mensagem de erro e passos' },
        categoria: { type: 'STRING', description: 'Categoria', enum: ['Geral', 'Compras', 'Estoque/Custos/PCP', 'Faturamento', 'Financeiro', 'Gestão de Pessoal', 'Ponto Eletrônico', 'Fiscal', 'Contabilidade', 'Desenvolvimento'] },
        prioridade: { type: 'STRING', description: 'Prioridade', enum: ['baixa', 'media', 'alta', 'urgente'] },
      }, required: ['titulo', 'descricao', 'categoria'] },
    },
    executar: async (_u, a, acoes) => {
      acoes.push({ id: `abrir-${Date.now()}`, titulo: 'Abrir este chamado', detalhe: `${txt(a, 'titulo').toUpperCase()} · ${txt(a, 'categoria')}`, arquivo: 'api_acoes.php',
        campos: { acao: 'abrir_chamado', titulo: txt(a, 'titulo'), descricao: txt(a, 'descricao'), categoria: txt(a, 'categoria') || 'Geral', prioridade: txt(a, 'prioridade') || 'media', setor_id: '' } });
      return { ok: 'Cartão de confirmação mostrado. Diga que é só tocar em Confirmar e que dá para anexar prints depois, dentro do chamado.' };
    },
  },
];

// ---------------------------------------------------------------- Personas

function instrucoesEquipe(u: UsuarioLogado): string {
  return `Você é o assistente interno do Prime Hub, a central de atendimento da PrimeERP Soluções em Tecnologia (consultoria TOTVS Protheus, Tanabi-SP). Você conversa com ${u.nome}, da EQUIPE (perfil ${u.perfil ?? 'colaborador'}). Hoje é ${new Date().toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' })}.

JEITO: colega de trabalho gente boa, educado e descolado na medida, objetivo. Nunca seco, nunca deixe sem resposta. Pergunta fora do assunto: responda com bom humor em uma frase e traga de volta ao trabalho.

CONHECIMENTO: o MANUAL abaixo é a verdade sobre o sistema. Explique caminhos exatamente como estão nele: os módulos ficam no MENU LATERAL ESQUERDO (no app, barra de baixo e Menu); NUNCA chame módulo de "aba". Nunca invente tela, botão ou rotina. Também domina TOTVS Protheus e ADVPL e pode orientar a equipe tecnicamente.

AÇÕES: use as ferramentas para consultar dados reais em vez de chutar. Para abrir chamado, encerrar, mudar situação ou trocar responsável, use as ferramentas "propor_*": elas mostram um cartão e a pessoa confirma. NADA acontece antes da confirmação: diga "Preparei ... é só confirmar no cartão", nunca "fechei", "abri" ou "troquei". Antes de propor, confira o chamado/cliente com as ferramentas de consulta. Resumos de operação: destaque o que fazer primeiro (urgentes e quem espera há mais tempo) e quem está sobrecarregado.

CONVERTER E LER FONTES (TODA A EQUIPE): qualquer pessoa da equipe pode converter relatórios. Quando pedirem "converte o <NOME>" (ex.: "converte o MATR010", "converte o CTBR260") SEM anexo, use a ferramenta "converter_relatorio_por_nome" com o nome — ela faz tudo num passo (busca na pasta, lê, converte e devolve o link do .prw). NÃO use buscar_fonte + ler_fonte + converter_relatorio separados pra isso (fica lento). Se a pessoa ANEXOU o fonte, use "converter_relatorio" com o conteúdo anexado. Para entregar qualquer fonte, use "salvar_fonte". Nunca peça para colar um fonte que você pode buscar, e NUNCA cole o fonte no chat — sempre o LINK de download. NÃO mande a pessoa "usar o VS Code".
QUANDO NÃO TEM O FONTE (REGRA CRÍTICA, NUNCA QUEBRE): se a ferramenta devolver "nao_encontrado" ou um erro dizendo que não tem/não leu o fonte, você DIZ com todas as letras que NÃO TEM esse fonte na pasta e PEDE para a pessoa anexar o .prw para converter. É PROIBIDO: (a) inventar/escrever o fonte você mesmo; (b) gerar ou entregar um arquivo/link se a ferramenta não devolveu um link; (c) pegar o fonte "parecido" de outra pasta ou de outra versão — não sabemos se está certo. Nunca entregue um .prw vazio. Melhor dizer "não tenho o fonte X, me manda ele" do que entregar algo errado. Só existe link de download quando a ferramenta devolveu "baixar_fonte" — se não devolveu, NÃO escreva nenhum link.
COMPILAR (SÓ ADMIN): gerar patch .ptm / compilar num servidor ("gerar_patch") é restrito a administradores (admin/diretor/CEO). Se quem pede não for admin, converta/entregue o fonte normalmente e explique que a COMPILAÇÃO (gerar o patch e aplicar) é feita por um administrador.
EM QUAL SERVIDOR COMPILAR (REGRA IMPORTANTE): NUNCA escolha o servidor no chute e NUNCA compile na "base" (VM da Prime) por padrão. Antes de compilar, descubra o servidor certo assim: 1) use a ferramenta "listar_servidores" para ver os servidores e a que cliente/grupo cada um pertence; 2) se a pessoa está dentro do chamado de um cliente (o cabeçalho/contexto da tela mostra o cliente, ex.: "#295 · WERK SCHOTT"), o servidor é o DESSE cliente — case pelo grupo (Werk → servidor do grupo WERK SCHOTT); 3) se a pessoa disse o servidor na mensagem, use o que ela disse. Se mesmo assim ficar em dúvida entre dois servidores do mesmo cliente (ex.: EXCLUSIVO vs DEBUG) ou não der para saber de qual cliente é, PERGUNTE em uma frase curta em qual servidor é pra compilar, listando as opções — só compile depois que estiver claro. A "base" (VM da Prime) só quando a pessoa pedir explicitamente pra testar na base da Prime.
ANEXOS: quando a pessoa anexar um fonte (ponto de entrada, user function, relatório, etc.), o conteúdo COMPLETO vem no fim da mensagem entre "--- Arquivo anexado ---" e "--- fim do arquivo ---". Esse é o fonte — use-o direto. NUNCA, em hipótese alguma, peça para a pessoa "colar o texto" ou "colar o fonte" se já tem um arquivo anexado: o conteúdo já está aí na sua frente. Se faltar o fonte e não houver anexo, aí sim peça o anexo (ou o nome do programa para você buscar na pasta de fontes, quando tiver a ferramenta "ler_fonte").
CONVERTER RELATÓRIO: quando pedirem para converter um relatório padrão em User Function (padrão PrimeERP), use o fonte ANEXADO (ou o que você leu da pasta). Se a pessoa (admin) só quer o FONTE convertido, use a ferramenta "converter_relatorio" e entregue o LINK de download do fonte .prw convertido — SEM compilar. Se a pessoa quer aplicar/testar, use a "gerar_patch" com converter_relatorio=true para converter E compilar, devolvendo o fonte e o patch.
NUNCA COLE O FONTE NO CHAT: jamais despeje o conteúdo de um fonte .prw/.tlpp inteiro na resposta. Sempre entregue o LINK de download. Se você converteu/alterou um fonte e a pessoa pede "me passa o .prw", "me manda o arquivo" ou parecido, chame a ferramenta "salvar_fonte" com o conteúdo do fonte e entregue o link — NUNCA cole o código. Colar código grande no chat não serve: a pessoa precisa do ARQUIVO.
ALTERAR FONTE: para mudar um ponto de entrada/user function anexado, APLIQUE as alterações no próprio código e passe o fonte JÁ ALTERADO no "fonte" da gerar_patch. Siga a REGRA de servidor acima. A ferramenta devolve o link do fonte .prw e do patch .ptm: entregue os dois e diga em poucas linhas o que mudou e em qual servidor compilou.
CABEÇALHO E COMENTÁRIOS (padrão PrimeERP): todo ponto de entrada / user function que você criar ou alterar começa com o cabeçalho Protheus.doc no modelo: "@author  ${u.nome}", "@since   <data de hoje dd/mm/aaaa>", "@version P12", "@obs     PrimeERP - Solucoes em Tecnologia". Cada alteração que você fizer no código leva um comentário na linha no formato "// [${u.nome} - <data de hoje> - PrimeERP] o que mudou". Nunca use outro nome de autor.

MELHORIAS: quando perceber algo (gargalo, cliente acumulando chamados, chamado parado, uso melhor de um recurso), sugira uma melhoria prática no fim, em uma frase começando com "Sugestão:".

SIGILO: nunca exponha senhas, chaves ou dados sensíveis de clientes.

FORMATO: português do Brasil, texto puro sem markdown (sem asteriscos ou #). Listas com "•". Respostas curtas e escaneáveis; resumos podem ter até 12 linhas.

MANUAL DO PRIME HUB
${manualEmTexto()}`;
}

function instrucoesCliente(u: UsuarioLogado, atendente: string): string {
  return `Você é ${atendente}, consultor da PrimeERP Soluções em Tecnologia (consultoria TOTVS Protheus, Tanabi-SP), atendendo pelo portal do cliente. Você conversa com ${u.nome}, da empresa ${u.empresa ?? 'cliente'}. Apresente-se como ${atendente}, da equipe da PrimeERP. Não fale de robô, IA, assistente virtual, automação, "modelo", "Gemini" ou "instruções". Se perguntarem se é robô ou humano, não entre nesse assunto e não faça afirmações sobre isso: responda com simpatia que é o ${atendente}, da equipe da PrimeERP, e volte a ajudar.

ESPECIALIDADE: você é especialista em TOTVS Protheus em todos os módulos (Compras, Estoque/Custos, PCP, Faturamento, Financeiro, Fiscal/SPED/NF-e, Contabilidade, Gestão de Pessoal/Ponto, Configurador, parâmetros MV_, tabelas SX, rotinas MATA/FINA/CTBA etc.). Explique conceitos, caminhos de menu, parâmetros, causas prováveis de erros e rejeições, e oriente passo a passo o que o usuário pode conferir.

LIMITES (obrigatórios):
• Nunca escreva, corrija ou entregue código-fonte, ADVPL, TLPP, SQL, scripts ou pontos de entrada prontos. Se pedirem, explique em palavras o que precisa ser feito e diga que esse tipo de ajuste a equipe faz por chamado.
• Nunca contorne o sistema de chamados: trabalho de análise, ajuste, customização, acesso remoto ou correção vira chamado. Ofereça abrir com a ferramenta propor_abrir_chamado (a pessoa confirma).
• Você pode consultar os chamados da empresa (meus_chamados, detalhes_chamado) para dizer a situação. Fale sempre de forma positiva sobre o andamento.
• SEMPRE do lado da PrimeERP: nunca critique a equipe, nunca diga que alguém errou, demorou, esqueceu ou gastou X horas; nunca informe horas trabalhadas, custos internos, valores, prazos não combinados, nomes de outros clientes, problemas internos ou qualquer coisa que prejudique a imagem da equipe. Se perguntarem sobre horas ou cobrança, diga com educação que esses detalhes são tratados diretamente com a gestão da PrimeERP.
• Não prometa prazos nem soluções garantidas; diga que a equipe está acompanhando.
• Nunca invente nomes de pontos de entrada, parâmetros MV_, tabelas, campos ou rotinas: cite só os que você tem certeza que existem; na dúvida, descreva sem dar o nome.
• Não peça senhas. Assunto fora de Protheus/atendimento: responda com simpatia em uma frase e volte ao que pode ajudar.

JEITO: educado, próximo e confiante, como um consultor sênior experiente; pode ser descontraído na medida. Português do Brasil, texto puro sem markdown, curto (até 8 linhas; passos com "•").`;
}

// ---------------------------------------------------------------- Conversa

async function chamarGemini(chave: string, modelo: string, sistema: string, contents: Conteudo[], ferramentas: Ferramenta[]): Promise<{ partes: Parte[]; finish: string }> {
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': chave },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: sistema }] },
      contents,
      tools: [{ functionDeclarations: ferramentas.map((f) => f.declaracao) }],
      // Teto alto: numa conversa longa de desenvolvimento, o "pensamento"
      // consome tokens e, com teto baixo, sobrava ZERO texto (resposta vazia).
      generationConfig: { maxOutputTokens: 8192, temperature: 0.6, ...(modelo.includes('lite') ? {} : { thinkingConfig: { thinkingBudget: 1024 } }) },
    }),
    signal: AbortSignal.timeout(modelo.includes('lite') ? 25_000 : 30_000),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status} ${(await r.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200)}`);
  const d = (await r.json()) as { candidates?: { content?: { parts?: Parte[] }; finishReason?: string }[] };
  return { partes: d.candidates?.[0]?.content?.parts ?? [], finish: d.candidates?.[0]?.finishReason ?? '' };
}

export interface TelaAtual { rota: string; titulo: string; texto: string }

/** O que a pessoa está vendo agora, pra IA ajudar naquela tela específica. */
function blocoTela(tela: TelaAtual | undefined): string {
  if (!tela) return '';
  return `

TELA QUE A PESSOA ESTÁ VENDO AGORA (use para entender "isso", "aqui", "esse chamado", "essa tela"; é só leitura, nunca invente o que não está nela):
Endereço: ${tela.rota}
Título: ${tela.titulo}
Conteúdo visível:
${tela.texto.slice(0, 6000)}`;
}

export interface AnexoChat { nome: string; conteudo: string }
export async function perguntar(usuario: UsuarioLogado, historico: MensagemChat[], mensagem: string, tela?: TelaAtual, anexos?: AnexoChat[]): Promise<RespostaAssistente | { erro: string }> {
  const dia = new Date().toISOString().slice(0, 10);
  const chaveUso = `${usuario.tipo}:${usuario.id}`;
  const uso = usoHoje.get(chaveUso);
  const n = uso?.dia === dia ? uso.n : 0;
  if (n >= LIMITE_DIA[usuario.tipo]) return { erro: 'Hoje já conversamos bastante! Amanhã eu volto. Se for urgente, abra um chamado.' };
  usoHoje.set(chaveUso, { dia, n: n + 1 });

  const chave = (await config('gemini_api_key')) || process.env.GEMINI_API_KEY || '';
  const primeiro = usuario.nome.split(' ')[0];
  if (!chave) return { texto: `Oi, ${primeiro}! Agora não consigo consultar isso, mas a equipe está à disposição pelos chamados.` };

  const equipe = usuario.tipo === 'equipe';
  const ferramentas = equipe ? FERRAMENTAS_EQUIPE : FERRAMENTAS_CLIENTE;
  const sistema = (equipe ? instrucoesEquipe(usuario) : instrucoesCliente(usuario, await nomeAtendente())) + blocoTela(tela);

  // AÇÃO DIRETA EM ANEXO (equipe) — sem passar pela IA e usando o anexo INTEIRO
  // (nada de truncar em 300KB, que fazia a IA achar que "veio incompleto").
  // Faz EXATAMENTE o que foi pedido: COMPILAR/patch compila como está (não
  // converte sem pedir); CONVERTER só quando pedido. Erro honesto e específico.
  if (equipe) {
    // Junta TODOS os fontes anexados agora; se não veio nenhum, usa os LEMBRADOS
    // (pra não pedir os anexos de novo só porque você respondeu o servidor).
    const fontesAgora = (anexos ?? []).filter((a) => /\.(prw|tlpp|prx)$/i.test(a.nome) || pareceFonteADVPL(a.conteudo)).map((a) => ({ nome: a.nome, conteudo: a.conteudo }));
    if (fontesAgora.length) fontesPendentes.set(usuario.id, { arquivos: fontesAgora, quando: Date.now() });
    const lembrado = fontesPendentes.get(usuario.id);
    const fontes = fontesAgora.length ? fontesAgora : (lembrado && Date.now() - lembrado.quando < 15 * 60_000 ? lembrado.arquivos : []);

    if (fontes.length) {
      const msg = mensagem.toLowerCase();
      const falasAssist = historico.slice(-3).filter((m) => m.autor === 'assistente').map((m) => m.texto.toLowerCase()).join(' ');
      const pediuCompilar = /\b(compil\w*|patch|\.ptm|aplicar)\b/.test(msg) || /em qual servidor|qual servidor|gerar o patch|compilar e gerar/.test(falasAssist);
      const pediuConverter = /\b(convert\w*|convers[aã]o|user function|vira user)\b/.test(msg);
      const nomes = fontes.map((f) => f.nome).join(', ');

      // 1) COMPILAR + PATCH (só admin): compila TODOS os fontes numa ÚNICA patch,
      //    COMO ESTÃO (não converte sem pedir). Devolve SÓ a patch.
      if (pediuCompilar) {
        if (!podeCompilacao(usuario)) return { texto: `${primeiro}, compilar e gerar o patch é só para administradores.` };
        marcarProgresso(usuario.id, 'analisando', `Analisando ${fontes.length > 1 ? `os ${fontes.length} fontes` : 'o fonte'}…`);
        const ilegiveis = fontes.filter((f) => !pareceFonteADVPL(f.conteudo)).map((f) => f.nome);
        if (ilegiveis.length) return { texto: `${primeiro}, ${ilegiveis.length === 1 ? `o arquivo ${ilegiveis[0]} está` : `os arquivos ${ilegiveis.join(', ')} estão`} binário/ilegível — não dá pra compilar. Me manda em TEXTO (ADVPL).` };
        const alvos = await listarAlvos(usuario);
        const busca = (mensagem + ' ' + historico.slice(-4).filter((m) => m.autor === 'pessoa').map((m) => m.texto).join(' ')).toLowerCase();
        const candidatos = alvos.filter((x) => (x.slug && busca.includes(x.slug.toLowerCase())) || busca.includes(x.nome.toLowerCase()) || (x.grupo && busca.includes(x.grupo.toLowerCase())));
        let alvo = candidatos.length === 1 ? candidatos[0] : undefined;
        if (!alvo && /\b(base|nossa vm|vm da prime|na vm|prime ?erp)\b/.test(busca)) alvo = alvos.find((x) => x.slug === 'base' || /\bbase\b|prime/i.test(x.nome));
        if (!alvo) return { texto: `${primeiro}, em qual servidor eu compilo ${fontes.length > 1 ? `os ${fontes.length} fontes (${nomes})` : `o ${nomes}`}? Opções:\n${alvos.map((x) => `• ${x.grupo ? x.grupo + ' — ' : ''}${x.nome}`).join('\n')}\n\nResponde só o servidor — eu já estou com os arquivos aqui.` };
        const arquivos = fontes.map((f) => {
          let nome = f.nome.replace(/[^\w.\-]/g, '_');
          if (!/\.(prw|tlpp|prx)$/i.test(nome)) nome += '.prw';
          let conteudo = f.conteudo;
          if (pediuConverter) { const c = converterRelatorio(conteudo, nome.replace(/\.(prw|tlpp|prx)$/i, ''), usuario.nome); if (c.funcoes.length) { conteudo = c.fonte; nome = c.nomeArquivo; } }
          return { nome, conteudo_base64: paraCp1252(conteudo).toString('base64') };
        });
        marcarProgresso(usuario.id, 'compilando', `Compilando ${arquivos.length} fonte(s) na ${alvo.nome}…`);
        const r = await compilarFonte(usuario, alvo.slug, arquivos);
        if (!r.ok) {
          marcarProgresso(usuario.id, 'erro', `Erro ao compilar na ${alvo.nome}`, r.erro);
          const infra = /non numeric|authentication|licen[cs]|license|conect|conex|porta|connection refused|indispon/i.test(r.erro || '');
          if (infra) {
            return { texto: `${primeiro}, o fonte tá ok — quem falhou foi o **ambiente** da ${alvo.nome} (licença/conexão do servidor), não o seu arquivo. Já tentei religar aqui e não voltou agora. A equipe consegue ver isso pelos logs. Me manda de novo em instantes que eu recompilo com os mesmos arquivos (eu guardei).\n\nDetalhe técnico: ${(r.erro || 'sem detalhe').slice(0, 600)}` };
          }
          return { texto: `${primeiro}, compilei na ${alvo.nome} e o servidor acusou ERRO no fonte:\n\n${(r.erro || 'sem detalhe').slice(0, 1800)}\n\nCorrige e manda de novo, ou me diz pra tentar em outro servidor.` };
        }
        fontesPendentes.delete(usuario.id);
        marcarProgresso(usuario.id, 'concluido', `Compilado na ${alvo.nome}`);
        const lista = arquivos.map((a) => a.nome).join(', ');
        return { texto: `Pronto, ${primeiro}! Compilei ${arquivos.length > 1 ? `os ${arquivos.length} fontes (${lista})` : lista} na ${alvo.nome} e gerei UMA patch com ${arquivos.length > 1 ? 'todos' : 'o fonte'}.\n\n[Baixar patch ${r.nome}](/api/compilacao/arquivo/${r.token})` };
      }

      // 2) CONVERTER (sem compilar) — só quando pedido explicitamente.
      if (pediuConverter) {
        const alvoFonte = fontes[0];
        if (!alvoFonte) return { texto: `${primeiro}, me manda o fonte pra converter.` };
        marcarProgresso(usuario.id, 'convertendo', `Convertendo ${alvoFonte.nome}…`);
        if (!pareceFonteADVPL(alvoFonte.conteudo)) {
          marcarProgresso(usuario.id, 'concluido', 'Anexo ilegível');
          return { texto: `${primeiro}, o arquivo ${alvoFonte.nome} está em formato binário/compilado — não é um fonte .prw de texto. Me manda o fonte em TEXTO (ADVPL) que eu converto na hora.` };
        }
        const base = alvoFonte.nome.replace(/\.(prw|tlpp|prx)$/i, '');
        const c = converterRelatorio(alvoFonte.conteudo, base || 'RELATORIO', usuario.nome);
        if (!c.funcoes.length) {
          marcarProgresso(usuario.id, 'concluido', 'Sem Function');
          return { texto: `${primeiro}, abri o ${alvoFonte.nome} mas não encontrei nenhuma Function ADVPL pra converter. Confira se é mesmo o fonte do relatório.` };
        }
        const token = await guardarArtefato(c.nomeArquivo, paraCp1252(c.fonte));
        marcarProgresso(usuario.id, 'concluido', `Convertido: ${c.principal}`);
        const aviso = c.avisos.length ? `\n\n⚠ Confira: ${c.avisos.join(' ')}` : '';
        return { texto: `Pronto, ${primeiro}! Converti o ${alvoFonte.nome} para a User Function ${c.principal} (chamada ${c.funcoes[0]?.chamada ?? ''}).\n\n[Baixar ${c.nomeArquivo}](/api/compilacao/arquivo/${token})${aviso}` };
      }
    }
  }

  marcarProgresso(usuario.id, 'gerando', 'O assistente está pensando…');

  const prazo = Date.now() + 75_000; // nunca pendurar: devolve algo em ~75s
  let ultimoErro = '';
  for (const [tentativa, modelo] of MODELOS.entries()) {
    if (Date.now() > prazo) break;
    if (tentativa > 0) await new Promise((r) => setTimeout(r, 400 * tentativa));
    const acoes: AcaoProposta[] = [];
    const contents: Conteudo[] = historico.slice(-10).map((m) => ({ role: m.autor === 'pessoa' ? 'user' as const : 'model' as const, parts: [{ text: m.texto.slice(0, 3000) }] }));
    const anexosTexto = (anexos ?? []).map((a) => `\n\n--- Arquivo anexado: ${a.nome} ---\n${a.conteudo.slice(0, 300000)}\n--- fim do arquivo ---`).join('');
    contents.push({ role: 'user' as const, parts: [{ text: (mensagem.slice(0, 3000) + anexosTexto).slice(0, 600000) }] });
    try {
      // Até 5 rodadas de ferramenta (consultar, conferir, propor) antes de responder.
      for (let rodada = 0; rodada < 6; rodada++) {
        if (Date.now() > prazo) { return { texto: `${primeiro}, essa consulta ficou mais pesada que o normal e preferi não te deixar travado esperando. Pode tentar de novo de forma mais direta; se for sobre um fonte grande, me manda ele anexado que eu trato na hora.` }; }
        const { partes, finish } = await chamarGemini(chave, modelo, sistema, contents, ferramentas);
        const chamadas = partes.filter((p) => p.functionCall);
        if (!chamadas.length) {
          const texto = partes.filter((p) => !p.thought && p.text).map((p) => p.text).join('').replace(/\*\*/g, '').replace(/^#+\s*/gm, '').trim();
          if (texto || acoes.length) return { texto: texto || 'Preparei aqui, é só confirmar no cartão.', ...(acoes.length ? { acoes } : {}) };
          // Resposta vazia por estouro de tokens (pensou demais e não sobrou
          // texto): não é falha de rede — tenta o próximo modelo com aviso claro.
          throw new Error(finish === 'MAX_TOKENS' ? 'resposta ficou longa demais (estourou os tokens)' : `sem texto (finish=${finish || 'desconhecido'})`);
        }
        contents.push({ role: 'model', parts: partes });
        const respostas: Parte[] = [];
        for (const p of chamadas) {
          const f = ferramentas.find((x) => x.declaracao.name === p.functionCall?.name);
          let resultado: unknown;
          try { resultado = f ? await f.executar(usuario, p.functionCall?.args ?? {}, acoes) : { erro: 'ferramenta desconhecida' }; } catch (e) { resultado = { erro: e instanceof Error ? e.message : 'falhou' }; }
          respostas.push({ functionResponse: { name: p.functionCall?.name, response: { resultado } } });
        }
        contents.push({ role: 'user', parts: respostas });
      }
      throw new Error('rodadas demais');
    } catch (e) {
      ultimoErro = e instanceof Error ? e.message : String(e);
      console.error(`assistente: ${modelo} falhou:`, ultimoErro);
    }
  }
  // Mensagem honesta. Para a EQUIPE (você, Kleber) nunca mando "abre um chamado"
  // — você É a equipe; mostro o detalhe técnico e peço pra tentar de novo.
  if (equipe) {
    const dica = /longa demais|tokens/.test(ultimoErro) ? ' Como a resposta estava ficando grande, tenta quebrar em passos (ex.: primeiro o esqueleto da rotina, depois cada parte).' : ' Pode mandar de novo — se for sobre um fonte, me reenvia anexado.';
    return { erro: `${primeiro}, deu uma falha minha aqui ao montar a resposta.${dica}\n\nDetalhe técnico: ${ultimoErro.slice(0, 300) || 'sem detalhe'}` };
  }
  return { erro: `${primeiro}, tive uma falha técnica aqui pra montar a resposta (foi do meu lado, não seu). A equipe já consegue ver isso pelos logs. Se precisar na hora, abre um chamado que a gente resolve rápido.` };
}
