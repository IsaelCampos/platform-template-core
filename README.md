# Template de atendimento — Express, EJS e SQLite

Template comercial neutro para uma instalação independente por cliente. Cada instalação possui seu próprio SQLite, volume privado e segredos. O projeto não implementa multi-tenancy.

## Requisitos

- Node.js **22.13 ou superior** (usa `node:sqlite` nativo).
- npm compatível com o `package-lock.json`.
- Volume local persistente para o banco e dados mutáveis. Não use armazenamento de rede para escritores concorrentes.
- HTTPS e um proxy reverso controlado em produção.

## Instalação limpa para um novo profissional

1. Copie somente esta árvore exportada para um diretório novo. Não copie `.git`, `node_modules`, bancos, backups, credenciais, uploads ou arquivos `.env` de outra instalação.
2. Execute `npm ci`.
3. Reserve um volume local persistente e exclusivo para a instalação, fora de `public/`. Em produção, criptografe o volume inteiro, incluindo os temporários de operação. Em POSIX, use o usuário do serviço, diretórios `0700` e arquivos `0600`; no Windows restrinja as ACLs à conta do serviço, SYSTEM e administradores autorizados.
4. Gere quatro segredos independentes de 32 bytes com um CSPRNG: `SESSION_SECRET`, `ICS_SECRET`, `CREDENTIALS_ENCRYPTION_KEY` e `BACKUP_ENCRYPTION_KEY`. Guarde-os em um cofre separado do código e do backup. Não use os placeholders do `.env.example`.
5. Use `.env.example` como referência e injete as variáveis no ambiente do serviço e do inicializador. `DATABASE_PATH` é o caminho absoluto de um **arquivo novo**; `BLOG_DATA_DIR` é a pasta absoluta privada para uploads, artigos e backups. Se usar um `.env` local, ele não é lido automaticamente por `init-db`. Em produção, defina `NODE_ENV=production`, use uma URL HTTPS em `PUBLIC_BASE_URL`, informe a origem administrativa exata em `ADMIN_ORIGIN` e limite `TRUST_PROXY` aos proxies controlados.
6. Exporte temporariamente `ADMIN_INITIAL_USER` e `ADMIN_INITIAL_PASSWORD`. O usuário deve ser individual (não `admin`, `root` ou `administrator`) e a senha deve ter pelo menos 14 caracteres, alta entropia e no máximo 72 bytes. Execute `npm run init-db`; remova as duas variáveis após a criação.
7. Inicie com `npm start`, acesse `/admin/login` e configure identidade, contato, modalidades e disponibilidade. Em homologação isolada, mantenha as integrações reais desativadas; confira uma reserva e seu pagamento simulado, estatísticas e comunicação manual sem efetuar envio.
8. Antes de liberar tráfego, valide HTTPS, cookies e CSP pelo proxy; confira que o banco, as configurações e os arquivos persistem após reiniciar; ensaie recuperação em ambiente separado com um backup v2. Registre quem tem acesso às chaves, ao volume e às cópias externas, além do procedimento de recuperação. Homologue as integrações autorizadas no ambiente de destino.

O inicializador é idempotente: não substitui um administrador existente e cria a base sem pacientes, reservas, pagamentos, notificações, depoimentos ou credenciais de integração. Integrações começam desativadas; configure-as e homologue-as no painel antes de ativar.

## Integrações

As credenciais do Google Calendar, Google Sheets, Mercado Pago, Stripe e WhatsApp são configuradas apenas pelo administrador, ficam criptografadas quando a chave de credenciais está configurada e devem ser segregadas por ambiente. Use contas de teste em homologação. Não coloque JSON de conta de serviço, tokens ou chaves no repositório.

## Backup, restauração e recuperação

Novos backups são pacotes v2 autenticados com AES-256-GCM e `BACKUP_ENCRYPTION_KEY`; backups legados v1 continuam sujeitos às validações de schema, integridade, arquivos, divergência financeira e conflitos. O SQLite é capturado com `VACUUM INTO`, inclusive quando há WAL. Mantenha a chave de backup em cofre separado e faça cópias externas sobre volume criptografado.

Para restaurar, pare escritores e integrações, confirme o backup no painel administrativo e reconcilie pagamentos e reservas antes de reabrir o tráfego. Nunca force uma restauração divergente. A chave de credenciais é distinta da chave de backup. SQLCipher não é usado: `node:sqlite` padrão não fornece codec de criptografia; proteja o volume, WAL, SHM, comprovantes e temporários com criptografia do sistema.

## Operação e publicação

- Execute `npm run check:publication` na árvore exportada sem Git e novamente antes de publicar. Sem Git, o script verifica caminhos e padrões de segredos na exportação; com Git, verifica caminhos no índice, no stage e no histórico. Revise separadamente o conteúdo, inclusive arquivos não rastreados; o script não substitui essa revisão.
- Execute `npm audit` e mantenha `npm ci` reprodutível.
- Não publique dados de clientes, comprovantes, mídias particulares ou evidências de navegador.
- Configure retenção, acesso administrativo, backups e ensaio de recuperação por cliente.
- Não compartilhe o mesmo arquivo SQLite entre hosts escritores.

