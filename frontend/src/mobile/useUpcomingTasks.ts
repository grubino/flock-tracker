import { useQuery } from '@tanstack/react-query';
import { careSchedulesApi } from '../services/api';

const LOOK_AHEAD_DAYS = 14;

/** Care tasks that are late or due within two weeks. */
export const useUpcomingTasks = () =>
  useQuery({
    queryKey: ['upcoming-tasks', String(LOOK_AHEAD_DAYS)],
    queryFn: () => careSchedulesApi.getUpcoming({ days: LOOK_AHEAD_DAYS }).then(res => res.data),
  });
