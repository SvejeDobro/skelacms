import { randomUUID } from 'node:crypto';
import { STATUS_CODES } from 'node:http';
import { BlockList, isIP } from 'node:net';

import {
  type Actor,
  DEVELOPMENT_USER,
  ERROR_CODES,
  type LogLevel,
  type ServerEnvironment,
} from '@skelacms/core';
import { fastifyRateLimit } from '@fastify/rate-limit';
import {
  fastify,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
  LogController,
} from 'fastify';

import { type LogDestination, loggedError, loggedHeader, loggerOptions, writeLine } from './log.ts';
import type { AdminBuild } from './admin-build.ts';
import {
  ADMIN_PREFIX,
  adminPageHeaders,
  apiOf,
  DELIVERY_PREFIX,
  headersFor,
  isAllowedOrigin,
  crossOriginHeader,
  isAllowedHostHeader,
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
  rateLimited,
  refuse,
} from './problem.ts';
import { readJsonBody } from './read-body.ts';
import { clientKeyOf, RATE_LIMIT_KEYS, RATE_LIMIT_WINDOW_MS } from './rate-limit.ts';

declare module 'fastify' {
  interface FastifyRequest {
    /** Who the request acts as, when someone. */
    /** The one fixed user of the core in development (ADR 0095), until authentication. */
    actor: Actor | null;
    /** When the request arrived, for the line of a request that was aborted. */
    startedAt: number;
  }
  interface FastifyReply {
    /** The code of the problem the request was answered with, for its line in the log. */
    problemCode: string | null;
    /** The rule a GraphQL request was refused by, for the same line. */
    problemRule: string | null;
  }
}

/** Adds the routes of an API to the scope it is given, which already has the prefix of that API. */
export type ApiMount = (scope: FastifyInstance) => void | Promise<void>;

export interface ServerInput {
  readonly environment: Pick<
    ServerEnvironment,
    'isDevelopment' | 'logLevel' | 'allowedHosts' | 'deliveryRateLimit' | 'trustedProxies'
  >;
  readonly out: LogDestination;
  /** The routes of the admin API. Mounted in development only. */
  readonly admin?: readonly ApiMount[];
  /** The routes of the delivery API. */
  readonly delivery?: readonly ApiMount[];
  /**
   * The built admin and the paths that are its pages (ADR 0129). Served in
   * development only, where the admin API is; elsewhere they do not exist.
   */
  readonly adminPages?: { readonly build: AdminBuild; readonly paths: readonly string[] };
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
    ...(request.actor === null
      ? {}
      : { actor: request.actor.kind === 'user' ? request.actor.id : request.actor.kind }),
    ...(reply.problemCode === null ? {} : { code: reply.problemCode }),
    ...(reply.problemRule === null ? {} : { rule: reply.problemRule }),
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

function answerError(error: unknown, request: FastifyRequest, reply: FastifyReply): FastifyReply {
  const problem = problemOf(error);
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
export function createInstance(
  level: LogLevel,
  out: LogDestination,
  trustedProxies: readonly string[] = [],
): FastifyInstance {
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
    // No header of a request says where it came from until a proxy is named
    // (ADR 0102). With named proxies the forwarding header is read only for
    // a connection from one of them, from the right, up to the first
    // address that is none. Never `true`: the list is ranges, each checked
    // when the environment was read (ADR 0113).
    trustProxy: trustedProxies.length === 0 ? false : [...trustedProxies],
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
  // The parser of JSON is ours (ADR 0175, 0178): the framework reads the
  // body, within the limit of the route, and hands the text over.
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_request, body, done) => {
    try {
      done(null, readJsonBody(typeof body === 'string' ? body : body.toString('utf8')));
    } catch (error) {
      done(error instanceof Error ? error : new Error('The body could not be read.'), undefined);
    }
  });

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
  app.decorateReply('problemRule', null);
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
  const app = createInstance(
    input.environment.logLevel,
    input.out,
    input.environment.trustedProxies,
  );

  // A forwarding header on a connection that is no named proxy is not read
  // (ADR 0102). It is also a sign: a reverse proxy probably stands in front
  // of this server and is not named, and then every visitor is counted as
  // that proxy. Said once a process, without the value of the header, which
  // a client wrote.
  const named = new BlockList();
  for (const entry of input.environment.trustedProxies) {
    const slash = entry.lastIndexOf('/');
    const address = entry.slice(0, slash);
    named.addSubnet(address, Number(entry.slice(slash + 1)), isIP(address) === 4 ? 'ipv4' : 'ipv6');
  }
  const fromNamedProxy = (request: FastifyRequest): boolean => {
    const from = request.raw.socket.remoteAddress ?? '';
    const family = isIP(from);
    return family !== 0 && named.check(from, family === 4 ? 'ipv4' : 'ipv6');
  };
  let warnedOfProxy = false;
  app.addHook('onRequest', (request, _reply, done) => {
    if (!warnedOfProxy && request.headers['x-forwarded-for'] !== undefined) {
      if (!fromNamedProxy(request)) {
        warnedOfProxy = true;
        writeLine(app.log, 'warn', {
          event: 'warning',
          code: ERROR_CODES.SERVER_PROXY_NOT_NAMED,
          message:
            'A request carried X-Forwarded-For and did not come from a proxy named in SKELACMS_TRUSTED_PROXIES, so the header was not read. If a reverse proxy stands in front of this server, name its address there: until then every visitor counts as the proxy and all of them share one rate limit. If none does, a client wrote the header and nothing is wrong. This is said once.',
        });
      }
    }
    done();
  });

  // Says that the process serves, and nothing else: no version, no state
  // of the database (ADR 0101).
  // HEAD too, the one route that has it: monitors and load balancers ask so.
  app.get('/health', { exposeHeadRoute: true }, () => ({ status: 'ok' }));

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

  // The admin has no login. A page the developer visits must not reach it
  // through a name that resolves to this server, on this machine or on the
  // network: the check is never off (ADR 0111). It holds for the admin API
  // and for the pages of the admin alike.
  const allowedHosts = new Set(input.environment.allowedHosts);
  const onlyKnownHosts = (scope: FastifyInstance): void => {
    scope.addHook('onRequest', (request, _reply, done) => {
      done(
        isAllowedHostHeader(request.headers.host, allowedHosts)
          ? undefined
          : refuse(
              400,
              'headers.host',
              'host',
              'Until it has a login the admin answers only to localhost, 127.0.0.1, [::1] and the hosts the server was told it answers to.',
            ),
      );
    });
  };

  // A page of another origin must not reach the admin API through the
  // browser of whoever has it open (ADR 0198): asked of every request under
  // the prefix, whatever it carries, after the check of the host and before
  // a body is read. The pages of the admin are not asked: a link to one from
  // another site must open.
  //
  // The server speaks no TLS itself, so its scheme is `http` unless a
  // named proxy says otherwise; from any other connection the header is a
  // client's, and is not read (ADR 0102).
  const sameOriginOnly = (scope: FastifyInstance): void => {
    scope.addHook('onRequest', (request, _reply, done) => {
      const scheme =
        fromNamedProxy(request) && request.headers['x-forwarded-proto'] === 'https'
          ? 'https'
          : 'http';
      const header = crossOriginHeader(request.headers, scheme);
      done(
        header === undefined
          ? undefined
          : refuse(
              403,
              header,
              'crossOrigin',
              'A browser sent this request for a page of another origin. The admin API answers a browser only for the pages of the admin itself.',
            ),
      );
    });
  };

  if (input.environment.isDevelopment) {
    const { adminPages } = input;
    if (adminPages !== undefined) {
      // The pages and the files of the built admin (ADR 0129), each a route
      // of its own, answered from memory. A path that is neither is the
      // 404 of any unknown path: nothing here looks a path up on a disk.
      await app.register((scope, _options, done) => {
        onlyKnownHosts(scope);
        for (const path of adminPages.paths) {
          scope.get<{ Params: Record<string, string> }>(path, (request, reply) => {
            // A parameter of a page is a segment with something in it: the
            // router matches an empty one too, and that path is no page.
            if (Object.values(request.params).some((segment) => segment === '')) {
              reply.callNotFound();
              return reply;
            }
            return reply
              .headers(adminPageHeaders('page'))
              .type('text/html; charset=utf-8')
              .send(adminPages.build.page);
          });
        }
        for (const [path, file] of adminPages.build.files) {
          scope.get(path, (_request, reply) =>
            reply.headers(adminPageHeaders('file')).type(file.contentType).send(file.body),
          );
        }
        done();
      });
    }
    await app.register(
      async (scope) => {
        onlyKnownHosts(scope);
        sameOriginOnly(scope);
        scope.addHook('onRequest', (request, _reply, done) => {
          request.actor = DEVELOPMENT_USER;
          done();
        });
        // A path under the prefix that is no route is asked the same two
        // questions before it is answered as an unknown path.
        scope.setNotFoundHandler((request, reply) => sendProblem(request, reply, NOT_FOUND));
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
      // Every route of the delivery API is limited per client address, and
      // so is every path under its prefix that is no route (ADR 0102). The
      // limit cannot be switched off. It runs as the first thing of a
      // request, before a query is read and before a connection of the pool
      // is taken.
      await scope.register(fastifyRateLimit, {
        global: true,
        hook: 'onRequest',
        max: input.environment.deliveryRateLimit,
        timeWindow: RATE_LIMIT_WINDOW_MS,
        cache: RATE_LIMIT_KEYS,
        keyGenerator: (request) => clientKeyOf(request.ip),
        // A response says nothing about the limit; a refusal says only
        // when to come back, which the problem carries (ADR 0114).
        addHeadersOnExceeding: {
          'x-ratelimit-limit': false,
          'x-ratelimit-remaining': false,
          'x-ratelimit-reset': false,
        },
        addHeaders: {
          'x-ratelimit-limit': false,
          'x-ratelimit-remaining': false,
          'x-ratelimit-reset': false,
          'retry-after': false,
        },
        // The address is logged on a refusal and on no other line (ADR 0103).
        onExceeded: (request, key) => {
          writeLine(request.log, 'warn', { event: 'rate-limited', address: key });
        },
        errorResponseBuilder: (_request, context) => rateLimited(context.ttl / 1000),
      });
      scope.setNotFoundHandler({ preHandler: scope.rateLimit() }, (request, reply) =>
        sendProblem(request, reply, NOT_FOUND),
      );
      for (const mount of input.delivery ?? []) await mount(scope);
    },
    { prefix: DELIVERY_PREFIX },
  );
  return app;
}
