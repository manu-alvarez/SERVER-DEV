import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { LookupAddress } from 'node:dns';
import type { PreparedConnector } from './integration-policy.service';

export type PinnedResponse = { ok: true; status: number; body: string } | { ok: false; status?: number; error: string };

/** Pin the already validated address into the connection lookup. The URL's host
 * remains the TLS SNI and certificate hostname. No second DNS lookup, redirects,
 * proxy environment delegation or socket reuse. */
export function pinnedConnectorRequest(plan: PreparedConnector, address: LookupAddress, signal: AbortSignal): Promise<PinnedResponse> {
  return new Promise((resolve) => {
    const request = plan.url.protocol === 'https:' ? httpsRequest : httpRequest;
    let done = false;
    function finish(result: PinnedResponse) { if (!done) { done = true; resolve(result); } }
    const req = request(plan.url, {
      method: plan.method,
      headers: { ...plan.headers, ...(plan.body !== undefined ? { 'content-length': String(Buffer.byteLength(plan.body)) } : {}) },
      signal, agent: false, family: address.family,
      lookup: (_host, options, callback) => callback(null, options.all ? [address] : address.address, address.family),
      ...(plan.url.protocol === 'https:' ? { rejectUnauthorized: true } : {}),
    }, (response) => {
      const status = response.statusCode ?? 500;
      if (status < 200 || status >= 300) {
        finish({ ok: false, status, error: status >= 300 && status < 400 ? 'connector_redirect_denied' : 'connector_status_' + status });
        response.destroy();
        return;
      }
      const encoding = response.headers['content-encoding'];
      const sizeHeader = Number(response.headers['content-length'] ?? 0);
      if ((encoding && encoding !== 'identity') || !Number.isFinite(sizeHeader) || sizeHeader > plan.maxResponseBytes) {
        finish({ ok: false, error: 'connector_error_response_limit' });
        response.destroy();
        return;
      }
      let size = 0;
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > plan.maxResponseBytes) {
          finish({ ok: false, error: 'connector_error_response_limit' });
          response.destroy();
        } else chunks.push(chunk);
      });
      response.on('aborted', () => finish({ ok: false, error: signal.aborted ? 'connector_error_timeout' : 'connector_error_aborted' }));
      response.on('error', () => finish({ ok: false, error: signal.aborted ? 'connector_error_timeout' : 'connector_error_response' }));
      response.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        // If a server reflects the configured credential, never return it to
        // the agent or persist it in the runtime result.
        const body = plan.secret ? raw.split(plan.secret).join('[redacted]').split(JSON.stringify(plan.secret).slice(1, -1)).join('[redacted]') : raw;
        finish({ ok: true, status, body });
      });
    });
    req.on('error', () => finish({ ok: false, error: signal.aborted ? 'connector_error_timeout' : 'connector_error_transport' }));
    req.end(plan.body);
  });
}
