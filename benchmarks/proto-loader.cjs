// npm run build && node --expose-gc benchmarks/proto-loader.cjs [path/to/dist]
// Measures local work only. No channels are opened and no server is required.
const { resolve } = require('node:path');
const { performance } = require('node:perf_hooks');
const { MilvusClient, DataType, ErrorCode } = require(
  resolve(process.argv[2] || 'dist', 'milvus')
);
const config = {
  address: '127.0.0.1:19530',
  __SKIP_CONNECT__: true,
  pool: { min: 0, max: 1 },
};
const makeClient = () => new MilvusClient({ ...config });
const median = values =>
  values.sort((a, b) => a - b)[Math.floor(values.length / 2)];

async function measure(fn) {
  for (let i = 0; i < 1000; i++) await fn();
  const samples = [];
  for (let i = 0; i < 9; i++) {
    const start = performance.now();
    for (let j = 0; j < 2000; j++) await fn();
    samples.push(((performance.now() - start) * 1000) / 2000);
  }
  return median(samples);
}

async function main() {
  if (!global.gc) throw new Error('Run node with --expose-gc');
  const start = performance.now();
  const client = makeClient();
  const firstMs = performance.now() - start;
  for (let i = 0; i < 4; i++) await makeClient().closeConnection();
  global.gc();
  const heap = process.memoryUsage().heapUsed;
  const clients = [],
    times = [];
  for (let i = 0; i < 15; i++) {
    const t = performance.now();
    clients.push(makeClient());
    times.push(performance.now() - t);
  }
  global.gc();
  const heapKiB =
    (process.memoryUsage().heapUsed - heap) / clients.length / 1024;
  for (const c of clients) await c.closeConnection();

  const status = { error_code: ErrorCode.SUCCESS, reason: '' };
  const collection_name = 'bench';
  const fields = [
    { name: 'id', data_type: DataType.Int64, is_primary_key: true },
    { name: 'v', data_type: DataType.FloatVector, dim: 128 },
  ];
  const vector = {
    name: 'v',
    data_type: 'FloatVector',
    dataType: DataType.FloatVector,
    type_params: [{ key: 'dim', value: '128' }],
    index_params: [],
  };
  const info = {
    status,
    collection_name,
    schema: {
      fields: [
        { ...fields[0], data_type: 'Int64', dataType: DataType.Int64 },
        vector,
      ],
    },
    anns_fields: { v: vector },
  };
  const search = { collection_name, data: [Array(128).fill(0.125)], limit: 10 };
  const rpc = {
    CreateCollection(req, opts, done) {
      if (!req.schema.length) throw Error('Missing schema');
      done(null, status);
    },
    Search(req, opts, done) {
      if (!req.placeholder_group.length) throw Error('Missing vectors');
      done(null, { status, results: { scores: [] } });
    },
  };
  const pool = client.channelPool;
  client.channelPool = { acquire: async () => rpc, release() {} };
  client.describeCollection = async () => info;
  const createUs = await measure(() =>
    client.createCollection({ collection_name, fields })
  );
  const searchUs = await measure(() => client.search(search));
  client.channelPool = pool;
  await client.closeConnection();
  console.log(
    JSON.stringify({
      firstMs,
      constructorMs: median(times),
      heapKiB,
      createUs,
      searchUs,
    })
  );
}
main().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
