import { describe, expect, it } from '@jest/globals';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as ts from 'typescript';
import { generateOpenApiTypes } from '#generator/generateOpenApiTypes.ts';
import { generateOpenApiClient } from './generateOpenApiClient.ts';

describe('generateOpenApiClient', () => {
  it('When given operations and component schemas, then it generates typed methods that use Getta', () => {
    // Arrange
    const document = {
      components: {
        schemas: {
          Product: { properties: { name: { type: 'string' } }, type: 'object' },
        },
      },
      openapi: '3.0.3',
      paths: {
        '/products/{productId}': {
          get: {
            operationId: 'getProduct',
            parameters: [
              {
                in: 'path',
                name: 'productId',
                required: true,
                schema: { type: 'string' },
              },
              {
                in: 'query',
                name: 'includeDetails',
                schema: { type: 'boolean' },
              },
            ],
            responses: {
              '200': {
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/Product' },
                  },
                },
              },
            },
          },
        },
      },
    };

    // Act
    const generated = generateOpenApiClient(document);

    // Assert
    // The snapshot contains an OpenAPI path placeholder that resembles template interpolation.
    /* eslint-disable unicorn/no-incorrect-template-string-interpolation -- OpenAPI placeholders use braces literally. */
    expect(generated).toMatchInlineSnapshot(`
     "/* eslint-disable */
     import { type Getta, type FetchResponse } from 'getta';
     import type { paths } from './types.ts';

     type __PathParameters<T> = T extends { parameters?: infer P }
       ? P extends { path?: infer V } ? V : {}
       : {};

     type __QueryParameters<T> = T extends { parameters?: infer P }
       ? P extends { query?: infer V } ? V : {}
       : {};

     type __HeaderParameters<T> = T extends { parameters?: infer P }
       ? P extends { header?: infer V } ? NonNullable<V> : {}
       : {};

     type __IsSuccess<S> = S extends number
       ? \`\${S}\` extends \`2\${string}\` ? true : false
       : S extends \`2\${string}\` ? true : false;

     type __ResponseContent<R> = R extends { content: infer C }
       ? C extends Record<string, infer V> ? V : unknown
       : unknown;

     type __Response<T> = T extends { responses: infer R }
       ? { [S in keyof R]: __IsSuccess<S> extends true ? __ResponseContent<R[S]> : never }[keyof R]
       : unknown;

     type __Operation0 = NonNullable<paths["/products/{productId}"]["get"]>;

     export const createApiClient = (client: Getta) => ({
       getProduct: (productId: NonNullable<__PathParameters<__Operation0>["productId"]>, options?: Omit<RequestInit, 'body' | 'headers'> & {
       query?: __QueryParameters<__Operation0>;
       headers?: ( [__HeaderParameters<__Operation0>] extends [never] ? {} : __HeaderParameters<__Operation0> ) & Record<string, string | number | boolean>;
       retry?: boolean;
     }) => {
         const pathParameters = { ["productId"]: productId };
         const path = "/products/{productId}".replace(
         /\\{([^}]+)\\}/gu,
         (_match, name: string) => {
           const value = pathParameters[name as keyof typeof pathParameters];

           if (value === undefined || value === null) {
             throw new Error('Missing path parameter: ' + name);
           }

           return encodeURIComponent(String(value));
         },
       );
         return client.get(path, {
           ...options,
           queryParams: Object.fromEntries(
           Object.entries(options?.query ?? {}).map(([key, value]) => [
             key,
             Array.isArray(value)
               ? value.map(item => String(item))
               : String(value),
           ]),
         ),
           headers: Object.fromEntries(
             Object.entries(options?.headers ?? {})
               .filter(([_key]) => true)
               .map(([key, value]) => [key, String(value)]),
           ),
           
         }) as Promise<FetchResponse<__Response<__Operation0>>>;
       },
     });
     "
    `);
    /* eslint-enable unicorn/no-incorrect-template-string-interpolation */
  });

  it('When generated methods receive parameters and JSON bodies, then their options type-check without Fetch type conflicts', async () => {
    // Arrange
    const directory = await mkdtemp(join(tmpdir(), 'getta-generator-'));

    const document = {
      openapi: '3.0.3',
      paths: {
        '/products/{productId}': {
          get: {
            operationId: 'getProduct',
            parameters: [
              {
                in: 'path',
                name: 'productId',
                required: true,
                schema: { type: 'string' },
              },
            ],
            responses: { '200': { description: 'OK' } },
          },
        },
      },
    };

    const bodySchema = {
      properties: { name: { type: 'string' } },
      required: ['name'],
      type: 'object',
    };

    const documentWithBodies = {
      ...document,
      paths: {
        ...document.paths,
        '/products': {
          post: {
            operationId: 'createProduct',
            parameters: [
              { in: 'header', name: 'x-attempt', schema: { type: 'number' } },
              { in: 'header', name: 'x-preview', schema: { type: 'boolean' } },
            ],
            requestBody: { content: { 'application/json': { schema: bodySchema } }, required: true },
            responses: { '201': { description: 'Created' } },
          },
        },
        '/search': {
          post: {
            operationId: 'searchProducts',
            requestBody: { content: { 'application/json': { schema: bodySchema } } },
            responses: { '200': { description: 'OK' } },
          },
        },
      },
    };

    const generatedClientPath = join(directory, 'client.ts');
    const generatedTypesPath = join(directory, 'types.ts');
    const usagePath = join(directory, 'usage.ts');
    const gettaTypesPath = join(directory, 'getta.d.ts');

    try {
      await writeFile(generatedClientPath, generateOpenApiClient(documentWithBodies));
      await writeFile(generatedTypesPath, await generateOpenApiTypes(documentWithBodies));

      await writeFile(
        usagePath,
        [
          "import { createApiClient } from './client';",
          "declare const client: import('getta').Getta;",
          'const getta = createApiClient(client);',
          "void getta.getProduct('123', { headers: { 'x-extra': true }, retry: false });",
          "void getta.createProduct({ body: { name: 'Product' }, headers: { 'x-attempt': 1, 'x-preview': true }, cache: 'no-store' });",
          "void getta.searchProducts({ body: { name: 'Product' } });",
          'void getta.searchProducts();',
          'void getta.searchProducts({ retry: false });',
          '// @ts-expect-error The retry option must be boolean.',
          "void getta.searchProducts({ retry: 'no' });",
          '// @ts-expect-error Declared header types remain constrained by the schema.',
          "void getta.createProduct({ body: { name: 'Product' }, headers: { 'x-attempt': 'invalid' } });",
          '// @ts-expect-error A required JSON body cannot be omitted.',
          'void getta.createProduct();',
          '// @ts-expect-error Required JSON properties cannot be omitted.',
          'void getta.createProduct({ body: {} });',
          '// @ts-expect-error JSON properties retain their schema types.',
          'void getta.createProduct({ body: { name: 123 } });',
          '// @ts-expect-error Optional bodies retain their schema types when provided.',
          'void getta.searchProducts({ body: { name: 123 } });',

          '// @ts-expect-error A product ID is required.',
          'void getta.getProduct();',
          '',
        ].join('\n'),
      );

      await writeFile(
        gettaTypesPath,
        [
          "declare module 'getta' {",
          '  export interface Getta {',
          '    request(path: string, options?: RequestInit & { queryParams?: Record<string, string> }): Promise<FetchResponse>;',
          '    get(path: string, options?: { headers?: Record<string, string>; queryParams?: Record<string, string> }): Promise<FetchResponse>;',
          '  }',
          '  export interface FetchResponse<T = unknown> { data: T; }',
          '}',
          '',
        ].join('\n'),
      );

      // Act
      const program = ts.createProgram([generatedClientPath, usagePath, gettaTypesPath], {
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        noEmit: true,
        noUnusedLocals: true,
        noUnusedParameters: true,
        strict: true,
        target: ts.ScriptTarget.ES2022,
      });

      const diagnostics = ts
        .getPreEmitDiagnostics(program)
        .map(diagnostic => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));

      // Assert
      expect(diagnostics).toEqual([]);
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });

  it('When an operation has a request body, then it generates a typed JSON body argument', () => {
    // Arrange
    const document = {
      openapi: '3.1.0',
      paths: {
        '/products': {
          post: {
            operationId: 'createProduct',
            requestBody: {
              content: {
                'application/json': {
                  schema: {
                    properties: { name: { type: 'string' } },
                    required: ['name'],
                    type: 'object',
                  },
                },
              },
              required: true,
            },
            responses: { '201': { description: 'Created' } },
          },
        },
      },
    };

    // Act
    const generated = generateOpenApiClient(document);

    // Assert
    expect(generated).toMatchInlineSnapshot(`
     "/* eslint-disable */
     import { type Getta, type FetchResponse } from 'getta';
     import type { paths } from './types.ts';

     type __HeaderParameters<T> = T extends { parameters?: infer P }
       ? P extends { header?: infer V } ? NonNullable<V> : {}
       : {};

     type __RequestBody<T> = T extends { requestBody?: { content: infer C } }
       ? C extends { 'application/json': infer J } ? J
         : C extends { 'multipart/form-data': infer M } ? M
         : C extends Record<string, infer V> ? V
         : never
       : never;

     type __IsSuccess<S> = S extends number
       ? \`\${S}\` extends \`2\${string}\` ? true : false
       : S extends \`2\${string}\` ? true : false;

     type __ResponseContent<R> = R extends { content: infer C }
       ? C extends Record<string, infer V> ? V : unknown
       : unknown;

     type __Response<T> = T extends { responses: infer R }
       ? { [S in keyof R]: __IsSuccess<S> extends true ? __ResponseContent<R[S]> : never }[keyof R]
       : unknown;

     type __Operation0 = NonNullable<paths["/products"]["post"]>;

     export const createApiClient = (client: Getta) => ({
       createProduct: (options: Omit<RequestInit, 'body' | 'headers'> & {
       headers?: ( [__HeaderParameters<__Operation0>] extends [never] ? {} : __HeaderParameters<__Operation0> ) & Record<string, string | number | boolean>;
       body: __RequestBody<__Operation0>;
       retry?: boolean;
     }) => {
         const path = "/products";
         return client.request(path, {
           ...options,
           method: "post",
           queryParams: {},
           headers: Object.fromEntries(
             Object.entries(options?.headers ?? {})
               .filter(([_key]) => true)
               .map(([key, value]) => [key, String(value)]),
           ),
           body: options?.body === undefined ? undefined : JSON.stringify(options.body),
         }) as Promise<FetchResponse<__Response<__Operation0>>>;
       },
     });
     "
    `);
  });

  it.each([
    {
      expectedHelpers: ['__HeaderParameters', '__IsSuccess', '__ResponseContent', '__Response'],
      name: 'an operation without parameters or a body',
      paths: { '/items': { get: { responses: { '200': { description: 'OK' } } } } },
    },
    {
      expectedHelpers: ['__PathParameters', '__HeaderParameters', '__IsSuccess', '__ResponseContent', '__Response'],
      name: 'path parameters',
      paths: {
        '/items/{id}': {
          get: {
            parameters: [{ in: 'path', name: 'id', required: true, schema: { type: 'string' } }],
            responses: { '200': { description: 'OK' } },
          },
        },
      },
    },
    {
      expectedHelpers: ['__QueryParameters', '__HeaderParameters', '__IsSuccess', '__ResponseContent', '__Response'],
      name: 'inherited query parameters',
      paths: {
        '/items': {
          get: { responses: { '200': { description: 'OK' } } },
          parameters: [{ in: 'query', name: 'search', schema: { type: 'string' } }],
        },
      },
    },
    {
      expectedHelpers: ['__HeaderParameters', '__RequestBody', '__IsSuccess', '__ResponseContent', '__Response'],
      name: 'an optional JSON body',
      paths: {
        '/items': {
          post: {
            requestBody: { content: { 'application/json': { schema: { type: 'object' } } } },
            responses: { '200': { description: 'OK' } },
          },
        },
      },
    },
    {
      expectedHelpers: ['__HeaderParameters', '__RequestBody', '__IsSuccess', '__ResponseContent', '__Response'],
      name: 'a multipart body',
      paths: {
        '/items': {
          post: {
            requestBody: {
              content: {
                'multipart/form-data': {
                  schema: { properties: { title: { type: 'string' } }, type: 'object' },
                },
              },
            },
            responses: { '200': { description: 'OK' } },
          },
        },
      },
    },
    { expectedHelpers: [], name: 'no operations', paths: {} },
  ])(
    'When the document contains $name, then only required helpers are emitted and unused checks pass',
    async ({ expectedHelpers, paths }) => {
      // Arrange
      const document = { openapi: '3.0.3', paths };
      const directory = await mkdtemp(join(tmpdir(), 'getta-required-helpers-'));
      const clientPath = join(directory, 'client.ts');
      const typesPath = join(directory, 'types.ts');
      const gettaPath = join(directory, 'getta.d.ts');

      try {
        // Act
        const source = generateOpenApiClient(document);
        await writeFile(clientPath, source);
        await writeFile(typesPath, await generateOpenApiTypes(document));

        await writeFile(
          gettaPath,
          [
            "declare module 'getta' {",
            '  export interface Getta {',
            '    get(path: string, options?: unknown): Promise<FetchResponse>;',
            '    request(path: string, options?: unknown): Promise<FetchResponse>;',
            '  }',
            '  export interface FetchResponse<T = unknown> { data: T; }',
            '}',
          ].join('\n'),
        );

        const program = ts.createProgram([clientPath, typesPath, gettaPath], {
          module: ts.ModuleKind.ESNext,
          moduleResolution: ts.ModuleResolutionKind.Bundler,
          noEmit: true,
          noUnusedLocals: true,
          noUnusedParameters: true,
          strict: true,
          target: ts.ScriptTarget.ES2022,
        });

        const diagnostics = ts
          .getPreEmitDiagnostics(program)
          .map(diagnostic => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));

        const helpers = source
          .matchAll(/^type (__\w+)<[A-Z]/gmu)
          .map(match => match[1])
          .toArray();

        // Assert
        expect(helpers).toEqual(expectedHelpers);
        expect(diagnostics).toEqual([]);
      } finally {
        await rm(directory, { force: true, recursive: true });
      }
    },
  );

  it('When the document is not OpenAPI 3.x, then it throws a useful error', () => {
    // Arrange
    const document = { openapi: '2.0', paths: {} };

    // Act
    const generate = () => generateOpenApiClient(document);

    // Assert
    expect(generate).toThrow('Expected an OpenAPI 3.x document.');
  });
});
