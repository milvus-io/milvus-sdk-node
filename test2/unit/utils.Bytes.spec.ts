import {
  bytesToSparseRow,
  sparseRowsToBytes,
  SparseFloatVector,
  sparseToBytes,
  getSparseFloatVectorType,
  f32ArrayToF16Bytes,
  f16BytesToF32Array,
  f32ArrayToBf16Bytes,
  bf16BytesToF32Array,
  f32ArrayToInt8Bytes,
  int8VectorRowsToBytes,
} from '../../milvus';

describe('Data <-> Bytes Test', () => {
  it('writes little-endian sparse pairs at the largest supported index', () => {
    const csr = { indices: [0, 0xfffffffe], values: [-0, -1.5] };
    expect(Buffer.from(sparseToBytes(csr)).toString('hex')).toBe(
      '0000000000000080feffffff0000c0bf'
    );
    expect(() =>
      sparseToBytes({ indices: [0xffffffff], values: [1] })
    ).toThrow();
  });

  it('truncates BF16 mantissas and preserves signed zero, infinities and NaN', () => {
    const values = [0, -0, 1.0078124, -2.5, Infinity, -Infinity, NaN];
    const bytes = f32ArrayToBf16Bytes(values);
    expect(Buffer.from(bytes.subarray(0, 12)).toString('hex')).toBe(
      '00000080803f20c0807f80ff'
    );
    const padded = new Uint8Array(bytes.length + 2);
    padded.set(bytes, 1);
    expect(bf16BytesToF32Array(padded.subarray(1, -1))).toEqual([
      0,
      -0,
      1,
      -2.5,
      Infinity,
      -Infinity,
      NaN,
    ]);
    expect(bf16BytesToF32Array(new Uint8Array([0x80]))).toEqual([2 ** -126]);
    expect(bf16BytesToF32Array(f32ArrayToBf16Bytes([]))).toEqual([]);
  });

  it('should throw error if index is negative or exceeds 2^32-1', () => {
    const invalidIndexData = {
      0: 1.5,
      4294967296: 2.7, // 2^32
    };
    expect(() => sparseToBytes(invalidIndexData)).toThrow();
  });

  it('should throw error if csr indices and values have different lengths', () => {
    const message =
      'Sparse vector indices and values must have the same length';
    expect(() => sparseToBytes({ indices: [1, 2, 3], values: [0.5] })).toThrow(
      message
    );
    expect(() =>
      sparseToBytes({ indices: [1], values: [0.5, 0.25, 0.75] })
    ).toThrow(message);
    expect(() => sparseToBytes({ indices: [], values: [0.5] })).toThrow(
      message
    );
    expect(() => sparseToBytes({ indices: [1], values: [] })).toThrow(message);
  });

  it('should convert csr with matching lengths and keep other shapes working', () => {
    const csr = sparseToBytes({ indices: [1, 2], values: [0.5, 0.25] });
    expect(csr.length).toBe(16);
    expect(bytesToSparseRow(Buffer.from(csr))).toEqual({ '1': 0.5, '2': 0.25 });
    expect(sparseToBytes({ indices: [], values: [] })).toEqual(
      new Uint8Array(0)
    );
    expect(sparseToBytes([0.5, 0.25])).toEqual(
      sparseToBytes({ 0: 0.5, 1: 0.25 })
    );
    expect(
      sparseToBytes([
        { index: 1, value: 0.5 },
        { index: 2, value: 0.25 },
      ])
    ).toEqual(csr);
  });

  it('should return empty Uint8Array if data is empty', () => {
    expect(sparseToBytes({})).toEqual(new Uint8Array(0));
  });

  it('Conversion is reversible', () => {
    const inputSparseRows = [
      { '12': 0.875, '17': 0.789, '19': 0.934 },
    ] as SparseFloatVector[];

    const bytesArray = sparseRowsToBytes(inputSparseRows);

    const outputSparseRow = bytesToSparseRow(Buffer.concat(bytesArray));

    const originKeys = Object.keys(inputSparseRows[0]);
    const originValues = Object.values(inputSparseRows[0]);
    const outputKeys = Object.keys(outputSparseRow);
    const outputValues = Object.values(outputSparseRow);

    expect(originKeys).toEqual(outputKeys);

    originValues.forEach((value, index) => {
      expect(value).toBeCloseTo(outputValues[index]);
    });
  });

  it('should return "array" if the input is an empty array', () => {
    const data: any[] = [];
    expect(getSparseFloatVectorType(data)).toEqual('array');
  });

  it('should return "dict" if the input is an object', () => {
    const data = { '12': 0.875, '17': 0.789, '19': 0.934 };
    expect(getSparseFloatVectorType(data)).toEqual('dict');
  });

  it('should return "csr" if the input is an object with "indices" and "values"', () => {
    const data = { indices: [12, 17, 19], values: [0.875, 0.789, 0.934] };
    expect(getSparseFloatVectorType(data)).toEqual('csr');
  });

  it('should return "array" if the input is an array', () => {
    const data = [0.875, 0.789, 0.934];
    expect(getSparseFloatVectorType(data)).toEqual('array');
  });

  it('should return "coo" if the input is an array of objects with "index" and "value"', () => {
    const data = [
      { index: 12, value: 0.875 },
      { index: 17, value: 0.789 },
      { index: 19, value: 0.934 },
    ];
    expect(getSparseFloatVectorType(data)).toEqual('coo');
  });

  it('should return "unknown" if the input is not recognized', () => {
    const data: any = 'invalid';
    expect(getSparseFloatVectorType(data)).toEqual('unknown');

    const data2: any = [
      [1, 2, 3],
      [4, 5, 6],
    ];
    expect(getSparseFloatVectorType(data2)).toEqual('unknown');
  });

  it('should transform f16b -> f32 and f32 -> f16b successfully', () => {
    const data = [0.123456789, -0.987654321, 3.14159265];
    const f16Bytes = f32ArrayToF16Bytes(data);
    const f32Array = f16BytesToF32Array(f16Bytes);

    expect(f32Array.length).toEqual(data.length);
    for (let i = 0; i < data.length; i++) {
      expect(data[i]).toBeCloseTo(f32Array[i], 2);
    }
  });

  it('should transform bf16b -> f32 and f32 -> bf16b successfully', () => {
    const data = [0.123456789, -0.987654321, 3.14159265];
    const bf16Bytes = f32ArrayToBf16Bytes(data);
    const f32Array = bf16BytesToF32Array(bf16Bytes);

    expect(f32Array.length).toEqual(data.length);
    for (let i = 0; i < data.length; i++) {
      expect(data[i]).toBeCloseTo(f32Array[i], 2);
    }
  });

  it(`should transform f32 -> int8array`, () => {
    const data = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    const int8Bytes = f32ArrayToInt8Bytes(data);
    const int8Array = Array.from(int8Bytes);
    expect(int8Array.length).toEqual(data.length);
    expect(int8Array).toEqual(data);

    const data2 = new Int8Array(data);
    const int8Bytes2 = f32ArrayToInt8Bytes(data2);

    expect(int8Bytes2).toEqual(Buffer.from(data2.buffer));
    const int8Array2 = Array.from(int8Bytes2);
    expect(int8Array2).toEqual(data);
  });

  it(`should only use the viewed bytes of an Int8Array (byteOffset/byteLength)`, () => {
    // 3 rows x dim 4, cut from one batch of quantized embeddings
    const batch = new Int8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    const row0 = batch.subarray(0, 4);
    const row1 = batch.subarray(4, 8);
    const row2 = batch.subarray(8, 12);

    expect(Array.from(f32ArrayToInt8Bytes(row0))).toEqual([1, 2, 3, 4]);
    expect(Array.from(f32ArrayToInt8Bytes(row1))).toEqual([5, 6, 7, 8]);
    expect(Array.from(f32ArrayToInt8Bytes(row2))).toEqual([9, 10, 11, 12]);

    // a view into the middle of a larger ArrayBuffer
    const ab = new ArrayBuffer(16);
    new Int8Array(ab).set([9, 9, 9, 9, -1, 2, -3, 4, 9, 9, 9, 9, 9, 9, 9, 9]);
    const bytes = f32ArrayToInt8Bytes(new Int8Array(ab, 4, 4));
    expect(bytes.length).toEqual(4);
    expect(Array.from(new Int8Array(bytes))).toEqual([-1, 2, -3, 4]);

    // a whole-buffer Int8Array is unchanged
    expect(Array.from(f32ArrayToInt8Bytes(new Int8Array([1, 2, 3])))).toEqual([
      1, 2, 3,
    ]);
  });

  it(`should concatenate Int8Array row views with int8VectorRowsToBytes`, () => {
    const batch = new Int8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    const rows = [
      batch.subarray(0, 4),
      batch.subarray(4, 8),
      batch.subarray(8, 12),
    ];
    const bytes = int8VectorRowsToBytes(rows);
    expect(bytes.length).toEqual(12);
    expect(Array.from(bytes)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);

    // mixed number[] and Int8Array view rows
    const mixed = int8VectorRowsToBytes([[1, 2, 3, 4], batch.subarray(4, 8)]);
    expect(Array.from(mixed)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });
});
