import Protobuf from 'protobufjs';
import fs from 'fs';
import path from 'path';
import * as loader from '@grpc/proto-loader';
import {
  buildPlaceholderGroupBytes,
  LOADER_OPTIONS,
  MilvusClient,
  PlaceholderType,
} from '../../milvus';
import { loadProtocol } from '../../milvus/grpc/Protocol';

const protoPath = path.resolve(__dirname, '../../proto/proto/milvus.proto');

it('keeps the bundled definition in sync with the pinned proto', () => {
  const root = new Protobuf.Root()
    .loadSync(protoPath, LOADER_OPTIONS)
    .resolveAll();
  const generated = path.resolve(
    __dirname,
    '../../milvus/proto-json/milvus.ts'
  );
  expect(fs.readFileSync(generated, 'utf8')).toBe(
    'export default ' + JSON.stringify(root.toJSON(), null, 2)
  );
});

it('loads one definition per client and isolates conversion options', async () => {
  const fromJSON = jest.spyOn(loader, 'fromJSON');
  const config = {
    address: 'localhost:19530',
    __SKIP_CONNECT__: true,
    pool: { min: 0, max: 1 },
  };
  const first = new MilvusClient(config);
  const second = new MilvusClient({
    ...config,
    loaderOptions: { longs: Number },
  });
  try {
    expect(fromJSON).toHaveBeenCalledTimes(2);
    expect(fromJSON.mock.calls.map(([, options]) => options?.longs)).toEqual([
      String,
      Number,
    ]);
  } finally {
    fromJSON.mockRestore();
    await Promise.all([first.closeConnection(), second.closeConnection()]);
  }
});

it('encodes the same vector bytes with the shared serializer and a caller-supplied root', () => {
  const protocol = loadProtocol(LOADER_OPTIONS);
  const root = Protobuf.loadSync(protoPath);
  const field = { _placeholderType: PlaceholderType.FloatVector } as any;
  const vectors = [
    [1, 2, 3],
    [-1, 0, 0.1],
  ];
  expect(
    buildPlaceholderGroupBytes(protocol.placeholderGroup, vectors, field)
  ).toEqual(buildPlaceholderGroupBytes(root, vectors, field));
});
