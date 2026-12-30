import { AsyncLocalStorage } from "node:async_hooks";

type IrreversibleEffectFence = {
  beforeEffect: () => void | Promise<void>;
  beforeVerifiedSource?: (grant: object) => void | Promise<void>;
  verifiedSourceScopeActive?: () => boolean;
};

const irreversibleEffectFence = new AsyncLocalStorage<IrreversibleEffectFence>();

/**
 * Instala um fence request-scoped para efeitos irreversíveis/externos. Fora de
 * um fluxo que possua ownership persistente, o boundary permanece transparente.
 */
export function runWithIrreversibleEffectFence<T>(
  beforeEffect: IrreversibleEffectFence["beforeEffect"],
  operation: () => T,
  beforeVerifiedSource?: IrreversibleEffectFence["beforeVerifiedSource"],
  verifiedSourceScopeActive?: IrreversibleEffectFence["verifiedSourceScopeActive"],
): T {
  return irreversibleEffectFence.run({ beforeEffect, beforeVerifiedSource, verifiedSourceScopeActive }, operation);
}

/** Revalida a autoridade imediatamente antes de um efeito material. */
export async function ensureCurrentIrreversibleEffectAllowed() {
  await irreversibleEffectFence.getStore()?.beforeEffect();
}

/** A verified-source grant must be bound to its native persistent claim in
 * the same request-scoped fence. Missing authority is fatal, not a no-op. */
export async function ensureCurrentVerifiedSourceAllowed(grant: object) {
  const check = irreversibleEffectFence.getStore()?.beforeVerifiedSource;
  if (!check) throw new Error("Verified source ownership fence unavailable");
  await check(grant);
}

/** Native verified scope cannot be downgraded by wrapping its source reader. */
export function isCurrentVerifiedSourceScopeActive() {
  return irreversibleEffectFence.getStore()?.verifiedSourceScopeActive?.() === true;
}
