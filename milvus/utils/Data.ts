import {
  ERROR_REASONS,
  DataType,
  RowData,
  _Field,
  JSON,
  FieldData,
  bytesToSparseRow,
  Float16Vector,
  BFloat16Vector,
  InsertTransformers,
  OutputTransformers,
  f32ArrayToBf16Bytes,
  f32ArrayToF16Bytes,
  bf16BytesToF32Array,
  f16BytesToF32Array,
  Struct,
  VectorDataTypes,
  TypeSchema,
  convertToDataType,
  getDataKey,
} from '../';

/**
 * Builds a dynamic row object by separating the input data into non-dynamic fields and a dynamic field.
 *
 * @param {RowData} rowData - The input data object.
 * @param {Map<string, Field>} fieldMap - A map of field names to field objects.
 * @param {string} dynamicFieldName - The name of the dynamic field.
 * @returns {RowData} The generated dynamic row object.
 */
export const buildDynamicRow = (
  rowData: RowData,
  fieldMap: Map<string, _Field>,
  dynamicFieldName: string,
  functionOutputFields: string[]
) => {
  const row: RowData = {};

  // iterate through each key in the input data object
  // (no JSON deep copy here: it turns typed array vectors such as Int8Array
  // or Uint8Array into plain objects)
  for (let key in rowData) {
    row[dynamicFieldName] = row[dynamicFieldName] || ({} as JSON); // initialize the dynamic field object

    // skip undefined values, like the JSON deep copy did
    if (rowData[key] === undefined) {
      continue;
    }

    if (fieldMap.has(key)) {
      // if the key is in the fieldMap, add it to the non-dynamic fields
      row[key] = rowData[key];
    } else {
      if (!functionOutputFields.includes(key)) {
        const obj: JSON = row[dynamicFieldName] as JSON;
        // otherwise, add it to the dynamic field
        obj[key] = rowData[key];
      }
    }
  }

  return row; // return the generated dynamic row object
};

/**
 * Processes vector data from gRPC response format
 * @param item - The vector field item from gRPC response
 * @param transformers - Optional transformers for data conversion
 * @returns Processed vector data
 */
export const processVectorData = (
  item: any,
  transformers?: OutputTransformers
): any => {
  const dataKey = item.vectors!.data;
  let field_data: any = [];

  const applyValidData = (physicalData: any[]) => {
    if (!item.valid_data || !item.valid_data.length) {
      return physicalData;
    }
    if (item.valid_data.every(Boolean)) {
      return physicalData;
    }

    const isRowDense = physicalData.length === item.valid_data.length;
    let physicalIndex = 0;
    return item.valid_data.map((valid: boolean, logicalIndex: number) => {
      if (!valid) {
        return null;
      }
      return physicalData[isRowDense ? logicalIndex : physicalIndex++];
    });
  };

  switch (dataKey) {
    case 'float_vector':
    case 'binary_vector':
      const isFloat = dataKey === 'float_vector';
      const vectorValue = isFloat
        ? item.vectors.float_vector.data
        : item.vectors.binary_vector;
      const dim = Number(item.vectors.dim) / (isFloat ? 1 : 8);
      if (vectorValue.length && (!Number.isInteger(dim) || dim <= 0)) {
        throw new Error(`Invalid ${dataKey} dimension: ${item.vectors.dim}`);
      }
      // Slice packed float arrays directly. Binary and typed views must also
      // produce independent number[] rows, without copying the full column.
      for (let i = 0; i < vectorValue.length; i += dim) {
        field_data.push(
          Array.isArray(vectorValue)
            ? vectorValue.slice(i, i + dim)
            : Array.from(vectorValue.subarray(i, i + dim))
        );
      }
      break;

    case 'int8_vector':
      field_data = [];
      const int8Dim = Number(item.vectors!.dim);
      const int8Bytes = item.vectors![dataKey]!;

      const localTransformers = {
        [DataType.Int8Vector]: Array.from,
        ...transformers,
      };

      // split buffer data to int8 vector
      for (let i = 0; i < int8Bytes.byteLength; i += int8Dim) {
        const slice = int8Bytes.slice(i, i + int8Dim);
        const signedSlice = new Int8Array(
          slice.buffer,
          slice.byteOffset,
          slice.byteLength
        );

        field_data.push(localTransformers[DataType.Int8Vector](signedSlice));
      }

      break;

    case 'float16_vector':
    case 'bfloat16_vector':
      field_data = [];
      const f16Dim = Number(item.vectors!.dim) * 2; // float16 is 2 bytes, so we need to multiply dim with 2 = one element length
      const f16Bytes = item.vectors![dataKey]!;

      // split buffer data to float16 vector(bytes)
      for (let i = 0; i < f16Bytes.byteLength; i += f16Dim) {
        const slice = f16Bytes.slice(i, i + f16Dim);
        const isFloat16 = dataKey === 'float16_vector';
        let dataType: DataType.BFloat16Vector | DataType.Float16Vector;

        dataType = isFloat16 ? DataType.Float16Vector : DataType.BFloat16Vector;

        const localTransformers = {
          [DataType.BFloat16Vector]: bf16BytesToF32Array,
          [DataType.Float16Vector]: f16BytesToF32Array,
          ...transformers,
        };

        field_data.push(localTransformers[dataType]!(slice));
      }
      break;
    case 'sparse_float_vector':
      const sparseVectorValue = item.vectors![dataKey]!.contents;
      field_data = [];

      sparseVectorValue.forEach((buffer: any, i: number) => {
        field_data[i] = bytesToSparseRow(buffer);
      });
      break;
    case 'vector_array':
      field_data = [];
      const vectorArrayValue = item.vectors![dataKey]!.data;
      vectorArrayValue.forEach((vector: any) => {
        field_data.push(
          processVectorData(
            {
              valid_data: vector.valid_data,
              vectors: {
                ...vector,
              },
            },
            transformers
          )
        );
      });
      break;
    default:
      break;
  }

  return applyValidData(field_data);
};

/**
 * Expands compact values to one value per position, using `valid_data`.
 * Row-dense payloads (one value per position) are also accepted.
 */
const applyScalarValidData = (values: any[], validData?: boolean[]) => {
  if (!validData || !validData.length || validData.every(Boolean)) {
    return values;
  }
  const isRowDense = values.length === validData.length;
  let physicalIndex = 0;
  return validData.map((valid: boolean, logicalIndex: number) =>
    valid ? values[isRowDense ? logicalIndex : physicalIndex++] : null
  );
};

/**
 * Decodes one `ScalarField` of an array column into a JS array. Nested
 * `array_data` (Array sub-fields of a struct field) is decoded recursively.
 * @param f - The `ScalarField` from the gRPC response
 * @returns The decoded array
 */
export const decodeArrayScalarField = (f: any): any[] => {
  const dataKey = f?.data;
  if (!dataKey) {
    return applyScalarValidData([], f?.valid_data);
  }
  const values =
    dataKey === 'array_data'
      ? (f.array_data.data || []).map(decodeArrayScalarField)
      : f[dataKey].data;
  return applyScalarValidData(values, f.valid_data);
};

/**
 * Processes scalar data from gRPC response format
 * @param item - The scalar field item from gRPC response
 * @returns Processed scalar data
 */
export const processScalarData = (item: any): any => {
  // parse scalar data
  const dataKey = item.scalars!.data;
  let field_data = item.scalars![dataKey]!.data;

  // we need to handle array element specifically here
  if (dataKey === 'array_data') {
    field_data = field_data.map(decodeArrayScalarField);
  }

  switch (dataKey) {
    // decode json
    case 'json_data':
      field_data.forEach((buffer: any, i: number) => {
        field_data[i] = buffer.length ? JSON.parse(buffer.toString()) : null;
      });
      break;
    default:
      break;
  }

  // Insert payloads are compact, while query/search payloads may already be
  // row-dense. Support both representations without shifting valid values.
  if (
    item.valid_data &&
    item.valid_data.length &&
    !item.valid_data.every(Boolean)
  ) {
    const isRowDense = field_data.length === item.valid_data.length;
    let physicalIndex = 0;
    field_data = item.valid_data.map((valid: boolean, logicalIndex: number) =>
      valid ? field_data[isRowDense ? logicalIndex : physicalIndex++] : null
    );
  }

  return field_data;
};

/**
 * Processes struct arrays data from gRPC response format
 * @param item - The struct arrays field item from gRPC response
 * @returns Processed struct arrays data as array of objects
 */
export const processStructArraysData = (item: any): any => {
  const structArrays = item.struct_arrays;
  const fields = structArrays.fields;

  // Process each field using the existing processScalarData function
  const processedFields = fields.map((field: any) => {
    return {
      fieldName: field.field_name,
      fieldData: field.scalars
        ? processScalarData(field)
        : processVectorData(field),
    };
  });

  // Get the number of rows from the first processed field
  const rowCount =
    item.valid_data?.length || processedFields[0].fieldData.length;

  // Initialize result array
  const result = [];

  // Process each row
  for (let rowIndex = 0; rowIndex < rowCount; rowIndex++) {
    if (item.valid_data?.length && !item.valid_data[rowIndex]) {
      result.push(null);
      continue;
    }

    // Get the length of arrays in this row (assuming all fields have same array length)
    const firstFieldArray = processedFields[0].fieldData[rowIndex];
    if (firstFieldArray === null || typeof firstFieldArray === 'undefined') {
      result.push(null);
      continue;
    }
    const arrayLength = firstFieldArray.length;

    // Create an array of struct objects for this row
    const rowArray = [];
    for (let arrayIndex = 0; arrayIndex < arrayLength; arrayIndex++) {
      const structObject: any = {};

      // Process each field in the struct
      processedFields.forEach(
        ({ fieldName, fieldData }: { fieldName: string; fieldData: any[] }) => {
          const fieldArray = fieldData[rowIndex];
          structObject[fieldName] = fieldArray[arrayIndex];
        }
      );

      rowArray.push(structObject);
    }

    result.push(rowArray);
  }

  return result;
};

/**
 * create a data map for each fields, resolve grpc data format
 * If the field is a vector, split the data into chunks of the appropriate size.
 * If the field is a scalar, decode the JSON/array data if necessary.
 */
export const buildFieldDataMap = (
  fields_data: any[],
  transformers?: OutputTransformers
) => {
  const fieldsDataMap = new Map<string, RowData[]>();

  fields_data.forEach((item, i) => {
    // field data
    let field_data: any;

    // parse data based on field type
    if (item.vectors) {
      field_data = processVectorData(item, transformers);
    } else if (item.scalars) {
      field_data = processScalarData(item);
    } else if (item.struct_arrays) {
      field_data = processStructArraysData(item);
    }

    // Add the parsed data to the fieldsDataMap
    fieldsDataMap.set(item.field_name, field_data);
  });

  return fieldsDataMap;
};

/**
 * Drops nulls from `values`, returning the compact values and, for a nullable
 * level, the validity of each position. Throws on a null at a non-nullable level.
 */
const compactArrayValues = (
  values: any,
  nullable: boolean,
  name: string
): { values: any[]; validData: boolean[] } => {
  if (!Array.isArray(values)) {
    throw new Error(`Array field ${name} expects an array`);
  }
  const validData = values.map(v => v !== null && typeof v !== 'undefined');
  if (!nullable && !validData.every(Boolean)) {
    throw new Error(`Array field ${name} does not allow null elements`);
  }
  return {
    values: values.filter((_, i) => validData[i]),
    validData: nullable ? validData : [],
  };
};

/**
 * Encodes one row of a typed (nested) array as a gRPC `ScalarField`,
 * following `schema` (a `TypeSchema` from describeCollection).
 *
 * For an Array sub-field of a struct field, `schema` is the sub-field's
 * `type_schema` and `values` holds one array per struct element:
 * `[['a', 'b'], []]` becomes
 * `{ array_data: { element_type: VarChar, data: [{ string_data: ['a', 'b'] }, { string_data: [] }] } }`.
 *
 * @param values - The row's values
 * @param schema - The TypeSchema describing `values`
 * @param name - The field name, for error messages
 * @returns The `ScalarField` payload
 */
export const encodeTypedArrayNode = (
  values: any,
  schema: TypeSchema,
  name: string
): Record<string, any> => {
  const element = schema.array_element;
  if (!element) {
    throw new Error(`Array field ${name} has no element type`);
  }
  const compact = compactArrayValues(values, !!element.nullable, name);

  if (typeof element.leaf_type !== 'undefined' && !element.array_element) {
    const leafType = convertToDataType(element.leaf_type);
    const leafKey =
      leafType === DataType.Timestamptz ? 'string_data' : getDataKey(leafType);
    return {
      [leafKey]: { data: compact.values },
      valid_data: compact.validData,
    };
  }

  const elementLeafType = element.array_element?.leaf_type;
  return {
    array_data: {
      element_type:
        typeof elementLeafType !== 'undefined'
          ? convertToDataType(elementLeafType)
          : DataType.Array,
      data: compact.values.map(v => encodeTypedArrayNode(v, element, name)),
    },
    valid_data: compact.validData,
  };
};

/**
 * Builds the field data for a given row and column.
 *
 * @param {RowData} rowData - The data for the row.
 * @param {Field} column - The column information.
 * @returns {FieldData} The field data for the row and column.
 */
export const buildFieldData = (
  rowData: RowData,
  field: _Field,
  transformers?: InsertTransformers,
  rowIndex?: number,
  preserveMissingStructFields = false
): FieldData => {
  const { type, elementType, name, fieldMap } = field;
  const isFloat32 = Array.isArray(rowData[name]);

  switch (type) {
    case DataType.BinaryVector:
    case DataType.FloatVector:
    case DataType.Int8Vector:
      return rowData[name];
    case DataType.BFloat16Vector:
      const bf16Transformer =
        transformers?.[DataType.BFloat16Vector] || f32ArrayToBf16Bytes;
      return isFloat32
        ? bf16Transformer(rowData[name] as BFloat16Vector)
        : rowData[name];
    case DataType.Float16Vector:
      const f16Transformer =
        transformers?.[DataType.Float16Vector] || f32ArrayToF16Bytes;
      return isFloat32
        ? f16Transformer(rowData[name] as Float16Vector)
        : rowData[name];
    case DataType.JSON:
      return rowData[name] === null || typeof rowData[name] === 'undefined'
        ? undefined
        : Buffer.from(JSON.stringify(rowData[name]));

    case DataType.ArrayOfVector:
      switch (elementType) {
        case DataType.BFloat16Vector:
          const bf16Transformer =
            transformers?.[DataType.BFloat16Vector] || f32ArrayToBf16Bytes;
          return isFloat32
            ? bf16Transformer(rowData[name] as BFloat16Vector)
            : rowData[name];
        case DataType.Float16Vector:
          const f16Transformer =
            transformers?.[DataType.Float16Vector] || f32ArrayToF16Bytes;
          return isFloat32
            ? f16Transformer(rowData[name] as Float16Vector)
            : rowData[name];
        default:
          return rowData[name];
      }

    case DataType.Array:
      const elementField = { ...field, type: elementType!, fieldMap: fieldMap };

      // Special handling for struct types
      if (elementType == DataType.Struct) {
        if (rowData[name] === null || typeof rowData[name] === 'undefined') {
          fieldMap.forEach(structField => {
            structField.data[rowIndex!] = undefined;
          });
          return undefined;
        }

        if ((rowData[name] as Struct[]).length === 0) {
          fieldMap.forEach(structField => {
            structField.data[rowIndex!] = [];
          });
          return rowData[name];
        }

        // Process each struct element as if it were fields_data
        (rowData[name] as Struct[]).forEach((structElement, elementIndex) => {
          // get field names
          const fieldNames = Object.keys(structElement);
          // Missing nullable children still occupy a position in the struct row.
          // PATH_REPLACE carries only supplied children, so leave those operands sparse.
          if (!preserveMissingStructFields) {
            fieldMap.forEach((child, childName) => {
              if (
                (child.elementNullable ||
                  child.typeSchema?.array_element?.nullable) &&
                !fieldNames.includes(childName)
              ) {
                fieldNames.push(childName);
              }
            });
          }

          // loop through each field name
          fieldNames.forEach(fieldName => {
            const structField = fieldMap.get(fieldName);

            if (!structField) {
              throw new Error(
                `${ERROR_REASONS.INSERT_CHECK_WRONG_FIELD} in struct at index ${elementIndex}`
              );
            }

            // Build field data for the struct field
            const fieldData = buildFieldData(
              { [fieldName]: structElement[fieldName] },
              structField,
              transformers,
              rowIndex
            );

            const dataArray = structField.data[rowIndex!] || [];
            structField.data[rowIndex!] = dataArray;

            if (
              structField.type === DataType.ArrayOfVector &&
              structField.elementNullable
            ) {
              (dataArray as FieldData[]).push(fieldData);
            } else if (VectorDataTypes.includes(structField.type)) {
              (dataArray as FieldData[]).push(
                ...(Array.isArray(fieldData) ? fieldData : [fieldData])
              );
            } else if (
              structField.type === DataType.ArrayOfVector &&
              (structField.elementType === DataType.FloatVector ||
                structField.elementType === DataType.BinaryVector)
            ) {
              (dataArray as FieldData[]).push(
                ...(Array.isArray(fieldData) ? fieldData : [fieldData])
              );
            } else if (
              structField.type === DataType.ArrayOfVector &&
              VectorDataTypes.includes(structField.elementType!)
            ) {
              (dataArray as FieldData[]).push(fieldData);
            } else {
              (dataArray as FieldData[]).push(fieldData);
            }
          });
        });
        // Return the original data for Array of Struct
        return rowData[name];
      } else if (field.typeSchema) {
        // Typed struct child: keep its scalar or Array value as-is; per-element
        // validity is encoded per row in buildColumnData.
        return rowData[name];
      } else {
        // Regular array field
        return rowData[name] === null
          ? undefined
          : buildFieldData(rowData, elementField, transformers, rowIndex);
      }

    default:
      return rowData[name] === null ? undefined : rowData[name];
  }
};
