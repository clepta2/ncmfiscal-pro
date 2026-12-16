import { NcmFiscalPro } from './ncmfiscal-pro.js';

let __falhas = 0;
const __assertOriginal = console.assert.bind(console);
console.assert = (cond, ...args) => { if (!cond) { __falhas++; __assertOriginal(false, ...args); } };

console.log('🧪 Iniciando Bateria de Testes do NcmFiscalPro (15.157 NCMs)...');

// 1. Limpeza e Formatação
const formatado = NcmFiscalPro.formatar('85171300');
console.assert(formatado === '8517.13.00', 'Formatação de 8 dígitos deve conter pontos corretos');
const limpo = NcmFiscalPro.limpar('8517.13.00');
console.assert(limpo === '85171300', 'Limpeza deve remover pontos');
console.log('✅ 1. Limpeza e Formatação OK:', limpo, '->', formatado);

// 2. Consulta de NCM Válido e Faturável (Smartphones: 8517.13.00)
const resSmart = NcmFiscalPro.consultar('8517.13.00');
console.assert(resSmart.ok === true, 'Consulta de smartphone deve retornar ok');
console.assert(resSmart.valido === true, 'Deve ser válido');
console.assert(resSmart.faturavel === true, '8 dígitos deve ser faturável na NF-e');
console.assert(resSmart.hierarquia.capitulo.codigoLimpo === '85', 'Capítulo deve ser 85');
console.assert(resSmart.hierarquia.posicao.codigoLimpo === '8517', 'Posição deve ser 8517');
console.assert(resSmart.hierarquia.subitem.codigoLimpo === '85171300', 'Subitem deve ser 85171300');
console.assert(resSmart.dicaVarejo.exigeImei === true, 'Smartphones devem alertar sobre exigência de IMEI');
console.assert(resSmart.cestSugerido.codigo === '21.053.00', 'CEST sugerido deve ser 21.053.00');
console.assert(resSmart.secao.numero === 'XVI', 'Seção deve ser XVI (Tecnologia/Eletrônicos)');
console.log('✅ 2. Consulta Smartphone OK:', resSmart.codigo, '| CEST:', resSmart.cestSugerido.codigo, '| Seção:', resSmart.secao.numero);

// 3. Consulta com código limpo sem pontos
const resLimpo = NcmFiscalPro.consultar('84713012');
console.assert(resLimpo.valido === true, 'Consulta sem pontos deve funcionar');
console.assert(resLimpo.codigo === '8471.30.12', 'Deve devolver código formatado canônico');
console.assert(resLimpo.dicaVarejo.exigeSerial === true, 'Notebooks exigem número de série');
console.assert(resLimpo.cestSugerido.codigo === '21.001.00', 'CEST do notebook deve ser 21.001.00');
console.log('✅ 3. Consulta Notebook (sem pontos) OK:', resLimpo.codigo, '| CEST:', resLimpo.cestSugerido.codigo);

// 4. Consulta de NCM Agrupador não faturável (Posição: 8517 de 4 dígitos)
const resAgrupador = NcmFiscalPro.consultar('8517');
console.assert(resAgrupador.valido === true, 'NCM 8517 existe na tabela Camex');
console.assert(resAgrupador.faturavel === false, '4 dígitos não é faturável na SEFAZ');
console.assert(resAgrupador.orientacaoFiscal.permiteEmissaoNFe === false, 'Não deve permitir emissão direta');
console.log('✅ 4. Proteção contra Rejeição 778 SEFAZ OK:', resAgrupador.orientacaoFiscal.aviso.slice(0, 50) + '...');

// 5. Consulta de NCM Inexistente
const resInexistente = NcmFiscalPro.consultar('99999999');
console.assert(resInexistente.valido === false, 'NCM 99999999 deve ser inválido');
console.log('✅ 5. Bloqueio de NCM Inexistente OK:', resInexistente.motivo);

// 6. Busca por Texto (ex: "cerveja")
const buscaCerveja = NcmFiscalPro.buscar('cerveja', { limite: 5, apenasFaturaveis: true });
console.assert(buscaCerveja.ok === true, 'Busca deve retornar ok');
console.assert(buscaCerveja.totalResultados > 0, 'Deve encontrar resultados para cerveja');
console.assert(buscaCerveja.resultados[0].faturavel === true, 'Filtro apenasFaturaveis deve respeitar');
console.log('✅ 6. Busca por texto ("cerveja") OK:', buscaCerveja.totalResultados, 'encontrados em', buscaCerveja.tempoMs, 'ms. Primeiro:', buscaCerveja.resultados[0].codigo, buscaCerveja.resultados[0].descricao);

// 7. Busca por Prefixo Numérico ("8517")
const buscaPrefixo = NcmFiscalPro.buscar('8517', { limite: 10 });
console.assert(buscaPrefixo.totalResultados > 0, 'Deve encontrar subitens do prefixo 8517');
console.log('✅ 7. Busca por Prefixo ("8517") OK:', buscaPrefixo.totalResultados, 'itens sob a posição telefônica.');

// 8. Listagem de Capítulos Oficiais (96 Capítulos)
const capitulos = NcmFiscalPro.listarCapitulos();
console.assert(capitulos.length >= 95, 'Deve listar cerca de 96 capítulos');
console.assert(capitulos[0].codigoLimpo === '01', 'Primeiro capítulo deve ser Animais Vivos (01)');
console.log('✅ 8. Listagem de Capítulos OK: Total de Capítulos Mercosul =', capitulos.length);

// 9. Validação Rápida
const v1 = NcmFiscalPro.validar('8517.13.00');
console.assert(v1.valido === true && v1.faturavel === true, '8517.13.00 deve ser válido e faturável');
const v2 = NcmFiscalPro.validar('12345678');
console.assert(v2.valido === false, 'NCM falso deve ser inválido');
console.log('✅ 9. Validação Rápida OK');

// 10. Validação em Lote (Auditoria de Catálogo)
const lote = NcmFiscalPro.validarLote(['8517.13.00', '8471.30.12', '9999.99.99', '8517']);
console.assert(lote.totalProcessado === 4, 'Processou 4 itens');
console.assert(lote.totalValidos === 3, '3 válidos');
console.assert(lote.totalInvalidos === 1, '1 inválido');
console.assert(lote.totalFaturaveisNFe === 2, '2 faturáveis');
console.log('✅ 10. Validação em Lote OK:', lote.totalValidos, 'válidos /', lote.totalFaturaveisNFe, 'faturáveis na NF-e');

// 11. Hash de Auditoria Criptográfica
const aud = NcmFiscalPro.gerarHashAuditoria('85171300', '200.189.112.45');
console.assert(aud.hash && aud.hash.startsWith('aud_ncm_85171300_'), 'Hash deve começar com prefixo padrão');
console.log('✅ 11. Hash de Auditoria LGPD OK:', aud.hash, aud.ipAnonimizado);

// 12. As 21 Seções Oficiais Camex
const secoes = NcmFiscalPro.listarSecoes();
console.assert(secoes.length === 21, 'Devem existir exatamente 21 seções');
console.log('✅ 12. As 21 Seções Camex OK: Total =', secoes.length);

// 13. Estimativa de Tributos (Lei 12.741 / IBPT)
const trib = NcmFiscalPro.estimarTributos('8517.13.00', 1000.00);
console.assert(trib.ok === true, 'Estimativa deve retornar ok');
console.assert(trib.tributoTotalEstimado > 0, 'Valor total deve ser maior que 0');
console.log('✅ 13. Cálculo de Tributos da Lei 12.741 OK:', trib.textoCupomFiscal);

// 14. Testes de Lote do Worker
import worker from './worker.js';
console.log('\n--- 14. Testes do Endpoint de Lote do Worker ---');
const resLote = await worker.fetch(new Request('https://api.test/api/ncm/validar-lote', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ ncms: ['8517.13.00', '8471.30.12', '99999999'] })
}), {});
const bodyLote = await resLote.json();
console.assert(resLote.status === 200, 'Status deve ser 200');
console.assert(bodyLote.totalProcessado === 3, 'Deve processar 3 itens');
console.assert(bodyLote.totalValidos === 2, '2 válidos');
console.assert(bodyLote.totalInvalidos === 1, '1 inválido');
console.log('✅ Validação em lote do worker processou e reportou resultados por item');

const resExcesso = await worker.fetch(new Request('https://api.test/api/ncm/validar-lote', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ ncms: Array(51).fill('85171300') })
}), {});
console.assert(resExcesso.status === 413, 'Excesso gratuito deve retornar 413');
console.log('✅ Excesso de tamanho de lote gratuito rejeitado com 413');

const resMetodo = await worker.fetch(new Request('https://api.test/api/ncm/validar-lote'), {});
console.assert(resMetodo.status === 405, 'GET deve retornar 405');
console.log('✅ Método incorreto rejeitado');



// 15. Antiabuso: 405, chave falsa, binding e base vigente
console.log('\n--- 15. Antiabuso (405 / chave falsa / binding / base) ---');
for (const metodo of ['PUT', 'DELETE', 'PATCH']) {
  const r = await worker.fetch(new Request('https://api.test/api/ncm/84713012', {
    method: metodo, headers: { 'CF-Connecting-IP': '203.0.113.30' }
  }), {}, {});
  console.assert(r.status === 405, `${metodo} deve responder 405`);
  console.assert((r.headers.get('allow') || '').includes('GET'), `${metodo} deve trazer Allow`);
  console.assert((r.headers.get('cache-control') || '').includes('no-store'), `${metodo} deve ser no-store`);
  console.assert(r.headers.get('x-ratelimit-limit') === '60', `${metodo} deve trazer X-RateLimit-Limit 60`);
}
console.log('✅ PUT/DELETE/PATCH respondem 405 com Allow, no-store e X-RateLimit');

for (const chave of ['ncm_pro_falsa', 'master_falsa', 'ncm_live_falsa']) {
  const r = await worker.fetch(new Request('https://api.test/api/ncm/84713012', {
    headers: { 'CF-Connecting-IP': '203.0.113.31', 'x-api-key': chave }
  }), {}, {});
  console.assert(r.status === 200 && r.headers.get('x-ratelimit-limit') === '60',
    `chave falsa ${chave} não deve elevar limite`);
}
const loteFalso = await worker.fetch(new Request('https://api.test/api/ncm/validar-lote', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.32', 'Authorization': 'Bearer master_falsa' },
  body: JSON.stringify({ ncms: Array(51).fill('85171300') })
}), {}, {});
console.assert(loteFalso.status === 413, 'lote de 51 com chave falsa segue no teto gratuito (413)');
console.log('✅ Chave falsa não eleva limite nem lote');

let chamadasBinding = 0;
const envBinding = { RATE_LIMITER: { limit: async () => { chamadasBinding++; return { success: true }; } } };
const rBinding = await worker.fetch(new Request('https://api.test/api/ncm/84713012', {
  headers: { 'CF-Connecting-IP': '203.0.113.33' }
}), envBinding, {});
console.assert(rBinding.status === 200 && rBinding.headers.get('x-ratelimit-scope') === 'colo',
  'com binding, scope deve ser colo');
console.assert(chamadasBinding >= 1, 'binding deve ser consultado');
const envBloqueio = { RATE_LIMITER: { limit: async () => ({ success: false }) } };
const rBloqueio = await worker.fetch(new Request('https://api.test/api/ncm/84713012', {
  headers: { 'CF-Connecting-IP': '203.0.113.34' }
}), envBloqueio, {});
console.assert(rBloqueio.status === 429, 'binding bloqueando deve responder 429');
console.log('✅ Binding RATE_LIMITER consultado (colo) e bloqueio vira 429');

const rHealth = await worker.fetch(new Request('https://api.test/health', {
  headers: { 'CF-Connecting-IP': '203.0.113.35' }
}), {}, {});
const bodyHealth = await rHealth.json();
console.assert(rHealth.status === 200 && bodyHealth.ok === true, 'health deve responder ok');
const rRaiz = await worker.fetch(new Request('https://api.test/?format=json', {
  headers: { 'CF-Connecting-IP': '203.0.113.36' }
}), {}, {});
const bodyRaiz = await rRaiz.json();
console.assert(bodyRaiz.totalNcms === 15157, 'raiz JSON deve declarar a base vigente de 15.157 NCMs');
console.log('✅ Raiz JSON declara base vigente:', bodyRaiz.totalNcms, 'NCMs');

if (__falhas > 0) { console.error(`❌ ${__falhas} asserção(ões) falharam`); process.exit(1); }
console.log('🎉 Todos os testes passaram com sucesso!');
