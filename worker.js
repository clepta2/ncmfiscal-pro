/**
 * worker.js
 * Cloudflare Worker Anycast para NCM Fiscal Pro API (diffstore264.workers.dev)
 * 
 * @license MIT
 * @see https://github.com/clepta2/ncmfiscal-pro
 */

import { NcmFiscalPro } from './ncmfiscal-pro.js';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-api-key',
  'Access-Control-Max-Age': '86400',
  'Access-Control-Expose-Headers': 'X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset, X-RateLimit-Scope, X-Edge-Cache, Retry-After'
};

// Antiabuso (2026-12-15): uso público SEM chave obrigatória; chave só eleva
// limite se for exatamente um secret do Worker (env.API_KEY / env.PRO_KEY).
// Prefixo conhecido (ncm_live_ etc.) sozinho NÃO vale nada — antes qualquer
// chave falsa com prefixo ganhava 300 req/min e lote de 200.
const LIMITE_PUBLICO = 60;      // tokens/min por IP: binding RATE_LIMITER (por colo) + bucket local p/ headers/fallback
const LIMITE_COMERCIAL = 300;   // idem, só com chave real de secret
const MAX_CORPO_BYTES = 16384;  // teto do JSON de POST (lote de 200 cabe folgado)
const MAX_Q = 80;               // teto do termo de busca
const MAX_VALOR = 1e9;          // teto do valor em /tributos
const MAX_QUERY = 512;          // teto da query string inteira (antes só q tinha teto)
const MAX_PATH = 128;           // teto do caminho (codigo no path idem)
const MAX_CODIGO = 32;          // teto bruto de ncm/codigo (com pontuação); dígitos <= 8
const MAX_AUTH = 256;           // header de chave acima disso nunca eleva

const ipBuckets = new Map();

function checkRateLimit(ip, limit = LIMITE_PUBLICO, windowMs = 60000, custo = 1) {
  const now = Date.now();
  let entry = ipBuckets.get(ip);
  if (!entry || now > entry.resetAt) {
    if (!entry && ipBuckets.size >= 10000) {
      for (const [k, v] of ipBuckets) {
        if (now > v.resetAt) ipBuckets.delete(k);
      }
      // Ainda cheio de IPs ativos: despeja o mais antigo em vez de crescer sem teto.
      if (ipBuckets.size >= 10000) ipBuckets.delete(ipBuckets.keys().next().value);
    }
    entry = { count: custo, resetAt: now + windowMs };
    ipBuckets.set(ip, entry);
    return { ok: custo <= limit, remaining: Math.max(0, limit - custo), resetAt: entry.resetAt };
  }
  entry.count += custo;
  if (entry.count > limit) {
    return { ok: false, remaining: 0, resetAt: entry.resetAt };
  }
  return { ok: true, remaining: limit - entry.count, resetAt: entry.resetAt };
}

// Leitura do bucket sem consumir token (resposta de cache HIT também
// expõe Remaining/Reset coerentes, sem cobrar a rota barata).
function peekRateLimit(ip, limit = LIMITE_PUBLICO, windowMs = 60000) {
  const now = Date.now();
  const entry = ipBuckets.get(ip);
  if (!entry || now > entry.resetAt) return { remaining: limit, resetAt: now + windowMs };
  return { remaining: Math.max(0, limit - entry.count), resetAt: entry.resetAt };
}

// Rate Limiting binding (2026-12-15, rollout pós-pilotos feriados/bancos/
// CPF/municípios): bloqueio autoritativo aproximado POR COLO (compartilhado
// entre isolates, não global mundial), key 'ncm:'+IP, 60/min = limite
// público atual. Custo por rota também no binding: limit() conta 1 por
// chamada, então chama `custo` vezes (busca 5, lote 10, capítulos/seções 2).
// Bucket local segue só p/ Remaining/Reset e fallback se o binding estiver
// ausente/falhar (nunca ilimitado). Comercial (secret exato, 300/min) não
// chama o binding de 60. Sem chave obrigatória, sem escrita KV.
async function consumirBinding(env, clientIp, custo, isCommercial) {
  if (isCommercial || !env || !env.RATE_LIMITER || typeof env.RATE_LIMITER.limit !== 'function') {
    return { scope: 'isolate-fallback', blocked: false };
  }
  try {
    for (let i = 0; i < custo; i++) {
      const { success } = await env.RATE_LIMITER.limit({ key: 'ncm:' + clientIp });
      if (!success) return { scope: 'colo', blocked: true };
    }
    return { scope: 'colo', blocked: false };
  } catch (_) {
    return { scope: 'isolate-fallback', blocked: false };
  }
}
function scopeSemConsumo(env, isCommercial) {
  return (!isCommercial && env && env.RATE_LIMITER && typeof env.RATE_LIMITER.limit === 'function')
    ? 'colo' : 'isolate-fallback';
}
function resposta429(retryAfterSeg, extra) {
  return new Response(JSON.stringify({
    ok: false, code: 'RATE_LIMITED',
    error: 'Limite temporário de requisições excedido. Aguarde o período indicado em Retry-After.',
    retryAfterSeconds: retryAfterSeg, ...(extra || {})
  }), {
    status: 429,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
      'Retry-After': String(retryAfterSeg), ...CORS_HEADERS }
  });
}

// Comparação em tempo (quase) constante; secret curto/ausente nunca eleva.
function chaveReal(cleanKey, env) {
  if (!cleanKey || cleanKey.length < 16 || !env) return false;
  for (const secret of [env.API_KEY, env.PRO_KEY]) {
    if (!secret || String(secret).length < 16) continue;
    const esperado = String(secret);
    if (esperado.length !== cleanKey.length) continue;
    let diff = 0;
    for (let i = 0; i < esperado.length; i++) diff |= esperado.charCodeAt(i) ^ cleanKey.charCodeAt(i);
    if (diff === 0) return true;
  }
  return false;
}

function clampInt(valor, padrao, min, max) {
  const n = parseInt(valor, 10);
  if (!Number.isFinite(n)) return padrao;
  return Math.min(Math.max(n, min), max);
}

// Custo por rota: busca varre os 15.157 itens; lote processa até 200 códigos.
// Cobrar 1 token de tudo deixava o abuso mirar só na rota cara.
function custoRota(path) {
  if (path === '/api/ncm/busca' || path === '/api/busca') return 5;
  if (path === '/api/ncm/validar-lote' || path === '/api/validar-lote' || path === '/api/lote') return 10;
  if (path === '/api/ncm/capitulos' || path === '/api/capitulos' ||
      path === '/api/ncm/secoes' || path === '/api/secoes') return 2;
  return 1;
}

// Chave de cache canônica: só rota + parâmetros relevantes já normalizados.
// Parâmetro lixo (?x=aleatorio) NÃO fura o cache nem vira entrada nova.
function chaveCacheCanonica(url, path, wantsJson) {
  const digitos = (v) => String(v || '').replace(/\D/g, '');
  if (path === '/health' || path === '/status') return '/health';
  if (path === '/' || path === '/demo' || path === '/index.html') return wantsJson ? '/?format=json' : '/';
  if (path === '/api/ncm/secoes' || path === '/api/secoes') return '/api/ncm/secoes';
  if (path === '/api/ncm/capitulos' || path === '/api/capitulos') return '/api/ncm/capitulos';
  if (path === '/api/ncm/busca' || path === '/api/busca') {
    const q = (url.searchParams.get('q') || url.searchParams.get('query') || url.searchParams.get('termo') || '').trim().toLowerCase();
    if (!q || q.length > MAX_Q) return null;
    const limite = clampInt(url.searchParams.get('limit') || url.searchParams.get('limite'), 20, 1, 100);
    const pagina = clampInt(url.searchParams.get('page') || url.searchParams.get('pagina'), 1, 1, 1000);
    const fat = (url.searchParams.get('faturavel') === 'true' || url.searchParams.get('apenasFaturaveis') === 'true') ? '1' : '0';
    return `/api/ncm/busca?q=${encodeURIComponent(q)}&limit=${limite}&page=${pagina}&faturavel=${fat}`;
  }
  if (path === '/api/ncm/validar' || path === '/api/validar') {
    const ncm = digitos(url.searchParams.get('ncm') || url.searchParams.get('codigo') || url.searchParams.get('q'));
    return ncm && ncm.length <= 8 ? `/api/ncm/validar?ncm=${ncm}` : null;
  }
  if (path === '/api/ncm/tributos' || path === '/api/tributos') {
    const ncm = digitos(url.searchParams.get('ncm') || url.searchParams.get('codigo'));
    const valor = parseFloat(url.searchParams.get('valor') || '100');
    if (!ncm || ncm.length > 8 || !(valor > 0) || valor > MAX_VALOR) return null;
    return `/api/ncm/tributos?ncm=${ncm}&valor=${valor}`;
  }
  if (path.startsWith('/api/ncm/') || path === '/api/ncm') {
    let codigo = '';
    if (path.startsWith('/api/ncm/')) {
      try { codigo = decodeURIComponent(path.replace('/api/ncm/', '')); } catch (_) { return null; }
    } else {
      codigo = url.searchParams.get('codigo') || url.searchParams.get('ncm') || url.searchParams.get('q') || '';
    }
    const limpo = digitos(codigo);
    return limpo && limpo.length <= 8 ? `/api/ncm/${limpo}` : null;
  }
  return null;
}

// Lê JSON de POST com teto de tamanho ANTES de parsear (corpo gigante = 413).
async function lerJsonLimitado(request) {
  const declarado = parseInt(request.headers.get('Content-Length') || '', 10);
  if (Number.isFinite(declarado) && declarado > MAX_CORPO_BYTES) {
    const err = new Error('Corpo da requisição acima do limite de ' + MAX_CORPO_BYTES + ' bytes.');
    err.status = 413;
    throw err;
  }
  if (!request.body) return JSON.parse('');
  const reader = request.body.getReader();
  const partes = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_CORPO_BYTES) {
      try { await reader.cancel(); } catch (_) {}
      const err = new Error('Corpo da requisição acima do limite de ' + MAX_CORPO_BYTES + ' bytes.');
      err.status = 413;
      throw err;
    }
    partes.push(value);
  }
  const buf = new Uint8Array(total);
  let off = 0;
  for (const parte of partes) { buf.set(parte, off); off += parte.byteLength; }
  return JSON.parse(new TextDecoder().decode(buf));
}

async function handleRequest(request, env, ctx, meta) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/$/, '') || '/';
    const wantsJson = url.searchParams.get('format') === 'json' ||
      (request.headers.get('Accept') && request.headers.get('Accept').includes('application/json'));

    // 3. Autenticação opcional: sem chave = plano público; chave falsa NÃO eleva.
    // Chave SÓ por header (Authorization/x-api-key): ?api_key= na query é
    // ignorada de propósito (não eleva, não entra na chave de cache).
    // Só CF-Connecting-IP é confiável aqui (x-real-ip seria forjável fora da borda).
    const clientIp = request.headers.get('CF-Connecting-IP') || 'sem-ip';
    const authHeader = request.headers.get('Authorization') || request.headers.get('x-api-key') || '';
    const cleanKey = authHeader.length > MAX_AUTH ? '' : authHeader.replace(/^Bearer\s+/i, '').trim();
    const isCommercial = chaveReal(cleanKey, env);
    const maxReqs = isCommercial ? LIMITE_COMERCIAL : LIMITE_PUBLICO;
    meta.limite = maxReqs;

    // 0. Teto de URL: query/path gigantes não viram eco nem trabalho.
    // Consome token e expõe cota como qualquer outra resposta.
    if (url.search.length > MAX_QUERY || path.length > MAX_PATH) {
      const rl414 = checkRateLimit(clientIp, maxReqs, 60000, 1);
      meta.restante = rl414.remaining;
      meta.resetAt = rl414.resetAt;
      const b414 = rl414.ok ? await consumirBinding(env, clientIp, 1, isCommercial)
        : { scope: scopeSemConsumo(env, isCommercial), blocked: false };
      meta.scope = b414.scope;
      if (!rl414.ok || b414.blocked) {
        meta.restante = 0;
        return resposta429(b414.blocked ? 60 : Math.max(1, Math.ceil((rl414.resetAt - Date.now()) / 1000)));
      }
      return new Response(JSON.stringify({ ok: false, code: 'URL_TOO_LONG', error: 'URL acima do tamanho suportado.' }), {
        status: 414,
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...CORS_HEADERS }
      });
    }

    // 1+2. Preflight e método inválido também consomem token (antes flood livre).
    if (request.method === 'OPTIONS' || (request.method !== 'GET' && request.method !== 'POST')) {
      const rl0 = checkRateLimit(clientIp, maxReqs, 60000, 1);
      meta.restante = rl0.remaining;
      meta.resetAt = rl0.resetAt;
      const b0 = rl0.ok ? await consumirBinding(env, clientIp, 1, isCommercial)
        : { scope: scopeSemConsumo(env, isCommercial), blocked: false };
      meta.scope = b0.scope;
      if (!rl0.ok || b0.blocked) {
        meta.restante = 0;
        return resposta429(b0.blocked ? 60 : Math.max(1, Math.ceil((rl0.resetAt - Date.now()) / 1000)));
      }
      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }
      return new Response(JSON.stringify({
        ok: false,
        code: 'METHOD_NOT_ALLOWED',
        error: 'Método não permitido. Esta API opera estritamente com consultas GET e POST.'
      }), {
        status: 405,
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Allow': 'GET, POST, OPTIONS', ...CORS_HEADERS }
      });
    }

    // 3.1 Cache de borda DE VERDADE (antes só lia caches.default, nunca gravava:
    // nenhum HIT acontecia). HIT não consome token do limite — é a rota barata.
    // A chave é canônica, então parâmetro lixo não fura o cache.
    const canonica = request.method === 'GET' ? chaveCacheCanonica(url, path, wantsJson) : null;
    if (canonica && typeof caches !== 'undefined' && caches.default) {
      meta.cacheKey = new Request(new URL('/v4' + canonica, url.origin).toString(), { method: 'GET' }); // v4: rate limit binding (Scope fresco no HIT, sem cota gravada)
      try {
        const cached = await caches.default.match(meta.cacheKey);
        if (cached) {
          meta.cacheHit = true;
          meta.scope = scopeSemConsumo(env, isCommercial); // HIT não consome binding nem bucket (rota barata)
          const peek = peekRateLimit(clientIp, maxReqs);
          meta.restante = peek.remaining;
          meta.resetAt = peek.resetAt;
          // timestamp/auditoria são por requisição: nunca vêm do cache
          // compartilhado (auditoria carrega hash derivado do IP de quem pediu).
          const tipo = cached.headers.get('Content-Type') || '';
          if (tipo.includes('application/json')) {
            const dados = await cached.clone().json().catch(() => null);
            if (dados && typeof dados === 'object') {
              dados.timestamp = new Date().toISOString();
              const canonUrl = new URL(canonica, url.origin);
              if (canonica.startsWith('/api/ncm/validar')) dados.ncmInformado = canonUrl.searchParams.get('ncm') || '';
              else if (canonica.startsWith('/api/ncm/busca')) dados.termo = canonUrl.searchParams.get('q') || '';
              else if (/^\/api\/ncm\/\d+$/.test(canonica) && 'ncmInformado' in dados) dados.ncmInformado = canonica.replace('/api/ncm/', '');
              if (canonica.startsWith('/api/ncm/') && dados.valido) {
                dados.auditoria = NcmFiscalPro.gerarHashAuditoria(dados.codigoLimpo || '', clientIp);
              }
              const res = new Response(JSON.stringify(dados, null, 2), cached);
              res.headers.set('X-Edge-Cache', 'HIT');
              return res;
            }
          }
          const res = new Response(cached.body, cached);
          res.headers.set('X-Edge-Cache', 'HIT');
          return res;
        }
      } catch (_) {}
    }

    // 3.2 Limite por IP ponderado pelo custo da rota, valendo para TODAS as
    // rotas (antes /, /health e /demo eram isentos: flood livre no health e
    // na landing HTML, que ainda por cima não tinham cache).
    const custo = custoRota(path);
    const rl = checkRateLimit(clientIp, maxReqs, 60000, custo);
    meta.restante = rl.remaining;
    meta.resetAt = rl.resetAt;
    const binding = rl.ok ? await consumirBinding(env, clientIp, custo, isCommercial)
      : { scope: scopeSemConsumo(env, isCommercial), blocked: false };
    meta.scope = binding.scope;
    if (binding.blocked) { rl.ok = false; rl.remaining = 0; meta.restante = 0; }
    if (!rl.ok) {
      return new Response(JSON.stringify({
        ok: false,
        valido: false,
        code: 'RATE_LIMITED',
        error: 'Limite temporário de requisições excedido. Aguarde o período indicado em Retry-After.',
        retryAfterSeconds: binding.blocked ? 60 : Math.ceil((rl.resetAt - Date.now()) / 1000)
      }, null, 2), {
        status: 429,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          ...CORS_HEADERS,
          'Cache-Control': 'no-store',
          'Retry-After': String(binding.blocked ? 60 : Math.max(1, Math.ceil((rl.resetAt - Date.now()) / 1000))),
          'X-RateLimit-Limit': String(maxReqs),
          'X-RateLimit-Remaining': String(rl.remaining)
        }
      });
    }

    // 4. Healthcheck e Status
    if (path === '/health' || path === '/status') {
      // Health mínimo: sem versão/colo/cluster/totais (oráculo de infra).
      return new Response(JSON.stringify({
        ok: true,
        service: 'NCM Fiscal Pro API',
        status: 'online',
        timestamp: new Date().toISOString()
      }, null, 2), {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'public, max-age=30, s-maxage=30, stale-while-revalidate=30',
          ...CORS_HEADERS
        }
      });
    }

    // 5. Landing Page / Demo Interativo
    if (path === '/' || path === '/demo' || path === '/index.html') {
      if (wantsJson) {
        return new Response(JSON.stringify({
          ok: true,
          service: 'NCM Fiscal Pro API',
          cluster: 'Cloudflare Edge Anycast (diffstore264.workers.dev)',
          version: env.API_VERSION || '1.0.0',
          totalNcms: 15157,
          totalFaturaveis: 10516,
          baseVigenteEm: '2026-12-15',
          baseAto: 'Resolução Gecex nº 948/2026',
          baseFonte: 'Portal Único Siscomex - tabela NCM oficial',
          rotas: {
            consulta: '/api/ncm/:codigo',
            busca: '/api/ncm/busca?q=smartphone',
            capitulos: '/api/ncm/capitulos',
            secoes: '/api/ncm/secoes',
            tributos: '/api/ncm/tributos?ncm=8517.13.00&valor=1500',
            validacao: '/api/ncm/validar?ncm=8517.13.00',
            lote: '/api/ncm/validar-lote (POST)'
          },
          github: 'https://github.com/clepta2/ncmfiscal-pro'
        }, null, 2), {
          status: 200,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': request.method === 'GET' ? 'public, max-age=3600, s-maxage=3600, stale-while-revalidate=3600' : 'no-store',
            ...CORS_HEADERS
          }
        });
      }
      return new Response(getHtmlDemo(), {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': request.method === 'GET' ? 'public, max-age=3600, s-maxage=3600, stale-while-revalidate=3600' : 'no-store'
        }
      });
    }

    // 6. As 21 Seções Oficiais Camex (/api/ncm/secoes ou /api/secoes)
    if (path === '/api/ncm/secoes' || path === '/api/secoes') {
      const secoes = NcmFiscalPro.listarSecoes();
      return new Response(JSON.stringify({
        ok: true,
        totalSecoes: secoes.length,
        secoes,
        timestamp: new Date().toISOString()
      }, null, 2), {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': request.method === 'GET' ? 'public, max-age=86400, s-maxage=86400, stale-while-revalidate=86400' : 'no-store',
          ...CORS_HEADERS
        }
      });
    }

    // 7. Listagem de Capítulos Oficiais (/api/ncm/capitulos ou /api/capitulos)
    if (path === '/api/ncm/capitulos' || path === '/api/capitulos') {
      const capitulos = NcmFiscalPro.listarCapitulos();
      return new Response(JSON.stringify({
        ok: true,
        totalCapitulos: capitulos.length,
        capitulos,
        timestamp: new Date().toISOString()
      }, null, 2), {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': request.method === 'GET' ? 'public, max-age=86400, s-maxage=86400, stale-while-revalidate=86400' : 'no-store',
          ...CORS_HEADERS
        }
      });
    }

    // 8. Cálculo de Tributos da Lei 12.741 / IBPT (/api/ncm/tributos)
    if (path === '/api/ncm/tributos' || path === '/api/tributos') {
      let ncm = url.searchParams.get('ncm') || url.searchParams.get('codigo') || '';
      const valorBruto = url.searchParams.get('valor');
      let valor = valorBruto === null ? 100 : parseFloat(valorBruto);

      if (!ncm && request.method === 'POST') {
        try {
          const body = await lerJsonLimitado(request);
          const bruto = body.ncm || body.codigo || '';
          ncm = (typeof bruto === 'string' || typeof bruto === 'number') ? String(bruto) : '';
          if (body.valor !== undefined) valor = parseFloat(body.valor);
        } catch (err) {
          if (err.status === 413) {
            return new Response(JSON.stringify({ ok: false, code: 'PAYLOAD_TOO_LARGE', error: err.message }), {
              status: 413,
              headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...CORS_HEADERS }
            });
          }
        }
      }
      if (String(ncm).length > MAX_CODIGO || String(ncm).replace(/\D/g, '').length > 8) {
        return new Response(JSON.stringify({ ok: false, code: 'INVALID_NCM', error: 'Código NCM acima do tamanho suportado.' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...CORS_HEADERS }
        });
      }
      if (!Number.isFinite(valor) || valor <= 0 || valor > MAX_VALOR) {
        return new Response(JSON.stringify({ ok: false, code: 'INVALID_VALUE', error: 'Valor inválido ou acima do limite suportado.' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...CORS_HEADERS }
        });
      }

      const resTrib = NcmFiscalPro.estimarTributos(ncm, valor);
      const statusHttp = resTrib.ok ? 200 : 400;

      return new Response(JSON.stringify(resTrib, null, 2), {
        status: statusHttp,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': statusHttp === 200 && request.method === 'GET'
            ? 'public, max-age=86400, s-maxage=86400, stale-while-revalidate=86400' : 'no-store',
          ...CORS_HEADERS
        }
      });
    }

    // 9. Busca Textual e por Prefixo (/api/ncm/busca ou /api/busca)
    if (path === '/api/ncm/busca' || path === '/api/busca') {
      const q = (url.searchParams.get('q') || url.searchParams.get('query') || url.searchParams.get('termo') || '').trim();
      if (q.length > MAX_Q) {
        return new Response(JSON.stringify({ ok: false, code: 'INVALID_QUERY', error: 'Termo de busca acima de ' + MAX_Q + ' caracteres.' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...CORS_HEADERS }
        });
      }
      const limit = clampInt(url.searchParams.get('limit') || url.searchParams.get('limite'), 20, 1, 100);
      const page = clampInt(url.searchParams.get('page') || url.searchParams.get('pagina'), 1, 1, 1000);
      const faturavel = url.searchParams.get('faturavel') === 'true' || url.searchParams.get('apenasFaturaveis') === 'true';

      const resBusca = NcmFiscalPro.buscar(q, { limite: limit, pagina: page, apenasFaturaveis: faturavel });
      if (resBusca && typeof resBusca === 'object') resBusca.termo = q.toLowerCase();
      const statusHttp = resBusca.ok ? 200 : 400;

      return new Response(JSON.stringify(resBusca, null, 2), {
        status: statusHttp,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': statusHttp === 200 && request.method === 'GET' ? 'public, max-age=3600, s-maxage=3600, stale-while-revalidate=3600' : 'no-store',
          ...CORS_HEADERS
        }
      });
    }

    // 10. Validação Rápida (/api/ncm/validar ou /api/validar-nfe)
    if (path === '/api/ncm/validar' || path === '/api/validar') {
      const ncm = url.searchParams.get('ncm') || url.searchParams.get('codigo') || url.searchParams.get('q') || '';
      const ncmDigitos = ncm.replace(/\D/g, '');
      if (ncm.length > MAX_CODIGO || ncmDigitos.length > 8) {
        return new Response(JSON.stringify({ ok: false, valido: false, code: 'INVALID_NCM', error: 'Código NCM acima do tamanho suportado.' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...CORS_HEADERS }
        });
      }
      const resVal = NcmFiscalPro.validar(ncmDigitos);
      return new Response(JSON.stringify({
        ok: true,
        ncmInformado: ncmDigitos,
        ...resVal,
        timestamp: new Date().toISOString()
      }, null, 2), {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': request.method === 'GET' ? 'public, max-age=86400, s-maxage=86400, stale-while-revalidate=86400' : 'no-store',
          ...CORS_HEADERS
        }
      });
    }

    // 11. Validação em Lote (/api/ncm/validar-lote ou /api/lote)
    if (path === '/api/ncm/validar-lote' || path === '/api/validar-lote' || path === '/api/lote') {
      if (request.method !== 'POST') {
        return new Response(JSON.stringify({ ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Envie uma requisição POST com corpo JSON contendo {"ncms": [...]}' }), {
          status: 405,
          headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Allow': 'POST, OPTIONS', ...CORS_HEADERS }
        });
      }
      try {
        const body = await lerJsonLimitado(request);
        const listaBruta = Array.isArray(body.ncms) ? body.ncms : (Array.isArray(body) ? body : []);
        const lista = listaBruta.map((item) =>
          (typeof item === 'string' || typeof item === 'number')
            ? String(item).replace(/\D/g, '').slice(0, 16) : '');
        const maxItems = isCommercial ? 200 : 50;
        if (lista.length > maxItems) {
          return new Response(JSON.stringify({
            ok: false,
            code: 'LOTE_EXCEDE_LIMITE',
            error: `O lote aceita até ${maxItems} códigos NCM por requisição neste plano.`,
            maxItems
          }), {
            status: 413,
            headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...CORS_HEADERS }
          });
        }
        const resLote = NcmFiscalPro.validarLote(lista);
        return new Response(JSON.stringify(resLote, null, 2), {
          status: 200,
          headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...CORS_HEADERS }
        });
      } catch (err) {
        return new Response(JSON.stringify({ ok: false, code: err.status === 413 ? 'PAYLOAD_TOO_LARGE' : 'INVALID_JSON', error: err.status === 413 ? err.message : 'JSON inválido: ' + err.message }), {
          status: err.status === 413 ? 413 : 400,
          headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...CORS_HEADERS }
        });
      }
    }

    // 12. Consulta Direta de Código NCM (/api/ncm/:codigo ou /api/ncm?codigo=...)
    if (path.startsWith('/api/ncm/') || path === '/api/ncm') {
      let codigo = '';
      if (path.startsWith('/api/ncm/')) {
        codigo = decodeURIComponent(path.replace('/api/ncm/', '')).trim();
      } else {
        codigo = url.searchParams.get('codigo') || url.searchParams.get('ncm') || url.searchParams.get('q') || '';
      }

      if (!codigo && request.method === 'POST') {
        try {
          const body = await lerJsonLimitado(request);
          const bruto = body.codigo || body.ncm || '';
          codigo = (typeof bruto === 'string' || typeof bruto === 'number') ? String(bruto) : '';
        } catch (err) {
          if (err.status === 413) {
            return new Response(JSON.stringify({ ok: false, valido: false, code: 'PAYLOAD_TOO_LARGE', error: err.message }), {
              status: 413,
              headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...CORS_HEADERS }
            });
          }
        }
      }

      if (!codigo) {
        return new Response(JSON.stringify({
          ok: false,
          valido: false,
          code: 'MISSING_NCM',
          error: 'Informe o código NCM. Exemplo: /api/ncm/8517.13.00 ou /api/ncm?codigo=85171300'
        }, null, 2), {
          status: 400,
          headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...CORS_HEADERS }
        });
      }

      if (codigo.length > MAX_CODIGO || codigo.replace(/\D/g, '').length > 8) {
        return new Response(JSON.stringify({ ok: false, valido: false, code: 'INVALID_NCM', error: 'Código NCM acima do tamanho suportado.' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...CORS_HEADERS }
        });
      }
      const resConsulta = NcmFiscalPro.consultar(codigo.replace(/\D/g, ''));
      if (resConsulta && 'ncmInformado' in resConsulta) resConsulta.ncmInformado = codigo.replace(/\D/g, '');
      const aud = NcmFiscalPro.gerarHashAuditoria(resConsulta.codigoLimpo || codigo, clientIp);
      resConsulta.auditoria = aud;

      const statusHttp = resConsulta.valido ? 200 : (resConsulta.ok === false ? 400 : 404);
      if (!resConsulta.valido) {
        resConsulta.code = statusHttp === 404 ? 'NCM_NOT_FOUND' : 'INVALID_NCM';
        if (!resConsulta.error) resConsulta.error = resConsulta.motivo || 'Código NCM não localizado.';
      }

      return new Response(JSON.stringify(resConsulta, null, 2), {
        status: statusHttp,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          // 404 também cacheia (60s): enumerar código inválido não vira
          // computação nova a cada tentativa.
          'Cache-Control': resConsulta.valido && request.method === 'GET'
            ? 'public, max-age=86400, s-maxage=86400, stale-while-revalidate=86400'
            : (resConsulta.valido ? 'no-store'
            : (request.method === 'GET' ? 'public, max-age=60, s-maxage=60, stale-while-revalidate=60' : 'no-store')),
          'X-Audit-Hash': aud.hash,
          ...CORS_HEADERS
        }
      });
    }

    // 13. Rota Não Encontrada (404)
    return new Response(JSON.stringify({
      ok: false,
      code: 'NOT_FOUND',
      error: 'Endpoint não encontrado.',
      rotasDisponiveis: [
        'GET /api/ncm/:codigo',
        'GET /api/ncm/busca?q=smartphone',
        'GET /api/ncm/capitulos',
        'GET /api/ncm/secoes',
        'GET /api/ncm/tributos?ncm=8517.13.00&valor=1500',
        'GET /api/ncm/validar?ncm=8517.13.00',
        'POST /api/ncm/validar-lote',
        'GET /health'
      ]
    }, null, 2), {
      status: 404,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...CORS_HEADERS }
    });
}

export default {
  async fetch(request, env, ctx) {
    const meta = {};
    const res = await handleRequest(request, env, ctx, meta);

    // Headers de limite em toda resposta (antes só no 429).
    if (meta.limite) {
      res.headers.set('X-RateLimit-Limit', String(meta.limite));
      if (meta.restante !== undefined) res.headers.set('X-RateLimit-Remaining', String(meta.restante));
      if (meta.resetAt) res.headers.set('X-RateLimit-Reset', String(Math.ceil(meta.resetAt / 1000)));
      res.headers.set('X-RateLimit-Scope', meta.scope || 'isolate-fallback');
    }
    res.headers.set('X-Content-Type-Options', 'nosniff');
    res.headers.set('Referrer-Policy', 'no-referrer');
    if (res.status === 405 && !res.headers.has('Allow')) res.headers.set('Allow', 'GET, POST, OPTIONS');
    if (meta.cacheHit) res.headers.set('X-Edge-Cache', 'HIT');
    else if (meta.cacheKey) res.headers.set('X-Edge-Cache', 'MISS');

    // Grava no cache de borda o que é público e cacheável (GET 200, e o 404
    // curto da consulta). O corpo gravado vai SEM timestamp/auditoria, que
    // são regerados a cada HIT — nada derivado do IP de um visitante é
    // servido para outro.
    const cacheavel = meta.cacheKey && !meta.cacheHit &&
      (res.status === 200 || res.status === 404) &&
      (res.headers.get('Cache-Control') || '').includes('public');
    if (cacheavel && typeof caches !== 'undefined' && caches.default) {
      const gravar = (async () => {
        try {
          const tipo = res.headers.get('Content-Type') || '';
          let corpo = await res.clone().text();
          if (tipo.includes('application/json')) {
            const dados = JSON.parse(corpo);
            if (dados && typeof dados === 'object') {
              delete dados.timestamp;
              delete dados.auditoria;
              delete dados.ncmInformado;
              delete dados.termo;
              delete dados.tempoMs;
              corpo = JSON.stringify(dados, null, 2);
            }
          }
          const headers = new Headers(res.headers);
          headers.delete('X-Audit-Hash');
          headers.delete('X-RateLimit-Limit');
          headers.delete('X-RateLimit-Remaining');
          headers.delete('X-RateLimit-Reset');
          headers.delete('X-RateLimit-Scope');
          headers.delete('X-Edge-Cache');
          await caches.default.put(meta.cacheKey, new Response(corpo, { status: res.status, headers }));
        } catch (_) {}
      })();
      if (ctx && ctx.waitUntil) ctx.waitUntil(gravar);
      else await gravar;
    }
    return res;
  }
};

function getHtmlDemo() {
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>NCM Fiscal Pro — Edge API &amp; SDK Oficial</title>
  <style>
    :root {
      --bg: #080c16;
      --card: #0f172a;
      --card-hover: #1e293b;
      --accent: #10b981;
      --accent-glow: rgba(16, 185, 129, 0.2);
      --border: rgba(255, 255, 255, 0.08);
      --text: #f8fafc;
      --muted: #94a3b8;
      --code-bg: #030712;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      background: var(--bg);
      color: var(--text);
      font-family: 'Plus Jakarta Sans', sans-serif;
      line-height: 1.6;
      padding: 0 16px;
    }
    .container { max-width: 1100px; margin: 0 auto; padding: 50px 0 80px; }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 6px 14px;
      background: rgba(16, 185, 129, 0.12);
      border: 1px solid rgba(16, 185, 129, 0.3);
      color: var(--accent);
      border-radius: 99px;
      font-size: 13px;
      font-weight: 700;
      margin-bottom: 20px;
    }
    h1 {
      font-size: 40px;
      font-weight: 800;
      letter-spacing: -1px;
      margin-bottom: 14px;
      background: linear-gradient(135deg, #ffffff 40%, #94a3b8 100%);
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
    }
    p.lead { font-size: 18px; color: var(--muted); max-width: 760px; margin-bottom: 36px; }
    .stats-row {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
      gap: 16px;
      margin-bottom: 40px;
    }
    .stat-card {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 20px;
    }
    .stat-val { font-size: 28px; font-weight: 800; color: var(--accent); }
    .stat-lbl { font-size: 13px; color: var(--muted); font-weight: 600; }
    .tester {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 20px;
      padding: 32px;
      box-shadow: 0 20px 40px rgba(0,0,0,0.4);
      margin-bottom: 40px;
    }
    .input-row { display: flex; gap: 12px; margin-bottom: 20px; flex-wrap: wrap; }
    input[type="text"] {
      flex: 1;
      min-width: 280px;
      padding: 14px 18px;
      border-radius: 12px;
      border: 1px solid var(--border);
      background: var(--code-bg);
      color: #fff;
      font-size: 16px;
      font-family: inherit;
    }
    input[type="text"]:focus {
      outline: none;
      border-color: var(--accent);
      box-shadow: 0 0 0 3px var(--accent-glow);
    }
    button {
      padding: 14px 26px;
      border-radius: 12px;
      border: none;
      background: var(--accent);
      color: #000;
      font-weight: 700;
      font-size: 15px;
      cursor: pointer;
      transition: all 0.2s;
    }
    button:hover { transform: translateY(-2px); box-shadow: 0 8px 20px var(--accent-glow); }
    .pills { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 24px; }
    .pill {
      font-size: 12px;
      padding: 6px 12px;
      background: rgba(255,255,255,0.05);
      border: 1px solid var(--border);
      border-radius: 99px;
      cursor: pointer;
      color: var(--muted);
      transition: 0.15s;
    }
    .pill:hover { color: #fff; border-color: var(--accent); }
    pre {
      background: var(--code-bg);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 18px;
      color: #38bdf8;
      font-family: 'JetBrains Mono', monospace;
      font-size: 13px;
      overflow-x: auto;
      max-height: 440px;
    }
    .endpoints-table {
      width: 100%;
      border-collapse: collapse;
      margin-top: 20px;
      font-size: 14px;
    }
    .endpoints-table th, .endpoints-table td {
      padding: 12px 14px;
      text-align: left;
      border-bottom: 1px solid var(--border);
    }
    .endpoints-table th { color: var(--muted); font-size: 12px; text-transform: uppercase; }
    .method-get { color: #10b981; font-weight: 700; }
    .method-post { color: #38bdf8; font-weight: 700; }
    .footer { text-align: center; color: var(--muted); font-size: 13px; margin-top: 60px; }
  </style>
</head>
<body>
  <div class="container">
    <div class="badge">⚡ Cloudflare Edge Anycast &bull; Sub-2ms</div>
    <h1>NCM Fiscal Pro API &amp; SDK</h1>
    <p class="lead">Microsserviço de alta velocidade para consulta, árvore hierárquica, alíquotas estimadas (IBPT / Lei 12.741), sugestão de CEST e validação de 15.157 códigos NCM (Camex / Receita Federal). Proteção ativa contra a Rejeição 778 da SEFAZ.</p>

    <div class="stats-row">
      <div class="stat-card">
        <div class="stat-val">15.157</div>
        <div class="stat-lbl">NCMs Oficiais</div>
      </div>
      <div class="stat-card">
        <div class="stat-val">21</div>
        <div class="stat-lbl">Seções Camex</div>
      </div>
      <div class="stat-card">
        <div class="stat-val">96</div>
        <div class="stat-lbl">Capítulos Mercosul</div>
      </div>
      <div class="stat-card">
        <div class="stat-val">&lt; 2ms</div>
        <div class="stat-lbl">Latência na Borda</div>
      </div>
    </div>

    <div class="tester">
      <h3 style="margin-bottom:16px;">🔍 Teste em Tempo Real</h3>
      <div class="input-row">
        <input type="text" id="ncmInput" placeholder="Digite um código NCM (ex: 8517.13.00) ou termo (ex: smartphone, cerveja)" value="8517.13.00">
        <button onclick="executarTeste()">Consultar / Buscar</button>
      </div>
      <div class="pills">
        <span class="pill" onclick="testarExemplo('8517.13.00')">📱 8517.13.00 (Smartphones + CEST 21.053.00)</span>
        <span class="pill" onclick="testarExemplo('8471.30.12')">💻 8471.30.12 (Notebooks + CEST 21.001.00)</span>
        <span class="pill" onclick="testarExemplo('2203.00.00')">🍺 2203.00.00 (Cervejas + CEST 03.001.00)</span>
        <span class="pill" onclick="testarExemplo('3004.90.99')">💊 3004.90.99 (Medicamentos)</span>
        <span class="pill" onclick="testarExemplo('8517')">⚠️ 8517 (Posição 4 dígitos - Alerta SEFAZ)</span>
        <span class="pill" onclick="testarBusca('notebook')">🔍 Buscar "notebook"</span>
      </div>
      <pre id="outputJson">// Resposta da API aparecerá aqui...</pre>
    </div>

    <div class="tester">
      <h3 style="margin-bottom:16px;">📚 Endpoints da API (Cloudflare Anycast)</h3>
      <table class="endpoints-table">
        <thead>
          <tr>
            <th>Método</th>
            <th>Endpoint</th>
            <th>Descrição</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td><span class="method-get">GET</span></td>
            <td><code>/api/ncm/:codigo</code></td>
            <td>Detalhes completos, Seção Camex, alíquotas IBPT, CEST sugerido e aptidão NF-e.</td>
          </tr>
          <tr>
            <td><span class="method-get">GET</span></td>
            <td><code>/api/ncm/busca?q=smartphone</code></td>
            <td>Busca textual e por prefixo com ranqueamento inteligente.</td>
          </tr>
          <tr>
            <td><span class="method-get">GET</span></td>
            <td><code>/api/ncm/tributos?ncm=...&valor=100</code></td>
            <td>Cálculo aproximado de tributos para cupom fiscal / NFC-e (Lei 12.741).</td>
          </tr>
          <tr>
            <td><span class="method-get">GET</span></td>
            <td><code>/api/ncm/secoes</code></td>
            <td>Lista as 21 Seções Oficiais da Tabela Camex (I a XXI).</td>
          </tr>
          <tr>
            <td><span class="method-get">GET</span></td>
            <td><code>/api/ncm/capitulos</code></td>
            <td>Lista todos os 96 capítulos do Mercosul (01 a 99).</td>
          </tr>
          <tr>
            <td><span class="method-get">GET</span></td>
            <td><code>/api/ncm/validar?ncm=...</code></td>
            <td>Validação rápida para formulários de cadastro de produto.</td>
          </tr>
          <tr>
            <td><span class="method-post">POST</span></td>
            <td><code>/api/ncm/validar-lote</code></td>
            <td>Auditoria de catálogo em massa (envia array de até 200 NCMs).</td>
          </tr>
          <tr>
            <td><span class="method-get">GET</span></td>
            <td><code>/health</code></td>
            <td>Telemetria e status operacional do cluster Cloudflare Edge.</td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="footer">
      NCM Fiscal Pro &bull; Desenvolvido por <a href="https://github.com/clepta2" style="color:var(--accent);text-decoration:none;" target="_blank">clepta2</a> &bull; Licença MIT
    </div>
  </div>

  <script>
    async function executarTeste() {
      const val = document.getElementById('ncmInput').value.trim();
      const out = document.getElementById('outputJson');
      if (!val) return;
      out.innerText = 'Consultando Cloudflare Edge...';
      try {
        const apenasNum = val.replace(/\\D/g, '');
        let url = '';
        if (apenasNum.length >= 2 && !val.includes(' ') && val.length <= 11) {
          url = '/api/ncm/' + encodeURIComponent(val);
        } else {
          url = '/api/ncm/busca?q=' + encodeURIComponent(val) + '&limit=5';
        }
        const res = await fetch(url);
        const data = await res.json();
        out.innerText = JSON.stringify(data, null, 2);
      } catch (err) {
        out.innerText = 'Erro ao consultar: ' + err.message;
      }
    }

    function testarExemplo(codigo) {
      document.getElementById('ncmInput').value = codigo;
      executarTeste();
    }

    function testarBusca(termo) {
      document.getElementById('ncmInput').value = termo;
      executarTeste();
    }

    executarTeste();
  </script>
</body>
</html>`;
}
