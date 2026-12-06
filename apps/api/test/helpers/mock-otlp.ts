// A stand-in for an OpenTelemetry receiver (Railway's, in production): it takes OTLP/HTTP JSON
// at /v1/traces and keeps every span, with its attributes as plain values and the header it was sent with.

import http from 'node:http';
import type { AddressInfo } from 'node:net';

export type ReceivedSpan = { name: string; traceId: string; spanId: string; parentSpanId: string; attributes: Record<string, unknown>; ok: boolean };

type AnyValue = { stringValue?: string; intValue?: string | number; doubleValue?: number; boolValue?: boolean; arrayValue?: { values?: AnyValue[] } };

const plain = (v: AnyValue | undefined): unknown =>
  v === undefined
    ? undefined
    : (v.stringValue ?? (v.intValue !== undefined ? Number(v.intValue) : (v.doubleValue ?? v.boolValue ?? v.arrayValue?.values?.map(plain))));

export type MockOtlp = { url: string; spans: ReceivedSpan[]; headers: string[]; close: () => Promise<void> };

export async function startMockOtlp(): Promise<MockOtlp> {
  const spans: ReceivedSpan[] = [];
  const headers: string[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      if (req.url === '/v1/traces') {
        headers.push(String(req.headers['x-test-auth'] ?? ''));
        const body = JSON.parse(raw) as {
          resourceSpans?: Array<{
            scopeSpans?: Array<{
              spans?: Array<{ name: string; traceId: string; spanId: string; parentSpanId?: string; attributes?: Array<{ key: string; value: AnyValue }>; status?: { code?: number } }>;
            }>;
          }>;
        };
        for (const rs of body.resourceSpans ?? [])
          for (const ss of rs.scopeSpans ?? [])
            for (const s of ss.spans ?? [])
              spans.push({
                name: s.name,
                traceId: s.traceId,
                spanId: s.spanId,
                parentSpanId: s.parentSpanId ?? '',
                attributes: Object.fromEntries((s.attributes ?? []).map((a) => [a.key, plain(a.value)])),
                ok: s.status?.code !== 2,
              });
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, spans, headers, close: () => new Promise((resolve) => server.close(() => resolve())) };
}
