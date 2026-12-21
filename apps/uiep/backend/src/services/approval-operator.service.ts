import { createHash, timingSafeEqual } from 'node:crypto';
import type { ApprovalOperatorIdentity } from './agent-runtime-store.service';

/** Separate optional one-operator credential. Not tenant authentication; the
 * shared runtime bearer alone can never resume a read-only approval. */
export function authenticateApprovalOperator(presented: string | undefined): ApprovalOperatorIdentity | null {
  const id = process.env.UIEP_APPROVAL_OPERATOR_ID;
  const secret = process.env.UIEP_APPROVAL_OPERATOR_TOKEN;
  if (!id || !/^[a-zA-Z0-9._-]{3,80}$/.test(id) || !secret || secret.length < 32 || secret === process.env.UIEP_RUNTIME_TOKEN || !presented) return null;
  const actual = Buffer.from(presented);
  const expected = Buffer.from(secret);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  return { id, fingerprint: createHash('sha256').update('uiep-approval-operator-v1\0' + id + '\0' + secret).digest('hex') };
}
export function sameApprovalOperator(expected: ApprovalOperatorIdentity | undefined, presented: ApprovalOperatorIdentity | undefined): boolean {
  if (!expected) return true;
  return expected.id === presented?.id && expected.fingerprint === presented.fingerprint;
}
