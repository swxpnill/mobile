import { type DefaultOptions, MutationCache, QueryClient } from '@tanstack/react-query';
import { SETUP_KEY } from './hooks/setupKey';

/**
 * The app's query client. After any successful save, the owner's setup status is asked again
 * (TON-62 PR 3a): adding a company, product, customer, invitation or order can tick a step, and
 * no screen has to remember to say so.
 */
export function createAppQueryClient(defaults: DefaultOptions = {}): QueryClient {
  const client: QueryClient = new QueryClient({
    defaultOptions: { ...defaults, queries: { retry: 1, staleTime: 30_000, ...defaults.queries } },
    mutationCache: new MutationCache({
      onSuccess: () => {
        void client.invalidateQueries({ queryKey: SETUP_KEY });
      },
    }),
  });
  return client;
}
