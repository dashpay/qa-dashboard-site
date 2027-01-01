// The QA contract's committed changes, as Platform's event stream tells them.
//
// An event only says that something changed, and in which block. What changed
// is then read with a proof, so nothing here decodes a document.

import type { AppConfig } from '../config';
import { getConnectedSdk } from './client';
import type { ReadOptions } from './deadline';
import { gatewayPacer } from './pacer';

export type QaEvent =
  /** `matchedFilters` holds indexes of the filters below, as the node says. */
  | { type: 'stateTransition'; blockTimeMs: bigint; matchedFilters: number[] }
  /** Everything through `blockHeight` was sent. */
  | { type: 'checkpoint'; blockHeight: bigint }
  /** The SDK cannot read the stream for now; it keeps trying. */
  | { type: 'interrupted' }
  | { type: 'resumed' };

export interface QaEvents extends AsyncIterable<QaEvent> {
  /** Ends the iteration, also while it waits. */
  close: () => void;
}

/** Index of the filter for the list of admins. */
export const ADMIN_FILTER = 1;

/**
 * Follow the documents a poll reads, from block `from` on, or from now.
 *
 * A run is only ever created: the contract makes it immutable and permanent. A
 * session is created, then replaced on every renewal and when it finishes, and
 * its owner may delete it. Admins are listed and removed: a new one is a writer
 * whose runs no poll asks for yet. `sessions` leaves them out for a contract without
 * the type, for which nodes refuse the whole request.
 *
 * A request that is refused is thrown by the first read of the events.
 */
export async function openQaEvents(
  config: AppConfig,
  sessions: boolean,
  from: bigint | undefined,
  { signal, pacer = gatewayPacer }: ReadOptions = {},
): Promise<QaEvents> {
  const sdk = await getConnectedSdk(config);
  await pacer.admit(signal);
  const documents = { type: 'documents', dataContractId: config.contractId } as const;
  return sdk.events.subscribe(
    [
      {
        ...documents,
        documentTypeName: config.testRunDocumentType,
        actions: [{ action: 'create' }],
      },
      {
        ...documents,
        documentTypeName: 'admin',
        actions: [{ action: 'create' }, { action: 'delete' }],
      },
      ...(sessions
        ? [
            {
              ...documents,
              documentTypeName: 'testSession',
              actions: [
                { action: 'create' as const },
                { action: 'replace' as const },
                { action: 'delete' as const },
              ],
            },
          ]
        : []),
    ],
    from === undefined ? undefined : { fromBlockHeight: from },
  );
}
