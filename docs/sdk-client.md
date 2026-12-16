# SDK cliente HTTP do NCM Fiscal Pro

Cliente JavaScript (ESM) em `sdk/ncmfiscal-pro-client.js` para a API
pública hospedada na Cloudflare. Ele complementa o SDK local
`ncmfiscal-pro.js` (base embutida, sem rede): use o cliente quando
quiser consultar o serviço remoto.

- Base padrão: `https://ncmfiscal-pro-api.diffstore264.workers.dev`
  (sobrescrevível com `baseUrl`).
- **Sem chave obrigatória.** Se você tiver uma chave própria, passe
  `apiKey` e ela será enviada somente no header `x-api-key`, nunca na
  query string. Este cliente não promete elevação de limite nem plano.

```js
import { createNcmFiscalProClient } from './sdk/ncmfiscal-pro-client.js';

const client = createNcmFiscalProClient();
const res = await client.consultar('85171300');
console.log(res.valido, res.descricao);
```

Métodos (rotas documentadas da API): `health`, `consultar`, `buscar`,
`tributos`, `secoes`, `capitulos`, `validar` e `validarLote`
(`POST /api/ncm/validar-lote` com `{ "ncms": [...] }`).
Erros HTTP/rede viram `NcmFiscalProError` com `status` e `body`.
Opções: `baseUrl`, `apiKey` (opcional), `fetchImpl` e `timeoutMs`.
