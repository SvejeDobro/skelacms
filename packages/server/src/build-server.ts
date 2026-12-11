import { randomUUID } from 'node:crypto';
import { STATUS_CODES } from 'node:http';

import type { LogLevel, ServerEnvironment } from '@skelacms/core';
import {
  fastify,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
  LogController,
} from 'fastify';

import { type LogDestination, loggedError, loggedHeader, loggerOptions, writeLine } from './log.ts';
import {
  ADMIN_PREFIX,
  apiOf,
  DELIVERY_PREFIX,
  headersFor,
  isAllowedOrigin,
  isLoopbackHostHeader,
  LIMITS,
  PREFLIGHT_HEADERS,
  problemHeadersFor,
} from './http-baseline.ts';
import {
  NOT_FOUND,
  type Problem,
  PROBLEM_CONTENT_TYPE,
  problemBody,
  problemOf,
  problemOfClientError,
  refusedRequest,
} from './problem.ts';

/** Who a request acts as. */
export interface Actor {
  readonly id: string;
}

/**
 * The one user every request to the admin API acts as until authentication
 * exists (ADR 0095). It is set by the code that mounts the admin API in
 * development and nowhere else.
 */
export const DEVELOPMENT_ACTOR: Actor = { id: 'development' };

declare module 'fastify' {
  interface FastifyRequest {
    /** Who the request acts as, when someone. */
    actor: Actor | null;
    /** When the request arrived, for the line of a request that was aborted. */
    startedAt: number;
  }
  interface FastifyReply {
    /** The code of the problem the request was answered with, for its line in the log. */
    problemCode: string | null;
  }
}

/** Adds the routes of an API to the scope it is given, which already has the prefix of that API. */
export type ApiMount = (scope: FastifyInstance) => void | Promise<void>;

export interface ServerInput {
  readonly environment: Pick<
    ServerEnvironment,
    'isDevelopment' | 'logLevel' | 'adminWithoutLoginOnNetwork'
  >;
  readonly out: LogDestination;
  /** The routes of the admin API. Mounted in development only. */
  readonly admin?: readonly ApiMount[];
  /** The routes of the delivery API. */
  readonly delivery?: readonly ApiMount[];
  /** The origins whose pages may read the delivery API from a browser (`delivery.corsOrigins`, ADR 0101). None by default. */
  readonly corsOrigins?: readonly string[];
}

function requestLine(request: FastifyRequest, reply: FastifyReply): void {
  writeLine(request.log, 'info', {
    event: 'request',
    method: request.method,
    // The pattern, never the path as it was sent: a path holds ids, and a
    // path that is no route holds whatever the client wrote.
    route: request.is404 ? 'unknown' : (request.routeOptions.url ?? 'unknown'),
    status: reply.statusCode,
    durationMs: Math.round(reply.elapsedTime),
    ...(request.actor === null ? {} : { actor: request.actor.id }),
    ...(reply.problemCode === null ? {} : { code: reply.problemCode }),
    ...headersOf(request),
  });
}

/** The three headers that may be logged, and no other. */
function headersOf(request: FastifyRequest): {
  contentType?: string;
  contentLength?: string;
  userAgent?: string;
} {
  const contentType = loggedHeader(request.headers['content-type']);
  const contentLength = loggedHeader(request.headers['content-length']);
  const userAgent = loggedHeader(request.headers['user-agent']);
  return {
    ...(contentType === undefined ? {} : { contentType }),
    ...(contentLength === undefined ? {} : { contentLength }),
    ...(userAgent === undefined ? {} : { userAgent }),
  };
}

function sendProblem(request: FastifyRequest, reply: FastifyReply, problem: Problem): FastifyReply {
  reply.problemCode = problem.code;
  // Set here as well as on every request: an answer of the framework to a
  // URL it cannot read passes no hook.
  void reply.headers(problemHeadersFor(apiOf(request.raw.url ?? '')));
  if (problem.retryAfter !== undefined)
    void reply.header('Retry-After', String(problem.retryAfter));
  return reply
    .code(problem.status)
    .type(PROBLEM_CONTENT_TYPE)
    .send(problemBody(problem, request.id));
}

/** Thrown by the check of the `Host` header; answered as a refusal of the request. */
class HostRefused extends Error {
  override readonly name = 'HostRefused';
}

const HOST_REFUSED = refusedRequest(
  400,
  'headers.host',
  'host',
  'Until it has a login the admin API answers only to localhost, 127.0.0.1 or [::1].',
);

function answerError(error: unknown, request: FastifyRequest, reply: FastifyReply): FastifyReply {
  const problem = error instanceof HostRefused ? HOST_REFUSED : problemOf(error);
  // What a client can do nothing about is what an operator must see. A
  // refusal of a request is on the line of the request, by its code.
  if (problem.status >= 500) {
    writeLine(request.log, 'error', { event: 'error', error: loggedError(error) });
  }
  return sendProblem(request, reply, problem);
}

/**
 * The Fastify instance without any route: the logger, the handling of
 * errors and the line of a request. `runServer` uses it alone when the
 * startup is refused, to have a logger to say so with.
 */
export function createInstance(level: LogLevel, out: LogDestination): FastifyInstance {
  const app = fastify({
    // The largest body any route takes; the delivery API lowers it for its own.
    bodyLimit: LIMITS.adminBodyBytes,
    // A request that does not arrive whole in this time is given up on.
    requestTimeout: LIMITS.receiveMs,
    logger: loggerOptions(level, out),
    // The framework's own lines of a request hold the URL. Ours replace them.
    logController: new LogController({
      disableRequestLogging: true,
      requestIdLogLabel: 'requestId',
    }),
    // The id of a request is the server's. A value a client sent is never used as it.
    genReqId: () => randomUUID(),
    requestIdHeader: false,
    // No header of a request says where it came from until a proxy is named (ADR 0102).
    trustProxy: false,
    // Only the methods of the routes exist (ADR 0101).
    exposeHeadRoutes: false,
    // While it closes the server finishes what it has, in its own words.
    return503OnClosing: false,
    // A parameter of a path is at most 100 characters (ADR 0101).
    routerOptions: { maxParamLength: LIMITS.pathParameter },
    // A URL the router cannot read is answered here, as a problem, and not
    // by the framework, whose answer repeats the path.
    // What is no HTTP, or did not arrive, is refused by Node before the
    // framework sees a request. The answer is a problem like any other,
    // written to the socket by hand, and the connection is closed.
    clientErrorHandler(error, socket) {
      if (error.code === 'ECONNRESET' || !socket.writable) {
        socket.destroy();
        return;
      }
      const problem = problemOfClientError(error.code);
      const requestId = randomUUID();
      const body = problemBody(problem, requestId);
      const headers = {
        'Content-Type': `${PROBLEM_CONTENT_TYPE}; charset=utf-8`,
        'Content-Length': String(Buffer.byteLength(body)),
        Connection: 'close',
        ...problemHeadersFor(undefined),
      };
      const head = Object.entries(headers).map(([name, value]) => `${name}: ${value}\r\n`);
      const reason = STATUS_CODES[problem.status] ?? '';
      // Closed for good once the answer is out: a client that keeps its half of
      // the connection open holds nothing here.
      socket.end(
        `HTTP/1.1 ${String(problem.status)} ${reason}\r\n${head.join('')}\r\n${body}`,
        () => {
          socket.destroy();
        },
      );
      writeLine(app.log.child({ requestId }), 'info', {
        event: 'request',
        route: 'unknown',
        status: problem.status,
        code: problem.code,
      });
    },
    frameworkErrors: (error, request, reply) => {
      void sendProblem(request, reply, problemOf(error));
      writeLine(request.log, 'info', {
        event: 'request',
        method: request.method,
        route: 'unknown',
        status: reply.statusCode,
        code: NOT_FOUND.code,
        ...headersOf(request),
      });
    },
  });

  // A body is accepted as application/json and as nothing else (ADR 0095,
  // 0101): the parser for text/plain that the framework registers is removed.
  app.removeContentTypeParser('text/plain');

  app.decorateRequest('actor', null);
  app.decorateRequest('startedAt', 0);
  app.addHook('onRequest', (request, reply, done) => {
    request.startedAt = performance.now();
    void reply.headers(headersFor(apiOf(request.url)));
    done();
  });
  // A client that goes away before it is answered leaves a line all the same.
  app.addHook('onRequestAbort', (request, done) => {
    writeLine(request.log, 'info', {
      event: 'aborted',
      method: request.method,
      route: request.is404 ? 'unknown' : (request.routeOptions.url ?? 'unknown'),
      durationMs: Math.round(performance.now() - request.startedAt),
    });
    done();
  });
  app.decorateReply('problemCode', null);
  app.addHook('onResponse', (request, reply, done) => {
    requestLine(request, reply);
    done();
  });
  app.setErrorHandler((error, request, reply) => answerError(error, request, reply));
  app.setNotFoundHandler((request, reply) => sendProblem(request, reply, NOT_FOUND));
  return app;
}

/**
 * Builds the server (plan repository, ADR 0092): one Fastify instance that
 * owns logging, errors as responses and the mounting of the two APIs. It
 * does not listen; that is `runServer`.
 *
 * Outside development the admin API is not mounted at all (ADR 0095): its
 * routes do not exist, and a request for one is answered like any unknown
 * path.
 */
export async function buildServer(input: ServerInput): Promise<FastifyInstance> {
  const app = createInstance(input.environment.logLevel, input.out);

  // Says that the process serves, and nothing else: no version, no state
  // of the database (ADR 0101).
  app.get('/health', () => ({ status: 'ok' }));

  // Cross-origin requests are closed by default. The admin API sends no
  // CORS header and has no route for a preflight, so every preflight of it
  // is refused. The delivery API names an origin only when the project
  // lists it, and never allows credentials.
  const allowed = new Set(input.corsOrigins ?? []);
  app.addHook('onRequest', (request, reply, done) => {
    const origin = request.headers.origin;
    if (apiOf(request.url) !== 'delivery' || !isAllowedOrigin(origin, allowed)) {
      done();
      return;
    }
    void reply.header('Access-Control-Allow-Origin', origin);
    if (
      request.method === 'OPTIONS' &&
      request.headers['access-control-request-method'] !== undefined
    ) {
      void reply.headers(PREFLIGHT_HEADERS).code(204).send();
      return;
    }
    done();
  });

  if (input.environment.isDevelopment) {
    await app.register(
      async (scope) => {
        // The admin API has no login. A page the developer visits must not
        // reach it through a name that resolves to this machine. A server
        // that was put on the network in words answers to its name there.
        if (!input.environment.adminWithoutLoginOnNetwork) {
          scope.addHook('onRequest', (request, _reply, done) => {
            done(isLoopbackHostHeader(request.headers.host) ? undefined : new HostRefused());
          });
        }
        scope.addHook('onRequest', (request, _reply, done) => {
          request.actor = DEVELOPMENT_ACTOR;
          done();
        });
        for (const mount of input.admin ?? []) await mount(scope);
      },
      { prefix: ADMIN_PREFIX },
    );
  }
  await app.register(
    async (scope) => {
      scope.addHook('onRoute', (route) => {
        route.bodyLimit = LIMITS.deliveryBodyBytes;
      });
      for (const mount of input.delivery ?? []) await mount(scope);
    },
    { prefix: DELIVERY_PREFIX },
  );
  return app;
}
