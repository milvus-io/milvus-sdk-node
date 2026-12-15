import {
  keyValueObj,
  DataType,
  ConsistencyLevelEnum,
  collectionNameReq,
  resStatusResponse,
  RANKER_TYPE,
  FunctionObject,
  VectorTypes,
  BFloat16Vector,
  Float16Vector,
  SparseVectorDic,
  SparseFloatVector,
  Int8Vector,
  FieldData,
  OrderByFields,
  GrpcTimeOut,
} from '../';
import {
  AggregationBucket,
  ProtoAggregationBucket,
  SearchAggregation,
} from './SearchAggregation';
import { FunctionChains } from './FunctionChain';

// Highlighter types
export enum HighlightType {
  Lexical = 0,
  Semantic = 1,
}

export interface LexicalHighlighter {
  type: HighlightType.Lexical;
  pre_tags?: string[];
  post_tags?: string[];
  fragment_offset?: number;
  fragment_size?: number;
  num_of_fragments?: number;
  highlight_query?: { type: string; field: string; text: string }[];
  highlight_search_text?: boolean;
}

export interface SemanticHighlighter {
  type: HighlightType.Semantic;
  queries: string[];
  input_fields: string[];
  pre_tags?: string[];
  post_tags?: string[];
  threshold?: number;
  highlight_only?: boolean;
  model_deployment_id?: string;
  max_client_batch_size?: number;
}

export type Highlighter = LexicalHighlighter | SemanticHighlighter;

// Highlight result attached to each search hit
export interface HighlightData {
  fragments: string[];
  scores: number[];
}

export type HighlightResult = Record<string, HighlightData>;

export interface SearchParam {
  anns_field: string; // your vector field name
  topk: string | number; // how many results you want
  metric_type: string; // distance metric type
  params: string; // extra search parameters
  offset?: number; // skip how many results
  round_decimal?: number; // round decimal
  ignore_growing?: boolean; // ignore growing
  group_by_field?: string; // group by field
  group_size?: number; // group size
  strict_group_size?: boolean; // if strict group size
  order_by_fields?: OrderByFields; // order by fields
  hints?: string; // hints to improve milvus search performance
  [key: string]: any; // extra search parameters
}

export type SearchText = string;
export type SearchEmbList = VectorTypes[];
export type SearchVector = VectorTypes;
export type SearchData = SearchVector | SearchText | SearchEmbList;

// old search api parameter type, deprecated
export interface SearchReq extends collectionNameReq {
  anns_field?: string; // your vector field name
  partition_names?: string[]; // partition names
  expr?: string; // filter expression
  exprValues?: keyValueObj; // template values for filter expression, eg: {key: 'value'}
  search_params: SearchParam; // search parameters
  /** Fields whose combined values define a search group (Milvus 3.0). */
  group_by_fields?: string[];
  vectors?: SearchData | SearchData[]; // vectors to search
  output_fields?: string[]; // fields to return
  travel_timestamp?: string; // time travel
  vector_type: DataType.BinaryVector | DataType.FloatVector; // vector field type
  nq?: number; // number of query vectors
  consistency_level?: ConsistencyLevelEnum; // consistency level
  transformers?: OutputTransformers; // provide custom data transformer for specific data type like bf16 or f16 vectors
  ids?: number[] | string[]; // primary keys for search by IDs
  highlighter?: Highlighter; // highlighter for search results
  search_aggregation?: SearchAggregation; // bucket aggregation configuration
  function_chains?: FunctionChains; // server-side processing chains
  function_score?: FunctionScore; // function-based reranker
}

export interface FunctionScore {
  functions: FunctionObject[];
  params: keyValueObj;
}

// simplified search api parameter type
export interface SearchSimpleReq extends collectionNameReq {
  partition_names?: string[]; // partition names
  anns_field?: string; // your vector field name，required if you are searching on multiple vector fields collection
  data?: SearchData | SearchData[]; // vector or text to search
  vector?: SearchData | SearchData[];
  output_fields?: string[];
  limit?: number; // how many results you want
  topk?: number; // limit alias
  offset?: number; // skip how many results
  filter?: string; // filter expression
  expr?: string; // alias for filter
  exprValues?: keyValueObj; // template values for filter expression, eg: {key: 'value'}
  params?: keyValueObj; // extra search parameters
  metric_type?: string; // distance metric type
  consistency_level?: ConsistencyLevelEnum; // consistency level
  ignore_growing?: boolean; // ignore growing
  group_by_field?: string; // group by field
  /** Fields whose combined values define a search group (Milvus 3.0). */
  group_by_fields?: string[];
  group_size?: number; // group size
  strict_group_size?: boolean; // if strict group size
  order_by_fields?: OrderByFields; // order by fields
  hints?: string; // hints to improve milvus search performance
  round_decimal?: number; // round decimal
  transformers?: OutputTransformers; // provide custom data transformer for specific data type like bf16 or f16 vectors
  rerank?: RerankerObj | FunctionObject | FunctionScore; // reranker
  function_score?: FunctionScore; // function-based reranker, also accepted via rerank
  function_chains?: FunctionChains; // server-side processing chains
  nq?: number; // number of query vectors
  ids?: number[] | string[]; // primary keys for search by IDs
  highlighter?: Highlighter; // highlighter for search results
  search_aggregation?: SearchAggregation; // bucket aggregation configuration
}

export type HybridSearchSingleReq = Pick<
  SearchParam,
  'anns_field' | 'ignore_growing' | 'group_by_field'
> &
  GrpcTimeOut & {
    data: SearchData; // vector to search
    expr?: string; // filter expression
    exprValues?: keyValueObj; // template values for filter expression, eg: {key: 'value'}
    params?: keyValueObj; // extra search parameters
    transformers?: OutputTransformers; // provide custom data transformer for specific data type like bf16 or f16 vectors
    function_chains?: FunctionChains; // server-side chains for this ANN request
  };

export interface SearchIteratorReq extends Omit<
  SearchSimpleReq,
  | 'vectors'
  | 'offset'
  | 'limit'
  | 'topk'
  | 'search_aggregation'
  | 'function_chains'
  | 'group_by_fields'
> {
  limit?: number; // Optional. Specifies the maximum number of items. Default is no limit (-1 or if not set).
  batchSize: number; // Specifies the number of items to return in each batch. if it exceeds 16384, it will be set to 16384
  external_filter_fn?: (row: SearchResultData) => boolean; // Optional. Specifies the external filter function.
}

// rerank strategy and parameters
export type RerankerObj = {
  strategy: RANKER_TYPE | string; // rerank strategy
  params: keyValueObj; // rerank parameters
};

// hybrid search api parameter type
export type HybridSearchReq = Omit<
  SearchSimpleReq,
  | 'data'
  | 'vector'
  | 'vectors'
  | 'anns_field'
  | 'expr'
  | 'exprValues'
  | 'order_by_fields'
  | 'search_aggregation'
  | 'group_by_fields'
> & {
  // search requests
  data: HybridSearchSingleReq[];
  // reranker
  rerank?: RerankerObj | FunctionObject | FunctionScore;
};

export interface SearchFieldData {
  type: string;
  field_name: string;
  field_id: number;
  field: 'vectors' | 'scalars';
  vectors?: {
    dim: string;
    data: 'float_vector' | 'binary_vector';
    float_vector?: {
      data: number[];
    };
    binary_vector?: Buffer;
  };
  scalars: {
    [x: string]: any;
    data: string;
  };
}

// search api response type
export interface SearchRes extends resStatusResponse {
  results: {
    top_k: number;
    fields_data: SearchFieldData[];
    scores: number[];
    ids: {
      int_id?: {
        data: number[];
      };
      str_id?: {
        data: string[];
      };
      id_field: 'int_id' | 'str_id';
    };
    num_queries: number;
    topks: number[];
    output_fields: string[];
    group_by_field_value?: SearchFieldData | null;
    group_by_field_values?: SearchFieldData[];
    element_indices?: { data: number[] | string[] };
    primary_field_name?: string;
    recalls: number[];
    search_iterator_v2_results?: Record<string, any>;
    _search_iterator_v2_results?: string;
    all_search_count?: number;
    highlight_results?: {
      field_name: string;
      datas: HighlightData[];
    }[];
    agg_buckets: ProtoAggregationBucket[];
    agg_topks: (string | number)[];
  };
  collection_name: string;
  session_ts: number;
}

// because in javascript, there is no float16 and bfloat16 type
// we need to provide custom data transformer for these types
export type OutputTransformers = {
  [DataType.BFloat16Vector]?: (bf16bytes: Uint8Array) => BFloat16Vector;
  [DataType.Float16Vector]?: (f16: Uint8Array) => Float16Vector;
  [DataType.SparseFloatVector]?: (sparse: SparseVectorDic) => SparseFloatVector;
  [DataType.Int8Vector]?: (int8Vector: Int8Array) => Int8Vector;
};

export type DetermineResultsType<T extends Record<string, any>> =
  T['vectors'] extends [SearchData]
    ? SearchResultData[]
    : T['vectors'] extends SearchData[]
      ? SearchResultData[][]
      : T['vector'] extends SearchData
        ? SearchResultData[]
        : T['data'] extends SearchData
          ? SearchResultData[]
          : T['data'] extends SearchData[]
            ? SearchResultData[][]
            : SearchResultData[];

export type DetermineAggregationResultsType<T extends Record<string, any>> =
  T['vectors'] extends [SearchData]
    ? AggregationBucket[]
    : T['vectors'] extends SearchData[]
      ? AggregationBucket[][]
      : T['vector'] extends SearchData
        ? AggregationBucket[]
        : T['data'] extends SearchData
          ? AggregationBucket[]
          : T['data'] extends SearchData[]
            ? AggregationBucket[][]
            : AggregationBucket[];

export interface SearchResultData {
  [x: string]: any;
  score: number;
  id: string;
  offset?: number | string;
  group_by_field_values?: Record<string, FieldData>;
  highlight?: HighlightResult;
}

export interface SearchResults<
  T extends SearchReq | SearchSimpleReq | HybridSearchReq,
> extends resStatusResponse {
  results: DetermineResultsType<T>;
  recalls: number[];
  session_ts: number;
  collection_name: string;
  all_search_count?: number;
  search_iterator_v2_results?: Record<string, any>;
  _search_iterator_v2_results?: string;
  agg_buckets?: DetermineAggregationResultsType<T>;
}
