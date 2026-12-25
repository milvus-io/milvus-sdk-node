import {
  FieldType,
  TypeParamKey,
  TypeParam,
  cloneObj,
  DataType,
  DataTypeMap,
  parseToKeyValue,
  ERROR_REASONS,
  isVectorType,
  CreateCollectionReq,
  CreateCollectionWithSchemaReq,
  CreateCollectionWithFieldsReq,
  FunctionObject,
  FunctionType,
} from '../';

// Public callers can still pass protobufjs Types. The SDK builds plain
// objects and lets proto-loader create messages during serialization.
type SchemaTypes<T extends object = object> = Record<
  string,
  {
    create(properties: Record<string, any>): T;
  }
>;

function convertToCamelCase(str: string) {
  return str.replace(/_(.)/g, function (match, letter) {
    return letter.toUpperCase();
  });
}

// build default schema
export const buildDefaultSchema = (data: {
  dimension: number;
  primary_field_name: string;
  id_type: DataType.Int64 | DataType.VarChar;
  vector_field_name: string;
  auto_id: boolean;
}): FieldType[] => {
  return [
    {
      name: data.primary_field_name,
      data_type: data.id_type,
      is_primary_key: true,
      autoID: data.auto_id,
    },
    {
      name: data.vector_field_name,
      data_type: DataType.FloatVector,
      dim: data.dimension,
    },
  ];
};

export const getDataKey = (type: DataType, camelCase: boolean = false) => {
  let dataKey = '';
  switch (type) {
    case DataType.FloatVector:
      dataKey = 'float_vector';
      break;
    case DataType.Float16Vector:
      dataKey = 'float16_vector';
      break;
    case DataType.BFloat16Vector:
      dataKey = 'bfloat16_vector';
      break;
    case DataType.BinaryVector:
      dataKey = 'binary_vector';
      break;
    case DataType.SparseFloatVector:
      dataKey = 'sparse_float_vector';
      break;
    case DataType.Int8Vector:
      dataKey = 'int8_vector';
      break;
    case DataType.Double:
      dataKey = 'double_data';
      break;
    case DataType.Float:
      dataKey = 'float_data';
      break;
    case DataType.Int64:
      dataKey = 'long_data';
      break;
    case DataType.Int32:
    case DataType.Int16:
    case DataType.Int8:
      dataKey = 'int_data';
      break;
    case DataType.Bool:
      dataKey = 'bool_data';
      break;
    case DataType.VarChar:
    case DataType.Text:
      dataKey = 'string_data';
      break;
    case DataType.Array:
      dataKey = 'array_data';
      break;
    case DataType.JSON:
      dataKey = 'json_data';
      break;
    case DataType.Geometry:
      dataKey = 'geometry_wkt_data';
      break;
    case DataType.Timestamptz:
      dataKey = 'timestamptz_data';
      break;
    case DataType.ArrayOfVector:
      dataKey = 'vector_array';
      break;
    case DataType.None:
    case DataType.Struct:
      dataKey = 'none';
      break;

    default:
      throw new Error(
        `${ERROR_REASONS.INSERT_CHECK_WRONG_DATA_TYPE} "${type}."`
      );
  }
  return camelCase ? convertToCamelCase(dataKey) : dataKey;
};

const normalizeFunctionType = (type: FunctionObject['type']) => {
  if (typeof type !== 'string') {
    return type;
  }

  return (
    FunctionType[type as keyof typeof FunctionType] ??
    FunctionType[type.toUpperCase() as keyof typeof FunctionType] ??
    type
  );
};

/**
 * Assigns specified properties from the `field` object to `type_params` within the `FieldType` object.
 * Converts properties to strings, serializing objects as JSON strings if needed, then removes them from `field`.
 *
 * @param field - The `FieldType` object to modify.
 * @param typeParamKeys - Keys to assign to `type_params` if present in `field`.
 * @returns The modified `FieldType` object.
 */
export const assignTypeParams = (
  field: FieldType,
  typeParamKeys: TypeParamKey[] = [
    'dim',
    'max_length',
    'max_capacity',
    'enable_match',
    'enable_analyzer',
    'analyzer_params',
    'multi_analyzer_params',
    'mmap.enabled',
  ]
): FieldType => {
  const newField = cloneObj<FieldType>(field);

  // Initialize `type_params` if undefined
  newField.type_params ??= {} as Record<TypeParamKey, TypeParam>;

  typeParamKeys.forEach(key => {
    if (key in newField) {
      const value = newField[key as keyof FieldType];
      // Convert the value to a string, JSON-stringify if it's an object
      newField.type_params![key] =
        typeof value === 'object' ? JSON.stringify(value) : String(value ?? '');
      delete newField[key as keyof FieldType];
    }
  });

  // delete type_params if it's empty
  if (!Object.keys(newField.type_params).length) {
    delete newField.type_params;
  }

  return newField;
};

/**
 * Converts a `key` of type `keyof typeof DataTypeMap | DataType` to a `DataType`.
 *
 * @param {keyof typeof DataTypeMap | DataType} key - The key to convert.
 * @returns {DataType} The converted `DataType`.
 */
export const convertToDataType = (
  key: keyof typeof DataTypeMap | DataType | number
): DataType => {
  if (typeof key === 'string' && key in DataTypeMap) {
    return DataType[key as keyof typeof DataTypeMap];
  } else if (typeof key === 'number' && Object.values(DataType).includes(key)) {
    return key as DataType;
  } else if (typeof key === 'number') {
    return key as DataType; // for internal data type like ArrayOfVector 106
  }
  throw new Error(ERROR_REASONS.FIELD_TYPE_IS_NOT_SUPPORT);
};

/**
 * Formats a field schema by converting its properties to the appropriate types and adding additional properties.
 *
 * @param {FieldType} field - The field to format.
 * @param {SchemaTypes} schemaTypes - The schema types to use for formatting.
 * @param {Object} [override] - Optional override object for additional properties.
 * @returns {Object} The formatted field schema.
 */
export const formatFieldSchema = (
  field: FieldType,
  schemaTypes: SchemaTypes,
  override?: {
    partition_key_field?: string;
    functionOutputFields?: string[];
    clustering_key_field?: string;
  }
): { [k: string]: any } => {
  const {
    partition_key_field,
    functionOutputFields = [],
    clustering_key_field,
  } = override || {};
  // Assign the typeParams property to the result of parseToKeyValue(type_params).
  const {
    type_params,
    data_type,
    element_type,
    is_function_output,
    is_partition_key,
    is_primary_key,
    external_field,
    ...rest
  } = assignTypeParams(field);
  const dataType = convertToDataType(field.data_type);
  const createObj: any = {
    ...rest,
    typeParams: parseToKeyValue(type_params),
    data_type, // compatibility with old version
    dataType,
    isPrimaryKey: !!is_primary_key,
    isPartitionKey: !!is_partition_key || field.name === partition_key_field,
    isFunctionOutput:
      !!is_function_output || functionOutputFields.includes(field.name),
    isClusteringKey:
      !!field.is_clustering_key || field.name === clustering_key_field,
  };

  if (external_field) {
    createObj.externalField = external_field;
  }

  // if element type exist and
  if (
    (dataType === DataType.Array || dataType === DataType.ArrayOfVector) &&
    typeof element_type !== 'undefined'
  ) {
    createObj.elementType = convertToDataType(element_type);
    createObj.element_type = element_type; // compatibility with old version
  }

  if (typeof field.default_value !== 'undefined') {
    const dataKey = getDataKey(createObj.dataType, true);
    let defaultValue = field.default_value;

    // Convert TIMESTAMPTZ default value to UTC microseconds (int64)
    // Milvus stores TIMESTAMPTZ default values internally as int64 (UTC microsecond)
    // Users can pass either a string (RFC3339 format) or a number (microseconds)
    if (createObj.dataType === DataType.Timestamptz) {
      if (typeof defaultValue === 'string') {
        // Convert RFC3339 string to UTC microseconds
        const date = new Date(defaultValue);
        defaultValue = (date.getTime() * 1000).toString();
      } else if (typeof defaultValue === 'number') {
        // If already a number, assume it's microseconds (or milliseconds if < 1e12)
        // Convert to microseconds if it looks like milliseconds (< year 2286)
        const value = defaultValue < 1e12 ? defaultValue * 1000 : defaultValue;
        defaultValue = Math.floor(value).toString();
      }
    }

    createObj.defaultValue = {
      [dataKey]: defaultValue,
    };
  }
  return schemaTypes.fieldSchemaType.create(createObj);
};

/**
 * Formats a FunctionObject into a FunctionSchema payload for gRPC.
 * Returns a plain object with snake_case field names matching the proto definition
 * in milvus.ts (used by @grpc/proto-loader).
 *
 * @param {FunctionObject} func - The function object to format.
 * @returns {Object} The formatted function schema payload (plain object).
 */
export const formatFunctionSchema = (
  func: FunctionObject
): { [k: string]: any } => {
  const { input_field_names, output_field_names, type, ...rest } = func;

  // Return a plain object with snake_case field names for gRPC
  // The @grpc/proto-loader uses milvus.ts which has snake_case field names
  return {
    ...rest,
    type: normalizeFunctionType(type),
    input_field_names: input_field_names || [],
    output_field_names: output_field_names || [],
    params: parseToKeyValue(func.params, true),
  };
};

/**
 * Builds the nested `TypeSchema` for an Array sub-field of a StructArray field.
 * Level 1 is the struct row (struct max_capacity), level 2 is the sub-field's
 * own array (its max_capacity), level 3 is the leaf scalar (e.g. max_length).
 *
 * @param {FieldType} field - The Array sub-field.
 * @param {TypeParam | undefined} structMaxCapacity - The struct's max_capacity.
 * @param {boolean} rowNullable - Whether the struct field is nullable.
 * @returns {Object} The TypeSchema payload (protobufjs, camelCase).
 */
export const buildStructArraySubFieldTypeSchema = (
  field: FieldType,
  structMaxCapacity: TypeParam | undefined,
  rowNullable: boolean
) => {
  if (typeof field.element_type === 'undefined') {
    throw new Error(
      `element_type is required for Array sub-field ${field.name}`
    );
  }
  const leafType = convertToDataType(field.element_type);
  if (leafType === DataType.Array || leafType === DataType.Struct) {
    throw new Error(
      `Array sub-field ${field.name} only supports scalar element types`
    );
  }
  const innerCapacity = field.max_capacity ?? field.type_params?.max_capacity;
  if (typeof innerCapacity === 'undefined') {
    throw new Error(
      `max_capacity is required for Array sub-field ${field.name}`
    );
  }
  const maxLength = field.max_length ?? field.type_params?.max_length;
  const toParams = (params: Record<string, TypeParam | undefined>) => {
    const defined: Record<string, TypeParam> = {};
    Object.keys(params).forEach(key => {
      if (typeof params[key] !== 'undefined') {
        defined[key] = params[key]!;
      }
    });
    return parseToKeyValue(defined, true);
  };

  return {
    nullable: rowNullable,
    typeParams: toParams({ max_capacity: structMaxCapacity }),
    arrayElement: {
      nullable: field.nullable === true,
      typeParams: toParams({ max_capacity: innerCapacity }),
      arrayElement: {
        leafType,
        nullable: field.element_nullable === true,
        typeParams: toParams({ max_length: maxLength }),
      },
    },
  };
};

/**
 * Wraps one StructArray child in its per-row Array or ArrayOfVector schema.
 * When adding a child by path, omit the parent capacity and use rowNullable=false;
 * the server resolves both properties from the existing parent.
 */
export const formatStructArraySubFieldSchema = (
  field: FieldType,
  schemaTypes: SchemaTypes,
  rowNullable: boolean,
  maxCapacity?: TypeParam
) => {
  const childDataType = convertToDataType(field.data_type);
  let childField: FieldType;
  let typeSchema;

  if (childDataType === DataType.Array) {
    typeSchema = buildStructArraySubFieldTypeSchema(
      field,
      maxCapacity,
      rowNullable
    );
    const { max_length, element_nullable, type_params, ...rest } = field;
    const childTypeParams = { ...type_params };
    delete childTypeParams.max_length;
    delete childTypeParams.max_capacity;
    childField = {
      ...rest,
      type_params: childTypeParams,
      data_type: DataType.Array,
      element_type: DataType.Array,
      max_capacity: maxCapacity,
      nullable: rowNullable,
    };
  } else {
    childField = {
      ...field,
      element_type: childDataType,
      data_type: isVectorType(childDataType)
        ? DataType.ArrayOfVector
        : DataType.Array,
      max_capacity: maxCapacity,
      nullable: rowNullable,
    };
  }

  if (maxCapacity === undefined) {
    delete childField.max_capacity;
  }
  const schema = formatFieldSchema(childField, schemaTypes);
  if (typeSchema) {
    schema.typeSchema = typeSchema;
  }
  if (field.nullable === true) {
    schema.elementNullable = true;
  }
  return schema;
};

/**
 * Formats a struct array field schema by converting its properties to the appropriate types and adding additional properties.
 *
 * @param {FieldType} field - The field to format.
 * @param {SchemaTypes} schemaTypes - The schema types to use for formatting.
 * @returns {Object} The formatted struct array field schema.
 */
export const formatStructArrayFieldSchema = <T extends object>(
  field: FieldType,
  schemaTypes: SchemaTypes<T>
) => {
  const formattedField = assignTypeParams(field);
  const structTypeParams = { ...formattedField.type_params };
  delete structTypeParams.max_capacity;
  const maxCapacity = field.max_capacity ?? field.type_params?.max_capacity;

  return schemaTypes.structArrayFieldSchemaType.create({
    name: field.name,
    description: field.description,
    nullable: field.nullable === true,
    ...(field.external_field && { externalField: field.external_field }),
    typeParams: parseToKeyValue(structTypeParams),
    fields: field.fields!.map(f =>
      formatStructArraySubFieldSchema(
        f,
        schemaTypes,
        field.nullable === true,
        maxCapacity
      )
    ),
  });
};

/**
 * Formats the input data into a request payload for creating a collection.
 *
 * @param {CreateCollectionReq} data - The input data for creating a collection.
 * @param {SchemaTypes} schemaTypes - The schema type for the collection.
 * @returns {Object} The formatted request payload.
 */
export const formatCollectionSchema = (
  data: CreateCollectionReq,
  schemaTypes: SchemaTypes
): { [k: string]: any } => {
  const {
    collection_name,
    description,
    enable_dynamic_field,
    enableDynamicField,
    partition_key_field,
    functions,
    clustering_key_field,
    external_source,
    external_spec,
    file_resource_ids,
  } = data;

  let fields = (data as CreateCollectionWithFieldsReq).fields;

  if ((data as CreateCollectionWithSchemaReq).schema) {
    fields = (data as CreateCollectionWithSchemaReq).schema;
  }

  let payload = {} as any;

  // extract function output fields
  const functionOutputFields: string[] = [];

  // if functions is set, parse its params to key-value pairs, and delete inputs and outputs
  if (functions) {
    payload.functions = functions.map((func: FunctionObject) => {
      const { input_field_names, output_field_names, type, ...rest } = func;

      functionOutputFields.push(...(output_field_names || []));

      return schemaTypes.functionSchemaType.create({
        ...rest,
        type: normalizeFunctionType(type),
        inputFieldNames: input_field_names || [],
        outputFieldNames: output_field_names || [],
        params: parseToKeyValue(func.params, true),
      });
    });
  }

  // extract struct array fields and others
  const [structArrayFields, fieldsWithoutStructArray] = fields.reduce<
    [FieldType[], FieldType[]]
  >(
    (acc, field) => {
      if (
        convertToDataType(field.data_type) === DataType.Array &&
        (field.element_type === DataType.Struct ||
          field.element_type === 'Struct')
      ) {
        acc[0].push(field);
      } else {
        acc[1].push(field);
      }
      return acc;
    },
    [[], []]
  );

  // format the payload
  payload = {
    name: collection_name,
    description: description || '',
    enableDynamicField: !!enableDynamicField || !!enable_dynamic_field,
    fields: fieldsWithoutStructArray.map(field =>
      formatFieldSchema(field, schemaTypes, {
        partition_key_field,
        functionOutputFields,
        clustering_key_field,
      })
    ),
    structArrayFields: structArrayFields.map(field =>
      formatStructArrayFieldSchema(field, schemaTypes)
    ),
    ...payload,
  };

  if (external_source) {
    payload.externalSource = external_source;
  }

  if (external_spec) {
    payload.externalSpec = external_spec;
  }

  if (file_resource_ids) {
    payload.fileResourceIds = file_resource_ids;
  }

  return payload;
};
