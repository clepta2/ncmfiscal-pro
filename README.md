# 📦 NCM Fiscal Pro

> **Documentação Oficial da API & SDK de Classificação Fiscal, Árvore Mercosul e Tributação (Camex / Receita Federal).**  
> Leitura pública no Cloudflare Workers **sem chave obrigatória**, com proteção antiabuso (limite por IP, cache e `405` em escrita indevida).
> Base vigente em 2026-12-15 (Resolução Gecex nº 948/2026): **15.157 NCMs**, 10.516 faturáveis.

[![CI](https://github.com/clepta2/ncmfiscal-pro/actions/workflows/ci.yml/badge.svg)](https://github.com/clepta2/ncmfiscal-pro/actions/workflows/ci.yml)
[![JavaScript](https://img.shields.io/badge/JavaScript-ES%20Modules-yellow.svg)](#)
[![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-orange.svg)](#)
[![License: Proprietary](https://img.shields.io/badge/License-Propriet%C3%A1ria-red.svg)](LICENSE)
[![Version](https://img.shields.io/badge/Version-1.0.0-informational.svg)](package.json)

---

## 🛡️ Acesso e antiabuso

```http
GET /api/ncm/8517.13.00 HTTP/1.1
Host: ncmfiscal-pro-api.diffstore264.workers.dev
```

Sem chave obrigatória na leitura: 60 tokens/minuto por IP (binding de rate limiting por colo + bucket local de fallback; busca e lote custam mais tokens), cache de borda, chave falsa não eleva limite e `PUT`/`DELETE`/`PATCH` respondem `405` com `Allow`. Toda resposta traz `X-RateLimit-Limit/Remaining/Reset/Scope`.

---

## 🚀 Uso local (SDK com base embutida)

Utilize o arquivo `ncmfiscal-pro.js` deste repositório diretamente no Node.js, Bun, Deno ou no navegador. Para consultar o serviço remoto, use o cliente HTTP em `sdk/ncmfiscal-pro-client.js` (veja `docs/sdk-client.md`), também sem chave.

---

## ⚡ Uso com o SDK Oficial

```javascript
import { NcmFiscalPro } from './ncmfiscal-pro.js';

// 1. Consulta Completa de NCM (Smartphones: 8517.13.00)
const resSmart = NcmFiscalPro.consultar('8517.13.00');

console.log(resSmart.valido);                     // true
console.log(resSmart.descricao);                  // "Telefones inteligentes (smartphones)"
console.log(resSmart.faturavel);                  // true (8 dígitos apto para emissão de NF-e)
console.log(resSmart.secao.nome);                 // "Tecnologia, Celulares, Notebooks & Eletrônicos"
console.log(resSmart.hierarquia.capitulo.codigo); // "85"
console.log(resSmart.cestSugerido.codigo);        // "21.053.00" (Substituição Tributária)
console.log(resSmart.dicaVarejo.exigeImei);       // true (Alerta de IMEI obrigatório na NF-e)

// 2. Cálculo de Tributos da Lei da Transparência Fiscal 12.741 / IBPT
const imposto = NcmFiscalPro.estimarTributos('8517.13.00', 1500.00);

console.log(imposto.tributoTotalFormatado);       // "R$ 492,75"
console.log(imposto.percentualTotal);             // 32.85 (%)
console.log(imposto.textoCupomFiscal);            // "Trib. aprox.: R$ 492,75 (32.85%) Fonte: IBPT/Lei 12.741"

// 3. Busca Textual Inteligente e por Prefixo (Autocomplete em PDV)
const busca = NcmFiscalPro.buscar('cerveja', { limite: 5, apenasFaturaveis: true });

console.log(busca.totalResultados);               // 7
console.log(busca.resultados[0].codigo);          // "2202.91.00"
console.log(busca.resultados[0].descricao);       // "Cerveja sem álcool"

// 4. Escudo Ativo Anti-Rejeição 778 da SEFAZ
const resAgrupador = NcmFiscalPro.consultar('8517'); // Posição de 4 dígitos

console.log(resAgrupador.faturavel);              // false
console.log(resAgrupador.orientacaoFiscal.aviso); // "ATENÇÃO: A SEFAZ rejeita notas fiscais (Rejeição 778)..."
```

---

## 🌐 Endpoint Cloudflare Workers (sem chave)

* **Endpoint Cloudflare:** `GET https://ncmfiscal-pro-api.diffstore264.workers.dev/api/ncm/:codigo`
* **Acesso:** leitura pública sem chave, antiabuso por IP/cache

### Exemplos via cURL:
```bash
# Consulta direta por código NCM
curl "https://ncmfiscal-pro-api.diffstore264.workers.dev/api/ncm/8517.13.00"
```
```bash
# Busca de produtos por texto livre
curl "https://ncmfiscal-pro-api.diffstore264.workers.dev/api/ncm/busca?q=smartphone&limit=5"
```
```bash
# Estimativa de tributos para Cupom Fiscal (Lei 12.741)
curl "https://ncmfiscal-pro-api.diffstore264.workers.dev/api/ncm/tributos?ncm=8517.13.00&valor=1000"
```

### Exemplo de Resposta JSON Completa:
```json
{
  "ok": true,
  "valido": true,
  "codigo": "8517.13.00",
  "codigoLimpo": "85171300",
  "totalDigitos": 8,
  "nivel": "subitem",
  "faturavel": true,
  "descricao": "Telefones inteligentes (smartphones)",
  "descricaoPai": "Aparelhos telefônicos, incluindo os telefones inteligentes (smartphones)...",
  "secao": {
    "numero": "XVI",
    "nome": "Tecnologia, Celulares, Notebooks & Eletrônicos",
    "icone": "📱",
    "aliquotasMedias": {
      "nac": 14.85,
      "imp": 22.4,
      "est": 18,
      "mun": 0
    }
  },
  "hierarquia": {
    "capitulo": {
      "codigo": "85",
      "codigoLimpo": "85",
      "descricao": "Máquinas, aparelhos e materiais elétricos, e suas partes..."
    },
    "posicao": {
      "codigo": "85.17",
      "codigoLimpo": "8517",
      "descricao": "Aparelhos telefônicos..."
    },
    "subposicao": {
      "codigo": "8517.1",
      "codigoLimpo": "85171",
      "descricao": "Aparelhos telefônicos..."
    },
    "subitem": {
      "codigo": "8517.13.00",
      "codigoLimpo": "85171300",
      "descricao": "Telefones inteligentes (smartphones)"
    }
  },
  "tributacaoAproximada": {
    "federalNacionalPercentual": 14.85,
    "federalImportadoPercentual": 22.4,
    "estadualPercentual": 18,
    "municipalPercentual": 0,
    "fonte": "IBPT / Lei da Transparência Fiscal 12.741/2012"
  },
  "cestSugerido": {
    "codigo": "21.053.00",
    "segmento": "Produtos eletrônicos, eletroeletrônicos e eletrodomésticos",
    "descricao": "Telefones inteligentes (smartphones)"
  },
  "orientacaoFiscal": {
    "permiteEmissaoNFe": true,
    "aviso": "Código de 8 dígitos apto para emissão de NF-e, NFC-e e Cupom Fiscal.",
    "cfopSugerido": "5102",
    "csosnSugerido": "102"
  },
  "dicaVarejo": {
    "nomeComercial": "Smartphones & Celulares Touchscreen Novos",
    "exigeImei": true,
    "exigeSerial": false,
    "orientacaoPratica": "Obrigatoriedade de informar o IMEI (15 dígitos) na nota fiscal (NFC-e/NF-e) para garantia do fabricante e indenizações de seguro."
  },
  "fonte": "Receita Federal do Brasil / Camex Mercosul",
  "auditoria": {
    "hash": "aud_ncm_85171300_1794402594101_4c0ed342",
    "ipAnonimizado": "ip_4c0ed342",
    "timestamp": "2026-11-11T13:00:00.000Z"
  }
}
```

---

## 📚 Tabela de Endpoints da API

| Método | Endpoint | Finalidade |
| :---: | :--- | :--- |
| **`GET`** | `/api/ncm/:codigo` | Detalhes completos, Seção Camex, alíquotas IBPT, CEST sugerido e aptidão NF-e. |
| **`GET`** | `/api/ncm/busca?q=...` | Busca textual e por prefixo numérico com ranqueamento inteligente. |
| **`GET`** | `/api/ncm/tributos?ncm=...&valor=100` | Cálculo aproximado de tributos para cupom fiscal / NFC-e (Lei 12.741). |
| **`GET`** | `/api/ncm/secoes` | Lista as 21 Seções Oficiais da Tabela Camex (I a XXI). |
| **`GET`** | `/api/ncm/capitulos` | Listagem dos 96 capítulos do Mercosul (01 a 99) com contagem de subitens. |
| **`GET`** | `/api/ncm/validar?ncm=...` | Validação rápida de NCM para formulários de cadastro de produto. |
| **`POST`** | `/api/ncm/validar-lote` | Auditoria de catálogo em massa (até 50 NCMs por requisição sem chave). |
| **`GET`** | `/health` | Status operacional (resposta mínima). |
| **`GET`** | `/?format=json` | Total de NCMs e fonte/data da base vigente. |

---

## 🛡️ Proteção Ativa Contra a Rejeição 778 da SEFAZ

A **Rejeição 778** da SEFAZ ocorre quando o emissor tenta autorizar um XML de NF-e ou NFC-e informando um código NCM que **não é folha de 8 dígitos** (por exemplo, informando apenas a posição `8517` ou o capítulo `85`).

O **NcmFiscalPro** analisa matematicamente e aduaneiramente o código e indica:
- `faturavel: true`: NCM de 8 dígitos homologado pela Receita Federal, apto para XML fiscal.
- `faturavel: false`: Código agrupador intermediário (capítulo, posição ou subposição). Rejeição imediata garantida na SEFAZ.

---

## 📄 Licença

Distribuído sob os Termos de Uso e Licença Proprietária do Cliente SDK. Veja [LICENSE](LICENSE) para mais detalhes.

Copyright (c) 2026 clepta2

