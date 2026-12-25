import { Float16Array } from '@petamoriken/float16';
import {
  FloatVector,
  BinaryVector,
  SparseFloatVector,
  Int8Vector,
  Float16Vector,
  SparseVectorCSR,
  SparseVectorCOO,
  BFloat16Vector,
  SparseVectorArray,
  FieldSchema,
  PlaceholderType,
  SearchData,
  PlaceholderType as PlaceholderTypeEnum,
} from '..';

/**
 * Converts a float vector into bytes format.
 *
 * @param {FloatVector} array - The float vector to convert.
 * @returns {Buffer} Bytes representing the float vector.
 */
export const f32ArrayToF32Bytes = (array: FloatVector) => {
  // create array buffer
  const a = new Float32Array(array);
  // need return bytes to milvus proto
  return Buffer.from(a.buffer);
};

/**
 * Converts a binary vector into bytes format.
 *
 * @param {BinaryVector} array - The binary vector to convert.
 * @returns {Buffer} Bytes representing the binary vector.
 */
export const f32ArrayToBinaryBytes = (array: BinaryVector) => {
  const a = new Uint8Array(array);
  // need return bytes to milvus proto
  return Buffer.from(a.buffer);
};

/**
 * Converts a float16 vector into bytes format.
 *
 * @param {Float16Vector} array - The float16 vector(f32 format) to convert.
 * @returns {Buffer} Bytes representing the float16 vector.
 */
export const f32ArrayToF16Bytes = (array: Float16Vector) => {
  const float16Bytes = new Float16Array(array);
  return Buffer.from(float16Bytes.buffer) as Uint8Array;
};

/**
 * Convert float16 bytes to float32 array.
 * @param {Uint8Array} f16Bytes - The float16 bytes to convert.
 * @returns {Array} The float32 array.
 */
export const f16BytesToF32Array = (f16Bytes: Uint8Array) => {
  const buffer = new ArrayBuffer(f16Bytes.length);
  const view = new Uint8Array(buffer);
  view.set(f16Bytes);

  const f16Array = new Float16Array(buffer);
  return Array.from(f16Array);
};

/**
 *  Convert float32 array to BFloat16 bytes, not a real conversion, just take the last 2 bytes of float32.
 * @param {BFloat16Vector} array - The float32 array to convert.
 * @returns {Buffer} The BFloat16 bytes.
 */
export const f32ArrayToBf16Bytes = (array: BFloat16Vector) => {
  const totalBytesNeeded = array.length * 2; // 2 bytes per float32
  const buffer = new ArrayBuffer(totalBytesNeeded);
  const bfloatView = new Uint8Array(buffer);

  let byteIndex = 0;
  array.forEach(float32 => {
    const floatBuffer = new ArrayBuffer(4);
    const floatView = new Float32Array(floatBuffer);
    const bfloatViewSingle = new Uint8Array(floatBuffer);

    floatView[0] = float32;
    bfloatView.set(bfloatViewSingle.subarray(2, 4), byteIndex);
    byteIndex += 2;
  });

  return Buffer.from(bfloatView) as Uint8Array;
};

/**
 * Convert BFloat16 bytes to Float32 array.
 * @param {Uint8Array} bf16Bytes - The BFloat16 bytes to convert.
 * @returns {Array} The Float32 array.
 */
export const bf16BytesToF32Array = (bf16Bytes: Uint8Array) => {
  const float32Array: number[] = [];
  const totalFloats = bf16Bytes.length / 2;

  for (let i = 0; i < totalFloats; i++) {
    const floatBuffer = new ArrayBuffer(4);
    const floatView = new Float32Array(floatBuffer);
    const bfloatView = new Uint8Array(floatBuffer);

    bfloatView.set(bf16Bytes.subarray(i * 2, i * 2 + 2), 2);
    float32Array.push(floatView[0]);
  }

  return float32Array;
};

/**
 * Get SparseVector type.
 * @param {SparseFloatVector} vector - The sparse float vector to convert.
 *
 * @returns string, 'array' | 'coo' | 'csr' | 'dict'
 */
export const getSparseFloatVectorType = (
  vector: SparseFloatVector
): 'array' | 'coo' | 'csr' | 'dict' | 'unknown' => {
  if (Array.isArray(vector)) {
    if (vector.length === 0) {
      return 'array';
    }
    if (typeof vector[0] === 'number' || typeof vector[0] === 'undefined') {
      return 'array';
    } else if (
      (vector as SparseVectorCOO).every(
        item => typeof item === 'object' && 'index' in item && 'value' in item
      )
    ) {
      return 'coo';
    } else {
      return 'unknown';
    }
  } else if (
    typeof vector === 'object' &&
    'indices' in vector &&
    'values' in vector
  ) {
    return 'csr';
  } else if (
    typeof vector === 'object' &&
    Object.keys(vector).every(key => typeof vector[key] === 'number')
  ) {
    return 'dict';
  } else {
    return 'unknown';
  }
};

/**
 * Converts a sparse float vector into bytes format.
 *
 * @param {SparseFloatVector} data - The sparse float vector to convert, support 'array' | 'coo' | 'csr' | 'dict'.
 *
 * @returns {Uint8Array} Bytes representing the sparse float vector.
 * @throws {Error} If the length of indices and values is not the same, or if the index is not within the valid range, or if the value is NaN.
 */
export const sparseToBytes = (data: SparseFloatVector): Uint8Array => {
  // detect the format of the sparse vector
  const type = getSparseFloatVectorType(data);

  let indices: number[] = [];
  let values: number[] = [];

  switch (type) {
    case 'array':
      for (let i = 0; i < (data as SparseVectorArray).length; i++) {
        const element = (data as SparseVectorArray)[i];
        if (element !== undefined && !isNaN(element)) {
          indices.push(i);
          values.push(element);
        }
      }
      break;
    case 'coo':
      indices = Object.values(
        (data as SparseVectorCOO).map((item: any) => item.index)
      );
      values = Object.values(
        (data as SparseVectorCOO).map((item: any) => item.value)
      );
      break;
    case 'csr':
      indices = (data as SparseVectorCSR).indices;
      values = (data as SparseVectorCSR).values;
      break;
    case 'dict':
      indices = Object.keys(data).map(Number);
      values = Object.values(data);
      break;
  }

  if (indices.length !== values.length) {
    throw new Error(
      'Sparse vector indices and values must have the same length'
    );
  }

  // create a buffer to store the bytes
  const bytes = new Uint8Array(8 * indices.length);

  // loop through the indices and values and add them to the buffer
  for (let i = 0; i < indices.length; i++) {
    const index = indices[i];
    const value = values[i];
    if (!(index >= 0 && index < Math.pow(2, 32) - 1)) {
      throw new Error(
        `Sparse vector index must be positive and less than 2^32-1: ${index}`
      );
    }

    const indexBytes = new Uint32Array([index]);
    const valueBytes = new Float32Array([value]);
    bytes.set(new Uint8Array(indexBytes.buffer), i * 8);
    bytes.set(new Uint8Array(valueBytes.buffer), i * 8 + 4);
  }
  return bytes;
};

/**
 * Converts an array of sparse float vectors into an array of bytes format.
 *
 * @param {SparseFloatVector[]} data - The array of sparse float vectors to convert.
 *
 * @returns {Uint8Array[]} An array of bytes representing the sparse float vectors.
 */
export const sparseRowsToBytes = (data: SparseFloatVector[]): Uint8Array[] => {
  const result: Uint8Array[] = [];
  for (const row of data) {
    result.push(sparseToBytes(row));
  }
  return result;
};

/**
 * Convert Int8Array to int8 bytes
 * @param {Int8Vector} number of array or Int8Array.
 * @returns {Bytes} The Int8 bytes.
 */
export const f32ArrayToInt8Bytes = (array: Int8Vector) => {
  // if array is Int8Array, return it directly
  // (respect byteOffset/byteLength: it may be a view, e.g. from subarray())
  if (array instanceof Int8Array) {
    return Buffer.from(array.buffer, array.byteOffset, array.byteLength);
  }

  const int8Array = new Int8Array(array.length);
  for (let i = 0; i < array.length; i++) {
    int8Array[i] = Math.round(array[i]);
  }
  return Buffer.from(int8Array.buffer);
};

/**
 * Convert int8 vector to bytes
 * @param {Int8Vector} array - The Int8 vector to convert.
 * @returns {Buffer} The Int8 bytes.
 */
export const int8VectorRowsToBytes = (data: Int8Vector[]): Buffer => {
  const result: Uint8Array[] = [];
  for (const row of data) {
    result.push(f32ArrayToInt8Bytes(row) as Uint8Array);
  }
  return Buffer.concat(result);
};

/**
 * Parses the provided buffer data into a sparse row representation.
 *
 * @param {Buffer} bufferData - The buffer data to parse.
 *
 * @returns {SparseFloatVector} The parsed sparse float vectors.
 */
export const bytesToSparseRow = (bufferData: Buffer): SparseFloatVector => {
  const result: SparseFloatVector = {};
  for (let i = 0; i < bufferData.length; i += 8) {
    const key: string = bufferData.readUInt32LE(i).toString();
    const value: number = bufferData.readFloatLE(i + 4);
    if (value) {
      result[key] = value;
    }
  }
  return result;
};

// Preserve the public helper's protobufjs.Root input without requiring
// consumers to install protobufjs directly to resolve the SDK declarations.
type PlaceholderEncoder =
  | ((payload: object) => Uint8Array)
  | {
      lookupType(name: string): {
        create(payload: object): object;
        encode(message: object): { finish(): Uint8Array };
      };
    };

/**
 * This function builds a placeholder group in bytes format for Milvus.
 *
 * @param milvusProto - PlaceholderGroup serializer or a protobufjs root.
 * @param {[SearchData] | SearchData[]} data - An array of search vectors.
 * @param {DataType} vectorDataType - The data type of the vectors.
 *
 * @returns {Uint8Array} The placeholder group in bytes format.
 */
export const buildPlaceholderGroupBytes = (
  milvusProto: PlaceholderEncoder,
  data: [SearchData] | SearchData[],
  field: FieldSchema,
  placeholderType?: PlaceholderTypeEnum
) => {
  const { is_function_output } = field as any;
  const _placeholderType = placeholderType || (field as any)._placeholderType;
  let bytes;

  if (is_function_output) {
    // parse text to bytes
    bytes = data.map(d => new TextEncoder().encode(String(d)));
  } else {
    // parse vectors to bytes
    switch (_placeholderType) {
      case PlaceholderType.FloatVector:
      case PlaceholderType.EmbListFloatVector:
        bytes = data.map(v => f32ArrayToF32Bytes(v as FloatVector));
        break;

      case PlaceholderType.BinaryVector:
      case PlaceholderType.EmbListBinaryVector:
        bytes = data.map(v => f32ArrayToBinaryBytes(v as BinaryVector));
        break;

      case PlaceholderType.BFloat16Vector:
      case PlaceholderType.EmbListBFloat16Vector:
        bytes = data.map(v =>
          Array.isArray(v) ? f32ArrayToBf16Bytes(v as BFloat16Vector) : v
        );
        break;

      case PlaceholderType.Float16Vector:
      case PlaceholderType.EmbListFloat16Vector:
        bytes = data.map(v =>
          Array.isArray(v) ? f32ArrayToF16Bytes(v as Float16Vector) : v
        );
        break;

      case PlaceholderType.Int8Vector:
      case PlaceholderType.EmbListInt8Vector:
        bytes = data.map(v =>
          Array.isArray(v) ? f32ArrayToInt8Bytes(v as Int8Vector) : v
        );
        break;

      case PlaceholderType.SparseFloatVector:
        bytes = data.map(v => sparseToBytes(v as SparseFloatVector));
        break;

      case PlaceholderType.EmbListSparseFloatVector:
        throw new Error('Sparse embedding list search is not supported');
    }
  }

  const payload = {
    placeholders: [{ tag: '$0', type: _placeholderType, values: bytes }],
  };
  if (typeof milvusProto === 'function') return milvusProto(payload);

  const group = milvusProto.lookupType('milvus.proto.common.PlaceholderGroup');
  return group.encode(group.create(payload)).finish();
};
