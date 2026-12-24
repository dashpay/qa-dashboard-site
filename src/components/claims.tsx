import type { Claim } from '../data/sessions';
import { formatElapsed } from '../format';

export const CLAIM_LABEL: Record<Claim['kind'], string> = {
  progress: 'In progress',
  claimed: 'Claimed',
};

/** One claim in full, for tooltips: who, on what, and for how long. */
export function describeClaim(claim: Claim, identity: string, now = Date.now()): string {
  const { session } = claim;
  const parts = [
    `${CLAIM_LABEL[claim.kind]} by ${session.agent}`,
    `identity ${identity}`,
    `build ${session.buildRef}`,
    session.network,
  ];
  if (session.startedAt !== undefined) parts.push(`for ${formatElapsed(now - session.startedAt)}`);
  return parts.join(' · ');
}

/** The badge under a test title: the first claim, with a count of the others. */
export function ClaimBadge({
  claims,
  identityOf,
}: {
  claims: Claim[];
  identityOf: (ownerId: string) => string;
}) {
  const [first] = claims;
  return (
    <span
      className={`claim claim-${first.kind}`}
      title={claims.map((c) => describeClaim(c, identityOf(c.session.ownerId))).join('\n')}
    >
      {CLAIM_LABEL[first.kind]} by {first.session.agent}
      {claims.length > 1 && ` +${claims.length - 1}`}
    </span>
  );
}
