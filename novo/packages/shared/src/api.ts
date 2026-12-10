import type { StatusChamado } from './tema';

/** Contrato da API nova (apps/api) -- usado pelo site e pelo app Android. */

export type TipoLogin = 'equipe' | 'cliente';

export interface PedidoLogin {
  tipo: TipoLogin;
  email: string;
  senha: string;
  /** Token de "lembrar este aparelho" (pula o código por 30 dias). */
  dispositivo?: string;
}

export interface Sessao {
  token: string;
  usuario: UsuarioLogado;
  /** Quando a pessoa marcou "lembrar este aparelho". */
  dispositivo?: string;
}

/** Verificação em duas etapas: senha certa -> código enviado por e-mail. */
export interface DesafioCodigo {
  etapa: 'codigo';
  desafio: string;
  /** E-mail mascarado pra onde o código foi (ex.: k***s@primeerp.com.br). */
  destino: string;
}

export type RespostaLogin = Sessao | DesafioCodigo;

export interface PedidoCodigo {
  desafio: string;
  codigo: string;
  lembrar: boolean;
  aparelho: string;
}

export interface UsuarioLogado {
  tipo: TipoLogin;
  id: number;
  nome: string;
  email: string | null;
  foto: string | null;
  perfil: string | null;
  /** Cliente: empresa a que pertence. */
  clienteId: number | null;
  empresa: string | null;
}

/**
 * Versão obrigatória do app Android: ao abrir, o app compara o próprio
 * versionCode com `versaoMinima`; se for menor, bloqueia tudo e só deixa
 * instalar a nova. Nunca abre numa versão velha.
 */
export interface VersaoApp {
  versao: string;
  versaoCodigo: number;
  versaoMinima: number;
  urlApk: string;
  tamanhoBytes: number | null;
  publicadoEm: string | null;
  novidades: string[];
}

export interface Kpi {
  rotulo: string;
  valor: number;
  /** Variação percentual contra o período anterior (null = sem base). */
  variacao: number | null;
  /** true = subir é bom (ex.: fechados); false = subir é ruim (ex.: pendentes). */
  subirEhBom: boolean;
  sufixo?: string;
}

export interface PontoSemana {
  semana: string;
  abertos: number;
  fechados: number;
}

export interface ItemRanking {
  id: number;
  nome: string;
  valor: number;
  foto?: string | null;
}

export interface ChamadoResumo {
  id: number;
  titulo: string;
  status: StatusChamado;
  prioridade: 'baixa' | 'media' | 'alta' | 'urgente';
  cliente: string | null;
  clienteId: number | null;
  /** Caminho do logo da empresa (ex.: assets/avatars/logo-3.png). */
  clienteLogo: string | null;
  responsavel: string | null;
  criadoEm: string;
  atualizadoEm: string;
  /** Horas desde a última mensagem do cliente sem resposta nossa. */
  horasEsperando: number | null;
  responsavelFoto?: string | null;
  /** Quem escreveu por último no chamado (pessoa, não a empresa). */
  ultimo?: { nome: string; foto: string | null; tipo: 'equipe' | 'cliente'; em: string } | null;
}

export interface Dashboard {
  geradoEm: string;
  kpis: {
    pendentesNossos: Kpi;
    abertos30d: Kpi;
    fechados30d: Kpi;
    primeiraRespostaHoras: Kpi;
    resolucaoHoras: Kpi;
    urgentesPendentes: Kpi;
  };
  porStatus: Record<StatusChamado, number>;
  semanas: PontoSemana[];
  porCliente: ItemRanking[];
  porResponsavel: ItemRanking[];
  maisAntigos: ChamadoResumo[];
  ia: {
    analises30d: number;
    respondidasSozinha30d: number;
    sugestoes30d: number;
    tokens30d: number;
  };
}

export interface ListaChamados {
  itens: ChamadoResumo[];
  total: number;
}

export interface LinkClassico {
  url: string;
}

export interface ClienteResumo {
  id: number;
  nome: string;
  status: 'ativo' | 'pausado' | 'inativo' | string;
  logo: string | null;
  contatoNome: string | null;
  contatoEmail: string | null;
  pendentes: number;
  urgentes: number;
  totalChamados: number;
  documentos: number;
  kpis: number;
  treinamentos: number;
}

export interface Pessoa {
  id: number;
  nome: string;
  email: string | null;
  telefone: string | null;
  foto: string | null;
  setor: string | null;
  portalAtivo: boolean;
  documento?: string | null;
  master?: boolean;
  setorIds?: number[];
  acessoForaHorario?: boolean;
  bloqueadoWhatsapp?: boolean;
}

export interface Documento {
  id: number;
  titulo: string;
  descricao?: string | null;
  categoria: string | null;
  setor: string | null;
  arquivo: string;
  tamanho: number;
  criadoEm: string;
}

export interface Treinamento {
  id: number;
  titulo: string;
  tipo: string | null;
  status: string;
  setor: string | null;
  inicio: string | null;
  link: string | null;
}

export interface ClienteDetalhe {
  cliente: ClienteResumo & { cnpj: string | null; contatoTelefone: string | null; observacoes: string | null; responsavelInterno: string | null; responsavelInternoId: number | null; contatoDocumento: string | null; criadoEm: string; acessoForaHorario: boolean; contatoFoto: string | null; bloqueadoWhatsapp: boolean; portalAtivo: boolean };
  setores: { id: number; nome: string; ativo: boolean; pendentes: number }[];
  pessoas: Pessoa[];
  documentos: Documento[];
  treinamentos: Treinamento[];
  equipe: { id: number; nome: string; foto: string | null }[];
  /** Pessoas da Prime vinculadas a este cliente (acesso restrito por cliente/setor). */
  vinculos: { id: number; usuarioId: number; nome: string; foto: string | null; setor: string | null; restrito: boolean }[];
  analises: { id: number; tipo: 'risco' | 'melhorias'; setor: string | null; texto: string; autor: string | null; criadoEm: string; atualizadoEm: string | null }[];
}

export interface Anexo { id: number; nome: string; tamanho: number; tipo: 'imagem' | 'video' | 'pdf' | 'arquivo' }

export interface MensagemChamado {
  id: number;
  autorTipo: 'cliente' | 'equipe';
  autorNome: string;
  autorFoto: string | null;
  /** Cargo/papel curto: "Equipe PrimeERP", "Financeiro", "Master"… */
  autorPapel: string | null;
  mensagem: string;
  criadoEm: string;
  anexos: Anexo[];
  /** Quem do OUTRO lado já viu essa mensagem (e quando). */
  vistoPor: { nome: string; em: string }[];
}

export interface ChamadoDetalhe {
  chamado: ChamadoResumo & { descricao: string; categoria: string | null; setor: string | null; responsavelId: number | null; origem: string | null };
  mensagens: MensagemChamado[];
  ia: { status: string; resposta: string | null; fonte: string | null; statusSugerido: string | null } | null;
  agente?: PropostaAgente | null;
}

export interface TarefaAgenda {
  id: number; titulo: string; data: string; dataFim: string | null; horaInicio: string | null; duracaoMinutos: number | null;
  status: 'pendente' | 'em_andamento' | 'concluida'; notas: string | null;
  clienteId: number | null; cliente: string | null; clienteLogo: string | null;
  chamadoId: number | null; chamado: string | null; responsavelId: number | null; responsavel: string | null;
}
export interface EventoCliente { id: number; titulo: string; tipo: string | null; status: string; inicio: string | null; fim: string | null; link: string | null; cliente: string | null; clienteLogo: string | null; setor: string | null }
export interface HorarioTrabalho { expedienteInicio: string; expedienteFim: string; almocoInicio: string; almocoFim: string }
export interface Agenda { tarefas: TarefaAgenda[]; eventos: EventoCliente[]; clientes: { id: number; nome: string }[]; equipe: { id: number; nome: string; foto?: string | null }[]; horario: HorarioTrabalho }

export interface FonteArquivo { id: number; titulo: string; categoria: string | null; descricao: string | null; arquivo: string; tamanho: number; setor: string | null; setorId: number | null; criadoEm: string; autor: string | null }

export interface UsuarioEquipe { id: number; nome: string; email: string; telefone: string | null; documento: string | null; perfil: string; foto: string | null; ativo: boolean; restrito: boolean; sensiveis: boolean; ultimoLogin: string | null }

export interface Perfil { nome: string; email: string; telefone: string | null; documento: string | null; foto: string | null; tipo: TipoLogin }

export interface PessoaPortal { id: number; nome: string; email: string | null; telefone: string | null; foto: string | null; master: boolean; portalAtivo: boolean; setores: string[] }
export interface EquipePortal { setores: { id: number; nome: string; ativo: boolean }[]; pessoas: PessoaPortal[]; podeGerenciar: boolean }

export interface SetorDetalhe {
  cliente: { id: number; nome: string; logo: string | null };
  setor: { id: number; nome: string; icone: string | null; ativo: boolean };
  pessoas: Pessoa[];
  documentos: Documento[];
  videoaulas: Documento[];
  treinamentos: (Treinamento & { fim: string | null; descricao: string | null; responsavelId: number | null; chamadoId: number | null })[];
  fontes: { id: number; titulo: string; pontoEntrada: string | null; descricao: string | null; arquivo: string; tamanho: number; criadoEm: string }[];
  propostas: { id: number; titulo: string; descricao: string | null; status: string; documentoId: number | null; criadoEm: string }[];
  kpis: { id: number; nome: string; valor: number; meta: number | null; direcao: string | null; unidade: string | null; periodo: string | null; observacoes: string | null }[];
  sugestoesIa: { id: number; texto: string; criadoEm: string }[];
  equipe: { id: number; nome: string; foto: string | null }[];
}

/** Cofre de acessos do cliente (senhas nunca vêm aqui: só sob pedido, com registro). */
export interface CofreCliente {
  podeVer: boolean;
  veTudo: boolean;
  tipos: Record<string, string>;
  ambientesTcloud: Record<string, string>;
  credenciais: { id: number; tipo: string; titulo: string; host: string | null; porta: string | null; usuario: string | null; temSenha: boolean; observacoes: string | null; autor: string | null; atualizadoEm: string; meu: boolean }[];
  vpn: { id: number; titulo: string; arquivo: string; tamanho: number; autor: string | null; criadoEm: string; meu: boolean }[];
  tcloud: { tipo: string; linkProtheus: string | null; linkRest: string | null; linkSchedule: string | null; linkExclusivo: string | null; atualizadoEm: string | null }[];
  vscode: { id: number; titulo: string; link: string | null; porta: string | null; ambiente: string | null; meu: boolean }[];
}

/** Proposta do agente Claude para um chamado (sempre revisada pela equipe antes de ir ao cliente). */
export interface PropostaAgente {
  id: number; chamadoId: number; chamadoTitulo: string; cliente: string; prioridade: string;
  status: string; etapa: string; tipo: string; plano: string | null; instrucoes: string | null;
  resposta: string; statusSugerido: string | null; confianca: string; fontes: { titulo: string; url: string }[];
  resumoInterno: string | null; motivo: string | null; atendente: string | null; arquivos: { id: number; nome: string }[]; criadoEm: string; sessao: string | null;
  /** Arquivos que a equipe anexou ao mandar o agente fazer (referência de desenvolvimento). */
  entrada?: { id: number; nome: string; tamanho: number }[];
  /** Linha do tempo das ações do agente neste chamado (pipeline). */
  eventos?: EventoAgente[];
}
export interface EventoAgente { fase: string; texto: string; em: string }
export interface AtividadeAgente { chamadoId: number; chamadoTitulo: string; cliente: string; fase: string; texto: string; em: string }
export interface EtapaPipeline { chamadoId: number; chamadoTitulo: string; cliente: string; prioridade: string; fase: string; texto: string; desde: string; propostaId: number | null }
/** Colunas do quadro (kanban) do agente, na ordem do fluxo. Cada fase cai numa coluna. */
export const COLUNAS_PIPELINE: { id: string; rotulo: string; cor: string; fases: string[] }[] = [
  { id: 'fila', rotulo: 'Na fila', cor: '#64748b', fases: ['recebido'] },
  { id: 'trabalhando', rotulo: 'Trabalhando', cor: '#6366f1', fases: ['aprovado', 'analisando', 'desenvolvendo'] },
  { id: 'compilando', rotulo: 'Compilando', cor: '#f59e0b', fases: ['compilando'] },
  { id: 'erro', rotulo: 'Com erro', cor: '#ef4444', fases: ['erro'] },
  { id: 'revisar', rotulo: 'Pronto p/ revisar', cor: '#10b981', fases: ['rascunho', 'pronto'] },
  { id: 'enviado', rotulo: 'Enviado', cor: '#22c55e', fases: ['enviado', 'descartado'] },
];
/** Fases do pipeline do agente, em ordem, com rótulo e cor para a tela. */
export const FASES_AGENTE: { fase: string; rotulo: string; cor: string }[] = [
  { fase: 'recebido', rotulo: 'Recebido', cor: '#64748b' },
  { fase: 'rascunho', rotulo: 'Rascunho pronto', cor: '#0ea5e9' },
  { fase: 'aprovado', rotulo: 'Execução aprovada', cor: '#8b5cf6' },
  { fase: 'analisando', rotulo: 'Analisando', cor: '#6366f1' },
  { fase: 'desenvolvendo', rotulo: 'Desenvolvendo', cor: '#a855f7' },
  { fase: 'compilando', rotulo: 'Compilando', cor: '#f59e0b' },
  { fase: 'erro', rotulo: 'Erro', cor: '#ef4444' },
  { fase: 'pronto', rotulo: 'Pronto para revisar', cor: '#10b981' },
  { fase: 'enviado', rotulo: 'Enviado ao cliente', cor: '#22c55e' },
  { fase: 'descartado', rotulo: 'Descartado', cor: '#94a3b8' },
];
export const TIPOS_CASO_AGENTE: Record<string, string> = {
  resposta: 'Resposta / orientação', duvida: 'Dúvida (falta informação)', correcao: 'Correção', melhoria: 'Melhoria',
  proposta: 'Proposta / orçamento', desenvolvimento: 'Desenvolvimento', outro: 'Outro',
};

/** Painel de serviços da VM (Protheus e companhia). */
export interface ServicoVm {
  id: string; nome: string; descricao: string; unidade: string; critico: boolean;
  estado: string; subestado: string; desde: string | null; memoriaMB: number | null; limiteMB?: number | null; cpuSegundos: number | null;
  pid: number | null; reinicios: number; iniciaComVM: boolean; portas: { porta: number; aberta: boolean }[];
}
export interface VersoesProtheus {
  protheus?: string; rpoData?: string; appserver?: string; appserverBuild?: string; webapp?: string; dbaccess?: string;
  licenseServer?: string; postgresql?: string; ambiente?: string; webappUrl?: string;
}
export interface PainelVm {
  servicos: ServicoVm[];
  vm: { memoriaTotalMB: number; memoriaUsadaMB: number; memoriaDisponivelMB: number; discoTotalGB: number; discoUsadoGB: number; carga: number[]; nucleos: number };
  versoes: VersoesProtheus;
  agora: string;
}

/** Tarefa da VM (pipeline): cada ação do painel vira etapas acompanhadas ao vivo. */
export interface EtapaVm { nome: string; estado: 'pendente' | 'rodando' | 'ok' | 'erro' | 'pulada'; duracao: number | null; detalhe: string }
export interface TarefaVm { id: string; titulo: string; quem: string; estado: 'rodando' | 'ok' | 'erro'; inicio: number; fim: number | null; duracao: number; etapas: EtapaVm[] }

/** O que precisa de atenção no painel da VM, em português claro (motivo + o que fazer). */
export interface AlertaVm { nivel: 'erro' | 'aviso'; titulo: string; detalhe: string; servico?: string }
const PORTA_USO: Record<number, string> = { 1234: 'o VS Code/TDS não conecta', 8089: 'o Webapp (navegador) não abre', 7890: 'o Protheus não chega ao banco', 5555: 'o Protheus não pega licença', 5432: 'o banco não aceita conexão', 22000: 'os fontes não sincronizam com o PC' };
export function alertasVm(d: PainelVm): AlertaVm[] {
  const a: AlertaVm[] = [];
  const estado: Record<string, string> = { inactive: 'está parado', failed: 'caiu com erro', activating: 'está subindo', deactivating: 'está parando' };
  for (const s of d.servicos) {
    if (s.estado !== 'active') {
      a.push({ nivel: s.critico && s.estado !== 'activating' ? 'erro' : 'aviso', servico: s.id, titulo: `${s.nome} ${estado[s.estado] ?? `está ${s.estado}`}`,
        detalhe: s.estado === 'failed' ? 'Veja o Log do serviço e tente Iniciar de novo.' : s.estado === 'activating' || s.estado === 'deactivating' ? 'Aguarde alguns segundos: a tela atualiza sozinha.' : `${s.descricao}: use o botão Iniciar.` });
      continue;
    }
    if (s.memoriaMB !== null && s.limiteMB && s.memoriaMB > s.limiteMB * 0.9) {
      a.push({ nivel: 'aviso', servico: s.id, titulo: `${s.nome} no limite de memória (${Math.round(s.memoriaMB)} de ${s.limiteMB} MB)`, detalhe: 'Perto do limite ele fica lento e pesa o processador. Reiniciar o serviço libera; se repetir, o limite precisa subir.' });
    }
    for (const p of s.portas.filter((x) => !x.aberta)) {
      a.push({ nivel: 'aviso', servico: s.id, titulo: `${s.nome} no ar, mas a porta ${p.porta} está fechada`, detalhe: `${PORTA_USO[p.porta] ?? 'esse acesso não funciona'}. Se acabou de ligar, aguarde; senão, Reiniciar ${s.nome}.` });
    }
  }
  const mem = d.vm.memoriaUsadaMB / d.vm.memoriaTotalMB;
  if (mem > 0.85) a.push({ nivel: 'aviso', titulo: `Memória quase cheia (${Math.round(mem * 100)}%)`, detalhe: 'Pode deixar tudo lento. Reiniciar o AppServer costuma liberar.' });
  const disco = d.vm.discoUsadoGB / d.vm.discoTotalGB;
  if (disco > 0.85) a.push({ nivel: disco > 0.95 ? 'erro' : 'aviso', titulo: `Disco quase cheio (${d.vm.discoUsadoGB} de ${d.vm.discoTotalGB} GB)`, detalhe: 'Com o disco cheio o banco e os logs param de gravar.' });
  const carga = d.vm.carga[0] ?? 0;
  if (carga > d.vm.nucleos * 1.5) a.push({ nivel: 'aviso', titulo: `Processador sobrecarregado (carga ${carga.toFixed(2)} para ${d.vm.nucleos} núcleos)`, detalhe: 'Normal por alguns minutos depois de iniciar ou compilar; se continuar, veja qual serviço está pesado.' });
  return a.sort((x, y) => (x.nivel === y.nivel ? 0 : x.nivel === 'erro' ? -1 : 1));
}

/** Alvo de compilação do Protheus (nossa base ou um cliente liberado). */
export interface AlvoCompilacao {
  id: number;
  slug: string;
  grupo: string;
  nome: string;
  host: string;
  porta: number;
  ambiente: string;
  usuario: string;
  build: string;
  secure: boolean;
  liberado: boolean;
  includes: string;
  observacoes: string;
  /** true quando já há senha guardada (o valor nunca é devolvido). */
  temSenha: boolean;
}
