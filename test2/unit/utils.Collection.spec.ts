import path from 'path';
import protobuf from 'protobufjs';
import { status as grpcStatus } from '@grpc/grpc-js';
import {
  CreateCollectionWithFieldsReq,
  formatCollectionSchema,
  formatFieldSchema,
  DataType,
  DEFAULT_DB,
  ErrorCode,
  ERROR_REASONS,
  FunctionType,
  getGRPCService,
  IndexType,
  LOADER_OPTIONS,
  MilvusClient,
  ResStatus,
} from '../../milvus';

type RpcCallback = (error: any, response?: any) => void;

const legacyRoot = protobuf.loadSync(
  path.resolve(__dirname, '../../proto/proto/milvus.proto')
);
const legacyFieldType = legacyRoot.lookupType(
  'milvus.proto.schema.FieldSchema'
);

const COLLECTION_NAME = 'schema_alter_collection';

const successStatus: ResStatus = {
  error_code: ErrorCode.SUCCESS,
  reason: '',
  code: 0,
  extra_info: {},
  retriable: false,
  detail: '',
};

const failedStatus: ResStatus = {
  error_code: ErrorCode.UnexpectedError,
  reason: 'schema alteration failed',
  code: 1,
  extra_info: {},
  retriable: false,
  detail: '',
};

const externalCollectionAlterUnsupportedStatus: ResStatus = {
  error_code: ErrorCode.IllegalArgument,
  reason:
    'alter collection schema operation is not supported for external collection schema_alter_collection',
  code: 1100,
  extra_info: { is_input_error: 'true' },
  retriable: false,
  detail:
    'alter collection schema operation is not supported for external collection schema_alter_collection',
};

const respondWith =
  (response: any) =>
  (...args: any[]) => {
    const callback = args[args.length - 1] as RpcCallback;
    callback(null, response);
  };

const failWith =
  (error: any) =>
  (...args: any[]) => {
    const callback = args[args.length - 1] as RpcCallback;
    callback(error);
  };

const createTestClient = () => {
  const rpcClient = {
    CreateCollection: jest.fn(),
    AlterCollectionSchema: jest.fn(),
    AddCollectionField: jest.fn(),
    AddCollectionFunction: jest.fn(),
    DropCollectionFunction: jest.fn(),
    DropCollection: jest.fn(),
    DescribeCollection: jest.fn(),
    GetCollectionStatistics: jest.fn(),
    GetExportSnapshotState: jest.fn(),
  };
  const channelPool = {
    acquire: jest.fn().mockResolvedValue(rpcClient),
    release: jest.fn(),
  };
  const client = new MilvusClient({
    address: 'localhost:19530',
    __SKIP_CONNECT__: true,
  });
  (client as any).channelPool = channelPool;

  return { client, rpcClient, channelPool };
};

const cacheKey = (dbName = DEFAULT_DB) => `${dbName}:${COLLECTION_NAME}`;

const seedCollectionCache = (client: MilvusClient, dbName = DEFAULT_DB) => {
  const cache = (client as any).collectionInfoCache;
  cache.set(cacheKey(dbName), { cached: true });
  return cache;
};

const bm25Function = {
  name: 'bm25_function',
  type: FunctionType.BM25,
  input_field_names: ['text'],
  output_field_names: ['sparse_vector'],
  params: { analyzer: 'standard' },
};

describe('portable snapshot requests', () => {
  it('rejects missing request objects before acquiring a channel', async () => {
    const { client, channelPool } = createTestClient();
    await expect(
      client.getExportSnapshotState(undefined as any)
    ).rejects.toThrow('The `job_id` property is missing.');
    await expect(
      client.restoreExternalSnapshot(undefined as any)
    ).rejects.toThrow('The `target_collection_name` property is missing.');
    expect(channelPool.acquire).not.toHaveBeenCalled();
  });

  it('passes the decimal export job ID and explicit deadline to gRPC', async () => {
    const { client, rpcClient } = createTestClient();
    const jobId = '470549153632548307';
    const response = { status: successStatus, info: { job_id: jobId } };
    rpcClient.GetExportSnapshotState.mockImplementation(respondWith(response));

    const timeout = 2000;
    const start = Date.now();
    await expect(
      client.getExportSnapshotState({ job_id: jobId, timeout })
    ).resolves.toEqual(response);

    const [request, { deadline }] =
      rpcClient.GetExportSnapshotState.mock.calls[0];
    expect(request.job_id).toBe(jobId);
    expect(deadline.getTime()).toBeGreaterThanOrEqual(start + timeout);
    expect(deadline.getTime()).toBeLessThanOrEqual(Date.now() + timeout);
  });
});

describe('collection schema serialization', () => {
  it.each([true, false])(
    'preserves schema bytes with StructArray nullable=%s',
    async nullable => {
      const { client, rpcClient } = createTestClient();
      rpcClient.CreateCollection.mockImplementation(respondWith(successStatus));
      const request: CreateCollectionWithFieldsReq = {
        collection_name: COLLECTION_NAME,
        enable_dynamic_field: true,
        file_resource_ids: ['9007199254740993'],
        fields: [
          {
            name: 'id',
            data_type: 'Int64',
            is_primary_key: true,
            autoID: true,
          },
          {
            name: 'text',
            data_type: DataType.VarChar,
            max_length: 128,
            enable_analyzer: true,
          },
          { name: 'sparse_vector', data_type: DataType.SparseFloatVector },
          { name: 'visible', data_type: 'Bool', default_value: false },
          {
            name: 'items',
            data_type: 'Array',
            element_type: 'Struct',
            max_capacity: 6,
            nullable,
            fields: [
              {
                name: 'caption',
                data_type: 'VarChar',
                max_length: 15,
                nullable: true,
              },
              { name: 'v', data_type: DataType.FloatVector, dim: 4 },
              {
                name: 'tags',
                data_type: 'Array',
                element_type: 'VarChar',
                type_params: { max_capacity: '4', max_length: '32' },
                element_nullable: true,
              },
            ],
          },
        ],
        functions: [bm25Function],
      };
      await client.createCollection(request);
      const collection = legacyRoot.lookupType(
        'milvus.proto.schema.CollectionSchema'
      );
      const expected = formatCollectionSchema(request, {
        fieldSchemaType: legacyFieldType,
        functionSchemaType: legacyRoot.lookupType(
          'milvus.proto.schema.FunctionSchema'
        ),
        structArrayFieldSchemaType: legacyRoot.lookupType(
          'milvus.proto.schema.StructArrayFieldSchema'
        ),
      });
      expect(rpcClient.CreateCollection.mock.calls[0][0].schema).toEqual(
        collection.encode(collection.create(expected)).finish()
      );
    }
  );
});

describe('collection schema alteration', () => {
  describe('addCollectionField', () => {
    it.each([false, true])(
      'preserves the sub-field schema in legacy fallback (Array=%s)',
      async array => {
        const { client, rpcClient } = createTestClient();
        rpcClient.AlterCollectionSchema.mockImplementation(
          failWith({ code: grpcStatus.UNIMPLEMENTED })
        );
        rpcClient.AddCollectionField.mockImplementation(
          respondWith(successStatus)
        );
        await client.addCollectionField({
          collection_name: COLLECTION_NAME,
          field: array
            ? {
                name: 'items[extra]',
                data_type: DataType.Array,
                element_type: DataType.VarChar,
                max_capacity: 8,
                max_length: 64,
                nullable: true,
                element_nullable: true,
              }
            : {
                name: 'items[extra]',
                data_type: DataType.Int64,
                nullable: true,
              },
        });
        const schema = legacyFieldType.toObject(
          legacyFieldType.decode(
            rpcClient.AddCollectionField.mock.calls[0][0].schema
          )
        );
        expect(schema).toMatchObject({
          name: 'items[extra]',
          dataType: DataType.Array,
          elementType: array ? DataType.Array : DataType.Int64,
          nullable: false,
          elementNullable: true,
        });
        expect(schema.typeParams || []).toEqual([]);
        if (array) {
          expect(schema.typeSchema).toMatchObject({
            nullable: false,
            arrayElement: {
              nullable: true,
              typeParams: [{ key: 'max_capacity', value: '8' }],
              arrayElement: {
                leafType: DataType.VarChar,
                nullable: true,
                typeParams: [{ key: 'max_length', value: '64' }],
              },
            },
          });
        } else {
          expect(schema.typeSchema).toBeUndefined();
        }
      }
    );

    it.each([
      { data_type: DataType.Int64 },
      {
        data_type: 'VarChar' as const,
        max_length: 64,
        external_field: 'source_items[extra]',
      },
      { data_type: DataType.FloatVector, dim: 8 },
      {
        data_type: 'Array' as const,
        element_type: 'VarChar' as const,
        type_params: { max_capacity: 8, max_length: 64 },
        element_nullable: true,
      },
    ])('encodes an added StructArray sub-field: %j', async definition => {
      const { client, rpcClient } = createTestClient();
      rpcClient.AlterCollectionSchema.mockImplementation(
        respondWith({ alter_status: successStatus })
      );
      const cache = seedCollectionCache(client, 'db1');
      const field = { ...definition, name: 'items[extra]', nullable: true };
      const original = JSON.parse(JSON.stringify(field));

      expect(
        await client.addCollectionField({
          collection_name: COLLECTION_NAME,
          db_name: 'db1',
          field,
        })
      ).toEqual(successStatus);

      const request = rpcClient.AlterCollectionSchema.mock.calls[0][0];
      const service = getGRPCService(
        { serviceName: 'milvus.proto.milvus.MilvusService' },
        LOADER_OPTIONS
      ) as any;
      const method = service.service.AlterCollectionSchema;
      const decoded = method.requestDeserialize(
        method.requestSerialize(request)
      );
      const schema = decoded.action.add_request.field_infos[0].field_schema;
      expect(decoded.db_name).toBe('db1');
      expect(schema).toMatchObject({
        name: 'items[extra]',
        data_type:
          definition.data_type === DataType.FloatVector
            ? 'ArrayOfVector'
            : 'Array',
        element_type:
          typeof definition.data_type === 'string'
            ? definition.data_type
            : DataType[definition.data_type],
        nullable: false,
        element_nullable: true,
      });
      if ('external_field' in definition) {
        expect(schema.external_field).toBe(definition.external_field);
      }
      if (definition.data_type === 'Array') {
        expect(schema.type_params).toEqual([]);
        expect(schema.type_schema).toMatchObject({
          nullable: false,
          type_params: [],
          array_element: {
            nullable: true,
            type_params: [{ key: 'max_capacity', value: '8' }],
            array_element: {
              leaf_type: 'VarChar',
              nullable: true,
              type_params: [{ key: 'max_length', value: '64' }],
            },
          },
        });
      } else if (definition.data_type === 'VarChar') {
        expect(schema.type_params).toContainEqual({
          key: 'max_length',
          value: '64',
        });
      } else if (definition.data_type === DataType.FloatVector) {
        expect(schema.type_params).toContainEqual({ key: 'dim', value: '8' });
      }
      expect(field).toEqual(original);
      expect(cache.has(cacheKey('db1'))).toBe(false);
      expect(rpcClient.AddCollectionField).not.toHaveBeenCalled();
    });

    it.each([undefined, false])(
      'rejects a sub-field with nullable=%s before an RPC',
      async nullable => {
        const { client, channelPool, rpcClient } = createTestClient();
        rpcClient.AlterCollectionSchema.mockImplementation(
          respondWith({ alter_status: successStatus })
        );
        await expect(
          client.addCollectionField({
            collection_name: COLLECTION_NAME,
            field: {
              name: 'items[score]',
              data_type: DataType.Int64,
              nullable,
              element_nullable: true,
            },
          })
        ).rejects.toThrow('Adding a struct sub-field requires nullable=true.');
        expect(channelPool.acquire).not.toHaveBeenCalled();
      }
    );

    it.each([
      'items[]',
      'items[score',
      'items[score][nested]',
      '[score]',
      'items[score]extra',
    ])('rejects malformed sub-field path %s before an RPC', async name => {
      const { client, channelPool, rpcClient } = createTestClient();
      rpcClient.AlterCollectionSchema.mockImplementation(
        respondWith({ alter_status: successStatus })
      );
      await expect(
        client.addCollectionField({
          collection_name: COLLECTION_NAME,
          field: { name, data_type: DataType.Int64, nullable: true },
        })
      ).rejects.toThrow(`Invalid struct sub-field path: ${name}`);
      expect(channelPool.acquire).not.toHaveBeenCalled();
    });

    it('uses AlterCollectionSchema and evicts the schema cache on success', async () => {
      const { client, rpcClient } = createTestClient();
      rpcClient.AlterCollectionSchema.mockImplementation(
        respondWith({ alter_status: successStatus })
      );
      const cache = seedCollectionCache(client, 'db1');

      const result = await client.addCollectionField({
        collection_name: COLLECTION_NAME,
        db_name: 'db1',
        client_request_id: '11111111111111111111111111111111',
        field: {
          name: 'age',
          data_type: DataType.Int64,
          nullable: true,
          default_value: 42,
        },
      });

      expect(result).toEqual(successStatus);
      expect(rpcClient.AlterCollectionSchema).toHaveBeenCalledTimes(1);
      expect(rpcClient.AddCollectionField).not.toHaveBeenCalled();
      const alterRequest = rpcClient.AlterCollectionSchema.mock.calls[0][0];
      expect(alterRequest).toEqual(
        expect.objectContaining({
          collection_name: COLLECTION_NAME,
          db_name: 'db1',
          action: {
            add_request: {
              field_infos: [
                {
                  field_schema: expect.objectContaining({
                    name: 'age',
                    data_type: DataType.Int64,
                    nullable: true,
                    default_value: { long_data: 42 },
                  }),
                },
              ],
            },
          },
        })
      );
      const service = getGRPCService(
        { serviceName: 'milvus.proto.milvus.MilvusService' },
        LOADER_OPTIONS
      ) as any;
      const alterMethod = service.service.AlterCollectionSchema;
      const serializedRequest = alterMethod.requestDeserialize(
        alterMethod.requestSerialize(alterRequest)
      );
      expect(
        serializedRequest.action.add_request.field_infos[0].field_schema
          .default_value
      ).toEqual(expect.objectContaining({ long_data: '42' }));
      expect(
        rpcClient.AlterCollectionSchema.mock.calls[0][1].get(
          'client-request-id'
        )
      ).toEqual(['11111111111111111111111111111111']);
      expect(cache.has(cacheKey('db1'))).toBe(false);
    });

    it('uses the explicit database name consistently for describe and invalidation', async () => {
      const { client, rpcClient } = createTestClient();
      rpcClient.DescribeCollection.mockImplementation(
        respondWith({
          status: successStatus,
          collection_name: COLLECTION_NAME,
          schema: { fields: [], struct_array_fields: [], functions: [] },
        })
      );
      rpcClient.AlterCollectionSchema.mockImplementation(
        respondWith({ alter_status: successStatus })
      );

      await client.describeCollection({
        collection_name: COLLECTION_NAME,
        db_name: 'db1',
        cache: false,
      });
      const cache = (client as any).collectionInfoCache;
      expect(cache.has(cacheKey('db1'))).toBe(true);
      expect(cache.has(cacheKey())).toBe(false);

      await client.addCollectionField({
        collection_name: COLLECTION_NAME,
        db_name: 'db1',
        field: { name: 'age', data_type: DataType.Int64, nullable: true },
      });
      expect(cache.has(cacheKey('db1'))).toBe(false);
    });

    it('falls back to AddCollectionField only for UNIMPLEMENTED', async () => {
      const { client, rpcClient } = createTestClient();
      rpcClient.AlterCollectionSchema.mockImplementation(
        failWith({ code: grpcStatus.UNIMPLEMENTED, details: 'not implemented' })
      );
      rpcClient.AddCollectionField.mockImplementation(
        respondWith(successStatus)
      );
      const cache = seedCollectionCache(client);
      const defaultValue = '2024-01-15T10:30:00Z';
      const field = {
        name: 'event_time',
        data_type: DataType.Timestamptz,
        nullable: true,
        default_value: defaultValue,
      };

      const result = await client.addCollectionField({
        collection_name: COLLECTION_NAME,
        field,
      });

      expect(result).toEqual(successStatus);
      expect(rpcClient.AlterCollectionSchema).toHaveBeenCalledTimes(1);
      expect(rpcClient.AddCollectionField).toHaveBeenCalledTimes(1);
      const legacyRequest = rpcClient.AddCollectionField.mock.calls[0][0];
      expect(legacyRequest).toEqual(
        expect.objectContaining({ collection_name: COLLECTION_NAME })
      );
      // Alter uses explicit defaults. The fallback embeds only the fields
      // supplied to the legacy encoder, even after an unsuccessful alter.
      expect(
        rpcClient.AlterCollectionSchema.mock.calls[0][0].action.add_request
          .field_infos[0].field_schema
      ).toMatchObject({
        description: '',
        element_nullable: false,
        is_dynamic: false,
        state: 0,
      });
      const expected = formatFieldSchema(field, {
        fieldSchemaType: legacyFieldType,
      });
      expect(legacyRequest.schema).toEqual(
        legacyFieldType.encode(expected).finish()
      );
      const decoded = legacyFieldType.toObject(
        legacyFieldType.decode(legacyRequest.schema),
        { longs: String }
      );
      expect(decoded.defaultValue).toEqual({
        timestamptzData: (new Date(defaultValue).getTime() * 1000).toString(),
      });
      expect(field.default_value).toBe(defaultValue);
      expect(cache.has(cacheKey())).toBe(false);
    });

    it.each([undefined, 'raw_posts'])(
      'encodes an added StructArray with parent mapping %s',
      async externalField => {
        const { client, rpcClient } = createTestClient();
        (rpcClient as any).AddCollectionStructField = jest.fn(
          respondWith(successStatus)
        );

        const result = await client.addCollectionField({
          collection_name: COLLECTION_NAME,
          field: {
            name: 'posts',
            external_field: externalField,
            data_type: DataType.Array,
            element_type: DataType.Struct,
            max_capacity: 5,
            nullable: true,
            fields: [
              {
                name: 'post_id',
                data_type: DataType.VarChar,
                max_length: 16,
                nullable: true,
              },
              {
                name: 'tags',
                data_type: DataType.Array,
                element_type: DataType.VarChar,
                max_capacity: 4,
                max_length: 16,
                nullable: true,
              },
            ],
          },
        });

        expect(result).toEqual(successStatus);
        const request = (rpcClient as any).AddCollectionStructField.mock
          .calls[0][0];
        const method = getGRPCService(
          { serviceName: 'milvus.proto.milvus.MilvusService' },
          LOADER_OPTIONS
        ).service.AddCollectionStructField;
        expect(
          method.requestDeserialize(method.requestSerialize(request))
            .struct_array_field_schema.external_field
        ).toBe(externalField ?? '');
        const [postId, tags] = request.struct_array_field_schema.fields;
        expect(postId.type_schema).toBeUndefined();
        expect(postId.element_nullable).toBe(true);
        expect(tags).toEqual(
          expect.objectContaining({
            name: 'tags',
            data_type: DataType.Array,
            element_type: DataType.Array,
            nullable: true,
            element_nullable: true,
            type_schema: {
              nullable: true,
              type_params: [{ key: 'max_capacity', value: '5' }],
              array_element: {
                nullable: true,
                type_params: [{ key: 'max_capacity', value: '4' }],
                array_element: {
                  nullable: false,
                  leaf_type: DataType.VarChar,
                  type_params: [{ key: 'max_length', value: '16' }],
                },
              },
            },
          })
        );
      }
    );

    it('falls back to AddCollectionField when alter schema rejects an external collection', async () => {
      const { client, rpcClient } = createTestClient();
      rpcClient.AlterCollectionSchema.mockImplementation(
        respondWith({ alter_status: externalCollectionAlterUnsupportedStatus })
      );
      rpcClient.AddCollectionField.mockImplementation(
        respondWith(successStatus)
      );
      const cache = seedCollectionCache(client);

      const result = await client.addCollectionField({
        collection_name: COLLECTION_NAME,
        field: {
          name: 'nullable_vector',
          data_type: DataType.FloatVector,
          dim: 8,
          nullable: true,
          external_field: 'external_vector',
        },
      });

      expect(result).toEqual(successStatus);
      expect(rpcClient.AlterCollectionSchema).toHaveBeenCalledTimes(1);
      expect(rpcClient.AddCollectionField).toHaveBeenCalledTimes(1);
      const legacyRequest = rpcClient.AddCollectionField.mock.calls[0][0];
      const decoded = legacyFieldType.toObject(
        legacyFieldType.decode(legacyRequest.schema),
        { longs: String }
      );
      expect(decoded).toEqual(
        expect.objectContaining({
          name: 'nullable_vector',
          dataType: DataType.FloatVector,
          nullable: true,
          externalField: 'external_vector',
        })
      );
      expect(cache.has(cacheKey())).toBe(false);
    });

    it('does not fall back for non-UNIMPLEMENTED transport errors', async () => {
      const { client, rpcClient } = createTestClient();
      const permissionError = {
        code: grpcStatus.PERMISSION_DENIED,
        details: 'permission denied',
      };
      rpcClient.AlterCollectionSchema.mockImplementation(
        failWith(permissionError)
      );
      const cache = seedCollectionCache(client);

      await expect(
        client.addCollectionField({
          collection_name: COLLECTION_NAME,
          field: { name: 'age', data_type: DataType.Int64, nullable: true },
        })
      ).rejects.toBe(permissionError);

      expect(rpcClient.AddCollectionField).not.toHaveBeenCalled();
      expect(cache.has(cacheKey())).toBe(true);
    });

    it('returns AlterCollectionSchema business failures without fallback or cache eviction', async () => {
      const { client, rpcClient } = createTestClient();
      rpcClient.AlterCollectionSchema.mockImplementation(
        respondWith({ alter_status: failedStatus })
      );
      const cache = seedCollectionCache(client);

      const result = await client.addCollectionField({
        collection_name: COLLECTION_NAME,
        field: { name: 'age', data_type: DataType.Int64, nullable: true },
      });

      expect(result).toEqual(failedStatus);
      expect(rpcClient.AddCollectionField).not.toHaveBeenCalled();
      expect(cache.has(cacheKey())).toBe(true);
    });

    it('propagates legacy RPC errors and preserves the cache', async () => {
      const { client, rpcClient } = createTestClient();
      const legacyError = {
        code: grpcStatus.INTERNAL,
        details: 'legacy add field failed',
      };
      rpcClient.AlterCollectionSchema.mockImplementation(
        failWith({ code: grpcStatus.UNIMPLEMENTED })
      );
      rpcClient.AddCollectionField.mockImplementation(failWith(legacyError));
      const cache = seedCollectionCache(client);

      await expect(
        client.addCollectionField({
          collection_name: COLLECTION_NAME,
          field: { name: 'age', data_type: DataType.Int64, nullable: true },
        })
      ).rejects.toBe(legacyError);

      expect(rpcClient.AddCollectionField).toHaveBeenCalledTimes(1);
      expect(cache.has(cacheKey())).toBe(true);
    });

    it.each([DataType.FloatVector, DataType.BinaryVector])(
      'rejects non-nullable vector field type %s before sending an RPC',
      async dataType => {
        const { client, rpcClient } = createTestClient();

        await expect(
          client.addCollectionField({
            collection_name: COLLECTION_NAME,
            field: {
              name: 'vector',
              data_type: dataType,
              dim: 8,
            },
          })
        ).rejects.toThrow(
          ERROR_REASONS.ADD_COLLECTION_FIELD_VECTOR_NULLABLE_REQUIRED
        );

        expect(rpcClient.AlterCollectionSchema).not.toHaveBeenCalled();
        expect(rpcClient.AddCollectionField).not.toHaveBeenCalled();
      }
    );
  });

  describe('dropCollectionField', () => {
    it.each([
      [
        'name',
        { field_name: 'obsolete_field' },
        { field_name: 'obsolete_field' },
      ],
      ['ID', { field_id: '101' }, { field_id: '101' }],
      [
        'ID with an undefined name',
        { field_name: undefined, field_id: '101' },
        { field_id: '101' },
      ],
    ])('drops a field by %s', async (_mode, identifier, dropRequest) => {
      const { client, rpcClient } = createTestClient();
      rpcClient.AlterCollectionSchema.mockImplementation(
        respondWith({ alter_status: successStatus })
      );
      const cache = seedCollectionCache(client);

      const result = await client.dropCollectionField({
        collection_name: COLLECTION_NAME,
        ...identifier,
      } as any);

      expect(result).toEqual(successStatus);
      expect(rpcClient.AlterCollectionSchema.mock.calls[0][0]).toEqual({
        collection_name: COLLECTION_NAME,
        action: { drop_request: dropRequest },
      });
      expect(cache.has(cacheKey())).toBe(false);
    });

    it.each([
      {},
      { field_name: 'field', field_id: 101 },
      { field_name: '' },
      { field_id: 0 },
      { field_id: -1 },
      { field_id: 1.5 },
      { field_id: Number.MAX_SAFE_INTEGER + 1 },
      { field_id: 'not-an-id' },
      { field_id: '9223372036854775808' },
    ])('rejects invalid field identifier %#', async identifier => {
      const { client, rpcClient } = createTestClient();

      await expect(
        client.dropCollectionField({
          collection_name: COLLECTION_NAME,
          ...identifier,
        } as any)
      ).rejects.toThrow(
        ERROR_REASONS.DROP_COLLECTION_FIELD_IDENTIFIER_IS_REQUIRED
      );

      expect(rpcClient.AlterCollectionSchema).not.toHaveBeenCalled();
    });
  });

  describe('function fields', () => {
    it('serializes a BM25 function field and its bound index parameters', async () => {
      const { client, rpcClient } = createTestClient();
      rpcClient.AlterCollectionSchema.mockImplementation(
        respondWith({ alter_status: successStatus })
      );

      const result = await client.addFunctionField({
        collection_name: COLLECTION_NAME,
        field: {
          name: 'sparse_vector',
          data_type: DataType.SparseFloatVector,
          is_function_output: true,
        },
        function: bm25Function,
        index_name: 'sparse_index',
        extra_params: {
          index_type: IndexType.SPARSE_INVERTED_INDEX,
          metric_type: 'BM25',
          params: { inverted_index_algo: 'DAAT_MAXSCORE', bm25_k1: 1.2 },
        },
      });

      expect(result).toEqual(successStatus);
      const addRequest =
        rpcClient.AlterCollectionSchema.mock.calls[0][0].action.add_request;
      expect(addRequest.field_infos[0]).toEqual(
        expect.objectContaining({
          index_name: 'sparse_index',
          field_schema: expect.objectContaining({
            name: 'sparse_vector',
            data_type: DataType.SparseFloatVector,
            is_function_output: true,
          }),
          extra_params: [
            {
              key: 'index_type',
              value: IndexType.SPARSE_INVERTED_INDEX,
            },
            { key: 'metric_type', value: 'BM25' },
            {
              key: 'params',
              value: '{"inverted_index_algo":"DAAT_MAXSCORE","bm25_k1":1.2}',
            },
          ],
        })
      );
      expect(addRequest.func_schema).toEqual([
        expect.objectContaining({
          name: 'bm25_function',
          type: FunctionType.BM25,
          input_field_names: ['text'],
          output_field_names: ['sparse_vector'],
          params: [{ key: 'analyzer', value: 'standard' }],
        }),
      ]);
      expect(addRequest).not.toHaveProperty('do_physical_backfill');
    });

    it('ignores the legacy do_physical_backfill runtime property', async () => {
      const { client, rpcClient } = createTestClient();
      rpcClient.AlterCollectionSchema.mockImplementation(
        respondWith({ alter_status: successStatus })
      );

      await client.addFunctionField({
        collection_name: COLLECTION_NAME,
        field: {
          name: 'sparse_vector',
          data_type: DataType.SparseFloatVector,
        },
        function: bm25Function,
        extra_params: {
          index_type: IndexType.SPARSE_INVERTED_INDEX,
          metric_type: 'BM25',
        },
        do_physical_backfill: true,
      } as any);

      const addRequest =
        rpcClient.AlterCollectionSchema.mock.calls[0][0].action.add_request;
      expect(addRequest).not.toHaveProperty('do_physical_backfill');
    });

    it('serializes a MinHash function field and its bound index parameters', async () => {
      const { client, rpcClient } = createTestClient();
      rpcClient.AlterCollectionSchema.mockImplementation(
        respondWith({ alter_status: successStatus })
      );

      await client.addFunctionField({
        collection_name: COLLECTION_NAME,
        field: {
          name: 'minhash_vector',
          data_type: DataType.BinaryVector,
          dim: 512,
          is_function_output: true,
        },
        function: {
          name: 'minhash_function',
          type: 'MinHash',
          input_field_names: ['text'],
          output_field_names: ['minhash_vector'],
          params: { num_hashes: 16 },
        },
        index_name: 'minhash_index',
        extra_params: {
          index_type: IndexType.MINHASH_LSH,
          metric_type: 'MHJACCARD',
          params: { mh_lsh_band: 4 },
        },
      });

      const addRequest =
        rpcClient.AlterCollectionSchema.mock.calls[0][0].action.add_request;
      expect(addRequest.field_infos[0]).toEqual(
        expect.objectContaining({
          index_name: 'minhash_index',
          field_schema: expect.objectContaining({
            name: 'minhash_vector',
            data_type: DataType.BinaryVector,
          }),
          extra_params: expect.arrayContaining([
            { key: 'index_type', value: IndexType.MINHASH_LSH },
            { key: 'metric_type', value: 'MHJACCARD' },
            { key: 'params', value: '{"mh_lsh_band":4}' },
          ]),
        })
      );
      expect(addRequest.func_schema[0]).toEqual(
        expect.objectContaining({
          name: 'minhash_function',
          type: FunctionType.MINHASH,
          params: [{ key: 'num_hashes', value: '16' }],
        })
      );
    });

    it.each([
      { index_type: IndexType.SPARSE_INVERTED_INDEX, metric_type: 'BM25' },
      JSON.stringify({
        index_type: IndexType.SPARSE_INVERTED_INDEX,
        metric_type: 'BM25',
      }),
    ])('accepts index_type from legacy nested params %#', async params => {
      const { client, rpcClient } = createTestClient();
      rpcClient.AlterCollectionSchema.mockImplementation(
        respondWith({ alter_status: successStatus })
      );

      await client.addFunctionField({
        collection_name: COLLECTION_NAME,
        field: {
          name: 'sparse_vector',
          data_type: DataType.SparseFloatVector,
        },
        function: bm25Function,
        extra_params: { params },
      });

      expect(
        rpcClient.AlterCollectionSchema.mock.calls[0][0].action.add_request
          .field_infos[0].extra_params
      ).toEqual([
        {
          key: 'params',
          value: typeof params === 'string' ? params : JSON.stringify(params),
        },
      ]);
    });

    it('treats an undefined top-level index_type as absent', async () => {
      const { client, rpcClient } = createTestClient();
      rpcClient.AlterCollectionSchema.mockImplementation(
        respondWith({ alter_status: successStatus })
      );

      await client.addFunctionField({
        collection_name: COLLECTION_NAME,
        field: {
          name: 'sparse_vector',
          data_type: DataType.SparseFloatVector,
        },
        function: bm25Function,
        extra_params: {
          index_type: undefined,
          params: {
            index_type: IndexType.SPARSE_INVERTED_INDEX,
            metric_type: 'BM25',
          },
        },
      });

      expect(
        rpcClient.AlterCollectionSchema.mock.calls[0][0].action.add_request
          .field_infos[0].extra_params
      ).toEqual([
        {
          key: 'params',
          value: JSON.stringify({
            index_type: IndexType.SPARSE_INVERTED_INDEX,
            metric_type: 'BM25',
          }),
        },
      ]);
    });

    it.each([
      { index_type: undefined },
      { index_type: '' },
      { params: { metric_type: 'BM25' } },
    ])('rejects missing index_type %#', async extraParams => {
      const { client, rpcClient } = createTestClient();

      await expect(
        client.addFunctionField({
          collection_name: COLLECTION_NAME,
          field: {
            name: 'sparse_vector',
            data_type: DataType.SparseFloatVector,
          },
          function: bm25Function,
          extra_params: extraParams,
        } as any)
      ).rejects.toThrow(
        ERROR_REASONS.ADD_FUNCTION_FIELD_INDEX_TYPE_IS_REQUIRED
      );

      expect(rpcClient.AlterCollectionSchema).not.toHaveBeenCalled();
    });

    it('rejects AUTOINDEX for a bound function-field index', async () => {
      const { client, rpcClient } = createTestClient();

      await expect(
        client.addFunctionField({
          collection_name: COLLECTION_NAME,
          field: {
            name: 'sparse_vector',
            data_type: DataType.SparseFloatVector,
          },
          function: bm25Function,
          extra_params: { index_type: IndexType.AUTOINDEX },
        })
      ).rejects.toThrow(
        ERROR_REASONS.ADD_FUNCTION_FIELD_AUTOINDEX_NOT_SUPPORTED
      );

      expect(rpcClient.AlterCollectionSchema).not.toHaveBeenCalled();
    });

    it.each([
      { index_type: IndexType.SPARSE_WAND },
      JSON.stringify({ metric_type: 'IP' }),
    ])('rejects duplicated nested bound-index params %#', async params => {
      const { client, rpcClient } = createTestClient();

      await expect(
        client.addFunctionField({
          collection_name: COLLECTION_NAME,
          field: {
            name: 'sparse_vector',
            data_type: DataType.SparseFloatVector,
          },
          function: bm25Function,
          extra_params: {
            index_type: IndexType.SPARSE_INVERTED_INDEX,
            metric_type: 'BM25',
            params,
          },
        })
      ).rejects.toThrow(
        ERROR_REASONS.ADD_FUNCTION_FIELD_DUPLICATED_INDEX_PARAM
      );

      expect(rpcClient.AlterCollectionSchema).not.toHaveBeenCalled();
    });

    it('drops a function field with its output fields and indexes', async () => {
      const { client, rpcClient } = createTestClient();
      rpcClient.AlterCollectionSchema.mockImplementation(
        respondWith({ alter_status: successStatus })
      );
      const cache = seedCollectionCache(client);

      const result = await client.dropFunctionField({
        collection_name: COLLECTION_NAME,
        function_name: 'bm25_function',
      });

      expect(result).toEqual(successStatus);
      expect(rpcClient.AlterCollectionSchema.mock.calls[0][0]).toEqual({
        collection_name: COLLECTION_NAME,
        action: {
          drop_request: {
            function_name: 'bm25_function',
            drop_function_output_fields: true,
          },
        },
      });
      expect(cache.has(cacheKey())).toBe(false);
    });
  });

  describe('legacy function APIs', () => {
    it('keeps addCollectionFunction on the legacy RPC', async () => {
      const { client, rpcClient } = createTestClient();
      rpcClient.AddCollectionFunction.mockImplementation(
        respondWith(successStatus)
      );

      const result = await client.addCollectionFunction({
        collection_name: COLLECTION_NAME,
        function: bm25Function,
      });

      expect(result).toEqual(successStatus);
      expect(rpcClient.AddCollectionFunction).toHaveBeenCalledTimes(1);
      expect(rpcClient.AlterCollectionSchema).not.toHaveBeenCalled();
      expect(rpcClient.AddCollectionFunction.mock.calls[0][0]).toEqual({
        collection_name: COLLECTION_NAME,
        functionSchema: expect.objectContaining({
          name: 'bm25_function',
          type: FunctionType.BM25,
        }),
      });
    });

    it('keeps dropCollectionFunction on the legacy RPC', async () => {
      const { client, rpcClient } = createTestClient();
      rpcClient.DropCollectionFunction.mockImplementation(
        respondWith(successStatus)
      );

      const result = await client.dropCollectionFunction({
        collection_name: COLLECTION_NAME,
        function_name: 'bm25_function',
      });

      expect(result).toEqual(successStatus);
      expect(rpcClient.DropCollectionFunction).toHaveBeenCalledTimes(1);
      expect(rpcClient.AlterCollectionSchema).not.toHaveBeenCalled();
      expect(rpcClient.DropCollectionFunction.mock.calls[0][0]).toEqual({
        collection_name: COLLECTION_NAME,
        function_name: 'bm25_function',
      });
    });
  });

  describe('collection statistics', () => {
    it('exposes schema-version backfill progress in data', async () => {
      const { client, rpcClient } = createTestClient();
      rpcClient.GetCollectionStatistics.mockImplementation(
        respondWith({
          status: successStatus,
          stats: [
            { key: 'row_count', value: '3' },
            { key: 'schema_version_consistent_segments', value: '1' },
            { key: 'schema_version_total_segments', value: '2' },
          ],
        })
      );

      const result = await client.getCollectionStatistics({
        collection_name: COLLECTION_NAME,
      });

      expect(result.data).toEqual({
        row_count: '3',
        schema_version_consistent_segments: '1',
        schema_version_total_segments: '2',
      });
    });
  });

  describe('collection cache', () => {
    it('evicts the requested database entry after dropping a collection', async () => {
      const { client, rpcClient } = createTestClient();
      rpcClient.DropCollection.mockImplementation(respondWith(successStatus));
      const cache = seedCollectionCache(client, 'db1');
      cache.set(cacheKey(), { activeDatabaseEntry: true });

      const result = await client.dropCollection({
        collection_name: COLLECTION_NAME,
        db_name: 'db1',
      });

      expect(result).toEqual(successStatus);
      expect(cache.has(cacheKey('db1'))).toBe(false);
      expect(cache.has(cacheKey())).toBe(true);
    });
  });
});

describe('concurrent schema lookups', () => {
  const req = { collection_name: COLLECTION_NAME, cache: true };
  const schema = (id: string) => ({
    collectionID: id,
    status: successStatus,
    collection_name: COLLECTION_NAME,
    schema: { fields: [], struct_array_fields: [], functions: [] },
  });

  it('shares a cold lookup only for compatible cached requests', async () => {
    const { client, rpcClient } = createTestClient();
    const describe = rpcClient.DescribeCollection.mockImplementation(
      respondWith(schema('1'))
    );
    await Promise.all([
      ...Array.from({ length: 32 }, () => client.describeCollection(req)),
      client.describeCollection({ ...req, db_name: 'other' }),
      client.describeCollection({ ...req, cluster_id: 'west' }),
      client.describeCollection({ ...req, timeout: 100 }),
      client.describeCollection({ ...req, client_request_id: 'separate' }),
      client.describeCollection({ ...req, cache: false }),
    ]);
    expect(describe).toHaveBeenCalledTimes(6);
    await client.describeCollection(req);
    expect(describe).toHaveBeenCalledTimes(6);
  });

  it('retries after transport and business failures', async () => {
    const { client, rpcClient } = createTestClient();
    const describe = rpcClient.DescribeCollection.mockImplementationOnce(
      failWith(new Error('network'))
    )
      .mockImplementationOnce(respondWith({ status: failedStatus }))
      .mockImplementationOnce(respondWith(schema('2')));
    await expect(client.describeCollection(req)).rejects.toThrow('network');
    await expect(client.describeCollection(req)).resolves.toEqual({
      status: failedStatus,
    });
    await expect(client.describeCollection(req)).resolves.toMatchObject({
      collectionID: '2',
    });
    expect(describe).toHaveBeenCalledTimes(3);
  });

  it.each(['drop', 'refresh'])(
    'discards a late response after %s',
    async action => {
      const { client, rpcClient } = createTestClient();
      let finish!: RpcCallback;
      const describe = rpcClient.DescribeCollection.mockImplementationOnce(
        (_data, _options, callback) => {
          finish = callback;
        }
      ).mockImplementation(respondWith(schema('new')));
      const pending = client.describeCollection(req);
      if (action === 'drop') {
        rpcClient.DropCollection.mockImplementation(respondWith(successStatus));
        await client.dropCollection({ collection_name: COLLECTION_NAME });
      }
      const current = await client.describeCollection({
        ...req,
        cache: action === 'drop',
      });
      expect(current.collectionID).toBe('new');
      finish(null, schema('old'));
      expect((await pending).collectionID).toBe('old');
      expect((await client.describeCollection(req)).collectionID).toBe('new');
      expect(describe).toHaveBeenCalledTimes(2);
    }
  );
});
