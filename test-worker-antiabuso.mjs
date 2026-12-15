// Testes offline do antiabuso do worker.js (sem rede, sem chave real).
// Uso: node test-worker-antiabuso.mjs
import worker from './worker.js';

// Cache de borda falso, em memória (imita caches.default do Cloudflare).
const store = new Map();
globalThis.caches = {
  default: {
    async match(req) {
      const hit = store.get(req.url);
      return hit ? hit.clone() : undefined;
    },
    async put(req, res) {
      store.set(req.url, res.clone());
    },
  },
};

const ctx = { waitUntil: (p) => p };
let falhas = 0;
function ok(cond, nome) {
  console.log((cond ? 'PASS' : 'FAIL') + ' ' + nome);
  if (!cond) falhas++;
}
async function chamar(path, { ip, headers = {}, method = 'GET', body, env = {} } = {}) {
  const req = new Request('https://ncmfiscal-pro-api.diffstore264.workers.dev' + path, {
    method,
    headers: { 'CF-Connecting-IP': ip, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const res = await worker.fetch(req, env, ctx);
  const texto = await res.text();
  let json = null;
  try { json = JSON.parse(texto); } catch (_) {}
  return { res, json, texto };
}

// 1) Health público, sem oráculo de chave, cacheado na 2ª chamada
{
  const a = await chamar('/health', { ip: '10.0.0.1', headers: { 'x-api-key': 'ncm_live_falsa123456789' } });
  ok(a.res.status === 200 && a.json.ok === true, 'health 200 sem chave real');
  ok(!('autenticado' in a.json), 'health não expõe autenticado (sem oráculo de chave)');
  ok((a.res.headers.get('Cache-Control') || '').includes('max-age=30'), 'health com Cache-Control curto');
  const b = await chamar('/health', { ip: '10.0.0.1' });
  ok(b.res.headers.get('X-Edge-Cache') === 'HIT', 'health 2ª chamada é HIT de cache');
}

// 2) Consulta sem chave funciona; 2ª é HIT mesmo com parâmetro lixo (anti cache-busting)
{
  const a = await chamar('/api/ncm/8517.13.00', { ip: '10.0.0.2' });
  ok(a.res.status === 200 && a.json.valido === true, 'consulta pública sem chave');
  ok(a.res.headers.get('X-Edge-Cache') === 'MISS', 'consulta 1ª é MISS');
  ok(a.res.headers.get('X-RateLimit-Limit') === '60', 'header de limite público presente');
  const b = await chamar('/api/ncm/85171300?x=aleatorio123&y=outro', { ip: '10.0.0.2' });
  ok(b.res.headers.get('X-Edge-Cache') === 'HIT', 'parâmetro lixo não fura o cache (chave canônica)');
  ok(b.json.valido === true && b.json.auditoria && b.json.timestamp, 'HIT regera timestamp/auditoria');
  const gravado = [...store.values()].map((r) => r.headers.get('X-Audit-Hash'));
  ok(gravado.every((h) => h === null), 'cache gravado sem X-Audit-Hash de visitante');
}

// 3) Chave falsa NÃO eleva: lote de 51 continua barrado no teto público (50)
{
  const lote = { ncms: Array.from({ length: 51 }, () => '85171300') };
  const falsa = await chamar('/api/ncm/validar-lote', {
    ip: '10.0.0.3', method: 'POST', body: lote,
    headers: { 'x-api-key': 'ncm_master_falsa123456789' },
  });
  ok(falsa.res.status === 413, 'chave falsa com prefixo não eleva lote (413)');
  ok(falsa.res.headers.get('X-RateLimit-Limit') === '60', 'chave falsa fica no limite público');
  // Chave igual ao secret do Worker eleva (valor só de teste, não é segredo real)
  const env = { API_KEY: 'chave-de-teste-offline-123456' };
  const real = await chamar('/api/ncm/validar-lote', {
    ip: '10.0.0.4', method: 'POST', body: lote,
    headers: { 'x-api-key': 'chave-de-teste-offline-123456' }, env,
  });
  ok(real.res.status === 200 && real.json.totalProcessado === 51, 'chave de secret eleva lote');
  ok(real.res.headers.get('X-RateLimit-Limit') === '300', 'chave de secret eleva limite');
  // Sem secret configurado, nenhuma chave eleva
  const semSecret = await chamar('/api/ncm/validar-lote', {
    ip: '10.0.0.5', method: 'POST', body: lote,
    headers: { 'x-api-key': 'chave-de-teste-offline-123456' }, env: {},
  });
  ok(semSecret.res.status === 413, 'sem secret no Worker, ninguém eleva');
}

// 4) Corpo gigante = 413 antes de parsear; q gigante = 400; limit inválido não vira NaN
{
  const grande = await chamar('/api/ncm/validar-lote', {
    ip: '10.0.0.6', method: 'POST', body: { ncms: ['8'.repeat(20000)] },
  });
  ok(grande.res.status === 413, 'corpo acima do teto = 413');
  const q = await chamar('/api/ncm/busca?q=' + 'a'.repeat(200), { ip: '10.0.0.6' });
  ok(q.res.status === 400, 'busca com q acima do teto = 400');
  const lim = await chamar('/api/ncm/busca?q=smartphone&limit=abc&page=xyz', { ip: '10.0.0.6' });
  ok(lim.res.status === 200 && lim.json.limite === 20 && lim.json.pagina === 1, 'limit/page inválidos caem no padrão');
  const valor = await chamar('/api/ncm/tributos?ncm=85171300&valor=999999999999', { ip: '10.0.0.6' });
  ok(valor.res.status === 400, 'valor de tributos acima do teto = 400');
}

// 5) Busca custa 5 tokens: 12 buscas distintas passam, a 13ª toma 429
{
  let ultimo;
  for (let i = 1; i <= 13; i++) {
    ultimo = await chamar('/api/ncm/busca?q=termo' + i + 'xyz', { ip: '10.0.0.7' });
    if (i <= 12 && ultimo.res.status !== 200) break;
  }
  ok(ultimo.res.status === 429, 'busca ponderada: 13ª no minuto = 429');
  ok(Number(ultimo.res.headers.get('Retry-After')) >= 1, '429 traz Retry-After');
}

// 6) Enumerar código inválido: 404 cacheado (2ª igual é HIT) e limite vale
{
  const a = await chamar('/api/ncm/99999999', { ip: '10.0.0.8' });
  ok(a.res.status === 404, 'código inexistente = 404');
  const b = await chamar('/api/ncm/99999999?lixo=1', { ip: '10.0.0.8' });
  ok(b.res.headers.get('X-Edge-Cache') === 'HIT', '404 repetido vem do cache negativo');
  let ultimo;
  for (let i = 0; i < 61; i++) {
    ultimo = await chamar('/api/ncm/' + String(10000000 + i), { ip: '10.0.0.9' });
  }
  ok(ultimo.res.status === 429, 'enumeração distinta estoura o limite por IP (429)');
}

console.log(falhas ? `\n${falhas} FALHA(S)` : '\nTODOS OS TESTES PASSARAM');
process.exit(falhas ? 1 : 0);
