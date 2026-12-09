// Alvos de compilação do Protheus (a nossa base PRIMEERP e, depois, os
// clientes liberados a compilar via VSCode). A senha é guardada CIFRADA com a
// mesma chave do cofre de acessos (AES-256-GCM). O compilador na VM lê a senha
// decifrada por um comando local (nunca vai para log nem para o repositório).
import type { RowDataPacket } from 'mysql2/promise';
import type { UsuarioLogado, AlvoCompilacao } from '@primehub/shared';
import { consulta, primeira } from './db';
import { executar } from './regras-chamado';
import { cifrar, decifrar } from './acessos';

const ADMIN = ['admin', 'diretor', 'ceo'];
export const podeCompilacao = (u: UsuarioLogado) => u.tipo === 'equipe' && ADMIN.includes(u.perfil ?? '');

export class ErroCompilacao extends Error {
  constructor(message: string, readonly status: 400 | 403 | 404 = 400) { super(message); }
}

export async function garantirEstruturaCompilacao(): Promise<void> {
  await executar(`CREATE TABLE IF NOT EXISTS compilacao_alvos (
    id INT AUTO_INCREMENT PRIMARY KEY,
    slug VARCHAR(60) NOT NULL UNIQUE,
    grupo VARCHAR(120) NOT NULL DEFAULT '',
    nome VARCHAR(160) NOT NULL,
    host VARCHAR(160) NOT NULL DEFAULT '127.0.0.1',
    porta INT NOT NULL DEFAULT 1234,
    ambiente VARCHAR(60) NOT NULL,
    usuario VARCHAR(80) NOT NULL DEFAULT 'admin',
    build VARCHAR(40) NOT NULL DEFAULT '',
    secure TINYINT NOT NULL DEFAULT 0,
    senha_cifrada TEXT,
    includes TEXT,
    liberado TINYINT NOT NULL DEFAULT 1,
    observacoes TEXT,
    criado_em DATETIME DEFAULT CURRENT_TIMESTAMP,
    atualizado_em DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  )`);
  await executar("ALTER TABLE compilacao_alvos ADD COLUMN IF NOT EXISTS grupo VARCHAR(120) NOT NULL DEFAULT ''").catch(() => undefined);
  // Nossa base de testes (sem senha ainda).
  await executar(
    `INSERT INTO compilacao_alvos (slug, grupo, nome, host, porta, ambiente, usuario, build)
     VALUES ('base', 'PrimeERP', 'Base PrimeERP (VM)', '127.0.0.1', 1234, 'PRIMEERP', 'admin', '7.00.240223P')
     ON DUPLICATE KEY UPDATE slug = slug`,
  );
  // Semeia uma vez os servidores do VSCode (não recria se a pessoa apagar).
  const jaSemeou = await primeira<RowDataPacket>("SELECT valor FROM configuracoes WHERE chave = 'compilacao_seed_v1'");
  if (!jaSemeou) {
    for (const s of SERVIDORES_VSCODE) {
      await executar(
        `INSERT INTO compilacao_alvos (slug, grupo, nome, host, porta, ambiente, usuario, includes, secure)
         VALUES (?,?,?,?,?, '', 'admin', '', ?) ON DUPLICATE KEY UPDATE slug = slug`,
        [s.slug, s.grupo, s.nome, s.host, s.porta, s.secure ? 1 : 0],
      );
    }
    await executar("INSERT INTO configuracoes (chave, valor) VALUES ('compilacao_seed_v1', '1') ON DUPLICATE KEY UPDATE valor = valor");
  }
}

// Servidores que a equipe já usa no VSCode (empresa, nome, host, porta).
// O ambiente, o usuário e a senha são preenchidos no painel (cofre).
const SERVIDORES_VSCODE: { slug: string; grupo: string; nome: string; host: string; porta: number; secure?: boolean }[] = [
  { slug: '3life-exc-dev', grupo: '3LIFE', nome: 'EXCLUSIVO - DESENVOLVIMENTO', host: 'threelife187384.protheus.cloudtotvs.com.br', porta: 10376 },
  { slug: 'ds-teste-debug', grupo: 'DS TECNOLOGIA', nome: 'DS - TESTE - DEBUG', host: 'ds122513.protheus.cloudtotvs.com.br', porta: 7600 },
  { slug: 'ds-teste-exclusivo', grupo: 'DS TECNOLOGIA', nome: 'DS - TESTE - EXCLUSIVO', host: 'ds122513.protheus.cloudtotvs.com.br', porta: 6701 },
  { slug: 'intecom-dev-dbg', grupo: 'INTECOM', nome: 'DESENVOLVIMENTO - DBG', host: 'intecomservicos212496.protheus.cloudtotvs.com.br', porta: 7600 },
  { slug: 'intecom-dev-exc', grupo: 'INTECOM', nome: 'DESENVOLVIMENTO - EXC', host: 'intecomservicos212496.protheus.cloudtotvs.com.br', porta: 6701 },
  { slug: 'prever-prd-rest', grupo: 'PREVER', nome: 'PRD - REST', host: 'sociedademutuaria207824.protheus.cloudtotvs.com.br', porta: 6400 },
  { slug: 'werk-dev-exc', grupo: 'WERK SCHOTT', nome: 'DESENVOLVIMENTO - EXC', host: '189.126.155.148', porta: 1228 },
];

function paraAlvo(l: RowDataPacket): AlvoCompilacao {
  return {
    id: Number(l.id), slug: String(l.slug), grupo: String(l.grupo ?? ''), nome: String(l.nome), host: String(l.host),
    porta: Number(l.porta), ambiente: String(l.ambiente), usuario: String(l.usuario),
    build: String(l.build ?? ''), secure: Boolean(l.secure), liberado: Boolean(l.liberado),
    includes: (l.includes as string | null) ?? '', observacoes: (l.observacoes as string | null) ?? '',
    temSenha: Boolean(l.senha_cifrada),
  };
}

export async function listarAlvos(u: UsuarioLogado): Promise<AlvoCompilacao[]> {
  if (!podeCompilacao(u)) throw new ErroCompilacao('Sem permissão.', 403);
  const linhas = await consulta<RowDataPacket>('SELECT * FROM compilacao_alvos ORDER BY slug = "base" DESC, nome', []);
  return linhas.map(paraAlvo);
}

/** Cria/atualiza um alvo. A senha só é trocada quando vem preenchida. */
export async function salvarAlvo(u: UsuarioLogado, slug: string, d: Record<string, unknown>): Promise<AlvoCompilacao> {
  if (!podeCompilacao(u)) throw new ErroCompilacao('Sem permissão.', 403);
  slug = String(slug || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
  if (!slug) throw new ErroCompilacao('Identificador inválido.');
  const nome = String(d.nome ?? '').trim() || slug;
  const grupo = String(d.grupo ?? '').trim();
  const host = String(d.host ?? '127.0.0.1').trim() || '127.0.0.1';
  const porta = Number(d.porta) || 1234;
  const ambiente = String(d.ambiente ?? '').trim();
  const usuario = String(d.usuario ?? 'admin').trim() || 'admin';
  const build = String(d.build ?? '').trim();
  const secure = d.secure ? 1 : 0;
  const includes = String(d.includes ?? '').trim();
  const liberado = d.liberado === false ? 0 : 1;
  const observacoes = String(d.observacoes ?? '').trim();
  if (!ambiente) throw new ErroCompilacao('Informe o ambiente (ex.: PRIMEERP).');
  const senha = typeof d.senha === 'string' ? d.senha : '';
  const existe = await primeira<RowDataPacket>('SELECT id FROM compilacao_alvos WHERE slug = ?', [slug]);
  if (existe) {
    await executar(
      `UPDATE compilacao_alvos SET grupo=?, nome=?, host=?, porta=?, ambiente=?, usuario=?, build=?, secure=?, includes=?, liberado=?, observacoes=?${senha.trim() ? ', senha_cifrada=?' : ''} WHERE slug=?`,
      senha.trim()
        ? [grupo, nome, host, porta, ambiente, usuario, build, secure, includes, liberado, observacoes, cifrar(senha), slug]
        : [grupo, nome, host, porta, ambiente, usuario, build, secure, includes, liberado, observacoes, slug],
    );
  } else {
    await executar(
      'INSERT INTO compilacao_alvos (slug, grupo, nome, host, porta, ambiente, usuario, build, secure, includes, liberado, observacoes, senha_cifrada) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
      [slug, grupo, nome, host, porta, ambiente, usuario, build, secure, includes, liberado, observacoes, senha.trim() ? cifrar(senha) : null],
    );
  }
  const l = await primeira<RowDataPacket>('SELECT * FROM compilacao_alvos WHERE slug = ?', [slug]);
  return paraAlvo(l as RowDataPacket);
}

export async function excluirAlvo(u: UsuarioLogado, slug: string): Promise<void> {
  if (!podeCompilacao(u)) throw new ErroCompilacao('Sem permissão.', 403);
  if (slug === 'base') throw new ErroCompilacao('A base não pode ser removida.');
  await executar('DELETE FROM compilacao_alvos WHERE slug = ?', [slug]);
}

/** Dados do alvo + senha decifrada. Uso interno (compilador na VM). */
export async function alvoComSenha(slug: string): Promise<(AlvoCompilacao & { senha: string }) | null> {
  const l = await primeira<RowDataPacket>('SELECT * FROM compilacao_alvos WHERE slug = ?', [slug]);
  if (!l) return null;
  return { ...paraAlvo(l), senha: decifrar(l.senha_cifrada as string | null) ?? '' };
}

// ---- Compilar um fonte e gerar o patch (.ptm) -----------------------------
import { agente } from './vm-servicos';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const PATCHES = join(process.env.UPLOADS_DIR ?? '/uploads', 'patches');
// Se /uploads não for gravável pela API, caímos num diretório temporário.
const PATCHES_FALLBACK = join(tmpdir(), 'primehub-patches');
const DIRS_ARTEFATO = [PATCHES, PATCHES_FALLBACK];

export interface ArquivoFonte { nome: string; conteudo_base64: string }
export interface ResultadoCompilacao { ok: boolean; nome?: string; erro?: string; token?: string }

// Caracteres do Windows-1252 (faixa 0x80–0x9F) que não existem no Latin-1:
// aspas/travessões/reticências "inteligentes" que um modelo costuma inserir.
// Mapeamos o Unicode deles para o byte certo do CP1252.
const CP1252_ESPECIAIS: Record<number, number> = {
  0x20ac: 0x80, 0x201a: 0x82, 0x0192: 0x83, 0x201e: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87,
  0x02c6: 0x88, 0x2030: 0x89, 0x0160: 0x8a, 0x2039: 0x8b, 0x0152: 0x8c, 0x017d: 0x8e,
  0x2018: 0x91, 0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97,
  0x02dc: 0x98, 0x2122: 0x99, 0x0161: 0x9a, 0x203a: 0x9b, 0x0153: 0x9c, 0x017e: 0x9e, 0x0178: 0x9f,
};

/**
 * Converte texto (string JS, UTF-16) para bytes CP1252 (ANSI), que é o que o
 * AdvPL/Protheus espera no fonte. Sem isso, salvar/compilar em UTF-8 faz cada
 * acento virar 2 caracteres e quebra a DANFE e os relatórios
 * (ex.: "CÁLCULO" vira "CÃ•LCULO"). Acentos do português ficam em 1 byte; o
 * que não couber em CP1252 vira "?". Remove BOM se houver.
 */
export function paraCp1252(texto: string): Buffer {
  let t = texto ?? '';
  if (t.charCodeAt(0) === 0xfeff) t = t.slice(1);
  const bytes: number[] = [];
  for (const ch of t) {
    const cp = ch.codePointAt(0) ?? 0x3f;
    if (cp <= 0x7f || (cp >= 0xa0 && cp <= 0xff)) bytes.push(cp);           // ASCII + Latin-1 (acentos PT)
    else if (CP1252_ESPECIAIS[cp] !== undefined) bytes.push(CP1252_ESPECIAIS[cp]);
    else if (cp >= 0x80 && cp <= 0x9f) bytes.push(cp);                       // já na faixa CP1252 (raro)
    else bytes.push(0x3f);                                                   // "?" para o que não cabe
  }
  return Buffer.from(bytes);
}

/** Diz se os bytes são UTF-8 válido (mesma heurística do agente). ASCII puro conta como UTF-8. */
function ehUtf8(b: Buffer): boolean {
  let i = 0;
  const n = b.length;
  while (i < n) {
    const c = b[i] ?? 0;
    if (c <= 0x7f) { i += 1; continue; }
    let extra: number;
    if (c >= 0xc2 && c <= 0xdf) extra = 1;            // 2 bytes
    else if (c >= 0xe0 && c <= 0xef) extra = 2;       // 3 bytes
    else if (c >= 0xf0 && c <= 0xf4) extra = 3;       // 4 bytes
    else return false;                                 // lead inválido (inclui C0/C1 e > F4)
    if (i + extra >= n) return false;
    for (let k = 1; k <= extra; k++) {
      const cc = b[i + k] ?? 0;
      if (cc < 0x80 || cc > 0xbf) return false;        // continuação inválida
    }
    i += extra + 1;
  }
  return true;
}

/**
 * Chokepoint de codificação: recebe o conteúdo_base64 de QUALQUER chamador e
 * garante que o que vai pro compilador esteja em CP1252 (ANSI), que é o que o
 * AdvPL espera. Se os bytes vierem em UTF-8 (navegador/IA que esqueceram de
 * converter), converte; se já estiverem em CP1252, passa intactos. Assim nenhum
 * caminho de compilação consegue mandar UTF-8 e quebrar os acentos da DANFE.
 */
function normalizarFonteCp1252(conteudoBase64: string): string {
  let bytes: Buffer;
  try { bytes = Buffer.from(String(conteudoBase64 || ''), 'base64'); }
  catch { return conteudoBase64; }
  if (bytes.includes(0)) return conteudoBase64;        // binário/RPO: não mexe
  if (!ehUtf8(bytes)) return conteudoBase64;           // já é ANSI/CP1252
  let texto = bytes.toString('utf8');
  if (texto.charCodeAt(0) === 0xfeff) texto = texto.slice(1); // BOM
  return paraCp1252(texto).toString('base64');
}

/** Compila os fontes no servidor do alvo e guarda o .ptm para download. Só admin. */
export async function compilarFonte(u: UsuarioLogado, slug: string, arquivos: ArquivoFonte[]): Promise<ResultadoCompilacao> {
  if (!podeCompilacao(u)) throw new ErroCompilacao('Sem permissão.', 403);
  slug = String(slug || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
  const alvo = await primeira<RowDataPacket>('SELECT liberado FROM compilacao_alvos WHERE slug = ?', [slug]);
  if (!alvo) throw new ErroCompilacao('Servidor não encontrado.', 404);
  if (!alvo.liberado) throw new ErroCompilacao('Servidor não está liberado para compilar.');
  if (!arquivos?.length) throw new ErroCompilacao('Envie ao menos um fonte (.prw/.tlpp).');
  // Chokepoint: todo fonte vai pro compilador em CP1252, venha de onde vier
  // (chat, rota admin "compilar na base" ou execução do agente). Sem isso, um
  // fonte em UTF-8 faz cada acento virar 2 chars e quebra a DANFE/relatórios.
  arquivos = arquivos.map((a) => ({ nome: a.nome, conteudo_base64: normalizarFonteCp1252(a.conteudo_base64) }));
  const r = await agente<{ ok: boolean; nome?: string; patch_base64?: string; erro?: string }>('POST', '/compilacao/compilar', u.nome, { slug, arquivos }, 280_000);
  if (!r.ok || !r.patch_base64) return { ok: false, erro: r.erro || 'o compilador não devolveu o patch nem o detalhe do erro — tente de novo em instantes' };
  const token = await guardarArtefato(r.nome ?? 'patch.ptm', Buffer.from(r.patch_base64, 'base64'));
  return { ok: true, nome: r.nome ?? '', token };
}

/** Guarda um arquivo (patch ou fonte) para download por token. Devolve o token. */
export async function guardarArtefato(nomeArquivo: string, bytes: Buffer): Promise<string> {
  const token = randomBytes(16).toString('hex');
  const nome = (nomeArquivo || 'arquivo.txt').replace(/[\r\n]/g, ' ').slice(0, 160);
  let ultimoErro: unknown = null;
  for (const dir of DIRS_ARTEFATO) {
    try {
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, `${token}.bin`), bytes);
      await writeFile(join(dir, `${token}.nome`), nome);
      return token;
    } catch (e) { ultimoErro = e; /* tenta o próximo diretório */ }
  }
  throw new Error(`não consegui salvar o arquivo para download: ${ultimoErro instanceof Error ? ultimoErro.message : ultimoErro}`);
}

export async function lerArtefato(token: string): Promise<{ nome: string; bytes: Buffer } | null> {
  const t = String(token || '').replace(/[^a-f0-9]/g, '');
  if (t.length !== 32) return null;
  for (const dir of DIRS_ARTEFATO) {
    try {
      const bytes = await readFile(join(dir, `${t}.bin`));
      const nome = (await readFile(join(dir, `${t}.nome`), 'utf8').catch(() => 'arquivo.txt')).trim() || 'arquivo.txt';
      return { nome, bytes };
    } catch { /* tenta o próximo diretório */ }
  }
  return null;
}

/** Define (cifrada) a senha do alvo de compilação. Uso interno via CLI. */
export async function definirSenhaAlvo(slug: string, senha: string): Promise<boolean> {
  const r = await executar('UPDATE compilacao_alvos SET senha_cifrada=? WHERE slug=?', [cifrar(senha), slug]);
  return Boolean((r as { affectedRows?: number }).affectedRows);
}
