# Sync consolidado com o Worker vivo — 2026-12-15

Caminho único de merge deste repo (PR draft consolidado). Sem deploy
neste lote, sem merge automático, nenhum segredo neste documento.

## Vivo conferido (Cloudflare, só leitura)

- Worker `ncmfiscal-pro-api`
  (`ncmfiscal-pro-api.diffstore264.workers.dev`), deployment
  `f523633c-d62e-40d5-82f6-56c2fb6d5084` a 100% (versão
  `e9fcedf7-1a39-4407-b7e6-cd3208ab1e4d`).
- Módulos vivos baixados: `worker.js`, `ncmfiscal-pro.js` e
  `data/ncm-compact.js` divergiam do branch `sync/vivo-v8` e da
  `main` e foram sincronizados do vivo. A base viva é a vigente em
  2026-12-15 (Resolução Gecex nº 948/2026, Portal Único Siscomex):
  15.157 NCMs, 10.516 faturáveis — a `main` ainda tinha 15.042.
- O vivo também ganhou binding `RATE_LIMITER` 60/min por IP
  (namespace 1001, key `ncm:`+IP, custo por rota), `X-RateLimit-*`
  com `Scope` em toda resposta, cache HIT sem consumir cota,
  `code` estável nos erros e `Allow`/`no-store` no `405`.
- Bindings vivos: `RATE_LIMITER` (ratelimit 60/60s) + 5 vars de
  texto, observability com `redact_query_string=true`. Nenhum
  binding de segredo listado.
- Prova viva: `GET /health` 200 limite 60 scope colo,
  `GET /api/ncm/84713012` 200 cache público limite 60, chave falsa
  mantém 60, `PUT` 405 com `Allow`.

## O que este PR consolida

- `worker.js`, `ncmfiscal-pro.js` e `data/ncm-compact.js` do vivo
  (sem isso, merge/deploy do repo regredia a base para 15.042).
- `wrangler.toml` com `[[ratelimits]] RATE_LIMITER` (namespace
  1001) e observability/redact como no vivo.
- README/LICENSE/package verdadeiros: sem chave obrigatória, sem
  badge de chave, base 15.157, lote sem chave até 50, licença
  proprietária alinhada ao `UNLICENSED`. A LICENSE antiga dizia que
  o acesso exigia chave; foi reescrita.
- Cliente HTTP `sdk/ncmfiscal-pro-client.js` (sem chave) e
  `test.js` cobrindo `405`/`Allow`/`no-store`, chave falsa sem
  elevação, binding (colo/429) e total da base, com asserções que
  falham o CI.

## Pendências / decisão do dono

- Merge deste PR e fechar os PRs substituídos (não fechados aqui).
- Antes de merge/deploy: confirmar Workers Builds (merge publica?)
  e validar na rota real após publicar (raiz JSON 15.157, consulta,
  lote 51 = 413, `PUT` 405).
- `data/ncm-compact.json` e `data/ncm-database.json` do repo não
  são usados pelo Worker e seguem na base antiga; atualizar ou
  remover num lote de limpeza para não confundir.
- Resíduo no vivo/repo: cabeçalho/rodapé dizem "Licença MIT" e a
  landing embutida ainda fala em anycast/sub-2ms, mas o `LICENSE`
  é proprietário. Alinhar é decisão do dono com deploy aprovado;
  não foi mexido para o repo não divergir do vivo.
- Assets soltos do repo (`index.html`, `ponte-icons.js`,
  `ponte-suite.css`) não são módulos vivos; publicar site a partir
  do repo os traria de volta. Limpeza separada.

Rollback: fechar o PR e apagar a branch; a API no ar não muda.
