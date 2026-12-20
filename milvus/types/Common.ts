import {
  CollectionPrivileges,
  UserPrivileges,
  GlobalPrivileges,
  MsgType,
} from '../';

export interface MsgBase {
  base: {
    msg_type: MsgType; // required
  };
}

export interface KeyValuePair<T = string, U = string | number> {
  key: T;
  value: U;
}

interface NumberArray {
  data: Number[];
}

interface StringArray {
  data: String[];
}
export interface NumberArrayId {
  int_id: NumberArray;
}

export interface StringArrayId {
  str_id: StringArray;
}
export interface GrpcTimeOut {
  timeout?: number;
  client_request_id?: string; // optional, trace id for request tracking
  'client-request-id'?: string; // optional, trace id for request tracking (alternative format)
  /** Zilliz Cloud only. Routes DQL requests to a specific cluster. */
  cluster_id?: string; // optional, route DQL request to a specific cluster
}
export type PrivilegesTypes =
  | CollectionPrivileges
  | UserPrivileges
  | GlobalPrivileges
  | string;

export interface ResStatus {
  extra_info: Record<string, any>;
  error_code: string | number;
  reason: string;
  code?: number;
  retriable: boolean;
  detail: string;
}

export interface resStatusResponse {
  status: ResStatus;
}

export interface TimeStamp {
  created_timestamp: string; // hybrid timestamp it's milvus inside timestamp
  created_utc_timestamp: string;
}

export interface TimeStampArray {
  created_timestamps: string[];
  created_utc_timestamps: string[];
}

export type keyValueObj = Record<
  string,
  string | number | string[] | number[] | boolean | unknown
>;

export type OrderByOrder = 'asc' | 'desc' | 'ascending' | 'descending';
export type OrderByField = string | { field: string; order?: OrderByOrder };
export type OrderByFields = string | OrderByField[];

export interface collectionNameReq extends GrpcTimeOut {
  collection_name: string; // required, collection name
  db_name?: string;
}

export interface LoadPriorityOptions {
  /** Server-side load priority. Requires Milvus 2.6.0 or later. The server defaults to 'high'. */
  priority?: 'low' | 'high';
  /** Raw server load parameters. An explicit priority overrides load_priority. */
  load_params?: Record<string, string>;
}

export interface partitionNameReq extends collectionNameReq {
  partition_name?: string; // optional, partition name
}
