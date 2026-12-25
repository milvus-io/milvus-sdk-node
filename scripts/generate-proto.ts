// Register the same well-known Google descriptors used by the runtime loader.
import '@grpc/proto-loader';
import Protobuf from 'protobufjs';
import fs from 'fs';
import path from 'path';

// Keep generation independent of generated files and SDK initialization.
const root = new Protobuf.Root()
  .loadSync(path.resolve(__dirname, '../proto/proto/milvus.proto'), {
    keepCase: true,
  })
  .resolveAll();
const target = path.resolve(__dirname, '../milvus/proto-json/milvus.ts');
fs.writeFileSync(
  target,
  'export default ' + JSON.stringify(root.toJSON(), null, 2)
);
console.log(`Generated ${target}`);
