import { type Core, type GetOptions, type SetOptions } from '@cachemap/core';
import { mergeDeep, omit } from 'remeda';
import { type SetRequired } from 'type-fest';
import { generateCacheKey } from '#helpers/generateCacheKey.ts';
import { isFetchResponse } from '#helpers/isFetchResponse.ts';
import * as consts from './constants.ts';
import { appendSearchParams, buildEndpoint } from './helpers/buildEndpoint/index.ts';
import { defaultPathTemplateCallback } from './helpers/defaultPathTemplateCallback/index.ts';
import { delay } from './helpers/delay/index.ts';
import { getResponseGroup } from './helpers/getResponseGroup/index.ts';
import {
  type ConstructorOptions,
  type Context,
  type FetchOptions,
  type FetchRedirectHandlerOptions,
  type FetchResponse,
  type Func,
  type HeadersFactory,
  type Log,
  type MetadataExtensions,
  type PathTemplateCallback,
  type PendingRequestResolvers,
  type Performance,
  type PlainObject,
  type RequestOptions,
  type RequestTracker,
  type SearchParams,
  type ShortcutProperties,
  type Shortcuts,
  type StreamReader,
} from './types.ts';

type ScheduledRequest<T> = [(response: T) => void, (error: unknown) => void, () => Promise<T>];

const bodylessResponseStatuses = new Set([204, 205, 304]);

const keepResponse = (response: Response): Response => response;

const headersToRecord = (headers: Headers): Record<string, string> => {
  const result: Record<string, string> = {};

  headers.forEach((value, name) => {
    result[name] = value;
  });

  return result;
};

export class Getta {
  private readonly _basePath: string;
  private readonly _bodyParser: Func;
  private readonly _cache?: Core;
  private readonly _conditionalRequestsEnabled: boolean;
  private readonly _fetchCache?: RequestCache;
  private readonly _fetchTimeout: number;
  private readonly _headers: Record<string, string> | HeadersFactory;
  private readonly _log: Log | undefined;
  private readonly _maxRedirects: number;
  private readonly _maxRetries: number;
  private readonly _optionalPathTemplateRegExp: RegExp;
  private readonly _pathTemplateCallback: PathTemplateCallback;
  private readonly _pathTemplateRegExp: RegExp;
  private readonly _performance: Performance;
  private readonly _queryParams: SearchParams;
  private readonly _rateLimit: boolean;
  private _rateLimitCount = 0;
  private _rateLimitedRequestQueue: ScheduledRequest<unknown>[] = [];
  private readonly _rateLimitPerSecond: number;
  private _rateLimitTimer?: ReturnType<typeof setTimeout>;
  private readonly _requestRetryWait: number;
  private readonly _requestTracker: RequestTracker = { active: new Set(), pending: new Map() };
  private readonly _streamReader: StreamReader;

  private readonly _createFetchResponse = async <T>(res: Response): Promise<FetchResponse<T>> => {
    Object.defineProperty(res, 'data', {
      enumerable: true,
      value: await this._readResponseBody(res),
      writable: true,
    });

    // FetchResponse adds the data property above
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    return res as FetchResponse<T>;
  };

  constructor(options: ConstructorOptions) {
    const {
      basePath,
      bodyParser = consts.DEFAULT_BODY_PARSER,
      cache,
      enableConditionalRequests = true,
      fetchCache,
      fetchTimeout = consts.DEFAULT_FETCH_TIMEOUT,
      headers,
      log,
      maxRedirects = consts.DEFAULT_MAX_REDIRECTS,
      maxRetries = consts.DEFAULT_MAX_RETRIES,
      optionalPathTemplateRegExp = consts.OPTIONAL_PATH_TEMPLATE_REGEX,
      pathTemplateCallback = defaultPathTemplateCallback,
      pathTemplateRegExp = consts.DEFAULT_PATH_TEMPLATE_REGEX,
      performance,
      queryParams = {},
      rateLimit = false,
      rateLimitPerSecond = consts.DEFAULT_RATE_LIMIT,
      requestRetryWait = consts.DEFAULT_REQUEST_RETRY_WAIT,
      streamReader = consts.JSON_FORMAT,
    } = options;

    if (!basePath) {
      throw new Error(consts.MISSING_BASE_PATH_ERROR);
    }

    this._basePath = basePath;
    this._bodyParser = bodyParser;
    this._cache = cache;
    this._conditionalRequestsEnabled = enableConditionalRequests;
    this._fetchCache = fetchCache;
    this._fetchTimeout = fetchTimeout;
    this._headers = typeof headers === 'function' ? headers : { ...consts.DEFAULT_HEADERS, ...headers };
    this._log = log;
    this._maxRedirects = maxRedirects;
    this._maxRetries = maxRetries;
    this._optionalPathTemplateRegExp = optionalPathTemplateRegExp;
    this._pathTemplateCallback = pathTemplateCallback;
    this._pathTemplateRegExp = pathTemplateRegExp;
    this._performance = performance;
    this._queryParams = queryParams;
    this._rateLimit = rateLimit;
    this._rateLimitPerSecond = rateLimitPerSecond;
    this._requestRetryWait = requestRetryWait;
    this._streamReader = streamReader;
  }

  private _addRequestToRateLimitedQueue<T>(callback: () => Promise<T>): Promise<T> {
    return new Promise((resolve: (value: T) => void, reject: (error: unknown) => void) => {
      // @ts-expect-error Struggle to line up types in this situation
      this._rateLimitedRequestQueue.push([resolve, reject, callback]);
    });
  }

  private _cacheEntryDelete(cacheKey: string): boolean {
    if (!this._cache) {
      return false;
    }

    return this._cache.delete(cacheKey);
  }

  private _cacheEntryGet<T = unknown>(cacheKey: string, options: GetOptions = {}): T | undefined {
    if (!this._cache) {
      return undefined;
    }

    return this._cache.get<T>(cacheKey, options);
  }

  private _cacheEntryHas(cacheKey: string): boolean {
    if (!this._cache) {
      return false;
    }

    return this._cache.has(cacheKey);
  }

  private _cacheEntrySet(cacheKey: string, data: unknown, cacheOptions: SetOptions): void {
    if (!this._cache) {
      return;
    }

    this._cache.set(cacheKey, data, cacheOptions);
  }

  private async _readResponseBody(res: Response): Promise<unknown> {
    // A browser can expose an empty stream for a status that forbids a body.
    if (!res.body || bodylessResponseStatuses.has(res.status)) {
      return undefined;
    }

    if (this._streamReader !== consts.JSON_FORMAT) {
      return this._bodyParser(await res[this._streamReader]());
    }

    const bytes = await res.arrayBuffer();

    if (bytes.byteLength === 0) {
      return undefined;
    }

    const text = new TextDecoder().decode(bytes);
    const parsed: unknown = JSON.parse(text);
    return this._bodyParser(parsed);
  }

  private async _delete<T extends Response>(
    path: string,
    { headers = {}, pathTemplateData, queryParams = {}, ...rest }: Omit<RequestOptions, 'method'>,
    context: Context | undefined,
    readResponse: (response: Response) => T | Promise<T>,
  ): Promise<T> {
    let endpoint = buildEndpoint(this._basePath, path, {
      optionalPathTemplateRegExp: this._optionalPathTemplateRegExp,
      pathTemplateCallback: this._pathTemplateCallback,
      pathTemplateData,
      pathTemplateRegExp: this._pathTemplateRegExp,
    });

    endpoint = appendSearchParams(endpoint, this._queryParams, queryParams);

    const requestHeaders = this._resolveHeaders(headers);

    const cacheHeaders = Object.fromEntries(
      Object.entries(requestHeaders).map(([name, value]) => [name.toLowerCase(), value]),
    );

    const cacheKey = generateCacheKey(endpoint, cacheHeaders);
    const hasEntry = this._cacheEntryHas(cacheKey);

    if (hasEntry) {
      this._cacheEntryDelete(cacheKey);
    }

    return this._schedule(() =>
      this._fetchWithResponse(
        readResponse,
        endpoint,
        {
          headers: requestHeaders,
          method: consts.DELETE_METHOD,
          ...rest,
        },
        context,
      ),
    );
  }

  private async _executeFetch(
    endpoint: string,
    options: FetchOptions,
    context: Context = {},
    startTime = this._performance.now(),
  ): Promise<Response> {
    const { redirectCount, retryCount, ...rest } = omit(options, ['retry']);

    const headers =
      typeof FormData !== 'undefined' && rest.body instanceof FormData
        ? Object.fromEntries(Object.entries(rest.headers).filter(([name]) => name.toLowerCase() !== 'content-type'))
        : rest.headers;

    const hasSignalOverride = rest.signal !== undefined;
    const timeoutSignal = hasSignalOverride ? undefined : AbortSignal.timeout(this._fetchTimeout);
    const signal = hasSignalOverride ? rest.signal : timeoutSignal;

    if (!redirectCount && !retryCount) {
      this._log?.(consts.FETCH_REQUEST_SENT, {
        context: {
          fetchMethod: rest.method,
          fetchRedirects: redirectCount,
          fetchRequestHeaders: headers,
          fetchRetries: retryCount,
          fetchUrl: endpoint,
          logEntryName: consts.FETCH_REQUEST_SENT,
          ...context,
        },
        stats: { startTime },
      });
    }

    try {
      return await fetch(endpoint, { ...rest, cache: rest.cache ?? this._fetchCache, headers, signal });
    } catch (error) {
      if (!hasSignalOverride && error instanceof Error && timeoutSignal?.aborted) {
        throw new Error(`${consts.FETCH_TIMEOUT_ERROR} ${String(this._fetchTimeout)}ms.`, { cause: error });
      }

      throw error;
    }
  }

  private async _fetchWithResponse<T extends Response>(
    readResponse: (response: Response) => T | Promise<T>,
    endpoint: string,
    options: FetchOptions,
    context: Context = {},
    startTime = this._performance.now(),
  ): Promise<T> {
    try {
      const { redirectCount, retryCount, ...rest } = options;
      const res = await this._executeFetch(endpoint, options, context, startTime);
      const { headers, status } = res;
      const responseGroup = getResponseGroup(status);

      if (
        responseGroup === consts.REDIRECTION_RESPONSE &&
        options.redirect === undefined &&
        headers.has(consts.LOCATION_HEADER)
      ) {
        return await this._fetchRedirectHandler(
          readResponse,
          res,
          // Has check above means this cannot be undefined.
          // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
          headers.get(consts.LOCATION_HEADER)!,
          {
            redirectCount,
            status,
            ...rest,
          },
          context,
          startTime,
        );
      }

      if (responseGroup === consts.SERVER_ERROR_RESPONSE && options.retry !== false) {
        return await this._fetchRetryHandler(
          readResponse,
          res,
          endpoint,
          {
            retryCount,
            ...rest,
          },
          context,
          startTime,
        );
      }

      const fetchResponse = await readResponse(res);
      this._logResponse(fetchResponse, endpoint, options, context, startTime);
      return fetchResponse;
    } catch (error) {
      const endTime = this._performance.now();

      this._log?.(consts.FETCH_REQUEST_FAILED, {
        context: { fetchUrl: endpoint, logEntryName: consts.FETCH_REQUEST_FAILED, ...context },
        error: error instanceof Error ? error : new Error('There was a problem with the request', { cause: error }),
        stats: { duration: endTime - startTime, endTime, startTime },
      });

      throw error;
    }
  }

  private async _fetchRedirectHandler<T extends Response>(
    readResponse: (response: Response) => T | Promise<T>,
    res: Response,
    endpoint: string,
    options: FetchRedirectHandlerOptions,
    context: Context,
    startTime: number,
  ): Promise<T> {
    const { method, redirectCount = 1, status, ...rest } = options;

    if (redirectCount === this._maxRedirects) {
      this._logResponse(res, endpoint, options, context, startTime);
      throw new Error(`${consts.MAX_REDIRECTS_EXCEEDED_ERROR} ${String(this._maxRedirects)}.`);
    }

    const redirectMethod = status === 303 ? consts.GET_METHOD : method;

    return this._schedule(() =>
      this._fetchWithResponse(
        readResponse,
        endpoint,
        { method: redirectMethod, redirectCount: redirectCount + 1, ...rest },
        context,
        startTime,
      ),
    );
  }

  private async _fetchRetryHandler<T extends Response>(
    readResponse: (response: Response) => T | Promise<T>,
    res: Response,
    endpoint: string,
    options: FetchOptions,
    context: Context,
    startTime: number,
  ): Promise<T> {
    const { retryCount = 1, ...rest } = options;

    if (retryCount === this._maxRetries) {
      this._logResponse(res, endpoint, options, context, startTime);
      throw new Error(`${consts.MAX_RETRIES_EXCEEDED_ERROR} ${String(this._maxRetries)}.`);
    }

    await delay(this._requestRetryWait);

    return this._schedule(() =>
      this._fetchWithResponse(readResponse, endpoint, { retryCount: retryCount + 1, ...rest }, context, startTime),
    );
  }

  private async _get<T>(
    path: string,
    { headers = {}, pathTemplateData, queryParams = {}, retry }: Omit<RequestOptions, 'method'>,
    context: Context | undefined,
    readResponse: (response: Response) => Promise<FetchResponse<T>>,
  ): Promise<FetchResponse<T>> {
    let endpoint = buildEndpoint(this._basePath, path, {
      optionalPathTemplateRegExp: this._optionalPathTemplateRegExp,
      pathTemplateCallback: this._pathTemplateCallback,
      pathTemplateData,
      pathTemplateRegExp: this._pathTemplateRegExp,
    });

    endpoint = appendSearchParams(endpoint, this._queryParams, queryParams);
    const requestHeaders = this._resolveHeaders(headers);

    const cacheHeaders = Object.fromEntries(
      Object.entries(requestHeaders).map(([name, value]) => [name.toLowerCase(), value]),
    );

    const cacheKey = generateCacheKey(endpoint, cacheHeaders);
    const entry = this._cache?.getMetadataEntry<MetadataExtensions>(cacheKey);

    if (entry?.cacheability.checkTTL()) {
      const cachedHeaders = {
        ...entry.extensions?.responseHeaders,
        'cache-control': entry.cacheability.printCacheControl(),
      };

      const data = this._cacheEntryGet<T>(cacheKey);

      this._log?.(consts.FETCH_RESPONSE_FROM_CACHE, {
        context: {
          fetchMethod: consts.GET_METHOD,
          fetchResponseHeaders: cachedHeaders,
          fetchUrl: endpoint,
          logEntryName: consts.FETCH_RESPONSE_FROM_CACHE,
          ...context,
        },
        data,
      });

      const responseHeaders = new Headers(cachedHeaders);

      const response = new Response(undefined, {
        headers: responseHeaders,
        status: entry.extensions?.status ?? 200,
        statusText: entry.extensions?.statusText,
      });

      Object.defineProperty(response, 'data', { enumerable: true, value: data, writable: true });

      // Cache hits use a synthetic Response with the metadata preserved at cache time.
      // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
      return response as FetchResponse<T>;
    }

    if (this._conditionalRequestsEnabled && entry?.extensions?.etag) {
      requestHeaders[consts.IF_NONE_MATCH_HEADER] = entry.extensions.etag;
    }

    // GETs with different retry policies must not share an in-flight request.
    const requestKey = retry === false ? `${cacheKey}:no-retry` : cacheKey;
    const pendingRequest = this._trackRequest<T>(requestKey);

    if (pendingRequest) {
      return pendingRequest;
    }

    const getResolve = async (): Promise<FetchResponse<T>> => {
      try {
        return this._getResolve<T>(
          cacheKey,
          requestKey,
          await this._fetchWithResponse(
            readResponse,
            endpoint,
            { headers: requestHeaders, method: consts.GET_METHOD, retry },
            context,
          ),
        );
      } catch (error) {
        this._rejectPendingRequests(
          requestKey,
          error instanceof Error ? error : new Error('Oops, something went wrong!'),
        );

        throw error;
      } finally {
        this._requestTracker.active.delete(requestKey);
      }
    };

    return this._schedule(getResolve);
  }

  private _getResolve<T>(cacheKey: string, requestKey: string, res: FetchResponse<T>): FetchResponse<T> {
    const { data, headers, status } = res;

    if (status === consts.NOT_FOUND_STATUS_CODE) {
      this._cacheEntryDelete(cacheKey);
      throw new Error(consts.RESOURCE_NOT_FOUND_ERROR);
    }

    if (status === consts.NOT_MODIFIED_STATUS_CODE) {
      const cachedData = this._cacheEntryGet<T>(cacheKey, { ignoreCacheExpiry: true });
      const cachedMetadata = this._cache?.getMetadataEntry<MetadataExtensions>(cacheKey)?.extensions;

      if (cachedData !== undefined) {
        this._cacheEntrySet(cacheKey, cachedData, {
          cacheOptions: {
            headers,
          },
          extensions: {
            etag: headers.get(consts.ETAG_HEADER) ?? undefined,
            responseHeaders: { ...cachedMetadata?.responseHeaders, ...headersToRecord(headers) },
            status: cachedMetadata?.status ?? 200,
            statusText: cachedMetadata?.statusText ?? 'OK',
          },
        });

        res.data = cachedData;
      }
    } else if (data !== undefined && getResponseGroup(status) !== consts.SERVER_ERROR_RESPONSE) {
      this._cacheEntrySet(cacheKey, data, {
        cacheOptions: {
          headers,
        },
        extensions: {
          etag: headers.get(consts.ETAG_HEADER) ?? undefined,
          responseHeaders: headersToRecord(headers),
          status,
          statusText: res.statusText,
        },
      });
    }

    this._resolvePendingRequests(requestKey, res);
    return res;
  }

  private _logResponse(
    res: Response | FetchResponse,
    endpoint: string,
    options: FetchOptions,
    context: Context,
    startTime: number,
  ): void {
    const { headers, status } = res;
    const { method, redirectCount, retryCount } = options;
    const endTime = this._performance.now();
    const duration = endTime - startTime;

    this._log?.(consts.FETCH_RESPONSE_RECEIVED, {
      context: {
        fetchMethod: method,
        fetchRedirects: redirectCount,
        fetchResponseHeaders: headersToRecord(headers),
        fetchResponseStatus: status,
        fetchRetries: retryCount,
        fetchUrl: endpoint,
        logEntryName: consts.FETCH_RESPONSE_RECEIVED,
        ...context,
      },
      stats: { duration, endTime, startTime },
      ...(isFetchResponse(res) && { data: res.data }),
    });
  }

  private _rejectPendingRequests(cacheKey: string, error: Error): void {
    const pendingRequests = this._requestTracker.pending.get(cacheKey);

    if (!pendingRequests) {
      return;
    }

    for (const { reject } of pendingRequests) {
      reject(error);
    }

    this._requestTracker.pending.delete(cacheKey);
  }

  private _releaseRateLimitedRequestQueue(): void {
    while (this._rateLimitedRequestQueue.length > 0 && this._rateLimitCount < this._rateLimitPerSecond) {
      const available = this._rateLimitPerSecond - this._rateLimitCount;

      if (available <= 0) {
        return;
      }

      const queue = [...this._rateLimitedRequestQueue];
      this._rateLimitedRequestQueue = [];
      const forProcessing = queue.slice(0, available);
      const remaining = queue.slice(available);

      for (const [resolve, reject, callback] of forProcessing) {
        this._startRateLimit();

        try {
          const processRequest = async (): Promise<void> => {
            try {
              resolve(await callback());
            } catch (error) {
              reject(error);
            }
          };

          void processRequest();
        } catch (error) {
          reject(error);
        }
      }

      if (remaining.length > 0) {
        this._rateLimitedRequestQueue.push(...remaining);
      }
    }
  }

  private async _request<T extends Response>(
    path: string,
    { body, headers, method, pathTemplateData, queryParams, ...rest }: SetRequired<RequestOptions, 'method'>,
    context: Context | undefined,
    readResponse: (response: Response) => T | Promise<T>,
  ): Promise<T> {
    let endpoint = buildEndpoint(this._basePath, path, {
      optionalPathTemplateRegExp: this._optionalPathTemplateRegExp,
      pathTemplateCallback: this._pathTemplateCallback,
      pathTemplateData,
      pathTemplateRegExp: this._pathTemplateRegExp,
    });

    endpoint = appendSearchParams(endpoint, this._queryParams, queryParams);

    const requestHeaders = this._resolveHeaders(headers);

    return this._schedule(() =>
      this._fetchWithResponse(
        readResponse,
        endpoint,
        {
          body,
          headers: requestHeaders,
          method,
          ...rest,
        },
        context,
      ),
    );
  }

  private _resolveHeaders(overrides: Record<string, string> = {}): Record<string, string> {
    const defaults = typeof this._headers === 'function' ? this._headers() : this._headers;

    const merged = new Map<string, [string, string]>();

    for (const source of [consts.DEFAULT_HEADERS, defaults, overrides]) {
      for (const [name, value] of Object.entries(source)) {
        merged.set(name.toLowerCase(), [name, value]);
      }
    }

    return Object.fromEntries(merged.values());
  }

  private _resolvePendingRequests(cacheKey: string, responseData: FetchResponse): void {
    const pendingRequests = this._requestTracker.pending.get(cacheKey);

    if (!pendingRequests) {
      return;
    }

    for (const { resolve } of pendingRequests) {
      resolve(responseData);
    }

    this._requestTracker.pending.delete(cacheKey);
  }

  private async _schedule<T>(callback: () => Promise<T>): Promise<T> {
    if (this._rateLimit && this._rateLimitCount >= this._rateLimitPerSecond) {
      return this._addRequestToRateLimitedQueue(callback);
    }

    this._startRateLimit();
    return await callback();
  }

  private _setPendingRequest(cacheKey: string, resolver: PendingRequestResolvers): void {
    let pending = this._requestTracker.pending.get(cacheKey);
    pending ??= [];
    pending.push(resolver);
    this._requestTracker.pending.set(cacheKey, pending);
  }

  private _startRateLimit(): void {
    if (!this._rateLimit) {
      return;
    }

    this._rateLimitTimer ??= setTimeout(() => {
      this._rateLimitTimer = undefined;
      this._rateLimitCount = 0;

      if (this._rateLimitedRequestQueue.length > 0) {
        this._releaseRateLimitedRequestQueue();
      }
    }, 1000);

    this._rateLimitCount += 1;
  }

  private _trackRequest<T>(cacheKey: string): Promise<FetchResponse<T>> | undefined {
    if (this._requestTracker.active.has(cacheKey)) {
      return new Promise((resolve: (response: FetchResponse<T>) => void, reject) => {
        this._setPendingRequest(cacheKey, { reject, resolve });
      });
    }

    this._requestTracker.active.add(cacheKey);
    return;
  }

  get cache(): Core | undefined {
    return this._cache;
  }

  public createShortcut(
    name: string,
    path: string,
    { method, ...otherOptions }: SetRequired<RequestOptions, 'method'> & { responseMode?: 'parsed' },
  ): void {
    if (Reflect.has(this, name)) {
      throw new Error(`Shortcut "${name}" already exists`);
    }

    if (!consts.HTTP_METHODS.includes(method)) {
      throw new Error(`${consts.INVALID_FETCH_METHOD_ERROR} ${method}`);
    }

    // Struggle to type this well
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    (this as unknown as PlainObject)[name] = async (
      { method: requestMethod, ...otherOptionOverrides }: RequestOptions = {},
      context?: Context,
    ): Promise<Response> => {
      const options = mergeDeep(otherOptions, otherOptionOverrides);
      const resolvedMethod = requestMethod ?? method;

      if (resolvedMethod === consts.GET_METHOD) {
        return this.get(path, options, context);
      }

      if (resolvedMethod === consts.DELETE_METHOD) {
        return this.delete(path, options, context);
      }

      return this.request(path, { ...options, method: resolvedMethod }, context);
    };
  }

  public delete(
    path: string,
    options?: Omit<RequestOptions, 'method'> & { responseMode?: 'parsed' },
    context?: Context,
  ): Promise<FetchResponse>;
  public delete(path: string, options: Omit<RequestOptions, 'method'>, context?: Context): Promise<Response>;
  public async delete(
    path: string,
    { responseMode, ...options }: Omit<RequestOptions, 'method'> = {},
    context?: Context,
  ): Promise<Response> {
    return this._delete(path, options, context, responseMode === 'raw' ? keepResponse : this._createFetchResponse);
  }

  public get<T>(
    path: string,
    options?: Omit<RequestOptions, 'method'> & { responseMode?: 'parsed' },
    context?: Context,
  ): Promise<FetchResponse<T>>;
  public get(path: string, options: Omit<RequestOptions, 'method'>, context?: Context): Promise<Response>;
  public async get<T>(
    path: string,
    { responseMode, ...options }: Omit<RequestOptions, 'method'> = {},
    context?: Context,
  ): Promise<Response> {
    if (responseMode === 'raw') {
      return this._request(path, { ...options, method: consts.GET_METHOD }, context, keepResponse);
    }

    return this._get(path, options, context, this._createFetchResponse<T>);
  }

  public post(
    path: string,
    options: Omit<SetRequired<RequestOptions, 'body'>, 'method'> & { responseMode?: 'parsed' },
    context?: Context,
  ): Promise<FetchResponse>;
  public post(
    path: string,
    options: Omit<SetRequired<RequestOptions, 'body'>, 'method'>,
    context?: Context,
  ): Promise<Response>;
  public async post(
    path: string,
    { responseMode, ...options }: Omit<SetRequired<RequestOptions, 'body'>, 'method'>,
    context?: Context,
  ): Promise<Response> {
    return this._request(
      path,
      { ...options, method: consts.POST_METHOD },
      context,
      responseMode === 'raw' ? keepResponse : this._createFetchResponse,
    );
  }

  public put(
    path: string,
    options: Omit<SetRequired<RequestOptions, 'body'>, 'method'> & { responseMode?: 'parsed' },
    context?: Context,
  ): Promise<FetchResponse>;
  public put(
    path: string,
    options: Omit<SetRequired<RequestOptions, 'body'>, 'method'>,
    context?: Context,
  ): Promise<Response>;
  public async put(
    path: string,
    { responseMode, ...options }: Omit<SetRequired<RequestOptions, 'body'>, 'method'>,
    context?: Context,
  ): Promise<Response> {
    return this._request(
      path,
      { ...options, method: consts.PUT_METHOD },
      context,
      responseMode === 'raw' ? keepResponse : this._createFetchResponse,
    );
  }

  public request(
    path: string,
    options: SetRequired<RequestOptions, 'method'> & { responseMode?: 'parsed' },
    context?: Context,
  ): Promise<FetchResponse>;
  public request(path: string, options: SetRequired<RequestOptions, 'method'>, context?: Context): Promise<Response>;
  public async request(
    path: string,
    { responseMode, ...options }: SetRequired<RequestOptions, 'method'>,
    context?: Context,
  ): Promise<Response> {
    if (!consts.HTTP_METHODS.includes(options.method)) {
      throw new Error(`${consts.INVALID_FETCH_METHOD_ERROR} ${options.method}`);
    }

    return this._request(path, options, context, responseMode === 'raw' ? keepResponse : this._createFetchResponse);
  }
}

export const createRestClient = <N extends string, LogData extends PlainObject = PlainObject>(
  options: ConstructorOptions<LogData>,
  shortcuts?: Shortcuts,
): Getta & ShortcutProperties<N> => {
  // @ts-expect-error Typing proving too complex without casting.
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
  const getta = new Getta(options) as Getta & ShortcutProperties<N>;

  if (!shortcuts) {
    return getta;
  }

  for (const [key, shortcut] of Object.entries(shortcuts)) {
    getta.createShortcut(key, ...shortcut);
  }

  return getta;
};
