// JavaScript callers can mix REST and gRPC spellings. Both transports ignore
// unknown wire fields, so validate the guard before sending any mutation.
export function readWriteCondition(
  request: object,
  transport: 'grpc' | 'rest',
  upsert: boolean
) {
  const key = transport === 'grpc' ? 'write_condition' : 'writeCondition';
  const other = transport === 'grpc' ? 'writeCondition' : 'write_condition';
  if (other in request) throw new Error(`Use ${key} for ${transport} upsert`);

  const condition = (request as Record<string, unknown>)[key];
  if (condition === undefined) return undefined;
  if (!upsert) throw new Error(`${key} is only supported for upsert`);

  const policyKey = transport === 'grpc' ? 'on_missing' : 'onMissing';
  if (
    !condition ||
    typeof condition !== 'object' ||
    !('field' in condition) ||
    typeof condition.field !== 'string' ||
    !condition.field ||
    Object.keys(condition).some(k => !['field', 'op', policyKey].includes(k))
  ) {
    throw new Error(`${key} requires a field, op and optional ${policyKey}`);
  }

  const { op, [policyKey]: policy = 'insert' } = condition as Record<
    string,
    unknown
  >;
  const comparison = typeof op === 'string' && op.toUpperCase();
  if (comparison !== 'GT' && comparison !== 'GTE')
    throw new Error(`${key}.op must be gt or gte`);
  const missing = typeof policy === 'string' && policy.toUpperCase();
  if (!missing || !['INSERT', 'SKIP', 'ERROR'].includes(missing)) {
    throw new Error(`${key}.${policyKey} must be insert, skip or error`);
  }
  return {
    field: condition.field,
    op: comparison,
    on_missing: missing + '_IF_MISSING',
  };
}
