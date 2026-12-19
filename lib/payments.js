'use strict';

const crypto = require('crypto');

function getPaymentProvider(cfg) {
  return cfg.pagamento_provedor || 'pix_manual';
}

function isAutomaticPaymentProvider(cfg) {
  return ['stripe', 'mercadopago'].includes(getPaymentProvider(cfg));
}

function mercadoPagoCredentials(cfg = {}) {
  const ambiente = cfg.mercadopago_ambiente === 'producao' ? 'producao' : 'teste';
  return {
    token: cfg[`mercadopago_access_token_${ambiente}`] || cfg.mercadopago_access_token || process.env.MERCADOPAGO_ACCESS_TOKEN || '',
    webhookSecret: cfg[`mercadopago_webhook_secret_${ambiente}`] || cfg.mercadopago_webhook_secret || process.env.MERCADOPAGO_WEBHOOK_SECRET || '',
    ambiente,
  };
}

function parseValorBRL(valor) {
  let s = String(valor || '').trim().replace(/\s+/g, '');
  const hasComma = s.includes(',');
  const hasDot = s.includes('.');
  if (hasComma) {
    s = s.replace(/\./g, '').replace(',', '.');
  } else if (hasDot) {
    const parts = s.split('.');
    if (parts.length > 2) {
      s = s.replace(/\./g, '');
    } else if (parts[1] && parts[1].length === 3 && parts[0].length <= 3) {
      s = s.replace(/\./g, '');
    }
  }
  s = s.replace(/[^\d.]/g, '');
  const num = Number(s);
  return Number.isFinite(num) ? num : 0;
}


function formatValorBRL(valor) {
  return parseValorBRL(valor).toFixed(2).replace('.', ',');
}

function valorEmCentavos(valor) {
  return Math.round(parseValorBRL(valor) * 100);
}

function buildBaseUrl(req) {
  const envBaseUrl = process.env.PUBLIC_BASE_URL || process.env.APP_BASE_URL || '';
  if (process.env.NODE_ENV === 'production' && !isPublicHttpsUrl(envBaseUrl)) {
    throw new CheckoutRecusado('Configure uma URL pública HTTPS para checkout em produção.');
  }
  if (envBaseUrl) return envBaseUrl.replace(/\/+$/, '');

  const proto = req.protocol === 'https' ? 'https' : 'http';
  const host = req.get('host') || '';
  const safeHost = /^[a-zA-Z0-9._-]+(:\d+)?$/.test(host) ? host : 'localhost';
  return `${proto}://${safeHost}`;
}

function isPublicHttpsUrl(url) {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    const isLocal =
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host.endsWith('.local');

    return parsed.protocol === 'https:' && !isLocal;
  } catch (_) {
    return false;
  }
}

function flattenForm(params, prefix = '', out = new URLSearchParams()) {
  Object.entries(params).forEach(([key, value]) => {
    if (value === undefined || value === null) return;
    const fullKey = prefix ? `${prefix}[${key}]` : key;

    if (Array.isArray(value)) {
      value.forEach((item, index) => {
        if (typeof item === 'object' && item !== null) flattenForm(item, `${fullKey}[${index}]`, out);
        else out.append(`${fullKey}[${index}]`, String(item));
      });
      return;
    }

    if (typeof value === 'object') {
      flattenForm(value, fullKey, out);
      return;
    }

    out.append(fullKey, String(value));
  });

  return out;
}

class CheckoutRecusado extends Error {}

async function requestJson(url, options, criandoCheckout = false, provider = '', checkoutOrders = false) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(15000) });
  const text = await response.text();
  let data = {};

  try { data = text ? JSON.parse(text) : {}; } catch (_) { data = { raw: text }; }

  if (!response.ok) {
    const msg = provider === 'mercadopago' ? `HTTP ${response.status}`
      : data?.error?.message || data?.message || data?.raw || `HTTP ${response.status}`;
    // Somente uma recusa explícita de validação/autorização, não timeouts, 429, 5xx ou conflitos.
    const erro = data.error;
    const codigo = provider === 'mercadopago'
      ? [erro?.code, data.code, data.cause?.[0]?.code, data.errors?.[0]?.code, erro?.type, erro]
        .find(valor => ['string', 'number'].includes(typeof valor) && /^(?:[a-z][a-z0-9_]{1,47}|[0-9]{1,8})$/.test(String(valor)))
      : typeof erro === 'string' ? erro : erro?.type || data?.cause?.[0]?.code;
    const providerCode = codigo == null ? undefined : String(codigo);
    const validacaoOrder = checkoutOrders && response.status === 400 &&
      ['required_properties', 'unsupported_properties', 'property_value', 'property_type',
        'order_items_total_amount_mismatch', 'invalid_total_amount', 'json_syntax_error'].includes(providerCode);
    const rejeitado = validacaoOrder || [400, 401, 403, 404, 422].includes(response.status) &&
      (['invalid_request_error', 'authentication_error', 'permission_error'].includes(erro?.type) ||
       (['bad_request', 'invalid_request', 'unauthorized', 'forbidden'].includes(erro) && typeof data.message === 'string'));
    if (criandoCheckout && rejeitado) {
      throw Object.assign(new CheckoutRecusado(msg), {
        provider: provider || undefined,
        httpStatus: response.status,
        providerCode,
      });
    }
    const falha = new Error(msg);
    falha.provider = provider || undefined;
    falha.httpStatus = response.status;
    falha.providerCode = providerCode;
    throw falha;
  }

  return data;
}

async function createStripeCheckout({ agendamento, cfg, baseUrl, statusToken }) {
  if (!cfg.stripe_secret_key) throw new CheckoutRecusado('Stripe não configurado no painel.');

  const cents = valorEmCentavos(agendamento.valor);
  if (!cents) throw new CheckoutRecusado('Valor inválido para checkout.');
  const form = flattenForm({
    mode: 'payment',
    success_url: `${baseUrl}/pagamento/retorno?gateway=stripe&status=success&agendamento=${encodeURIComponent(statusToken)}&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${baseUrl}/pagamento/retorno?gateway=stripe&status=cancelled&agendamento=${encodeURIComponent(statusToken)}`,
    customer_email: agendamento.email,
    client_reference_id: String(agendamento.id),
    metadata: {
      agendamento_id: String(agendamento.id),
      reserva_ref: agendamento.payment_reference,
      tipo_atendimento: agendamento.tipo_atendimento,
    },
    payment_intent_data: {
      metadata: {
        agendamento_id: String(agendamento.id),
      }
    },
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: 'brl',
          unit_amount: cents,
          product_data: {
            name: agendamento.tipo_atendimento_nome || `Consulta ${agendamento.tipo_atendimento}`,
            description: `${agendamento.data_consulta} às ${agendamento.horario}`,
          }
        }
      }
    ]
  });

  const data = await requestJson('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.stripe_secret_key}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      'Idempotency-Key': agendamento.payment_reference,
    },
    body: form.toString(),
  }, true);

  return {
    provider: 'stripe',
    checkoutUrl: data.url,
    externalId: data.id,
    paymentStatus: data.payment_status || 'pending',
    raw: data,
  };
}

function verifyStripeWebhook(rawBody, signatureHeader, endpointSecret) {
  if (!signatureHeader || !endpointSecret) throw new Error('Assinatura Stripe ausente.');

  const parts = signatureHeader.split(',').map(item => item.trim());
  const times = parts.filter(item => /^t=\d{10}$/.test(item));
  const signatures = parts.filter(item => /^v1=[a-f0-9]{64}$/i.test(item));
  if (times.length !== 1 || !signatures.length) throw new Error('Cabeçalho Stripe-Signature inválido.');
  const timestamp = times[0].slice(2);

  const age = Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp));
  if (!Number.isFinite(age) || age > 300) throw new Error('Webhook Stripe expirado.');

  const payload = `${timestamp}.${rawBody}`;
  const expected = crypto.createHmac('sha256', endpointSecret).update(payload).digest();
  if (!signatures.some(signature => crypto.timingSafeEqual(expected, Buffer.from(signature.slice(3), 'hex')))) {
    throw new Error('Assinatura Stripe inválida.');
  }

  return JSON.parse(rawBody);
}

function verifyMercadoPagoWebhook(id, requestId, assinatura, secret) {
  if (typeof id !== 'string' || !/^[a-z0-9_-]{1,80}$/i.test(id) ||
      !requestId || !/^[a-z0-9_-]{1,128}$/i.test(requestId) || !assinatura || !secret) return null;
  const campos = assinatura.split(',').map(item => item.trim());
  const timestamps = campos.filter(item => /^ts=\d{10}(?:\d{3})?$/.test(item));
  const hashes = campos.filter(item => /^v1=[a-f0-9]{64}$/i.test(item));
  if (timestamps.length !== 1 || hashes.length !== 1) return null;
  const ts = timestamps[0].slice(3);
  const instante = Number(ts) * (ts.length === 10 ? 1000 : 1);
  if (Math.abs(Date.now() - instante) > 5 * 60 * 1000) return null;
  const paymentId = id.toLowerCase();
  const esperado = crypto.createHmac('sha256', secret)
    .update(`id:${paymentId};request-id:${requestId};ts:${ts};`).digest();
  return crypto.timingSafeEqual(esperado, Buffer.from(hashes[0].slice(3), 'hex')) ? id : null;
}

function buildMercadoPagoPaymentMethods(cfg, metodo) {
  // Cartão usa o checkout hospedado original, sem a lista de exclusões Pix.
  if (metodo === 'cartao') return undefined;
  if (cfg.mercadopago_checkout_tipo !== 'pix') return undefined;

  return {
    excluded_payment_types: [
      { id: 'credit_card' },
      { id: 'debit_card' },
      { id: 'prepaid_card' },
      { id: 'ticket' },
      { id: 'atm' },
    ]
  };
}

function diagnosticarConfiguracaoMercadoPago({ cfg, baseUrl }) {
  const problemas = [];
  const credenciais = mercadoPagoCredentials(cfg);
  if (!credenciais.token) problemas.push('access_token_ausente');
  if (!credenciais.webhookSecret) problemas.push('webhook_secret_ausente');
  if (!isPublicHttpsUrl(baseUrl)) problemas.push('base_url_https_publica_ausente');
  return { ok: problemas.length === 0, problemas };
}

function diagnosticarMercadoPago({ agendamento, cfg, baseUrl, statusToken }) {
  const configuracao = diagnosticarConfiguracaoMercadoPago({ cfg, baseUrl });
  const problemas = [...configuracao.problemas];
  if (!parseValorBRL(agendamento?.valor)) problemas.push('valor_brl_invalido');
  if (!agendamento?.id || !agendamento?.payment_reference) problemas.push('referencia_local_ausente');
  if (!statusToken) problemas.push('token_de_retorno_ausente');
  return {
    ok: problemas.length === 0,
    problemas,
    ambiente: process.env.NODE_ENV === 'production' ? 'production' : 'test_or_development',
    urlPublicaConfigurada: Boolean(process.env.PUBLIC_BASE_URL || process.env.APP_BASE_URL),
  };
}

async function createMercadoPagoPreference({ agendamento, cfg, baseUrl, statusToken, metodo }) {
  const diagnostico = diagnosticarMercadoPago({ agendamento, cfg, baseUrl, statusToken });
  if (!diagnostico.ok) {
    throw Object.assign(new CheckoutRecusado('Mercado Pago nÃ£o estÃ¡ pronto para criar o checkout.'), { diagnostic: diagnostico });
  }
  const valorVerificado = parseValorBRL(agendamento.valor);
  const credenciais = mercadoPagoCredentials(cfg);
  if (!credenciais.token) throw new CheckoutRecusado('Mercado Pago não configurado no painel.');
  if (!credenciais.webhookSecret) throw new CheckoutRecusado('Webhook Mercado Pago não configurado.');
  if (!isPublicHttpsUrl(baseUrl)) {
    throw new CheckoutRecusado('Mercado Pago exige uma URL pública com HTTPS.');
  }
  if (!valorVerificado) throw new CheckoutRecusado('Valor inválido para checkout.');

  const body = {
    items: [
      {
        title: agendamento.tipo_atendimento_nome || `Consulta ${agendamento.tipo_atendimento}`,
        quantity: 1,
        currency_id: 'BRL',
        unit_price: valorVerificado,
      }
    ],
    payer: {
      name: agendamento.nome,
      email: agendamento.email,
    },
    external_reference: `${agendamento.id}:${agendamento.payment_reference}`,
    notification_url: `${baseUrl}/webhooks/mercadopago`,
    back_urls: {
      success: `${baseUrl}/pagamento/retorno?gateway=mercadopago&status=success&agendamento=${encodeURIComponent(statusToken)}`,
      failure: `${baseUrl}/pagamento/retorno?gateway=mercadopago&status=cancelled&agendamento=${encodeURIComponent(statusToken)}`,
      pending: `${baseUrl}/pagamento/retorno?gateway=mercadopago&status=pending&agendamento=${encodeURIComponent(statusToken)}`,
    },
    auto_return: 'approved',
  };

  const paymentMethods = buildMercadoPagoPaymentMethods(cfg, metodo);
  if (paymentMethods) body.payment_methods = paymentMethods;
  if (cfg.mercadopago_binary_mode === '1') body.binary_mode = true;

  const data = await requestJson('https://api.mercadopago.com/checkout/preferences', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${credenciais.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  }, true, 'mercadopago');

  return {
    provider: 'mercadopago',
    checkoutUrl: data.init_point || data.sandbox_init_point,
    externalId: data.id,
    paymentStatus: 'pending',
    raw: data,
  };
}

function mercadoPagoExternalReference(agendamento) {
  return `agendamento_${String(agendamento.id)}_${String(agendamento.payment_reference || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40)}`.slice(0, 64);
}

function pixMercadoPagoDisponivel(cfg, baseUrl) {
  const { ambiente } = mercadoPagoCredentials(cfg);
  return getPaymentProvider(cfg) === 'mercadopago' && cfg.mercadopago_ativo !== '0' &&
    cfg.mercadopago_api === 'orders' && cfg['mercadopago_pix_' + ambiente] === '1' &&
    Boolean(cfg['mercadopago_access_token_' + ambiente] && cfg['mercadopago_webhook_secret_' + ambiente]) &&
    isPublicHttpsUrl(baseUrl);
}

function metodosDisponiveis(cfg, baseUrl) {
  switch (getPaymentProvider(cfg)) {
    case 'pix_manual': return cfg.pix_chave ? ['pix_manual'] : [];
    case 'stripe': return cfg.stripe_secret_key && cfg.stripe_webhook_secret ? ['stripe'] : [];
    case 'mercadopago':
      if (cfg.mercadopago_ativo === '0' || !diagnosticarConfiguracaoMercadoPago({ cfg, baseUrl }).ok) return [];
      return pixMercadoPagoDisponivel(cfg, baseUrl) ? ['pix', 'cartao'] : ['cartao'];
    default: return [];
  }
}

function transacaoPix(order) {
  const pagamentos = order.transactions?.payments;
  const pagamento = Array.isArray(pagamentos) && pagamentos.length === 1 ? pagamentos[0] : null;
  return pagamento?.payment_method?.id === 'pix' &&
    pagamento.payment_method.type === 'bank_transfer' ? pagamento : null;
}

function moedaOrder(order) {
  const moedas = [order.currency, order.currency_id].filter(moeda => moeda != null);
  if (moedas.length) return moedas.every(moeda => String(moeda).toLowerCase() === 'brl') ? 'brl' : '';
  // O contrato Pix da Orders API identifica o país, sem retornar currency.
  return transacaoPix(order) && order.country_code === 'BRA' ? 'brl' : '';
}

function centavosOrder(valor) {
  if (!['number', 'string'].includes(typeof valor) || !/^\d+(?:\.\d{1,2})?$/.test(String(valor))) return null;
  const [inteiro, decimal = ''] = String(valor).split('.');
  const total = Number(inteiro + decimal.padEnd(2, '0'));
  return Number.isSafeInteger(total) ? total : null;
}

function eventoMercadoPagoOrder(order, corresponde, pix = false) {
  const status = String(order.status || '').toLowerCase();
  const pago = status === 'processed' && String(order.status_detail || '').toLowerCase() === 'accredited';
  const transacao = pix ? transacaoPix(order) : null;
  const encerrado = ['expired', 'canceled'].includes(status) || (pix && ['cancelled', 'failed', 'rejected'].includes(status));
  const pagoCentavos = centavosOrder(order.total_paid_amount ?? transacao?.paid_amount);
  const total = centavosOrder(order.total_amount);
  const valor = pix ? (!transacao || (pago && pagoCentavos !== total) ? null : total)
    : centavosOrder(order.total_paid_amount || order.total_amount);
  const expirado = encerrado && (!pix || Boolean(valor && moedaOrder(order) === 'brl'));
  const recusado = pix ? expirado && ['failed', 'rejected'].includes(status) : status === 'failed';
  return {
    provider: 'mercadopago', externalId: order.id, payload: order, pago, expirado,
    status: pago ? 'approved' : recusado ? 'falha_checkout' : expirado ? 'expirado' : 'pending',
    centavos: valor,
    moeda: moedaOrder(order),
    corresponde,
  };
}

async function createMercadoPagoOrder({ agendamento, cfg, baseUrl, statusToken, metodo }) {
  const diagnostico = diagnosticarMercadoPago({ agendamento, cfg, baseUrl, statusToken });
  if (!diagnostico.ok) throw Object.assign(new CheckoutRecusado('Mercado Pago nÃ£o estÃ¡ pronto para criar o checkout.'), { diagnostic: diagnostico });
  const credenciais = mercadoPagoCredentials(cfg);
  const valor = parseValorBRL(agendamento.valor);
  const body = {
    type: 'online', total_amount: valor.toFixed(2), external_reference: mercadoPagoExternalReference(agendamento),
    processing_mode: 'manual', capture_mode: 'automatic_async', payer: { email: agendamento.email },
    config: { online: {
      success_url: `${baseUrl}/pagamento/retorno?gateway=mercadopago&status=success&agendamento=${encodeURIComponent(statusToken)}`,
      failure_url: `${baseUrl}/pagamento/retorno?gateway=mercadopago&status=cancelled&agendamento=${encodeURIComponent(statusToken)}`,
      pending_url: `${baseUrl}/pagamento/retorno?gateway=mercadopago&status=pending&agendamento=${encodeURIComponent(statusToken)}`,
      auto_return: 'approved',
    } },
    items: [{ title: agendamento.tipo_atendimento_nome || `Consulta ${agendamento.tipo_atendimento}`, quantity: 1, unit_price: valor.toFixed(2) }],
  };
  const paymentMethods = buildMercadoPagoPaymentMethods(cfg, metodo);
  if (paymentMethods) {
    body.config.payment_method = {
      not_allowed_types: paymentMethods.excluded_payment_types.map(({ id }) => id),
    };
  }
  const data = await requestJson('https://api.mercadopago.com/v1/orders', {
    method: 'POST', headers: {
      Authorization: `Bearer ${credenciais.token}`, 'Content-Type': 'application/json',
      'X-Idempotency-Key': agendamento.payment_reference,
    }, body: JSON.stringify(body),
  }, true, 'mercadopago', true);
  return { provider: 'mercadopago', checkoutUrl: data.checkout_url, externalId: data.id, paymentStatus: 'pending', raw: data };
}

function detalhesPix(order) {
  const transacao = transacaoPix(order);
  const metodo = transacao?.payment_method;
  const url = metodo?.ticket_url;
  let ticketUrl = null;
  if (isPublicHttpsUrl(url)) {
    const parsed = new URL(url);
    if (/(^|\.)mercadopago\.(com|com\.br)$/.test(parsed.hostname) && !parsed.username && !parsed.password) {
      ticketUrl = parsed.href;
    }
  }
  const codigo = typeof metodo?.qr_code === 'string' && metodo.qr_code.length <= 4096 ? metodo.qr_code : '';
  return {
    ticketUrl, codigo,
    expiracao: transacao?.date_of_expiration || order.date_of_expiration,
  };
}

async function createMercadoPagoPix({ agendamento, cfg, baseUrl, statusToken }) {
  if (!pixMercadoPagoDisponivel(cfg, baseUrl)) throw new CheckoutRecusado('Pix do Mercado Pago indisponível.');
  const valor = parseValorBRL(agendamento.valor);
  if (!valor || !agendamento.id || !agendamento.payment_reference || !statusToken) {
    throw new CheckoutRecusado('Dados insuficientes para iniciar a cobrança Pix.');
  }
  const body = {
    type: 'online', processing_mode: 'automatic', total_amount: valor.toFixed(2),
    external_reference: mercadoPagoExternalReference(agendamento), payer: { email: agendamento.email },
    transactions: { payments: [{
      amount: valor.toFixed(2), payment_method: { id: 'pix', type: 'bank_transfer' }, expiration_time: 'PT30M',
    }] },
  };
  const order = await requestJson('https://api.mercadopago.com/v1/orders', {
    method: 'POST', headers: {
      Authorization: 'Bearer ' + mercadoPagoCredentials(cfg).token, 'Content-Type': 'application/json',
      'X-Idempotency-Key': agendamento.payment_reference,
    }, body: JSON.stringify(body),
  }, true, 'mercadopago');
  const pix = detalhesPix(order);
  if (!pix.ticketUrl && !pix.codigo) throw new Error('Resposta Pix sem instruções para pagamento.');
  return {
    externalId: order.id, raw: order,
    checkoutUrl: baseUrl + '/pagamento/pix/' + encodeURIComponent(statusToken),
  };
}

async function testarMercadoPagoAccessToken(accessToken) {
  if (typeof accessToken !== 'string' || !accessToken.trim()) {
    return { ok: false, status: 0, codigo: 'access_token_ausente' };
  }
  try {
    const resposta = await fetch('https://api.mercadolibre.com/users/me', {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10000),
    });
    return { ok: resposta.ok, status: resposta.status, codigo: resposta.ok ? undefined : 'credencial_rejeitada' };
  } catch (_) {
    return { ok: false, status: 0, codigo: 'servico_indisponivel' };
  }
}

async function fetchMercadoPagoPayment(paymentId, cfg) {
  const credenciais = mercadoPagoCredentials(cfg);
  if (!credenciais.token) throw new Error('Token do Mercado Pago ausente.');
  if (typeof paymentId !== 'string' || !/^[A-Za-z0-9_-]+$/.test(paymentId)) {
    throw new Error('ID de pagamento inválido.');
  }
  return requestJson(`https://api.mercadopago.com/v1/payments/${encodeURIComponent(paymentId)}`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${credenciais.token}`,
    },
  });
}

async function fetchMercadoPagoOrder(orderId, cfg) {
  const credenciais = mercadoPagoCredentials(cfg);
  if (!credenciais.token) throw new Error('Token do Mercado Pago ausente.');
  if (typeof orderId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(orderId)) throw new Error('ID de order invÃ¡lido.');
  return requestJson(`https://api.mercadopago.com/v1/orders/${encodeURIComponent(orderId)}`, {
    method: 'GET', headers: { Authorization: `Bearer ${credenciais.token}` },
  });
}

module.exports = {
  CheckoutRecusado,
  buildBaseUrl,
  createMercadoPagoPreference,
  createMercadoPagoOrder,
  createMercadoPagoPix,
  detalhesPix,
  moedaOrder,
  centavosOrder,
  metodosDisponiveis,
  testarMercadoPagoAccessToken,
  diagnosticarConfiguracaoMercadoPago,
  diagnosticarMercadoPago,
  createStripeCheckout,
  fetchMercadoPagoPayment,
  fetchMercadoPagoOrder,
  mercadoPagoExternalReference,
  eventoMercadoPagoOrder,
  mercadoPagoCredentials,
  formatValorBRL,
  getPaymentProvider,
  isPublicHttpsUrl,
  isAutomaticPaymentProvider,
  parseValorBRL,
  valorEmCentavos,
  verifyStripeWebhook,
  verifyMercadoPagoWebhook,
};
