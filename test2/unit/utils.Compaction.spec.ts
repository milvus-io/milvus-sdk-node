import { expectSuccess } from '../support/assertions';
import {
  CompactionTaskState,
  CompactionType,
  ERROR_REASONS,
  ErrorCode,
  getGRPCService,
  LOADER_OPTIONS,
  MilvusClient,
  SegmentState,
} from '../../milvus';

const service = getGRPCService(
  { serviceName: 'milvus.proto.milvus.MilvusService' },
  LOADER_OPTIONS
).service;
const success = { error_code: ErrorCode.SUCCESS };
const largeId = '9007199254740993';

function mockRpc(method: string, response: object) {
  const client = new MilvusClient({
    address: 'localhost:19530',
    database: 'current_db',
    __SKIP_CONNECT__: true,
  });
  const {
    requestSerialize,
    requestDeserialize,
    responseSerialize,
    responseDeserialize,
  } = service[method];
  const requests: any[] = [];
  const rpc = jest.fn((request, ...args) => {
    requests.push(requestDeserialize(requestSerialize(request)));
    args[args.length - 1](
      null,
      responseDeserialize(responseSerialize(response))
    );
  });
  client.channelPool.acquire = jest.fn().mockResolvedValue({ [method]: rpc });
  client.channelPool.release = jest.fn();
  return { client, requests, rpc };
}

describe('utils/Compaction', () => {
  it('should forward advanced compaction params to ManualCompaction', async () => {
    const client = new MilvusClient({
      address: 'localhost:19530',
      __SKIP_CONNECT__: true,
    });

    let describeParams: any;
    let compactionParams: any;
    (client as any).channelPool = {
      acquire: jest.fn().mockResolvedValue({
        DescribeCollection: (params: any, _options: any, cb: any) => {
          describeParams = params;
          cb(null, {
            status: { error_code: ErrorCode.SUCCESS, reason: '' },
            collectionID: '100',
            schema: { fields: [], functions: [] },
            consistency_level: 'Bounded',
            properties: [],
            aliases: [],
            virtual_channel_names: [],
            physical_channel_names: [],
            start_positions: [],
          });
        },
        ManualCompaction: (params: any, _options: any, cb: any) => {
          compactionParams = params;
          cb(null, {
            status: { error_code: ErrorCode.SUCCESS, reason: '' },
            compactionID: '1',
            compactionPlanCount: 1,
          });
        },
      }),
      release: jest.fn(),
    };

    const res = await client.compact({
      collection_name: 'test_collection',
      db_name: 'test_db',
      timetravel: '123',
      majorCompaction: true,
      partition_id: '456',
      channel: 'by-dev-rootcoord-dml_0',
      segment_ids: [111, 222],
      l0Compaction: true,
      target_size: '536870912',
      timeout: 1000,
    });

    expectSuccess(res.status);
    expect(describeParams).toEqual({
      collection_name: 'test_collection',
      db_name: 'test_db',
      timeout: 1000,
    });
    expect(compactionParams).toEqual({
      collection_name: 'test_collection',
      db_name: 'test_db',
      collectionID: '100',
      timetravel: '123',
      majorCompaction: true,
      partition_id: '456',
      channel: 'by-dev-rootcoord-dml_0',
      segment_ids: [111, 222],
      l0Compaction: true,
      target_size: '536870912',
    });
    expect(compactionParams).not.toHaveProperty('timeout');
  });

  it('lists retained tasks by collection with database, deadline, and metadata', async () => {
    const task = {
      plan_id: largeId,
      trigger_id: '2',
      collection_id: '3',
      partition_id: '4',
      channel: 'dml-channel',
      type: CompactionType.Mix,
      state: CompactionTaskState.Failed,
      failure_reason: 'a failed compaction',
      sources: ['9007199254740995'],
      target: '9007199254740997',
      targets: ['9007199254740997', '9007199254740999'],
    };
    const { client, requests, rpc } = mockRpc('GetCompactionStateWithPlans', {
      status: success,
      state: 'Completed',
      mergeInfos: [task],
    });

    const startedAt = Date.now();
    const result = await client.listCompactionTasks({
      collection_name: 'records',
      db_name: 'explicit_db',
      timeout: 251,
      client_request_id: 'list-trace',
    });
    expectSuccess(result);
    expect(result.state).toBe('Completed');
    expect(result.mergeInfos).toEqual([task]);
    expect(requests[0]).toEqual({
      collection_name: 'records',
      db_name: 'explicit_db',
      collection_id: '0',
      compactionID: '0',
    });
    const [, metadata, { deadline }] = rpc.mock.calls[0];
    expect(metadata.get('client-request-id')).toEqual(['list-trace']);
    expect(deadline.getTime()).toBeGreaterThanOrEqual(startedAt + 251);
    expect(deadline.getTime()).toBeLessThanOrEqual(Date.now() + 251);
    await client.listCompactionTasks({ collection_name: 'records' });
    expect(requests[1].db_name).toBe('current_db');
  });

  it('keeps the by-ID selector even if extra collection fields are present', async () => {
    const { client, requests, rpc } = mockRpc('GetCompactionStateWithPlans', {
      status: success,
      mergeInfos: [{ sources: ['1'], target: '2' }],
    });
    const request = {
      compactionID: largeId,
      collection_name: 'ignored',
      db_name: 'ignored',
      collection_id: '3',
      'client-request-id': 'job-trace',
    };
    const result = await client.getCompactionStateWithPlans(request);
    expect(result.mergeInfos[0]).toMatchObject({ sources: ['1'], target: '2' });
    expect(requests[0]).toEqual({
      compactionID: largeId,
      collection_name: '',
      db_name: '',
      collection_id: '0',
    });
    expect(rpc.mock.calls[0][1].get('client-request-id')).toEqual([
      'job-trace',
    ]);
    await expect(
      client.getCompactionStateWithPlans({ compactionID: 0 })
    ).rejects.toThrow(ERROR_REASONS.COMPACTION_ID_IS_REQUIRED);
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it.each([undefined, {}, { collection_name: '  ' }, { collection_name: 3 }])(
    'rejects an invalid collection selector %p',
    async request => {
      const { client, rpc } = mockRpc('GetCompactionStateWithPlans', {});
      await expect(client.listCompactionTasks(request as any)).rejects.toThrow(
        ERROR_REASONS.COLLECTION_NAME_IS_REQUIRED
      );
      expect(rpc).not.toHaveBeenCalled();
    }
  );

  it('routes persistent segment queries and decodes direct source IDs', async () => {
    const segment = {
      segmentID: largeId,
      state: SegmentState.Dropped,
      insert_channel: 'dml-channel',
      compaction_from: ['9007199254740995', '9007199254740997'],
    };
    const { client, requests } = mockRpc('GetPersistentSegmentInfo', {
      status: success,
      infos: [segment],
    });
    const result = await client.getPersistentSegmentInfo({
      collectionName: 'records',
      dbName: 'explicit_db',
      states: [SegmentState.Dropped, SegmentState.Growing, 'Flushed'],
    });
    expectSuccess(result);
    expect(result.infos[0]).toMatchObject(segment);
    expect(requests[0]).toMatchObject({
      collectionName: 'records',
      dbName: 'explicit_db',
      states: ['Dropped', 'Growing', 'Flushed'],
    });
    await client.getPersistentSegmentInfo({ collectionName: 'records' });
    await client.getPersistentSegmentInfo({
      collectionName: 'records',
      states: [],
    });
    expect(requests[1]).toMatchObject({ dbName: 'current_db', states: [] });
    expect(requests[2]).toEqual(requests[1]);
  });

  it.each([
    { states: null },
    { states: 'Dropped' },
    { states: [99] },
    { states: ['unknown'] },
    { states: [undefined] },
  ])(
    'rejects an invalid persistent segment state filter %p',
    async ({ states }) => {
      const { client, rpc } = mockRpc('GetPersistentSegmentInfo', {});
      await expect(
        client.getPersistentSegmentInfo({
          collectionName: 'records',
          states: states as any,
        })
      ).rejects.toThrow(
        'The `states` property must contain valid segment states.'
      );
      expect(rpc).not.toHaveBeenCalled();
    }
  );

  it('requires a collection name for persistent segment queries', async () => {
    const { client, rpc } = mockRpc('GetPersistentSegmentInfo', {});
    await expect(
      client.getPersistentSegmentInfo({ collectionName: '' })
    ).rejects.toThrow(ERROR_REASONS.COLLECTION_NAME_IS_REQUIRED);
    expect(rpc).not.toHaveBeenCalled();
  });
});
