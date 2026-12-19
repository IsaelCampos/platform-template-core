'use strict';
const db     = require('./db');
const bcrypt = require('bcryptjs');
const path = require('node:path');
const { validateProductionSecrets } = require('../lib/installation-secrets');

console.log('🔧 Inicializando banco de dados...\n');

Promise.resolve().then(async () => {
  if (!process.env.DATABASE_PATH || !path.isAbsolute(process.env.DATABASE_PATH)) {
    throw new Error('Informe DATABASE_PATH absoluto para a instalação.');
  }
  validateProductionSecrets();
  await db.init();

  db.exec(`
    CREATE TABLE IF NOT EXISTS usuarios (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      usuario TEXT NOT NULL UNIQUE, senha TEXT NOT NULL,
      criado DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS artigos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      titulo TEXT NOT NULL, slug TEXT NOT NULL UNIQUE,
      descricao TEXT DEFAULT '', tags TEXT DEFAULT '',
      tipo TEXT NOT NULL DEFAULT 'html',
      arquivo TEXT DEFAULT NULL, url_embed TEXT DEFAULT NULL,
      conteudo_html TEXT DEFAULT NULL,
      views INTEGER DEFAULT 0, publicado INTEGER DEFAULT 1,
      criado DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS mensagens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nome TEXT NOT NULL, email TEXT NOT NULL,
      mensagem TEXT NOT NULL, lida INTEGER DEFAULT 0,
      criado DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS configuracoes (chave TEXT PRIMARY KEY, valor TEXT DEFAULT '');
    CREATE TABLE IF NOT EXISTS estatisticas (chave TEXT PRIMARY KEY, valor INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS depoimentos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nome TEXT NOT NULL DEFAULT 'Paciente Anônimo',
      texto TEXT NOT NULL, estrelas INTEGER DEFAULT 5,
      ativo INTEGER DEFAULT 1, ordem INTEGER DEFAULT 0,
      criado DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS disponibilidade (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      dia_semana INTEGER NOT NULL, hora TEXT NOT NULL, ativo INTEGER DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS agendamentos (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      nome      TEXT NOT NULL,
      email     TEXT NOT NULL,
      telefone  TEXT NOT NULL,
      data_consulta TEXT NOT NULL,          -- YYYY-MM-DD (data real)
      horario   TEXT NOT NULL,
      tipo_atendimento TEXT NOT NULL DEFAULT '60min',
      valor     TEXT DEFAULT '',
      status    TEXT DEFAULT 'pendente',
      payment_provider TEXT DEFAULT 'pix_manual',
      payment_status TEXT DEFAULT 'manual_pending',
      payment_reference TEXT DEFAULT NULL,
      payment_external_id TEXT DEFAULT NULL,
      payment_checkout_url TEXT DEFAULT NULL,
      payment_payload TEXT DEFAULT NULL,
      comprovante TEXT DEFAULT NULL,
      observacao  TEXT DEFAULT '',
      notificacao_confirmacao_enviada INTEGER DEFAULT 0,
      notificacao_lembrete_enviada INTEGER DEFAULT 0,
      notificacao_link TEXT DEFAULT NULL,
      arquivado_em DATETIME DEFAULT NULL,
      criado    DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);

  await db.init(); // Apply the same schema upgrades used at runtime.

  db.transacao(() => {
  // Admin
  if (!db.prepare('SELECT id FROM usuarios LIMIT 1').get()) {
    const usuario = process.env.ADMIN_INITIAL_USER;
    const senha = process.env.ADMIN_INITIAL_PASSWORD;
    if (!usuario || !/^[a-z0-9][a-z0-9_.@-]{2,79}$/i.test(usuario) ||
        ['admin', 'administrator', 'root'].includes(usuario.toLowerCase()) ||
        !senha || senha.length < 14 || Buffer.byteLength(senha) > 72 || new Set(senha).size < 8 ||
        senha.toLowerCase().includes(usuario.toLowerCase()) || /change.?me|admin123|password|placeholder|senha|mude/i.test(senha)) {
      throw new Error('Configure um usuário individual e uma senha inicial exclusiva (mínimo 14 caracteres, até 72 bytes).');
    }
    db.prepare('INSERT INTO usuarios (usuario,senha) VALUES (?,?)').run(usuario, bcrypt.hashSync(senha, 12));
    console.log('✅ Administrador inicial criado.');
  }

  // Configurações
  const cfgs = {
    site_nome:'Consultório de Psicologia',
    site_subtitulo:'Análise Comportamental para transformar sua vida com clareza e leveza.',
    site_descricao:'A psicologia ABA aplicada na prática para ajudar você a desenvolver comportamentos mais saudáveis e viver com equilíbrio emocional.',
    site_aba_texto:'A ABA (Análise do Comportamento Aplicada) é uma ciência baseada na análise das relações entre o comportamento humano e o ambiente. Sua aplicação ajuda a promover mudanças reais, consistentes e duradouras no dia a dia.',
    hero_foto:'', sobre_foto:'',
    sobre_nome:'',
    sobre_bio:'Meu trabalho é voltado, especialmente, para questões relacionadas a relacionamentos amorosos, ansiedade e depressão, buscando promover autoconhecimento e bem-estar emocional.',
    sobre_abordagem:'Análise do Comportamento Aplicada (ABA)',
    sobre_especialidades:'Depressão • Ansiedade • Relacionamentos Amorosos',
    sobre_publico:'Adultos e Casais', sobre_modalidades:'Atendimento Online e Presencial',
    agendamento_titulo:'Agende Sua Sessão',
    agendamento_desc:'Sessões individualizadas com foco em suas necessidades específicas.',
    pagamento_provedor:'pix_manual',
    pix_chave:'',
    pix_banco:'', pix_beneficiario:'', pix_cidade:'',
    pix_valor_60min:'150,00', pix_valor_50min:'130,00',
    pix_valor_40min:'110,00', pix_valor_30min:'80,00',
    stripe_publishable_key:'', stripe_secret_key:'', stripe_webhook_secret:'',
    mercadopago_access_token:'', mercadopago_checkout_tipo:'todos', mercadopago_binary_mode:'0',
    tipo_60min_nome:'Atendimento Online – 60 minutos',
    tipo_50min_nome:'Atendimento Online – 50 minutos',
    tipo_40min_nome:'Atendimento Online – 40 minutos',
    tipo_30min_nome:'Atendimento Online – 30 minutos',
    contato_telefone:'', contato_email:'',
    contato_horario:'Segunda a Sexta: 8h às 20h | Sábado: 8h às 14h',
    rs_instagram:'', rs_facebook:'', rs_linkedin:'', rs_whatsapp:'',
    footer_descricao:'Atendimento psicológico baseado em evidências e ética. Análise do Comportamento Aplicada para adultos e casais.',
    config_version: String(Date.now()),
    calendar_titulo: 'Consulta de Psicologia', // título padrão dos eventos
    // Cores do tema
    cor_primaria:'#C8634A', cor_secundaria:'#1E3A5F',
    cor_fundo:'#F5EEE6', cor_texto:'#2C3E50', cor_navy:'#1E3A5F',
    notificacoes_whatsapp_ativado:'0',
    notificacoes_whatsapp_template_confirmacao:'Sua consulta foi confirmada para {{data}} às {{horario}}.',
    notificacoes_whatsapp_template_lembrete:'Lembrete: sua consulta está marcada para {{data}} às {{horario}}.',
    notificacoes_whatsapp_lembrete_minutos:'60',
    notificacoes_whatsapp_webhook_url:'',
    notificacoes_whatsapp_webhook_token:'',
  };
  const upsert = db.prepare('INSERT OR IGNORE INTO configuracoes (chave,valor) VALUES (?,?)');
  for (const [k,v] of Object.entries(cfgs)) upsert.run(k,v);

  // Stats
  const stats = {atendimentos_hoje:0,atendimentos_semana:0,atendimentos_mes:0,atendimentos_ano:0,total_horas:0};
  const upsertS = db.prepare('INSERT OR IGNORE INTO estatisticas (chave,valor) VALUES (?,?)');
  for (const [k,v] of Object.entries(stats)) upsertS.run(k,v);

  // Disponibilidade
  if (!db.prepare('SELECT id FROM disponibilidade LIMIT 1').get()) {
    const ins = db.prepare('INSERT INTO disponibilidade (dia_semana,hora) VALUES (?,?)');
    const hrs = ['08:00','09:00','10:00','11:00','14:00','15:00','16:00','17:00','18:00','19:00'];
    for (let d=1;d<=5;d++) hrs.forEach(h=>ins.run(d,h));
    ['08:00','09:00','10:00','11:00','12:00','13:00'].forEach(h=>ins.run(6,h));
    console.log('✅ Disponibilidade criada.');
  }
  });

  db.close();
  console.log("Banco inicializado. Execute: npm start");

}).catch(err=>{ console.error('❌ Erro:', err.message); process.exit(1); });
