import {
  GrpcObject,
  loadPackageDefinition,
  ServiceClientConstructor,
} from '@grpc/grpc-js';
import { fromJSON, MessageTypeDefinition, Options } from '@grpc/proto-loader';
import milvusProtoJson from '../proto-json/milvus';

export const LOADER_OPTIONS = {
  keepCase: true,
  longs: String,
  enums: String,
  defaults: true,
  oneofs: true,
};

export function loadDefinition(options: Options) {
  return fromJSON(milvusProtoJson as Parameters<typeof fromJSON>[0], options);
}

export function lookupService(
  grpc: GrpcObject,
  name: string
): ServiceClientConstructor {
  const service = name.split('.').reduce((obj, key) => obj[key], grpc as any);
  // Avoid checking class names, which minifiers can change.
  if (typeof service !== 'function' || !service.service) {
    throw new Error(`Unable to load service: ${name}`);
  }
  return service;
}

// The service methods and the three messages embedded in bytes fields must
// use the same descriptors. Keep loader options local to the client.
export function loadProtocol(options: Options) {
  const definition = loadDefinition(options);
  const grpc = loadPackageDefinition(definition);
  const serializer = (name: string) =>
    (definition[name] as MessageTypeDefinition<object, object>).serialize;

  return {
    milvus: lookupService(grpc, 'milvus.proto.milvus.MilvusService'),
    telemetry: lookupService(
      grpc,
      'milvus.proto.milvus.ClientTelemetryService'
    ),
    collectionSchema: serializer('milvus.proto.schema.CollectionSchema'),
    fieldSchema: serializer('milvus.proto.schema.FieldSchema'),
    placeholderGroup: serializer('milvus.proto.common.PlaceholderGroup'),
  };
}
