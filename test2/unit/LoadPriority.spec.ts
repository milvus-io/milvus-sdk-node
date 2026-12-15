import {
  sendUnaryData,
  Server,
  ServerCredentials,
  ServerUnaryCall,
} from '@grpc/grpc-js';
import {
  ErrorCode,
  getGRPCService,
  GetLoadingProgressReq,
  GetLoadingProgressResponse,
  LoadCollectionReq,
  LoadPartitionsReq,
  LOADER_OPTIONS,
  MilvusClient,
  ResStatus,
} from '../../milvus';

const Service = getGRPCService(
  { serviceName: 'milvus.proto.milvus.MilvusService' },
  { ...LOADER_OPTIONS, defaults: false }
);
const loadCollection = jest.fn();
const loadPartitions = jest.fn();
const getLoadingProgress = jest.fn();
const server = new Server();
let client: MilvusClient;
const success: ResStatus = {
  error_code: ErrorCode.SUCCESS,
  reason: '',
  extra_info: {},
  retriable: false,
  detail: '',
};

beforeAll(async () => {
  server.addService(Service.service, {
    LoadCollection(
      call: ServerUnaryCall<LoadCollectionReq, ResStatus>,
      callback: sendUnaryData<ResStatus>
    ) {
      loadCollection(call.request);
      callback(null, success);
    },
    LoadPartitions(
      call: ServerUnaryCall<LoadPartitionsReq, ResStatus>,
      callback: sendUnaryData<ResStatus>
    ) {
      loadPartitions(call.request);
      callback(null, success);
    },
    GetLoadingProgress(
      call: ServerUnaryCall<GetLoadingProgressReq, GetLoadingProgressResponse>,
      callback: sendUnaryData<GetLoadingProgressResponse>
    ) {
      getLoadingProgress(call.request);
      callback(null, {
        status: success,
        progress: '100',
      });
    },
  });
  const port = await new Promise<number>((resolve, reject) => {
    server.bindAsync(
      '127.0.0.1:0',
      ServerCredentials.createInsecure(),
      (error, boundPort) => (error ? reject(error) : resolve(boundPort))
    );
  });
  client = new MilvusClient({
    address: `127.0.0.1:${port}`,
    __SKIP_CONNECT__: true,
  });
});

afterAll(async () => {
  await client?.closeConnection();
  server.forceShutdown();
});

beforeEach(() => {
  loadCollection.mockClear();
  loadPartitions.mockClear();
  getLoadingProgress.mockClear();
});

const collection = {
  collection_name: 'books',
  db_name: 'library',
  replica_number: 2,
  resource_groups: ['reading_room'],
};
const partition = { ...collection, partition_names: ['fiction'] };

describe.each([
  ['loadCollectionAsync', collection, loadCollection, null],
  ['loadCollection', collection, loadCollection, {}],
  ['loadCollectionSync', collection, loadCollection, {}],
  ['loadPartitions', partition, loadPartitions, null],
  [
    'loadPartitionsSync',
    partition,
    loadPartitions,
    { partition_names: partition.partition_names },
  ],
] as const)('%s load priority', (method, request, send, progress) => {
  // Each table row pairs a method with its own request shape.
  const load = (input: LoadCollectionReq | LoadPartitionsReq) =>
    client[method](input as LoadCollectionReq & LoadPartitionsReq);

  it.each(['low', 'high'] as const)(
    'serializes %s priority, preserving options and the caller input',
    async priority => {
      const load_params = Object.freeze({
        load_priority: priority === 'low' ? 'high' : 'low',
        other: 'value',
      });
      const input = Object.freeze({ ...request, priority, load_params });

      await expect(load(input)).resolves.toMatchObject({
        error_code: ErrorCode.SUCCESS,
      });
      expect(send).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledWith({
        ...request,
        load_params: { load_priority: priority, other: 'value' },
      });
      expect(input.load_params).toBe(load_params);

      if (progress) {
        expect(getLoadingProgress).toHaveBeenCalledWith({
          collection_name: collection.collection_name,
          db_name: collection.db_name,
          ...progress,
        });
      } else {
        expect(getLoadingProgress).not.toHaveBeenCalled();
      }
    }
  );

  it('omits load_params when priority is absent', async () => {
    await load(request);
    expect(send).toHaveBeenCalledWith(request);
  });

  it('creates load_params for priority alone', async () => {
    await load({ ...request, priority: 'low' });
    expect(send).toHaveBeenCalledWith({
      ...request,
      load_params: { load_priority: 'low' },
    });
  });

  it('forwards legacy raw parameters when priority is absent', async () => {
    const input = {
      ...request,
      load_params: { load_priority: 'legacy', other: 'value' },
    };
    await load(input);
    expect(send).toHaveBeenCalledWith(input);
  });

  it.each(['urgent', 'LOW', '', null, 0])(
    'rejects invalid priority %p before sending the request',
    async value => {
      // JavaScript consumers can pass values outside the TypeScript union.
      await expect(
        load({
          ...request,
          priority: value as LoadCollectionReq['priority'],
        })
      ).rejects.toThrow("priority must be 'low' or 'high'");
      expect(send).not.toHaveBeenCalled();
    }
  );
});
