import SwaggerParser from '@apidevtools/swagger-parser';

const spec = await SwaggerParser.validate('docs/openapi.yaml');
console.log('Validated ' + spec.info.title + ' ' + spec.info.version);
