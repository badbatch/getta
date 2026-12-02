import openapiTS, { astToString, stringToAST, tsNullable } from 'openapi-typescript';
import { type TypeAliasDeclaration } from 'typescript';
import { isOpenApiDocument } from '#generator/helpers/isOpenApiDocument.ts';

export const generateOpenApiTypes = async (input: unknown): Promise<string> => {
  if (!isOpenApiDocument(input)) {
    throw new Error('Expected an OpenAPI 3.x document.');
  }

  // Preserve string assignability in generated schema types and let the multipart client
  // distinguish binary fields from ordinary strings, including through schema references.
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
  const binary = (stringToAST('type Binary = string & { readonly __gettaBinary?: true };')[0] as TypeAliasDeclaration)
    .type;

  const ast = await openapiTS(input, {
    transform: schema => {
      if (schema.type === 'string' && schema.format === 'binary') {
        return schema.nullable ? tsNullable([binary]) : binary;
      }

      return;
    },
  });

  return `/*eslint-disable*/\n${astToString(ast)}`;
};
