# SDK performance benchmarks

Use Node.js 22 and the locked dependencies. From the repository root, run

```sh
npm run build
node benchmarks/sdk-performance.cjs
```

Pass a different build directory as the first argument to run the same benchmark against a baseline. Each build must have access to its dependencies. Alternate builds on an idle machine and use the same Node version.

Import time excludes Node startup. Each of nine fresh processes measures the SDK import and the change in retained JS heap after forced GC. The module count includes transitive dependencies. The reported values are medians.

The remaining measurements use one warm process with 11 timed samples per operation. Each sample covers a batch of 128 vectors with 768 components, 128 CSR rows with 128 entries each, or a mock Query response with 4,096 rows and 24 scalar columns. The query includes the public SDK call and row assembly. The mock bypasses the network, server and gRPC serialization.

Use `node --expose-gc benchmarks/proto-loader.cjs` for client construction and per-client memory. Measure real RPC latency separately against a fixed Milvus version, keeping the index, batch size, consistency, result fields and logging level identical across builds. Leaving `output_fields` unset on Search requests all fields, including vectors.
