// The frontend's server side calls the backend through the typed client the contract gives, so
// a change to an endpoint's shape is a type error here. It forwards the browser's cookies, so
// the backend sees the same visitor (and access code) as the browser's own calls to /api/*.
// Browser code keeps plain fetch on /api/*, which Next forwards to the backend (next.config.ts).

import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { cache } from 'react';
import { Effect, Predicate } from 'effect';
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http';
import { HttpApiClient } from 'effect/http-api';
import { Api } from '@dream-study/contract/api';

export const API_URL = (process.env.API_URL ?? 'http://127.0.0.1:4000').replace(/\/$/, '');

type Client = HttpApiClient.ForApi<typeof Api>;

/**
 * Runs one or more calls on the backend as the browser asking. A failed call throws, and Next
 * shows its error page; a NotFound from the backend shows the 404 page instead, and a locked
 * browser (no access cookie, or one for a code that was removed) goes to the unlock screen.
 */
export async function api<A, E>(call: (client: Client) => Effect.Effect<A, E>): Promise<A> {
  const exit = await Effect.runPromiseExit(await program(call));
  if (exit._tag === 'Success') return exit.value;
  const failure = exit.cause.reasons.find((r) => r._tag === 'Fail');
  if (failure && Predicate.isTagged(failure.error, 'NotFound')) notFound();
  if (failure && Predicate.isTagged(failure.error, 'Forbidden')) redirect('/unlock');
  throw new Error(`The backend call failed: ${String(failure?.error ?? 'defect')}`);
}

/** Like api(), but any failure gives `fallback`: for extras a page can do without, which an older backend may not have. */
export async function apiOr<A, E, F>(fallback: F, call: (client: Client) => Effect.Effect<A, E>): Promise<A | F> {
  const exit = await Effect.runPromiseExit(await program(call));
  return exit._tag === 'Success' ? exit.value : fallback;
}

/** A call on the backend with the browser's cookies. */
async function program<A, E>(call: (client: Client) => Effect.Effect<A, E>) {
  const cookie = (await cookies()).toString();
  return HttpApiClient.make(Api, {
    baseUrl: API_URL,
    transformClient: (client) => client.pipe(HttpClient.mapRequest((request) => (cookie ? HttpClientRequest.setHeader(request, 'cookie', cookie) : request))),
  }).pipe(Effect.flatMap(call), Effect.provide(FetchHttpClient.layer));
}

/** Whether this browser's access cookie is good. Cached per request. */
export const getSession = cache(() => api((c) => c.session.session()));

/** How the backend is set up (photo input, caps, the repo link). Cached per request. */
export const getSettings = cache(() => api((c) => c.session.settings()));
