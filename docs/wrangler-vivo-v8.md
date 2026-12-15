# wrangler.toml alinhado ao Worker vivo v8

Data da conferência: 2026-12-15 · Worker `ncmfiscal-pro-api`
(host `ncmfiscal-pro-api.diffstore264.workers.dev`), deployment vivo
`4a1ae855-b733-4853-89b7-b260d071b960` a 100%, versão
`6d0dc872-4001-4f09-9874-6f3a5657ab39`. Leitura via API do Cloudflare
(settings + deployments + subdomain), sem alterar produção.

## O que mudou neste lote (só `wrangler.toml` + este doc)

Antes o repo declarava só `[observability] enabled = true`. O vivo tinha
mais, e um deploy a partir do repo poderia derrubar o
`redact_query_string` (query string pode carregar chave, ex.: `?api_key=`).
Agora o `wrangler.toml` declara exatamente o observability do vivo:

| Chave | Vivo v8 | Repo antes | Repo agora |
|---|---|---|---|
| `observability.enabled` | true | true | true |
| `observability.head_sampling_rate` | 1 | (ausente) | 1 |
| `observability.redact_query_string` | true | (ausente) | true |
| `observability.logs.enabled` | true | (ausente) | true |
| `observability.logs.head_sampling_rate` | 1 | (ausente) | 1 |
| `observability.logs.persist` | true | (ausente) | true |
| `observability.logs.invocation_logs` | true | (ausente) | true |
| `observability.traces.enabled` | false | (ausente) | false |
| `observability.traces.head_sampling_rate` | 1 | (ausente) | 1 |
| `observability.traces.persist` | true | (ausente) | true |

Preservados sem mudança: `name`, `main`, `compatibility_date = "2026-10-01"`
(igual ao vivo; `compatibility_flags` vivo é lista vazia, nada a declarar),
`workers_dev = true` (subdomain vivo habilitado, previews habilitados) e as
5 vars `plain_text` (`SERVICE_NAME`, `ENVIRONMENT`, `GITHUB_REPO`,
`DOCS_URL`, `API_VERSION`) — mesmos nomes do vivo. Nenhum secret é declarado
neste arquivo; segredos ficam fora do repo.

## O que este lote NÃO resolve (não publicar do repo ainda)

- Assets do repo (`index.html`, `ponte-icons.js`, `ponte-suite.css`) não
  estão nos módulos vivos — publicar o site do repo os traria de volta.
  Sync do código vivo está no PR #3 (`sync/vivo-v8`).
- Rodapé/cabeçalho dizem MIT × `LICENSE` de termos próprios — decisão do dono.
- Confirmar Workers Builds antes de qualquer deploy a partir do repo.
- PR #1 (antiabuso) conflita em `worker.js` com o PR #3; PR #2 é só README.
  Ordem sugerida: #3 primeiro, depois este lote e o #2 ajustado, e os extras
  do #1 reaplicados. Este lote mexe só em `wrangler.toml` + doc, sem conflito
  de arquivo com #2/#3.

## Rollback

Fechar o PR deste lote e apagar a branch `fix/wrangler-vivo-v8`. Produção
segue no vivo v8, intocada — este lote não faz merge nem deploy.
