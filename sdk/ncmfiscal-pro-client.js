// Cliente HTTP (SDK remoto) do NCM Fiscal Pro — só Cloudflare.
// Sem chave obrigatória: a consulta pública funciona sem credencial.
// Se o chamador tiver uma chave própria, ela vai apenas no header
// `x-api-key` (nunca na query string); este cliente não promete
// elevação de limite nem qualquer plano.

export const DEFAULT_BASE_URL =
  'https://ncmfiscal-pro-api.diffstore264.workers.dev';

export class NcmFiscalProError extends Error {
  constructor(message, { status = null, body = null } = {}) {
    super(message);
    this.name = 'NcmFiscalProError';
    this.status = status;
    this.body = body;
  }
}

function requireText(value, name) {
  const text = String(value ?? '').trim();
  if (!text) throw new TypeError(`${name} é obrigatório`);
  return text;
}

export function createNcmFiscalProClient(options = {}) {
  const baseUrl = String(options.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const apiKey = options.apiKey ? String(options.apiKey) : null;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 10000;
  if (typeof fetchImpl !== 'function') {
    throw new TypeError('fetch não disponível; informe options.fetchImpl');
  }

  async function request(path, { method = 'GET', query, body } = {}) {
    const url = new URL(baseUrl + path);
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value !== undefined && value !== null && value !== '') {
          url.searchParams.set(key, String(value));
        }
      }
    }
    const headers = { Accept: 'application/json' };
    if (apiKey) headers['x-api-key'] = apiKey;
    const init = { method, headers };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    let timer;
    if (timeoutMs > 0 && typeof AbortController !== 'undefined') {
      const controller = new AbortController();
      init.signal = controller.signal;
      timer = setTimeout(() => controller.abort(), timeoutMs);
    }
    let response;
    try {
      response = await fetchImpl(url.toString(), init);
    } catch (err) {
      throw new NcmFiscalProError(`Falha de rede ao chamar ${path}: ${err.message}`);
    } finally {
      if (timer) clearTimeout(timer);
    }
    const text = await response.text();
    let data = null;
    if (text) {
      try { data = JSON.parse(text); } catch { data = text; }
    }
    if (!response.ok) {
      const detail = (data && (data.error || data.erro)) || response.statusText;
      throw new NcmFiscalProError(`HTTP ${response.status} em ${path}: ${detail}`, {
        status: response.status,
        body: data,
      });
    }
    return data;
  }

  return {
    baseUrl,
    health: () => request('/health'),
    consultar: (codigo) =>
      request(`/api/ncm/${encodeURIComponent(requireText(codigo, 'codigo'))}`),
    buscar: (q, { limit, page } = {}) =>
      request('/api/ncm/busca', { query: { q: requireText(q, 'q'), limit, page } }),
    tributos: (ncm, valor) =>
      request('/api/ncm/tributos', {
        query: { ncm: requireText(ncm, 'ncm'), valor },
      }),
    secoes: () => request('/api/ncm/secoes'),
    capitulos: () => request('/api/ncm/capitulos'),
    validar: (ncm) =>
      request('/api/ncm/validar', { query: { ncm: requireText(ncm, 'ncm') } }),
    validarLote: (ncms) => {
      if (!Array.isArray(ncms) || ncms.length === 0) {
        throw new TypeError('ncms deve ser um array não vazio');
      }
      return request('/api/ncm/validar-lote', {
        method: 'POST',
        body: { ncms },
      });
    },
  };
}

export default createNcmFiscalProClient;
