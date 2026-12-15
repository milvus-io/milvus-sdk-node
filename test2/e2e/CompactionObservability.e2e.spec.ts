import {
  CompactionTaskState,
  DataType,
  ErrorCode,
  SegmentState,
} from '../../milvus';
import { GENERATE_NAME, IP } from '../fixtures';
import { expectSuccess } from '../support/assertions';
import { createClient } from '../support/client';
import { waitFor } from '../support/wait';

jest.setTimeout(180_000);

describe('Compaction observability', () => {
  const client = createClient({ address: IP });
  const collection = {
    db_name: GENERATE_NAME(),
    collection_name: GENERATE_NAME(),
  };
  const segmentRequest = {
    dbName: collection.db_name,
    collectionName: collection.collection_name,
  };
  let databaseCreated = false;
  let collectionCreated = false;

  beforeAll(async () => {
    expectSuccess(await client.createDatabase({ db_name: collection.db_name }));
    databaseCreated = true;
    expectSuccess(
      await client.createCollection({
        ...collection,
        shards_num: 1,
        fields: [
          { name: 'id', data_type: DataType.Int64, is_primary_key: true },
          { name: 'vector', data_type: DataType.FloatVector, dim: 4 },
        ],
      })
    );
    collectionCreated = true;
  });

  afterAll(async () => {
    try {
      if (collectionCreated)
        expectSuccess(await client.dropCollection(collection));
    } finally {
      if (databaseCreated)
        expectSuccess(
          await client.dropDatabase({ db_name: collection.db_name })
        );
    }
  });

  it('lists real compaction tasks and traces their output segments', async () => {
    const before = await client.listCompactionTasks(collection);
    expectSuccess(before);
    expect(before.state).toBe('UndefiedState');
    expect(before.mergeInfos).toEqual([]);

    for (let id = 1; id <= 2; id++) {
      expectSuccess(
        await client.insert({
          ...collection,
          fields_data: [{ id, vector: [id, 0, 0, 0] }],
        })
      );
      expectSuccess(
        await waitFor(
          'flush allowance',
          () =>
            client.flushSync({
              db_name: collection.db_name,
              collection_names: [collection.collection_name],
            }),
          response => response.status.error_code !== ErrorCode.RateLimit,
          { timeout: 30_000, interval: 1_000 }
        )
      );
    }

    const original = await waitFor(
      'two flushed segments to be sorted',
      async () => {
        const result = await client.getPersistentSegmentInfo({
          ...segmentRequest,
          states: [SegmentState.Flushed],
        });
        expectSuccess(result);
        return result.infos;
      },
      infos => infos.length === 2 && infos.every(segment => segment.is_sorted),
      { timeout: 45_000, interval: 1_000 }
    );
    for (const segment of original) {
      expect(segment.state).toBe(SegmentState.Flushed);
    }
    const sourceIds = original.map(segment => String(segment.segmentID));

    const job = await client.compact({
      ...collection,
      segment_ids: sourceIds,
    });
    expectSuccess(job);
    expect(job.compactionPlanCount).toBeGreaterThan(0);

    const tasks = await waitFor(
      'retained compaction tasks with output segments',
      async () => {
        const result = await client.listCompactionTasks(collection);
        expectSuccess(result);
        return result.mergeInfos.filter(
          task => task.trigger_id === job.compactionID
        );
      },
      tasks =>
        tasks.some(
          task =>
            (task.state === CompactionTaskState.Completed ||
              task.state === CompactionTaskState.Cleaned) &&
            task.targets?.length
        ),
      { timeout: 90_000, interval: 1_000 }
    );
    const plan = tasks.find(task => task.targets?.length)!;
    expect(plan.plan_id).toMatch(/^[1-9]\d*$/);
    expect(plan.sources.slice().sort()).toEqual(sourceIds.slice().sort());
    expect(plan.target).toBe(plan.targets![0]);

    const byId = await client.getCompactionStateWithPlans({
      compactionID: job.compactionID,
    });
    expectSuccess(byId);
    expect(byId.mergeInfos).toContainEqual(
      expect.objectContaining({
        plan_id: plan.plan_id,
        sources: plan.sources,
        targets: plan.targets,
      })
    );

    const dropped = await client.getPersistentSegmentInfo({
      ...segmentRequest,
      states: [SegmentState.Dropped],
    });
    expectSuccess(dropped);
    expect(dropped.infos.map(segment => String(segment.segmentID))).toEqual(
      expect.arrayContaining(sourceIds)
    );
    expect(
      dropped.infos.every(segment => segment.state === SegmentState.Dropped)
    ).toBe(true);

    const persisted = await client.getPersistentSegmentInfo(segmentRequest);
    expectSuccess(persisted);
    expect(
      persisted.infos.map(segment => String(segment.segmentID)).sort()
    ).toEqual(plan.targets!.slice().sort());
    for (const segment of persisted.infos) {
      expect(segment.compaction_from?.slice().sort()).toEqual(
        sourceIds.slice().sort()
      );
      expect(segment.insert_channel).toBe(plan.channel);
    }
  });
});
