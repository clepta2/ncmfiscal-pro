# Sync com o Worker vivo v8 (2026-12-15)

Este documento registra a sincronização do repositório com o Worker
`ncmfiscal-pro-api` (conta diffstore264) que está em produção, para o repo
não ficar atrás do vivo nem publicar por cima dele sem conferir.

## Estado vivo conferido (API Cloudflare, só leitura)

- Versão v8 `6d0dc872-4001-4f09-9874-6f3a5657ab39`, deployment
  `4a1ae855-b733-4853-89b7-b260d071b960` a 100%.
- `observability.redact_query_string = true` nas settings do script.
- Módulos vivos: `worker.js` (38.133 bytes), `ncmfiscal-pro.js` e
  `data/ncm-compact.js`. Os dois últimos já são idênticos aos do `main`;
  só o `worker.js` divergia, e é ele que este sync atualiza (código-fonte
  do módulo, sem bundle).

## O que o `worker.js` sincronizado contém

- Antiabuso sem chave obrigatória: uso público a 60 req/min por IP; chave
  só eleva (300/min, lote 200) se for exatamente um secret do Worker
  (`API_KEY`/`PRO_KEY`). Prefixo conhecido ou chave forjada não eleva, e
  `?api_key=` na query é ignorada (chave só por header).
- Limite ponderado por rota, cache de borda real com chave canônica
  (eco/timestamp/auditoria fora do corpo cacheado), corpo de POST com
  teto de 16.384 bytes lido em stream (413), lote público até 50 itens.
- Residual da v8 sobre a v7: tetos de query (512), path (128), código
  (32 brutos / 8 dígitos) e header de chave (256) com 414/400; health
  mínimo `{ok, service, status, timestamp}`; OPTIONS e método inválido
  consomem token (405 continua); eco normalizado só com dígitos;
  `valor` inválido/zero/negativo em tributos vira 400.

## Divergências que este sync NÃO resolve (declaradas)

- `redact_query_string=true` existe só no vivo. O `wrangler.toml` do repo
  liga observability mas não declara o redact; conferir antes de qualquer
  publicação a partir do repo, senão o redact pode cair.
- Assets/site do repo não foram sincronizados: `index.html`,
  `ponte-icons.js` e `ponte-suite.css` continuam como estão no `main` e
  não fazem parte dos módulos vivos (a página servida pelo Worker é o
  HTML embutido no `worker.js`, sem marca Ponte). Publicar o site a
  partir do repo traria esses arquivos de volta.
- O rodapé da página embutida diz "Licença MIT" e o cabeçalho do
  `worker.js` traz `@license MIT`, mas o `LICENSE` do repo é de termos
  próprios (todos os direitos reservados). Divergência pré-existente,
  refletida como está no vivo; corrigir é decisão do dono, não deste sync.
- README, SDK e `wrangler.toml` não foram tocados neste lote.

## Ordem com os PRs abertos

- PR #1 (antiabuso, draft): o `worker.js` dele é exatamente a v7 que já
  esteve em produção; este sync o substitui e soma o residual da v8.
  O que o #1 tem e o vivo não tem: `test-worker-antiabuso.mjs`, ajuste
  de README e comentário de secret no `wrangler.toml`. Mergear os dois
  conflita em `worker.js`; reaplicar esses extras sobre o sync ou fechar.
- PR #2 (README): só README, sem conflito de arquivo; ordem livre, mas o
  texto dele ainda fala do antiabuso como "em revisão no PR #1" e precisa
  refletir que já está em produção na v8.
- Ordem sugerida: este sync primeiro (repo = produção no worker), depois
  #2 ajustado e os extras do #1. Não publicar do repo (Workers Builds ou
  wrangler) sem sincronizar tudo e confirmar o `redact_query_string`.
