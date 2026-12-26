import {
  ERROR_REASONS,
  KeyValuePair,
  DescribeCollectionResponse,
  SearchReq,
  SearchSimpleReq,
  SearchParam,
  HybridSearchReq,
  DEFAULT_TOPK,
  DslType,
  SearchRes,
  DEFAULT_DYNAMIC_FIELD,
  ConsistencyLevelEnum,
  RANKER_TYPE,
  RerankerObj,
  buildPlaceholderGroupBytes,
  getSparseFloatVectorType,
  OutputTransformers,
  SearchData,
  FieldSchema,
  keyValueObj,
  FunctionObject,
  FunctionScore,
  CLUSTER_ID,
  buildFieldDataMap,
  cloneObj,
  parseToKeyValue,
  formatNumberPrecision,
  normalizeOrderByFields,
  SparseFloatVector,
  PlaceholderType,
  SearchEmbList,
  DataType,
  DataTypeMap,
  Highlighter,
  HighlightData,
  HighlightResult,
} from '../';
import { SearchAggregationSpec } from '../types/SearchAggregation';
import { FunctionChainSpec } from '../types/FunctionChain';
import { serializeFunctionChains } from '../FunctionChain';
import { buildSearchAggregation } from './SearchAggregation';

/**
 * Type guard to check if an object is a FunctionScore
 * @param obj - The object to check
 * @returns True if the object is a FunctionScore
 */
const isFunctionScore = (obj: any): obj is FunctionScore => {
  return (
    obj &&
    typeof obj === 'object' &&
    Array.isArray(obj.functions) &&
    typeof obj.params === 'object' &&
    obj.params !== null
  );
};

const omitOrderByFields = <T extends Record<string, any>>(data: T) => {
  const { order_by_fields, order_by, ...rest } = data;
  return rest;
};

const omitOrderByFieldsFromRequest = <T extends Record<string, any>>(
  data: T
) => {
  const request = omitOrderByFields(data);
  return {
    ...request,
    params: request.params ? omitOrderByFields(request.params) : request.params,
  };
};

const buildGroupByFieldsParam = (fields: string[] | undefined) => {
  if (fields === undefined) return;
  if (
    !Array.isArray(fields) ||
    Array.from(fields).some(
      field => typeof field !== 'string' || !field.trim() || field.includes(',')
    )
  ) {
    throw new Error('Invalid group_by_fields format');
  }
  if (fields.length) return { group_by_fields: fields.join(',') };
};

const buildBaseSearchParams = (
  data: Omit<SearchSimpleReq, 'collection_name'>,
  anns_field: string
) => {
  // create search params
  const search_params: SearchParam = {
    anns_field: data.anns_field || anns_field,
    params: JSON.stringify(data.params ?? {}),
    topk: data.limit ?? data.topk ?? DEFAULT_TOPK,
    offset: data.offset ?? 0,
    metric_type: data.metric_type ?? '', // leave it empty
    ignore_growing: data.ignore_growing ?? false,
  };

  // if group_by_field is set
  // reminder: never add this kind of key again, just put params in the params object
  if (data.group_by_field) {
    search_params.group_by_field = data.group_by_field;
  }
  if (data.strict_group_size) {
    search_params.strict_group_size = data.strict_group_size;
  }
  if (data.group_size) {
    search_params.group_size = data.group_size;
  }
  if (data.hints) {
    search_params.hints = data.hints;
  }

  // data.params -> search_params
  for (let key in data.params) {
    search_params[key] = data.params[key];
  }

  const orderByFields = normalizeOrderByFields(data.order_by_fields);
  if (orderByFields !== undefined) {
    search_params.order_by_fields = orderByFields;
  }

  return search_params;
};

/**
 * Builds search parameters based on the provided data.
 * @param data - The data object containing search parameters.
 * @returns The search parameters in key-value format.
 */
export const buildSearchParams = (
  data: Omit<SearchSimpleReq, 'collection_name'>,
  anns_field: string
): SearchParam => ({
  ...buildBaseSearchParams(data, anns_field),
  ...buildGroupByFieldsParam(data.group_by_fields),
});

/**
 * Creates a RRFRanker object with the specified value of k.
 * @param k - The value of k used in the RRFRanker strategy.
 * @returns An object representing the RRFRanker strategy with the specified value of k.
 */
export const RRFRanker = (k: number = 60): RerankerObj => {
  return {
    strategy: RANKER_TYPE.RRF,
    params: {
      k,
    },
  };
};

/**
 * Creates a weighted ranker object.
 * @param weights - An array of numbers representing the weights.
 * @returns The weighted ranker object.
 */
export const WeightedRanker = (weights: number[]): RerankerObj => {
  return {
    strategy: RANKER_TYPE.WEIGHTED,
    params: {
      weights,
    },
  };
};

/**
 * Converts the rerank parameters object to a format suitable for API requests.
 * @param rerank - The rerank parameters object.
 * @returns The converted rerank parameters object.
 */
export const convertRerankParams = (rerank: RerankerObj) => {
  const r = cloneObj(rerank) as any;
  r.params = JSON.stringify(r.params);
  return r;
};

type FormatedSearchRequest = {
  collection_name: string;
  partition_names: string[];
  output_fields: string[];
  nq?: number;
  dsl?: string;
  dsl_type?: DslType;
  placeholder_group?: Uint8Array;
  ids?: { int_id?: { data: number[] }; str_id?: { data: string[] } };
  search_params?: KeyValuePair[];
  consistency_level: ConsistencyLevelEnum;
  expr?: string;
  expr_template_values?: keyValueObj;
  rank_params?: KeyValuePair[];
  function_score?: any;
  function_chains?: FunctionChainSpec[];
  requests?: FormatedSearchRequest[];
  highlighter?: { type: number; params: KeyValuePair[] };
  search_aggregation?: SearchAggregationSpec;
};

/**
 * Serializes a Highlighter object into the gRPC Highlighter message format.
 * @param highlighter - The highlighter configuration.
 * @returns The serialized highlighter object with type and params as KeyValuePair[].
 */
export const buildHighlighter = (
  highlighter: Highlighter
): { type: number; params: KeyValuePair[] } => {
  const { type, ...rest } = highlighter;
  return { type, params: parseToKeyValue(rest, true) };
};

/**
 * Creates function_score object for search requests
 * @param isRerankFunction - Whether the rerank is a function object
 * @param searchHybridReq - The hybrid search request
 * @param schemaTypes - Schema types for creating function objects
 * @returns Function score object or empty object
 */
export const createFunctionScore = (
  rerank?: RerankerObj | FunctionObject | FunctionScore
) => {
  if (!rerank) {
    return {};
  }

  if (isFunctionScore(rerank)) {
    const functionScore = rerank as FunctionScore;
    return {
      function_score: {
        functions: functionScore.functions.map(func => ({
          ...func,
          input_field_names: func.input_field_names || [],
          output_field_names: func.output_field_names || [],
          params: parseToKeyValue(func.params, true),
        })),
        params: parseToKeyValue(functionScore.params, true),
      },
    };
  }

  if (typeof rerank === 'object' && 'type' in rerank) {
    const functionObject = rerank as FunctionObject;
    return {
      function_score: {
        functions: [
          {
            ...functionObject,
            input_field_names: functionObject.input_field_names || [],
            output_field_names: functionObject.output_field_names || [],
            params: parseToKeyValue(functionObject.params, true),
          },
        ],
        params: [],
      },
    };
  }

  return {};
};

/**
 * This method is used to build search request for a given data.
 * It first fetches the collection info and then constructs the search request based on the data type.
 * It also creates search vectors and a placeholder group for the search.
 *
 * @param {SearchReq | SearchSimpleReq | HybridSearchReq} data - The data for which to build the search request.
 * @param {DescribeCollectionResponse} collectionInfo - The collection information.
 * @param {Root} milvusProto - The milvus protocol object.
 * @returns {Object} An object containing the search requests and search vectors.
 * @returns {Object} return.params - The search requests used in the operation.
 * @returns {string} return.params.collection_name - The name of the collection.
 * @returns {string[]} return.params.partition_names - The partition names.
 * @returns {string[]} return.params.output_fields - The output fields.
 * @returns {number} return.params.nq - The number of query vectors.
 * @returns {string} return.params.dsl - The domain specific language.
 * @returns {string} return.params.dsl_type - The type of the domain specific language.
 * @returns {Uint8Array} return.params.placeholder_group - The placeholder group.
 * @returns {Object} return.params.search_params - The search parameters.
 * @returns {string} return.params.consistency_level - The consistency level.
 * @returns {Number[][]} return.searchVectors - The search vectors used in the operation.
 * @returns {number} return.round_decimal - The score precision.
 */
export const isHybridSearchRequest = (
  params: SearchReq | SearchSimpleReq | HybridSearchReq | undefined
): boolean => {
  const data = (params as HybridSearchReq | undefined)?.data;
  const firstRequest = Array.isArray(data) ? data[0] : undefined;
  return !!(
    firstRequest &&
    typeof firstRequest === 'object' &&
    'anns_field' in firstRequest &&
    firstRequest.anns_field
  );
};

export const buildSearchRequest = (
  params: SearchReq | SearchSimpleReq | HybridSearchReq,
  collectionInfo: DescribeCollectionResponse,
  milvusProto: Parameters<typeof buildPlaceholderGroupBytes>[0]
) => {
  // type cast
  const searchReq = params as SearchReq;
  const searchHybridReq = params as HybridSearchReq;
  const searchSimpleReq = params as SearchSimpleReq;
  const searchSimpleOrHybridReq = params as SearchSimpleReq | HybridSearchReq;

  // Initialize requests array
  const requests: FormatedSearchRequest[] = [];

  // detect if the request is hybrid search request
  const isHybridSearch = isHybridSearchRequest(searchHybridReq);
  const functionChains = serializeFunctionChains(params.function_chains);
  const rerank = searchSimpleOrHybridReq.rerank ?? params.function_score;
  if (
    functionChains.length &&
    (searchSimpleOrHybridReq.rerank != null || params.function_score != null)
  ) {
    throw new Error(
      'function_chains cannot be used with rerank or function_score'
    );
  }
  const functionChainParam = functionChains.length
    ? { function_chains: functionChains }
    : {};
  const functionScore = createFunctionScore(rerank);

  const searchAggregation =
    searchSimpleReq.search_aggregation || searchReq.search_aggregation;
  if (searchAggregation && isHybridSearch) {
    throw new Error('search_aggregation is not supported for hybrid search');
  }
  if (searchAggregation && searchSimpleOrHybridReq.highlighter) {
    throw new Error(
      'highlighter and search_aggregation cannot be used simultaneously'
    );
  }

  const groupByFieldsParam = buildGroupByFieldsParam(
    searchSimpleReq.group_by_fields
  );
  if (isHybridSearch && groupByFieldsParam) {
    throw new Error('group_by_fields is not supported for hybrid search');
  }

  const aggregationConflictSources = [
    searchSimpleReq.params,
    searchReq.search_params,
  ];
  const hasNonEmptyAggregationConflict = (key: string) =>
    aggregationConflictSources.some(source => {
      const value = source?.[key];
      return Array.isArray(value)
        ? value.length > 0
        : value !== undefined &&
            value !== null &&
            String(value).trim().length > 0;
    });

  if (
    searchAggregation &&
    (searchSimpleReq.group_by_field ||
      hasNonEmptyAggregationConflict('group_by_field'))
  ) {
    throw new Error(
      'search_aggregation and group_by_field are mutually exclusive'
    );
  }
  if (
    searchAggregation &&
    (groupByFieldsParam || hasNonEmptyAggregationConflict('group_by_fields'))
  ) {
    throw new Error(
      'search_aggregation and group_by_fields are mutually exclusive'
    );
  }

  const aggregationOffset =
    searchSimpleReq.offset ??
    (searchSimpleReq.params?.offset as number | undefined) ??
    searchReq.search_params?.offset;
  if (searchAggregation && Number(aggregationOffset || 0) > 0) {
    throw new Error('offset is not supported with search_aggregation');
  }

  // output fields(reference fields)
  const default_output_fields: string[] = ['*'];

  // build user search requests
  const userRequests = isHybridSearch
    ? searchHybridReq.data.map(d => ({
        ...omitOrderByFieldsFromRequest(params as any),
        ...omitOrderByFieldsFromRequest(d as any),
      }))
    : [
        {
          ...searchSimpleReq,
          data:
            searchReq.vectors || searchSimpleReq.vector || searchSimpleReq.data, // data or vector or vectors
          anns_field:
            searchSimpleReq.anns_field ||
            Object.keys(collectionInfo.anns_fields || {})[0],
        },
      ];

  // get primary field type for ids
  const pkField = collectionInfo.schema.fields.find(f => f.is_primary_key);
  const pkDataType = pkField
    ? pkField.dataType || DataTypeMap[pkField.data_type]
    : undefined;

  const hasVectorField =
    Object.keys(collectionInfo.anns_fields || {}).length > 0;

  for (const [index, userRequest] of userRequests.entries()) {
    const { data, anns_field } = userRequest;
    const annsField = collectionInfo.anns_fields?.[anns_field];
    // HybridSearchRequest.requests contains SearchRequest messages. Milvus
    // copies their chains to SubSearchRequest when it builds the internal plan.
    const subChains = isHybridSearch
      ? serializeFunctionChains(searchHybridReq.data[index].function_chains)
      : [];
    if (subChains.length && functionScore.function_score) {
      throw new Error(
        `function_score cannot be used with function_chains in sub-search[${index}]`
      );
    }

    if (!annsField) {
      if (hasVectorField) {
        throw new Error(ERROR_REASONS.NO_ANNS_FEILD_FOUND_IN_SEARCH);
      }
      // The collection has no vector field, so there is no field to build the
      // search vectors for. The request is sent without them and the server
      // rejects it: "collection <name> has no vector field, search is not supported".
      requests.push({
        collection_name: params.collection_name,
        partition_names: params.partition_names || [],
        output_fields: params.output_fields || default_output_fields,
        dsl: userRequest.expr || searchReq.expr || searchSimpleReq.filter || '',
        dsl_type: DslType.BoolExprV1,
        consistency_level:
          params.consistency_level || (collectionInfo.consistency_level as any),
      });
      continue;
    }

    // get ids from request
    const ids =
      userRequest.ids || searchReq.ids || searchSimpleReq.ids || undefined;

    // if ids is set, we use ids for search
    // check if ids is valid
    if (ids && ids.length > 0) {
      if (!pkField) {
        throw new Error(
          'Primary field not found. Cannot use ids parameter without primary field.'
        );
      }

      // validation
      if (pkDataType === DataType.Int64) {
        if (
          !(ids as any[]).every(
            (id: any) =>
              typeof id === 'number' ||
              (typeof id === 'string' && !isNaN(Number(id)))
          )
        ) {
          throw new Error(
            `The type of ids should be integer/string number because the primary key field ${pkField.name} is Int64.`
          );
        }
      } else if (pkDataType === DataType.VarChar) {
        if (!(ids as any[]).every((id: any) => typeof id === 'string')) {
          throw new Error(
            `The type of ids should be string because the primary key field ${pkField.name} is VarChar.`
          );
        }
      } else {
        throw new Error(
          `The primary key field ${pkField.name} has unsupported type for ID search.`
        );
      }
    }

    // get search data
    // if ids is set, we don't need to format search data
    // checks check if data is valid
    if ((!ids || ids.length === 0) && !data) {
      throw new Error('Search data is required');
    }
    const metricType = annsField.index_params?.find(
      param => param.key === 'metric_type'
    )?.value;
    const isPlainStructVectorMetric =
      metricType !== undefined && !String(metricType).startsWith('MAX_SIM');
    const isEmbeddingListPlaceholder = [
      PlaceholderType.EmbListFloatVector,
      PlaceholderType.EmbListBinaryVector,
      PlaceholderType.EmbListFloat16Vector,
      PlaceholderType.EmbListBFloat16Vector,
      PlaceholderType.EmbListSparseFloatVector,
      PlaceholderType.EmbListInt8Vector,
    ].includes((annsField as any)._placeholderType);
    const isEmbeddingListData =
      isEmbeddingListPlaceholder &&
      !isPlainStructVectorMetric &&
      Array.isArray(data) &&
      Array.isArray((data as any)[0]);
    const placeholderType = (annsField as any).is_function_output
      ? (annsField as any)._placeholderType
      : isEmbeddingListData
        ? (annsField as any)._placeholderType
        : annsField.dataType || DataTypeMap[annsField.data_type];
    const searchData =
      ids && ids.length > 0
        ? []
        : formatSearchData(data!, {
            ...annsField,
            _placeholderType: placeholderType,
          } as FieldSchema);

    const searchParams =
      searchReq.search_params || buildBaseSearchParams(userRequest, anns_field);
    const request: FormatedSearchRequest = {
      collection_name: params.collection_name,
      partition_names: params.partition_names || [],
      output_fields: params.output_fields || default_output_fields,
      nq:
        ids && ids.length > 0 ? ids.length : searchReq.nq || searchData.length,
      dsl: userRequest.expr || searchReq.expr || searchSimpleReq.filter || '', // expr, inner expr or outer expr
      dsl_type: DslType.BoolExprV1,
      search_params: parseToKeyValue(
        groupByFieldsParam
          ? { ...searchParams, ...groupByFieldsParam }
          : searchParams
      ),
      consistency_level:
        params.consistency_level || (collectionInfo.consistency_level as any),
      ...(subChains.length ? { function_chains: subChains } : {}),
      ...(searchAggregation
        ? { search_aggregation: buildSearchAggregation(searchAggregation) }
        : {}),
    };

    if (ids && ids.length > 0) {
      if (pkDataType === DataType.Int64) {
        request.ids = { int_id: { data: ids as number[] } };
      } else if (pkDataType === DataType.VarChar) {
        request.ids = { str_id: { data: ids as string[] } };
      }
    } else {
      // use placeholder_group for vector search
      request.placeholder_group = buildPlaceholderGroupBytes(
        milvusProto,
        searchData,
        annsField,
        placeholderType
      );
    }

    // Zilliz Cloud only. Route search requests to a target cluster.
    if (!isHybridSearch && params.cluster_id) {
      request.search_params = [
        ...(request.search_params as KeyValuePair[]),
        { key: CLUSTER_ID, value: params.cluster_id },
      ];
    }

    // if exprValues is set, add it to the request(inner)
    if (userRequest.exprValues) {
      request.expr_template_values = formatExprValues(userRequest.exprValues);
    }

    requests.push(request);
  }

  /**
   *  It will decide the score precision.
   *  If round_decimal is 3, need return like 3.142
   *  And if Milvus return like 3.142, Node will add more number after this like 3.142000047683716.
   *  So the score need to slice by round_decimal
   */
  const round_decimal =
    searchReq.search_params?.round_decimal ??
    (searchSimpleReq.params?.round_decimal as number) ??
    -1;

  // get rerank
  const isRerankerObj = !!(
    rerank &&
    typeof rerank === 'object' &&
    'strategy' in rerank
  );
  // Zilliz Cloud only. Route simplified and hybrid search requests to a target
  // cluster.
  const clusterIdParam = params.cluster_id
    ? [{ key: CLUSTER_ID, value: params.cluster_id }]
    : [];

  // build highlighter if provided
  const highlighter =
    searchSimpleOrHybridReq.highlighter || searchReq.highlighter;
  const highlighterParam = highlighter
    ? { highlighter: buildHighlighter(highlighter) }
    : {};

  return {
    isHybridSearch: isHybridSearch,
    hasFunctionChains:
      functionChains.length > 0 ||
      requests.some(request => request.function_chains !== undefined),
    request: isHybridSearch
      ? {
          collection_name: params.collection_name,
          partition_names: params.partition_names,
          requests: requests,
          output_fields: requests[0]?.output_fields,
          consistency_level: requests[0]?.consistency_level,

          // if ranker is set and it is a hybrid search, add it to the request
          ...functionScore,
          ...functionChainParam,

          // Fall back to RRF when the caller has not configured hybrid fusion.
          ...{
            rank_params: [
              ...(isRerankerObj
                ? parseToKeyValue(convertRerankParams(rerank as RerankerObj))
                : !functionScore.function_score && !functionChains.length
                  ? parseToKeyValue(convertRerankParams(RRFRanker()))
                  : []),
              { key: 'round_decimal', value: round_decimal },
              {
                key: 'limit',
                value:
                  searchSimpleReq.limit ?? searchSimpleReq.topk ?? DEFAULT_TOPK,
              },
              {
                key: 'offset',
                value: searchSimpleReq.offset ?? 0,
              },
              ...clusterIdParam,
            ],
          },

          // highlighter
          ...highlighterParam,
        }
      : {
          ...requests[0],
          ...functionScore,
          ...functionChainParam,
          ...highlighterParam,
        },
    // need for parsing the search results
    ...(round_decimal !== -1 ? { round_decimal } : {}),
    nq: requests[0].nq,
  };
};

/**
 * Formats the search results returned by Milvus into row data for easier use.
 *
 * @param {SearchRes} searchRes - The search results returned by Milvus.
 * @param {Object} options - The options for formatting the search results.
 * @param {number} options.round_decimal - The number of decimal places to which to round the scores.
 * @param {boolean} [options.preserveScore] - Keep the server score when a projected field is named score.
 *
 * @returns {any[]} The formatted search results.
 *
 */
export const formatSearchResult = (
  searchRes: SearchRes,
  options: {
    round_decimal: number;
    transformers?: OutputTransformers;
    preserveScore?: boolean;
  }
) => {
  const { round_decimal } = options;
  // build final results array
  const results: any[] = [];
  const {
    topks,
    scores,
    fields_data,
    highlight_results,
    element_indices,
    group_by_field_values,
  } = searchRes.results;
  const elementOffsets = element_indices?.data;
  // build fields data map
  const fieldsDataMap = buildFieldDataMap(fields_data, options.transformers);
  const groupByFieldValuesMap = group_by_field_values?.length
    ? buildFieldDataMap(group_by_field_values, options.transformers)
    : undefined;
  // build output name array
  const output_fields = [
    ...(!!searchRes.results.output_fields?.length
      ? searchRes.results.output_fields
      : fields_data.map(f => f.field_name)),
  ];

  // check highlight results once outside the loop
  const hasHighlights = !!(highlight_results && highlight_results.length > 0);

  // fieldsDataMap.set('score', scores); TODO: fieldDataMap to support formatter

  /**
   * This code block formats the search results returned by Milvus into row data for easier use.
   * Milvus supports multiple queries to search and returns all columns data, so we need to splice the data for each search result using the `topk` variable.
   * The `topk` variable is the key we use to splice data for every search result.
   * The `scores` array is spliced using the `topk` value, and the resulting scores are formatted to the specified precision using the `formatNumberPrecision` function. The resulting row data is then pushed to the `results` array.
   */
  let offset = 0;
  topks.forEach((v, queryIndex) => {
    const topk = Number(v);
    const queryResults: any[] = [];

    if (topk > 0) {
      for (let hitIndex = 0; hitIndex < topk; hitIndex++) {
        const absoluteIndex = offset + hitIndex; // Correct index for flat arrays

        const score = scores[absoluteIndex]; // Access score without modifying array
        const fixedScore =
          typeof round_decimal === 'undefined' || round_decimal === -1
            ? score
            : formatNumberPrecision(score, round_decimal);

        const result: any = { score: fixedScore };

        if (elementOffsets && elementOffsets.length > 0) {
          result.offset = elementOffsets[absoluteIndex];
        }

        if (groupByFieldValuesMap) {
          result.group_by_field_values = {};
          groupByFieldValuesMap.forEach((data, fieldName) => {
            result.group_by_field_values[fieldName] = data[absoluteIndex];
          });
        }

        // Get ID - Assuming ID field name is known or included in output_fields
        // Example: const idFieldName = collectionInfo.schema.primary_field_name;
        // if (fieldsDataMap.has(idFieldName)) {
        //    result.id = fieldsDataMap.get(idFieldName)![absoluteIndex];
        // }

        output_fields.forEach(field_name => {
          const isFixedSchema = fieldsDataMap.has(field_name);
          const dataArray = fieldsDataMap.get(
            isFixedSchema ? field_name : DEFAULT_DYNAMIC_FIELD
          )!;

          // Safer read-only access for dynamic fields
          const value = isFixedSchema
            ? dataArray[absoluteIndex]
            : dataArray[absoluteIndex]
              ? dataArray[absoluteIndex][field_name]
              : undefined;

          result[field_name] = value;
        });

        if (options.preserveScore) {
          result.score = fixedScore;
        }

        // attach highlight results if available
        if (hasHighlights) {
          const highlight: HighlightResult = {};
          let hasAny = false;
          for (const hr of highlight_results!) {
            const data = hr.datas[absoluteIndex];
            if (data) {
              highlight[hr.field_name] = {
                fragments: data.fragments || [],
                scores: data.scores || [],
              };
              hasAny = true;
            }
          }
          if (hasAny) {
            result.highlight = highlight;
          }
        }

        queryResults.push(result);
      }
    }

    results[queryIndex] = queryResults;
    offset += topk; // Update offset for the next query's results
  });

  return results;
};

/**
 * Formats the search vector to match a specific data type.
 * It should be an array, if the search data is a single vector, return a single array, if the search data is a array of vectors, return the array
 * @param {SearchData[]} searchVector - The search vector or array of vectors to be formatted.
 * @param {FieldSchema} field - The field schema.
 * @returns {[SearchData] | SearchData[]}
 */
export const formatSearchData = (
  searchData: SearchData | SearchData[],
  field: FieldSchema
): [SearchData] | SearchData[] => {
  const { is_function_output, _placeholderType } = field as any;

  if (is_function_output) {
    return Array.isArray(searchData)
      ? (searchData as [SearchData])
      : [searchData];
  }

  switch (_placeholderType) {
    case PlaceholderType.EmbListSparseFloatVector:
      throw new Error('Sparse embedding list search is not supported');

    case PlaceholderType.EmbListFloatVector:
    case PlaceholderType.EmbListBinaryVector:
    case PlaceholderType.EmbListFloat16Vector:
    case PlaceholderType.EmbListBFloat16Vector:
    case PlaceholderType.EmbListInt8Vector: {
      const isTypedArray = (value: unknown): value is Uint8Array | Int8Array =>
        value instanceof Uint8Array || value instanceof Int8Array;
      const flattenEmbeddingList = (embeddingList: any) => {
        if (
          Array.isArray(embeddingList) &&
          embeddingList.length > 0 &&
          embeddingList.every(isTypedArray)
        ) {
          const totalLength = embeddingList.reduce(
            (total, vector) => total + vector.length,
            0
          );
          const flattened = new Uint8Array(totalLength);
          let offset = 0;
          embeddingList.forEach(vector => {
            flattened.set(vector, offset);
            offset += vector.length;
          });
          return flattened;
        }
        return embeddingList.flat();
      };
      const isMultiEmbeddingList =
        Array.isArray(searchData) &&
        Array.isArray((searchData as any)[0]) &&
        (Array.isArray((searchData as any)[0][0]) ||
          isTypedArray((searchData as any)[0][0]));

      if (isMultiEmbeddingList) {
        return (searchData as SearchEmbList[]).map(v =>
          flattenEmbeddingList(v)
        ) as [SearchData];
      } else {
        return [flattenEmbeddingList(searchData) as SearchData];
      }
    }
    case PlaceholderType.FloatVector:
    case PlaceholderType.BinaryVector:
    case PlaceholderType.Float16Vector:
    case PlaceholderType.BFloat16Vector:
    case PlaceholderType.Int8Vector:
      if (!Array.isArray(searchData)) {
        // for bytes
        return [searchData];
      }
    case PlaceholderType.SparseFloatVector:
      const type = getSparseFloatVectorType(searchData as SparseFloatVector);
      if (type !== 'unknown') {
        return [searchData as SearchData];
      }

    default:
      return searchData as [SearchData];
  }
};

type TemplateValue =
  | { bool_val: boolean }
  | { int64_val: number }
  | { float_val: number }
  | { string_val: string }
  | { bytes_val: Uint8Array }
  | { array_val: TemplateArrayValue };

type TemplateArrayValue =
  | { bool_data: { data: boolean[] } }
  | { long_data: { data: number[] } }
  | { double_data: { data: number[] } }
  | { string_data: { data: string[] } }
  | { json_data: { data: any[] } }
  | { array_data: { data: TemplateArrayValue[] } };

export const formatExprValues = (
  exprValues: Record<string, any>
): Record<string, TemplateValue> => {
  const result: Record<string, TemplateValue> = {};

  for (const [key, value] of Object.entries(exprValues)) {
    if (value === undefined) {
      // A key whose value is undefined means "not provided" in JavaScript -- `{...opts, x:
      // maybeMissing}` is routine -- so it is skipped rather than rejected. Everything else,
      // including null, is a value the caller wrote deliberately and has to be representable.
      continue;
    }
    if (Array.isArray(value)) {
      // Handle arrays
      result[key] = { array_val: convertArray(value) };
    } else if (value instanceof Uint8Array) {
      // A client pre-built filter blob (see buildBloomFilter) travels as raw bytes: proto3
      // bytes has no UTF-8 constraint, so a multi-MB blob rides the wire with zero base64
      // inflation. Buffer is a Uint8Array subclass, so it lands here too.
      result[key] = { bytes_val: value };
    } else {
      // Handle primitive types
      if (typeof value === 'boolean') {
        result[key] = { bool_val: value };
      } else if (typeof value === 'number') {
        result[key] = Number.isInteger(value)
          ? { int64_val: value }
          : { float_val: value };
      } else if (typeof value === 'string') {
        result[key] = { string_val: value };
      } else {
        // Previously an unsupported type fell through silently and the key was dropped from
        // the request, so the query ran without that template value instead of failing --
        // the server then reported a confusing "template variable not found" at best.
        throw new Error(
          `Unsupported expr value type for key "${key}": ${
            value === null ? 'null' : typeof value
          }`
        );
      }
    }
  }

  return result;
};

const convertArray = (arr: any[]): TemplateArrayValue => {
  const first = arr[0];

  switch (typeof first) {
    case 'boolean':
      return {
        bool_data: {
          data: arr,
        },
      };

    case 'number':
      if (Number.isInteger(first)) {
        return {
          long_data: {
            data: arr,
          },
        };
      } else {
        return {
          double_data: {
            data: arr,
          },
        };
      }

    case 'string':
      return {
        string_data: {
          data: arr,
        },
      };

    case 'object':
      if (Array.isArray(first)) {
        return {
          array_data: {
            data: arr.map(convertArray),
          },
        };
      } else {
        return {
          json_data: {
            data: arr,
          },
        };
      }

    default:
      return {
        string_data: {
          data: arr,
        },
      };
  }
};
