import type { LoadPriorityOptions } from '../types/Common';

export function withLoadPriority<T extends LoadPriorityOptions>(data: T) {
  if (data.priority === undefined) {
    return data;
  }
  const { priority, ...request } = data;
  if (priority !== 'low' && priority !== 'high') {
    throw new Error("priority must be 'low' or 'high'");
  }
  return {
    ...request,
    load_params: { ...request.load_params, load_priority: priority },
  };
}
