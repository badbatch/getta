import { type Core } from '@cachemap/core';
import { type SetRequired } from 'type-fest';

export type HeadersFactory = () => Record<string, string>;

export interface ConstructorOptions<D extends PlainObject = PlainObject> {
  /**
   * The base path of the url for all requests made from
   * an instance of the rest client, i.e. https://www.example.com/api.
   */
  basePath: string;
  /**
   * An optional callback to pass each response body through after
   * it has been parsed by the stream reader.
   */
  bodyParser?: Func;
  /**
   * An instance of the @cachemap/core cache for caching responses
   * against the request. Caching is only enabled on GET requests.
   * For more info on @cachemap/core see https://github.com/badbatch/cachemap.
   */
  cache?: Core;
  /**
   * Enables conditional requests with If-None-Match header.
   * Default is true
   */
  enableConditionalRequests?: boolean;
  /**
   * The Fetch API cache mode to use unless overridden for an individual request.
   */
  fetchCache?: RequestCache;
  /**
   * How long to wait for a request to respond before timing out
   * and returning an error.
   * Default is 5000
   */
  fetchTimeout?: number;
  /**
   * Default headers, or a synchronous factory evaluated once per logical request.
   * Per-request headers override these defaults, regardless of header-name casing.
   */
  headers?: Record<string, string> | HeadersFactory;
  /**
   * Log function to pass rest client logs to a logger.
   */
  log?: Log<D>;
  /**
   * The maximum number of times a request can redirect before
   * the rest client returns an error.
   * Default is 5
   */
  maxRedirects?: number;
  /**
   * The maximum number of times a request can retry before
   * the rest client returns an error.
   * Default is 3
   */
  maxRetries?: number;
  /**
   * An optional path template regex that can be used to clean up
   * the template url.
   * Default is /({\w+\?})/g
   */
  optionalPathTemplateRegExp?: RegExp;
  /**
   * A callback that takes the path template, the data to be injected into
   * the template, and the path template regex, and returns the templated url.
   * There is a default template callback that will cater to most needs.
   */
  pathTemplateCallback?: PathTemplateCallback;
  /**
   * A regex to tell the rest client where to inject data into the
   * template. There is a default one that will cater to most needs.
   */
  pathTemplateRegExp?: RegExp;
  /**
   * The performance module to use for recording request
   * durations.
   */
  performance: Performance;
  /**
   * Any query params to attach to every request.
   */
  queryParams?: SearchParams;
  /**
   * Whether to enable the rate limit feature.
   */
  rateLimit?: boolean;
  /**
   * How many requests per second to throttle the rest client.
   * Default is 50
   */
  rateLimitPerSecond?: number;
  /**
   * How many milliseconds to wait before retrying a request.
   * Default is 100
   */
  requestRetryWait?: number;
  /**
   * The stream reader to use when parsing the response body.
   * Default is 'json'
   */
  streamReader?: StreamReader;
}

export type Context<T extends PlainObject = PlainObject> = T;

export type HttpMethod = 'get' | 'post' | 'put' | 'delete' | 'patch' | 'head' | 'options';

export interface FetchOptions {
  body?: BodyInit | null;
  cache?: RequestCache;
  headers: Record<string, string>;
  method: HttpMethod;
  redirect?: RequestRedirect;
  redirectCount?: number;
  retry?: boolean;
  retryCount?: number;
  signal?: AbortSignal | null;
}

export interface FetchResponse<Resource = unknown> extends ResponseData<Resource>, Response {}

export interface FetchRedirectHandlerOptions extends FetchOptions {
  status: number;
}

export type Func = (...args: unknown[]) => unknown;

export interface LogDataContext {
  fetchMethod?: HttpMethod;
  fetchRedirects?: number;
  fetchResponseHeaders?: Record<string, string>;
  fetchResponseStatus?: number;
  fetchRetries?: number;
  fetchUrl: string;
  logEntryName: string;
}

export type LogDataStats = {
  duration?: number;
  endTime?: number;
  startTime?: number;
};

export interface LogData<Cxt extends PlainObject = PlainObject> {
  context: LogDataContext & Cxt;
  data?: unknown;
  error?: Error;
  stats?: LogDataStats;
}

export type Log<T extends PlainObject = PlainObject> = (message: string, data: LogData<T>) => void;

export type MetadataExtensions = {
  etag?: string;
  responseHeaders?: Record<string, string>;
  status?: number;
  statusText?: string;
};

export type PathTemplateCallback = (path: string, data: Record<string, string>, pathTemplateRegExp: RegExp) => string;

export type PendingRequestResolver<Resource = unknown> = {
  bivarianceHack(value: FetchResponse<Resource>): void;
}['bivarianceHack'];

export interface PendingRequestResolvers<Resource = unknown> {
  reject: (error: Error) => void;
  resolve: PendingRequestResolver<Resource>;
}

export interface Performance {
  now(): number;
}

export type PlainObject = Record<string, unknown>;

export type QueuedRequest<T> = [
  (value: FetchResponse<T>) => void,
  (value: unknown) => void,
  () => Promise<FetchResponse<T>>,
];

export interface RequestOptions extends RequestInit {
  /**
   * Any headers to attach to the request.
   */
  headers?: Record<string, string>;
  /**
   * The fetch method.
   */
  method?: HttpMethod;
  /**
   * Data to be injected into the path template.
   */
  pathTemplateData?: Record<string, string>;
  /**
   * Any query params to attach to the request.
   */
  queryParams?: Record<string, string | string[]>;
  /**
   * Return the native response without reading or sharing its body.
   */
  responseMode?: 'parsed' | 'raw';
  /**
   * Set to false to return the first server error response without retrying.
   * Defaults to true.
   */
  retry?: boolean;
}

export type RequestQueue<T> = QueuedRequest<T>[];

export interface ResponseData<Resource = unknown> {
  data: Resource;
}

export interface RequestTracker {
  active: Set<string>;
  pending: Map<string, PendingRequestResolvers[]>;
}

export type SearchParams =
  | Record<string, string | string[]>
  | ((endpoint: string, extraSearchParams?: Record<string, string | string[]>) => Record<string, string | string[]>);

export type ShortcutProperties<T extends string | number> = Record<
  T,
  {
    <Resource = PlainObject>(
      options?: RequestOptions & { responseMode?: 'parsed' },
      context?: Context,
    ): Promise<FetchResponse<Resource>>;
    (options: RequestOptions, context?: Context): Promise<Response>;
  }
>;

export type Shortcuts = Record<string, [string, SetRequired<RequestOptions, 'method'> & { responseMode?: 'parsed' }]>;

export type StreamReader = 'arrayBuffer' | 'blob' | 'formData' | 'json' | 'text';
