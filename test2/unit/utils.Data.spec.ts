import {
  buildDynamicRow,
  _Field,
  buildFieldData,
  DataType,
  ERROR_REASONS,
  MilvusClient,
  ErrorCode,
  f32ArrayToF16Bytes,
  f32ArrayToBf16Bytes,
  sparseRowsToBytes,
  int8VectorRowsToBytes,
  f32ArrayToBinaryBytes,
  f32ArrayToInt8Bytes,
  processVectorData,
  processScalarData,
  processStructArraysData,
  findKeyValue,
  FieldPartialUpdateOpType,
  CLUSTER_ID,
  setPoolTelemetryManager,
  ConsistencyLevelEnum,
  CountReq,
  getGRPCService,
  LOADER_OPTIONS,
} from '../../milvus';

describe('utils/Data', () => {
  it('keeps both manifest update int64 fields exact on the wire', async () => {
    const client = new MilvusClient({
      address: 'localhost:19530',
      __SKIP_CONNECT__: true,
    });
    const status = { error_code: ErrorCode.SUCCESS, code: 0 };
    const update = jest.fn((_request, _options, callback) =>
      callback(null, status)
    );
    (client as any).channelPool = {
      acquire: jest.fn().mockResolvedValue({ BatchUpdateManifest: update }),
      release: jest.fn(),
    };

    const items = [
      {
        segment_id: '470549153632548307',
        manifest_version: '9007199254740993',
      },
    ];
    await expect(
      client.batchUpdateManifest({
        collection_name: 'test_collection',
        db_name: 'storage',
        items,
        field_names: ['value'],
        timeout: 2000,
      })
    ).resolves.toEqual(status);

    const method = getGRPCService(
      { serviceName: 'milvus.proto.milvus.MilvusService' },
      LOADER_OPTIONS
    ).service.BatchUpdateManifest;
    const request = method.requestDeserialize(
      method.requestSerialize(update.mock.calls[0][0])
    );
    expect(request).toMatchObject({
      collection_name: 'test_collection',
      db_name: 'storage',
      items,
      field_names: ['value'],
    });
  });

  it('records public validation failures before any RPC is attempted', async () => {
    const client = new MilvusClient({
      address: 'localhost:19530',
      __SKIP_CONNECT__: true,
    });
    const pool: any = {
      acquire: jest.fn(),
      release: jest.fn(),
    };
    const telemetry = { recordOperation: jest.fn() };
    (client as any).channelPool = pool;
    setPoolTelemetryManager(pool, telemetry);

    await expect(
      client.insert({ collection_name: 'test_collection' } as any)
    ).rejects.toThrow(ERROR_REASONS.INSERT_CHECK_FIELD_DATA_IS_REQUIRED);

    expect(pool.acquire).not.toHaveBeenCalled();
    expect(telemetry.recordOperation).toHaveBeenCalledTimes(1);
    expect(telemetry.recordOperation).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: 'Insert',
        collection: 'test_collection',
        error: expect.any(Error),
      })
    );
  });

  it.each([
    ['Insert', 'insert'],
    ['Upsert', 'upsert'],
  ] as const)(
    'records one %s outcome across a SchemaMismatch rebuild',
    async (operation, method) => {
      const client = new MilvusClient({
        address: 'localhost:19530',
        __SKIP_CONNECT__: true,
      });
      (client as any).describeCollection = jest.fn().mockResolvedValue({
        status: { error_code: ErrorCode.SUCCESS, reason: '' },
        schema: {
          enable_dynamic_field: false,
          fields: [
            {
              name: 'id',
              data_type: DataType.Int64,
              is_primary_key: true,
              autoID: false,
              nullable: false,
              element_type: DataType.None,
            },
          ],
        },
        properties: [],
      });
      let rpcCalls = 0;
      const rpc = jest.fn((params: any, options: any, callback: any) => {
        rpcCalls += 1;
        callback(null, {
          status: {
            error_code:
              rpcCalls === 1 ? ErrorCode.SchemaMismatch : ErrorCode.SUCCESS,
            reason: rpcCalls === 1 ? 'stale schema' : '',
          },
        });
      });
      const pool: any = {
        acquire: jest.fn().mockResolvedValue({ [operation]: rpc }),
        release: jest.fn(),
      };
      const telemetry = { recordOperation: jest.fn() };
      (client as any).channelPool = pool;
      setPoolTelemetryManager(pool, telemetry);

      await (client as any)[method]({
        collection_name: 'test_collection',
        fields_data: [{ id: 1 }],
      });

      expect(rpc).toHaveBeenCalledTimes(2);
      expect(telemetry.recordOperation).toHaveBeenCalledTimes(1);
      expect(telemetry.recordOperation).toHaveBeenCalledWith(
        expect.objectContaining({
          operation,
          collection: 'test_collection',
          error: undefined,
        })
      );
    }
  );

  it('records response postprocessing failures at the Query boundary', async () => {
    const client = new MilvusClient({
      address: 'localhost:19530',
      __SKIP_CONNECT__: true,
    });
    const pool: any = {
      acquire: jest.fn().mockResolvedValue({
        Query: (params: any, options: any, callback: any) =>
          callback(null, {
            status: { error_code: ErrorCode.SUCCESS, reason: '' },
          }),
      }),
      release: jest.fn(),
    };
    const telemetry = { recordOperation: jest.fn() };
    (client as any).channelPool = pool;
    setPoolTelemetryManager(pool, telemetry);

    await expect(
      client.query({ collection_name: 'test_collection' })
    ).rejects.toThrow();

    expect(telemetry.recordOperation).toHaveBeenCalledTimes(1);
    expect(telemetry.recordOperation).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: 'Query',
        collection: 'test_collection',
        error: expect.any(Error),
      })
    );
  });

  it('classifies public Search and HybridSearch logical operations', async () => {
    const client = new MilvusClient({
      address: 'localhost:19530',
      __SKIP_CONNECT__: true,
    });
    const pool: any = {};
    const telemetry = { recordOperation: jest.fn() };
    (client as any).channelPool = pool;
    (client as any)._search = jest.fn().mockResolvedValue({
      status: { error_code: ErrorCode.SUCCESS, reason: '' },
      results: [],
    });
    setPoolTelemetryManager(pool, telemetry);

    await client.search({
      collection_name: 'dense_collection',
      data: [[0.1, 0.2]],
    } as any);
    await client.hybridSearch({
      collection_name: 'hybrid_collection',
      data: [{ anns_field: 'vector', data: [[0.1, 0.2]] }],
    } as any);

    expect(telemetry.recordOperation).toHaveBeenCalledTimes(2);
    expect(telemetry.recordOperation).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: 'Search',
        collection: 'dense_collection',
      })
    );
    expect(telemetry.recordOperation).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: 'HybridSearch',
        collection: 'hybrid_collection',
      })
    );
  });

  it('records Delete validation and RunAnalyzer preprocessing at public boundaries', async () => {
    const client = new MilvusClient({
      address: 'localhost:19530',
      __SKIP_CONNECT__: true,
    });
    const runAnalyzer = jest.fn((params: any, options: any, callback: any) =>
      callback(null, { status: { error_code: ErrorCode.SUCCESS, reason: '' } })
    );
    const pool: any = {
      acquire: jest.fn().mockResolvedValue({ RunAnalyzer: runAnalyzer }),
      release: jest.fn(),
    };
    const telemetry = { recordOperation: jest.fn() };
    (client as any).channelPool = pool;
    setPoolTelemetryManager(pool, telemetry);

    await expect(
      client.deleteEntities({ collection_name: 'test_collection' } as any)
    ).rejects.toThrow(ERROR_REASONS.FILTER_EXPR_REQUIRED);
    await client.runAnalyzer({
      collection_name: 'test_collection',
      text: 'hello',
      analyzer_params: { tokenizer: 'standard' },
    });

    expect(runAnalyzer).toHaveBeenCalledTimes(1);
    expect(telemetry.recordOperation).toHaveBeenCalledTimes(2);
    expect(telemetry.recordOperation).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: 'Delete',
        collection: 'test_collection',
        error: expect.any(Error),
      })
    );
    expect(telemetry.recordOperation).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: 'RunAnalyzer',
        collection: '',
        error: undefined,
      })
    );
  });

  it('should pass query grouping and order by fields through query params', async () => {
    const client = new MilvusClient({
      address: 'localhost:19530',
      __SKIP_CONNECT__: true,
    });
    let queryParams: any;
    (client as any).channelPool = {
      acquire: jest.fn().mockResolvedValue({
        Query: (params: any, _options: any, cb: any) => {
          queryParams = params;
          cb(null, {
            status: { error_code: ErrorCode.SUCCESS, reason: '' },
            fields_data: [],
          });
        },
      }),
      release: jest.fn(),
    };

    await client.query({
      collection_name: 'test_collection',
      filter: 'id > 0',
      limit: 10,
      offset: 2,
      group_by_fields: ['category', 'brand'],
      order_by: ['price:asc', { field: 'rating', order: 'desc' }],
      cluster_id: 'in07-xxx',
    });

    expect(findKeyValue(queryParams.query_params, 'limit')).toBe(10);
    expect(findKeyValue(queryParams.query_params, 'offset')).toBe(2);
    expect(findKeyValue(queryParams.query_params, 'group_by_fields')).toBe(
      'category,brand'
    );
    expect(findKeyValue(queryParams.query_params, 'order_by_fields')).toBe(
      'price:asc,rating:desc'
    );
    expect(findKeyValue(queryParams.query_params, CLUSTER_ID)).toBe('in07-xxx');
  });

  it('should reject an invalid query group_by_fields value', async () => {
    const client = new MilvusClient({
      address: 'localhost:19530',
      __SKIP_CONNECT__: true,
    });

    await expect(
      client.query({
        collection_name: 'test_collection',
        group_by_fields: 'category',
        output_fields: ['category', 'count(*)'],
      } as any)
    ).rejects.toThrow('Invalid group_by_fields format');
  });

  it('should decode grouped count, min, max, sum, and avg query results', async () => {
    const client = new MilvusClient({
      address: 'localhost:19530',
      __SKIP_CONNECT__: true,
    });
    const response: any = {
      status: { error_code: ErrorCode.SUCCESS, reason: '' },
      fields_data: [
        {
          type: 'VarChar',
          field_name: 'category',
          field_id: '101',
          is_dynamic: false,
          scalars: {
            string_data: { data: ['books', 'music'] },
            data: 'string_data',
          },
          field: 'scalars',
        },
        ...['count(price)', 'min(price)', 'max(price)', 'sum(price)'].map(
          (field_name, index) => ({
            type: 'Int64',
            field_name,
            field_id: `${102 + index}`,
            is_dynamic: false,
            scalars: {
              long_data: {
                data:
                  field_name === 'count(price)'
                    ? ['2', '1']
                    : field_name === 'min(price)'
                      ? ['10', '30']
                      : field_name === 'max(price)'
                        ? ['20', '30']
                        : ['30', '30'],
              },
              data: 'long_data',
            },
            field: 'scalars',
          })
        ),
        {
          type: 'Double',
          field_name: 'avg(price)',
          field_id: '106',
          is_dynamic: false,
          scalars: {
            double_data: { data: [15, 30] },
            data: 'double_data',
          },
          field: 'scalars',
        },
      ],
    };
    (client as any).channelPool = {
      acquire: jest.fn().mockResolvedValue({
        Query: (_params: any, _options: any, cb: any) => cb(null, response),
      }),
      release: jest.fn(),
    };

    const result = await client.query({
      collection_name: 'test_collection',
      group_by_fields: ['category'],
      output_fields: [
        'category',
        'count(price)',
        'min(price)',
        'max(price)',
        'sum(price)',
        'avg(price)',
      ],
    });

    expect(result.data).toEqual([
      {
        category: 'books',
        'count(price)': '2',
        'min(price)': '10',
        'max(price)': '20',
        'sum(price)': '30',
        'avg(price)': 15,
      },
      {
        category: 'music',
        'count(price)': '1',
        'min(price)': '30',
        'max(price)': '30',
        'sum(price)': '30',
        'avg(price)': 30,
      },
    ]);
  });

  it('returns the server status when the count query fails', async () => {
    const client = new MilvusClient({
      address: 'localhost:19530',
      __SKIP_CONNECT__: true,
    });
    const status = {
      error_code: ErrorCode.IllegalArgument,
      code: 1100,
      reason: 'the value of expression template variable name {x} is not found',
    };
    const query = jest.fn((_request, _options, callback) =>
      callback(null, { status, fields_data: [] })
    );
    (client as any).channelPool = {
      acquire: jest.fn().mockResolvedValue({ Query: query }),
      release: jest.fn(),
    };

    const result = await client.count({
      collection_name: 'test_collection',
      filter: 'id > {x}',
    });

    expect(query).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ status, data: 0 });
    expect(result.status).toBe(status);
  });

  it('returns zero with a successful status when count matches no rows', async () => {
    const client = new MilvusClient({
      address: 'localhost:19530',
      __SKIP_CONNECT__: true,
    });
    const status = {
      error_code: ErrorCode.SUCCESS,
      reason: '',
      extra_info: {},
      retriable: false,
      detail: '',
    };
    jest.spyOn(client, 'query').mockResolvedValue({
      status,
      data: [{ 'count(*)': '0' }],
    });

    await expect(
      client.count({ collection_name: 'test_collection', filter: 'id < 0' })
    ).resolves.toEqual({ status, data: 0 });
  });

  it('should forward cluster_id through count query requests', async () => {
    const client = new MilvusClient({
      address: 'localhost:19530',
      __SKIP_CONNECT__: true,
    });
    const querySpy = jest.spyOn(client, 'query').mockResolvedValue({
      status: { error_code: ErrorCode.SUCCESS, reason: '' },
      data: [{ 'count(*)': '7' }],
    } as any);

    const result = await client.count({
      collection_name: 'test_collection',
      filter: 'id > 0',
      db_name: 'db1',
      cluster_id: 'in07-xxx',
    });

    expect(result.data).toBe(7);
    expect(querySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        collection_name: 'test_collection',
        expr: 'id > 0',
        db_name: 'db1',
        cluster_id: 'in07-xxx',
        output_fields: ['count(*)'],
      })
    );
  });

  it.each(['client_request_id', 'client-request-id'] as const)(
    'should preserve count query options and %s through the RPC',
    async requestIdKey => {
      const client = new MilvusClient({
        address: 'localhost:19530',
        __SKIP_CONNECT__: true,
      });
      const status = { error_code: ErrorCode.SUCCESS, reason: '' };
      const query = jest.fn((...args: any[]) => {
        args[args.length - 1](null, {
          status,
          fields_data: [
            {
              type: 'Int64',
              field_name: 'count(*)',
              field: 'scalars',
              scalars: { data: 'long_data', long_data: { data: ['7'] } },
            },
          ],
        });
      });
      (client as any).channelPool = {
        acquire: jest.fn().mockResolvedValue({ Query: query }),
        release: jest.fn(),
      };
      const request: CountReq = {
        collection_name: 'test_collection',
        filter: 'id in {ids}',
        expr: 'ignored when filter is present',
        exprValues: { ids: [1, 2, 3] },
        partition_names: ['p1'],
        consistency_level: ConsistencyLevelEnum.Strong,
        timeout: 5000,
        db_name: 'db1',
        cluster_id: 'in07-xxx',
        [requestIdKey]: 'count-request-id',
      };
      Object.freeze(request);
      const now = jest.spyOn(Date, 'now').mockReturnValue(1700000000000);

      try {
        const result = await client.count(request);
        expect(result).toEqual({ status, data: 7 });
        expect(query).toHaveBeenCalledTimes(1);
        const [params, metadata, options] = query.mock.calls[0];
        expect(params).toEqual(
          expect.objectContaining({
            collection_name: 'test_collection',
            expr: 'id in {ids}',
            expr_template_values: {
              ids: { array_val: { long_data: { data: [1, 2, 3] } } },
            },
            partition_names: ['p1'],
            consistency_level: ConsistencyLevelEnum.Strong,
            db_name: 'db1',
            output_fields: ['count(*)'],
          })
        );
        expect(findKeyValue(params.query_params, CLUSTER_ID)).toBe('in07-xxx');
        expect(metadata.get('client-request-id')).toEqual(['count-request-id']);
        expect(options.deadline.getTime()).toBe(1700000005000);
        expect(request.expr).toBe('ignored when filter is present');
        expect(request).not.toHaveProperty('expr_template_values');
      } finally {
        now.mockRestore();
      }
    }
  );

  it('rejects search iterator setup when describe fails after a successful zero count', async () => {
    const client = new MilvusClient({
      address: 'localhost:19530',
      __SKIP_CONNECT__: true,
    });
    jest.spyOn(client, 'count').mockResolvedValue({
      status: { error_code: ErrorCode.SUCCESS, reason: '' },
      data: 0,
    } as any);
    const status = {
      error_code: ErrorCode.CollectionNotExists,
      code: 100,
      reason: 'collection dropped after count',
    };
    jest.spyOn(client, 'describeCollection').mockResolvedValue({
      status,
      schema: null,
    } as any);

    await expect(
      client.searchIterator({
        collection_name: 'test_collection',
        data: [7, 0],
        batchSize: 1,
      })
    ).rejects.toMatchObject({
      message: status.reason,
      code: status.code,
      status,
    });
  });

  it('should forward cluster_id through search iterator requests', async () => {
    const client = new MilvusClient({
      address: 'localhost:19530',
      __SKIP_CONNECT__: true,
    });
    const countSpy = jest.spyOn(client, 'count').mockResolvedValue({
      status: { error_code: ErrorCode.SUCCESS, reason: '' },
      data: 1,
    } as any);
    const describeSpy = jest
      .spyOn(client, 'describeCollection')
      .mockResolvedValue({
        status: { error_code: ErrorCode.SUCCESS, reason: '' },
        collectionID: '100',
      } as any);
    const searchSpy = jest.spyOn(client, 'search').mockResolvedValue({
      status: { error_code: ErrorCode.SUCCESS, reason: '' },
      results: [{ id: '1' }],
      search_iterator_v2_results: { token: 'token', last_bound: 'bound' },
      session_ts: 123,
    } as any);

    const iterator = await client.searchIterator({
      collection_name: 'test_collection',
      expr: 'id > 0',
      filter: 'ignored',
      data: [0.1, 0.2],
      batchSize: 10,
      db_name: 'db1',
      cluster_id: 'in07-xxx',
    });
    const page = await iterator[Symbol.asyncIterator]().next();

    expect(page.value).toEqual([{ id: '1' }]);
    expect(countSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        collection_name: 'test_collection',
        expr: 'id > 0',
        db_name: 'db1',
        cluster_id: 'in07-xxx',
      })
    );
    expect(describeSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        collection_name: 'test_collection',
        db_name: 'db1',
      })
    );
    expect(searchSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        collection_name: 'test_collection',
        cluster_id: 'in07-xxx',
        params: expect.objectContaining({
          cluster_id: 'in07-xxx',
          collection_id: '100',
        }),
      })
    );
  });

  it('should forward cluster_id through query iterator count and query requests', async () => {
    const client = new MilvusClient({
      address: 'localhost:19530',
      __SKIP_CONNECT__: true,
    });
    const countSpy = jest.spyOn(client, 'count').mockResolvedValue({
      status: { error_code: ErrorCode.SUCCESS, reason: '' },
      data: 1,
    } as any);
    const querySpy = jest.spyOn(client, 'query').mockResolvedValue({
      status: { error_code: ErrorCode.SUCCESS, reason: '' },
      data: [{ id: '1' }],
    } as any);
    jest.spyOn(client, 'getPkField').mockResolvedValue({
      name: 'id',
      data_type: 'VarChar',
    } as any);

    const iterator = await client.queryIterator({
      collection_name: 'test_collection',
      filter: 'score > 0',
      batchSize: 10,
      db_name: 'db1',
      cluster_id: 'in07-xxx',
    });
    const page = await iterator[Symbol.asyncIterator]().next();

    expect(page.value).toEqual([{ id: '1' }]);
    expect(countSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        collection_name: 'test_collection',
        expr: 'score > 0',
        db_name: 'db1',
        cluster_id: 'in07-xxx',
      })
    );
    expect(querySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        collection_name: 'test_collection',
        db_name: 'db1',
        cluster_id: 'in07-xxx',
      })
    );
  });

  const captureUpsertParams = async (
    describeResponse: any,
    rows: any[],
    extraParams: any = {}
  ) => {
    const client = new MilvusClient({
      address: 'localhost:19530',
      __SKIP_CONNECT__: true,
    });
    let upsertParams: any;
    (client as any).describeCollection = jest
      .fn()
      .mockResolvedValue(describeResponse);
    (client as any).channelPool = {
      acquire: jest.fn().mockResolvedValue({
        Upsert: (params: any, _options: any, cb: any) => {
          upsertParams = params;
          cb(null, {
            status: { error_code: ErrorCode.SUCCESS, reason: '' },
            succ_index: [],
            err_index: [],
            acknowledged: true,
            insert_cnt: '0',
            delete_cnt: '0',
            upsert_cnt: String(rows.length),
            timestamp: '0',
            IDs: {
              int_id: { data: rows.map((_, i) => String(i + 1)) },
              id_field: 'int_id',
            },
          });
        },
      }),
      release: jest.fn(),
    };

    await client.upsert({
      collection_name: 'test_collection',
      fields_data: rows,
      ...extraParams,
    });

    return upsertParams;
  };

  const arrayPartialDescribeResponse = {
    status: { error_code: ErrorCode.SUCCESS, reason: '' },
    schema: {
      enable_dynamic_field: false,
      fields: [
        {
          name: 'id',
          data_type: DataType.Int64,
          is_primary_key: true,
          autoID: false,
          nullable: false,
          element_type: DataType.None,
        },
        {
          name: 'vector',
          data_type: DataType.FloatVector,
          dim: '2',
          nullable: false,
          element_type: DataType.None,
        },
        {
          name: 'tags',
          data_type: DataType.Array,
          element_type: DataType.VarChar,
          max_capacity: '8',
          nullable: false,
        },
        {
          name: 'scores',
          data_type: DataType.Array,
          element_type: DataType.Int64,
          max_capacity: '8',
          nullable: false,
        },
      ],
    },
    properties: [],
  };

  it.each([
    ['gt', undefined, 'GT', 'INSERT_IF_MISSING'],
    ['GT', 'insert', 'GT', 'INSERT_IF_MISSING'],
    ['gte', 'skip', 'GTE', 'SKIP_IF_MISSING'],
    ['GTE', 'error', 'GTE', 'ERROR_IF_MISSING'],
  ])(
    'serializes conditional upsert %s/%s as a partial write',
    async (op, on_missing, wireOp, wirePolicy) => {
      const schema = {
        ...arrayPartialDescribeResponse,
        schema: {
          ...arrayPartialDescribeResponse.schema,
          fields: [
            ...arrayPartialDescribeResponse.schema.fields,
            {
              name: 'revision',
              data_type: DataType.Int32,
              element_type: DataType.None,
            },
          ],
        },
      };
      const request = await captureUpsertParams(
        schema,
        [{ id: 1, revision: 2 }],
        {
          partial_update: false,
          write_condition: { field: 'revision', op, on_missing },
        }
      );
      const method = getGRPCService(
        { serviceName: 'milvus.proto.milvus.MilvusService' },
        LOADER_OPTIONS
      ).service.Upsert;
      const decoded = method.requestDeserialize(
        method.requestSerialize(request)
      );
      expect(decoded.partial_update).toBe(true);
      expect(decoded.write_condition).toEqual({
        field: 'revision',
        op: wireOp,
        on_missing: wirePolicy,
      });
      expect(decoded.fields_data.map((field: any) => field.field_name)).toEqual(
        ['id', 'revision']
      );
    }
  );

  it('rejects conditional insert and REST spelling on gRPC before calling the server', async () => {
    const client = new MilvusClient({
      address: 'localhost:19530',
      __SKIP_CONNECT__: true,
    });
    const describe = jest.spyOn(client, 'describeCollection');
    const rows = { collection_name: 'test', data: [{ id: 1 }] };
    const condition = { field: 'revision', op: 'gt' };
    await expect(
      client.insert({ ...rows, write_condition: condition } as any)
    ).rejects.toThrow('only supported for upsert');
    await expect(
      client.upsert({ ...rows, writeCondition: condition } as any)
    ).rejects.toThrow('Use write_condition');
    expect(describe).not.toHaveBeenCalled();
  });

  it.each([
    { field: '', op: 'gt' },
    { field: 'id', op: 'eq' },
    { field: 'id', op: 'gt', on_missing: 'unknown' },
    { field: 'id', op: 'gt', onMissing: 'skip' },
  ])(
    'rejects invalid gRPC write condition %o before dispatch',
    async condition => {
      await expect(
        captureUpsertParams(arrayPartialDescribeResponse, [{ id: 1 }], {
          write_condition: condition,
        })
      ).rejects.toThrow('write_condition');
    }
  );

  it('should pass field_ops through and auto-enable partial_update for upsert', async () => {
    const upsertParams = await captureUpsertParams(
      arrayPartialDescribeResponse,
      [{ id: 1, tags: ['new'], scores: [2] }],
      {
        field_ops: [
          { field_name: 'tags', op: FieldPartialUpdateOpType.ARRAY_APPEND },
          { field_name: 'scores', op: 'ARRAY_REMOVE' },
        ],
      }
    );

    expect(upsertParams.partial_update).toBe(true);
    expect(upsertParams.field_ops).toEqual([
      { field_name: 'tags', op: 'ARRAY_APPEND' },
      { field_name: 'scores', op: 'ARRAY_REMOVE' },
    ]);
    expect(upsertParams.fields_data.map((f: any) => f.field_name)).toEqual([
      'id',
      'tags',
      'scores',
    ]);
  });

  it('should reject unsupported field_ops op values', async () => {
    await expect(
      captureUpsertParams(
        arrayPartialDescribeResponse,
        [{ id: 1, tags: ['new'] }],
        { field_ops: [{ field_name: 'tags', op: 999 }] }
      )
    ).rejects.toThrow('unsupported field partial update op: 999');

    await expect(
      captureUpsertParams(
        arrayPartialDescribeResponse,
        [{ id: 1, tags: ['new'] }],
        { field_ops: [{ field_name: 'tags', op: 'INVALID_OP' }] }
      )
    ).rejects.toThrow('unsupported field partial update op: INVALID_OP');
  });

  it('should serialize PATH_REPLACE with its path and enable partial update', async () => {
    const upsertParams = await captureUpsertParams(
      arrayPartialDescribeResponse,
      [{ id: 1, tags: ['new'], scores: [2] }],
      {
        field_ops: [
          { field_name: 'tags', op: 'PATH_REPLACE', path: '[0]' },
          { field_name: 'scores', op: 3, path: '[1]' },
        ],
      }
    );

    expect(upsertParams.partial_update).toBe(true);
    expect(upsertParams.field_ops).toEqual([
      { field_name: 'tags', op: 'PATH_REPLACE', path: '[0]' },
      { field_name: 'scores', op: 'PATH_REPLACE', path: '[1]' },
    ]);
  });

  it('should require a path for PATH_REPLACE and reject paths on other ops', async () => {
    const rows = [{ id: 1, tags: ['new'] }];
    await expect(
      captureUpsertParams(arrayPartialDescribeResponse, rows, {
        field_ops: [{ field_name: 'tags', op: 'PATH_REPLACE' }],
      })
    ).rejects.toThrow('PATH_REPLACE requires a path');

    await expect(
      captureUpsertParams(arrayPartialDescribeResponse, rows, {
        field_ops: [{ field_name: 'tags', op: 'ARRAY_APPEND', path: '[0]' }],
      })
    ).rejects.toThrow('path is only supported for PATH_REPLACE');
  });

  it('should reject field_ops without field_name', async () => {
    await expect(
      captureUpsertParams(
        arrayPartialDescribeResponse,
        [{ id: 1, tags: ['new'] }],
        { field_ops: [{ field_name: '', op: 'ARRAY_APPEND' }] }
      )
    ).rejects.toThrow('field_ops field_name is required');
  });

  const captureInsertParams = async (describeResponse: any, rows: any[]) => {
    const client = new MilvusClient({
      address: 'localhost:19530',
      __SKIP_CONNECT__: true,
    });
    let insertParams: any;
    (client as any).describeCollection = jest
      .fn()
      .mockResolvedValue(describeResponse);
    (client as any).channelPool = {
      acquire: jest.fn().mockResolvedValue({
        Insert: (params: any, _options: any, cb: any) => {
          insertParams = params;
          cb(null, {
            status: { error_code: ErrorCode.SUCCESS, reason: '' },
            succ_index: [],
            err_index: [],
            acknowledged: true,
            insert_cnt: String(rows.length),
            delete_cnt: '0',
            upsert_cnt: '0',
            timestamp: '0',
            IDs: {
              int_id: { data: rows.map((_, i) => String(i + 1)) },
              id_field: 'int_id',
            },
          });
        },
      }),
      release: jest.fn(),
    };

    await client.insert({
      collection_name: 'test_collection',
      fields_data: rows,
    });

    return insertParams;
  };

  it.each([false, true])(
    'serializes nullable scalar struct children with parent nullable=%s',
    async nullable => {
      const rows = [
        { id: 1, items: [{ score: 1 }, {}, { score: null }, { score: 2 }] },
        { id: 2, items: [] },
        ...(nullable ? [{ id: 3, items: null }] : []),
      ];
      const request = await captureInsertParams(
        {
          status: { error_code: ErrorCode.SUCCESS, reason: '' },
          properties: [],
          schema: {
            enable_dynamic_field: false,
            fields: [
              {
                name: 'id',
                data_type: DataType.Int64,
                is_primary_key: true,
                element_type: DataType.None,
              },
              {
                name: 'items',
                data_type: DataType.Array,
                element_type: DataType.Struct,
                nullable,
                fields: [
                  { name: 'score', data_type: DataType.Int64, nullable: true },
                ],
              },
            ],
          },
        },
        rows
      );
      const method = getGRPCService(
        { serviceName: 'milvus.proto.milvus.MilvusService' },
        LOADER_OPTIONS
      ).service.Insert;
      const decoded = method.requestDeserialize(
        method.requestSerialize(request)
      );
      const items = decoded.fields_data.find(
        (field: any) => field.field_name === 'items'
      );
      const score = items.struct_arrays.fields[0];
      expect(score.valid_data).toEqual(nullable ? [true, true, false] : []);
      expect(score.scalars.array_data).toMatchObject({
        element_type: 'Int64',
        data: [
          {
            long_data: { data: ['1', '2'] },
            valid_data: [true, false, false, true],
          },
          { long_data: { data: [] }, valid_data: [] },
        ],
      });
      expect(rows[0].items![1]).toEqual({});
    }
  );

  it.each(['[0]', '[0][label]'])(
    'encodes nullable struct children for PATH_REPLACE %s',
    async path => {
      const request = await captureUpsertParams(
        {
          status: { error_code: ErrorCode.SUCCESS },
          properties: [],
          schema: {
            fields: [
              {
                name: 'id',
                data_type: DataType.Int64,
                element_type: DataType.None,
                is_primary_key: true,
              },
              {
                name: 'items',
                data_type: DataType.Array,
                element_type: DataType.Struct,
                nullable: false,
                fields: [
                  { name: 'label', data_type: DataType.VarChar },
                  { name: 'score', data_type: DataType.Int64, nullable: true },
                ],
              },
            ],
          },
        },
        [
          {
            id: 1,
            items: [
              path === '[0]' ? { label: 'a', score: 10 } : { label: 'a' },
            ],
          },
          { id: 2, items: [{ label: 'b' }] },
        ],
        { field_ops: [{ field_name: 'items', op: 'PATH_REPLACE', path }] }
      );
      const method = getGRPCService(
        { serviceName: 'milvus.proto.milvus.MilvusService' },
        LOADER_OPTIONS
      ).service.Upsert;
      const decoded = method.requestDeserialize(
        method.requestSerialize(request)
      );
      const children = decoded.fields_data.find(
        (field: any) => field.field_name === 'items'
      ).struct_arrays.fields;
      expect(children.map((field: any) => field.field_name)).toEqual(
        path === '[0]' ? ['label', 'score'] : ['label']
      );
      if (path === '[0]') {
        expect(children[1].valid_data).toEqual([]);
        expect(children[1].scalars.array_data.data).toMatchObject([
          { long_data: { data: ['10'] }, valid_data: [true] },
          { long_data: { data: [] }, valid_data: [false] },
        ]);
      }
    }
  );

  it.each([
    DataType.FloatVector,
    DataType.BinaryVector,
    DataType.Float16Vector,
    DataType.BFloat16Vector,
    DataType.Int8Vector,
  ])(
    'round-trips nullable vector struct children on the wire (%s)',
    async data_type => {
      const value = data_type === DataType.BinaryVector ? [1] : [1, -2];
      const request = await captureInsertParams(
        {
          status: { error_code: ErrorCode.SUCCESS },
          properties: [],
          schema: {
            fields: [
              {
                name: 'id',
                data_type: DataType.Int64,
                element_type: DataType.None,
                is_primary_key: true,
              },
              {
                name: 'items',
                data_type: DataType.Array,
                element_type: DataType.Struct,
                nullable: true,
                fields: [
                  {
                    name: 'embedding',
                    data_type,
                    dim: data_type === DataType.BinaryVector ? '8' : '2',
                    nullable: true,
                  },
                ],
              },
            ],
          },
        },
        [
          {
            id: 1,
            items: [
              { embedding: value },
              {},
              { embedding: null },
              {
                embedding:
                  data_type === DataType.Int8Vector
                    ? new Int8Array(value)
                    : value,
              },
            ],
          },
          { id: 2, items: [] },
          { id: 3, items: null },
          { id: 4, items: [{}] },
        ]
      );
      const method = getGRPCService(
        { serviceName: 'milvus.proto.milvus.MilvusService' },
        LOADER_OPTIONS
      ).service.Insert;
      const decoded = method.requestDeserialize(
        method.requestSerialize(request)
      );
      const embedding = decoded.fields_data.find(
        (field: any) => field.field_name === 'items'
      ).struct_arrays.fields[0];
      expect(embedding.vectors.vector_array.data[0].valid_data).toEqual([
        true,
        false,
        false,
        true,
      ]);
      expect(processVectorData(embedding)).toEqual([
        [value, null, null, value],
        [],
        null,
        [null],
      ]);
      expect(
        processVectorData({
          vectors: { valid_data: [false, false] },
          valid_data: [false, false],
        })
      ).toEqual([null, null]);
    }
  );

  const captureInsertField = async (
    vectorType: DataType,
    rows: any[],
    dim = 2,
    nullable = true
  ) => {
    const client = new MilvusClient({
      address: 'localhost:19530',
      __SKIP_CONNECT__: true,
    });
    let insertParams: any;
    (client as any).describeCollection = jest.fn().mockResolvedValue({
      status: { error_code: ErrorCode.SUCCESS, reason: '' },
      schema: {
        enable_dynamic_field: false,
        fields: [
          {
            name: 'id',
            data_type: DataType.Int64,
            is_primary_key: true,
            autoID: false,
            nullable: false,
            element_type: DataType.None,
          },
          {
            name: 'vector',
            data_type: vectorType,
            dim: String(dim),
            nullable,
            element_type: DataType.None,
          },
        ],
      },
      properties: [],
    });
    (client as any).channelPool = {
      acquire: jest.fn().mockResolvedValue({
        Insert: (params: any, _options: any, cb: any) => {
          insertParams = params;
          cb(null, {
            status: { error_code: ErrorCode.SUCCESS, reason: '' },
            succ_index: [],
            err_index: [],
            acknowledged: true,
            insert_cnt: String(rows.length),
            delete_cnt: '0',
            upsert_cnt: '0',
            timestamp: '0',
            IDs: {
              int_id: { data: rows.map((_, i) => String(i + 1)) },
              id_field: 'int_id',
            },
          });
        },
      }),
      release: jest.fn(),
    };

    await client.insert({
      collection_name: 'nullable_vector_collection',
      fields_data: rows.map((vector, i) => ({ id: i + 1, vector })),
    });

    return insertParams.fields_data.find(
      (field: any) => field.field_name === 'vector'
    );
  };

  it('keeps packed non-nullable vectors flat across rows on the wire', async () => {
    const rows = [
      [1, 2],
      [3, 4],
    ];
    const float = await captureInsertField(
      DataType.FloatVector,
      rows,
      2,
      false
    );
    const binary = await captureInsertField(
      DataType.BinaryVector,
      rows,
      16,
      false
    );
    const method = getGRPCService(
      { serviceName: 'milvus.proto.milvus.MilvusService' },
      LOADER_OPTIONS
    ).service.Insert;
    const decoded = method.requestDeserialize(
      method.requestSerialize({ fields_data: [float, binary] })
    );
    for (const field of decoded.fields_data) {
      expect(field.valid_data).toEqual([]);
      expect(processVectorData(field)).toEqual(rows);
    }
  });

  it('splits vector views into independent arrays and rejects invalid strides', () => {
    const values = new Float32Array([0, 1, 2, 3, 4, 5]);
    const vectors = {
      data: 'float_vector',
      dim: '2',
      float_vector: { data: values.subarray(1, 5) },
    };
    const result = processVectorData({ vectors });
    values.fill(0);
    expect(result).toEqual([
      [1, 2],
      [3, 4],
    ]);
    for (const dim of [0, -1, 1.5]) {
      expect(() => processVectorData({ vectors: { ...vectors, dim } })).toThrow(
        'Invalid float_vector dimension'
      );
    }
  });

  it('preserves special field names as own properties of independent query rows', async () => {
    const client = new MilvusClient({
      address: 'localhost:19530',
      __SKIP_CONNECT__: true,
    });
    const fields_data = ['id', '__proto__', 'constructor', 'length'].map(
      field_name => ({
        field_name,
        scalars: { data: 'long_data', long_data: { data: ['1', '2'] } },
      })
    );
    (client as any).channelPool = {
      acquire: jest.fn().mockResolvedValue({
        Query: (_req: any, _opts: any, cb: any) =>
          cb(null, { status: { error_code: 'Success' }, fields_data }),
      }),
      release: jest.fn(),
    };
    const { data } = await client.query({
      collection_name: 'test_collection',
      expr: 'id > 0',
    });
    expect(data[0]).not.toBe(data[1]);
    for (const [index, row] of data.entries()) {
      expect(Object.getPrototypeOf(row)).toBe(Object.prototype);
      expect(Object.keys(row)).toEqual(fields_data.map(f => f.field_name));
      expect(row['__proto__']).toBe(String(index + 1));
    }
  });

  it('should encode nullable float vectors with valid_data and dense payload', async () => {
    const vectorField = await captureInsertField(DataType.FloatVector, [
      [1, 2],
      null,
      [3, 4],
    ]);

    expect(vectorField.valid_data).toEqual([true, false, true]);
    expect(vectorField.vectors.float_vector.data).toEqual([1, 2, 3, 4]);
  });

  it('should encode nullable binary vectors with valid_data and dense payload', async () => {
    const vectorField = await captureInsertField(
      DataType.BinaryVector,
      [[1], null, [2]],
      8
    );

    expect(vectorField.valid_data).toEqual([true, false, true]);
    expect(vectorField.vectors.binary_vector).toEqual(
      f32ArrayToBinaryBytes([1, 2])
    );
  });

  it('should encode nullable float16 vectors with valid_data and dense payload', async () => {
    const vectorField = await captureInsertField(DataType.Float16Vector, [
      [1, 2],
      null,
      [3, 4],
    ]);

    expect(vectorField.valid_data).toEqual([true, false, true]);
    expect(vectorField.vectors.float16_vector).toEqual(
      Buffer.concat([f32ArrayToF16Bytes([1, 2]), f32ArrayToF16Bytes([3, 4])])
    );
  });

  it('should encode nullable bfloat16 vectors with valid_data and dense payload', async () => {
    const vectorField = await captureInsertField(DataType.BFloat16Vector, [
      [1, 2],
      null,
      [3, 4],
    ]);

    expect(vectorField.valid_data).toEqual([true, false, true]);
    expect(vectorField.vectors.bfloat16_vector).toEqual(
      Buffer.concat([f32ArrayToBf16Bytes([1, 2]), f32ArrayToBf16Bytes([3, 4])])
    );
  });

  it('should encode nullable sparse vectors with valid_data and dense payload', async () => {
    const rows = [{ '0': 1 }, null, { '1': 2 }];
    const vectorField = await captureInsertField(
      DataType.SparseFloatVector,
      rows
    );

    expect(vectorField.valid_data).toEqual([true, false, true]);
    expect(vectorField.vectors.sparse_float_vector.contents).toEqual(
      sparseRowsToBytes([rows[0], rows[2]] as any)
    );
  });

  it('should encode nullable int8 vectors with valid_data and dense payload', async () => {
    const rows = [[1, 2], null, [3, 4]];
    const vectorField = await captureInsertField(DataType.Int8Vector, rows);

    expect(vectorField.valid_data).toEqual([true, false, true]);
    expect(vectorField.vectors.int8_vector).toEqual(
      int8VectorRowsToBytes([rows[0], rows[2]] as any)
    );
  });

  it('should reject unsupported top-level vector array element types', async () => {
    await expect(
      captureInsertParams(
        {
          status: { error_code: ErrorCode.SUCCESS, reason: '' },
          schema: {
            enable_dynamic_field: false,
            fields: [
              {
                name: 'id',
                data_type: DataType.Int64,
                is_primary_key: true,
                autoID: false,
                nullable: false,
                element_type: DataType.None,
              },
              {
                name: 'vectorArray',
                data_type: DataType.ArrayOfVector,
                element_type: DataType.VarChar,
                dim: '4',
                nullable: false,
              },
            ],
          },
          properties: [],
        },
        [{ id: 1, vectorArray: [['unsupported']] }]
      )
    ).rejects.toThrow(
      `ArrayOfVector element type is not supported: ${DataType.VarChar}`
    );
  });

  it('should encode top-level int8 vector arrays from vector rows and typed payloads', async () => {
    const rows = [
      { id: 1, vectorArray: [[1, -2, 3, -4], new Int8Array([5, -6, 7, -8])] },
      { id: 2, vectorArray: new Int8Array([9, -10, 11, -12]) },
    ];
    const insertParams = await captureInsertParams(
      {
        status: { error_code: ErrorCode.SUCCESS, reason: '' },
        schema: {
          enable_dynamic_field: false,
          fields: [
            {
              name: 'id',
              data_type: DataType.Int64,
              is_primary_key: true,
              autoID: false,
              nullable: false,
              element_type: DataType.None,
            },
            {
              name: 'vectorArray',
              data_type: DataType.ArrayOfVector,
              element_type: DataType.Int8Vector,
              dim: '4',
              nullable: false,
            },
          ],
        },
        properties: [],
      },
      rows
    );

    const vectorField = insertParams.fields_data.find(
      (field: any) => field.field_name === 'vectorArray'
    );

    expect(vectorField.vectors.vector_array.data).toEqual([
      {
        dim: 4,
        int8_vector: int8VectorRowsToBytes([
          [1, -2, 3, -4],
          new Int8Array([5, -6, 7, -8]),
        ]),
      },
      {
        dim: 4,
        int8_vector: Buffer.from(new Int8Array([9, -10, 11, -12]).buffer),
      },
    ]);
  });

  it('should encode struct int8 vector arrays from number arrays and typed arrays', async () => {
    const rows = [
      {
        id: 1,
        structArray: [
          { vector: [1, -2, 3, -4] },
          { vector: new Int8Array([5, -6, 7, -8]) },
        ],
      },
    ];
    const insertParams = await captureInsertParams(
      {
        status: { error_code: ErrorCode.SUCCESS, reason: '' },
        schema: {
          enable_dynamic_field: false,
          fields: [
            {
              name: 'id',
              data_type: DataType.Int64,
              is_primary_key: true,
              autoID: false,
              nullable: false,
              element_type: DataType.None,
            },
            {
              name: 'structArray',
              data_type: DataType.Array,
              element_type: DataType.Struct,
              max_capacity: '2',
              nullable: false,
              fields: [
                {
                  name: 'vector',
                  data_type: DataType.Int8Vector,
                  dim: '4',
                  nullable: false,
                },
              ],
            },
          ],
        },
        properties: [],
      },
      rows
    );

    const structField = insertParams.fields_data.find(
      (field: any) => field.field_name === 'structArray'
    );
    const vectorField = structField.struct_arrays.fields.find(
      (field: any) => field.field_name === 'vector'
    );

    expect(vectorField.vectors.vector_array.data).toEqual([
      {
        dim: 4,
        int8_vector: int8VectorRowsToBytes([
          [1, -2, 3, -4],
          new Int8Array([5, -6, 7, -8]),
        ]),
      },
    ]);
  });

  it('should encode all-null nullable vectors with valid_data and empty payload', async () => {
    const vectorField = await captureInsertField(DataType.FloatVector, [
      null,
      null,
    ]);

    expect(vectorField.valid_data).toEqual([false, false]);
    expect(vectorField.vectors.dim).toBe(2);
    expect(vectorField.vectors.float_vector.data).toEqual([]);
  });

  it('should expand compact nullable scalar payloads', () => {
    expect(
      processScalarData({
        valid_data: [true, false, true],
        scalars: {
          data: 'int_data',
          int_data: { data: [10, 30] },
        },
      })
    ).toEqual([10, null, 30]);
  });

  it('should preserve row-dense nullable scalar payload alignment', () => {
    expect(
      processScalarData({
        valid_data: [false, true, false],
        scalars: {
          data: 'array_data',
          array_data: {
            data: [
              { data: 'int_data', int_data: { data: [] } },
              { data: 'int_data', int_data: { data: [10] } },
              {},
            ],
          },
        },
      })
    ).toEqual([null, [10], null]);
  });

  it('should decode nullable struct arrays with scalar and vector children', () => {
    const result = processStructArraysData({
      valid_data: [true, false, true],
      struct_arrays: {
        fields: [
          {
            field_name: 'score',
            valid_data: [true, false, true],
            scalars: {
              data: 'array_data',
              array_data: {
                data: [
                  {
                    data: 'int_data',
                    int_data: { data: [1, 2] },
                  },
                  { data: 'int_data', int_data: { data: [3] } },
                ],
              },
            },
          },
          {
            field_name: 'embedding',
            valid_data: [true, false, true],
            vectors: {
              data: 'vector_array',
              vector_array: {
                data: [
                  {
                    data: 'float_vector',
                    dim: 2,
                    float_vector: { data: [1, 0, 0, 1] },
                  },
                  {
                    data: 'float_vector',
                    dim: 2,
                    float_vector: { data: [0.5, 0.5] },
                  },
                ],
              },
            },
          },
        ],
      },
    });

    expect(result).toEqual([
      [
        { score: 1, embedding: [1, 0] },
        { score: 2, embedding: [0, 1] },
      ],
      null,
      [{ score: 3, embedding: [0.5, 0.5] }],
    ]);
  });

  it('should decode nullable float vectors from valid_data and dense payload', () => {
    const result = processVectorData({
      valid_data: [true, false, true],
      vectors: {
        data: 'float_vector',
        dim: 2,
        float_vector: { data: [1, 2, 3, 4] },
      },
    });

    expect(result).toEqual([[1, 2], null, [3, 4]]);
  });

  it('should decode nullable binary vectors from valid_data and dense payload', () => {
    const result = processVectorData({
      valid_data: [true, false, true],
      vectors: {
        data: 'binary_vector',
        dim: 8,
        binary_vector: f32ArrayToBinaryBytes([1, 2]),
      },
    });

    expect(result).toEqual([[1], null, [2]]);
  });

  it('should decode nullable float16 vectors from valid_data and dense payload', () => {
    const result = processVectorData({
      valid_data: [true, false, true],
      vectors: {
        data: 'float16_vector',
        dim: 2,
        float16_vector: Buffer.concat([
          f32ArrayToF16Bytes([1, 2]),
          f32ArrayToF16Bytes([3, 4]),
        ]),
      },
    });

    expect(result[0]).toEqual([1, 2]);
    expect(result[1]).toBeNull();
    expect(result[2]).toEqual([3, 4]);
  });

  it('should decode nullable bfloat16 vectors from valid_data and dense payload', () => {
    const result = processVectorData({
      valid_data: [true, false, true],
      vectors: {
        data: 'bfloat16_vector',
        dim: 2,
        bfloat16_vector: Buffer.concat([
          f32ArrayToBf16Bytes([1, 2]),
          f32ArrayToBf16Bytes([3, 4]),
        ]),
      },
    });

    expect(result[0]).toEqual([1, 2]);
    expect(result[1]).toBeNull();
    expect(result[2]).toEqual([3, 4]);
  });

  it('should decode nullable sparse vectors from valid_data and dense payload', () => {
    const result = processVectorData({
      valid_data: [true, false, true],
      vectors: {
        data: 'sparse_float_vector',
        dim: 2,
        sparse_float_vector: {
          dim: 2,
          contents: sparseRowsToBytes([{ '0': 1 }, { '1': 2 }]).map(bytes =>
            Buffer.from(bytes)
          ),
        },
      },
    });

    expect(result).toEqual([{ '0': 1 }, null, { '1': 2 }]);
  });

  it('should decode nullable int8 vectors from valid_data and dense payload', () => {
    const result = processVectorData({
      valid_data: [true, false, true],
      vectors: {
        data: 'int8_vector',
        dim: 2,
        int8_vector: int8VectorRowsToBytes([
          [1, 2],
          [3, 4],
        ]),
      },
    });

    expect(result).toEqual([[1, 2], null, [3, 4]]);
  });

  it('should expand query rows with element indices into offset rows', async () => {
    const client = new MilvusClient({
      address: 'localhost:19530',
      __SKIP_CONNECT__: true,
    });
    const response: any = {
      status: { error_code: 'Success', reason: '' },
      fields_data: [
        {
          type: 'Int64',
          field_name: 'id',
          field_id: '101',
          is_dynamic: false,
          scalars: {
            long_data: { data: ['1', '2'] },
            data: 'long_data',
          },
          field: 'scalars',
        },
        {
          type: 'VarChar',
          field_name: 'name',
          field_id: '102',
          is_dynamic: false,
          scalars: {
            string_data: { data: ['first', 'second'] },
            data: 'string_data',
          },
          field: 'scalars',
        },
      ],
      element_indices: [
        { indices: { data: ['0', '2'] } },
        { indices: { data: ['1'] } },
      ],
    };
    (client as any).channelPool = {
      acquire: jest.fn().mockResolvedValue({
        Query: (_params: any, _options: any, cb: any) => cb(null, response),
      }),
      release: jest.fn(),
    };

    const result = await client.query({
      collection_name: 'test_collection',
      expr: 'id > 0',
      output_fields: ['id', 'name'],
    });

    expect(result.data).toEqual([
      { id: '1', name: 'first', offset: '0' },
      { id: '1', name: 'first', offset: '2' },
      { id: '2', name: 'second', offset: '1' },
    ]);
  });

  it('should return query rows unchanged when element indices are empty', async () => {
    const client = new MilvusClient({
      address: 'localhost:19530',
      __SKIP_CONNECT__: true,
    });
    const response: any = {
      status: { error_code: 'Success', reason: '' },
      fields_data: [
        {
          type: 'Int64',
          field_name: 'id',
          field_id: '101',
          is_dynamic: false,
          scalars: {
            long_data: { data: ['1', '2'] },
            data: 'long_data',
          },
          field: 'scalars',
        },
      ],
      element_indices: [],
    };
    (client as any).channelPool = {
      acquire: jest.fn().mockResolvedValue({
        Query: (_params: any, _options: any, cb: any) => cb(null, response),
      }),
      release: jest.fn(),
    };

    const result = await client.query({
      collection_name: 'test_collection',
      expr: 'id > 0',
      output_fields: ['id'],
    });

    expect(result.data).toEqual([{ id: '1' }, { id: '2' }]);
  });

  it('should reject query element indices that do not match row count', async () => {
    const client = new MilvusClient({
      address: 'localhost:19530',
      __SKIP_CONNECT__: true,
    });
    const response: any = {
      status: { error_code: 'Success', reason: '' },
      fields_data: [
        {
          type: 'Int64',
          field_name: 'id',
          field_id: '101',
          is_dynamic: false,
          scalars: {
            long_data: { data: ['1', '2'] },
            data: 'long_data',
          },
          field: 'scalars',
        },
      ],
      element_indices: [{ indices: { data: ['0'] } }],
    };
    (client as any).channelPool = {
      acquire: jest.fn().mockResolvedValue({
        Query: (_params: any, _options: any, cb: any) => cb(null, response),
      }),
      release: jest.fn(),
    };

    await expect(
      client.query({
        collection_name: 'test_collection',
        expr: 'id > 0',
        output_fields: ['id'],
      })
    ).rejects.toThrow('element_indices length (1) != query result length (2)');
  });

  it('should return an empty object when data is empty', () => {
    const data = {};
    const fieldsDataMap = new Map();
    const dynamicField = 'dynamic';
    const result = buildDynamicRow(data, fieldsDataMap, dynamicField, []);
    expect(result).toEqual({});
  });

  it('should return an object with dynamicField key when all data contains keys not in fieldsDataMap', () => {
    const data = { key: 'value', key2: 'value2' };
    const fieldsDataMap = new Map();
    const dynamicField = 'dynamic';
    const ignoreFields = ['key2'];
    const result = buildDynamicRow(
      data,
      fieldsDataMap,
      dynamicField,
      ignoreFields
    );
    expect(result).toEqual({ [dynamicField]: { key: 'value' } });
  });

  it('should return an object with dynamicField key when some data contains keys not in fieldsDataMap', () => {
    const data = { key1: 'value1', key2: 'value2' };
    const fieldsDataMap = new Map([
      [
        'key1',
        {
          name: 'key1',
          type: DataType.VarChar,
          data: [{ key1: 'value1' }],
          fieldMap: new Map(),
        } as _Field,
      ],
    ]);
    const dynamicField = 'dynamic';
    const result = buildDynamicRow(data, fieldsDataMap, dynamicField, []);
    expect(result).toEqual({
      key1: 'value1',
      [dynamicField]: { key2: 'value2' },
    });
  });

  it('should return an object with keys from data and fieldsDataMap', () => {
    const data = { key1: 'value1', key2: null };
    const fieldsDataMap = new Map([
      [
        'key1',
        {
          name: 'key1',
          type: DataType.VarChar,
          data: [{ key1: 'value1' }],
          fieldMap: new Map(),
        } as _Field,
      ],
      [
        'key2',
        {
          name: 'key2',
          type: DataType.VarChar,
          data: [{ key2: null }],
          fieldMap: new Map(),
        } as _Field,
      ],
    ]);
    const dynamicField = 'dynamic';
    const result = buildDynamicRow(data, fieldsDataMap, dynamicField, []);
    expect(result).toEqual({
      [dynamicField]: {},
      key1: 'value1',
      key2: null,
    });
  });

  it('should return an object with dynamicField key when data contains keys not in fieldsDataMap', () => {
    const data = { key1: 'value1', key2: 'value2' };
    const fieldsDataMap = new Map([
      [
        'key1',
        {
          name: 'key1',
          type: DataType.VarChar,
          data: [{ key1: 'value1' }],
          fieldMap: new Map(),
        } as _Field,
      ],
    ]);
    const dynamicField = 'dynamic';
    const result = buildDynamicRow(data, fieldsDataMap, dynamicField, []);
    expect(result).toEqual({
      key1: 'value1',
      [dynamicField]: { key2: 'value2' },
    });
  });

  it('should keep typed array vectors when building a dynamic row', () => {
    const int8 = new Int8Array([1, -2, 3, -4]);
    const f16 = new Uint8Array([1, 2, 3, 4]);
    const fieldsDataMap = new Map([
      ['int8', { name: 'int8', type: DataType.Int8Vector } as _Field],
      ['f16', { name: 'f16', type: DataType.Float16Vector } as _Field],
    ]);
    const result = buildDynamicRow(
      { int8, f16, extra: 1 },
      fieldsDataMap,
      'dynamic',
      []
    );
    expect(result.int8).toBeInstanceOf(Int8Array);
    expect(result.int8).toEqual(int8);
    expect(result.f16).toBeInstanceOf(Uint8Array);
    expect(result.f16).toEqual(f16);
    expect(result.dynamic).toEqual({ extra: 1 });
  });

  it('should insert typed array vectors into a collection with dynamic field', async () => {
    const client = new MilvusClient({
      address: 'localhost:19530',
      __SKIP_CONNECT__: true,
    });
    (client as any).describeCollection = jest.fn().mockResolvedValue({
      status: { error_code: ErrorCode.SUCCESS, reason: '' },
      schema: {
        enable_dynamic_field: true,
        fields: [
          {
            name: 'id',
            data_type: DataType.Int64,
            is_primary_key: true,
            autoID: false,
            nullable: false,
            element_type: DataType.None,
          },
          {
            name: 'int8',
            data_type: DataType.Int8Vector,
            dim: 4,
            nullable: false,
            element_type: DataType.None,
          },
          {
            name: 'f16',
            data_type: DataType.Float16Vector,
            dim: 2,
            nullable: false,
            element_type: DataType.None,
          },
        ],
      },
      properties: [],
    });
    let request: any;
    const rpc = jest.fn((params: any, options: any, callback: any) => {
      request = params;
      callback(null, {
        status: { error_code: ErrorCode.SUCCESS, reason: '' },
      });
    });
    (client as any).channelPool = {
      acquire: jest.fn().mockResolvedValue({ Insert: rpc }),
      release: jest.fn(),
    };

    await client.insert({
      collection_name: 'test_collection',
      fields_data: [
        {
          id: 1,
          int8: new Int8Array([1, -2, 3, -4]),
          f16: new Uint8Array([1, 2, 3, 4]),
          extra: 'a',
        },
      ],
    });

    const getField = (name: string) =>
      request.fields_data.find((f: any) => f.field_name === name);
    expect(Array.from(getField('int8').vectors.int8_vector)).toEqual([
      1, 254, 3, 252,
    ]);
    expect(Array.from(getField('f16').vectors.float16_vector)).toEqual([
      1, 2, 3, 4,
    ]);
  });

  describe('buildFieldData', () => {
    describe('Basic scalar types', () => {
      it('should handle Bool type', () => {
        const row = { boolField: true };
        const field = {
          type: DataType.Bool,
          name: 'boolField',
          fieldMap: new Map(),
        } as _Field;

        const result = buildFieldData(row, field);
        expect(result).toBe(true);
      });

      it('should handle Int8 type', () => {
        const row = { int8Field: 127 };
        const field = {
          type: DataType.Int8,
          name: 'int8Field',
          fieldMap: new Map(),
        } as _Field;

        const result = buildFieldData(row, field);
        expect(result).toBe(127);
      });

      it('should handle Int16 type', () => {
        const row = { int16Field: 32767 };
        const field = {
          type: DataType.Int16,
          name: 'int16Field',
          fieldMap: new Map(),
        } as _Field;

        const result = buildFieldData(row, field);
        expect(result).toBe(32767);
      });

      it('should handle Int32 type', () => {
        const row = { int32Field: 2147483647 };
        const field = {
          type: DataType.Int32,
          name: 'int32Field',
          fieldMap: new Map(),
        } as _Field;

        const result = buildFieldData(row, field);
        expect(result).toBe(2147483647);
      });

      it('should handle Int64 type', () => {
        const row = { int64Field: 9223372036854775807 };
        const field = {
          type: DataType.Int64,
          name: 'int64Field',
          fieldMap: new Map(),
        } as _Field;

        const result = buildFieldData(row, field);
        expect(result).toBe(9223372036854775807);
      });

      it('should handle Float type', () => {
        const row = { floatField: 3.14 };
        const field = {
          type: DataType.Float,
          name: 'floatField',
          fieldMap: new Map(),
        } as _Field;

        const result = buildFieldData(row, field);
        expect(result).toBe(3.14);
      });

      it('should handle Double type', () => {
        const row = { doubleField: 3.14159265359 };
        const field = {
          type: DataType.Double,
          name: 'doubleField',
          fieldMap: new Map(),
        } as _Field;

        const result = buildFieldData(row, field);
        expect(result).toBe(3.14159265359);
      });

      it('should handle VarChar type', () => {
        const row = { varcharField: 'hello world' };
        const field = {
          type: DataType.VarChar,
          name: 'varcharField',
          fieldMap: new Map(),
        } as _Field;

        const result = buildFieldData(row, field);
        expect(result).toBe('hello world');
      });

      it('should handle None type', () => {
        const row = { noneField: null };
        const field = {
          type: DataType.None,
          name: 'noneField',
          fieldMap: new Map(),
        } as _Field;

        const result = buildFieldData(row, field);
        expect(result).toBeUndefined();
      });

      it('should return undefined for null values in default case', () => {
        const row = { someField: null };
        const field = {
          type: DataType.Geometry, // Some type not handled in switch
          name: 'someField',
          fieldMap: new Map(),
        } as _Field;

        const result = buildFieldData(row, field);
        expect(result).toBeUndefined();
      });

      it('should return value for non-null values in default case', () => {
        const row = { someField: 'some value' };
        const field = {
          type: DataType.Geometry, // Some type not handled in switch
          name: 'someField',
          fieldMap: new Map(),
        } as _Field;

        const result = buildFieldData(row, field);
        expect(result).toBe('some value');
      });
    });

    describe('Vector types', () => {
      it('should handle BinaryVector type', () => {
        const row = { binaryVector: [1, 0, 1, 0] };
        const field = {
          type: DataType.BinaryVector,
          name: 'binaryVector',
          fieldMap: new Map(),
        } as _Field;

        const result = buildFieldData(row, field);
        expect(result).toEqual([1, 0, 1, 0]);
      });

      it('should handle FloatVector type', () => {
        const row = { floatVector: [1.1, 2.2, 3.3] };
        const field = {
          type: DataType.FloatVector,
          name: 'floatVector',
          fieldMap: new Map(),
        } as _Field;

        const result = buildFieldData(row, field);
        expect(result).toEqual([1.1, 2.2, 3.3]);
      });

      it('should handle Int8Vector type', () => {
        const row = { int8Vector: [1, -1, 127, -128] };
        const field = {
          type: DataType.Int8Vector,
          name: 'int8Vector',
          fieldMap: new Map(),
        } as _Field;

        const result = buildFieldData(row, field);
        expect(result).toEqual([1, -1, 127, -128]);
      });
    });

    describe('Special vector types with transformers', () => {
      it('should handle BFloat16Vector with float32 array input', () => {
        const row = { bf16Vector: [1.1, 2.2, 3.3] };
        const field = {
          type: DataType.BFloat16Vector,
          name: 'bf16Vector',
          fieldMap: new Map(),
        } as _Field;

        const result = buildFieldData(row, field);
        expect(result).toBeDefined();
        expect(typeof result).toBe('object');
      });

      it('should handle BFloat16Vector with non-float32 input', () => {
        const row = { bf16Vector: 'not an array' };
        const field = {
          type: DataType.BFloat16Vector,
          name: 'bf16Vector',
          fieldMap: new Map(),
        } as _Field;

        const result = buildFieldData(row, field);
        expect(result).toBe('not an array');
      });

      it('should handle BFloat16Vector with custom transformer', () => {
        const customTransformer = jest.fn().mockReturnValue('transformed');
        const transformers = {
          [DataType.BFloat16Vector]: customTransformer,
        };

        const row = { bf16Vector: [1.1, 2.2, 3.3] };
        const field = {
          type: DataType.BFloat16Vector,
          name: 'bf16Vector',
          fieldMap: new Map(),
        } as _Field;

        const result = buildFieldData(row, field, transformers);
        expect(customTransformer).toHaveBeenCalledWith([1.1, 2.2, 3.3]);
        expect(result).toBe('transformed');
      });

      it('should handle Float16Vector with float32 array input', () => {
        const row = { f16Vector: [1.1, 2.2, 3.3] };
        const field = {
          type: DataType.Float16Vector,
          name: 'f16Vector',
          fieldMap: new Map(),
        } as _Field;

        const result = buildFieldData(row, field);
        expect(result).toBeDefined();
        expect(typeof result).toBe('object');
      });

      it('should handle Float16Vector with non-float32 input', () => {
        const row = { f16Vector: 'not an array' };
        const field = {
          type: DataType.Float16Vector,
          name: 'f16Vector',
          fieldMap: new Map(),
        } as _Field;

        const result = buildFieldData(row, field);
        expect(result).toBe('not an array');
      });

      it('should handle Float16Vector with custom transformer', () => {
        const customTransformer = jest.fn().mockReturnValue('transformed');
        const transformers = {
          [DataType.Float16Vector]: customTransformer,
        };

        const row = { f16Vector: [1.1, 2.2, 3.3] };
        const field = {
          type: DataType.Float16Vector,
          name: 'f16Vector',
          fieldMap: new Map(),
        } as _Field;

        const result = buildFieldData(row, field, transformers);
        expect(customTransformer).toHaveBeenCalledWith([1.1, 2.2, 3.3]);
        expect(result).toBe('transformed');
      });
    });

    describe('ArrayOfVector type', () => {
      it('should handle Float16Vector with non-float32 input', () => {
        const row = { vectorArray: new Uint8Array([1, 2, 3, 4]) };
        const field = {
          type: DataType.ArrayOfVector,
          elementType: DataType.Float16Vector,
          name: 'vectorArray',
          fieldMap: new Map(),
        } as _Field;

        const result = buildFieldData(row, field);
        expect(result).toEqual(new Uint8Array([1, 2, 3, 4]));
      });
    });

    describe('JSON type', () => {
      it('should handle JSON type with object value', () => {
        const row = { jsonField: { key: 'value', nested: { num: 123 } } };
        const field = {
          type: DataType.JSON,
          name: 'jsonField',
          fieldMap: new Map(),
        } as _Field;

        const result = buildFieldData(row, field);
        expect(Buffer.isBuffer(result)).toBe(true);
        expect(JSON.parse((result as Buffer).toString())).toEqual({
          key: 'value',
          nested: { num: 123 },
        });
      });

      it('should handle JSON type with null value', () => {
        const row = { jsonField: null };
        const field = {
          type: DataType.JSON,
          name: 'jsonField',
          fieldMap: new Map(),
        } as _Field;

        const result = buildFieldData(row, field);
        expect(result).toBeUndefined();
      });

      it('should handle JSON type with undefined value', () => {
        const row = { jsonField: undefined };
        const field = {
          type: DataType.JSON,
          name: 'jsonField',
          fieldMap: new Map(),
        } as _Field;

        const result = buildFieldData(row, field);
        expect(result).toBeUndefined();
      });
    });

    describe('Array type (non-struct)', () => {
      it('should handle Array type with null value', () => {
        const row = { arrayField: null };
        const field = {
          type: DataType.Array,
          elementType: DataType.Int32,
          name: 'arrayField',
          fieldMap: new Map(),
        } as _Field;

        const result = buildFieldData(row, field);
        expect(result).toBeUndefined();
      });

      it('should handle Array type with non-null value', () => {
        const row = { arrayField: [1, 2, 3] };
        const field = {
          type: DataType.Array,
          elementType: DataType.Int32,
          name: 'arrayField',
          fieldMap: new Map(),
        } as _Field;

        const result = buildFieldData(row, field);
        expect(result).toEqual([1, 2, 3]);
      });
    });

    describe('Array type with Struct element', () => {
      it('should handle Array of Struct with valid fields', () => {
        const row = {
          structArray: [
            { age: 25, name: 'John' },
            { age: 30, name: 'Jane' },
          ],
        };

        const field = {
          type: DataType.Array,
          elementType: DataType.Struct,
          name: 'structArray',
          fieldMap: new Map([
            [
              'age',
              {
                type: DataType.Int32,
                name: 'age',
                data: [],
                fieldMap: new Map(),
                nullable: false,
                default_value: undefined,
              },
            ],
            [
              'name',
              {
                type: DataType.VarChar,
                name: 'name',
                data: [],
                fieldMap: new Map(),
                nullable: false,
                default_value: undefined,
              },
            ],
          ]),
          data: [],
          nullable: false,
          default_value: undefined,
        } as _Field;

        const result = buildFieldData(row, field, undefined, 0);

        // For Array of Struct, buildFieldData returns the original data
        expect(result).toEqual([
          { age: 25, name: 'John' },
          { age: 30, name: 'Jane' },
        ]);

        // The function processes struct data and stores it in field.data
        // Each struct element contributes one value to the data array
        expect(field.fieldMap.get('age')!.data[0]).toEqual([25, 30]);
        expect(field.fieldMap.get('name')!.data[0]).toEqual(['John', 'Jane']);
      });

      it('should handle Array of Struct with vector fields', () => {
        const row = {
          structArray: [
            { age: 25, vector: [1, 2, 3] },
            { age: 30, vector: [4, 5, 6] },
          ],
        };

        const field = {
          type: DataType.Array,
          elementType: DataType.Struct,
          name: 'structArray',
          fieldMap: new Map([
            [
              'age',
              {
                type: DataType.Int32,
                name: 'age',
                data: [],
                fieldMap: new Map(),
                nullable: false,
                default_value: undefined,
              },
            ],
            [
              'vector',
              {
                type: DataType.FloatVector,
                elementType: DataType.FloatVector,
                name: 'vector',
                data: [],
                fieldMap: new Map(),
                nullable: false,
                default_value: undefined,
              },
            ],
          ]),
          data: [],
          nullable: false,
          default_value: undefined,
        } as _Field;

        const result = buildFieldData(row, field, undefined, 0);

        // For Array of Struct, buildFieldData returns the original data
        expect(result).toEqual([
          { age: 25, vector: [1, 2, 3] },
          { age: 30, vector: [4, 5, 6] },
        ]);

        // Vector fields should be spread into the array
        expect(field.fieldMap.get('age')!.data[0]).toEqual([25, 30]);
        expect(field.fieldMap.get('vector')!.data[0]).toEqual([
          1, 2, 3, 4, 5, 6,
        ]);
      });

      it('should handle Array of Struct with binary vector fields', () => {
        const row = {
          structArray: [
            { age: 25, vector: [1, 0, 1] },
            { age: 30, vector: [0, 1, 0] },
          ],
        };

        const field = {
          type: DataType.Array,
          elementType: DataType.Struct,
          name: 'structArray',
          fieldMap: new Map([
            [
              'age',
              {
                type: DataType.Int32,
                name: 'age',
                data: [],
                fieldMap: new Map(),
                nullable: false,
                default_value: undefined,
              },
            ],
            [
              'vector',
              {
                type: DataType.BinaryVector,
                elementType: DataType.BinaryVector,
                name: 'vector',
                data: [],
                fieldMap: new Map(),
                nullable: false,
                default_value: undefined,
              },
            ],
          ]),
          data: [],
          nullable: false,
          default_value: undefined,
        } as _Field;

        const result = buildFieldData(row, field, undefined, 0);

        // For Array of Struct, buildFieldData returns the original data
        expect(result).toEqual([
          { age: 25, vector: [1, 0, 1] },
          { age: 30, vector: [0, 1, 0] },
        ]);

        // Binary vector fields should be spread into the array
        expect(field.fieldMap.get('age')!.data[0]).toEqual([25, 30]);
        expect(field.fieldMap.get('vector')!.data[0]).toEqual([
          1, 0, 1, 0, 1, 0,
        ]);
      });

      it('should throw error for missing struct field', () => {
        const row = {
          structArray: [{ age: 25, unknownField: 'value' }],
        };

        const field = {
          type: DataType.Array,
          elementType: DataType.Struct,
          name: 'structArray',
          fieldMap: new Map([
            [
              'age',
              {
                type: DataType.Int32,
                name: 'age',
                data: [],
                fieldMap: new Map(),
                nullable: false,
                default_value: undefined,
              },
            ],
          ]),
          data: [],
          nullable: false,
          default_value: undefined,
        } as _Field;

        expect(() => {
          buildFieldData(row, field, undefined, 0);
        }).toThrow(
          `${ERROR_REASONS.INSERT_CHECK_WRONG_FIELD} in struct at index 0`
        );
      });

      it('should handle Array of Struct with transformers', () => {
        const customTransformer = jest.fn().mockReturnValue('transformed');
        const transformers = {
          [DataType.BFloat16Vector]: customTransformer,
        };

        const row = {
          structArray: [{ age: 25, vector: [1.1, 2.2, 3.3] }],
        };

        const field = {
          type: DataType.Array,
          elementType: DataType.Struct,
          name: 'structArray',
          fieldMap: new Map([
            [
              'age',
              {
                type: DataType.Int32,
                name: 'age',
                data: [],
                fieldMap: new Map(),
                nullable: false,
                default_value: undefined,
              },
            ],
            [
              'vector',
              {
                type: DataType.BFloat16Vector,
                elementType: DataType.BFloat16Vector,
                name: 'vector',
                data: [],
                fieldMap: new Map(),
                nullable: false,
                default_value: undefined,
              },
            ],
          ]),
          data: [],
          nullable: false,
          default_value: undefined,
        } as _Field;

        const result = buildFieldData(row, field, transformers, 0);

        // For Array of Struct, buildFieldData returns the original data
        expect(result).toEqual([{ age: 25, vector: [1.1, 2.2, 3.3] }]);

        expect(field.fieldMap.get('age')!.data[0]).toEqual([25]);
        expect(customTransformer).toHaveBeenCalled();
      });
    });
  });
});
