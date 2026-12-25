// npm run build && node benchmarks/sdk-performance.cjs [path/to/dist]
// Local CPU and startup costs only. No server or network connection required.
const { execFileSync } = require('node:child_process');
const { resolve } = require('node:path');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const dist = resolve(process.argv[2] || 'dist');
const entry = resolve(dist, 'milvus');
const median = values =>
  values.sort((a, b) => a - b)[Math.floor(values.length / 2)];

function measureImport() {
  global.gc();
  const heap = process.memoryUsage().heapUsed;
  const start = performance.now();
  require(entry);
  const importMs = performance.now() - start;
  global.gc();
  return {
    importMs,
    heapMiB: (process.memoryUsage().heapUsed - heap) / 1048576,
    modules: Object.keys(require.cache).length,
  };
}

async function measure(run, verify) {
  verify(await run());
  for (let i = 0; i < 3; i++) await run();
  const samples = [];
  for (let i = 0; i < 11; i++) {
    const start = performance.now();
    const result = await run();
    samples.push(performance.now() - start);
    verify(result);
  }
  return median(samples);
}

async function main() {
  const imports = Array.from({ length: 9 }, () =>
    JSON.parse(
      execFileSync(
        process.execPath,
        ['--expose-gc', __filename, dist, '--import-only'],
        { encoding: 'utf8' }
      )
    )
  );
  const sdk = require(entry);
  const rows = Array.from({ length: 128 }, (_, i) =>
    Array.from({ length: 768 }, (_, j) => Math.sin(i * 768 + j))
  );
  const bytes = rows.map(sdk.f32ArrayToBf16Bytes);
  const sparse = rows.map(row => ({
    indices: Array.from({ length: 128 }, (_, i) => i * 5),
    values: row.slice(0, 128),
  }));
  const vectors = {
    data: 'float_vector',
    dim: 768,
    float_vector: { data: rows.flat() },
  };
  const fields_data = Array.from({ length: 24 }, (_, i) => ({
    field_name: 'field' + i,
    scalars: {
      data: 'int_data',
      int_data: { data: Array.from({ length: 4096 }, (_, j) => i + j) },
    },
  }));
  const client = new sdk.MilvusClient({
    address: 'localhost:19530',
    __SKIP_CONNECT__: true,
    pool: { min: 0, max: 1 },
  });
  const pool = client.channelPool;
  const rpc = {
    Query(_req, _opts, done) {
      done(null, {
        status: { error_code: sdk.ErrorCode.SUCCESS },
        fields_data,
      });
    },
  };
  client.channelPool = { acquire: async () => rpc, release() {} };
  try {
    const timings = {
      encodeBf16Ms: await measure(
        () => rows.map(sdk.f32ArrayToBf16Bytes),
        result => assert.equal(result[127].length, 1536)
      ),
      decodeBf16Ms: await measure(
        () => bytes.map(sdk.bf16BytesToF32Array),
        result => assert.equal(result[127].length, 768)
      ),
      encodeCsrMs: await measure(
        () => sdk.sparseRowsToBytes(sparse),
        result => assert.equal(result[127].length, 1024)
      ),
      splitFloatMs: await measure(
        () => sdk.processVectorData({ vectors }),
        result => assert.equal(result[127][767], rows[127][767])
      ),
      mockQueryMs: await measure(
        () => client.query({ collection_name: 'bench', filter: 'id >= 0' }),
        result => assert.equal(result.data[4095].field23, 4118)
      ),
    };
    console.log(
      JSON.stringify(
        {
          node: process.version,
          importMs: median(imports.map(x => x.importMs)),
          retainedHeapMiB: median(imports.map(x => x.heapMiB)),
          modules: median(imports.map(x => x.modules)),
          ...timings,
        },
        null,
        2
      )
    );
  } finally {
    client.channelPool = pool;
    await client.closeConnection();
  }
}
if (process.argv[3] === '--import-only') {
  console.log(JSON.stringify(measureImport()));
} else {
  main().catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
