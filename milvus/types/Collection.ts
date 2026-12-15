import {
  ResStatus,
  KeyValuePair,
  GrpcTimeOut,
  TimeStamp,
  TimeStampArray,
  resStatusResponse,
  collectionNameReq,
  LoadPriorityOptions,
} from './Common';
import {
  CompactionState,
  CompactionTaskState,
  CompactionType,
  DataType,
  LoadState,
  DataTypeMap,
  ShowCollectionsType,
  FunctionType,
} from '../';

export interface CollectionData {
  name: string;
  id: string;
  timestamp: string;
  loadedPercentage: string;
}

export interface ShardReplica {
  leaderID: string;
  leader_addr: string;
  dm_channel_name: string;
  node_ids: string[];
}

export interface ReplicaInfo {
  replicaID: string;
  collectionID: string;
  partition_ids: string[];
  shard_replicas: ShardReplica[];
  node_ids: string[];
  resource_group_name: string;
  num_outbound_node: Record<string, number>;
}

export type TypeParam = string | number | boolean | Record<string, any>;
export type TypeParamKey =
  | 'dim'
  | 'max_length'
  | 'max_capacity'
  | 'analyzer_params'
  | 'enable_analyzer'
  | 'enable_match'
  | 'multi_analyzer_params'
  | 'mmap.enabled';

// recursive type description (schema.proto TypeSchema), returned from milvus
// for Array sub-fields of a StructArray field
export type TypeSchema = {
  kind?: 'leaf_type' | 'array_element';
  leaf_type?: keyof typeof DataType;
  array_element?: TypeSchema;
  type_params: KeyValuePair<TypeParamKey, TypeParam>[];
  nullable: boolean;
};

// returned from milvus
export type FieldSchema = {
  type_params: KeyValuePair<TypeParamKey, TypeParam>[];
  index_params: KeyValuePair[];
  fieldID: string | number;
  name: string;
  is_primary_key: boolean;
  description: string;
  data_type: keyof typeof DataType;
  autoID: boolean;
  state: string;
  element_type?: keyof typeof DataType;
  default_value?: number | string | null;
  dataType: DataType;
  is_partition_key?: boolean;
  is_dynamic?: boolean;
  is_clustering_key?: boolean;
  nullable?: boolean;
  is_function_output: boolean;
  external_field?: string;
  fields?: FieldSchema[];
  type_schema?: TypeSchema | null;
  element_nullable?: boolean;
} & Partial<Record<TypeParamKey, TypeParam>>;

// create collection
export type FieldType = {
  name: string;
  description?: string;
  data_type: DataType | keyof typeof DataTypeMap;
  element_type?: DataType | keyof typeof DataTypeMap;
  is_primary_key?: boolean;
  is_partition_key?: boolean;
  is_function_output?: boolean;
  is_clustering_key?: boolean;
  type_params?: Partial<Record<TypeParamKey, TypeParam>>;
  autoID?: boolean;
  default_value?: number | string | boolean;
  nullable?: boolean;
  // Array sub-fields of a StructArray field only: allow null array elements
  element_nullable?: boolean;
  /** Source column for an external field. StructArray parents require Milvus 3.0.7+. */
  external_field?: string;
  fields?: FieldType[];
} & Partial<Record<TypeParamKey, TypeParam>>;

export interface ShowCollectionsReq extends GrpcTimeOut {
  type?: ShowCollectionsType;
  collection_names?: string[];
  db_name?: string;
}

export type Properties = Record<string, string | number | boolean>;

export type FunctionTypeName =
  | 'Unknown'
  | 'BM25'
  | 'TextEmbedding'
  | 'Rerank'
  | 'MinHash'
  | 'MolFingerprint';

export type FunctionObject = {
  name: string;
  description?: string;
  type: FunctionType | FunctionTypeName;
  input_field_names: string[];
  output_field_names?: string[];
  params: Record<string, any>;
};

export interface BaseCreateCollectionReq extends GrpcTimeOut {
  collection_name: string; // required, collection name
  shards_num?: number; // optional, shards number, default is 1
  description?: string; // optional, description of the collection
  consistency_level?: string; // optional,consistency level, default is 'Bounded'
  num_partitions?: number; // optional, partitions number, default is 1
  partition_key_field?: string; // optional, partition key field
  clustering_key_field?: string; // optional, clustering key field
  enable_dynamic_field?: boolean; // optional, enable dynamic field, default is false
  enableDynamicField?: boolean; // optional, alias of enable_dynamic_field
  properties?: Properties; // optional, collection properties
  db_name?: string; // optional, db name
  functions?: FunctionObject[]; // optionals, doc-in/doc-out functions
  external_source?: string; // optional, external collection source path
  external_spec?: string; // optional, external collection spec configuration
  file_resource_ids?: Array<number | string>; // optional, external file resource ids
}

export interface CreateCollectionWithFieldsReq extends BaseCreateCollectionReq {
  fields: FieldType[]; // required, fields of the collection
}

export interface CreateCollectionWithSchemaReq extends BaseCreateCollectionReq {
  schema: FieldType[]; // required, fields of the collection
}

// create collection with schema requests
export type CreateCollectionReq =
  CreateCollectionWithFieldsReq | CreateCollectionWithSchemaReq;

// add collection field req
export interface AddCollectionFieldReq extends collectionNameReq {
  collection_name: string; // required, collection name
  db_name?: string; // optional, db name
  field: FieldType; // required, field of the collection
}

export interface AddCollectionFieldsReq extends collectionNameReq {
  collection_name: string; // required, collection name
  db_name?: string; // optional, db name
  fields: FieldType[]; // required, fields of the collection
}

export interface HasCollectionReq extends collectionNameReq {}

export interface DescribeCollectionReq extends collectionNameReq {
  cache?: boolean;
}

export interface BatchDescribeCollectionReq extends GrpcTimeOut {
  collection_names: string[]; // required, collection names to describe
  db_name?: string; // optional, db name
  collectionIDs?: number[]; // optional, collection IDs to describe
}

export interface GetCollectionStatisticsReq extends collectionNameReq {}

export interface LoadCollectionReq
  extends collectionNameReq, LoadPriorityOptions {
  replica_number?: number; // optional, replica number, default is 1
  resource_groups?: string[]; // optional, resource groups
  refresh?: boolean; // optional, refresh, default is false
  load_fields?: string[]; // optional, load fields
  skip_load_dynamic_field?: boolean; // optional, skip load dynamic field, default is false
}
export interface RefreshLoadReq extends collectionNameReq {}
export interface ReleaseLoadCollectionReq extends collectionNameReq {}

export interface DropCollectionReq extends collectionNameReq {}

// alias type
export interface CreateAliasReq extends collectionNameReq {
  alias: string; // required, alias name
}
export interface DescribeAliasReq extends CreateAliasReq {
  alias: string; // required, alias name
}
export interface DropAliasReq extends GrpcTimeOut {
  alias: string; // required, alias name
}
export interface AlterAliasReq extends CreateAliasReq {}
export interface ListAliasesReq extends collectionNameReq {}

export interface CompactReq extends collectionNameReq {
  timetravel?: number | string;
  majorCompaction?: boolean;
  partition_id?: number | string;
  channel?: string;
  segment_ids?: (number | string)[];
  l0Compaction?: boolean;
  target_size?: number | string;
}

export interface GetCompactionStateReq extends GrpcTimeOut {
  compactionID: number | string;
}

export interface GetCompactionPlansReq extends GrpcTimeOut {
  compactionID: number | string;
}

export interface ListCompactionTasksReq extends collectionNameReq {}

export interface GetReplicaReq extends GrpcTimeOut {
  collectionID: number | string;
  with_shard_nodes?: boolean;
  collection_name?: string;
  db_name?: string;
}

export interface RenameCollectionReq extends collectionNameReq {
  new_collection_name: string;
  new_db_name?: string;
}

export interface BoolResponse extends resStatusResponse {
  value: Boolean;
}
export interface CompactionResponse extends resStatusResponse {
  compactionID: string;
  compactionPlanCount: number;
}

// type returned from milvus describe
export interface CollectionSchema {
  name: string;
  description: string;
  enable_dynamic_field: boolean;
  autoID: boolean;
  fields: FieldSchema[];
  functions: FunctionObject[];
  struct_array_fields: FieldSchema[];
  external_source?: string;
  external_spec?: string;
  file_resource_ids?: string[];
}

export interface DescribeCollectionResponse extends TimeStamp {
  status: ResStatus;
  schema: CollectionSchema;
  collectionID: string;
  collection_name: string;
  consistency_level: string;
  aliases: string[];
  virtual_channel_names: string[]; // not useful for now
  physical_channel_names: string[]; // not useful for now
  start_positions: string[];
  properties: KeyValuePair[];
  created_timestamp: string;
  created_utc_timestamp: string;
  shards_num: number;
  num_partitions?: string; // int64
  db_name: string;
  functions: FunctionObject[];
  update_timestamp_str: string;
  update_timestamp: number;
  // formatted fiels
  anns_fields: Record<string, FieldSchema>;
  scalar_fields: Record<string, FieldSchema>;
  function_fields: Record<string, FieldSchema>;
}

export interface BatchDescribeCollectionResponse extends resStatusResponse {
  responses: DescribeCollectionResponse[];
}

export interface CompactionMergeInfo {
  sources: string[];
  /** Legacy first output segment. Use `targets` for all output segments. */
  target: string;
  /** Server-side compaction task ID. */
  plan_id?: string;
  trigger_id?: string;
  collection_id?: string;
  partition_id?: string;
  channel?: string;
  type?: CompactionType;
  state?: CompactionTaskState;
  failure_reason?: string;
  targets?: string[];
}

export interface GetCompactionPlansResponse extends resStatusResponse {
  state: CompactionState;
  mergeInfos: CompactionMergeInfo[];
}

export interface ListCompactionTasksResponse extends resStatusResponse {
  /** Aggregate compaction state for the returned tasks. */
  state: keyof typeof CompactionState;
  mergeInfos: CompactionMergeInfo[];
}

export interface GetCompactionStateResponse extends resStatusResponse {
  state: CompactionState;
  executingPlanNo: string;
  timeoutPlanNo: string;
  completedPlanNo: string;
  failedPlanNo: string;
}

export interface ShowCollectionsResponse extends TimeStampArray {
  status: ResStatus;
  data: CollectionData[];
}

export interface StatisticsResponse extends resStatusResponse {
  stats: KeyValuePair[];
  data: { [x: string]: any };
}

export interface ReplicasResponse extends resStatusResponse {
  replicas: ReplicaInfo[];
}

export interface GetLoadingProgressReq extends collectionNameReq {
  partition_names?: string[];
}
export interface GetLoadingProgressResponse extends resStatusResponse {
  progress: string;
}

export interface GetLoadStateReq extends GetLoadingProgressReq {}
export interface GetLoadStateResponse extends resStatusResponse {
  state: LoadState;
}

export interface AlterCollectionReq extends collectionNameReq {
  properties: Properties; // required, properties
  delete_keys?: string[]; // optional, deleted properties, strings array
}

export interface AlterCollectionFieldPropertiesReq extends collectionNameReq {
  field_name: string; // required, field name
  properties: Properties; // required, properties
}

export interface DropCollectionPropertiesReq extends collectionNameReq {
  properties: string[]; // required, deleted properties, strings array
}

export interface AddCollectionFunctionReq extends collectionNameReq {
  collection_name: string; // required, collection name
  db_name?: string; // optional, db name
  function: FunctionObject; // required, function schema
}

export interface AlterCollectionFunctionReq extends collectionNameReq {
  collection_name: string; // required, collection name
  db_name?: string; // optional, db name
  function_name: string; // required, function name
  function: FunctionObject; // required, function schema
}

export interface DropCollectionFunctionReq extends collectionNameReq {
  collection_name: string; // required, collection name
  db_name?: string; // optional, db name
  function_name: string; // required, function name
}

export interface AlterCollectionSchemaReq extends collectionNameReq {
  collection_name: string; // required, collection name
  db_name?: string; // optional, db name
  field: FieldType; // required, function output field schema to add
  function: FunctionObject; // required, function schema to add
  index_name?: string; // optional, index name for the new field
  extra_params?: Record<string, any>; // optional, field info extra params
}

export interface AlterCollectionSchemaResponse {
  alter_status: ResStatus;
  /** @deprecated Removed from the AlterCollectionSchema wire response. */
  index_status?: ResStatus;
}

export type FunctionFieldIndexParams = Record<string, any> &
  (
    | { index_type: string }
    | {
        index_type?: never;
        params: (Record<string, any> & { index_type: string }) | string;
      }
  );

export interface AddFunctionFieldReq extends AlterCollectionSchemaReq {
  extra_params: FunctionFieldIndexParams;
}

export type DropCollectionFieldReq = collectionNameReq &
  (
    | {
        field_name: string;
        field_id?: never;
      }
    | {
        field_name?: never;
        field_id: number | string;
      }
  );

export interface DropFunctionFieldReq extends collectionNameReq {
  function_name: string;
}

export enum RefreshExternalCollectionState {
  RefreshPending = 'RefreshPending',
  RefreshInProgress = 'RefreshInProgress',
  RefreshCompleted = 'RefreshCompleted',
  RefreshFailed = 'RefreshFailed',
}

export interface RefreshExternalCollectionReq extends collectionNameReq {
  external_source?: string; // optional, new external source path
  external_spec?: string; // optional, new external spec configuration
}

export interface RefreshExternalCollectionResponse extends resStatusResponse {
  job_id: string;
}

export interface GetRefreshExternalCollectionProgressReq extends GrpcTimeOut {
  job_id: number | string;
}

export interface RefreshExternalCollectionJobInfo {
  job_id: string;
  collection_name: string;
  state:
    | RefreshExternalCollectionState
    | keyof typeof RefreshExternalCollectionState;
  progress: string;
  reason: string;
  external_source: string;
  start_time: string;
  end_time: string;
}

export interface GetRefreshExternalCollectionProgressResponse extends resStatusResponse {
  job_info: RefreshExternalCollectionJobInfo;
}

export interface ListRefreshExternalCollectionJobsReq extends GrpcTimeOut {
  db_name?: string;
  collection_name?: string;
}

export interface ListRefreshExternalCollectionJobsResponse extends resStatusResponse {
  jobs: RefreshExternalCollectionJobInfo[];
}

export enum RestoreSnapshotState {
  RestoreSnapshotNone = 'RestoreSnapshotNone',
  RestoreSnapshotPending = 'RestoreSnapshotPending',
  RestoreSnapshotExecuting = 'RestoreSnapshotExecuting',
  RestoreSnapshotCompleted = 'RestoreSnapshotCompleted',
  RestoreSnapshotFailed = 'RestoreSnapshotFailed',
}

export interface CreateSnapshotReq extends collectionNameReq {
  snapshot_name: string;
  description?: string;
  compaction_protection_seconds?: number | string;
}

export interface DropSnapshotReq extends collectionNameReq {
  snapshot_name: string;
}

export interface ListSnapshotsReq extends collectionNameReq {}

export interface ListSnapshotsResponse extends resStatusResponse {
  snapshots: string[];
  snapshot_summaries?: SnapshotSummary[];
}

export interface SnapshotSummary {
  name: string;
  create_ts: string;
  description: string;
  /** Creation time as Unix milliseconds. */
  create_utc_ts: string;
}

export interface DescribeSnapshotReq extends collectionNameReq {
  snapshot_name: string;
}

export interface DescribeSnapshotResponse extends resStatusResponse {
  name: string;
  description: string;
  collection_name: string;
  partition_names: string[];
  create_ts: string;
  s3_location: string;
}

export interface RestoreSnapshotReq extends GrpcTimeOut {
  snapshot_name: string;
  source_collection_name: string;
  target_collection_name: string;
  source_db_name?: string;
  target_db_name?: string;
}

export interface RestoreSnapshotResponse extends resStatusResponse {
  job_id: string;
}

export interface ExportSnapshotReq extends collectionNameReq {
  snapshot_name: string;
  /** Destination root for the self-contained export bundle. */
  target_s3_path: string;
  /** Optional JSON external storage configuration. */
  external_spec?: string;
}

export interface ExportSnapshotResponse extends resStatusResponse {
  job_id: string;
}

export enum ExportSnapshotState {
  ExportSnapshotNone = 'ExportSnapshotNone',
  ExportSnapshotPending = 'ExportSnapshotPending',
  ExportSnapshotExecuting = 'ExportSnapshotExecuting',
  ExportSnapshotCompleted = 'ExportSnapshotCompleted',
  ExportSnapshotFailed = 'ExportSnapshotFailed',
}

export interface ExportSnapshotJobInfo {
  job_id: string;
  snapshot_name: string;
  db_name: string;
  collection_name: string;
  state: ExportSnapshotState | keyof typeof ExportSnapshotState;
  progress: number;
  reason: string;
  start_time: string;
  time_cost: string;
  total_files: string;
  copied_files: string;
  total_bytes: string;
  /** Metadata URI for a completed export. */
  snapshot_metadata_uri: string;
}

export interface GetExportSnapshotStateReq extends GrpcTimeOut {
  job_id: number | string;
}

export interface GetExportSnapshotStateResponse extends resStatusResponse {
  info: ExportSnapshotJobInfo;
}

export interface RestoreExternalSnapshotReq extends GrpcTimeOut {
  db_name?: string;
  target_collection_name: string;
  snapshot_metadata_uri: string;
  /** Optional JSON external storage configuration. */
  external_spec?: string;
}

export interface GetRestoreSnapshotStateReq extends GrpcTimeOut {
  job_id: number | string;
}

export interface RestoreSnapshotJobInfo {
  job_id: string;
  snapshot_name: string;
  db_name: string;
  collection_name: string;
  state: RestoreSnapshotState | keyof typeof RestoreSnapshotState;
  progress: number;
  reason: string;
  start_time: string;
  time_cost: string;
}

export interface GetRestoreSnapshotStateResponse extends resStatusResponse {
  info: RestoreSnapshotJobInfo;
}

export interface ListRestoreSnapshotJobsReq extends GrpcTimeOut {
  db_name?: string;
  collection_name?: string;
}

export interface ListRestoreSnapshotJobsResponse extends resStatusResponse {
  jobs: RestoreSnapshotJobInfo[];
}

export interface PinSnapshotDataReq extends collectionNameReq {
  snapshot_name: string;
  ttl_seconds?: number | string;
}

export interface PinSnapshotDataResponse extends resStatusResponse {
  pin_id: string;
}

export interface UnpinSnapshotDataReq extends GrpcTimeOut {
  pin_id: number | string;
}

export interface DescribeAliasResponse extends resStatusResponse {
  db_name: string;
  alias: string;
  collection: string;
}

export interface ListAliasesResponse extends resStatusResponse {
  db_name: string;
  aliases: string[];
  collection_name: string;
}
