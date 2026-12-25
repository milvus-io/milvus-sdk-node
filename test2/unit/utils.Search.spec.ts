import path from 'path';
import protobuf from 'protobufjs';
import {
  ERROR_REASONS,
  getGRPCService,
  LOADER_OPTIONS,
  SearchSimpleReq,
  DataType,
  DEFAULT_DYNAMIC_FIELD,
  formatSearchResult,
  _Field,
  formatSearchData,
  buildSearchRequest,
  formatExprValues,
  FunctionType,
  buildSearchParams,
  PlaceholderType,
  buildPlaceholderGroupBytes,
  CLUSTER_ID,
  findKeyValue,
  RRFRanker,
  DslType,
} from '../../milvus';
describe('utils/Search', () => {
  it('requests all fields on the wire when search output_fields is omitted', () => {
    // path
    const milvusProtoPath = path.resolve(
      __dirname,
      '../../proto/proto/milvus.proto'
    );
    const milvusProto = protobuf.loadSync(milvusProtoPath);

    const searchParams = {
      collection_name: 'test',
      data: [
        [1, 2, 3],
        [4, 5, 6],
      ],
      expr: 'id > {value}',
      exprValues: { value: 1 },
    };

    const describeCollectionResponse = {
      status: { error_code: 'Success', reason: '' },
      collection_name: 'test',
      collectionID: 0,
      consistency_level: 'Session',
      num_partitions: '0',
      aliases: [],
      virtual_channel_names: {},
      physical_channel_names: {},
      start_positions: [],
      shards_num: 1,
      created_timestamp: '0',
      created_utc_timestamp: '0',
      properties: [],
      db_name: '',
      schema: {
        name: 'test',
        description: '',
        enable_dynamic_field: false,
        autoID: false,
        fields: [
          {
            name: 'id',
            fieldID: '1',
            dataType: 5,
            is_primary_key: true,
            description: 'id field',
            data_type: 'Int64',
            type_params: [],
            index_params: [],
          },
          {
            name: 'vector',
            fieldID: '2',
            dataType: 101,
            is_primary_key: false,
            description: 'vector field',
            data_type: 'FloatVector',
            type_params: [{ key: 'dim', value: '3' }],
            index_params: [],
          },
        ],
      },
      anns_fields: {
        vector: {
          data_type: 'FloatVector',
          dataType: 101,
          type_params: [{ key: 'dim', value: '3' }],
          index_params: [],
        },
      },
    } as any;

    const result = buildSearchRequest(
      searchParams,
      describeCollectionResponse,
      milvusProto
    );

    expect(result.isHybridSearch).toEqual(false);
    expect(result.request.collection_name).toEqual('test');
    const search = getGRPCService(
      { serviceName: 'milvus.proto.milvus.MilvusService' },
      LOADER_OPTIONS
    ).service.Search;
    const request = search.requestDeserialize(
      search.requestSerialize(result.request)
    );
    expect(request.output_fields).toEqual(['*']);
    expect(result.request.consistency_level).toEqual('Session');
    expect((result.request as any).dsl).toEqual('id > {value}');
    expect((result.request as any).expr_template_values).toEqual(
      formatExprValues({ value: 1 })
    );
    expect(result.nq).toEqual(2);
    const searchParamsKeyValuePairArray = (result.request as any).search_params;

    // transform key value to object
    const searchParamsKeyValuePairObject = searchParamsKeyValuePairArray.reduce(
      (acc: any, { key, value }: any) => {
        acc[key] = value;
        return acc;
      },
      {}
    );

    expect(searchParamsKeyValuePairObject.anns_field).toEqual('vector');
    expect(searchParamsKeyValuePairObject.params).toEqual('{}');
    expect(searchParamsKeyValuePairObject.topk).toEqual(100);
    expect(searchParamsKeyValuePairObject.offset).toEqual(0);
    expect(searchParamsKeyValuePairObject.metric_type).toEqual('');
    expect(searchParamsKeyValuePairObject.ignore_growing).toEqual(false);
  });

  it('should add cluster_id to search params for search request', () => {
    const milvusProtoPath = path.resolve(
      __dirname,
      '../../proto/proto/milvus.proto'
    );
    const milvusProto = protobuf.loadSync(milvusProtoPath);
    const describeCollectionResponse = {
      status: { error_code: 'Success', reason: '' },
      collection_name: 'test',
      collectionID: 0,
      consistency_level: 'Session',
      schema: {
        fields: [
          { name: 'id', dataType: DataType.Int64, is_primary_key: true },
          {
            name: 'vector',
            dataType: DataType.FloatVector,
            data_type: 'FloatVector',
            type_params: [{ key: 'dim', value: '3' }],
            index_params: [],
          },
        ],
      },
      anns_fields: {
        vector: {
          dataType: DataType.FloatVector,
          data_type: 'FloatVector',
          type_params: [{ key: 'dim', value: '3' }],
          index_params: [],
        },
      },
    } as any;

    const result = buildSearchRequest(
      {
        collection_name: 'test',
        data: [1, 2, 3],
        cluster_id: 'in07-xxx',
      },
      describeCollectionResponse,
      milvusProto
    );

    expect(
      findKeyValue((result.request as any).search_params, CLUSTER_ID)
    ).toBe('in07-xxx');
  });

  it('should add cluster_id to rank params for hybrid search request', () => {
    const milvusProtoPath = path.resolve(
      __dirname,
      '../../proto/proto/milvus.proto'
    );
    const milvusProto = protobuf.loadSync(milvusProtoPath);
    const describeCollectionResponse = {
      status: { error_code: 'Success', reason: '' },
      collection_name: 'test',
      collectionID: 0,
      consistency_level: 'Session',
      schema: {
        fields: [
          { name: 'id', dataType: DataType.Int64, is_primary_key: true },
          {
            name: 'vector',
            dataType: DataType.FloatVector,
            data_type: 'FloatVector',
            type_params: [{ key: 'dim', value: '3' }],
            index_params: [],
          },
        ],
      },
      anns_fields: {
        vector: {
          dataType: DataType.FloatVector,
          data_type: 'FloatVector',
          type_params: [{ key: 'dim', value: '3' }],
          index_params: [],
        },
      },
    } as any;

    const result = buildSearchRequest(
      {
        collection_name: 'test',
        data: [{ data: [1, 2, 3], anns_field: 'vector' }],
        rerank: RRFRanker(),
        limit: 10,
        cluster_id: 'in07-xxx',
      },
      describeCollectionResponse,
      milvusProto
    );

    expect(findKeyValue((result.request as any).rank_params, CLUSTER_ID)).toBe(
      'in07-xxx'
    );
  });

  it('should build search request with rerank function correctly', () => {
    // path
    const milvusProtoPath = path.resolve(
      __dirname,
      '../../proto/proto/milvus.proto'
    );
    const milvusProto = protobuf.loadSync(milvusProtoPath);

    const searchParams = {
      collection_name: 'test',
      data: [1, 2, 3],
      rerank: {
        name: 'rerank',
        type: FunctionType.RERANK,
        input_field_names: ['int_field'],
        params: {
          reranker: 'decay',
          function: 'exp',
          origin: 100,
          offset: 0,
          decay: 0.5,
          scale: 100,
        },
      },
      limit: 1,
      round_decimal: -1,
      filter: 'id > {value}',
      output_fields: ['*'],
      exprValues: { value: 1 },
    };

    const describeCollectionResponse = {
      status: { error_code: 'Success', reason: '' },
      collection_name: 'test',
      collectionID: 0,
      consistency_level: 'Session',
      num_partitions: '0',
      aliases: [],
      virtual_channel_names: {},
      physical_channel_names: {},
      start_positions: [],
      shards_num: 1,
      created_timestamp: '0',
      created_utc_timestamp: '0',
      properties: [],
      db_name: '',
      schema: {
        name: 'test',
        description: '',
        enable_dynamic_field: false,
        autoID: false,
        fields: [
          {
            name: 'id',
            fieldID: '1',
            dataType: 5,
            is_primary_key: true,
            description: 'id field',
            data_type: 'Int64',
            type_params: [],
            index_params: [],
          },
          {
            name: 'int_field',
            fieldID: '2',
            dataType: 5,
            is_primary_key: false,
            description: 'int field',
          },
          {
            name: 'sparse',
            fieldID: '3',
            dataType: 102,
            _placeholderType: 102,
            is_primary_key: false,
            description: 'sparse field',
          },
          {
            name: 'vector',
            fieldID: '2',
            dataType: 101,
            _placeholderType: 101,
            is_primary_key: false,
            description: 'vector field',
            data_type: 'FloatVector',
            type_params: [{ key: 'dim', value: '3' }],
            index_params: [],
          },
        ],
      },
      anns_fields: {
        sparse: {
          data_type: 'SparseFloatVector',
          type_params: [{ key: 'dim', value: '3' }],
          dataType: 102,
          _placeholderType: 102,
          index_params: [],
        },
        vector: {
          data_type: 'FloatVector',
          type_params: [{ key: 'dim', value: '3' }],
          dataType: 101,
          _placeholderType: 101,
          index_params: [],
        },
      },
    } as any;

    const result = buildSearchRequest(
      searchParams,
      describeCollectionResponse,
      milvusProto
    );

    expect(result.isHybridSearch).toEqual(false);
    expect(result.request.collection_name).toEqual('test');
    expect(result.request.output_fields).toEqual(['*']);
    expect(result.request.consistency_level).toEqual('Session');
    expect(result.nq).toEqual(1);
    expect((result.request as any).dsl).toEqual('id > {value}');
    expect((result.request as any).expr_template_values).toEqual(
      formatExprValues({ value: 1 })
    );
    expect(result.request.function_score).toEqual({
      functions: [
        {
          name: 'rerank',
          type: 3,
          params: [
            {
              key: 'reranker',
              value: 'decay',
            },
            { key: 'function', value: 'exp' },
            { key: 'origin', value: '100' },
            { key: 'offset', value: '0' },
            { key: 'decay', value: '0.5' },
            { key: 'scale', value: '100' },
          ],
          input_field_names: ['int_field'],
          output_field_names: [],
        },
      ],
      params: [],
    });

    const searchParams2 = {
      collection_name: 'test',
      limit: 1,
      data: [
        {
          data: 'apple',
          anns_field: 'sparse',
          params: { nprobe: 2 },
          exprValues: { value: 1 },
          output_fields: ['*'],
        },
        {
          data: [1, 2, 3, 4],
          anns_field: 'vector',
        },
      ],
      rerank: {
        name: 'rerank',
        type: FunctionType.RERANK,
        input_field_names: ['int_field'],
        params: {
          reranker: 'decay',
          function: 'exp',
          origin: 100,
          offset: 0,
          decay: 0.5,
          scale: 100,
        },
      },

      expr: 'id > {value}',
    };

    const result2 = buildSearchRequest(
      searchParams2,
      describeCollectionResponse,
      milvusProto
    );

    expect(result2.isHybridSearch).toEqual(true);
    expect(result2.request.requests![0].expr_template_values).toEqual(
      formatExprValues({ value: 1 })
    );
    expect(result2.request.requests![0].dsl).toEqual('id > {value}');
    expect(result2.request.function_score).toEqual({
      functions: [
        {
          name: 'rerank',
          type: 3,
          params: [
            { key: 'reranker', value: 'decay' },
            { key: 'function', value: 'exp' },
            { key: 'origin', value: '100' },
            { key: 'offset', value: '0' },
            { key: 'decay', value: '0.5' },
            { key: 'scale', value: '100' },
          ],
          input_field_names: ['int_field'],
          output_field_names: [],
        },
      ],
      params: [],
    });

    // test rank_params
    expect(result2.request.rank_params).toEqual([
      { key: 'round_decimal', value: -1 },
      { key: 'limit', value: 1 },
      { key: 'offset', value: 0 },
    ]);
  });

  it('should build hybrid search request correctly', () => {
    // path
    const milvusProtoPath = path.resolve(
      __dirname,
      '../../proto/proto/milvus.proto'
    );
    const milvusProto = protobuf.loadSync(milvusProtoPath);

    const searchParams = {
      collection_name: 'test',
      data: [
        {
          data: [1, 2, 3, 4, 5, 6, 7, 8],
          anns_field: 'vector',
          params: { nprobe: 2, order_by_fields: 'sub_price:desc' },
          expr: 'id > 0',
        },
        {
          data: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16],
          anns_field: 'vector1',
          expr: 'id > {value}',
          exprValues: { value: 1 },
        },
      ],
      limit: 2,
      output_fields: ['vector', 'vector1'],
      params: { order_by_fields: 'shared_price:desc' },
      order_by_fields: [{ field: 'price', order: 'asc' }],
    } as any;

    const describeCollectionResponse = {
      status: { error_code: 'Success', reason: '' },
      collection_name: 'test',
      collectionID: 0,
      consistency_level: 'Session',
      num_partitions: '0',
      aliases: [],
      virtual_channel_names: {},
      physical_channel_names: {},
      start_positions: [],
      shards_num: 1,
      created_timestamp: '0',
      created_utc_timestamp: '0',
      properties: [],
      db_name: '',
      schema: {
        name: 'test',
        description: '',
        enable_dynamic_field: false,
        autoID: false,
        fields: [
          {
            name: 'id',
            fieldID: '1',
            dataType: 5,
            is_primary_key: true,
            description: 'id field',
            data_type: 'Int64',
            type_params: [],
            index_params: [],
          },
          {
            name: 'vector',
            fieldID: '2',
            dataType: 101,
            _placeholderType: 101,
            is_primary_key: false,
            description: 'vector field',
            data_type: 'FloatVector',
            type_params: [{ key: 'dim', value: '3' }],
            index_params: [],
          },
          {
            name: 'vector1',
            fieldID: '2',
            dataType: 101,
            _placeholderType: 101,
            is_primary_key: false,
            description: 'vector field2',
            data_type: 'FloatVector',
            type_params: [{ key: 'dim', value: '3' }],
            index_params: [],
          },
        ],
      },
      anns_fields: {
        vector: {
          data_type: 'FloatVector',
          type_params: [{ key: 'dim', value: '3' }],
          dataType: 101,
          _placeholderType: 101,
          index_params: [],
        },
        vector1: {
          data_type: 'FloatVector',
          type_params: [{ key: 'dim', value: '3' }],
          dataType: 101,
          _placeholderType: 101,
          index_params: [],
        },
      },
    } as any;

    const searchRequest = buildSearchRequest(
      searchParams,
      describeCollectionResponse,
      milvusProto
    );
    // console.dir(searchRequest, { depth: null });
    expect(searchRequest.isHybridSearch).toEqual(true);
    expect(searchRequest.request.collection_name).toEqual('test');
    expect(searchRequest.request.output_fields).toEqual(['vector', 'vector1']);
    expect(searchRequest.request.consistency_level).toEqual('Session');
    expect(searchRequest.nq).toEqual(1);

    (searchRequest.request as any).requests.forEach(
      (request: any, index: number) => {
        const searchParamsKeyValuePairArray = request.search_params;

        // transform key value to object
        const searchParamsKeyValuePairObject =
          searchParamsKeyValuePairArray.reduce(
            (acc: any, { key, value }: any) => {
              acc[key] = value;
              return acc;
            },
            {}
          );

        expect(searchParamsKeyValuePairObject.order_by_fields).toBeUndefined();
        expect(searchParamsKeyValuePairObject.params).not.toContain(
          'order_by_fields'
        );

        if (index === 0) {
          expect(searchParamsKeyValuePairObject.anns_field).toEqual('vector');
          expect(searchParamsKeyValuePairObject.params).toEqual('{"nprobe":2}');
          expect(searchParamsKeyValuePairObject.topk).toEqual(2);
          expect(request.dsl).toEqual('id > 0');
        } else {
          expect(searchParamsKeyValuePairObject.anns_field).toEqual('vector1');
          expect(searchParamsKeyValuePairObject.params).toEqual('{}');
          expect(searchParamsKeyValuePairObject.topk).toEqual(2);
          expect(request.dsl).toEqual('id > {value}');
          expect(request.expr_template_values).toEqual(
            formatExprValues({ value: 1 })
          );
        }
      }
    );
  });

  it('should use field placeholder type when no placeholder override is provided', () => {
    const milvusProtoPath = path.resolve(
      __dirname,
      '../../proto/proto/milvus.proto'
    );
    const milvusProto = protobuf.loadSync(milvusProtoPath);
    const PlaceholderGroup = milvusProto.lookupType(
      'milvus.proto.common.PlaceholderGroup'
    );
    const placeholderGroup = PlaceholderGroup.decode(
      buildPlaceholderGroupBytes(milvusProto, [[1, 2, 3, 4]], {
        data_type: 'FloatVector',
        dataType: DataType.FloatVector,
        _placeholderType: PlaceholderType.EmbListFloatVector,
      } as any)
    ).toJSON() as any;

    expect(placeholderGroup.placeholders[0].type).toEqual('EmbListFloatVector');
  });

  it('should build embedding-list placeholder for struct MAX_SIM search', () => {
    const milvusProtoPath = path.resolve(
      __dirname,
      '../../proto/proto/milvus.proto'
    );
    const milvusProto = protobuf.loadSync(milvusProtoPath);
    const searchParams = {
      collection_name: 'test',
      data: [
        [1, 2, 3, 4],
        [5, 6, 7, 8],
      ],
      anns_field: 'struct_field[struct_float_vec]',
      limit: 2,
      output_fields: ['struct_field[struct_int]'],
    };
    const describeCollectionResponse = {
      status: { error_code: 'Success', reason: '' },
      collection_name: 'test',
      consistency_level: 'Session',
      schema: {
        fields: [
          {
            name: 'id',
            dataType: DataType.Int64,
            is_primary_key: true,
            data_type: 'Int64',
          },
        ],
      },
      anns_fields: {
        'struct_field[struct_float_vec]': {
          name: 'struct_float_vec',
          data_type: 'FloatVector',
          dataType: DataType.FloatVector,
          _placeholderType: PlaceholderType.EmbListFloatVector,
          index_params: [{ key: 'metric_type', value: 'MAX_SIM' }],
        },
      },
    } as any;

    const result = buildSearchRequest(
      searchParams,
      describeCollectionResponse,
      milvusProto
    );
    const PlaceholderGroup = milvusProto.lookupType(
      'milvus.proto.common.PlaceholderGroup'
    );
    const placeholderGroup = PlaceholderGroup.decode(
      (result.request as any).placeholder_group
    ).toJSON() as any;

    expect(placeholderGroup.placeholders[0].type).toEqual('EmbListFloatVector');
  });

  it('should build plain vector placeholder for element-level struct vector search', () => {
    const milvusProtoPath = path.resolve(
      __dirname,
      '../../proto/proto/milvus.proto'
    );
    const milvusProto = protobuf.loadSync(milvusProtoPath);
    const searchParams = {
      collection_name: 'test',
      data: [1, 2, 3, 4],
      anns_field: 'struct_field[struct_float_vec]',
      limit: 2,
      output_fields: ['struct_field[struct_int]'],
    };
    const describeCollectionResponse = {
      status: { error_code: 'Success', reason: '' },
      collection_name: 'test',
      consistency_level: 'Session',
      schema: {
        fields: [
          {
            name: 'id',
            dataType: DataType.Int64,
            is_primary_key: true,
            data_type: 'Int64',
          },
        ],
      },
      anns_fields: {
        'struct_field[struct_float_vec]': {
          name: 'struct_float_vec',
          data_type: 'FloatVector',
          dataType: DataType.FloatVector,
          _placeholderType: PlaceholderType.EmbListFloatVector,
          index_params: [{ key: 'metric_type', value: 'COSINE' }],
        },
      },
    } as any;

    const result = buildSearchRequest(
      searchParams,
      describeCollectionResponse,
      milvusProto
    );
    const PlaceholderGroup = milvusProto.lookupType(
      'milvus.proto.common.PlaceholderGroup'
    );
    const placeholderGroup = PlaceholderGroup.decode(
      (result.request as any).placeholder_group
    ).toJSON() as any;

    expect(placeholderGroup.placeholders[0].type).toEqual('FloatVector');
  });

  it('should build string primary-key id search request without placeholder data', () => {
    const milvusProtoPath = path.resolve(
      __dirname,
      '../../proto/proto/milvus.proto'
    );
    const milvusProto = protobuf.loadSync(milvusProtoPath);
    const result = buildSearchRequest(
      {
        collection_name: 'test',
        ids: ['a', 'b'],
        anns_field: 'vector',
        limit: 2,
      },
      {
        status: { error_code: 'Success', reason: '' },
        collection_name: 'test',
        consistency_level: 'Session',
        schema: {
          fields: [
            {
              name: 'id',
              dataType: DataType.VarChar,
              is_primary_key: true,
              data_type: 'VarChar',
            },
          ],
        },
        anns_fields: {
          vector: {
            data_type: 'FloatVector',
            dataType: DataType.FloatVector,
            _placeholderType: PlaceholderType.FloatVector,
            index_params: [],
          },
        },
      } as any,
      milvusProto
    );

    expect((result.request as any).ids).toEqual({
      str_id: { data: ['a', 'b'] },
    });
    expect((result.request as any).placeholder_group).toBeUndefined();
  });

  it('should ignore non-metric index params when choosing placeholder type', () => {
    const milvusProtoPath = path.resolve(
      __dirname,
      '../../proto/proto/milvus.proto'
    );
    const milvusProto = protobuf.loadSync(milvusProtoPath);
    const result = buildSearchRequest(
      {
        collection_name: 'test',
        data: [1, 2, 3, 4],
        anns_field: 'vector',
        limit: 2,
      },
      {
        status: { error_code: 'Success', reason: '' },
        collection_name: 'test',
        consistency_level: 'Session',
        schema: {
          fields: [
            {
              name: 'id',
              dataType: DataType.Int64,
              is_primary_key: true,
              data_type: 'Int64',
            },
          ],
        },
        anns_fields: {
          vector: {
            data_type: 'FloatVector',
            dataType: DataType.FloatVector,
            _placeholderType: PlaceholderType.FloatVector,
            index_params: [{ key: 'nlist', value: 128 }],
          },
        },
      } as any,
      milvusProto
    );
    const PlaceholderGroup = milvusProto.lookupType(
      'milvus.proto.common.PlaceholderGroup'
    );
    const placeholderGroup = PlaceholderGroup.decode(
      (result.request as any).placeholder_group
    ).toJSON() as any;

    expect(placeholderGroup.placeholders[0].type).toEqual('FloatVector');
  });

  it('should fall back to data_type when formatted dataType is unavailable', () => {
    const milvusProtoPath = path.resolve(
      __dirname,
      '../../proto/proto/milvus.proto'
    );
    const milvusProto = protobuf.loadSync(milvusProtoPath);
    const result = buildSearchRequest(
      {
        collection_name: 'test',
        data: [1, 2, 3, 4],
        anns_field: 'vector',
        limit: 2,
      },
      {
        status: { error_code: 'Success', reason: '' },
        collection_name: 'test',
        consistency_level: 'Session',
        schema: {
          fields: [
            {
              name: 'id',
              dataType: DataType.Int64,
              is_primary_key: true,
              data_type: 'Int64',
            },
          ],
        },
        anns_fields: {
          vector: {
            data_type: 'FloatVector',
            _placeholderType: PlaceholderType.FloatVector,
            index_params: [],
          },
        },
      } as any,
      milvusProto
    );
    const PlaceholderGroup = milvusProto.lookupType(
      'milvus.proto.common.PlaceholderGroup'
    );
    const placeholderGroup = PlaceholderGroup.decode(
      (result.request as any).placeholder_group
    ).toJSON() as any;

    expect(placeholderGroup.placeholders[0].type).toEqual('FloatVector');
  });

  it('should build plain vector placeholder when index params are absent', () => {
    const milvusProtoPath = path.resolve(
      __dirname,
      '../../proto/proto/milvus.proto'
    );
    const milvusProto = protobuf.loadSync(milvusProtoPath);
    const result = buildSearchRequest(
      {
        collection_name: 'test',
        data: [1, 2, 3, 4],
        anns_field: 'vector',
        limit: 2,
      },
      {
        status: { error_code: 'Success', reason: '' },
        collection_name: 'test',
        consistency_level: 'Session',
        schema: {
          fields: [
            {
              name: 'id',
              dataType: DataType.Int64,
              is_primary_key: true,
              data_type: 'Int64',
            },
          ],
        },
        anns_fields: {
          vector: {
            data_type: 'FloatVector',
            dataType: DataType.FloatVector,
            _placeholderType: PlaceholderType.FloatVector,
          },
        },
      } as any,
      milvusProto
    );
    const PlaceholderGroup = milvusProto.lookupType(
      'milvus.proto.common.PlaceholderGroup'
    );
    const placeholderGroup = PlaceholderGroup.decode(
      (result.request as any).placeholder_group
    ).toJSON() as any;

    expect(placeholderGroup.placeholders[0].type).toEqual('FloatVector');
  });

  it('should build plain vector placeholder when metric is unavailable', () => {
    const milvusProtoPath = path.resolve(
      __dirname,
      '../../proto/proto/milvus.proto'
    );
    const milvusProto = protobuf.loadSync(milvusProtoPath);
    const result = buildSearchRequest(
      {
        collection_name: 'test',
        data: [1, 2, 3, 4],
        anns_field: 'vector',
        limit: 2,
      },
      {
        status: { error_code: 'Success', reason: '' },
        collection_name: 'test',
        consistency_level: 'Session',
        schema: {
          fields: [
            {
              name: 'id',
              dataType: DataType.Int64,
              is_primary_key: true,
              data_type: 'Int64',
            },
          ],
        },
        anns_fields: {
          vector: {
            data_type: 'FloatVector',
            dataType: DataType.FloatVector,
            _placeholderType: PlaceholderType.FloatVector,
            index_params: [],
          },
        },
      } as any,
      milvusProto
    );
    const PlaceholderGroup = milvusProto.lookupType(
      'milvus.proto.common.PlaceholderGroup'
    );
    const placeholderGroup = PlaceholderGroup.decode(
      (result.request as any).placeholder_group
    ).toJSON() as any;

    expect(placeholderGroup.placeholders[0].type).toEqual('FloatVector');
  });

  it(`it should get NO_ANNS_FEILD_FOUND_IN_SEARCH if buildSearchRequest with wrong searchParams`, () => {
    // path
    const milvusProtoPath = path.resolve(
      __dirname,
      '../../proto/proto/milvus.proto'
    );
    const milvusProto = protobuf.loadSync(milvusProtoPath);

    const searchParams = {
      collection_name: 'test',
      data: [
        {
          data: [1, 2, 3, 4, 5, 6, 7, 8],
          anns_field: 'vector3xxx',
          params: { nprobe: 2 },
          expr: 'id > 0',
        },
        {
          data: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16],
          anns_field: 'vector12',
          expr: 'id > {value}',
          exprValues: { value: 1 },
        },
      ],
      limit: 2,
      output_fields: ['vector', 'vector1'],
    };

    const describeCollectionResponse = {
      status: { error_code: 'Success', reason: '' },
      collection_name: 'test',
      collectionID: 0,
      consistency_level: 'Session',
      num_partitions: '0',
      aliases: [],
      virtual_channel_names: {},
      physical_channel_names: {},
      start_positions: [],
      shards_num: 1,
      created_timestamp: '0',
      created_utc_timestamp: '0',
      properties: [],
      db_name: '',
      schema: {
        name: 'test',
        description: '',
        enable_dynamic_field: false,
        autoID: false,
        fields: [
          {
            name: 'id',
            fieldID: '1',
            dataType: 5,
            is_primary_key: true,
            description: 'id field',
            data_type: 'Int64',
            type_params: [],
            index_params: [],
          },
          {
            name: 'vector',
            fieldID: '2',
            dataType: 101,
            _placeholderType: 101,
            is_primary_key: false,
            description: 'vector field',
            data_type: 'FloatVector',
            type_params: [{ key: 'dim', value: '3' }],
            index_params: [],
          },
          {
            name: 'vector1',
            fieldID: '2',
            dataType: 101,
            _placeholderType: 101,
            is_primary_key: false,
            description: 'vector field2',
            data_type: 'FloatVector',
            type_params: [{ key: 'dim', value: '3' }],
            index_params: [],
          },
        ],
      },
      anns_fields: {
        vector: {
          data_type: 'FloatVector',
          type_params: [{ key: 'dim', value: '3' }],
          index_params: [],
          _placeholderType: 101,
        },
        vector1: {
          data_type: 'FloatVector',
          _placeholderType: 101,
          type_params: [{ key: 'dim', value: '3' }],
          index_params: [],
        },
      },
    } as any;

    expect(() =>
      buildSearchRequest(searchParams, describeCollectionResponse, milvusProto)
    ).toThrow(new Error(ERROR_REASONS.NO_ANNS_FEILD_FOUND_IN_SEARCH));
  });

  describe('collection without a vector field', () => {
    const milvusProto = protobuf.loadSync(
      path.resolve(__dirname, '../../proto/proto/milvus.proto')
    );
    const collectionInfo = {
      collection_name: 'no_vector',
      consistency_level: 'Bounded',
      schema: {
        name: 'no_vector',
        fields: [
          {
            name: 'id',
            dataType: DataType.Int64,
            data_type: 'Int64',
            is_primary_key: true,
          },
          {
            name: 'text',
            dataType: DataType.VarChar,
            data_type: 'VarChar',
            is_primary_key: false,
          },
        ],
      },
      anns_fields: {},
    } as any;

    it('should send a search without search vectors', () => {
      const result = buildSearchRequest(
        {
          collection_name: 'no_vector',
          data: [1, 2, 3, 4],
          anns_field: 'vector',
          filter: 'id > 0',
          output_fields: ['text'],
        },
        collectionInfo,
        milvusProto
      );
      expect(result.isHybridSearch).toBe(false);
      expect(result.request).toEqual({
        collection_name: 'no_vector',
        partition_names: [],
        output_fields: ['text'],
        dsl: 'id > 0',
        dsl_type: DslType.BoolExprV1,
        consistency_level: 'Bounded',
      });
    });

    it('should send a search by ids without the ids', () => {
      const result = buildSearchRequest(
        { collection_name: 'no_vector', ids: [1, 2] } as any,
        collectionInfo,
        milvusProto
      );
      expect(result.request).not.toHaveProperty('ids');
      expect(result.request).not.toHaveProperty('placeholder_group');
    });

    it('should send a hybrid search without search vectors', () => {
      const result = buildSearchRequest(
        {
          collection_name: 'no_vector',
          data: [
            { data: [1, 2, 3, 4], anns_field: 'vector' },
            { data: [1, 2, 3, 4], anns_field: 'vector1' },
          ],
          limit: 2,
        },
        collectionInfo,
        milvusProto
      );
      expect(result.isHybridSearch).toBe(true);
      const requests = (result.request as any).requests;
      expect(requests).toHaveLength(2);
      requests.forEach((r: any) => {
        expect(r).not.toHaveProperty('placeholder_group');
        expect(r).not.toHaveProperty('search_params');
      });
    });
  });

  it('should build search params correctly', () => {
    const data: SearchSimpleReq = {
      collection_name: 'test',
      data: [1, 2, 3, 4, 5, 6, 7, 8],
      params: { nprobe: 2 },
      limit: 2,
      output_fields: ['vector', 'vector1'],
    };
    const anns_field = 'anns_field2';

    const newSearchParams = buildSearchParams(data, anns_field);

    expect(newSearchParams).toEqual({
      anns_field: 'anns_field2',
      params: '{"nprobe":2}',
      topk: 2,
      offset: 0,
      metric_type: '',
      ignore_growing: false,
      nprobe: 2,
    });

    const data2: SearchSimpleReq = {
      collection_name: 'test',
      data: [1, 2, 3, 4, 5, 6, 7, 8],
      anns_field: 'vector',
      params: { nprobe: 2, test: 'test' },
      limit: 2,
      output_fields: ['vector', 'vector1'],
      group_by_field: 'group_by_field_value',
      group_size: 5,
      strict_group_size: true,
    };

    const newSearchParams2 = buildSearchParams(data2, anns_field);
    expect(newSearchParams2).toEqual({
      anns_field: 'vector',
      params: '{"nprobe":2,"test":"test"}',
      topk: 2,
      offset: 0,
      metric_type: '',
      ignore_growing: false,
      group_by_field: 'group_by_field_value',
      group_size: 5,
      strict_group_size: true,
      test: 'test',
      nprobe: 2,
    });

    const data3 = {
      collection_name: 'test',
      data: [1, 2, 3, 4, 5, 6, 7, 8],
      params: { nprobe: 2, order_by_fields: 'params_value:desc' },
      limit: 2,
      order_by_fields: [
        { field: 'price', order: 'asc' },
        { field: 'rating', order: 'desc' },
      ],
    } as any;

    const newSearchParams3 = buildSearchParams(data3, anns_field);
    expect(newSearchParams3.order_by_fields).toBe('price:asc,rating:desc');
  });

  it('should format exprValues correctly', () => {
    const exprValues = {
      bool: true,
      number: 25,
      float: 5.9,
      string: 'Alice',
      strArr: ['developer', 'javascript'],
      boolArr: [true, false],
      numberArr: [1, 2, 3, 4],
      doubleArr: [1.1, 2.2, 3.3],
      jsonArr: [{ key: 'value' }, { key: 'value' }],
      intArrArr: [
        [1, 2],
        [3, 4],
      ],
      doubleArrArr: [
        [1.1, 2.2],
        [3.3, 4.4],
      ],
      boolArrArr: [
        [true, false],
        [false, true],
      ],
      strArrArr: [
        ['a', 'b'],
        ['c', 'd'],
      ],
      intArrArrArr: [
        [
          [1, 2],
          [3, 4],
        ],
        [
          [5, 6],
          [7, 8],
        ],
      ],
      defaultArr: [undefined, undefined],
    };

    const formattedExprValues = formatExprValues(exprValues);

    expect(formattedExprValues).toEqual({
      bool: { bool_val: true },
      number: { int64_val: 25 },
      float: { float_val: 5.9 },
      string: { string_val: 'Alice' },
      strArr: {
        array_val: { string_data: { data: ['developer', 'javascript'] } },
      },
      boolArr: {
        array_val: { bool_data: { data: [true, false] } },
      },
      numberArr: {
        array_val: { long_data: { data: [1, 2, 3, 4] } },
      },
      doubleArr: {
        array_val: { double_data: { data: [1.1, 2.2, 3.3] } },
      },
      jsonArr: {
        array_val: {
          json_data: { data: [{ key: 'value' }, { key: 'value' }] },
        },
      },
      intArrArr: {
        array_val: {
          array_data: {
            data: [
              {
                long_data: { data: [1, 2] },
              },
              {
                long_data: { data: [3, 4] },
              },
            ],
          },
        },
      },
      doubleArrArr: {
        array_val: {
          array_data: {
            data: [
              {
                double_data: { data: [1.1, 2.2] },
              },
              {
                double_data: { data: [3.3, 4.4] },
              },
            ],
          },
        },
      },
      boolArrArr: {
        array_val: {
          array_data: {
            data: [
              {
                bool_data: { data: [true, false] },
              },
              {
                bool_data: { data: [false, true] },
              },
            ],
          },
        },
      },
      strArrArr: {
        array_val: {
          array_data: {
            data: [
              {
                string_data: { data: ['a', 'b'] },
              },
              {
                string_data: { data: ['c', 'd'] },
              },
            ],
          },
        },
      },
      intArrArrArr: {
        array_val: {
          array_data: {
            data: [
              {
                array_data: {
                  data: [
                    { long_data: { data: [1, 2] } },
                    { long_data: { data: [3, 4] } },
                  ],
                },
              },
              {
                array_data: {
                  data: [
                    { long_data: { data: [5, 6] } },
                    { long_data: { data: [7, 8] } },
                  ],
                },
              },
            ],
          },
        },
      },
      defaultArr: {
        array_val: {
          string_data: { data: [undefined, undefined] },
        },
      },
    });
  });

  it('should format search results correctly', () => {
    const searchPromise: any = {
      results: {
        fields_data: [
          {
            type: 'Int64',
            field_name: 'id',
            field_id: '101',
            is_dynamic: false,
            scalars: {
              long_data: { data: ['98286', '40057', '5878', '96232'] },
              data: 'long_data',
            },
            field: 'scalars',
          },
        ],
        scores: [
          14.632697105407715, 15.0767822265625, 15.287022590637207,
          15.357033729553223,
        ],
        topks: ['4'],
        output_fields: ['id'],
        num_queries: '1',
        top_k: '4',
        ids: {
          int_id: { data: ['98286', '40057', '5878', '96232'] },
          id_field: 'int_id',
        },
        group_by_field_value: null,
      },
    };

    const options = { round_decimal: 2 };

    const expectedResults = [
      [
        { score: 14.63, id: '98286' },
        { score: 15.07, id: '40057' },
        { score: 15.28, id: '5878' },
        { score: 15.35, id: '96232' },
      ],
    ];

    const results = formatSearchResult(searchPromise, options);

    expect(results).toEqual(expectedResults);

    const searchPromise2: any = {
      results: {
        fields_data: [
          {
            type: 'Int64',
            field_name: 'id',
            field_id: '101',
            is_dynamic: false,
            scalars: {
              long_data: {
                data: [
                  '98286',
                  '40057',
                  '5878',
                  '96232',
                  '98286',
                  '40057',
                  '5878',
                  '96232',
                ],
              },
              data: 'long_data',
            },
            field: 'scalars',
          },
        ],
        scores: [
          14.632697105407715, 15.0767822265625, 15.287022590637207,
          15.357033729553223, 14.0, 15.0767822265625, 15.287022590637207,
          15.357033729553223,
        ],
        topks: ['4', '0', '4'],
        output_fields: ['id'],
        num_queries: '1',
        top_k: '8',
        ids: {
          int_id: {
            data: [
              '98286',
              '40057',
              '5878',
              '96232',
              '98286',
              '40057',
              '5878',
              '96232',
            ],
          },
          id_field: 'int_id',
        },
        group_by_field_value: null,
      },
    };

    const expectedResults2 = [
      [
        { score: 14.632697105407715, id: '98286' },
        { score: 15.0767822265625, id: '40057' },
        { score: 15.287022590637207, id: '5878' },
        { score: 15.357033729553223, id: '96232' },
      ],
      [],
      [
        { score: 14.0, id: '98286' },
        { score: 15.0767822265625, id: '40057' },
        { score: 15.287022590637207, id: '5878' },
        { score: 15.357033729553223, id: '96232' },
      ],
    ];
    const results2 = formatSearchResult(searchPromise2, { round_decimal: -1 });
    expect(results2).toEqual(expectedResults2);
  });

  it('should expose element indices as offsets on search hits', () => {
    const searchPromise: any = {
      results: {
        fields_data: [
          {
            type: 'Int64',
            field_name: 'id',
            field_id: '101',
            is_dynamic: false,
            scalars: {
              long_data: { data: ['1', '2', '3'] },
              data: 'long_data',
            },
            field: 'scalars',
          },
        ],
        scores: [1, 2, 3],
        topks: ['2', '1'],
        output_fields: ['id'],
        num_queries: '2',
        top_k: '3',
        ids: {
          int_id: { data: ['1', '2', '3'] },
          id_field: 'int_id',
        },
        element_indices: { data: ['10', '20', '30'] },
        group_by_field_values: [],
      },
    };

    const results = formatSearchResult(searchPromise, { round_decimal: -1 });

    expect(results).toEqual([
      [
        { score: 1, id: '1', offset: '10' },
        { score: 2, id: '2', offset: '20' },
      ],
      [{ score: 3, id: '3', offset: '30' }],
    ]);
  });

  it('should expose group-by field values on search hits', () => {
    const searchPromise: any = {
      results: {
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
        scores: [1, 2],
        topks: ['2'],
        output_fields: ['id'],
        num_queries: '1',
        top_k: '2',
        ids: {
          int_id: { data: ['1', '2'] },
          id_field: 'int_id',
        },
        group_by_field_values: [
          {
            type: 'VarChar',
            field_name: 'category',
            field_id: '102',
            is_dynamic: false,
            scalars: {
              string_data: { data: ['red', 'blue'] },
              data: 'string_data',
            },
            field: 'scalars',
          },
        ],
      },
    };

    const results = formatSearchResult(searchPromise, { round_decimal: -1 });

    expect(results).toEqual([
      [
        { score: 1, id: '1', group_by_field_values: { category: 'red' } },
        { score: 2, id: '2', group_by_field_values: { category: 'blue' } },
      ],
    ]);
  });

  // Add new test case for multiple queries and fields
  it('should format multiple query results with multiple fields correctly', () => {
    const multiQuerySearchRes = {
      status: { error_code: 'Success', reason: '' },
      results: {
        num_queries: 2,
        top_k: 2,
        fields_data: [
          // Data for 'id' field (Int64)
          {
            type: 'Int64',
            field_name: 'id',
            field_id: 101,
            field: 'scalars',
            scalars: {
              long_data: { data: ['10', '20', '30', '40'] }, // 2 results for query 1, 2 for query 2
              data: 'long_data',
            },
          },
          // Data for 'meta' field (VarChar)
          {
            type: 'VarChar',
            field_name: 'meta',
            field_id: 102,
            field: 'scalars',
            scalars: {
              string_data: { data: ['meta1', 'meta2', 'meta3', 'meta4'] },
              data: 'string_data',
            },
          },
          // Data for 'vector' field (FloatVector) - Usually not requested, but for testing format
          {
            type: 'FloatVector',
            field_name: 'vector',
            field_id: 103,
            field: 'vectors',
            vectors: {
              dim: '2',
              float_vector: { data: [1.1, 1.2, 2.1, 2.2, 3.1, 3.2, 4.1, 4.2] }, // 4 vectors * 2 dim
            },
          },
        ],
        scores: [0.9, 0.8, 0.7, 0.6], // 2 scores for query 1, 2 for query 2
        ids: {
          int_id: { data: ['10', '20', '30', '40'] },
          id_field: 'int_id',
        },
        topks: ['2', '2'], // Query 1 gets top 2, Query 2 gets top 2
        output_fields: ['id', 'meta'], // Requesting id and meta fields
      } as any,
    };

    const options = { round_decimal: 1 }; // Round scores to 1 decimal place

    const expectedResults = [
      // Results for Query 1
      [
        { score: 0.9, id: '10', meta: 'meta1' },
        { score: 0.8, id: '20', meta: 'meta2' },
      ],
      // Results for Query 2
      [
        { score: 0.7, id: '30', meta: 'meta3' },
        { score: 0.6, id: '40', meta: 'meta4' },
      ],
    ];

    const results = formatSearchResult(multiQuerySearchRes as any, options);
    expect(results).toEqual(expectedResults);
  });

  it('should format search vector correctly', () => {
    // float vector
    const floatVector = [1, 2, 3];
    const formattedVector = formatSearchData(floatVector, {
      _placeholderType: DataType.FloatVector,
    } as any);
    expect(formattedVector).toEqual([floatVector]);

    const floatVectors = [
      [1, 2, 3],
      [4, 5, 6],
    ];
    expect(
      formatSearchData(floatVectors, {
        _placeholderType: DataType.FloatVector,
      } as any)
    ).toEqual(floatVectors);

    // varchar
    const varcharVector = 'hello world';
    expect(
      formatSearchData(varcharVector, {
        _placeholderType: DataType.SparseFloatVector,
        is_function_output: true,
      } as any)
    ).toEqual([varcharVector]);
  });

  it('should format sparse vectors correctly', () => {
    // sparse coo vector
    const sparseCooVector = [
      { index: 1, value: 2 },
      { index: 3, value: 4 },
    ];
    const formattedSparseCooVector = formatSearchData(sparseCooVector, {
      _placeholderType: DataType.SparseFloatVector,
    } as any);
    expect(formattedSparseCooVector).toEqual([sparseCooVector]);

    // sparse csr vector
    const sparseCsrVector = {
      indices: [1, 3],
      values: [2, 4],
    };
    const formattedSparseCsrVector = formatSearchData(sparseCsrVector, {
      _placeholderType: DataType.SparseFloatVector,
    } as any);
    expect(formattedSparseCsrVector).toEqual([sparseCsrVector]);

    const sparseCsrVectors = [
      {
        indices: [1, 3],
        values: [2, 4],
      },
      {
        indices: [2, 4],
        values: [3, 5],
      },
    ];
    const formattedSparseCsrVectors = formatSearchData(sparseCsrVectors, {
      _placeholderType: DataType.SparseFloatVector,
    } as any);
    expect(formattedSparseCsrVectors).toEqual(sparseCsrVectors);

    // sparse array vector
    const sparseArrayVector = [0.1, 0.2, 0.3];
    const formattedSparseArrayVector = formatSearchData(sparseArrayVector, {
      _placeholderType: DataType.SparseFloatVector,
    } as any);
    expect(formattedSparseArrayVector).toEqual([sparseArrayVector]);

    const sparseArrayVectors = [
      [0.1, 0.2, 0.3],
      [0.4, 0.5, 0.6],
    ];
    const formattedSparseArrayVectors = formatSearchData(sparseArrayVectors, {
      _placeholderType: DataType.SparseFloatVector,
    } as any);
    expect(formattedSparseArrayVectors).toEqual(sparseArrayVectors);

    // sparse dict vector
    const sparseDictVector = { 1: 2, 3: 4 };
    const formattedSparseDictVector = formatSearchData(sparseDictVector, {
      _placeholderType: DataType.SparseFloatVector,
    } as any);
    expect(formattedSparseDictVector).toEqual([sparseDictVector]);

    const sparseDictVectors = [
      { 1: 2, 3: 4 },
      { 1: 2, 3: 4 },
    ];
    const formattedSparseDictVectors = formatSearchData(sparseDictVectors, {
      _placeholderType: DataType.SparseFloatVector,
    } as any);
    expect(formattedSparseDictVectors).toEqual(sparseDictVectors);
  });

  it('should format embedding list vectors correctly', () => {
    const embeddingListVectors = [
      [1, 2, 3, 4],
      [5, 6, 7, 8],
    ];
    const formattedEmbeddingListVectors = formatSearchData(
      embeddingListVectors,
      {
        _placeholderType: PlaceholderType.EmbListFloatVector,
      } as any
    );

    expect(formattedEmbeddingListVectors).toEqual([[1, 2, 3, 4, 5, 6, 7, 8]]);

    const multiEmbeddingListVectors = [
      [
        [1, 2, 3, 4],
        [5, 6, 7, 8],
      ],
      [
        [9, 10, 11, 12],
        [13, 14, 15, 16],
      ],
    ];
    const formattedMultiEmbeddingListVectors = formatSearchData(
      multiEmbeddingListVectors,
      {
        _placeholderType: PlaceholderType.EmbListFloatVector,
      } as any
    );

    expect(formattedMultiEmbeddingListVectors).toEqual([
      [1, 2, 3, 4, 5, 6, 7, 8],
      [9, 10, 11, 12, 13, 14, 15, 16],
    ]);
  });

  it('should format non-float embedding list vectors correctly', () => {
    const embeddingListVectors = [
      new Uint8Array([1, 2]),
      new Uint8Array([3, 4]),
    ];

    [
      PlaceholderType.EmbListBinaryVector,
      PlaceholderType.EmbListFloat16Vector,
      PlaceholderType.EmbListBFloat16Vector,
      PlaceholderType.EmbListInt8Vector,
    ].forEach(_placeholderType => {
      const formattedEmbeddingListVectors = formatSearchData(
        embeddingListVectors,
        { _placeholderType } as any
      );

      expect(formattedEmbeddingListVectors).toEqual([
        new Uint8Array([1, 2, 3, 4]),
      ]);
    });
  });

  it('should build non-float embedding-list placeholder bytes', () => {
    const milvusProtoPath = path.resolve(
      __dirname,
      '../../proto/proto/milvus.proto'
    );
    const milvusProto = protobuf.loadSync(milvusProtoPath);
    const PlaceholderGroup = milvusProto.lookupType(
      'milvus.proto.common.PlaceholderGroup'
    );

    [
      [PlaceholderType.EmbListBinaryVector, 'EmbListBinaryVector'],
      [PlaceholderType.EmbListFloat16Vector, 'EmbListFloat16Vector'],
      [PlaceholderType.EmbListBFloat16Vector, 'EmbListBFloat16Vector'],
      [PlaceholderType.EmbListInt8Vector, 'EmbListInt8Vector'],
    ].forEach(([_placeholderType, expectedType]) => {
      const placeholderGroup = PlaceholderGroup.decode(
        buildPlaceholderGroupBytes(
          milvusProto,
          [new Uint8Array([1, 2, 3, 4])],
          { _placeholderType } as any
        )
      ).toJSON() as any;

      expect(placeholderGroup.placeholders[0].type).toEqual(expectedType);
      expect(placeholderGroup.placeholders[0].values).toEqual(['AQIDBA==']);
    });
  });

  it('should reject sparse embedding-list placeholder formatting', () => {
    expect(() =>
      formatSearchData([{ 1: 0.5 }, { 3: 0.25 }], {
        _placeholderType: PlaceholderType.EmbListSparseFloatVector,
      } as any)
    ).toThrow('Sparse embedding list search is not supported');

    const milvusProtoPath = path.resolve(
      __dirname,
      '../../proto/proto/milvus.proto'
    );
    const milvusProto = protobuf.loadSync(milvusProtoPath);

    expect(() =>
      buildPlaceholderGroupBytes(milvusProto, [{ 1: 0.5 }, { 3: 0.25 }], {
        _placeholderType: PlaceholderType.EmbListSparseFloatVector,
      } as any)
    ).toThrow('Sparse embedding list search is not supported');
  });

  it('should build varchar placeholder for function output vector search', () => {
    const milvusProtoPath = path.resolve(
      __dirname,
      '../../proto/proto/milvus.proto'
    );
    const milvusProto = protobuf.loadSync(milvusProtoPath);
    const result = buildSearchRequest(
      {
        collection_name: 'test',
        data: 'hello world',
        anns_field: 'dense',
        limit: 2,
      },
      {
        status: { error_code: 'Success', reason: '' },
        collection_name: 'test',
        consistency_level: 'Session',
        schema: {
          fields: [
            {
              name: 'id',
              dataType: DataType.Int64,
              is_primary_key: true,
              data_type: 'Int64',
            },
          ],
        },
        anns_fields: {
          dense: {
            data_type: 'FloatVector',
            dataType: DataType.FloatVector,
            _placeholderType: PlaceholderType.VarChar,
            is_function_output: true,
            index_params: [],
          },
        },
      } as any,
      milvusProto
    );
    const PlaceholderGroup = milvusProto.lookupType(
      'milvus.proto.common.PlaceholderGroup'
    );
    const placeholderGroup = PlaceholderGroup.decode(
      (result.request as any).placeholder_group
    ).toJSON() as any;

    expect(placeholderGroup.placeholders[0].type).toEqual('VarChar');
  });

  it('should throw error if ids type is not match Int64 primary key', () => {
    const milvusProtoPath = path.resolve(
      __dirname,
      '../../proto/proto/milvus.proto'
    );
    const milvusProto = protobuf.loadSync(milvusProtoPath);
    const searchParams = {
      collection_name: 'test',
      ids: ['a', 'b'], // invalid ids for Int64
    };

    const describeCollectionResponse = {
      status: { error_code: 'Success', reason: '' },
      collection_name: 'test',
      schema: {
        fields: [
          {
            name: 'id',
            is_primary_key: true,
            data_type: 'Int64',
            dataType: DataType.Int64,
          },
        ],
      },
      anns_fields: {
        vector: {
          data_type: 'FloatVector',
          dataType: 101,
          type_params: [{ key: 'dim', value: '3' }],
          index_params: [],
        },
      },
    } as any;

    expect(() =>
      buildSearchRequest(searchParams, describeCollectionResponse, milvusProto)
    ).toThrow(
      new Error(
        'The type of ids should be integer/string number because the primary key field id is Int64.'
      )
    );
  });

  it('should throw error if ids type is not match VarChar primary key', () => {
    const milvusProtoPath = path.resolve(
      __dirname,
      '../../proto/proto/milvus.proto'
    );
    const milvusProto = protobuf.loadSync(milvusProtoPath);
    const searchParams = {
      collection_name: 'test',
      ids: [1, 2], // invalid ids for VarChar
    };

    const describeCollectionResponse = {
      status: { error_code: 'Success', reason: '' },
      collection_name: 'test',
      schema: {
        fields: [
          {
            name: 'id',
            is_primary_key: true,
            data_type: 'VarChar',
            dataType: DataType.VarChar,
          },
        ],
      },
      anns_fields: {
        vector: {
          data_type: 'FloatVector',
          dataType: 101,
          type_params: [{ key: 'dim', value: '3' }],
          index_params: [],
        },
      },
    } as any;

    expect(() =>
      buildSearchRequest(searchParams, describeCollectionResponse, milvusProto)
    ).toThrow(
      new Error(
        'The type of ids should be string because the primary key field id is VarChar.'
      )
    );
  });

  it('should throw error if primary key type is unsupported for id search', () => {
    const milvusProtoPath = path.resolve(
      __dirname,
      '../../proto/proto/milvus.proto'
    );
    const milvusProto = protobuf.loadSync(milvusProtoPath);
    const searchParams = {
      collection_name: 'test',
      ids: [1, 2],
    };

    const describeCollectionResponse = {
      status: { error_code: 'Success', reason: '' },
      collection_name: 'test',
      schema: {
        fields: [
          {
            name: 'id',
            is_primary_key: true,
            data_type: 'Float', // Unsupported type for PK search
            dataType: DataType.Float,
          },
        ],
      },
      anns_fields: {
        vector: {
          data_type: 'FloatVector',
          dataType: 101,
          type_params: [{ key: 'dim', value: '3' }],
          index_params: [],
        },
      },
    } as any;

    expect(() =>
      buildSearchRequest(searchParams, describeCollectionResponse, milvusProto)
    ).toThrow(
      new Error('The primary key field id has unsupported type for ID search.')
    );
  });

  it('should throw error if neither ids nor data is provided', () => {
    const milvusProtoPath = path.resolve(
      __dirname,
      '../../proto/proto/milvus.proto'
    );
    const milvusProto = protobuf.loadSync(milvusProtoPath);
    const searchParams = {
      collection_name: 'test',
      // No data, no ids
    } as any;

    const describeCollectionResponse = {
      status: { error_code: 'Success', reason: '' },
      collection_name: 'test',
      schema: {
        fields: [
          {
            name: 'id',
            is_primary_key: true,
            data_type: 'Int64',
            dataType: DataType.Int64,
          },
        ],
      },
      anns_fields: {
        vector: {
          data_type: 'FloatVector',
          dataType: 101,
          type_params: [{ key: 'dim', value: '3' }],
          index_params: [],
        },
      },
    } as any;

    expect(() =>
      buildSearchRequest(searchParams, describeCollectionResponse, milvusProto)
    ).toThrow(new Error('Search data is required'));
  });

  it('should throw error if ids provided but primary field not found', () => {
    const milvusProtoPath = path.resolve(
      __dirname,
      '../../proto/proto/milvus.proto'
    );
    const milvusProto = protobuf.loadSync(milvusProtoPath);
    const searchParams = {
      collection_name: 'test',
      ids: [1, 2],
    };

    const describeCollectionResponse = {
      status: { error_code: 'Success', reason: '' },
      collection_name: 'test',
      schema: {
        fields: [
          {
            name: 'id',
            is_primary_key: false, // No primary key
            data_type: 'Int64',
            dataType: DataType.Int64,
          },
        ],
      },
      anns_fields: {
        vector: {
          data_type: 'FloatVector',
          dataType: 101,
          type_params: [{ key: 'dim', value: '3' }],
          index_params: [],
        },
      },
    } as any;

    expect(() =>
      buildSearchRequest(searchParams, describeCollectionResponse, milvusProto)
    ).toThrow(
      new Error(
        'Primary field not found. Cannot use ids parameter without primary field.'
      )
    );
  });

  it('should format search result with dynamic fields correctly', () => {
    const searchPromise: any = {
      status: {
        error_code: 'Success',
        reason: '',
      },
      results: {
        fields_data: [
          {
            type: 'Int64',
            field_name: 'id',
            field_id: '101',
            is_dynamic: false,
            scalars: {
              long_data: {
                data: ['1', '2'],
              },
              data: 'long_data',
            },
          },
          {
            type: 'JSON',
            field_name: DEFAULT_DYNAMIC_FIELD,
            field_id: '102',
            is_dynamic: true,
            scalars: {
              json_data: {
                data: [
                  Buffer.from(JSON.stringify({ dynamicVal: 123 })), // Row 1: has value
                  Buffer.alloc(0), // Row 2: null/empty -> triggers branch
                ],
              },
              data: 'json_data',
            },
          },
        ],
        scores: [1.0, 0.5],
        topks: ['2'],
        output_fields: ['id', 'dynamicVal'], // Requesting dynamic field
        num_queries: '1',
        top_k: '2',
      },
    };

    const options = {
      round_decimal: 2,
    };

    const expectedResults = [
      [
        { score: 1.0, id: '1', dynamicVal: 123 },
        { score: 0.5, id: '2', dynamicVal: undefined }, // Should be undefined
      ],
    ];

    const results = formatSearchResult(searchPromise as any, options);

    expect(results).toEqual(expectedResults);
  });

  it('should set _placeholderType to VarChar for function output FloatVector field', () => {
    const milvusProtoJson = require('../../milvus/proto-json/milvus');
    const milvusProto = protobuf.Root.fromJSON(
      milvusProtoJson.default || milvusProtoJson
    );

    const searchParams = {
      collection_name: 'test',
      data: 'hello world',
      anns_field: 'dense',
      limit: 10,
    };

    const describeCollectionResponse = {
      status: { error_code: 'Success', reason: '' },
      collection_name: 'test',
      collectionID: 0,
      consistency_level: 'Session',
      num_partitions: '0',
      aliases: [],
      virtual_channel_names: {},
      physical_channel_names: {},
      start_positions: [],
      shards_num: 1,
      created_timestamp: '0',
      created_utc_timestamp: '0',
      properties: [],
      db_name: '',
      schema: {
        name: 'test',
        description: '',
        enable_dynamic_field: false,
        autoID: false,
        fields: [
          {
            name: 'id',
            fieldID: '1',
            dataType: 5,
            is_primary_key: true,
            description: 'id field',
            data_type: 'Int64',
            type_params: [],
            index_params: [],
          },
          {
            name: 'text',
            fieldID: '2',
            dataType: 21,
            is_primary_key: false,
            description: 'text field',
            data_type: 'VarChar',
            type_params: [{ key: 'max_length', value: '512' }],
            index_params: [],
          },
          {
            name: 'dense',
            fieldID: '3',
            dataType: 101,
            is_primary_key: false,
            is_function_output: true,
            description: 'dense vector field',
            data_type: 'FloatVector',
            type_params: [{ key: 'dim', value: '1024' }],
            index_params: [],
            _placeholderType: PlaceholderType.VarChar,
          },
        ],
        functions: [
          {
            name: 'openai',
            type: 'TextEmbedding',
            input_field_names: ['text'],
            output_field_names: ['dense'],
          },
        ],
      },
      anns_fields: {
        dense: {
          name: 'dense',
          data_type: 'FloatVector',
          dataType: 101,
          is_function_output: true,
          type_params: [{ key: 'dim', value: '1024' }],
          index_params: [],
          _placeholderType: PlaceholderType.VarChar,
        },
      },
    } as any;

    const result = buildSearchRequest(
      searchParams,
      describeCollectionResponse,
      milvusProto
    );

    expect(result.isHybridSearch).toEqual(false);
    expect(result.nq).toEqual(1);
    // The placeholder group should be built with VarChar type, not FloatVector
    expect(result.request).toBeDefined();
  });
});
