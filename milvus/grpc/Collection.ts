import { withLoadPriority } from './loadPriority';
import { Database } from './Database';
import { LRUCache } from 'lru-cache';
import { status as grpcStatus } from '@grpc/grpc-js';
import {
  ERROR_REASONS,
  ConsistencyLevelEnum,
  ErrorCode,
  CollectionData,
  CreateCollectionReq,
  DescribeCollectionReq,
  BatchDescribeCollectionReq,
  DropCollectionReq,
  GetCollectionStatisticsReq,
  LoadCollectionReq,
  ReleaseLoadCollectionReq,
  ShowCollectionsReq,
  ShowCollectionsType,
  HasCollectionReq,
  CreateAliasReq,
  DescribeAliasReq,
  ListAliasesReq,
  DropAliasReq,
  AlterAliasReq,
  CompactReq,
  GetCompactionStateReq,
  GetCompactionPlansReq,
  ListCompactionTasksReq,
  GetReplicaReq,
  RenameCollectionReq,
  GetLoadingProgressReq,
  GetLoadStateReq,
  BoolResponse,
  ResStatus,
  CompactionResponse,
  DescribeCollectionResponse,
  BatchDescribeCollectionResponse,
  GetCompactionPlansResponse,
  ListCompactionTasksResponse,
  GetCompactionStateResponse,
  ShowCollectionsResponse,
  StatisticsResponse,
  ReplicasResponse,
  GetLoadingProgressResponse,
  GetLoadStateResponse,
  DescribeAliasResponse,
  ListAliasesResponse,
  promisify,
  extractRequestMetadata,
  formatKeyValueData,
  checkCollectionName,
  sleep,
  formatCollectionSchema,
  formatStructArrayFieldSchema,
  formatStructArraySubFieldSchema,
  formatDescribedCol,
  getDataKey,
  validatePartitionNumbers,
  METADATA,
  AlterCollectionReq,
  DataType,
  parseToKeyValue,
  CreateCollectionWithFieldsReq,
  CreateCollectionWithSchemaReq,
  FieldSchema,
  FieldType,
  DropCollectionPropertiesReq,
  AlterCollectionFieldPropertiesReq,
  RefreshLoadReq,
  isVectorType,
  convertToDataType,
  AddCollectionFieldReq,
  AddCollectionFieldsReq,
  checkCollectionFieldsWithOptions,
  formatFieldSchema,
  formatFunctionSchema,
  AddCollectionFunctionReq,
  AlterCollectionFunctionReq,
  DropCollectionFunctionReq,
  AlterCollectionSchemaReq,
  AlterCollectionSchemaResponse,
  AddFunctionFieldReq,
  DropCollectionFieldReq,
  DropFunctionFieldReq,
  RefreshExternalCollectionReq,
  RefreshExternalCollectionResponse,
  GetRefreshExternalCollectionProgressReq,
  GetRefreshExternalCollectionProgressResponse,
  ListRefreshExternalCollectionJobsReq,
  ListRefreshExternalCollectionJobsResponse,
  CreateSnapshotReq,
  DropSnapshotReq,
  ListSnapshotsReq,
  ListSnapshotsResponse,
  DescribeSnapshotReq,
  DescribeSnapshotResponse,
  RestoreSnapshotReq,
  RestoreSnapshotResponse,
  ExportSnapshotReq,
  ExportSnapshotResponse,
  GetExportSnapshotStateReq,
  GetExportSnapshotStateResponse,
  RestoreExternalSnapshotReq,
  GetRestoreSnapshotStateReq,
  GetRestoreSnapshotStateResponse,
  ListRestoreSnapshotJobsReq,
  ListRestoreSnapshotJobsResponse,
  PinSnapshotDataReq,
  PinSnapshotDataResponse,
  UnpinSnapshotDataReq,
  FunctionType,
  IndexType,
  KeyValuePair,
  collectionNameReq,
} from '../';

// Schema helpers also support callers that supply protobufjs message factories.
// Keep the SDK's intermediate objects plain until they reach the wire boundary.
const plain = { create: (properties: Record<string, any>) => properties };
const schemaTypes = {
  fieldSchemaType: plain,
  structArrayFieldSchemaType: plain,
  functionSchemaType: plain,
};

// Convert a camelCase TypeSchema to the gRPC (snake_case) shape.
const formatGrpcTypeSchema = (
  typeSchema?: Record<string, any>
): Record<string, any> | undefined => {
  if (!typeSchema) {
    return undefined;
  }
  const result: Record<string, any> = {
    type_params: typeSchema.typeParams,
    nullable: !!typeSchema.nullable,
  };
  if (typeSchema.arrayElement) {
    result.array_element = formatGrpcTypeSchema(typeSchema.arrayElement);
  } else {
    result.leaf_type = typeSchema.leafType;
  }
  return result;
};

const toGrpcField = (schema: Record<string, any>): Record<string, any> => {
  let defaultValue = schema.defaultValue;
  if (defaultValue) {
    defaultValue = {
      [getDataKey(schema.dataType)]:
        defaultValue[getDataKey(schema.dataType, true)],
    };
  }

  const typeSchema = formatGrpcTypeSchema(schema.typeSchema);

  return {
    ...(typeSchema ? { type_schema: typeSchema } : {}),
    element_nullable: schema.elementNullable,
    fieldID: schema.fieldID,
    name: schema.name,
    is_primary_key: schema.isPrimaryKey,
    description: schema.description,
    data_type: schema.dataType,
    type_params: schema.typeParams,
    index_params: schema.indexParams,
    autoID: schema.autoID,
    state: schema.state,
    element_type: schema.elementType,
    default_value: defaultValue,
    is_dynamic: schema.isDynamic,
    is_partition_key: schema.isPartitionKey,
    is_clustering_key: schema.isClusteringKey,
    nullable: schema.nullable,
    is_function_output: schema.isFunctionOutput,
    external_field: schema.externalField,
  };
};

const toGrpcStruct = (schema: Record<string, any>) => {
  return {
    fieldID: schema.fieldID,
    name: schema.name,
    description: schema.description,
    type_params: schema.typeParams,
    nullable: schema.nullable,
    ...(schema.externalField && { external_field: schema.externalField }),
    fields: schema.fields.map(toGrpcField),
  };
};

// Alter RPCs historically copied even the inherited protobuf defaults.
// Embedded schema bytes (create and legacy add) encode only present fields.
const withFieldDefaults = (field: Record<string, any>) => ({
  ...field,
  fieldID: field.fieldID ?? 0,
  description: field.description ?? '',
  index_params: field.index_params ?? [],
  autoID: field.autoID ?? false,
  state: field.state ?? 0,
  element_type: field.element_type ?? DataType.None,
  is_dynamic: field.is_dynamic ?? false,
  nullable: field.nullable ?? false,
  external_field: field.external_field ?? '',
  element_nullable: field.element_nullable ?? false,
});

const toGrpcCollection = (schema: Record<string, any>) => ({
  name: schema.name,
  description: schema.description,
  enable_dynamic_field: schema.enableDynamicField,
  fields: schema.fields.map(toGrpcField),
  struct_array_fields: schema.structArrayFields.map(toGrpcStruct),
  functions: schema.functions?.map((fn: Record<string, any>) => ({
    name: fn.name,
    id: fn.id,
    description: fn.description,
    type: fn.type,
    params: fn.params,
    input_field_names: fn.inputFieldNames,
    output_field_names: fn.outputFieldNames,
    input_field_ids: fn.inputFieldIds,
    output_field_ids: fn.outputFieldIds,
  })),
  external_source: schema.externalSource,
  external_spec: schema.externalSpec,
  file_resource_ids: schema.fileResourceIds,
});

const EXTERNAL_COLLECTION_ALTER_SCHEMA_UNSUPPORTED =
  'alter collection schema operation is not supported for external collection';

/**
 * @see [collection operation examples](https://github.com/milvus-io/milvus-sdk-node/blob/main/example/Collection.ts)
 */
export class Collection extends Database {
  private readonly pendingDescriptions = new Map<
    string,
    { shareable: boolean; result: Promise<DescribeCollectionResponse> }
  >();

  // LRU cache for describe collection
  protected collectionInfoCache = new LRUCache<
    string,
    DescribeCollectionResponse
  >({
    max: 256,

    // Cache descriptions for 12 minutes.
    ttl: 1000 * 60 * 12,

    // return stale items before removing from cache?
    allowStale: false,

    updateAgeOnGet: false,
    updateAgeOnHas: false,
  });

  private getCollectionInfoCacheKey(data: collectionNameReq): string {
    return `${data.db_name || this.metadata.get(METADATA.DATABASE)}:${
      data.collection_name
    }`;
  }

  private invalidateCollectionInfo(data: collectionNameReq): void {
    const key = this.getCollectionInfoCacheKey(data);
    this.pendingDescriptions.delete(key);
    this.collectionInfoCache.delete(key);
  }

  private async callAlterCollectionSchema(
    data: collectionNameReq,
    action: Record<string, any>
  ): Promise<AlterCollectionSchemaResponse> {
    checkCollectionName(data);

    const req: any = {
      collection_name: data.collection_name,
      action,
    };

    if (data.db_name) {
      req.db_name = data.db_name;
    }

    const result = await promisify(
      this.channelPool,
      'AlterCollectionSchema',
      req,
      data.timeout || this.timeout,
      data
    );

    if (!result?.alter_status) {
      throw new Error(ERROR_REASONS.ALTER_COLLECTION_SCHEMA_STATUS_IS_REQUIRED);
    }

    if (result.alter_status.error_code === ErrorCode.SUCCESS) {
      this.invalidateCollectionInfo(data);
    }

    return result;
  }

  /**
   * Creates a new collection in Milvus.
   *
   * @param {CreateCollectionReq} data - The data for the new collection.
   * @param {string} data.collection_name - The name of the new collection.
   * @param {string} [data.description] - The description of the new collection.
   * @param {number} [data.num_partitions] - The number of partitions allowed in the new collection.
   * @param {string} [data.consistency_level] - The consistency level of the new collection. Can be "Strong" (Milvus default), "Session", "Bounded", "Eventually", or "Customized".
   * @param {FieldType[]} data.fields - The fields of the new collection. See [FieldType](https://github.com/milvus-io/milvus-sdk-node/blob/main/milvus/types/Collection.ts#L8) for more details.
   * @param {properties} [data.properties] - An optional object containing key-value pairs of properties for the collection.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC. If it is set to undefined, the client keeps waiting until the server responds or error occurs. Default is undefined.
   *
   * @returns {Promise<ResStatus>} The response status of the operation.
   * @returns {string} status.error_code - The error code of the operation.
   * @returns {string} status.reason - The reason for the error, if any.
   *
   * @example
   * ```
   *  const milvusClient = new milvusClient(MILUVS_ADDRESS);
   *  const resStatus = await milvusClient.createCollection({
   *    collection_name: 'my_collection',
   *    fields: [
   *      {
   *        name: "vector_01",
   *        description: "vector field",
   *        data_type: DataType.FloatVect,
   *        type_params: {
   *          dim: "8"
   *        }
   *      },
   *      {
   *        name: "age",
   *        data_type: DataType.Int64,
   *        autoID: true,
   *        is_primary_key: true,
   *        description: "",
   *      },
   *    ],
   *  });
   * ```
   */
  async _createCollection(data: CreateCollectionReq): Promise<ResStatus> {
    // Destructure the data object and set default values for consistency_level and description.
    const {
      collection_name,
      consistency_level = data.consistency_level || 'Bounded',
      num_partitions,
    } = data || {};

    let fields = (data as CreateCollectionWithFieldsReq).fields;

    if ((data as CreateCollectionWithSchemaReq).schema) {
      fields = (data as CreateCollectionWithSchemaReq).schema;
    }

    // Check if fields and collection_name are present, otherwise throw an error.
    if (!fields?.length || !collection_name) {
      throw new Error(ERROR_REASONS.CREATE_COLLECTION_CHECK_PARAMS);
    }

    const isExternalCollection = !!data.external_source;
    if (
      isExternalCollection &&
      ('auto_id' in data || fields.some(field => field.autoID))
    ) {
      throw new Error(ERROR_REASONS.CREATE_EXTERNAL_COLLECTION_AUTO_ID);
    }
    if (isExternalCollection && fields.some(field => field.is_primary_key)) {
      throw new Error(ERROR_REASONS.CREATE_EXTERNAL_COLLECTION_PRIMARY_KEY);
    }

    // Check if the fields are valid.
    checkCollectionFieldsWithOptions(fields, { isExternalCollection });

    // if num_partitions is set, validate it
    if (typeof num_partitions !== 'undefined') {
      validatePartitionNumbers(num_partitions);
    }

    const payload = formatCollectionSchema(data, schemaTypes);
    const schemaBytes = this.protocol.collectionSchema(
      toGrpcCollection(payload)
    );

    // Get the consistency level value from the ConsistencyLevelEnum object.
    const level =
      ConsistencyLevelEnum[
        consistency_level as keyof typeof ConsistencyLevelEnum
      ] ?? ConsistencyLevelEnum.Bounded;

    // build the request object
    const req: any = {
      ...data,
      schema: schemaBytes,
      consistency_level: level,
      enable_dynamic_field:
        data.enableDynamicField || data.enable_dynamic_field,
    };

    // if properties is set, parse it to key-value pairs
    if (data.properties) {
      req.properties = parseToKeyValue(data.properties);
    }

    // Call the promisify function to create the collection.
    // traceid will be automatically extracted from data by promisify
    const createPromise = await promisify(
      this.channelPool,
      'CreateCollection',
      req,
      data.timeout || this.timeout
    );

    // Return the promise.
    return createPromise;
  }

  /**
   * Add a new field to an existing collection in Milvus.
   * On Milvus 3.0.6+, use `parent[child]` with `nullable: true` to add a
   * sub-field to an existing StructArray. The server inherits the parent's
   * row nullability and capacity; Array sub-field limits describe the inner Array.
   *
   * @param {AddCollectionFieldReq} data - The request parameters.
   * @param {string} data.collection_name - The name of the collection to add the field to.
   * @param {FieldType} data.field - The field schema to be added.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC. If it is set to undefined, the client keeps waiting until the server responds or error occurs. Default is undefined.
   *
   * @returns {Promise<ResStatus>} The result of the operation.
   * @returns {string} status.error_code - The error code of the operation.
   * @returns {string} status.reason - The reason for the error, if any.
   *
   * @example
   * ```
   * const milvusClient = new MilvusClient(MILVUS_ADDRESS);
   * const resStatus = await milvusClient.addCollectionField({
   *   collection_name: 'my_collection',
   *   field: {
   *     name: 'new_field',
   *     data_type: 'Int64',
   *     is_primary_key: false,
   *     description: 'A new field'
   *   }
   * });
   * ```
   */
  async addCollectionField(data: AddCollectionFieldReq): Promise<ResStatus> {
    checkCollectionName(data);

    const isStructSubField = /[\[\]]/.test(data.field.name);
    if (isStructSubField) {
      if (
        !/^[A-Za-z_][A-Za-z_0-9]*\[[A-Za-z_][A-Za-z_0-9]*\]$/.test(
          data.field.name
        )
      ) {
        throw new Error(`Invalid struct sub-field path: ${data.field.name}`);
      }
      if (data.field.nullable !== true) {
        throw new Error(
          ERROR_REASONS.ADD_COLLECTION_STRUCT_SUB_FIELD_NULLABLE_REQUIRED
        );
      }
    }

    const dataType = convertToDataType(data.field.data_type);
    const elementType =
      typeof data.field.element_type === 'undefined'
        ? DataType.None
        : convertToDataType(data.field.element_type);
    const isStructArray =
      dataType === DataType.Array && elementType === DataType.Struct;

    if (isStructArray && !isStructSubField) {
      if (data.field.nullable !== true) {
        throw new Error(
          ERROR_REASONS.ADD_COLLECTION_STRUCT_FIELD_NULLABLE_REQUIRED
        );
      }

      const struct = toGrpcStruct(
        formatStructArrayFieldSchema(data.field, schemaTypes)
      );
      const result = await promisify(
        this.channelPool,
        'AddCollectionStructField',
        {
          collection_name: data.collection_name,
          ...(data.db_name ? { db_name: data.db_name } : {}),
          struct_array_field_schema: {
            ...struct,
            fieldID: struct.fieldID ?? 0,
            description: struct.description ?? '',
            fields: struct.fields.map(withFieldDefaults),
          },
        },
        data.timeout || this.timeout,
        data
      );

      if (result.error_code === ErrorCode.SUCCESS) {
        this.invalidateCollectionInfo(data);
      }
      return result;
    }

    if (isVectorType(dataType) && data.field.nullable !== true) {
      throw new Error(
        ERROR_REASONS.ADD_COLLECTION_FIELD_VECTOR_NULLABLE_REQUIRED
      );
    }

    const payload = isStructSubField
      ? formatStructArraySubFieldSchema(data.field, schemaTypes, false)
      : formatFieldSchema(data.field, schemaTypes);

    const fieldSchema = toGrpcField(payload);
    try {
      const result = await this.callAlterCollectionSchema(data, {
        add_request: {
          field_infos: [
            {
              field_schema: withFieldDefaults(fieldSchema),
            },
          ],
        },
      });
      if (
        !result.alter_status.reason?.includes(
          EXTERNAL_COLLECTION_ALTER_SCHEMA_UNSUPPORTED
        )
      ) {
        return result.alter_status;
      }
    } catch (error) {
      if ((error as { code?: number })?.code !== grpcStatus.UNIMPLEMENTED) {
        throw error;
      }
    }

    const schemaBytes = this.protocol.fieldSchema(fieldSchema);

    const result = await promisify(
      this.channelPool,
      'AddCollectionField',
      {
        ...data,
        schema: schemaBytes,
      },
      data.timeout || this.timeout
    );

    if (result.error_code === ErrorCode.SUCCESS) {
      this.invalidateCollectionInfo(data);
    }

    return result;
  }

  /**
   * Add multiple new fields to an existing collection in Milvus.
   *
   * @param {AddCollectionFieldsReq} data - The request parameters.
   * @param {string} data.collection_name - The name of the collection to add the fields to.
   * @param {FieldType[]} data.fields - Array of field schemas to be added.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC. If it is set to undefined, the client keeps waiting until the server responds or error occurs. Default is undefined.
   *
   * @returns {Promise<ResStatus>} The result of the operation.
   * @returns {string} status.error_code - The error code of the operation.
   * @returns {string} status.reason - The reason for the error, if any.
   *
   * @example
   * ```
   * const milvusClient = new MilvusClient(MILVUS_ADDRESS);
   * const resStatus = await milvusClient.addCollectionFields({
   *   collection_name: 'my_collection',
   *   fields: [
   *     {
   *       name: 'new_field_1',
   *       data_type: 'Int64',
   *       is_primary_key: false,
   *       description: 'First new field'
   *     },
   *     {
   *       name: 'new_field_2',
   *       data_type: 'FloatVector',
   *       dim: 128,
   *       description: 'Second new field'
   *     }
   *   ]
   * });
   * ```
   */
  async addCollectionFields(data: AddCollectionFieldsReq): Promise<ResStatus> {
    for (const field of data.fields) {
      const result = await this.addCollectionField({
        collection_name: data.collection_name,
        db_name: data.db_name,
        field,
        timeout: data.timeout,
      });

      if (result.error_code !== ErrorCode.SUCCESS) {
        return result;
      }
    }

    return {
      error_code: ErrorCode.SUCCESS,
      reason: '',
      code: 0,
      extra_info: {},
      retriable: false,
      detail: '',
    };
  }

  /**
   * Checks if a collection exists.
   *
   * @param {HasCollectionReq} data - The request parameters.
   * @param {string} data.collection_name - The name of the collection to check.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC. If it is set to undefined, the client keeps waiting until the server responds or error occurs. Default is undefined.
   *
   * @returns {Promise<BoolResponse>} The response from the server.
   * @returns {string} status.error_code - The error code of the operation.
   * @returns {string} status.reason - The reason for the error, if any.
   * @returns {boolean} value - `true` if the collection exists, `false` otherwise.
   *
   * @example
   * ```
   *  const milvusClient = new milvusClient(MILUVS_ADDRESS);
   *  const res = await milvusClient.hasCollection({ collection_name: 'my_collection' });
   * ```
   */
  async hasCollection(data: HasCollectionReq): Promise<BoolResponse> {
    checkCollectionName(data);

    let response = {
      status: {
        error_code: 'Success',
        reason: '',
        code: 0,
        extra_info: {},
        retriable: false,
        detail: '',
      },
      value: true,
    };

    // avoid to call describe collection, because it has cache
    const res = await promisify(
      this.channelPool,
      'DescribeCollection',
      data,
      data.timeout || this.timeout
    );

    if (res.status.error_code !== ErrorCode.SUCCESS) {
      response.value = false;
    }

    return response;
  }

  /**
   * Lists all collections or gets the loading status of a collection.
   *
   * @param {ShowCollectionsReq} data - The request parameters.
   * @param {ShowCollectionsType} [data.type] - The type of collections to show. Can be "All" (default) or "Loaded".
   * @param {string[]} [data.collection_names] - If `type` is "Loaded", Milvus will return `collection_names` along with their in-memory percentages.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC. If it is set to undefined, the client keeps waiting until the server responds or error occurs. Default is undefined.
   *
   * @returns {Promise<ShowCollectionsResponse>} The response from the server.
   * @returns {string} status.error_code - The error code of the operation.
   * @returns {string} status.reason - The reason for the error, if any.
   * @returns {CollectionData[]} data - An array containing information about each collection, including its name, ID, creation timestamp (UTC), and loaded percentage (100 means fully loaded).
   *
   * @example
   * ```
   *  const milvusClient = new milvusClient(MILUVS_ADDRESS);
   *  const res = await milvusClient.showCollections();
   * ```
   */
  async showCollections(
    data?: ShowCollectionsReq
  ): Promise<ShowCollectionsResponse> {
    const req: any = {
      type: data ? data.type : ShowCollectionsType.All,
      collection_names: data?.collection_names || [],
    };

    if (data?.db_name) {
      req.db_name = data.db_name;
    }

    const promise = await promisify(
      this.channelPool,
      'ShowCollections',
      req,
      data?.timeout || this.timeout
    );
    const result: CollectionData[] = [];
    promise.collection_names.forEach((name: string, index: number) => {
      result.push({
        name,
        id: promise.collection_ids[index],
        timestamp: promise.created_utc_timestamps[index],
        loadedPercentage: promise.inMemory_percentages[index],
      });
    });
    promise.data = result;

    return promise;
  }

  /**
   * Modifies collection properties.
   *
   * @param {AlterCollectionReq} data - The request parameters.
   * @param {string} data.collection_name - The name of the collection to modify.
   * @param {Object} data.properties - The properties to modify. For example, to change the TTL, use {"collection.ttl.seconds": 18000}.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC. If it is set to undefined, the client keeps waiting until the server responds or error occurs. Default is undefined.
   *
   * @returns {Promise<ResStatus>} The response status of the operation.
   * @returns {string} status.error_code - The error code of the operation.
   * @returns {string} status.reason - The reason for the error, if any.
   *
   * @example
   * ```
   *  const milvusClient = new milvusClient(MILUVS_ADDRESS);
   *  const resStatus = await milvusClient.alterCollection({
   *    collection_name: 'my-collection',
   *    properties: {"collection.ttl.seconds": 18000}
   *  });
   * ```
   */
  async alterCollectionProperties(
    data: AlterCollectionReq
  ): Promise<ResStatus> {
    checkCollectionName(data);

    const req: any = {
      collection_name: data.collection_name,
      properties: parseToKeyValue(data.properties),
    };

    if (data.db_name) {
      req.db_name = data.db_name;
    }

    const promise = await promisify(
      this.channelPool,
      'AlterCollection',
      req,
      data?.timeout || this.timeout
    );

    return promise;
  }

  /**
   * @deprecated Use alterCollectionProperties instead.
   */
  alterCollection = this.alterCollectionProperties;

  /**
   * Drops collection properties.
   * Note that this operation only deletes the properties of the collection, not the collection itself.
   * If you want to delete the collection, use the dropCollection method.
   *
   * @param {DropCollectionPropertiesReq} data - The request parameters.
   * @param {string} data.collection_name - The name of the collection to modify.
   * @param {string[]} data.properties - The properties to delete. For example, to delete the TTL, use ["collection.ttl.seconds"].
   * @param {string} [data.db_name] - The name of the database where the collection is located.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC. If it is set to undefined, the client keeps waiting until the server responds or error occurs. Default is undefined.
   *
   * @returns {Promise<ResStatus>} The response status of the operation.
   * @returns {string} status.error_code - The error code of the operation.
   * @returns {string} status.reason - The reason for the error, if any.
   *
   * @example
   * ```
   * const milvusClient = new milvusClient(MILUVS_ADDRESS);
   * const resStatus = await milvusClient.dropCollectionProperties({
   *  collection_name: 'my-collection',
   *  delete_keys: ["collection.ttl.seconds"]
   * });
   * ```
   *
   */
  async dropCollectionProperties(
    data: DropCollectionPropertiesReq
  ): Promise<ResStatus> {
    const req: any = {
      collection_name: data.collection_name,
      properties: [],
      delete_keys: data.properties,
    };

    if (data.db_name) {
      req.db_name = data.db_name;
    }

    const promise = await promisify(
      this.channelPool,
      'AlterCollection',
      {
        ...req,
      },
      data?.timeout || this.timeout
    );

    return promise;
  }

  /**
   * Modifies a collection field's properties.
   * Note that this operation only modifies the properties of the field, not the field itself.
   *
   * @param {AlterCollectionFieldPropertiesReq} data - The request parameters.
   * @param {string} data.collection_name - The name of the collection to modify.
   * @param {string} data.field_name - The name of the field to modify.
   * @param {Object} data.properties - The properties to modify. For example, to change field mmap setting and max_length, use { 'mmap.enabled', true, max_length: 128}.
   * @param {string} [data.db_name] - The name of the database where the collection is located.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC. If it is set to undefined, the client keeps waiting until the server responds or error occurs. Default is undefined.
   *
   * @returns {Promise<ResStatus>} The response status of the operation.
   * @returns {string} status.error_code - The error code of the operation.
   * @returns {string} status.reason - The reason for the error, if any.
   *
   * @example
   * ```
   * const milvusClient = new milvusClient(MILUVS_ADDRESS);
   * const resStatus = await milvusClient.alterCollectionField({
   *   collection_name: 'my-collection',
   *   field_name: 'my-field',
   *   properties: {"mmap.enabled": true}
   * });
   * ```
   */
  async alterCollectionFieldProperties(
    data: AlterCollectionFieldPropertiesReq
  ): Promise<ResStatus> {
    const req: any = {
      collection_name: data.collection_name,
      field_name: data.field_name,
      properties: parseToKeyValue(data.properties),
    };

    if (data.db_name) {
      req.db_name = data.db_name;
    }

    const promise = await promisify(
      this.channelPool,
      'AlterCollectionField',
      req,
      data?.timeout || this.timeout
    );

    return promise;
  }

  // alias
  list_collections = this.showCollections;
  // alias
  listCollections = this.showCollections;

  /**
   * Shows the details of a collection, such as its name and schema.
   *
   * @param {DescribeCollectionReq} data - The request parameters.
   * @param {string} data.collection_name - The name of the collection to describe.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC. If it is set to undefined, the client keeps waiting until the server responds or error occurs. Default is undefined.
   *
   * @returns {Promise<DescribeCollectionResponse>} The response from the server.
   * @returns {string} status.error_code - The error code of the operation.
   * @returns {string} status.reason - The reason for the error, if any.
   * @returns {FieldSchema[]} schema - Information of all fields in this collection.
   * @returns {string} collectionID - The ID of the collection.
   *
   * @example
   * ```
   *  const milvusClient = new milvusClient(MILUVS_ADDRESS);
   *  const res = await milvusClient.describeCollection({ collection_name: 'my_collection' });
   * ```
   */
  async describeCollection(
    data: DescribeCollectionReq
  ): Promise<DescribeCollectionResponse> {
    checkCollectionName(data);

    const key = this.getCollectionInfoCacheKey(data);

    if (data.cache === true) {
      const cached = this.collectionInfoCache.get(key);
      if (cached) return cached;
    }

    // Explicit refreshes, deadlines and request metadata belong to the caller.
    const shareable =
      data.cache === true &&
      data.timeout === undefined &&
      !data.cluster_id &&
      !extractRequestMetadata(data);
    const pending = this.pendingDescriptions.get(key);
    if (shareable && pending?.shareable) return pending.result;

    const result = promisify(
      this.channelPool,
      'DescribeCollection',
      data,
      data.timeout || this.timeout
    ).then(response =>
      response.status.error_code === ErrorCode.SUCCESS
        ? formatDescribedCol(response)
        : response
    );
    const lookup = { shareable, result };
    this.pendingDescriptions.set(key, lookup);
    try {
      const description = await result;
      // A later refresh or schema mutation supersedes this lookup.
      if (
        this.pendingDescriptions.get(key) === lookup &&
        description.status.error_code === ErrorCode.SUCCESS
      ) {
        this.collectionInfoCache.set(key, description);
      }
      return description;
    } finally {
      if (this.pendingDescriptions.get(key) === lookup) {
        this.pendingDescriptions.delete(key);
      }
    }
  }

  /**
   * Batch describe collections. Returns schema and details for multiple collections in one call.
   *
   * @param {BatchDescribeCollectionReq} data - The request parameters.
   * @param {string[]} data.collection_names - The names of the collections to describe.
   * @param {string} [data.db_name] - The database name.
   * @param {number[]} [data.collectionIDs] - The IDs of the collections to describe.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC.
   *
   * @returns {Promise<BatchDescribeCollectionResponse>} The response from the server.
   * @returns {string} status.error_code - The error code of the operation.
   * @returns {string} status.reason - The reason for the error, if any.
   * @returns {DescribeCollectionResponse[]} responses - Array of describe collection responses.
   *
   * @example
   * ```
   *  const milvusClient = new MilvusClient(MILVUS_ADDRESS);
   *  const res = await milvusClient.batchDescribeCollections({
   *    collection_names: ['collection1', 'collection2'],
   *  });
   * ```
   */
  async batchDescribeCollections(
    data: BatchDescribeCollectionReq
  ): Promise<BatchDescribeCollectionResponse> {
    const promise = await promisify(
      this.channelPool,
      'BatchDescribeCollection',
      {
        collection_name: data.collection_names,
        db_name: data.db_name,
        collectionID: data.collectionIDs || [],
      },
      data.timeout || this.timeout
    );

    if (promise.status.error_code !== ErrorCode.SUCCESS || !promise.responses) {
      return promise;
    }

    // format each collection response
    promise.responses = promise.responses.map(formatDescribedCol);

    return promise;
  }

  /**
   * Show the statistics information of a collection.
   *
   * @param {GetCollectionStatisticsReq} data - The request parameters.
   * @param {string} data.collection_name - The name of the collection to get statistics for.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC. If it is set to undefined, the client keeps waiting until the server responds or error occurs. Default is undefined.
   *
   * @returns {Promise<StatisticsResponse>} The response from the server.
   * @returns {string} status.error_code - The error code of the operation.
   * @returns {string} status.reason - The reason for the error, if any.
   * @returns {Object[]} stats - An array of objects, each containing a key-value pair representing a statistic.
   * @returns {Object} data - Transforms every **stats** entry to an object,
   * including schema-version Backfill progress when reported by Milvus (for
   * example, `schema_version_consistent_segments` and
   * `schema_version_total_segments`).
   *
   * @example
   * ```
   *  const milvusClient = new milvusClient(MILUVS_ADDRESS);
   *  const res = await milvusClient.getCollectionStatistics({ collection_name: 'my_collection' });
   * ```
   */
  async getCollectionStatistics(
    data: GetCollectionStatisticsReq
  ): Promise<StatisticsResponse> {
    checkCollectionName(data);

    const promise = await promisify(
      this.channelPool,
      'GetCollectionStatistics',
      data,
      data.timeout || this.timeout
    );

    promise.data = formatKeyValueData(
      promise.stats,
      promise.stats.map(({ key }: KeyValuePair) => key)
    );

    return promise;
  }
  // alias
  getCollectionStats = this.getCollectionStatistics;

  /**
   * Load collection data into query nodes, then you can do vector search on this collection.
   * It's an async function, but you can use showCollections to check loading status.
   *
   * @param {LoadCollectionReq} data - The request parameters.
   * @param {string} data.collection_name - The name of the collection to load.
   * @param {number} [data.replica_number] - The number of replicas.
   * @param {'low' | 'high'} [data.priority] - Server-side load priority. The server defaults to 'high'.
   * @param {string[]} [data.resource_groups] - The names of the resource groups.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC. If it is set to undefined, the client keeps waiting until the server responds or error occurs. Default is undefined.
   *
   * @returns {Promise<ResStatus>} The response status of the operation.
   * @returns {string} status.error_code - The error code of the operation.
   * @returns {string} status.reason - The reason for the error, if any.
   *
   * @example
   * ```
   *  const milvusClient = new milvusClient(MILUVS_ADDRESS);
   *  const resStatus = await milvusClient.loadCollection({ collection_name: 'my_collection' });
   * ```
   */
  async loadCollectionAsync(data: LoadCollectionReq): Promise<ResStatus> {
    checkCollectionName(data);

    const promise = await promisify(
      this.channelPool,
      'LoadCollection',
      withLoadPriority(data),
      data.timeout || this.timeout
    );
    return promise;
  }

  /**
   * Refresh the loading status of a collection.
   *
   * @param {RefreshLoadReq} data - The request parameters.
   * @param {string} data.collection_name - The name of the collection to refresh.
   * @param {string} [data.db_name] - The name of the database where the collection is located.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC. If it is set to undefined, the client keeps waiting until the server responds or error occurs. Default is undefined.
   *
   * @returns {Promise<ResStatus>} The response status of the operation.
   * @returns {string} status.error_code - The error code of the operation.
   * @returns {string} status.reason - The reason for the error, if any.
   *
   * @example
   * ```
   *  const milvusClient = new milvusClient(MILUVS_ADDRESS);
   *  const resStatus = await milvusClient.refreshLoad({ collection_name: 'my_collection' });
   * ```
   */
  async refreshLoad(data: RefreshLoadReq): Promise<ResStatus> {
    return this.loadCollectionAsync({ ...data, refresh: true });
  }

  /**
   * Same function as loadCollection, but it's a synchronous function.
   * Helps to ensure this collection is loaded.
   *
   * @param {LoadCollectionReq} data - The request parameters.
   * @param {string} data.collection_name - The name of the collection to load.
   * @param {number} [data.replica_number] - The number of replicas.
   * @param {'low' | 'high'} [data.priority] - Server-side load priority. The server defaults to 'high'.
   * @param {string[]} [data.resource_groups] - The names of the resource groups.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC. If it is set to undefined, the client keeps waiting until the server responds or error occurs. Default is undefined.
   *
   * @returns {Promise<ResStatus>} The response status of the operation.
   * @returns {string} status.error_code - The error code of the operation.
   * @returns {string} status.reason - The reason for the error, if any.
   *
   * @example
   * ```
   *  const milvusClient = new milvusClient(MILUVS_ADDRESS);
   *  const resStatus = await milvusClient.loadCollectionSync({ collection_name: 'my_collection' });
   * ```
   */
  async loadCollection(data: LoadCollectionReq): Promise<ResStatus> {
    checkCollectionName(data);

    const promise = await promisify(
      this.channelPool,
      'LoadCollection',
      withLoadPriority(data),
      data.timeout || this.timeout
    );

    if (promise.error_code !== ErrorCode.SUCCESS) {
      throw new Error(
        `ErrorCode: ${promise.error_code}. Reason: ${promise.reason}`
      );
    }

    let loadedPercentage = 0;
    while (Number(loadedPercentage) < 100) {
      const getLoadingProgressParam = {
        collection_name: data.collection_name,
      } as GetLoadingProgressReq;

      if (data.db_name) {
        getLoadingProgressParam.db_name = data.db_name;
      }
      let res = await this.getLoadingProgress(getLoadingProgressParam);

      if (res.status.error_code !== ErrorCode.SUCCESS) {
        throw new Error(
          `ErrorCode: ${res.status.error_code}. Reason: ${res.status.reason}`
        );
      }
      loadedPercentage = Number(res.progress);
      // sleep 400ms
      await sleep(400);
    }

    return promise;
  }

  loadCollectionSync = this.loadCollection;

  /**
   * Release a collection from cache to reduce cache usage.
   * Note that you cannot search while the corresponding collection is unloaded.
   *
   * @param {ReleaseLoadCollectionReq} data - The request parameters.
   * @param {string} data.collection_name - The name of the collection to release.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC. If it is set to undefined, the client keeps waiting until the server responds or error occurs. Default is undefined.
   *
   * @returns {Promise<ResStatus>} The response status of the operation.
   * @returns {string} status.error_code - The error code of the operation.
   * @returns {string} status.reason - The reason for the error, if any.
   *
   * @example
   * ```
   *  const milvusClient = new milvusClient(MILUVS_ADDRESS);
   *  const resStatus = await milvusClient.releaseCollection({ collection_name: 'my_collection' });
   * ```
   */
  async releaseCollection(data: ReleaseLoadCollectionReq): Promise<ResStatus> {
    checkCollectionName(data);

    const promise = await promisify(
      this.channelPool,
      'ReleaseCollection',
      data,
      data.timeout || this.timeout
    );
    return promise;
  }

  /**
   * Rename a collection.
   *
   * @param {RenameCollectionReq} data - The request parameters.
   * @param {string} data.collection_name - The current name of the collection.
   * @param {string} data.new_collection_name - The new name for the collection.
   * @param {string} data.db_name - Optional, the name of the database where the collection is located.
   * @param {string} data.new_db_name - Optional, the name of the database where the new collection will be located.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC. If it is set to undefined, the client keeps waiting until the server responds or error occurs. Default is undefined.
   *
   * @returns {Promise<ResStatus>} The response status of the operation.
   * @returns {string} status.error_code - The error code of the operation.
   * @returns {string} status.reason - The reason for the error, if any.
   *
   * @example
   * ```
   *  const milvusClient = new milvusClient(MILUVS_ADDRESS);
   *  const resStatus = await milvusClient.renameCollection({
   *    collection_name: 'my_collection',
   *    new_collection_name: 'my_new_collection'
   *  });
   * ```
   */
  async renameCollection(data: RenameCollectionReq): Promise<ResStatus> {
    const req: any = {
      oldName: data.collection_name,
      newName: data.new_collection_name,
    };

    // if db_name is set, add it to the request
    if (data.db_name) {
      req.db_name = data.db_name;
    }

    // if new_db_name is set, add it to the request
    if (data.new_db_name) {
      req.newDBName = data.new_db_name;
    }

    const promise = await promisify(
      this.channelPool,
      'RenameCollection',
      req,
      data.timeout || this.timeout
    );
    return promise;
  }

  /**
   * Drop a collection. Note that this drops all data in the collection.
   *
   * @param {DropCollectionReq} data - The request parameters.
   * @param {string} data.collection_name - The name of the collection to drop.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC. If it is set to undefined, the client keeps waiting until the server responds or error occurs. Default is undefined.
   *
   * @returns {Promise<ResStatus>} The response status of the operation.
   * @returns {string} status.error_code - The error code of the operation.
   * @returns {string} status.reason - The reason for the error, if any.
   *
   * @example
   * ```
   *  const milvusClient = new milvusClient(MILUVS_ADDRESS);
   *  const resStatus = await milvusClient.dropCollection({ collection_name: 'my_collection' });
   * ```
   */
  async dropCollection(data: DropCollectionReq): Promise<ResStatus> {
    checkCollectionName(data);

    const promise = await promisify(
      this.channelPool,
      'DropCollection',
      data,
      data.timeout || this.timeout
    );

    this.invalidateCollectionInfo(data);
    return promise;
  }
  // alias
  drop_collection = this.dropCollection;

  /**
   * Truncate a collection. This removes all data in the collection but keeps the collection schema.
   *
   * @param {DropCollectionReq} data - The request parameters.
   * @param {string} data.collection_name - The name of the collection to truncate.
   * @param {string} [data.db_name] - The database name.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC.
   *
   * @returns {Promise<ResStatus>} The response status of the operation.
   * @returns {string} status.error_code - The error code of the operation.
   * @returns {string} status.reason - The reason for the error, if any.
   *
   * @example
   * ```
   *  const milvusClient = new MilvusClient(MILVUS_ADDRESS);
   *  const resStatus = await milvusClient.truncateCollection({ collection_name: 'my_collection' });
   * ```
   */
  async truncateCollection(
    data: DropCollectionReq
  ): Promise<{ status: ResStatus }> {
    checkCollectionName(data);

    const promise = await promisify(
      this.channelPool,
      'TruncateCollection',
      data,
      data.timeout || this.timeout
    );
    return promise;
  }

  /**
   * Create a collection alias, then you can use the alias instead of the collection_name when you perform a vector search.
   *
   * @param {CreateAliasReq} data - The request parameters.
   * @param {string} data.alias - The alias name.
   * @param {string} data.collection_name - The name of the collection.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC. If it is set to undefined, the client keeps waiting until the server responds or error occurs. Default is undefined.
   *
   * @returns {Promise<ResStatus>} The response status of the operation.
   * @returns {string} status.error_code - The error code of the operation.
   * @returns {string} status.reason - The reason for the error, if any.
   *
   * @example
   * ```
   *  const milvusClient = new milvusClient(MILUVS_ADDRESS);
   *  const resStatus = await milvusClient.createAlias({
   *    alias: 'my_collection_alias',
   *    collection_name: 'my_collection',
   *  });
   * ```
   */
  async createAlias(data: CreateAliasReq): Promise<ResStatus> {
    checkCollectionName(data);
    if (!data.alias) {
      throw new Error(ERROR_REASONS.ALIAS_NAME_IS_REQUIRED);
    }
    const promise = await promisify(
      this.channelPool,
      'CreateAlias',
      data,
      data.timeout || this.timeout
    );
    return promise;
  }

  /**
   * Describe a collection alias.
   *
   * @param {DescribeAliasReq} data - The request parameters.
   * @param {string} data.alias - The alias name.
   * @param {string} data.collection_name - The name of the collection.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC. If it is set to undefined, the client keeps waiting until the server responds or error occurs. Default is undefined.
   *
   * @returns {Promise<DescribeAliasResponse>} The response from the server.
   * @returns {string} status.error_code - The error code of the operation.
   * @returns {string} status.reason - The reason for the error, if any.
   * @returns {string} collection - The name of the collection that the alias points to.
   * @returns {string} alias - The alias of the collection.
   *
   * @example
   * ```
   *  const milvusClient = new milvusClient(MILUVS_ADDRESS);
   *  const res = await milvusClient.describeAlias({
   *    alias: 'my_collection_alias',
   *    collection_name: 'my_collection',
   *  });
   * ```
   */
  async describeAlias(data: DescribeAliasReq): Promise<DescribeAliasResponse> {
    checkCollectionName(data);
    if (!data.alias) {
      throw new Error(ERROR_REASONS.ALIAS_NAME_IS_REQUIRED);
    }
    const promise = await promisify(
      this.channelPool,
      'DescribeAlias',
      data,
      data.timeout || this.timeout
    );
    return promise;
  }

  /**
   * List all aliases of a collection.
   *
   * @param {ListAliasesReq} data - The request parameters.
   * @param {string} data.collection_name - The name of the collection.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC. If it is set to undefined, the client keeps waiting until the server responds or error occurs. Default is undefined.
   *
   * @returns {Promise<ListAliasesResponse>} The response from the server.
   * @returns {string} status.error_code - The error code of the operation.
   * @returns {string} status.reason - The reason for the error, if any.
   * @returns {string[]} aliases - The list of aliases of the collection.
   *
   * @example
   * ```
   *  const milvusClient = new milvusClient(MILUVS_ADDRESS);
   *  const res = await milvusClient.listAliases({
   *    collection_name: 'my_collection',
   *  });
   * ```
   */
  async listAliases(data: ListAliasesReq): Promise<ListAliasesResponse> {
    checkCollectionName(data);
    if (!data.collection_name) {
      throw new Error(ERROR_REASONS.COLLECTION_NAME_IS_REQUIRED);
    }
    const promise = await promisify(
      this.channelPool,
      'ListAliases',
      data,
      data.timeout || this.timeout
    );
    return promise;
  }

  /**
   * Drop a collection alias.
   *
   * @param {DropAliasReq} data - The request parameters.
   * @param {string} data.alias - The alias name.
   * @param {string} data.collection_name - The name of the collection.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC. If it is set to undefined, the client keeps waiting until the server responds or error occurs. Default is undefined.
   *
   * @returns {Promise<ResStatus>} The response status of the operation.
   * @returns {string} status.error_code - The error code of the operation.
   * @returns {string} status.reason - The reason for the error, if any.
   *
   * @example
   * ```
   *  const milvusClient = new milvusClient(MILUVS_ADDRESS);
   *  const resStatus = await milvusClient.dropAlias({
   *    alias: 'my_collection_alias',
   *    collection_name: 'my_collection',
   *  });
   * ```
   */
  async dropAlias(data: DropAliasReq): Promise<ResStatus> {
    if (!data.alias) {
      throw new Error(ERROR_REASONS.ALIAS_NAME_IS_REQUIRED);
    }
    const promise = await promisify(
      this.channelPool,
      'DropAlias',
      data,
      data.timeout || this.timeout
    );
    return promise;
  }

  /**
   * Alter a collection alias.
   *
   * @param {AlterAliasReq} data - The request parameters.
   * @param {string} data.alias - The alias name.
   * @param {string} data.collection_name - The name of the collection.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC. If it is set to undefined, the client keeps waiting until the server responds or error occurs. Default is undefined.
   *
   * @returns {Promise<ResStatus>} The response status of the operation.
   * @returns {string} status.error_code - The error code of the operation.
   * @returns {string} status.reason - The reason for the error, if any.
   *
   * @example
   * ```
   *  const milvusClient = new milvusClient(MILUVS_ADDRESS);
   *  const resStatus = await milvusClient.alterAlias({
   *    alias: 'my_collection_alias',
   *    collection_name: 'my_collection',
   *  });
   * ```
   */
  async alterAlias(data: AlterAliasReq): Promise<ResStatus> {
    checkCollectionName(data);
    if (!data.alias) {
      throw new Error(ERROR_REASONS.ALIAS_NAME_IS_REQUIRED);
    }
    const promise = await promisify(
      this.channelPool,
      'AlterAlias',
      data,
      data.timeout || this.timeout
    );
    return promise;
  }

  /**
   * Perform compaction on a collection. This operation reduces the storage space used by the collection by removing deleted data and optimizing the data layout.
   *
   * @param {CompactReq} data - The request parameters.
   * @param {string} data.collection_name - The name of the collection to compact.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC. If it is set to undefined, the client keeps waiting until the server responds or error occurs. Default is undefined.
   *
   * @returns {Promise<CompactionResponse>} The response of the operation.
   * @returns {string} status.error_code - The error code of the operation.
   * @returns {string} status.reason - The reason for the error, if any.
   * @returns {string} compactionID - The ID of the compaction operation.
   *
   * @example
   * ```
   *  const milvusClient = new milvusClient(MILUVS_ADDRESS);
   *  const resStatus = await milvusClient.compact({
   *    collection_name: 'my_collection',
   *  });
   * ```
   */
  async compact(data: CompactReq): Promise<CompactionResponse> {
    checkCollectionName(data);

    const describeReq: DescribeCollectionReq = {
      collection_name: data.collection_name,
    };
    if (data.db_name) {
      describeReq.db_name = data.db_name;
    }
    if (typeof data.timeout !== 'undefined') {
      describeReq.timeout = data.timeout;
    }

    const collectionInfo = await this.describeCollection(describeReq);
    const { timeout, ...compactionReq } = data;
    const res = await promisify(
      this.channelPool,
      'ManualCompaction',
      {
        ...compactionReq,
        collectionID: collectionInfo.collectionID,
      },
      timeout || this.timeout
    );
    return res;
  }

  /**
   * Get the compaction state of a targeted compaction id.
   *
   * @param {GetCompactionStateReq} data - The request parameters.
   * @param {number|string} data.compactionID - The ID of the compaction operation, returned by the compact method.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC. If it is set to undefined, the client keeps waiting until the server responds or error occurs. Default is undefined.
   *
   * @returns {Promise<GetCompactionStateResponse>} The response of the operation.
   * @returns {string} status.error_code - The error code of the operation.
   * @returns {string} status.reason - The reason for the error, if any.
   * @returns {string} state - The state of the compaction operation.
   *
   * @example
   * ```
   *  const milvusClient = new milvusClient(MILUVS_ADDRESS);
   *  const resStatus = await milvusClient.getCompactionState({
   *    compactionID: 'your_compaction_id',
   *  });
   * ```
   */
  async getCompactionState(
    data: GetCompactionStateReq
  ): Promise<GetCompactionStateResponse> {
    if (!data || !data.compactionID) {
      throw new Error(ERROR_REASONS.COMPACTION_ID_IS_REQUIRED);
    }
    const res = await promisify(
      this.channelPool,
      'GetCompactionState',
      data,
      data.timeout || this.timeout
    );
    return res;
  }

  /**
   * Get the plans for a manual compaction job. Milvus 3.0.2+ includes task
   * metadata and all output segments in each merge info.
   *
   * @param {GetCompactionPlansReq} data - The request parameters.
   * @param {number|string} data.compactionID - The ID of the compaction operation, returned by the compact method.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC. If it is set to undefined, the client keeps waiting until the server responds or error occurs. Default is undefined.
   *
   * @returns {Promise<GetCompactionPlansResponse>} The response of the operation.
   * @returns {string} status.error_code - The error code of the operation.
   * @returns {string} status.reason - The reason for the error, if any.
   * @returns {string} state - The state of the compaction operation.
   *
   * @example
   * ```
   *  const milvusClient = new milvusClient(MILUVS_ADDRESS);
   *  const resStatus = await milvusClient.getCompactionStateWithPlans({
   *    compactionID: 'your_compaction_id',
   *  });
   * ```
   */
  async getCompactionStateWithPlans(
    data: GetCompactionPlansReq
  ): Promise<GetCompactionPlansResponse> {
    if (!data || !data.compactionID) {
      throw new Error(ERROR_REASONS.COMPACTION_ID_IS_REQUIRED);
    }
    const res = await promisify(
      this.channelPool,
      'GetCompactionStateWithPlans',
      { compactionID: data.compactionID },
      data.timeout || this.timeout,
      extractRequestMetadata(data)
    );
    return res;
  }

  /**
   * List retained automatic and manual compaction tasks for a collection.
   * Requires Milvus 3.0.2+. The server eventually removes terminal tasks.
   *
   * @param data.collection_name - Collection to inspect.
   * @param data.db_name - Database containing the collection. Defaults to the client's current database.
   * @param data.timeout - RPC timeout in milliseconds.
   * @returns The status, aggregate state, and task details in `mergeInfos`.
   */
  async listCompactionTasks(
    data: ListCompactionTasksReq
  ): Promise<ListCompactionTasksResponse> {
    if (
      typeof data?.collection_name !== 'string' ||
      !data.collection_name.trim()
    ) {
      throw new Error(ERROR_REASONS.COLLECTION_NAME_IS_REQUIRED);
    }
    const { collection_name, db_name, timeout } = data;
    return promisify(
      this.channelPool,
      'GetCompactionStateWithPlans',
      {
        collection_name,
        db_name: db_name ?? this.metadata.get(METADATA.DATABASE),
      },
      timeout || this.timeout,
      extractRequestMetadata(data)
    );
  }

  /**
   * Get replicas of a collection.
   *
   * @param {GetReplicaReq} data - The request parameters.
   * @param {number|string} data.collectionID - The ID of the collection.
   * @param {boolean} [data.with_shard_nodes] - Whether to include shard nodes information.
   * @param {string} [data.collection_name] - The name of the collection.
   * @param {string} [data.db_name] - The name of the database.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC. If it is set to undefined, the client keeps waiting until the server responds or error occurs. Default is undefined.
   *
   * @returns {Promise<ReplicasResponse>} The response of the operation.
   * @returns {string} status.error_code - The error code of the operation.
   * @returns {string} status.reason - The reason for the error, if any.
   * @returns {ReplicaInfo[]} replicas - An array of replica information.
   *
   * @example
   * ```
   *  const milvusClient = new milvusClient(MILUVS_ADDRESS);
   *  const resStatus = await milvusClient.getReplicas({
   *    collectionID: 'your_collection_id',
   *  });
   * ```
   *
   * @returns
   * ```
   * {
   *  replicas: [
   *     {
   *      partition_ids: [Array],
   *      shard_replicas: [Array],
   *      node_ids: [Array],
   *      replicaID: '436724291187770258',
   *      collectionID: '436777253933154305',
   *      resource_group_name: '__default_resource_group',
   *      num_outbound_node: {}
   *    }
   *  ],
   *  status: { error_code: 'Success', reason: '' }
   * }
   * ```
   */
  async getReplicas(data: GetReplicaReq): Promise<ReplicasResponse> {
    if (!data || !data.collectionID) {
      throw new Error(ERROR_REASONS.COLLECTION_ID_IS_REQUIRED);
    }
    const res = await promisify(
      this.channelPool,
      'GetReplicas',
      data,
      data.timeout || this.timeout
    );
    return res;
  }
  // alias
  describeReplicas = this.getReplicas;

  /**
   * Get the loading progress of a collection.
   *
   * @param {GetLoadingProgressReq} data - The request parameters.
   * @param {string} data.collection_name - The name of the collection.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC. If it is set to undefined, the client keeps waiting until the server responds or error occurs. Default is undefined.
   *
   * @returns {Promise<GetLoadingProgressResponse>} The response of the operation.
   * @returns {string} status.error_code - The error code of the operation.
   * @returns {string} status.reason - The reason for the error, if any.
   * @returns {number} total_row_num - The total number of rows in the collection.
   * @returns {number} total_loaded_row_num - The total number of loaded rows in the collection.
   *
   * @throws {Error} if `collection_name` property is not present in `data`.
   *
   * @example
   * ```
   *  const milvusClient = new milvusClient(MILUVS_ADDRESS);
   *  const resStatus = await milvusClient.getLoadingProgress({
   *    collection_name: 'my_collection',
   *  });
   * ```
   */
  async getLoadingProgress(
    data: GetLoadingProgressReq
  ): Promise<GetLoadingProgressResponse> {
    if (!data || !data.collection_name) {
      throw new Error(ERROR_REASONS.COLLECTION_NAME_IS_REQUIRED);
    }
    const res = await promisify(
      this.channelPool,
      'GetLoadingProgress',
      data,
      data.timeout || this.timeout
    );
    return res;
  }

  /**
   * Get the loading state of a collection.
   *
   * @param {GetLoadStateReq} data - The request parameters.
   * @param {string} data.collection_name - The name of the collection.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC. If it is set to undefined, the client keeps waiting until the server responds or error occurs. Default is undefined.
   *
   * @returns {Promise<GetLoadStateResponse>} The response of the operation.
   * @returns {string} status.error_code - The error code of the operation.
   * @returns {string} status.reason - The reason for the error, if any.
   * @returns {string} state - The loading state of the collection.
   *
   * @throws {Error} if `collection_name` property is not present in `data`.
   *
   * @example
   * ```
   *  const milvusClient = new milvusClient(MILUVS_ADDRESS);
   *  const resStatus = await milvusClient.getLoadState({
   *    collection_name: 'my_collection',
   *  });
   * ```
   */
  async getLoadState(data: GetLoadStateReq): Promise<GetLoadStateResponse> {
    if (!data || !data.collection_name) {
      throw new Error(ERROR_REASONS.COLLECTION_NAME_IS_REQUIRED);
    }
    const res = await promisify(
      this.channelPool,
      'GetLoadState',
      data,
      data.timeout || this.timeout
    );
    return res;
  }

  /**
   * Get the primary key field name of a collection.
   *
   * @param {DescribeCollectionReq} data - The request parameters.
   * @param {string} data.collection_name - The name of the collection.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC. If it is set to undefined, the client keeps waiting until the server responds or error occurs. Default is undefined.
   *
   * @returns {Promise<string>} The primary key field name of the collection.
   *
   * @throws {Error} if `collection_name` property is not present in `data`.
   *
   * @example
   * ```
   *  const milvusClient = new milvusClient(MILUVS_ADDRESS);
   *  const pkFieldName = await milvusClient.getPkFieldName({
   *    collection_name: 'my_collection',
   *  });
   * ```
   */
  async getPkFieldName(
    data: DescribeCollectionReq,
    desc?: DescribeCollectionResponse
  ): Promise<string> {
    // get collection info
    const collectionInfo = desc ? desc : await this.describeCollection(data);

    // pk field
    let pkField = '';
    // extract key information
    for (let i = 0; i < collectionInfo.schema.fields.length; i++) {
      const f = collectionInfo.schema.fields[i];

      // get pk field info
      if (f.is_primary_key) {
        pkField = f.name;
        break;
      }
    }

    return pkField;
  }

  /**
   * Get the primary key field type.
   *
   * @param {DescribeCollectionReq} data - The request parameters.
   * @param {string} data.collection_name - The name of the collection.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC. If it is set to undefined, the client keeps waiting until the server responds or error occurs. Default is undefined.
   *
   * @returns {Promise<keyof typeof DataType>} The primary key field type.
   *
   * @throws {Error} if `collection_name` property is not present in `data`.
   *
   * @example
   * ```
   *  const milvusClient = new milvusClient(MILUVS_ADDRESS);
   *  const pkFieldType = await milvusClient.getPkFieldType({
   *    collection_name: 'my_collection',
   *  });
   * ```
   */
  async getPkFieldType(
    data: DescribeCollectionReq,
    desc?: DescribeCollectionResponse
  ): Promise<keyof typeof DataType> {
    // get collection info
    const collectionInfo = desc ? desc : await this.describeCollection(data);

    // pk field type
    let pkFieldType: keyof typeof DataType = 'Int64';
    // extract key information
    for (let i = 0; i < collectionInfo.schema.fields.length; i++) {
      const f = collectionInfo.schema.fields[i];

      // get pk field type info
      if (f.is_primary_key) {
        pkFieldType = f.data_type;
        break;
      }
    }

    return pkFieldType;
  }

  /**
   * Get the primary field
   */
  async getPkField(data: DescribeCollectionReq): Promise<FieldSchema> {
    // get collection info
    const collectionInfo = await this.describeCollection(data);

    // pk field
    let pkField: FieldSchema = collectionInfo.schema.fields[0];
    // extract key information
    for (let i = 0; i < collectionInfo.schema.fields.length; i++) {
      const f = collectionInfo.schema.fields[i];

      // get pk field info
      if (f.is_primary_key) {
        pkField = f;
        break;
      }
    }

    return pkField;
  }

  /**
   * Alter collection schema by adding a function-backed output field.
   *
   * For vector function outputs, provide bound-index metadata with an explicit
   * index_type. Milvus creates the bound index atomically with the schema change.
   *
   * @param {AlterCollectionSchemaReq} data - The request parameters.
   * @param {string} data.collection_name - The collection name.
   * @param {FieldType} data.field - The function output field schema.
   * @param {FunctionObject} data.function - The function schema.
   * @param {string} [data.db_name] - The database name.
   * @param {number} [data.timeout] - Optional RPC timeout in milliseconds.
   *
   * @returns {Promise<AlterCollectionSchemaResponse>} The response from Milvus.
   */
  async alterCollectionSchema(
    data: AlterCollectionSchemaReq
  ): Promise<AlterCollectionSchemaResponse> {
    checkCollectionName(data);

    if (!data.field) {
      throw new Error(ERROR_REASONS.FUNCTION_FIELD_SCHEMA_IS_REQUIRED);
    }

    if (!data.function) {
      throw new Error(ERROR_REASONS.FUNCTION_SCHEMA_IS_REQUIRED);
    }

    return await this.callAlterCollectionSchema(data, {
      add_request: {
        field_infos: [
          {
            field_schema: withFieldDefaults(
              toGrpcField(formatFieldSchema(data.field, schemaTypes))
            ),
            index_name: data.index_name || '',
            extra_params: parseToKeyValue(data.extra_params, true),
          },
        ],
        func_schema: [formatFunctionSchema(data.function)],
      },
    });
  }

  /**
   * Add a function-backed vector field and its bound index to an existing collection.
   *
   * BM25 requires a SparseFloatVector output field. MinHash requires a
   * BinaryVector output field. The bound index must provide an explicit
   * index_type and cannot use AUTOINDEX. Milvus backfills existing sealed
   * segments asynchronously through schema-bump compaction; this RPC returns
   * after the schema change is accepted, not after backfill finishes.
   *
   * @param {AddFunctionFieldReq} data - The request parameters.
   * @returns {Promise<ResStatus>} The AlterCollectionSchema alter status.
   */
  async addFunctionField(data: AddFunctionFieldReq): Promise<ResStatus> {
    if (!data.field) {
      throw new Error(ERROR_REASONS.FUNCTION_FIELD_SCHEMA_IS_REQUIRED);
    }

    if (!data.function) {
      throw new Error(ERROR_REASONS.FUNCTION_SCHEMA_IS_REQUIRED);
    }

    const functionType =
      typeof data.function.type === 'number'
        ? data.function.type
        : (FunctionType[data.function.type as keyof typeof FunctionType] ??
          FunctionType[
            String(
              data.function.type
            ).toUpperCase() as keyof typeof FunctionType
          ]);
    if (
      functionType !== FunctionType.BM25 &&
      functionType !== FunctionType.MINHASH
    ) {
      throw new Error(ERROR_REASONS.ADD_FUNCTION_FIELD_TYPE_NOT_SUPPORTED);
    }

    const fieldType = convertToDataType(data.field.data_type);
    if (
      (functionType === FunctionType.BM25 &&
        fieldType !== DataType.SparseFloatVector) ||
      (functionType === FunctionType.MINHASH &&
        fieldType !== DataType.BinaryVector)
    ) {
      throw new Error(
        ERROR_REASONS.ADD_FUNCTION_FIELD_OUTPUT_TYPE_NOT_SUPPORTED
      );
    }

    const extraParams = { ...(data.extra_params || {}) };
    for (const key of Object.keys(extraParams)) {
      if (typeof extraParams[key] === 'undefined') {
        delete extraParams[key];
      }
    }

    const nestedParams = extraParams.params;
    let nestedIndexParams: Record<string, any> | undefined;
    if (
      nestedParams &&
      typeof nestedParams === 'object' &&
      !Array.isArray(nestedParams)
    ) {
      nestedIndexParams = nestedParams;
    } else if (typeof nestedParams === 'string') {
      try {
        const parsed = JSON.parse(nestedParams);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          nestedIndexParams = parsed;
        }
      } catch {
        // Leave malformed params for Milvus to validate.
      }
    }

    if (
      nestedIndexParams &&
      Object.keys(nestedIndexParams).some(key =>
        Object.prototype.hasOwnProperty.call(extraParams, key)
      )
    ) {
      throw new Error(ERROR_REASONS.ADD_FUNCTION_FIELD_DUPLICATED_INDEX_PARAM);
    }

    const indexType = extraParams.index_type || nestedIndexParams?.index_type;
    if (typeof indexType !== 'string' || indexType.length === 0) {
      throw new Error(ERROR_REASONS.ADD_FUNCTION_FIELD_INDEX_TYPE_IS_REQUIRED);
    }
    if (indexType === IndexType.AUTOINDEX) {
      throw new Error(ERROR_REASONS.ADD_FUNCTION_FIELD_AUTOINDEX_NOT_SUPPORTED);
    }

    const result = await this.alterCollectionSchema({
      ...data,
      extra_params: extraParams,
    });
    return result.alter_status;
  }

  /**
   * Drop a field from an existing collection by name or ID.
   *
   * @param {DropCollectionFieldReq} data - The request parameters.
   * @returns {Promise<ResStatus>} The AlterCollectionSchema alter status.
   */
  async dropCollectionField(data: DropCollectionFieldReq): Promise<ResStatus> {
    checkCollectionName(data);

    const validFieldName =
      typeof data.field_name === 'string' && data.field_name.length > 0;
    const validFieldID =
      (typeof data.field_id === 'number' &&
        Number.isSafeInteger(data.field_id) &&
        data.field_id > 0) ||
      (typeof data.field_id === 'string' &&
        /^[1-9]\d*$/.test(data.field_id) &&
        BigInt(data.field_id) <= BigInt('9223372036854775807'));

    if (validFieldName === validFieldID) {
      throw new Error(
        ERROR_REASONS.DROP_COLLECTION_FIELD_IDENTIFIER_IS_REQUIRED
      );
    }

    const result = await this.callAlterCollectionSchema(data, {
      drop_request: validFieldName
        ? { field_name: data.field_name }
        : { field_id: data.field_id },
    });
    return result.alter_status;
  }

  /**
   * Drop a function and its output fields and indexes from a collection.
   *
   * @param {DropFunctionFieldReq} data - The request parameters.
   * @returns {Promise<ResStatus>} The AlterCollectionSchema alter status.
   */
  async dropFunctionField(data: DropFunctionFieldReq): Promise<ResStatus> {
    checkCollectionName(data);

    if (!data.function_name) {
      throw new Error(ERROR_REASONS.FUNCTION_NAME_IS_REQUIRED);
    }

    const result = await this.callAlterCollectionSchema(data, {
      drop_request: {
        function_name: data.function_name,
        drop_function_output_fields: true,
      },
    });
    return result.alter_status;
  }

  /**
   * Add a function to a collection.
   *
   * @deprecated Use addFunctionField instead.
   *
   * @param {AddCollectionFunctionReq} data - The request parameters.
   * @param {string} data.collection_name - The name of the collection.
   * @param {FunctionObject} data.function - The function schema to be added.
   * @param {string} [data.db_name] - The name of the database where the collection is located.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC. If it is set to undefined, the client keeps waiting until the server responds or error occurs. Default is undefined.
   *
   * @returns {Promise<ResStatus>} The response status of the operation.
   * @returns {string} status.error_code - The error code of the operation.
   * @returns {string} status.reason - The reason for the error, if any.
   *
   * @example
   * ```
   * const milvusClient = new MilvusClient(MILVUS_ADDRESS);
   * const resStatus = await milvusClient.addCollectionFunction({
   *   collection_name: 'my_collection',
   *   function: {
   *     name: 'my_function',
   *     description: 'A custom function',
   *     type: FunctionType.Rerank,
   *     input_field_names: ['field1', 'field2'],
   *     output_field_names: ['output_field'],
   *     params: { key: 'value' }
   *   }
   * });
   * ```
   */
  async addCollectionFunction(
    data: AddCollectionFunctionReq
  ): Promise<ResStatus> {
    checkCollectionName(data);

    if (!data.function) {
      throw new Error(ERROR_REASONS.FUNCTION_SCHEMA_IS_REQUIRED);
    }

    const functionSchema = formatFunctionSchema(data.function);

    const req: any = {
      collection_name: data.collection_name,
      functionSchema: functionSchema,
    };

    if (data.db_name) {
      req.db_name = data.db_name;
    }

    return await promisify(
      this.channelPool,
      'AddCollectionFunction',
      req,
      data.timeout || this.timeout
    );
  }

  /**
   * Alter a function in a collection.
   *
   * @param {AlterCollectionFunctionReq} data - The request parameters.
   * @param {string} data.collection_name - The name of the collection.
   * @param {string} data.function_name - The name of the function to alter.
   * @param {FunctionObject} data.function - The updated function schema.
   * @param {string} [data.db_name] - The name of the database where the collection is located.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC. If it is set to undefined, the client keeps waiting until the server responds or error occurs. Default is undefined.
   *
   * @returns {Promise<ResStatus>} The response status of the operation.
   * @returns {string} status.error_code - The error code of the operation.
   * @returns {string} status.reason - The reason for the error, if any.
   *
   * @example
   * ```
   * const milvusClient = new MilvusClient(MILVUS_ADDRESS);
   * const resStatus = await milvusClient.alterCollectionFunction({
   *   collection_name: 'my_collection',
   *   function_name: 'my_function',
   *   function: {
   *     name: 'my_function',
   *     description: 'Updated function description',
   *     type: FunctionType.Rerank,
   *     input_field_names: ['field1', 'field2'],
   *     output_field_names: ['output_field'],
   *     params: { key: 'updated_value' }
   *   }
   * });
   * ```
   */
  async alterCollectionFunction(
    data: AlterCollectionFunctionReq
  ): Promise<ResStatus> {
    checkCollectionName(data);

    if (!data.function_name) {
      throw new Error(ERROR_REASONS.FUNCTION_NAME_IS_REQUIRED);
    }

    if (!data.function) {
      throw new Error(ERROR_REASONS.FUNCTION_SCHEMA_IS_REQUIRED);
    }

    const functionSchema = formatFunctionSchema(data.function);

    const req: any = {
      collection_name: data.collection_name,
      function_name: data.function_name,
      functionSchema: functionSchema,
    };

    if (data.db_name) {
      req.db_name = data.db_name;
    }

    return await promisify(
      this.channelPool,
      'AlterCollectionFunction',
      req,
      data.timeout || this.timeout
    );
  }

  /**
   * Drop a function from a collection.
   *
   * @deprecated Use dropFunctionField instead.
   *
   * @param {DropCollectionFunctionReq} data - The request parameters.
   * @param {string} data.collection_name - The name of the collection.
   * @param {string} data.function_name - The name of the function to drop.
   * @param {string} [data.db_name] - The name of the database where the collection is located.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC. If it is set to undefined, the client keeps waiting until the server responds or error occurs. Default is undefined.
   *
   * @returns {Promise<ResStatus>} The response status of the operation.
   * @returns {string} status.error_code - The error code of the operation.
   * @returns {string} status.reason - The reason for the error, if any.
   *
   * @example
   * ```
   * const milvusClient = new MilvusClient(MILVUS_ADDRESS);
   * const resStatus = await milvusClient.dropCollectionFunction({
   *   collection_name: 'my_collection',
   *   function_name: 'my_function'
   * });
   * ```
   */
  async dropCollectionFunction(
    data: DropCollectionFunctionReq
  ): Promise<ResStatus> {
    checkCollectionName(data);

    if (!data.function_name) {
      throw new Error(ERROR_REASONS.FUNCTION_NAME_IS_REQUIRED);
    }

    const req: any = {
      collection_name: data.collection_name,
      function_name: data.function_name,
    };

    if (data.db_name) {
      req.db_name = data.db_name;
    }

    return await promisify(
      this.channelPool,
      'DropCollectionFunction',
      req,
      data.timeout || this.timeout
    );
  }

  /**
   * Trigger a data refresh for an external collection.
   *
   * @param {RefreshExternalCollectionReq} data - The request parameters.
   * @param {string} data.collection_name - The external collection to refresh.
   * @param {string} [data.external_source] - Optional new external source path.
   * @param {string} [data.external_spec] - Optional new external spec configuration.
   * @param {string} [data.db_name] - The database name.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC.
   *
   * @returns {Promise<RefreshExternalCollectionResponse>} The refresh job response.
   */
  async refreshExternalCollection(
    data: RefreshExternalCollectionReq
  ): Promise<RefreshExternalCollectionResponse> {
    checkCollectionName(data);

    return await promisify(
      this.channelPool,
      'RefreshExternalCollection',
      data,
      data.timeout || this.timeout
    );
  }

  /**
   * Get the progress of an external collection refresh job.
   *
   * @param {GetRefreshExternalCollectionProgressReq} data - The request parameters.
   * @param {number|string} data.job_id - The job ID returned by refreshExternalCollection().
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC.
   *
   * @returns {Promise<GetRefreshExternalCollectionProgressResponse>} The refresh job progress response.
   */
  async getRefreshExternalCollectionProgress(
    data: GetRefreshExternalCollectionProgressReq
  ): Promise<GetRefreshExternalCollectionProgressResponse> {
    if (!data || typeof data.job_id === 'undefined') {
      throw new Error('The `job_id` property is missing.');
    }

    return await promisify(
      this.channelPool,
      'GetRefreshExternalCollectionProgress',
      data,
      data.timeout || this.timeout
    );
  }

  /**
   * List external collection refresh jobs.
   *
   * @param {ListRefreshExternalCollectionJobsReq} data - The request parameters.
   * @param {string} [data.collection_name] - Optional collection name filter.
   * @param {string} [data.db_name] - Optional database name filter.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC.
   *
   * @returns {Promise<ListRefreshExternalCollectionJobsResponse>} The refresh jobs response.
   */
  async listRefreshExternalCollectionJobs(
    data: ListRefreshExternalCollectionJobsReq = {}
  ): Promise<ListRefreshExternalCollectionJobsResponse> {
    return await promisify(
      this.channelPool,
      'ListRefreshExternalCollectionJobs',
      data,
      data.timeout || this.timeout
    );
  }

  /**
   * Create a snapshot for a collection.
   *
   * @param {CreateSnapshotReq} data - The request parameters.
   * @param {string} data.snapshot_name - The snapshot name.
   * @param {string} data.collection_name - The collection to snapshot.
   * @param {string} [data.db_name] - The database name.
   * @param {string} [data.description] - Optional snapshot description.
   * @param {number|string} [data.compaction_protection_seconds] - Duration to protect referenced segments from compaction.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC.
   *
   * @returns {Promise<ResStatus>} The response status of the operation.
   */
  async createSnapshot(data: CreateSnapshotReq): Promise<ResStatus> {
    checkCollectionName(data);
    if (!data.snapshot_name) {
      throw new Error('The `snapshot_name` property is missing.');
    }

    const { snapshot_name, timeout, ...rest } = data;
    const req = {
      ...rest,
      name: snapshot_name,
    };

    return await promisify(
      this.channelPool,
      'CreateSnapshot',
      req,
      timeout || this.timeout
    );
  }

  /**
   * Drop a snapshot.
   *
   * @param {DropSnapshotReq} data - The request parameters.
   * @param {string} data.snapshot_name - The snapshot name.
   * @param {string} data.collection_name - The collection the snapshot belongs to.
   * @param {string} [data.db_name] - The database name.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC.
   *
   * @returns {Promise<ResStatus>} The response status of the operation.
   */
  async dropSnapshot(data: DropSnapshotReq): Promise<ResStatus> {
    checkCollectionName(data);
    if (!data.snapshot_name) {
      throw new Error('The `snapshot_name` property is missing.');
    }

    const { snapshot_name, timeout, ...rest } = data;
    const req = {
      ...rest,
      name: snapshot_name,
    };

    return await promisify(
      this.channelPool,
      'DropSnapshot',
      req,
      timeout || this.timeout
    );
  }

  /**
   * List snapshots for a collection.
   *
   * @param {ListSnapshotsReq} data - The request parameters.
   * @param {string} data.collection_name - The collection name.
   * @param {string} [data.db_name] - The database name.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC.
   *
   * @returns {Promise<ListSnapshotsResponse>} The list snapshots response.
   */
  async listSnapshots(data: ListSnapshotsReq): Promise<ListSnapshotsResponse> {
    checkCollectionName(data);

    return await promisify(
      this.channelPool,
      'ListSnapshots',
      data,
      data.timeout || this.timeout
    );
  }

  /**
   * Describe a snapshot.
   *
   * @param {DescribeSnapshotReq} data - The request parameters.
   * @param {string} data.snapshot_name - The snapshot name.
   * @param {string} data.collection_name - The collection the snapshot belongs to.
   * @param {string} [data.db_name] - The database name.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC.
   *
   * @returns {Promise<DescribeSnapshotResponse>} The snapshot description response.
   */
  async describeSnapshot(
    data: DescribeSnapshotReq
  ): Promise<DescribeSnapshotResponse> {
    checkCollectionName(data);
    if (!data.snapshot_name) {
      throw new Error('The `snapshot_name` property is missing.');
    }

    const { snapshot_name, timeout, ...rest } = data;
    const req = {
      ...rest,
      name: snapshot_name,
    };

    return await promisify(
      this.channelPool,
      'DescribeSnapshot',
      req,
      timeout || this.timeout
    );
  }

  /**
   * Restore a snapshot into a target collection.
   *
   * @param {RestoreSnapshotReq} data - The request parameters.
   * @param {string} data.snapshot_name - The snapshot name.
   * @param {string} data.source_collection_name - The source collection name.
   * @param {string} data.target_collection_name - The target collection name.
   * @param {string} [data.source_db_name] - The source database name.
   * @param {string} [data.target_db_name] - The target database name.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC.
   *
   * @returns {Promise<RestoreSnapshotResponse>} The restore job response.
   */
  async restoreSnapshot(
    data: RestoreSnapshotReq
  ): Promise<RestoreSnapshotResponse> {
    if (!data || !data.snapshot_name) {
      throw new Error('The `snapshot_name` property is missing.');
    }
    if (!data.source_collection_name) {
      throw new Error('The `source_collection_name` property is missing.');
    }
    if (!data.target_collection_name) {
      throw new Error('The `target_collection_name` property is missing.');
    }

    const {
      snapshot_name,
      source_collection_name,
      source_db_name,
      timeout,
      ...rest
    } = data;
    const req = {
      ...rest,
      name: snapshot_name,
      db_name: source_db_name,
      collection_name: source_collection_name,
    };

    return await promisify(
      this.channelPool,
      'RestoreSnapshot',
      req,
      timeout || this.timeout
    );
  }

  /**
   * Export a snapshot as a self-contained bundle and return its job ID.
   * Requires Milvus 3.0.6 or later.
   */
  async exportSnapshot(
    data: ExportSnapshotReq
  ): Promise<ExportSnapshotResponse> {
    checkCollectionName(data);
    const { snapshot_name, target_s3_path, timeout, ...rest } = data;
    if (!snapshot_name) {
      throw new Error('The `snapshot_name` property is missing.');
    }
    if (!target_s3_path) {
      throw new Error('The `target_s3_path` property is missing.');
    }

    return await promisify(
      this.channelPool,
      'ExportSnapshot',
      { ...rest, name: snapshot_name, target_s3_path },
      timeout || this.timeout
    );
  }

  /**
   * Get progress and the completed bundle's metadata URI. Requires Milvus 3.0.6 or later.
   */
  async getExportSnapshotState(
    data: GetExportSnapshotStateReq
  ): Promise<GetExportSnapshotStateResponse> {
    if (data?.job_id === undefined) {
      throw new Error('The `job_id` property is missing.');
    }

    return await promisify(
      this.channelPool,
      'GetExportSnapshotState',
      data,
      data.timeout || this.timeout
    );
  }

  /**
   * Restore an exported snapshot into a new collection and return its restore job ID.
   * Requires Milvus 3.0.6 or later.
   */
  async restoreExternalSnapshot(
    data: RestoreExternalSnapshotReq
  ): Promise<RestoreSnapshotResponse> {
    if (!data?.target_collection_name) {
      throw new Error('The `target_collection_name` property is missing.');
    }
    if (!data.snapshot_metadata_uri) {
      throw new Error('The `snapshot_metadata_uri` property is missing.');
    }

    return await promisify(
      this.channelPool,
      'RestoreExternalSnapshot',
      data,
      data.timeout || this.timeout
    );
  }

  /**
   * Get the state of a restore snapshot job.
   *
   * @param {GetRestoreSnapshotStateReq} data - The request parameters.
   * @param {number|string} data.job_id - The restore job ID.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC.
   *
   * @returns {Promise<GetRestoreSnapshotStateResponse>} The restore job state response.
   */
  async getRestoreSnapshotState(
    data: GetRestoreSnapshotStateReq
  ): Promise<GetRestoreSnapshotStateResponse> {
    if (!data || typeof data.job_id === 'undefined') {
      throw new Error('The `job_id` property is missing.');
    }

    return await promisify(
      this.channelPool,
      'GetRestoreSnapshotState',
      data,
      data.timeout || this.timeout
    );
  }

  /**
   * List restore snapshot jobs.
   *
   * @param {ListRestoreSnapshotJobsReq} data - The request parameters.
   * @param {string} [data.collection_name] - Optional target collection name filter.
   * @param {string} [data.db_name] - Optional database name filter.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC.
   *
   * @returns {Promise<ListRestoreSnapshotJobsResponse>} The restore jobs response.
   */
  async listRestoreSnapshotJobs(
    data: ListRestoreSnapshotJobsReq = {}
  ): Promise<ListRestoreSnapshotJobsResponse> {
    return await promisify(
      this.channelPool,
      'ListRestoreSnapshotJobs',
      data,
      data.timeout || this.timeout
    );
  }

  /**
   * Pin snapshot data to prevent garbage collection while it is being copied out.
   *
   * @param {PinSnapshotDataReq} data - The request parameters.
   * @param {string} data.snapshot_name - The snapshot name.
   * @param {string} data.collection_name - The collection the snapshot belongs to.
   * @param {string} [data.db_name] - The database name.
   * @param {number|string} [data.ttl_seconds] - Optional pin TTL in seconds.
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC.
   *
   * @returns {Promise<PinSnapshotDataResponse>} The pin response.
   */
  async pinSnapshotData(
    data: PinSnapshotDataReq
  ): Promise<PinSnapshotDataResponse> {
    checkCollectionName(data);
    if (!data.snapshot_name) {
      throw new Error('The `snapshot_name` property is missing.');
    }

    const { snapshot_name, timeout, ...rest } = data;
    const req = {
      ...rest,
      name: snapshot_name,
    };

    return await promisify(
      this.channelPool,
      'PinSnapshotData',
      req,
      timeout || this.timeout
    );
  }

  /**
   * Release a snapshot data pin.
   *
   * @param {UnpinSnapshotDataReq} data - The request parameters.
   * @param {number|string} data.pin_id - The pin ID returned by pinSnapshotData().
   * @param {number} [data.timeout] - An optional duration of time in milliseconds to allow for the RPC.
   *
   * @returns {Promise<ResStatus>} The response status of the operation.
   */
  async unpinSnapshotData(data: UnpinSnapshotDataReq): Promise<ResStatus> {
    if (!data || typeof data.pin_id === 'undefined') {
      throw new Error('The `pin_id` property is missing.');
    }

    return await promisify(
      this.channelPool,
      'UnpinSnapshotData',
      data,
      data.timeout || this.timeout
    );
  }
}
